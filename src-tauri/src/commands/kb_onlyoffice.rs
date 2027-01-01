//! Local ONLYOFFICE runtime and window-owned, version-checked document bridge.
//! The editor receives opaque file capabilities, never Tauri IPC or a library path.
use super::{db, files, resolve, writable_diagram_root};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::Sha256;
use std::{
    collections::HashMap,
    fs,
    io::Read,
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::Emitter;

#[path = "kb_office_open_task.rs"]
pub(super) mod open_task;

const VERSION: &str = "10.0.0.169";
// The bundled Windows service can take more than 20 seconds to cold start.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(90);
const PACKAGE_SIZE: u64 = 916_210_008;
const PACKAGE_HASH: &str = "5106656fe128828f17d636bd784c2a24ae1be5d95563635df7fcce1e531d1cc5";
const TOOL_HASH: &str = "078ddb005aa17e669f0b5545980bff92200f7401418174172dca0d75f9e5d8f0";
const TOOL_URL: &str = "https://github.com/jrathlev/InnoUnpacker-Windows-GUI/releases/download/ui_2_2_14/innounp-2.zip";
const PACKAGE_URLS: &[&str] = &["https://download.onlyoffice.com/install/documentserver/windows/onlyoffice-documentserver.exe", "https://github.com/ONLYOFFICE/DocumentServer/releases/download/v10.0.0/onlyoffice-documentserver.exe"];
fn base() -> Result<PathBuf, String> {
    Ok(crate::storage_layout::category("office")?.join("onlyoffice"))
}
fn installed() -> Result<PathBuf, String> {
    Ok(base()?.join("runtime/{app}"))
}
fn ready(root: &Path) -> bool {
    let marker = fs::read(root.join(".nestcraft-ready"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
    marker
        .map(|v| {
            v["version"] == VERSION
                && v["packageSha256"] == PACKAGE_HASH
                && v["unpackerSha256"] == TOOL_HASH
        })
        .unwrap_or(false)
        && root.join("server/DocService/docservice.exe").is_file()
        && root.join("fonts/000").is_file()
}
fn hidden(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command.stdin(Stdio::null())
}
fn run(command: &mut Command, timeout: Duration) -> Result<(), String> {
    let mut child = hidden(command)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let start = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => {
                return if status.success() {
                    Ok(())
                } else {
                    Err(format!(
                        "组件准备失败，退出码{}",
                        status.code().unwrap_or(-1)
                    ))
                }
            }
            None => {}
        }
        if start.elapsed() > timeout {
            kill(&mut child);
            return Err("组件准备超时，可重试；下载缓存保留".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
fn kill(child: &mut Child) {
    if matches!(child.try_wait(), Ok(None)) {
        #[cfg(windows)]
        {
            let _ = hidden(Command::new("taskkill.exe").args([
                "/PID",
                &child.id().to_string(),
                "/T",
                "/F",
            ]))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}
#[cfg(windows)]
struct ProcessJob(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for ProcessJob {}
#[cfg(windows)]
impl ProcessJob {
    fn new() -> Result<Self, String> {
        unsafe {
            use windows_sys::Win32::System::JobObjects::*;
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
            let job = Self(handle);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0
            {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(job)
        }
    }
    fn assign(&self, child: &Child) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        unsafe {
            if windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(
                self.0,
                child.as_raw_handle(),
            ) == 0
            {
                Err(std::io::Error::last_os_error().to_string())
            } else {
                Ok(())
            }
        }
    }
}
#[cfg(windows)]
impl Drop for ProcessJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
struct Runtime {
    child: Child,
    proxy: Child,
    origin: String,
    bridge: String,
    secret: String,
    alive: Arc<AtomicBool>,
    read_keys: Arc<Mutex<ReadKeys>>,
    #[cfg(windows)]
    _job: ProcessJob,
}
impl Drop for Runtime {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Release);
        kill(&mut self.proxy);
        kill(&mut self.child);
    }
}
static RUNTIME: OnceLock<Mutex<Option<Runtime>>> = OnceLock::new();
fn runtime() -> &'static Mutex<Option<Runtime>> {
    RUNTIME.get_or_init(Default::default)
}
#[derive(Clone, Default)]
struct Startup {
    phase: String,
    error: String,
}
static STARTUP: OnceLock<Mutex<Startup>> = OnceLock::new();
fn startup() -> &'static Mutex<Startup> {
    STARTUP.get_or_init(Default::default)
}
fn set_startup(phase: &str, error: String) {
    if let Ok(mut value) = startup().lock() {
        *value = Startup {
            phase: phase.into(),
            error,
        };
    }
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressSnapshot {
    phase: String,
    file: String,
    done: u64,
    total: u64,
    url: String,
    speed: u64,
}
static PROGRESS: OnceLock<Mutex<Option<ProgressSnapshot>>> = OnceLock::new();
fn progress_state() -> &'static Mutex<Option<ProgressSnapshot>> {
    PROGRESS.get_or_init(Default::default)
}
fn clear_progress() {
    if let Ok(mut value) = progress_state().lock() {
        *value = None;
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    installed: bool,
    running: bool,
    managed: bool,
    dir: String,
    version: &'static str,
    phase: String,
    error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<ProgressSnapshot>,
}
#[tauri::command]
pub fn kb_onlyoffice_state() -> Result<State, String> {
    let root = installed()?;
    let installed = ready(&root);
    let state = startup().lock().map_err(|_| "Office状态锁不可用")?.clone();
    let progress = progress_state().lock().ok().and_then(|value| value.clone());
    // State polling never waits for service startup, downloads, or session callbacks.
    let running = match runtime().try_lock() {
        Ok(mut rt) => rt
            .as_mut()
            .map(|r| {
                matches!(r.child.try_wait(), Ok(None)) && matches!(r.proxy.try_wait(), Ok(None))
            })
            .unwrap_or(false),
        Err(std::sync::TryLockError::WouldBlock) => state.phase == "ready",
        Err(_) => false,
    };
    let phase = if !installed {
        match progress.as_ref().map(|p| p.phase.as_str()) {
            Some("download") => "downloading",
            Some(p) if p == "extract" || p == "fonts" => "extracting",
            _ if state.phase == "error" => "error",
            _ => "missing",
        }
    } else if running {
        "ready"
    } else if state.phase == "starting" {
        "starting"
    } else if state.phase == "failed" || state.phase == "error" {
        "failed"
    } else {
        "stopped"
    };
    Ok(State {
        installed,
        running,
        managed: true,
        dir: root.display().to_string(),
        version: VERSION,
        phase: phase.into(),
        error: if !cfg!(windows) {
            "受管ONLYOFFICE目前仅支持Windows x64".into()
        } else {
            state.error
        },
        progress: if installed { None } else { progress },
    })
}
/// Installed services warm in the background. No installation/network download occurs here.
pub fn prewarm() {
    if !installed().map(|root| ready(&root)).unwrap_or(false) {
        return;
    }
    set_startup("starting", String::new());
    if let Err(error) = std::thread::Builder::new()
        .name("kb-office-prewarm".into())
        .spawn(|| {
            let result = super::plugins::lease("onlyoffice").and_then(|_lease| start());
            if let Err(error) = result {
                set_startup("failed", error);
            }
        })
    {
        set_startup("failed", error.to_string());
    }
}

fn progress(app: &tauri::AppHandle, phase: &str, done: u64, total: u64) {
    progress_at(app, phase, done, total, "", 0);
}

fn progress_at(app: &tauri::AppHandle, phase: &str, done: u64, total: u64, url: &str, speed: u64) {
    let file = progress_file_for(url);
    let snapshot = ProgressSnapshot {
        phase: phase.to_string(),
        file: file.clone(),
        done,
        total,
        url: url.to_string(),
        speed,
    };
    if let Ok(mut value) = progress_state().lock() {
        *value = Some(snapshot.clone());
    }
    let _ = app.emit(
        "kb-onlyoffice-progress",
        json!({"phase":snapshot.phase,"file":file,"done":done,"total":total,"url":url,"speed":speed}),
    );
}
fn progress_file_for(url: &str) -> String {
    url.split(['?', '#'])
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_string()
}
fn download(
    app: &tauri::AppHandle,
    urls: &[String],
    path: &Path,
    hash: &str,
    size: u64,
) -> Result<(), String> {
    if path.is_file() && super::semantic::install::sha256_file(path)? == hash {
        return Ok(());
    }
    let mut last = 0;
    crate::updater::accelerated_fetch(urls, path, hash, size, &mut |url, done, total, speed| {
        if done.saturating_sub(last) >= 1024 * 1024 || done >= total {
            last = done;
            progress_at(app, "download", done, total, url, speed);
        }
    })
    .map(|_| ())
    .map_err(|e| format!("ONLYOFFICE下载失败：{e}"))
}
fn prepare(app: &tauri::AppHandle) -> Result<(), String> {
    if !cfg!(all(windows, target_arch = "x86_64")) {
        return Err("受管ONLYOFFICE目前仅支持Windows x64".into());
    }
    let root = installed()?;
    if ready(&root) {
        return Ok(());
    }
    let home = base()?;
    fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let _pins = files::SnapshotPins::new(&home)?;
    let cache = home.join("cache");
    fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
    let package = cache.join("onlyoffice-documentserver.exe");
    download(
        app,
        &PACKAGE_URLS
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>(),
        &package,
        PACKAGE_HASH,
        PACKAGE_SIZE,
    )?;
    let archive = cache.join("innounp.zip");
    download(app, &[TOOL_URL.into()], &archive, TOOL_HASH, 621366)?;
    let tool_dir = home.join("unpacker");
    fs::create_dir_all(&tool_dir).map_err(|e| e.to_string())?;
    let _tool_pins = files::SnapshotPins::new(&tool_dir)?;
    let mut zip = zip::ZipArchive::new(fs::File::open(&archive).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    // Fixed, verified package. Still reject arbitrary paths from archives.
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        if [
            "innounp.exe",
            "innounp.htm",
            "innounp.css",
            "innounp-cl.txt",
        ]
        .contains(&f.name())
        {
            let mut bytes = Vec::new();
            f.by_ref()
                .take(4 * 1024 * 1024)
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            fs::write(tool_dir.join(f.name()), bytes).map_err(|e| e.to_string())?;
        }
    }
    progress(app, "extract", 0, 0);
    // Retry from a clean managed tree, refusing existing reparse points first.
    let boundary = fs::canonicalize(&home).map_err(|e| e.to_string())?;
    super::plugins::remove_tree(&home.join("runtime"), &boundary, 0)?;
    fs::create_dir_all(home.join("runtime")).map_err(|e| e.to_string())?;
    let _runtime_pins = files::SnapshotPins::new(&home.join("runtime"))?;
    run(
        Command::new(tool_dir.join("innounp.exe"))
            .arg("-x")
            .arg("-y")
            .arg("-q")
            .arg(format!("-d{}", home.join("runtime").display()))
            .arg(&package),
        Duration::from_secs(300),
    )?;
    if !root.join("server/DocService/docservice.exe").is_file() {
        return Err("ONLYOFFICE解包未得到文档服务".into());
    }
    let fonts = root.join("fonts");
    fs::create_dir_all(&fonts).map_err(|e| e.to_string())?;
    let font_work = root.join(format!("font-work-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&font_work).map_err(|e| e.to_string())?;
    progress(app, "fonts", 0, 0);
    let mut cmd = Command::new(root.join("server/tools/allfontsgen.exe"));
    for (key, path) in [
        ("input", root.join("core-fonts")),
        ("allfonts-web", root.join("sdkjs/common/AllFonts.js")),
        (
            "allfonts",
            root.join("server/FileConverter/bin/AllFonts.js"),
        ),
        ("images", root.join("sdkjs/common/Images")),
        ("selection", font_work.join("font_selection.bin")),
        ("output-web", fonts),
    ] {
        cmd.arg(format!("--{key}={}", path.display()));
    }
    cmd.args(["--use-system=true", "--use-system-user-fonts=false"]);
    cmd.env(
        "PATH",
        format!(
            "{};{}",
            root.join("server/FileConverter/bin").display(),
            std::env::var("PATH").unwrap_or_default()
        ),
    );
    run(&mut cmd, Duration::from_secs(180))?;
    fs::copy(
        font_work.join("font_selection.bin"),
        root.join("server/FileConverter/bin/font_selection.bin"),
    )
    .map_err(|e| e.to_string())?;
    let api = fs::read_to_string(root.join("web-apps/apps/api/documents/api.js.tpl"))
        .map_err(|e| e.to_string())?
        .replace("{{HASH_POSTFIX}}", "nestcraft1000");
    fs::write(root.join("web-apps/apps/api/documents/api.js"), api).map_err(|e| e.to_string())?;
    fs::write(root.join(".nestcraft-ready"),json!({"version":VERSION,"packageSha256":PACKAGE_HASH,"unpackerSha256":TOOL_HASH,"unpackerSource":TOOL_URL}).to_string()).map_err(|e|e.to_string())?;
    if !ready(&root) {
        return Err("字体或文档组件准备不完整，请重试".into());
    }
    progress(app, "done", 1, 1);
    Ok(())
}
#[tauri::command]
pub async fn kb_onlyoffice_prepare(app: tauri::AppHandle) -> Result<State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| -> Result<State, String> {
            let _lease = super::plugins::lease("onlyoffice")?;
            clear_progress();
            if let Ok(mut value) = startup().lock() {
                *value = Startup {
                    phase: "downloading".into(),
                    error: String::new(),
                };
            }
            prepare(&app)?;
            start()?;
            kb_onlyoffice_state()
        })();
        if result.is_err() {
            clear_progress();
            if let Ok(mut value) = startup().lock() {
                let message = result.as_ref().err().cloned().unwrap_or_default();
                *value = Startup {
                    phase: "error".into(),
                    error: message,
                };
            }
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
fn port() -> Result<u16, String> {
    Ok(TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| e.to_string())?
        .local_addr()
        .map_err(|e| e.to_string())?
        .port())
}
/// CR-165：编辑器静态资源 nginx 前端优先绑定固定本地高端口，使跨会话 Origin 稳定，
/// 全面激活 WebView2 对几十 MB `sdk-all.js` / `AllFonts.js` 的 HTTP 磁盘缓存与 V8 编译缓存。
fn preferred_front_port(exclude: u16) -> Result<u16, String> {
    for candidate in [28761u16, 28762u16] {
        if candidate == exclude {
            continue;
        }
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", candidate)) {
            if let Ok(addr) = listener.local_addr() {
                return Ok(addr.port());
            }
        }
    }
    port()
}
fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(45))
        .build()
}
fn start() -> Result<(), String> {
    static START_GATE: OnceLock<Mutex<()>> = OnceLock::new();
    let _gate = START_GATE
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "Office启动锁不可用")?;
    set_startup("starting", String::new());
    let result = start_runtime();
    match &result {
        Ok(()) => set_startup("ready", String::new()),
        Err(error) => set_startup("failed", error.clone()),
    }
    result
}
fn start_runtime() -> Result<(), String> {
    let mut holder = runtime().lock().map_err(|_| "Office运行锁不可用")?;
    if let Some(r) = holder.as_mut() {
        if matches!(r.child.try_wait(), Ok(None)) && matches!(r.proxy.try_wait(), Ok(None)) {
            return Ok(());
        }
    }
    *holder = None;
    drop(holder);
    let root = installed()?;
    if !ready(&root) {
        return Err("ONLYOFFICE未安装，请前往插件下载".into());
    }
    let _pins = files::SnapshotPins::new(&root)?;
    install_scroll_adapter(&root)?;
    let back = port()?;
    let front = preferred_front_port(back)?;
    if back == front {
        return Err("端口分配冲突，请重试".into());
    }
    let bridge_listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| e.to_string())?;
    let bridge = format!(
        "http://127.0.0.1:{}",
        bridge_listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port()
    );
    let origin = format!("http://127.0.0.1:{front}");
    let secret = uuid::Uuid::new_v4().to_string() + &uuid::Uuid::new_v4().to_string();
    let mut sec = serde_json::Map::new();
    for key in ["browser", "inbox", "outbox", "session"] {
        sec.insert(key.into(), json!({"string":secret}));
    }
    // Private IP access is needed only for our capability bridge. No user URLs or
    // third-party plugins/macros are passed into this runtime.
    let config = json!({"services":{"CoAuthoring":{"server":{"host":"127.0.0.1","port":back,"limits_tempfile_upload":9_007_199_254_740_991u64,"savetimeoutdelay":1000},"request-filtering-agent":{"allowPrivateIPAddress":true,"allowMetaIPAddress":false},"token":{"enable":{"browser":true,"request":{"inbox":true,"outbox":true}}},"secret":sec}},"FileConverter":{"converter":{"maxDownloadBytes":9_007_199_254_740_991u64,"inputLimits":[]}},"externalRequest":{"directIfIn":{"allowList":[format!("{bridge}/session/")],"jwtToken":true},"action":{"allow":false}}});
    fs::write(root.join("config/local.json"), config.to_string()).map_err(|e| e.to_string())?;
    let mut ds =
        fs::read_to_string(root.join("nginx/conf/ds.conf.tmpl")).map_err(|e| e.to_string())?;
    ds = ds
        .replace("listen 0.0.0.0:80;", &format!("listen 127.0.0.1:{front};"))
        .replace("listen [::]:80 default_server;", "")
        .replace(
            "set $secure_link_secret",
            &format!(
                "set $cache_tag nestcraft1000_scroll_{};\n  set $secure_link_secret",
                scroll_adapter_tag()
            ),
        );
    fs::write(root.join("nginx/conf/ds.conf"), ds).map_err(|e| e.to_string())?;
    let common = root.join("nginx/conf/includes/http-common.conf");
    let text = fs::read_to_string(&common).map_err(|e| e.to_string())?;
    static RE_UPSTREAM: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"server (?:localhost|127\.0\.0\.1):\d+ max_fails").unwrap()
    });
    let text = RE_UPSTREAM.replace(&text, format!("server 127.0.0.1:{back} max_fails"));
    fs::write(&common, text.as_bytes()).map_err(|e| e.to_string())?;
    let request_limits = root.join("nginx/conf/includes/ds-common.conf");
    let text = fs::read_to_string(&request_limits).map_err(|e| e.to_string())?;
    static RE_MAX_BODY: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"client_max_body_size\s+[^;]+;").unwrap());
    let text = RE_MAX_BODY
        .replace_all(&text, "client_max_body_size 0;")
        .into_owned();
    fs::write(&request_limits, text.as_bytes()).map_err(|e| e.to_string())?;
    // Installer has duplicate nginx.conf sources; the second includes ds.conf.
    fs::copy(
        root.join("nginx/conf/nginx,2.conf"),
        root.join("nginx/conf/nginx.conf"),
    )
    .map_err(|e| e.to_string())?;
    for dir in ["nginx/logs", "nginx/temp", "server/App_Data/cache/files"] {
        fs::create_dir_all(root.join(dir)).map_err(|e| e.to_string())?;
    }
    let out = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(base()?.join("runtime.log"))
        .map_err(|e| e.to_string())?;
    let mut cmd = Command::new(root.join("server/DocService/docservice.exe"));
    cmd.current_dir(root.join("server/DocService"))
        .env("NODE_ENV", "production-windows")
        .env("NODE_CONFIG_DIR", root.join("config"))
        .env("APPLICATION_NAME", "ONLYOFFICE");
    #[cfg(windows)]
    let job = ProcessJob::new()?;
    let mut child = hidden(&mut cmd)
        .stdout(out.try_clone().map_err(|e| e.to_string())?)
        .stderr(out.try_clone().map_err(|e| e.to_string())?)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Err(e) = job.assign(&child) {
        kill(&mut child);
        return Err(format!("无法管理Office进程：{e}"));
    }
    let mut proxy_cmd = Command::new(root.join("nginx/nginx.exe"));
    proxy_cmd
        .args(["-p", &format!("{}\\", root.join("nginx").display())])
        .current_dir(root.join("nginx"));
    let mut proxy = match hidden(&mut proxy_cmd)
        .stdout(out.try_clone().map_err(|e| e.to_string())?)
        .stderr(out)
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            kill(&mut child);
            return Err(e.to_string());
        }
    };
    #[cfg(windows)]
    if let Err(e) = job.assign(&proxy) {
        kill(&mut proxy);
        kill(&mut child);
        return Err(format!("无法管理Office进程：{e}"));
    }
    let alive = Arc::new(AtomicBool::new(true));
    let mut rt = Runtime {
        child,
        proxy,
        origin: origin.clone(),
        bridge,
        secret: secret.clone(),
        alive: alive.clone(),
        read_keys: Arc::new(Mutex::new(ReadKeys::default())),
        #[cfg(windows)]
        _job: job,
    };
    let startup_error = "ONLYOFFICE启动失败，请查看插件安装位置中的runtime.log";
    let health = format!("{origin}/healthcheck");
    let http = agent();
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    loop {
        if rt.child.try_wait().map_err(|_| startup_error)?.is_some()
            || rt.proxy.try_wait().map_err(|_| startup_error)?.is_some()
        {
            return Err(startup_error.into());
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(startup_error.into());
        }
        let healthy = http
            .get(&health)
            .timeout(remaining.min(Duration::from_secs(1)))
            .call()
            .and_then(|response| response.into_string().map_err(Into::into))
            .is_ok_and(|body| body.trim() == "true");
        if healthy {
            break;
        }
        std::thread::sleep(
            deadline
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(200)),
        );
    }
    bridge_start(bridge_listener, alive, origin, secret)?;
    *runtime().lock().map_err(|_| "Office运行锁不可用")? = Some(rt);
    Ok(())
}

