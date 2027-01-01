//! CLI SDK 目录、检测和安装任务。
//! CR-139 的新增执行器检测独立于原有运行入口，受管 DSH 以版本代次安装。

use crate::db;
use crate::models::{new_id, now_ms, SdkJob, SdkState};
use rusqlite::OptionalExtension;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tokio::process::Command;

mod catalog;
mod managed;
mod native;
mod npm;

pub use catalog::{
    ensure_executor_surface, executor_descriptor, executor_readiness, ExecutorInstance,
    ExecutorSurface,
};
use catalog::{ExecutorDescriptor, ExecutorReadiness, EXECUTORS};

/// 内置执行器目录的唯一只读入口；调用方再按 enabled/就绪状态过滤。
pub(crate) fn built_in_executor_ids() -> Vec<&'static str> {
    EXECUTORS.iter().map(|descriptor| descriptor.id).collect()
}

fn legacy_package(id: &str) -> Option<&'static str> {
    executor_descriptor(id)
        .filter(|descriptor| descriptor.legacy)?
        .install_channels[0]
        .package
}

fn spawn_cmd(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
}

/// 任务注册表（进程内）。sdkId -> 运行中任务（单 CLI 同时只允许一个非终态任务）。
#[derive(Clone)]
struct JobEntry {
    job: Arc<Mutex<SdkJob>>,
    abort: Arc<tokio::sync::watch::Sender<bool>>,
}

static JOBS: Mutex<BTreeMap<String, JobEntry>> = Mutex::new(BTreeMap::new());
static RUNNING_BY_SDK: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

fn job_log(job: &Arc<Mutex<SdkJob>>, line: String) {
    let mut j = job.lock().unwrap();
    if j.logs.len() >= 800 {
        j.logs.remove(0);
    }
    j.logs.push(line.chars().take(4000).collect());
    j.updated_at = now_ms();
}

fn seed_sdk_rows() -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    seed_sdk_rows_in(conn)
}

fn seed_sdk_rows_in(conn: &rusqlite::Connection) -> Result<(), String> {
    for descriptor in EXECUTORS {
        let package = descriptor
            .install_channels
            .iter()
            .find_map(|channel| channel.package)
            .unwrap_or("");
        conn.execute(
            "INSERT OR IGNORE INTO cli_sdk (id, package, enabled, installState, updatedAt) VALUES (?1,?2,1,'unknown',?3)",
            rusqlite::params![descriptor.id, package, now_ms()],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 启动时播种 SDK 行（lib.rs setup 调用）。
pub fn seed_sdk_rows_pub() -> Result<(), String> {
    seed_sdk_rows()
}

/// 冒烟模式：SMOKE_MOCKBIN 下钉扎的 mock CLI（优先于真实检测，保证会话链路确定性）。
fn smoke_mock_path(id: &str) -> Option<String> {
    let dir = std::env::var_os("SMOKE_MOCKBIN")?;
    let p = std::path::Path::new(&dir).join(format!("{}.exe", id));
    if p.is_file() {
        Some(p.to_string_lossy().to_string())
    } else {
        None
    }
}

/// 检测单个 CLI：冒烟模式优先 mock 钉扎；否则优先 npm 全局列表，再兜底 `--version`。
async fn detect_one(id: &str) -> SdkState {
    if let Some(mp) = smoke_mock_path(id) {
        return SdkState {
            enabled: true,
            id: id.to_string(),
            install_state: "installed".into(),
            package: legacy_package(id).unwrap_or_default().to_string(),
            path: Some(mp),
            version: Some("9.9.9-mock".into()),
        };
    }
    let pkg = legacy_package(id).unwrap_or_default().to_string();
    let mut state = SdkState {
        enabled: true,
        id: id.to_string(),
        install_state: "not-installed".into(),
        package: pkg,
        path: None,
        version: None,
    };
    // npm ls -g --depth=0 --json
    let mut cmd = Command::new(crate::util::resolve_command("npm"));
    cmd.args(["ls", "-g", "--depth=0", "--json"]);
    spawn_cmd(&mut cmd);
    if let Ok(out) = cmd.output().await {
        if out.status.success() {
            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                if let Some(deps) = v.get("dependencies").and_then(|d| d.as_object()) {
                    let pkg_name = &state.package;
                    if let Some(info) = deps.get(pkg_name) {
                        state.install_state = "installed".into();
                        state.version = info
                            .get("version")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string());
                        if let Some(bin) = info.get("path").and_then(|x| x.as_str()) {
                            state.path = Some(bin.to_string());
                        }
                    }
                }
            }
        }
    }
    // 登记 PATH 解析出的可执行路径（供会话适配器直接使用）
    if state.install_state == "installed" {
        state.path = Some(crate::util::resolve_command(id));
    }
    // 兜底：直接 --version
    if state.install_state != "installed" {
        let mut cmd = Command::new(crate::util::resolve_command(id));
        cmd.arg("--version");
        spawn_cmd(&mut cmd);
        if let Ok(out) = cmd.output().await {
            if out.status.success() {
                let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !ver.is_empty() {
                    state.install_state = "installed".into();
                    state.version = Some(ver.lines().next().unwrap_or("").trim().to_string());
                }
            }
        }
    }
    state
}

#[tauri::command]
pub async fn sdk_list() -> Result<Vec<SdkState>, String> {
    seed_sdk_rows()?;
    let mut out = Vec::new();
    // 存量任务等仍消费此兼容 IPC。设置管理用 sdk_snapshot 的目录。
    for descriptor in EXECUTORS.iter().filter(|descriptor| descriptor.legacy) {
        let mut st = detect_one(descriptor.id).await;
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        persist_detection(conn, &mut st)?;
        out.push(st);
    }
    Ok(out)
}

/// 缓存快照（CR-059 D5/E4）：只读 DB 已持久化的检测结果，不 spawn 任何 npm 进程。
/// 首帧用它渲染上次缓存；随后由前端并发调用 `sdk_detect_one` 逐项刷新。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdkSnapshot {
    pub states: Vec<SdkState>,
    /// 上次检测时间（毫秒时间戳）；unknown 表示从未成功检测。
    pub checked_at: i64,
    pub catalog_version: &'static str,
    pub descriptors: &'static [ExecutorDescriptor],
    pub readiness: Vec<ExecutorReadiness>,
}

pub(crate) const DETECT_TTL_MS: i64 = 10 * 60 * 1000;

#[tauri::command]
pub fn sdk_snapshot() -> Result<SdkSnapshot, String> {
    seed_sdk_rows()?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    sdk_snapshot_in(conn)
}