/// Append independently versioned application code after the fixed SDK exports.
/// Vendor content and copyright remain byte-for-byte before the marker; repeated
/// starts are idempotent, and runtime files outside this managed root are untouched.
fn install_scroll_adapter(root: &Path) -> Result<(), String> {
    use sha2::Digest;
    const MARKER: &str = "\n/* NestCraft Office Scroll v1 */\n";
    const SCRIPT: &str = include_str!("kb_office_scroll.js");
    let adapter_sha = format!("{:x}", Sha256::digest(SCRIPT.as_bytes()));
    let stamp_path = root.join(".nestcraft-scroll-adapter.json");
    // CR-165：若版本、脚本哈希以及三个巨大的 sdk-all.js 的大小与修改时间均未变化，
    // 直接跳过每次启动时对几十 MB JS 内核的双倍整文件读取与 SHA-256 计算。
    let current_stamps: Option<serde_json::Map<String, serde_json::Value>> = (|| {
        let mut map = serde_json::Map::new();
        for kind in ["word", "cell", "slide"] {
            let path = root.join("sdkjs").join(kind).join("sdk-all.js");
            let meta = fs::metadata(&path).ok()?;
            let mtime = meta
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_secs();
            map.insert(kind.into(), json!([meta.len(), mtime]));
        }
        Some(map)
    })();
    if let (Some(ref stamps), Ok(raw)) = (&current_stamps, fs::read_to_string(&stamp_path)) {
        if let Ok(saved) = serde_json::from_str::<serde_json::Value>(&raw) {
            if saved.get("version").and_then(|v| v.as_str()) == Some("UI-CR112-v3")
                && saved.get("runtime").and_then(|v| v.as_str()) == Some(VERSION)
                && saved.get("adapterSha256").and_then(|v| v.as_str()) == Some(adapter_sha.as_str())
                && saved.get("bundleStamps").and_then(|v| v.as_object()) == Some(stamps)
            {
                return Ok(());
            }
        }
    }
    let suffix = format!("{MARKER}{SCRIPT}");
    let mut sources = serde_json::Map::new();
    for kind in ["word", "cell", "slide"] {
        let path = root.join("sdkjs").join(kind).join("sdk-all.js");
        let mut bundle = fs::read_to_string(&path)
            .map_err(|e| format!("Office滚动适配无法读取{kind}内核：{e}"))?;
        if let Some(index) = bundle.find(MARKER) {
            bundle.truncate(index);
        }
        sources.insert(
            kind.into(),
            json!(format!("{:x}", Sha256::digest(bundle.as_bytes()))),
        );
        bundle.push_str(&suffix);
        if fs::read(&path).map_err(|e| e.to_string())? != bundle.as_bytes() {
            fs::write(&path, bundle)
                .map_err(|e| format!("Office滚动适配无法写入{kind}内核：{e}"))?;
        }
    }
    let updated_stamps = (|| {
        let mut map = serde_json::Map::new();
        for kind in ["word", "cell", "slide"] {
            let path = root.join("sdkjs").join(kind).join("sdk-all.js");
            let meta = fs::metadata(&path).ok()?;
            let mtime = meta
                .modified()
                .ok()?
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_secs();
            map.insert(kind.into(), json!([meta.len(), mtime]));
        }
        Some(map)
    })();
    fs::write(
        stamp_path,
        json!({
            "version":"UI-CR112-v3", "runtime":VERSION,
            "adapterSha256":adapter_sha, "vendorSha256":sources, "bundleStamps":updated_stamps
        })
        .to_string(),
    )
    .map_err(|e| e.to_string())
}
fn scroll_adapter_tag() -> String {
    use sha2::Digest;
    format!(
        "{:x}",
        Sha256::digest(include_bytes!("kb_office_scroll.js"))
    )[..12]
        .into()
}
#[tauri::command]
pub async fn kb_onlyoffice_control(action: String) -> Result<State, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = super::plugins::lease("onlyoffice")?;
        match action.as_str() {
            "start" => start()?,
            "reveal" => {
                let p = installed()?;
                hidden(Command::new("explorer.exe").arg(p))
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            "stop" | "remove" => {
                if sessions()
                    .lock()
                    .map_err(|_| "Office会话锁不可用")?
                    .values()
                    .any(|s| s.lock().map(|s| s.edit && !s.closed).unwrap_or(true))
                {
                    return Err("仍有Office编辑会话，请先保存并结束编辑".into());
                }
                *runtime().lock().map_err(|_| "Office运行锁不可用")? = None;
                set_startup("stopped", String::new());
                if action == "remove" {
                    let home = base()?;
                    let target = home.join("runtime");
                    let boundary = fs::canonicalize(&home).map_err(|e| e.to_string())?;
                    let _pins = files::SnapshotPins::new(&home)?;
                    super::plugins::remove_tree(&target, &boundary, 0)?;
                }
            }
            _ => return Err("未知ONLYOFFICE操作".into()),
        };
        kb_onlyoffice_state()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    session_id: String,
    url: String,
    phase: String,
    error: String,
    relative_uri: String,
    hash: String,
    saved: u64,
    converted: bool,
    ready: bool,
    has_inert_objects: bool,
}
struct Session {
    view: SessionView,
    owner: String,
    library: String,
    note: String,
    source_rel: String,
    source_hash: String,
    source_entity: String,
    source_root: PathBuf,
    input: PathBuf,
    prepared: Arc<open_task::Prepared>,
    format: String,
    edit: bool,
    work: open_task::WorkDir,
    config: Value,
    secret: String,
    origin: String,
    closed: bool,
    last_output: String,
    opened: Instant,
    request_id: String,
    read_key: Option<ReadKey>,
}

#[derive(Default)]
struct ReadKeys(HashMap<String, (String, Instant)>);

impl ReadKeys {
    fn get(&mut self, identity: &str) -> Option<String> {
        self.0
            .retain(|_, (_, used)| used.elapsed() < Duration::from_secs(15 * 60));
        let (key, used) = self.0.get_mut(identity)?;
        *used = Instant::now();
        Some(key.clone())
    }

    fn remember(&mut self, identity: String, key: String) {
        self.0.insert(identity, (key, Instant::now()));
        if self.0.len() > 16 {
            if let Some(oldest) = self
                .0
                .iter()
                .min_by_key(|(_, (_, used))| *used)
                .map(|(id, _)| id.clone())
            {
                self.0.remove(&oldest);
            }
        }
    }

    fn invalidate(&mut self, identity: &str, key: &str) {
        if self
            .0
            .get(identity)
            .is_some_and(|(active, _)| active == key)
        {
            self.0.remove(identity);
        }
    }
}

struct ReadKey {
    keys: Arc<Mutex<ReadKeys>>,
    identity: String,
    key: String,
}

impl ReadKey {
    fn remember(&self) {
        if let Ok(mut keys) = self.keys.lock() {
            keys.remember(self.identity.clone(), self.key.clone());
        }
    }