fn sdk_snapshot_in(conn: &rusqlite::Connection) -> Result<SdkSnapshot, String> {
    let mut stmt = conn
        .prepare("SELECT id, package, enabled, installState, version, path, updatedAt FROM cli_sdk")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                SdkState {
                    enabled: r.get::<_, i64>(2)? != 0,
                    id: r.get(0)?,
                    install_state: r.get(3)?,
                    package: r.get(1)?,
                    path: r.get(5)?,
                    version: r.get(4)?,
                },
                r.get::<_, i64>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut states = Vec::new();
    let mut newest = 0i64;
    for row in rows {
        let (state, updated) = row.map_err(|e| e.to_string())?;
        if catalog::is_legacy_executor(&state.id) {
            newest = newest.max(updated);
            states.push(state);
        }
    }
    let mut readiness = Vec::with_capacity(EXECUTORS.len());
    for descriptor in EXECUTORS {
        if !descriptor.legacy {
            let record = catalog::load_record(conn, descriptor.id)?;
            states.push(catalog::project_state(conn, &record)?);
        }
        let value = executor_readiness(conn, descriptor.id)?;
        newest = newest.max(value.checked_at.unwrap_or(0));
        readiness.push(value);
    }
    Ok(SdkSnapshot {
        states,
        checked_at: newest,
        catalog_version: catalog::CATALOG_VERSION,
        descriptors: EXECUTORS,
        readiness,
    })
}

/// 单项检测（CR-059 D5/E4）：并发调用、逐项上屏；`force=false` 且缓存新鲜时直接短路。
#[tauri::command]
pub async fn sdk_detect_one(
    sdk_id: String,
    force: bool,
    configured_path: Option<String>,
) -> Result<SdkState, String> {
    seed_sdk_rows()?;
    let descriptor = executor_descriptor(&sdk_id).ok_or_else(|| format!("未知 SDK：{sdk_id}"))?;
    if !descriptor.legacy {
        return detect_external(&sdk_id, force, configured_path).await;
    }
    if configured_path.is_some() {
        return Err("现有 SDK 不支持在此修改可执行入口".into());
    }
    if !force {
        let fresh = {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            conn.query_row(
                "SELECT updatedAt FROM cli_sdk WHERE id=?1 AND installState != 'unknown'",
                [&sdk_id],
                |r| r.get::<_, i64>(0),
            )
            .ok()
            .filter(|at| now_ms() - at < DETECT_TTL_MS)
        };
        if let Some(at) = fresh {
            // 新鲜缓存：直接用持久化结果，不再 spawn npm/--version。
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            let state = conn
                .query_row(
                    "SELECT id, package, enabled, installState, version, path FROM cli_sdk WHERE id=?1",
                    [&sdk_id],
                    |r| {
                        Ok(SdkState {
                            enabled: r.get::<_, i64>(2)? != 0,
                            id: r.get(0)?,
                            install_state: r.get(3)?,
                            package: r.get(1)?,
                            path: r.get(5)?,
                            version: r.get(4)?,
                        })
                    },
                )
                .map_err(|e| e.to_string())?;
            let _ = at;
            return Ok(state);
        }
    }
    let mut st = detect_one(&sdk_id).await;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    persist_detection(conn, &mut st)?;
    Ok(st)
}

async fn detect_external(
    id: &str,
    force: bool,
    configured_path: Option<String>,
) -> Result<SdkState, String> {
    let reservation = reserve_operation(id)?;
    let mut record = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let record = catalog::load_record(conn, id)?;
        let fresh = record.last_attempt.as_ref().is_some_and(|attempt| {
            attempt.reason_code.is_none()
                && (0..DETECT_TTL_MS).contains(&(now_ms() - attempt.checked_at))
        });
        if !force && configured_path.is_none() && fresh {
            return catalog::project_state(conn, &record);
        }
        record
    };
    let root = db::data_dir()?;
    let expected = record.clone();
    if let Some(path) = configured_path {
        if path.is_empty() {
            record.configured_path = None;
        } else {
            if path.len() > 32768
                || path.contains('\0')
                || !std::path::Path::new(&path).is_absolute()
            {
                return Err("entryNotAbsolute：请选择绝对路径的可执行入口".into());
            }
            record.configured_path = Some(crate::util::normalize_display_path_str(&path));
        }
    }
    let path_changed = record.configured_path != expected.configured_path;
    if path_changed {
        record.revision = record.revision.saturating_add(1);
    }
    let record = catalog::detect_record(record, &root).await;
    if path_changed && record.configured_path.is_some() {
        if let Some(reason) = record
            .last_attempt
            .as_ref()
            .and_then(|attempt| attempt.reason_code.as_ref())
        {
            return Err(reason.clone()); // 保存新入口失败时保留上次生效配置。
        }
    }
    let state = publish_instance(&expected, &record)?;
    drop(reservation);
    Ok(state)
}

fn publish_instance(
    expected: &catalog::InstanceRecord,
    record: &catalog::InstanceRecord,
) -> Result<SdkState, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let current = catalog::load_record(&tx, &expected.executor_id)?;
    if serde_json::to_value(&current).map_err(|_| "EXECUTOR_CACHE_INVALID")?
        != serde_json::to_value(expected).map_err(|_| "EXECUTOR_CACHE_INVALID")?
    {
        return Err("EXECUTOR_INSTANCE_CHANGED：执行器实例已在另一操作中更新，请刷新后重试".into());
    }
    catalog::save_record(&tx, record)?;
    let state = catalog::project_state(&tx, record)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(state)
}

fn persist_detection(conn: &rusqlite::Connection, state: &mut SdkState) -> Result<(), String> {
    conn.execute(
        "UPDATE cli_sdk SET installState=?2, version=?3, path=?4, updatedAt=?5 WHERE id=?1",
        rusqlite::params![
            state.id,
            state.install_state,
            state.version,
            state.path,
            now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;
    // 检测只更新安装事实，启停始终使用当前持久化值（避免异步检测覆盖用户开关）。
    state.enabled = conn
        .query_row(
            "SELECT enabled FROM cli_sdk WHERE id=?1",
            [&state.id],
            |r| r.get::<_, i64>(0),
        )
        .map_err(|e| e.to_string())?
        != 0;
    Ok(())
}

fn npm_registry() -> Result<Option<String>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key='npmRegistry'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    Ok(value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty()))
}

fn apply_registry(command: &mut Command, registry: Option<&str>) {
    command.arg("--registry").arg(effective_registry(registry));
}

fn effective_registry(registry: Option<&str>) -> &str {
    registry
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("https://registry.npmjs.org")
}