    fn invalidate(&self) {
        if let Ok(mut keys) = self.keys.lock() {
            keys.invalidate(&self.identity, &self.key);
        }
    }
}
type Sessions = HashMap<String, Arc<Mutex<Session>>>;
static SESSIONS: OnceLock<Mutex<Sessions>> = OnceLock::new();
fn sessions() -> &'static Mutex<Sessions> {
    SESSIONS.get_or_init(Default::default)
}
fn signed(payload: &Value, secret: &str) -> Result<String, String> {
    let data = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#),
        URL_SAFE_NO_PAD.encode(serde_json::to_vec(payload).map_err(|e| e.to_string())?)
    );
    let mut mac =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| "签名初始化失败")?;
    mac.update(data.as_bytes());
    Ok(format!(
        "{data}.{}",
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    ))
}
fn verified(token: &str, secret: &str) -> Result<Value, String> {
    if token.len() > 65536 {
        return Err("TOKEN_INVALID".into());
    }
    let parts: Vec<_> = token.split('.').collect();
    if parts.len() != 3 {
        return Err("TOKEN_INVALID".into());
    }
    let header: Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(parts[0])
            .map_err(|_| "TOKEN_INVALID")?,
    )
    .map_err(|_| "TOKEN_INVALID")?;
    if header["alg"] != "HS256" {
        return Err("TOKEN_INVALID".into());
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| "TOKEN_INVALID")?;
    mac.update(format!("{}.{}", parts[0], parts[1]).as_bytes());
    mac.verify_slice(
        &URL_SAFE_NO_PAD
            .decode(parts[2])
            .map_err(|_| "TOKEN_INVALID")?,
    )
    .map_err(|_| "TOKEN_INVALID")?;
    let data: Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(parts[1])
            .map_err(|_| "TOKEN_INVALID")?,
    )
    .map_err(|_| "TOKEN_INVALID")?;
    if data
        .get("exp")
        .and_then(Value::as_i64)
        .map(|t| t < chrono::Utc::now().timestamp())
        .unwrap_or(false)
    {
        return Err("TOKEN_EXPIRED".into());
    }
    Ok(data)
}
fn local_download(origin: &str, url: &str, output: &Path) -> Result<String, String> {
    if !url.starts_with(&format!("{origin}/cache/files/"))
        || url.contains('\\')
        || url.contains('#')
    {
        return Err("保存地址不属于本次本机文档服务".into());
    }
    let response = agent()
        .get(url)
        .timeout(Duration::from_secs(300))
        .call()
        .map_err(|e| format!("读取编辑结果失败：{e}"))?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|e| e.to_string())?;
    let hash = files::office_stream::copy_hash(&mut response.into_reader(), &mut file)?;
    file.sync_all().map_err(|e| e.to_string())?;
    Ok(hash)
}