fn npm_error_summary(output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(output);
    let code = text
        .lines()
        .filter_map(|line| {
            line.trim()
                .strip_prefix("npm error code ")
                .or_else(|| line.trim().strip_prefix("npm ERR! code "))
        })
        .last()?
        .trim();
    let detail = match code {
        "ETARGET" | "E404" => "当前安装源没有所选包版本，请检查 registry 或刷新版本列表",
        "EBADENGINE" => "当前 Node 或 npm 不满足所选包及依赖的版本要求，请更新运行时后重试",
        "EACCES" | "EPERM" => "安装目录无写入权限或文件被占用，请结束相关 CLI 后重试",
        "EINTEGRITY" => "下载内容完整性校验失败，请检查安装源并重试",
        "ECONNRESET" | "ECONNREFUSED" | "ETIMEDOUT" | "ENOTFOUND" | "EAI_AGAIN" => {
            "无法连接安装源，请检查网络或 registry 后重试"
        }
        "E401" | "E403" => "安装源拒绝访问，请检查该源的访问权限",
        _ => return None,
    };
    Some(format!("npm {code}：{detail}"))
}

async fn read_npm_stderr(mut stream: impl tokio::io::AsyncRead + Unpin) -> Vec<u8> {
    use tokio::io::AsyncReadExt;
    let mut tail = Vec::new();
    let mut buffer = [0u8; 4096];
    while let Ok(count) = stream.read(&mut buffer).await {
        if count == 0 {
            break;
        }
        tail.extend_from_slice(&buffer[..count]);
        if tail.len() > 16384 {
            tail.drain(..tail.len() - 16384);
        }
    }
    tail
}

/// 安装/卸载任务启动；返回 jobId，进度用 sdk_job 轮询。
struct OperationReservation {
    sdk_id: String,
    id: String,
    _disk_lock: Option<std::fs::File>,
}

impl Drop for OperationReservation {
    fn drop(&mut self) {
        let mut running = RUNNING_BY_SDK.lock().unwrap();
        if running.get(&self.sdk_id) == Some(&self.id) {
            running.remove(&self.sdk_id);
        }
    }
}

fn reserve_operation(sdk_id: &str) -> Result<OperationReservation, String> {
    let disk_lock = if executor_descriptor(sdk_id).is_some_and(|descriptor| !descriptor.legacy) {
        Some(lock_external_operation(&db::data_dir()?, sdk_id)?)
    } else {
        None
    };
    let mut running = RUNNING_BY_SDK.lock().unwrap();
    if running.contains_key(sdk_id) {
        return Err("该 SDK 已有进行中的任务".into());
    }
    let id = new_id("npm");
    running.insert(sdk_id.into(), id.clone());
    Ok(OperationReservation {
        sdk_id: sdk_id.into(),
        id,
        _disk_lock: disk_lock,
    })
}

fn lock_external_operation(root: &std::path::Path, sdk_id: &str) -> Result<std::fs::File, String> {
    lock_external(root, sdk_id, false)
}

fn lock_external(
    root: &std::path::Path,
    sdk_id: &str,
    shared: bool,
) -> Result<std::fs::File, String> {
    use std::fs::{OpenOptions, TryLockError};
    let root = root.canonicalize().map_err(|_| "SDK 数据目录不可访问")?;
    let path = root.join(format!(".sdk-executor-v1-{sdk_id}.lock"));
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // 不跟随 reparse point，持有期间也不共享删除权限。
        options.custom_flags(0x00200000).share_mode(3);
    }
    let file = options.open(&path).map_err(|_| "无法打开 SDK 操作锁")?;
    let metadata = file.metadata().map_err(|_| "无法核对 SDK 操作锁")?;
    if !metadata.is_file() || path.canonicalize().ok().as_ref() != Some(&path) {
        return Err("SDK 操作锁路径无效".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("SDK 操作锁路径无效".into());
        }
    }
    let result = if shared {
        file.try_lock_shared()
    } else {
        file.try_lock()
    };
    result.map_err(|error| match error {
        TryLockError::WouldBlock => "该 SDK 已有进行中的任务",
        TryLockError::Error(_) => "无法取得 SDK 操作锁",
    })?;
    Ok(file)
}

/// 运行期间持有共享锁及入口只读句柄；SDK 更新／卸载需独占同一锁。
/// 由 OS 释放崩溃进程的锁，不以可能遗留的 marker 证明仍有运行实例。
pub(crate) struct ExternalInstanceLease {
    pub instance: ExecutorInstance,
    pub program: std::path::PathBuf,
    pub args_prefix: Vec<String>,
    _operation: std::fs::File,
    _entries: Vec<std::fs::File>,
}

pub(crate) fn lease_external_instance(
    conn: &rusqlite::Connection,
    root: &std::path::Path,
    executor_id: &str,
    instance_id: &str,
    revision: u64,
) -> Result<ExternalInstanceLease, String> {
    let descriptor = executor_descriptor(executor_id).ok_or("UNKNOWN_EXECUTOR")?;
    if descriptor.legacy {
        return Err("非新增执行器无需外部运行租约".into());
    }
    let operation = lock_external(root, executor_id, true)?;
    let record = catalog::load_record(conn, executor_id)?;
    let readiness = catalog::executor_readiness(conn, executor_id)?;
    let instance = readiness.instance.ok_or("executorNotInstalled")?;
    if !readiness.enabled
        || readiness.install != "detected"
        || record.revision != revision
        || instance.instance_id != instance_id
        || instance.executor_id != executor_id
    {
        return Err("executorInstanceChanged：执行器入口或设置已改变，请重新检测".into());
    }
    let (program, args_prefix) = if record.configured_path.is_none() {
        if let Some(value) = &record.npm_install {
            let entry = npm::entry(root, value)?;
            (entry.program, entry.args_prefix)
        } else if let Some(value) = &record.native_install {
            (native::entry(root, value)?, vec![])
        } else if let Some(value) = &record.managed_install {
            let entry = managed::entry(root, value)?;
            (
                entry.node,
                vec![managed::node_argument_path(&entry.script)?
                    .to_string_lossy()
                    .into_owned()],
            )
        } else {
            (std::path::PathBuf::from(&instance.path), vec![])
        }
    } else {
        (std::path::PathBuf::from(&instance.path), vec![])
    };
    let path = std::path::PathBuf::from(&instance.path);
    let mut entries = Vec::new();
    for target in [&program, &path] {
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1).custom_flags(0x00200000);
        }
        let file = options
            .open(target)
            .map_err(|_| "executorEntryUnavailable")?;
        // CR-162：instance.path 已剥离 Windows verbatim 前缀，不能用
        // `target.canonicalize() == Some(target)` 直接比较（canonicalize 会再带 \\?\）。
        let canonical_same = target.canonicalize().ok().is_some_and(|canonical| {
            canonical == *target
                || crate::util::normalize_display_path_str(&canonical.to_string_lossy())
                    == target.to_string_lossy()
        });
        if !file
            .metadata()
            .map_err(|_| "executorEntryUnavailable")?
            .is_file()
            || !canonical_same
        {
            return Err("executorEntryChanged".into());
        }
        entries.push(file);
    }
    if managed::hash_file(&path, 512 * 1024 * 1024)? != instance.entry_hash {
        return Err("executorEntryChanged：执行器文件已改变，请重新检测".into());
    }
    Ok(ExternalInstanceLease {
        instance,
        program,
        args_prefix,
        _operation: operation,
        _entries: entries,
    })
}