fn format(rel: &str) -> Result<String, String> {
    let e = Path::new(rel)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if [
        "doc", "dot", "docx", "rtf", "xls", "xlsx", "ppt", "pps", "pot", "pptx",
    ]
    .contains(&e.as_str())
    {
        Ok(e)
    } else {
        Err("此文件不属于Office格式".into())
    }
}
fn target(format: &str) -> &str {
    match format {
        "doc" | "dot" | "rtf" => "docx",
        "xls" => "xlsx",
        "ppt" | "pps" | "pot" => "pptx",
        _ => format,
    }
}
#[tauri::command]
pub async fn kb_onlyoffice_cancel_open(
    webview: tauri::Webview,
    request_id: String,
) -> Result<(), String> {
    open_task::cancel(webview.label(), request_id)
}

#[tauri::command]
pub async fn kb_onlyoffice_open(
    webview: tauri::Webview,
    id: String,
    note_id: String,
    editing: bool,
    convert_copy: bool,
    request_id: Option<String>,
) -> Result<SessionView, String> {
    // The workspace may have child browser WebViews. Bind the request to the
    // calling WebView, rather than assuming its native window contains just one.
    let owner = webview.label().to_string();
    let request_id = request_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let admission = open_task::Admission::begin(owner.clone(), request_id.clone())?;
    let permit = open_task::slot(&admission.task).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let opened = admission.task.started();
        let result = open_task::checked(admission.task.clone(), || {
            open_document(
                owner,
                id,
                note_id,
                editing,
                convert_copy,
                &request_id,
                opened,
            )
        });
        if result.is_err() {
            eprintln!(
                "office_open {request_id} failed ms={}",
                opened.elapsed().as_millis()
            );
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

fn open_document(
    owner: String,
    id: String,
    note_id: String,
    editing: bool,
    convert_copy: bool,
    request_id: &str,
    opened: Instant,
) -> Result<SessionView, String> {
    open_task::checkpoint()?;
    let resolve_source = |conn: &rusqlite::Connection| -> Result<_, String> {
        let mut root = if editing {
            writable_diagram_root(conn, &id)?
        } else {
            super::enabled_root(conn, &id)?
        };
        let (rel, _) = resolve(conn, &mut root, &id, &note_id)?;
        Ok((root, rel))
    };
    // File resolution can consult the directory registry or walk a legacy library.
    // Use a dedicated connection so either path leaves the shared app lock free.
    let (mut root, rel) = resolve_source(&db::knowledge_connection()?)?;
    let source_root = root.path.clone();
    let source_format = format(&rel)?;
    let converted = editing && target(&source_format) != source_format;
    if converted && !convert_copy {
        return Err("CONVERT_COPY_REQUIRED: 编辑此文件需要先转换副本，旧原件保留".into());
    }
    let mut file = files::open_snapshot(&mut root, &rel)?;
    let source_entity = files::snapshot_entity_id(&file)?;
    eprintln!(
        "office_open {request_id} resolved ms={}",
        opened.elapsed().as_millis()
    );
    let prepared = open_task::prepare(&mut file, &source_format, request_id)?;
    root.verify()?;
    open_task::checkpoint()?;

    let service_started = Instant::now();
    if !kb_onlyoffice_state()?.running {
        let _lease = super::plugins::lease("onlyoffice")?;
        start()?;
    }
    eprintln!(
        "office_open {request_id} service_ready ms={}",
        service_started.elapsed().as_millis()
    );
    let (mut current_root, current_rel) = resolve_source(&db::knowledge_connection()?)?;
    if current_root.path != source_root
        || current_rel != rel
        || files::snapshot_entity_id(&files::open_snapshot(&mut current_root, &rel)?)?
            != source_entity
    {
        return Err("Office原件或知识库已变化，请重新打开".into());
    }
    open_task::checkpoint()?;
    // Legacy conversion must keep the service running until it receives the output.
    let _lease = if converted {
        Some(super::plugins::lease("onlyoffice")?)
    } else {
        None
    };
    let sid = uuid::Uuid::new_v4().to_string();
    let work = open_task::WorkDir::new(&base()?.join("sessions-v2"))?;
    let output_format = if converted {
        target(&source_format).to_owned()
    } else {
        source_format.clone()
    };
    let output_rel = if converted {
        Path::new(&rel)
            .with_extension(&output_format)
            .to_string_lossy()
            .replace('\\', "/")
    } else {
        rel.clone()
    };
    let (view, session, origin, bridge, secret) = {
        let runtime = runtime().lock().map_err(|_| "Office运行锁不可用")?;
        let r = runtime.as_ref().ok_or("Office服务不可用")?;
        let (origin, bridge, secret) = (r.origin.clone(), r.bridge.clone(), r.secret.clone());
        let view = SessionView {
            session_id: sid.clone(),
            url: format!("{bridge}/session/{sid}/host"),
            phase: "loading".into(),
            error: String::new(),
            relative_uri: output_rel.clone(),
            hash: prepared.hash.clone(),
            saved: 0,
            converted,
            ready: false,
            has_inert_objects: prepared.charts.has_inert_objects(),
        };
        let document_type = match output_format.as_str() {
            "xls" | "xlsx" => "cell",
            "ppt" | "pps" | "pot" | "pptx" => "slide",
            _ => "word",
        };
        let read_key = if editing {
            None
        } else {
            let identity =
                json!([id, source_root, rel, source_entity, prepared.revision]).to_string();
            let cached = r
                .read_keys
                .lock()
                .map_err(|_| "Office只读缓存不可用")?
                .get(&identity);
            if cached.is_some() {
                eprintln!(
                    "office_open {request_id} reader_key_hit ms={}",
                    opened.elapsed().as_millis()
                );
            }
            Some(ReadKey {
                keys: r.read_keys.clone(),
                identity,
                key: cached.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
            })
        };
        let key = read_key
            .as_ref()
            .map(|cache| cache.key.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let mut config = json!({
            "document": {"fileType":output_format,"key":key,
                "title":Path::new(&output_rel).file_name().and_then(|s|s.to_str()).unwrap_or("Office"),
                "url":format!("{bridge}/session/{sid}/file"),
                "permissions":{"edit":editing,"download":false,"print":false,"comment":editing,"review":editing}},
            "documentType":document_type,"type":"desktop","width":"100%","height":"100%",
            "editorConfig":{"mode":if editing{"edit"}else{"view"},"lang":"zh",
                "user":{"id":if editing { "local-owner".into() } else { sid.clone() },"name":"本机用户"},
                "customization":{"autosave":editing,"forcesave":editing,"plugins":false,"macros":false,"comments":editing,"integrationMode":"embed"}}
        });
        if editing {
            config["editorConfig"]["callbackUrl"] =
                json!(format!("{bridge}/session/{sid}/callback"));
        }
        let session = Arc::new(Mutex::new(Session {
            view: view.clone(),
            owner,
            library: id,
            note: note_id,
            source_rel: rel,
            source_hash: prepared.hash.clone(),
            source_entity,
            source_root,
            input: prepared.input.clone(),
            prepared,
            format: output_format.clone(),
            edit: editing,
            work,
            config,
            secret: secret.clone(),
            origin: origin.clone(),
            closed: false,
            last_output: String::new(),
            opened,
            request_id: request_id.into(),
            read_key,
        }));
        let mut all = sessions().lock().map_err(|_| "Office会话锁不可用")?;
        open_task::checkpoint()?;
        if all.len() >= 16 {
            return Err("已有16份Office会话，请先关闭其中一份".into());
        }
        all.insert(sid.clone(), session.clone());
        (view, session, origin, bridge, secret)
    };
    drop(file);
    let result = (|| {
        if converted {
            let conversion = json!({"async":false,"filetype":source_format,"key":uuid::Uuid::new_v4().to_string(),
                "outputtype":output_format,"url":format!("{bridge}/session/{sid}/file")});
            let mut request = conversion.clone();
            request["token"] = json!(signed(&conversion, &secret)?);
            let response = agent()
                .post(&format!("{origin}/ConvertService.ashx"))
                .send_json(request)
                .map_err(|e| e.to_string())?;
            let result: Value = response.into_json().map_err(|e| e.to_string())?;
            let output = result["fileUrl"]
                .as_str()
                .ok_or_else(|| format!("Office副本转换失败：{}", result["error"]))?;
            open_task::checkpoint()?;
            let path = session
                .lock()
                .map_err(|_| "Office会话锁不可用")?
                .work
                .path
                .join(format!("converted.{output_format}"));
            local_download(&origin, output, &path)?;
            session.lock().map_err(|_| "Office会话锁不可用")?.input = path;
        }
        open_task::checkpoint()?;
        Ok(view)
    })();
    if result.is_err() {
        if let Ok(mut all) = sessions().lock() {
            all.remove(&sid);
        }
        drop(session);
        open_task::trim_cache();
    } else {
        eprintln!(
            "office_open {request_id} session_created ms={}",
            opened.elapsed().as_millis()
        );
    }
    result
}

fn session(owner: &str, id: &str) -> Result<Arc<Mutex<Session>>, String> {
    let s = sessions()
        .lock()
        .map_err(|_| "Office会话锁不可用")?
        .get(id)
        .cloned()
        .ok_or("Office会话已结束")?;
    if s.lock().map_err(|_| "Office会话锁不可用")?.owner != owner {
        return Err("Office会话不属于当前窗口".into());
    }
    Ok(s)
}
#[tauri::command]
pub async fn kb_onlyoffice_session(
    webview: tauri::Webview,
    session_id: String,
) -> Result<SessionView, String> {
    let owner = webview.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let item = session(&owner, &session_id)?;
        let mut held = item.lock().map_err(|_| "Office会话锁不可用")?;
        if held.view.phase == "loading" && held.opened.elapsed() >= open_task::OPEN_LIMIT {
            held.view.phase = "error".into();
            held.view.error = "OFFICE_OPEN_TIMEOUT: 文档未能在规定时间内就绪，请重新打开。".into();
            if let Some(key) = &held.read_key {
                key.invalidate();
            }
        }
        Ok(held.view.clone())
    })
    .await
    .map_err(|e| e.to_string())?
}
// A mode transition completes only after a signed callback commits the file.
fn flush_session(item: &Arc<Mutex<Session>>) -> Result<(), String> {
    let (origin, secret, key, prior, saved) = {
        let s = item.lock().map_err(|_| "Office会话锁不可用")?;
        if !s.edit || (!s.view.ready && s.view.phase != "dirty" && s.view.phase != "saving") {
            return Ok(());
        }
        (
            s.origin.clone(),
            s.secret.clone(),
            s.config["document"]["key"].clone(),
            s.view.phase.clone(),
            s.view.saved,
        )
    };
    let command = json!({"c":"forcesave","key":key});
    let mut body = command.clone();
    body["token"] = json!(signed(&command, &secret)?);
    let result: Value = agent()
        .post(&format!("{origin}/coauthoring/CommandService.ashx"))
        .send_json(body.clone())
        .map_err(|e| format!("保存请求失败：{e}，当前编辑保留"))?
        .into_json()
        .map_err(|e| e.to_string())?;
    let mut code = result["error"].as_i64().unwrap_or(-1);
    // 编辑器已标记修改但服务端尚未收到同步时，命令服务会返回4；短暂重试后再等待签名回调。
    if code == 4 && ["dirty", "saving", "error"].contains(&prior.as_str()) {
        for _ in 0..12 {
            std::thread::sleep(Duration::from_millis(250));
            let retry: Value = agent()
                .post(&format!("{origin}/coauthoring/CommandService.ashx"))
                .send_json(body.clone())
                .map_err(|e| format!("保存请求失败：{e}，当前编辑保留"))?
                .into_json()
                .map_err(|e| e.to_string())?;
            code = retry["error"].as_i64().unwrap_or(-1);
            if code != 4 {
                break;
            }
        }
    }
    if code == 4 && !["dirty", "saving", "error"].contains(&prior.as_str()) {
        return Ok(());
    }
    if code != 0 && code != 4 {
        return Err(format!("文档保存尚未就绪（{code}），请保留编辑并重试"));
    }
    eprintln!("office_flush command_code={code}");
    let start = Instant::now();
    loop {
        {
            let s = item.lock().map_err(|_| "Office会话锁不可用")?;
            if s.view.phase == "error" {
                return Err(s.view.error.clone());
            }
            if s.view.saved > saved && s.view.phase == "saved" {
                return Ok(());
            }
        }
        if start.elapsed() > Duration::from_secs(30) {
            return Err("等待原件保存超时，当前编辑与恢复副本保留，请重试保存".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
#[tauri::command]
pub async fn kb_onlyoffice_save(
    webview: tauri::Webview,
    session_id: String,
) -> Result<SessionView, String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        flush_session(&item)?;
        let view = item.lock().map_err(|_| "Office会话锁不可用")?.view.clone();
        Ok(view)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn kb_onlyoffice_close(
    webview: tauri::Webview,
    session_id: String,
) -> Result<(), String> {
    let item = session(webview.label(), &session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        flush_session(&item)?;
        let mut s = item.lock().map_err(|_| "Office会话锁不可用")?;
        if s.edit
            && (s.view.ready || s.view.phase != "error")
            && ["dirty", "saving", "error"].contains(&s.view.phase.as_str())
        {
            return Err("文档仍有未落盘修改，请先保存；当前编辑保留".into());
        }
        s.closed = true;
        drop(s);
        sessions()
            .lock()
            .map_err(|_| "Office会话锁不可用")?
            .remove(&session_id);
        drop(item);
        open_task::trim_cache();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
pub fn close_window(owner: &str) {
    open_task::cancel_window(owner);
    if let Ok(mut ss) = sessions().lock() {
        ss.retain(|_, s| {
            s.lock()
                .map(|mut s| {
                    if s.owner != owner {
                        return true;
                    }
                    if s.edit && ["dirty", "saving", "error"].contains(&s.view.phase.as_str()) {
                        s.work.keep();
                    }
                    false
                })
                .unwrap_or(true)
        });
    }
    if owner == "main" {
        open_task::shutdown_cache();
        if let Ok(mut r) = runtime().lock() {
            *r = None;
        }
    }
}

pub(crate) fn save_window(owner: &str) -> Result<(), String> {
    let owned: Vec<_> = sessions()
        .lock()
        .map_err(|_| "Office会话锁不可用")?
        .values()
        .filter(|s| {
            s.lock()
                .map(|s| s.owner == owner && s.edit && !s.closed)
                .unwrap_or(false)
        })
        .cloned()
        .collect();
    for item in owned {
        flush_session(&item)?;
    }
    Ok(())
}

fn bridge_start(
    listener: TcpListener,
    alive: Arc<AtomicBool>,
    origin: String,
    secret: String,
) -> Result<(), String> {
    let server = tiny_http::Server::from_listener(listener, None).map_err(|e| e.to_string())?;
    let count = Arc::new(AtomicUsize::new(0));
    std::thread::spawn(move || {
        while alive.load(Ordering::Acquire) {
            match server.recv_timeout(Duration::from_millis(300)) {
                Ok(Some(request)) => {
                    if count.fetch_add(1, Ordering::AcqRel) >= 12 {
                        count.fetch_sub(1, Ordering::Release);
                        let _ = request.respond(tiny_http::Response::empty(503));
                        continue;
                    }
                    let count = count.clone();
                    let origin = origin.clone();
                    let secret = secret.clone();
                    std::thread::spawn(move || {
                        handle(request, &origin, &secret);
                        count.fetch_sub(1, Ordering::Release);
                    });
                }
                Ok(None) => {}
                Err(_) => break,
            }
        }
    });
    Ok(())
}
fn respond(request: tiny_http::Request, status: u16, mime: &str, bytes: Vec<u8>) {
    let mut response = tiny_http::Response::from_data(bytes).with_status_code(status);
    for (k, v) in [
        ("Content-Type", mime),
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"),
    ] {
        if let Ok(h) = tiny_http::Header::from_bytes(k, v) {
            response.add_header(h);
        }
    }
    let _ = request.respond(response);
}
fn handle(mut request: tiny_http::Request, origin: &str, secret: &str) {
    let url = request.url().to_string();
    let p: Vec<_> = url.split('/').collect();
    if p.len() != 4 || p[1] != "session" {
        respond(request, 404, "text/plain", b"Not found".to_vec());
        return;
    }
    let item = sessions().lock().ok().and_then(|ss| ss.get(p[2]).cloned());
    let Some(item) = item else {
        respond(request, 404, "text/plain", b"Session expired".to_vec());
        return;
    };
    let action = p[3];
    if action == "callback" && request.method() == &tiny_http::Method::Post {
        let mut bytes = Vec::new();
        if request
            .as_reader()
            .take(65537)
            .read_to_end(&mut bytes)
            .is_err()
            || bytes.len() > 65536
        {
            respond(request, 413, "application/json", b"{\"error\":1}".to_vec());
            return;
        }
        let body: Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => {
                respond(request, 400, "application/json", b"{\"error\":1}".to_vec());
                return;
            }
        };
        let auth = request
            .headers()
            .iter()
            .find(|h| h.field.equiv("Authorization"))
            .map(|h| h.value.as_str().trim_start_matches("Bearer ").to_string());
        let token = body["token"].as_str().map(str::to_string).or(auth);
        let result = (|| {
            let payload = verified(token.as_deref().ok_or("缺少回调签名")?, secret)?;
            let payload = payload.get("payload").unwrap_or(&payload);
            if payload["key"] != body["key"]
                || payload["status"] != body["status"]
                || payload.get("url") != body.get("url")
            {
                return Err("回调签名内容不匹配".into());
            }
            let mut s = item.lock().map_err(|_| "Office会话锁不可用")?;
            if s.origin != origin
                || s.secret != secret
                || s.config["document"]["key"] != body["key"]
                || s.closed
            {
                return Err("回调会话不匹配或已结束".into());
            }
            match body["status"].as_u64().unwrap_or(0) {
                2 | 6 => {
                    if !s.edit {
                        return Err("阅读会话拒绝写入".into());
                    }
                    let output = body["url"].as_str().ok_or("保存结果缺少地址")?;
                    s.view.phase = "saving".into();
                    let result = commit(&mut s, output);
                    if result.is_ok() {
                        s.last_output = output.to_string();
                    }
                    if let Err(error) = result {
                        s.view.phase = "error".into();
                        s.view.error = error.clone();
                        persist(&mut s);
                        return Err(error);
                    }
                }
                3 | 7 => {
                    s.view.phase = "error".into();
                    s.view.error = "Office保存失败，恢复副本保留".into();
                    persist(&mut s);
                }
                1 | 4 => {}
                _ => {}
            }
            Ok::<_, String>(())
        })();
        let ok = result.is_ok();
        if let Err(error) = result {
            eprintln!("ONLYOFFICE callback: {error}");
        }
        respond(
            request,
            if ok { 200 } else { 403 },
            "application/json",
            if ok {
                b"{\"error\":0}".to_vec()
            } else {
                b"{\"error\":1}".to_vec()
            },
        );
        return;
    }
    if request.method() != &tiny_http::Method::Get
        && !(action == "event" && request.method() == &tiny_http::Method::Post)
    {
        respond(request, 405, "text/plain", vec![]);
        return;
    }
    let mut s = match item.lock() {
        Ok(s) => s,
        Err(_) => {
            respond(request, 503, "text/plain", vec![]);
            return;
        }
    };
    if s.closed {
        respond(request, 410, "text/plain", vec![]);
        return;
    }
    match action {
        "file" => {
            let path = s.input.clone();
            let _prepared = s.prepared.clone();
            eprintln!(
                "office_open {} service_file_request ms={}",
                s.request_id,
                s.opened.elapsed().as_millis()
            );
            drop(s);
            match fs::File::open(path) {
                Ok(file) => {
                    let mut response = tiny_http::Response::from_file(file);
                    for (key, value) in [
                        ("Content-Type", "application/octet-stream"),
                        ("Cache-Control", "no-store"),
                        ("X-Content-Type-Options", "nosniff"),
                    ] {
                        if let Ok(header) = tiny_http::Header::from_bytes(key, value) {
                            response.add_header(header);
                        }
                    }
                    let _ = request.respond(response);
                }
                Err(_) => respond(request, 410, "text/plain", b"Document expired".to_vec()),
            }
        }
        "host" => {
            let mut config = s.config.clone();
            config["token"] = json!(signed(&s.config, secret).unwrap_or_default());
            let config = config.to_string().replace('<', "\\u003c");
            let sid = p[2];
            let html = format!(
                r#"<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>html,body,#editor{{height:100%;width:100%;margin:0;overflow:hidden}}</style><div id="editor"></div><script src="{origin}/web-apps/apps/api/documents/api.js"></script><script>const config={config};const emit=(name,value)=>{{const body=JSON.stringify({{name,value}});const send=(n)=>fetch('/session/{sid}/event',{{method:'POST',headers:{{'Content-Type':'application/json'}},body}}).then((r)=>{{if(!r.ok)throw Error('retry')}}).catch(()=>{{if(n<8)setTimeout(()=>send(n+1),300*(n+1))}});send(0)}};config.events={{onDocumentReady:()=>emit('ready'),onDocumentStateChange:e=>emit(e.data?'dirty':'sync'),onError:e=>emit('error',e.data?.errorDescription||'Office读取失败')}};window.doc=new DocsAPI.DocEditor('editor',config);</script></html>"#
            );
            respond(request, 200, "text/html; charset=utf-8", html.into_bytes());
        }
        "event" => {
            let mut text = String::new();
            let _ = request.as_reader().take(8192).read_to_string(&mut text);
            if let Ok(v) = serde_json::from_str::<Value>(&text) {
                match v["name"].as_str() {
                    Some("ready") => {
                        if s.view.phase == "loading" {
                            s.view.ready = true;
                            s.view.phase = if s.edit { "saved" } else { "reading" }.into();
                            eprintln!(
                                "office_open {} document_ready ms={}",
                                s.request_id,
                                s.opened.elapsed().as_millis()
                            );
                            if let Some(key) = &s.read_key {
                                key.remember();
                            }
                        }
                    }
                    Some("dirty") => {
                        if s.edit && s.view.phase != "error" {
                            s.view.phase = "dirty".into();
                        }
                    }
                    Some("error") => {
                        if let Some(key) = &s.read_key {
                            key.invalidate();
                        }
                        s.view.phase = "error".into();
                        s.view.error = v["value"]
                            .as_str()
                            .unwrap_or("Office读取失败")
                            .chars()
                            .take(1000)
                            .collect();
                    }
                    _ => {}
                }
            }
            respond(request, 200, "application/json", b"{}".to_vec());
        }
        _ => respond(request, 404, "text/plain", vec![]),
    }
}
fn persist(s: &mut Session) {
    if s.view.phase == "error" {
        s.work.keep();
    }
    let _=fs::write(s.work.path.join("session.json"),json!({"libraryId":s.library,"noteId":s.note,"source":s.source_rel,"target":s.view.relative_uri,"expectedHash":s.source_hash,"phase":s.view.phase,"error":s.view.error,"saved":s.view.saved}).to_string());
}
fn commit(s: &mut Session, url: &str) -> Result<(), String> {
    let output = s
        .work
        .path
        .join(format!("output-{}.{}", uuid::Uuid::new_v4(), s.format));
    let hash = local_download(&s.origin, url, &output)?;
    super::preview::check_office(
        &mut fs::File::open(&output).map_err(|e| e.to_string())?,
        &s.format,
    )?;
    let (output, hash) = if s.prepared.charts.is_empty() {
        (output, hash)
    } else {
        let restored = s
            .work
            .path
            .join(format!("restored-{}.{}", uuid::Uuid::new_v4(), s.format));
        super::preview::chart_links::restore(&s.prepared.charts, &output, &restored, &s.format)?;
        let mut file = fs::File::open(&restored).map_err(|_| "READ_FAILED")?;
        let hash = files::office_stream::copy_hash(&mut file, &mut std::io::sink())?;
        (restored, hash)
    };
    let _mutation = files::MUTATION.lock().map_err(|_| "知识操作锁不可用")?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut root = writable_diagram_root(conn, &s.library)?;
    if root.path != s.source_root {
        return Err("知识库根已改变，编辑副本保留".into());
    }
    let (rel, _) = resolve(conn, &mut root, &s.library, &s.note)?;
    if rel != s.source_rel {
        return Err("原件路径已改变，编辑副本保留".into());
    }
    if files::snapshot_file_identity(&root.file(&rel)?)? != s.source_entity {
        return Err("原件身份改变，拒绝覆盖；编辑副本保留".into());
    }
    if files::office_stream::source_hash(&mut root, &rel)? != s.source_hash {
        return Err("原件已被外部修改：hash冲突，编辑副本保留".into());
    }
    if s.view.converted {
        let expected = if s.view.saved == 0 {
            None
        } else {
            Some(s.view.hash.as_str())
        };
        files::office_stream::commit(&mut root, &s.view.relative_uri, expected, &output)?;
    } else {
        // Even unchanged output rechecks the original version under an exclusive handle.
        files::office_stream::commit(&mut root, &rel, Some(&s.source_hash), &output)?;
        s.source_hash = hash.clone();
        s.source_entity = files::snapshot_file_identity(&root.file(&rel)?)?;
    }
    s.view.hash = hash;
    s.view.saved += 1;
    s.view.phase = "saved".into();
    s.view.error.clear();
    persist(s);
    Ok(())
}

#[cfg(test)]
#[path = "kb_onlyoffice_session_view_tests.rs"]
mod session_view_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plugin_package_and_unpacker_both_have_update_accelerators() {
        let originals: Vec<String> = PACKAGE_URLS.iter().map(|url| url.to_string()).collect();
        let urls = crate::updater::accelerated_download_urls(&originals);
        assert!(urls.len() > originals.len());
        assert_eq!(urls[0], PACKAGE_URLS[0]);
        let tool = crate::updater::accelerated_download_urls(&[TOOL_URL.into()]);
        assert!(tool.len() > 1);
        assert_eq!(tool[0], TOOL_URL);
        assert!(crate::updater::is_sha256(PACKAGE_HASH));
        assert!(crate::updater::is_sha256(TOOL_HASH));
    }

    /// Explicit real-network verification, never uses the installed runtime or cached files.
    /// Exclude direct GitHub to prove the same update accelerators can deliver both assets.
    #[test]
    #[ignore]
    fn plugin_accelerated_download_real_packages() {
        let dir = std::env::var_os("NESTCRAFT_TEST_PLUGIN_DOWNLOAD_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                std::env::temp_dir().join(format!("plugin-network-{}", uuid::Uuid::new_v4()))
            });
        fs::create_dir_all(&dir).unwrap();
        let mut results = Vec::new();
        for (name, originals, expected_hash, expected_size) in [
            (
                "onlyoffice-documentserver.exe",
                PACKAGE_URLS.to_vec(),
                PACKAGE_HASH,
                PACKAGE_SIZE,
            ),
            ("innounp.zip", vec![TOOL_URL], TOOL_HASH, 621366),
        ] {
            let raw: Vec<String> = originals.iter().map(|url| url.to_string()).collect();
            let urls: Vec<String> = crate::updater::accelerated_download_urls(&raw)
                .into_iter()
                .filter(|url| !url.starts_with("https://github.com/"))
                .collect();
            let path = dir.join(name);
            assert!(!path.exists(), "must use a fresh directory, no cache reuse");
            let started = Instant::now();
            let mut last = 0;
            let fetched = crate::updater::accelerated_fetch(
                &urls,
                &path,
                expected_hash,
                expected_size,
                &mut |url, done, _, _| {
                    if done >= last + 64 * 1024 * 1024 || done == expected_size {
                        eprintln!("{name}: {done}/{expected_size} via {url}");
                        last = done;
                    }
                },
            )
            .unwrap_or_else(|error| panic!("{name}: {error}"));
            let actual_hash = super::super::semantic::install::sha256_file(&path).unwrap();
            assert_eq!(actual_hash, expected_hash);
            assert_eq!(fetched.bytes, expected_size);
            assert!(
                !originals.contains(&fetched.url.as_str()),
                "expected accelerated source"
            );
            assert!(!path.with_extension("part").exists());
            results.push(json!({"name":name,"url":fetched.url,"bytes":fetched.bytes,"sha256":actual_hash,"seconds":started.elapsed().as_secs_f64(),"candidates":urls}));
            fs::write(
                dir.join("network-results.json"),
                serde_json::to_vec_pretty(&results).unwrap(),
            )
            .unwrap();
        }
        println!("plugin network evidence: {}", dir.display());
    }
    #[test]
    fn signature_rejects_changes_and_expired_tokens() {
        let value = json!({"key":"k","status":6,"url":"http://127.0.0.1/cache/files/a"});
        let token = signed(&value, "secret").unwrap();
        assert_eq!(verified(&token, "secret").unwrap(), value);
        assert!(verified(&token, "wrong").is_err());
        assert!(verified(&signed(&json!({"exp":1}), "secret").unwrap(), "secret").is_err());
        assert!(verified("a.b.c", "secret").is_err());
    }
    #[test]
    fn callbacks_cannot_download_arbitrary_urls() {
        for url in [
            "http://127.0.0.1:1234.evil/cache/files/a",
            "http://evil/cache/files/a",
            "file:///tmp/a",
            "http://127.0.0.1:1234/internal/a",
        ] {
            assert!(
                local_download("http://127.0.0.1:1234", url, Path::new("must-not-create")).is_err()
            );
        }
    }
    #[test]
    fn legacy_write_targets_are_new_files() {
        assert_eq!(target("doc"), "docx");
        assert_eq!(target("xls"), "xlsx");
        assert_eq!(target("ppt"), "pptx");
        assert_eq!(target("rtf"), "docx");
        assert_eq!(target("docx"), "docx");
    }
}