fn register_job(
    reservation: &OperationReservation,
    kind: &str,
) -> (Arc<Mutex<SdkJob>>, tokio::sync::watch::Receiver<bool>) {
    let at = now_ms();
    let job = Arc::new(Mutex::new(SdkJob {
        created_at: at,
        error: None,
        id: reservation.id.clone(),
        kind: kind.into(),
        logs: vec![],
        phase: "queued".into(),
        sdk_id: reservation.sdk_id.clone(),
        updated_at: at,
    }));
    let (abort, receiver) = tokio::sync::watch::channel(false);
    JOBS.lock().unwrap().insert(
        reservation.id.clone(),
        JobEntry {
            abort: Arc::new(abort),
            job: job.clone(),
        },
    );
    (job, receiver)
}

fn managed_job_policy(
    id: &str,
    kind: &str,
    version: Option<&str>,
    channel: Option<&str>,
) -> Result<(), String> {
    npm::package(id)?;
    if kind != "install" {
        return Ok(());
    }
    let version = version.ok_or("请选择确切 npm 版本")?;
    if !npm::valid_version(version) {
        return Err("请选择确切 npm 版本".into());
    }
    let expected_channel = if version.contains('-') {
        "prerelease"
    } else {
        "stable"
    };
    if channel.unwrap_or("stable") != expected_channel {
        return Err("请选择对应版本通道；预发布版本需要显式选择预发布通道".into());
    }

    Ok(())
}

/// CR-162：新三款执行器也通过用户全局 npm 安装；不再有稳定/预发布通道区别。
fn global_job_policy(id: &str, kind: &str, version: Option<&str>) -> Result<(), String> {
    npm::package(id)?;
    if kind != "install" {
        return Ok(());
    }
    let version = version.ok_or("请选择确切 npm 版本")?;
    if !npm::valid_version(version) {
        return Err("请选择确切 npm 版本".into());
    }
    Ok(())
}

fn launch_global_npm_job(id: &str, kind: &str, version: Option<&str>) -> Result<String, String> {
    global_job_policy(id, kind, version)?;
    let id = id.to_string();
    let kind = kind.to_string();
    let package = npm::package(&id)?.0.to_string();
    let requested = version.map(ToOwned::to_owned);
    let registry = npm_registry()?;
    let reservation = reserve_operation(&id)?;
    let root = db::data_dir()?;
    let job_id = reservation.id.clone();
    let (job, mut abort) = register_job(&reservation, &kind);
    tokio::spawn(async move {
        let _reservation = reservation;
        {
            let mut current = job.lock().unwrap();
            current.phase = "running".into();
            current.updated_at = now_ms();
        }
        let target = match &requested {
            Some(version) => format!("{package}@{version}"),
            None => package.clone(),
        };
        job_log(&job, format!("npm {kind} -g · {target}"));
        let result = async {
            if let Some(version) = &requested {
                // 保留所选精确版本的 engines.node 预检；不满足时拒绝安装，不改动现有实例。
                npm::precheck_node(&root, &id, version, &mut abort).await?;
            }
            let action = if kind == "install" {
                "install"
            } else {
                "uninstall"
            };
            run_legacy_job(action, &target, registry.as_deref(), &mut abort).await
        }
        .await;
        if result.is_ok() {
            if let Err(error) = after_global_npm_job(&root, &id, &kind).await {
                job_log(
                    &job,
                    format!("全局 npm 任务完成，刷新本地记录失败：{error}"),
                );
            }
        }
        settle_job(&job, result);
        cleanup_jobs();
    });
    Ok(job_id)
}

/// 全局 npm 安装/卸载成功后的本地记录收敛：清掉旧应用私有安装记录与自定义路径，
/// 重新检测全局入口并保存；历史私有代次（若有）在全局安装成功后安全回收。
async fn after_global_npm_job(root: &std::path::Path, id: &str, kind: &str) -> Result<(), String> {
    let before = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        catalog::load_record(conn, id)?
    };
    let has_private = before.npm_install.is_some()
        || before.managed_install.is_some()
        || before.native_install.is_some();
    if has_private {
        let root_owned = root.to_path_buf();
        let previous = before.clone();
        let _ = tokio::task::spawn_blocking(move || uninstall_record_files(&root_owned, &previous))
            .await;
    }
    if kind == "install" {
        let mut next = before;
        next.npm_install = None;
        next.managed_install = None;
        next.native_install = None;
        next.configured_path = None;
        let next = catalog::detect_record(next, root).await;
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        catalog::save_record(conn, &next)?;
    } else {
        let mut next = before;
        next.npm_install = None;
        next.managed_install = None;
        next.native_install = None;
        next.configured_path = None;
        next.last_success = None;
        next.last_attempt = None;
        next.revision = next.revision.saturating_add(1);
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        catalog::save_record(conn, &next)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn sdk_run_job(
    sdk_id: String,
    kind: String,
    version: Option<String>,
    channel: Option<String>,
) -> Result<String, String> {
    seed_sdk_rows()?;
    let descriptor = executor_descriptor(&sdk_id).ok_or_else(|| format!("未知 SDK：{sdk_id}"))?;
    if kind != "install" && kind != "uninstall" {
        return Err("任务类型必须是 install 或 uninstall".into());
    }
    // 冒烟模式禁止真实卸载（防止破坏用户已安装的 CLI）
    if kind == "uninstall" && std::env::var("SMOKE_MOCKBIN").is_ok() {
        return Err("冒烟模式禁止真实卸载".into());
    }
    if !descriptor.legacy {
        // CR-162：新三款与 Claude / Codex / Grok 一样走全局 npm；DSH 不再区分稳定/预览通道。
        let _ = channel;
        return launch_global_npm_job(&sdk_id, &kind, version.as_deref());
    }
    let pkg = legacy_package(&sdk_id).ok_or("SDK 包未登记")?.to_string();
    // 在注册任务之前读取设置，失败时无需清理占位。
    let registry = npm_registry()?;
    let reservation = reserve_operation(&sdk_id)?;
    let job_id = reservation.id.clone();
    let (job, mut abort_rx) = register_job(&reservation, &kind);

    let spec = match (&kind[..], &version) {
        ("install", Some(v)) if !v.is_empty() => format!("{}@{}", pkg, v),
        _ => pkg.clone(),
    };
    let (action, target) = if kind == "install" {
        ("install", spec)
    } else {
        ("uninstall", pkg.clone())
    };
    tokio::spawn(async move {
        let _reservation = reservation;
        {
            let mut current = job.lock().unwrap();
            current.phase = "running".into();
            current.updated_at = now_ms();
        }
        job_log(&job, format!("npm {action} · {pkg}"));
        let result = run_legacy_job(action, &target, registry.as_deref(), &mut abort_rx).await;
        settle_job(&job, result);
        cleanup_jobs();
    });

    Ok(job_id)
}

async fn run_legacy_job(
    action: &str,
    target: &str,
    registry: Option<&str>,
    abort: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<(), managed::JobError> {
    use std::process::Stdio;
    use tokio::time::{timeout, Duration};
    if *abort.borrow() {
        return Err(managed::JobError::Cancelled);
    }
    let mut command = Command::new(crate::util::resolve_command("npm"));
    command
        .args([action, "-g", target])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    apply_registry(&mut command, registry);
    spawn_cmd(&mut command);
    let mut child = command.spawn().map_err(|_| "npm 启动失败".to_string())?;
    let reader = child
        .stderr
        .take()
        .map(|stream| tokio::spawn(read_npm_stderr(stream)));
    let status = tokio::select! {
        biased;
        _ = abort.changed() => Err(managed::JobError::Cancelled),
        result = timeout(Duration::from_secs(10 * 60), child.wait()) => match result {
            Ok(Ok(status)) => Ok(status),
            Ok(Err(_)) => Err(managed::JobError::Failed("无法读取 npm 任务退出状态".into())),
            Err(_) => Err(managed::JobError::Timeout),
        },
    };
    if status.is_err() {
        let _ = child.start_kill();
        let _ = timeout(Duration::from_secs(3), child.wait()).await;
    }
    let stderr = if let Some(mut reader) = reader {
        match timeout(Duration::from_secs(2), &mut reader).await {
            Ok(Ok(bytes)) => bytes,
            _ => {
                reader.abort();
                Vec::new()
            }
        }
    } else {
        Vec::new()
    };
    match status {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(npm_error_summary(&stderr)
            .unwrap_or_else(|| format!("npm 退出码：{}", status.code().unwrap_or(-1)))
            .into()),
        Err(error) => {
            let _ = child.start_kill();
            let _ = timeout(Duration::from_secs(3), child.wait()).await;
            Err(error)
        }
    }
}

fn settle_job(job: &Arc<Mutex<SdkJob>>, result: Result<(), managed::JobError>) {
    let mut current = job.lock().unwrap();
    let (phase, error) = match result {
        Ok(()) => ("done", None),
        Err(managed::JobError::Cancelled) => ("cancelled", None),
        Err(managed::JobError::Timeout) => ("timeout", Some("安装任务等待超时".into())),
        Err(managed::JobError::Failed(error)) => ("failed", Some(error)),
    };
    current.phase = phase.into();
    current.error = error;
    current.updated_at = now_ms();
}

fn launch_managed_job(id: &str, kind: &str, version: Option<&str>) -> Result<String, String> {
    let reservation = reserve_operation(id)?;
    let root = db::data_dir()?;
    let expected = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        catalog::load_record(conn, id)?
    };
    if kind == "uninstall"
        && ((expected.managed_install.is_none()
            && expected.native_install.is_none()
            && expected.npm_install.is_none())
            || expected.configured_path.is_some())
    {
        return Err("只能卸载当前由应用管理的运行包".into());
    }
    if kind == "install" && expected.configured_path.is_some() {
        return Err("请先清除自定义入口，再切换到应用受管运行包".into());
    }
    let job_id = reservation.id.clone();
    let (job, mut abort) = register_job(&reservation, kind);
    let install = kind == "install";
    let version = version.unwrap_or("").to_string();
    tokio::spawn(async move {
        let _reservation = reservation;
        job.lock().unwrap().phase = "running".into();
        let result = if install {
            run_managed_install(&root, &expected, &version, &job, &mut abort).await
        } else {
            run_managed_uninstall(root, &expected, &job, &abort).await
        };
        settle_job(&job, result);
        cleanup_jobs();
    });
    Ok(job_id)
}

async fn run_managed_install(
    root: &std::path::Path,
    expected: &catalog::InstanceRecord,
    version: &str,
    job: &Arc<Mutex<SdkJob>>,
    abort: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<(), managed::JobError> {
    let registry = npm_registry()?;
    let candidate = npm::install(
        root,
        &expected.executor_id,
        version,
        registry.as_deref(),
        abort,
        |line| job_log(job, line.into()),
    )
    .await?;
    let mut next = expected.clone();
    next.npm_install = Some(candidate.clone());
    next.managed_install = None;
    next.native_install = None;
    let next = catalog::detect_record(next, root).await;
    let result = publish_managed_install(expected, &next, job, abort);
    if result.is_err() {
        let root = root.to_owned();
        if !matches!(
            tokio::task::spawn_blocking(move || npm::uninstall(&root, &candidate)).await,
            Ok(Ok(()))
        ) {
            job_log(job, "未发布的 npm 安装已隔离，等待安全回收".into());
        }
    } else {
        let root = root.to_owned();
        let previous = expected.clone();
        if !matches!(
            tokio::task::spawn_blocking(move || uninstall_record_files(&root, &previous)).await,
            Ok(Ok(()))
        ) {
            job_log(job, "新 npm 运行包已启用，旧代次等待安全回收".into());
        }
    }
    result
}

fn uninstall_record_files(
    root: &std::path::Path,
    record: &catalog::InstanceRecord,
) -> Result<(), String> {
    if let Some(value) = &record.npm_install {
        npm::uninstall(root, value)
    } else if let Some(value) = &record.managed_install {
        managed::uninstall(root, value)
    } else if let Some(value) = &record.native_install {
        native::uninstall(root, value)
    } else {
        Ok(())
    }
}

fn publish_managed_install(
    expected: &catalog::InstanceRecord,
    next: &catalog::InstanceRecord,
    job: &Arc<Mutex<SdkJob>>,
    abort: &tokio::sync::watch::Receiver<bool>,
) -> Result<(), managed::JobError> {
    // 与取消使用同一任务锁。已经发布的候选不因迟到取消而撤回。
    let mut current = job.lock().unwrap();
    if *abort.borrow() {
        return Err(managed::JobError::Cancelled);
    }
    if let Some(reason) = next
        .last_attempt
        .as_ref()
        .and_then(|attempt| attempt.reason_code.as_ref())
    {
        return Err(format!("{reason}：受管入口未通过版本复核，保留上次成功安装").into());
    }
    publish_instance(expected, next)?;
    current.phase = "done".into();
    Ok(())
}

async fn run_managed_uninstall(
    root: std::path::PathBuf,
    expected: &catalog::InstanceRecord,
    job: &Arc<Mutex<SdkJob>>,
    abort: &tokio::sync::watch::Receiver<bool>,
) -> Result<(), managed::JobError> {
    let install = expected.managed_install.clone();
    let native_install = expected.native_install.clone();
    let npm_install = expected.npm_install.clone();
    if install.is_none() && native_install.is_none() && npm_install.is_none() {
        return Err("没有受管安装".to_string().into());
    }
    if *abort.borrow() {
        return Err(managed::JobError::Cancelled);
    }
    job_log(job, "正在卸载当前受管版本；保留用户配置和历史".into());
    let expected = expected.clone();
    let job = job.clone();
    let abort = abort.clone();
    tokio::task::spawn_blocking(move || {
        if let Some(value) = &install {
            managed::check_uninstall(&root, value)?;
        }
        if let Some(value) = &native_install {
            native::check_uninstall(&root, value)?;
        }
        if let Some(value) = &npm_install {
            npm::check_uninstall(&root, value)?;
        }
        let mut next = expected.clone();
        next.managed_install = None;
        next.native_install = None;
        next.npm_install = None;
        if next
            .last_success
            .as_ref()
            .is_some_and(|instance| instance.platform_owned)
        {
            next.last_success = None;
        }
        next.last_attempt = None;
        next.revision = next.revision.saturating_add(1);
        {
            let mut current = job.lock().unwrap();
            if *abort.borrow() {
                return Err(managed::JobError::Cancelled);
            }
            // 先撤下权威指针。数据库提交失败时保留旧记录和文件。
            publish_instance(&expected, &next)?;
            current.phase = "done".into();
        }
        let removed = uninstall_record_files(&root, &expected);
        if removed.is_err() {
            job_log(&job, "已撤下当前受管入口；该代次文件等待安全回收".into());
        }
        Ok(())
    })
    .await
    .map_err(|_| "受管卸载任务被中断".to_string())?
}

fn cleanup_jobs() {
    let mut jobs = JOBS.lock().unwrap();
    let mut terminal: Vec<_> = jobs
        .iter()
        .filter_map(|(id, entry)| {
            let job = entry.job.lock().unwrap();
            (!matches!(job.phase.as_str(), "queued" | "running"))
                .then_some((job.updated_at, id.clone()))
        })
        .collect();
    terminal.sort();
    let excess = terminal.len().saturating_sub(60);
    for (_, id) in terminal.into_iter().take(excess) {
        jobs.remove(&id);
    }
}

#[tauri::command]
pub async fn sdk_job(job_id: String) -> Result<Option<SdkJob>, String> {
    let entry = JOBS.lock().unwrap().get(&job_id).cloned();
    match entry {
        Some(e) => {
            let j = e.job.lock().unwrap().clone();
            Ok(Some(j))
        }
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn sdk_cancel(job_id: String) -> Result<(), String> {
    let entry = JOBS.lock().unwrap().get(&job_id).cloned();
    if let Some(e) = entry {
        let job = e.job.lock().unwrap();
        if matches!(job.phase.as_str(), "queued" | "running") {
            let _ = e.abort.send(true);
        }
    }
    Ok(())
}

/// 可用版本列表（CR-059 E3/E4）：HTTP 直连 registry 读 dist-tags/versions，不 spawn npm。
///
/// - 列表＝最新 10 个稳定版（倒序，不含预发布）；
/// - 注册表地址来自 `npmRegistry` 设置，缺省 npmjs 官方；
/// - 网络失败返回明确错误，由前端显示「版本列表获取失败，点击刷新重试」。
#[tauri::command]
pub async fn sdk_versions(sdk_id: String, channel: Option<String>) -> Result<Vec<String>, String> {
    let descriptor = executor_descriptor(&sdk_id).ok_or_else(|| format!("未知 SDK：{sdk_id}"))?;
    let channel = channel.as_deref().unwrap_or("stable");
    if !matches!(channel, "stable" | "prerelease") {
        return Err("未知 SDK 版本通道".into());
    }
    if !descriptor.legacy {
        let package = npm::package(&sdk_id)?.0;
        let registry = npm_registry()?.unwrap_or_else(|| "https://registry.npmjs.org".into());
        let url = format!(
            "{}/{}",
            registry.trim_end_matches('/'),
            package.replace('/', "%2F")
        );
        let meta = tokio::task::spawn_blocking(move || fetch_registry_json(&url))
            .await
            .map_err(|_| "npmRegistryInterrupted")??;
        let mut versions: Vec<String> = meta["versions"]
            .as_object()
            .map(|items| {
                items
                    .keys()
                    // CR-162：DSH 不再区分稳定/预览通道；新三款统一返回全部有效版本，
                    // 预发布版本由界面在目标版本选项上标注（最新预发布）。
                    .filter(|v| npm::valid_version(v))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        versions.sort_by(|a, b| semver_cmp(a, b).then_with(|| a.cmp(b)));
        versions.reverse();
        versions.truncate(10);
        return Ok(versions);
    }
    if channel == "prerelease" {
        return Ok(vec![]);
    }
    let pkg = legacy_package(&sdk_id).ok_or("SDK 包未登记")?;
    let registry = npm_registry()?.unwrap_or_else(|| "https://registry.npmjs.org".to_string());
    let base = registry.trim_end_matches('/');
    let encoded = pkg.replace('/', "%2F");
    let url = format!("{base}/{encoded}");
    let body = tokio::task::spawn_blocking(move || fetch_registry_json(&url))
        .await
        .map_err(|e| e.to_string())??;
    Ok(pick_stable_versions(&body, 10))
}

/// 同步拉取 registry 元数据（ureq 为阻塞实现，放到 blocking 线程执行）。
fn fetch_registry_json(url: &str) -> Result<serde_json::Value, String> {
    let response = ureq::get(url)
        .set(
            "Accept",
            "application/vnd.npm.install-v1+json, application/json",
        )
        .timeout(std::time::Duration::from_secs(15))
        .call()
        .map_err(|e| format!("版本列表获取失败：{e}"))?;
    let text = response
        .into_string()
        .map_err(|e| format!("版本列表读取失败：{e}"))?;
    serde_json::from_str(&text).map_err(|_| "版本列表响应不是合法 JSON".to_string())
}

/// 从 registry 元数据里取最新 N 个稳定版本（按 semver 倒序）。
fn pick_stable_versions(meta: &serde_json::Value, limit: usize) -> Vec<String> {
    let mut out: Vec<String> = meta
        .get("versions")
        .and_then(|v| v.as_object())
        .map(|versions| versions.keys().cloned().collect())
        .unwrap_or_default();
    out.retain(|v| !v.contains('-'));
    out.sort_by(|a, b| semver_cmp(a, b));
    out.reverse();
    out.truncate(limit);
    out
}

/// 极简 semver 比较（主.次.修订 + 可选 build 数字后缀），仅用于稳定版排序。
fn semver_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| -> Vec<i64> {
        v.split(['-', '+'])
            .next()
            .unwrap_or(v)
            .split('.')
            .map(|p| {
                p.chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect::<String>()
            })
            .map(|p| p.parse::<i64>().unwrap_or(0))
            .collect()
    };
    let (pa, pb) = (parts(a), parts(b));
    for i in 0..pa.len().max(pb.len()) {
        let (x, y) = (
            pa.get(i).copied().unwrap_or(0),
            pb.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x.cmp(&y);
        }
    }
    // 预发布分支按 semver 的数字标识比较，rc.10 不能排在 rc.9 后。
    fn pre(v: &str) -> Option<&str> {
        v.split_once('-')
            .map(|(_, p)| p.split('+').next().unwrap_or(p))
    }
    match (pre(a), pre(b)) {
        (None, None) => std::cmp::Ordering::Equal,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (Some(_), None) => std::cmp::Ordering::Less,
        (Some(a), Some(b)) => {
            let a: Vec<_> = a.split('.').collect();
            let b: Vec<_> = b.split('.').collect();
            for (x, y) in a.iter().zip(&b) {
                let cmp = match (x.parse::<u64>(), y.parse::<u64>()) {
                    (Ok(x), Ok(y)) => x.cmp(&y),
                    (Ok(_), Err(_)) => std::cmp::Ordering::Less,
                    (Err(_), Ok(_)) => std::cmp::Ordering::Greater,
                    _ => x.cmp(y),
                };
                if cmp != std::cmp::Ordering::Equal {
                    return cmp;
                }
            }
            a.len().cmp(&b.len())
        }
    }
}

#[tauri::command]
pub fn sdk_set_enabled(sdk_id: String, enabled: bool) -> Result<(), String> {
    executor_descriptor(&sdk_id).ok_or("UNKNOWN_EXECUTOR")?;
    seed_sdk_rows()?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    conn.execute(
        "UPDATE cli_sdk SET enabled=?2, updatedAt=?3 WHERE id=?1",
        rusqlite::params![sdk_id, enabled as i64, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 会话 CLI 候选：只列已安装且启用的 CLI（CR-012）。
#[tauri::command]
pub fn sdk_cli_candidates() -> Result<Vec<SdkState>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    sdk_cli_candidates_in(conn)
}

fn sdk_cli_candidates_in(conn: &rusqlite::Connection) -> Result<Vec<SdkState>, String> {
    let mut stmt = conn
        .prepare("SELECT id, package, enabled, installState, version, path FROM cli_sdk WHERE enabled=1 AND installState='installed'")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SdkState {
                enabled: r.get::<_, i64>(2)? != 0,
                id: r.get(0)?,
                install_state: r.get(3)?,
                package: r.get(1)?,
                path: r.get(5)?,
                version: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut candidates: Vec<_> = rows
        .filter_map(Result::ok)
        .filter(|state| catalog::is_legacy_executor(&state.id))
        .collect();
    for descriptor in EXECUTORS.iter().filter(|descriptor| !descriptor.legacy) {
        let readiness = executor_readiness(conn, descriptor.id)?;
        if readiness.enabled && readiness.install == "detected" && readiness.adapter == "verified" {
            let record = catalog::load_record(conn, descriptor.id)?;
            candidates.push(catalog::project_state(conn, &record)?);
        }
    }
    Ok(candidates)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detection_preserves_persisted_disabled_state_in_db_and_response() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE cli_sdk(id TEXT PRIMARY KEY,enabled INTEGER,installState TEXT,version TEXT,path TEXT,updatedAt INTEGER);
            INSERT INTO cli_sdk VALUES('claude',0,'unknown',NULL,NULL,1);").unwrap();
        let mut state = SdkState {
            id: "claude".into(),
            package: "test".into(),
            enabled: true,
            install_state: "installed".into(),
            version: Some("test-version".into()),
            path: None,
        };
        persist_detection(&conn, &mut state).unwrap();
        assert!(!state.enabled);
        assert_eq!(
            conn.query_row("SELECT enabled FROM cli_sdk", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        conn.execute("UPDATE cli_sdk SET enabled=1", []).unwrap();
        persist_detection(&conn, &mut state).unwrap();
        assert!(state.enabled);
    }

    #[test]
    fn six_sdk_descriptors_keep_external_detection_outside_legacy_candidates() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE cli_sdk(id TEXT PRIMARY KEY,package TEXT,enabled INTEGER,installState TEXT,version TEXT,path TEXT,updatedAt INTEGER);
            CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
            INSERT INTO cli_sdk VALUES('claude','legacy-package',0,'installed','1.2.3','fixture',1),
            ('codex','legacy-package',1,'installed','1.2.3','fixture',1);").unwrap();
        seed_sdk_rows_in(&conn).unwrap();
        seed_sdk_rows_in(&conn).unwrap();
        let mut mimo = catalog::load_record(&conn, "mimo").unwrap();
        mimo.last_success = Some(catalog::ExecutorInstance {
            instance_id: "fixture-id".into(),
            executor_id: "mimo".into(),
            path: "fixture".into(),
            entry_kind: "native".into(),
            node_path: None,
            entry_hash: "fixture".into(),
            version: "0.1.18".into(),
            package_version: None,
            platform: "windows".into(),
            arch: "x86_64".into(),
            profile: "native".into(),
            configuration_scope: "native".into(),
            install_source: "userManaged".into(),
            platform_owned: false,
            checked_at: 1,
        });
        mimo.last_attempt = Some(catalog::DetectionAttempt {
            checked_at: 2,
            reason_code: Some("versionTimeout".into()),
        });
        catalog::save_record(&conn, &mimo).unwrap();
        let snapshot = sdk_snapshot_in(&conn).unwrap();
        assert_eq!(snapshot.descriptors.len(), 6);
        assert_eq!(snapshot.states.len(), 6);
        let claude = snapshot
            .states
            .iter()
            .find(|state| state.id == "claude")
            .unwrap();
        assert!(!claude.enabled);
        assert_eq!(claude.package, "legacy-package");
        assert_eq!(
            snapshot
                .states
                .iter()
                .find(|state| state.id == "mimo")
                .unwrap()
                .version
                .as_deref(),
            Some("0.1.18")
        );
        let readiness = snapshot
            .readiness
            .iter()
            .find(|readiness| readiness.executor_id == "mimo")
            .unwrap();
        assert_eq!(readiness.install, "invalid");
        assert_eq!(readiness.adapter, "verified");
        assert!(readiness
            .reason_codes
            .iter()
            .any(|reason| reason == "versionTimeout"));
        assert_eq!(
            conn.query_row(
                "SELECT installState FROM cli_sdk WHERE id='mimo'",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "unknown"
        );
        let candidates = sdk_cli_candidates_in(&conn).unwrap();
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].id, "codex");
    }

    #[tokio::test]
    async fn global_npm_install_policy_accepts_exact_versions_without_channel() {
        assert!(global_job_policy("mimo", "install", None).is_err());
        assert!(global_job_policy("zcode", "install", Some("latest")).is_err());
        assert!(global_job_policy("dsh", "install", Some(managed::DSH_VERSION)).is_ok());
        assert!(global_job_policy("dsh", "install", Some("latest")).is_err());
        assert!(global_job_policy("mimo", "install", Some("0.1.18")).is_ok());
        assert!(global_job_policy("kimi", "install", Some("2.9.1")).is_ok());
        assert!(global_job_policy("antigravity", "install", Some("1.5.27")).is_err());
        assert!(global_job_policy("mimo", "install", Some("latest")).is_err());
        assert!(sdk_versions("zcode".into(), None).await.is_err());
    }

    #[test]
    fn runtime_shared_lease_blocks_update_and_recovers_after_drop() {
        let root = std::env::temp_dir().join(new_id("cr139-lease"));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let first = lock_external(&root, "mimo", true).unwrap();
        let second = lock_external(&root, "mimo", true).unwrap();
        assert!(lock_external_operation(&root, "mimo").is_err());
        assert!(lock_external_operation(&root, "dsh").is_ok());
        drop(first);
        assert!(lock_external_operation(&root, "mimo").is_err());
        drop(second);
        let update = lock_external_operation(&root, "mimo").unwrap();
        assert!(lock_external(&root, "mimo", true).is_err());
        drop(update);
        assert!(lock_external(&root, "mimo", true).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_operations_reserve_one_slot_per_sdk() {
        let primary = reserve_operation("test-sdk-a").unwrap();
        assert!(reserve_operation("test-sdk-a").is_err());
        let secondary = reserve_operation("test-sdk-b").unwrap();
        drop(primary);
        assert!(reserve_operation("test-sdk-a").is_ok());
        assert!(reserve_operation("test-sdk-b").is_err());
        drop(secondary);
    }

    #[test]
    fn external_operation_lock_is_exclusive_across_file_handles() {
        let directory = std::env::temp_dir().join(new_id("cr138-lock"));
        std::fs::create_dir(&directory).unwrap();
        let first = lock_external_operation(&directory, "dsh").unwrap();
        assert!(lock_external_operation(&directory, "dsh").is_err());
        assert!(lock_external_operation(&directory, "mimo").is_ok());
        drop(first);
        assert!(lock_external_operation(&directory, "dsh").is_ok());
        for id in ["dsh", "mimo"] {
            std::fs::remove_file(directory.join(format!(".sdk-executor-v1-{id}.lock"))).unwrap();
        }
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn versions_registry_is_single_literal_argument() {
        let mut command = Command::new("npm");
        apply_registry(&mut command, Some("https://registry.example.test"));
        let args: Vec<_> = command
            .as_std()
            .get_args()
            .map(|s| s.to_string_lossy().to_string())
            .collect();
        assert_eq!(args, vec!["--registry", "https://registry.example.test"]);
    }

    #[test]
    fn default_registry_is_explicit_for_install_and_versions() {
        let mut command = Command::new("npm");
        apply_registry(&mut command, None);
        let args: Vec<_> = command
            .as_std()
            .get_args()
            .map(|value| value.to_str().unwrap())
            .collect();
        assert_eq!(args, vec!["--registry", "https://registry.npmjs.org"]);
        assert_eq!(effective_registry(Some("  ")), "https://registry.npmjs.org");
        assert_eq!(
            effective_registry(Some(" https://registry.example.test ")),
            "https://registry.example.test"
        );
    }

    #[tokio::test]
    async fn npm_errors_are_bounded_and_do_not_echo_secrets() {
        let input = b"npm error https://user:password@example.invalid/?token=secret\nnpm error code EBADENGINE\nnpm error npm_supersecret\n";
        let summary = npm_error_summary(input).unwrap();
        assert!(summary.contains("EBADENGINE"));
        assert!(
            !summary.contains("secret")
                && !summary.contains("password")
                && !summary.contains("example.invalid")
        );
        assert!(npm_error_summary(b"npm error code arbitrary-secret").is_none());
        assert!(npm_error_summary(b"npm ERR! code ETARGET\n")
            .unwrap()
            .contains("安装源"));
        let mut data = vec![b'x'; 100_000];
        data.extend_from_slice(b"\nnpm error code ETARGET\n");
        let captured = read_npm_stderr(data.as_slice()).await;
        assert_eq!(captured.len(), 16384);
        assert!(npm_error_summary(&captured).unwrap().contains("ETARGET"));
    }

    #[tokio::test]
    #[ignore = "真实 Grok 安装；必须显式指定隔离 npm prefix，不调用模型"]
    async fn isolated_legacy_grok_install() {
        let root =
            std::path::PathBuf::from(std::env::var_os("CR139_LIVE_ROOT").expect("isolated root"))
                .canonicalize()
                .unwrap();
        let prefix = std::path::PathBuf::from(
            std::env::var_os("NPM_CONFIG_PREFIX").expect("isolated npm prefix"),
        )
        .canonicalize()
        .unwrap();
        assert!(prefix.starts_with(&root) && prefix != root);
        let (_sender, mut abort) = tokio::sync::watch::channel(false);
        run_legacy_job("install", "@xai-official/grok@1.0.111", None, &mut abort)
            .await
            .unwrap();
        let output = Command::new(prefix.join("grok.cmd"))
            .arg("--version")
            .output()
            .await
            .unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("1.0.111"));
        let result = run_legacy_job(
            "install",
            "@xai-official/grok@0.0.0-sdk-repair-missing",
            None,
            &mut abort,
        )
        .await;
        assert!(
            matches!(result, Err(managed::JobError::Failed(ref message)) if message.contains("ETARGET"))
        );
        run_legacy_job("uninstall", "@xai-official/grok", None, &mut abort)
            .await
            .unwrap();
    }

    #[test]
    fn stable_versions_pick_latest_ten_desc() {
        // CR-059 E3：只列稳定版、倒序、最多 10 条（跳过 alpha/beta/rc）。
        let meta = serde_json::json!({
            "versions": {
                "1.0.0": {}, "1.2.0": {}, "1.10.0": {}, "2.0.0": {},
                "2.1.0": {}, "2.2.0": {}, "2.3.0": {}, "2.4.0": {},
                "2.5.0": {}, "2.6.0": {}, "2.7.0": {}, "3.0.0-beta.1": {}
            }
        });
        let picked = pick_stable_versions(&meta, 10);
        assert_eq!(picked.len(), 10);
        assert_eq!(picked[0], "2.7.0", "最新稳定版应排首位");
        assert!(
            !picked.iter().any(|v| v.contains('-')),
            "预发布不应出现在列表"
        );
        // semver 比较不按字典序：1.10.0 必须大于 1.2.0
        assert_eq!(semver_cmp("1.10.0", "1.2.0"), std::cmp::Ordering::Greater);
        assert_eq!(
            semver_cmp("0.2.2-rc.10", "0.2.2-rc.9"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            semver_cmp("0.2.2", "0.2.2-rc.10"),
            std::cmp::Ordering::Greater
        );
        assert_eq!(semver_cmp("2.0.0", "2.0.0"), std::cmp::Ordering::Equal);
    }
}
