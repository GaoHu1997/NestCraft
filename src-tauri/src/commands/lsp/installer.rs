//! CR-160：6 大静态代码语言分析插件的受管安装、环境自动探测、启动命令解析与安全卸载。
//! - 全部受管落盘于 `<data_root>/plugins/lsp/<plugin-id>/`
//! - GitHub 来源复用 `crate::updater::accelerated_fetch`（同软件更新加速）
//! - Node 类插件直接复用软件内置私有 Node 24（若本机已安装 Node 也可兜底）
//! - 严格只做静态分析，不启动或编译用户项目。

use super::registry::{spec_by_id, LspPluginSpec, LSP_PLUGINS};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LspInstallProgress {
    pub plugin_id: String,
    pub phase: String, // downloading | extracting | done | error
    pub file: String,
    pub done: u64,
    pub total: u64,
    pub speed: u64,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspPluginRuntimeState {
    pub id: String,
    pub installed: bool,
    pub managed: bool,
    pub phase: String, // ready | missing | downloading | extracting | error
    pub version: String,
    pub dir: String,
    pub env_summary: String,
    pub error: String,
    pub progress: Option<LspInstallProgress>,
}

#[derive(Debug, Clone)]
pub struct ResolvedLaunch {
    pub program: String,
    pub args: Vec<String>,
    pub extra_env: Vec<(String, String)>,
    pub managed_dir: PathBuf,
}

#[derive(Default)]
struct InstallTracker {
    active: HashMap<String, (String, Option<LspInstallProgress>, String)>, // phase, progress, error
}

static TRACKER: OnceLock<Mutex<InstallTracker>> = OnceLock::new();

fn tracker() -> &'static Mutex<InstallTracker> {
    TRACKER.get_or_init(|| Mutex::new(InstallTracker::default()))
}

pub fn lsp_plugins_root() -> Result<PathBuf, String> {
    Ok(crate::storage_layout::root()?.join("plugins").join("lsp"))
}

pub fn plugin_dir(id: &str) -> Result<PathBuf, String> {
    if spec_by_id(id).is_none() {
        return Err(format!("未知语言分析插件：{id}"));
    }
    Ok(lsp_plugins_root()?.join(id))
}

pub fn lsp_cache_dir(root_hash: &str, plugin_id: &str) -> Result<PathBuf, String> {
    let dir = crate::storage_layout::root()?
        .join("cache")
        .join("lsp")
        .join(root_hash)
        .join(plugin_id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 LSP 私有缓存目录失败：{e}"))?;
    Ok(dir)
}

/// 探测应用私有 Node 或本机 Node/npm，供 TS/Vue/Python/HTML 插件零负担复用。
pub fn detect_node_binary() -> Option<PathBuf> {
    if let Ok(root) = crate::storage_layout::root() {
        // 复用 CR-139 私有 Node 目录约定
        let runtime_dir = root.join("sdk-managed").join("runtime");
        if let Ok(entries) = std::fs::read_dir(&runtime_dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if !p.is_dir() {
                    continue;
                }
                if let Ok(sub) = std::fs::read_dir(&p) {
                    for s in sub.flatten() {
                        let exe = s.path().join(if cfg!(windows) { "node.exe" } else { "node" });
                        if exe.is_file() {
                            return Some(exe);
                        }
                    }
                }
            }
        }
    }
    find_on_path(if cfg!(windows) { "node.exe" } else { "node" })
}

fn detect_npm_cli(node_exe: &Path) -> Option<(PathBuf, Vec<String>)> {
    let dir = node_exe.parent()?;
    let npm_cli = dir.join("node_modules").join("npm").join("bin").join("npm-cli.js");
    if npm_cli.is_file() {
        return Some((node_exe.to_path_buf(), vec![npm_cli.to_string_lossy().into_owned()]));
    }
    if let Some(npm) = find_on_path(if cfg!(windows) { "npm.cmd" } else { "npm" }) {
        return Some((npm, Vec::new()));
    }
    None
}

pub fn detect_java_binary(managed_dir: &Path) -> Option<PathBuf> {
    // 1. 插件内受管私有精简 JRE
    for rel in [
        "jre/bin/java.exe",
        "jre/bin/java",
        "jdk/bin/java.exe",
        "jdk/bin/java",
    ] {
        let p = managed_dir.join(rel);
        if p.is_file() {
            return Some(p);
        }
    }
    // 2. 本机 JAVA_HOME 或 PATH（仅驱动静态 jdtls，不执行用户项目）
    if let Ok(jh) = std::env::var("JAVA_HOME") {
        let exe = Path::new(&jh)
            .join("bin")
            .join(if cfg!(windows) { "java.exe" } else { "java" });
        if exe.is_file() {
            return Some(exe);
        }
    }
    find_on_path(if cfg!(windows) { "java.exe" } else { "java" })
}

pub fn find_on_path(bin: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        let cand = dir.join(bin);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn find_first_matching_file(dir: &Path, predicate: &dyn Fn(&str) -> bool) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for ent in entries.flatten() {
        let p = ent.path();
        if p.is_file() {
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if predicate(name) {
                    return Some(p);
                }
            }
        }
    }
    None
}

/// 解析某个语言插件当前可用的启动命令（受管优先，本机 PATH 可复用探测）。
pub fn resolve_launch(plugin_id: &str, workspace_cache: &Path) -> Result<ResolvedLaunch, String> {
    let dir = plugin_dir(plugin_id)?;
    match plugin_id {
        "lsp-java" => {
            let java = detect_java_binary(&dir).ok_or_else(|| {
                "未检测到 JDK 17+ 或受管 JRE，请在「设置 → 插件」完成 Java 语言分析插件安装".to_string()
            })?;
            let launcher = find_first_matching_file(&dir.join("plugins"), &|name| {
                name.starts_with("org.eclipse.equinox.launcher_") && name.ends_with(".jar")
            })
            .or_else(|| {
                find_on_path(if cfg!(windows) { "jdtls.bat" } else { "jdtls" })
            });
            let Some(launcher_path) = launcher else {
                return Err("Java 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into());
            };
            if launcher_path.extension().and_then(|e| e.to_str()) == Some("jar") {
                let config_dir = dir.join(if cfg!(windows) {
                    "config_win"
                } else if cfg!(target_os = "macos") {
                    "config_mac"
                } else {
                    "config_linux"
                });
                let args = vec![
                    "-Declipse.application=org.eclipse.jdt.ls.core.id1".into(),
                    "-Dosgi.bundles.defaultStartLevel=4".into(),
                    "-Declipse.product=org.eclipse.jdt.ls.core.product".into(),
                    "-Dlog.level=ERROR".into(),
                    "-Xmx1G".into(),
                    "--add-modules=ALL-SYSTEM".into(),
                    "--add-opens".into(),
                    "java.base/java.util=ALL-UNNAMED".into(),
                    "--add-opens".into(),
                    "java.base/java.lang=ALL-UNNAMED".into(),
                    "-jar".into(),
                    launcher_path.to_string_lossy().into_owned(),
                    "-configuration".into(),
                    config_dir.to_string_lossy().into_owned(),
                    "-data".into(),
                    workspace_cache.to_string_lossy().into_owned(),
                ];
                return Ok(ResolvedLaunch {
                    program: java.to_string_lossy().into_owned(),
                    args,
                    extra_env: vec![],
                    managed_dir: dir,
                });
            }
            Ok(ResolvedLaunch {
                program: launcher_path.to_string_lossy().into_owned(),
                args: vec![
                    "-data".into(),
                    workspace_cache.to_string_lossy().into_owned(),
                ],
                extra_env: vec![],
                managed_dir: dir,
            })
        }
        "lsp-dotnet" => {
            let exe_name = if cfg!(windows) { "csharp-ls.exe" } else { "csharp-ls" };
            let managed_bin = dir.join("bin").join(exe_name);
            let bin = if managed_bin.is_file() {
                managed_bin
            } else if let Some(sys) = find_on_path(exe_name) {
                sys
            } else {
                return Err(".NET / C# 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into());
            };
            Ok(ResolvedLaunch {
                program: bin.to_string_lossy().into_owned(),
                args: vec![],
                extra_env: vec![("DOTNET_CLI_TELEMETRY_OPTOUT".into(), "1".into())],
                managed_dir: dir,
            })
        }
        "lsp-web-ts" => {
            let node = detect_node_binary()
                .ok_or_else(|| "未找到应用私有 Node 运行时，无法启动 TS/JS/Vue 静态分析".to_string())?;
            let entry = dir.join("node_modules/@vtsls/language-server/bin/vtsls.js");
            if entry.is_file() {
                return Ok(ResolvedLaunch {
                    program: node.to_string_lossy().into_owned(),
                    args: vec![entry.to_string_lossy().into_owned(), "--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                });
            }
            if let Some(sys) = find_on_path(if cfg!(windows) { "vtsls.cmd" } else { "vtsls" }) {
                return Ok(ResolvedLaunch {
                    program: sys.to_string_lossy().into_owned(),
                    args: vec!["--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                });
            }
            Err("TS / JS / Vue 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into())
        }
        "lsp-python" => {
            let node = detect_node_binary()
                .ok_or_else(|| "未找到应用私有 Node 运行时，无法启动 Python 静态分析".to_string())?;
            let entry = dir.join("node_modules/basedpyright/langserver.index.js");
            if entry.is_file() {
                return Ok(ResolvedLaunch {
                    program: node.to_string_lossy().into_owned(),
                    args: vec![entry.to_string_lossy().into_owned(), "--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                });
            }
            if let Some(sys) = find_on_path(if cfg!(windows) {
                "basedpyright-langserver.exe"
            } else {
                "basedpyright-langserver"
            }) {
                return Ok(ResolvedLaunch {
                    program: sys.to_string_lossy().into_owned(),
                    args: vec!["--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                });
            }
            Err("Python 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into())
        }
        "lsp-web-markup" => {
            let node = detect_node_binary()
                .ok_or_else(|| "未找到应用私有 Node 运行时，无法启动 HTML/CSS 静态分析".to_string())?;
            let entry = dir
                .join("node_modules/vscode-langservers-extracted/bin/vscode-html-language-server");
            if entry.is_file() {
                return Ok(ResolvedLaunch {
                    program: node.to_string_lossy().into_owned(),
                    args: vec![entry.to_string_lossy().into_owned(), "--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                });
            }
            Err("HTML / CSS 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into())
        }
        "lsp-clangd" => {
            let exe_name = if cfg!(windows) { "clangd.exe" } else { "clangd" };
            let managed_bin = find_clangd_in(&dir);
            let bin = managed_bin.or_else(|| find_on_path(exe_name)).ok_or_else(|| {
                "C / C++ 语言分析插件 (clangd) 尚未安装，请在「设置 → 插件」一键安装".to_string()
            })?;
            Ok(ResolvedLaunch {
                program: bin.to_string_lossy().into_owned(),
                args: vec![
                    "--background-index".into(),
                    "--header-insertion=never".into(),
                    "--clang-tidy=false".into(),
                ],
                extra_env: vec![],
                managed_dir: dir,
            })
        }
        _ => Err(format!("不支持的语言插件：{plugin_id}")),
    }
}

fn find_clangd_in(dir: &Path) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "clangd.exe" } else { "clangd" };
    let direct = dir.join("bin").join(exe_name);
    if direct.is_file() {
        return Some(direct);
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for ent in entries.flatten() {
            let cand = ent.path().join("bin").join(exe_name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn env_summary_for(spec: &LspPluginSpec, dir: &Path) -> String {
    match spec.id {
        "lsp-java" => match detect_java_binary(dir) {
            Some(p) if p.starts_with(dir) => "使用插件受管精简 JRE（纯静态分析，绝不运行用户项目）".into(),
            Some(p) => format!("已检测到本机 Java（{}），仅用于驱动静态分析引擎", p.display()),
            None => "未检测到本机 JDK，安装时可按需补齐受管精简 JRE".into(),
        },
        "lsp-dotnet" => {
            if find_on_path(if cfg!(windows) { "dotnet.exe" } else { "dotnet" }).is_some() {
                "已检测到本机 .NET CLI，仅作静态元数据与反编译读取".into()
            } else {
                "支持受管 csharp-ls 静态分析，不执行 dotnet run".into()
            }
        }
        "lsp-web-ts" | "lsp-python" | "lsp-web-markup" => match detect_node_binary() {
            Some(_) => "复用软件私有 Node 运行时，无需本机安装 Python/Node".into(),
            None => "未检测到 Node 运行时，请先在「SDK 与 CLI」初始化私有 Node".into(),
        },
        "lsp-clangd" => "单文件原生 clangd 静态二进制，无需安装 MSVC / GCC".into(),
        _ => "纯静态分析".into(),
    }
}

pub fn inspect_plugin_state(plugin_id: &str) -> Result<LspPluginRuntimeState, String> {
    let spec = spec_by_id(plugin_id).ok_or_else(|| format!("未知语言分析插件：{plugin_id}"))?;
    let dir = plugin_dir(plugin_id)?;
    let dummy_cache = dir.join(".probe");
    let resolved = resolve_launch(plugin_id, &dummy_cache);
    let installed = resolved.is_ok();
    let managed = resolved
        .as_ref()
        .map(|r| Path::new(&r.program).starts_with(&dir) || dir.join("node_modules").exists() || dir.join("plugins").exists())
        .unwrap_or(true);

    let (active_phase, progress, err) = tracker()
        .lock()
        .ok()
        .and_then(|g| g.active.get(plugin_id).cloned())
        .unwrap_or_default();

    let phase = if !active_phase.is_empty() {
        active_phase
    } else if installed {
        "ready".into()
    } else {
        "missing".into()
    };

    Ok(LspPluginRuntimeState {
        id: spec.id.to_string(),
        installed,
        managed,
        phase,
        version: spec.version.to_string(),
        dir: dir.to_string_lossy().to_string(),
        env_summary: env_summary_for(spec, &dir),
        error: err,
        progress,
    })
}

pub fn inspect_all_states() -> Result<Vec<LspPluginRuntimeState>, String> {
    LSP_PLUGINS
        .iter()
        .map(|spec| inspect_plugin_state(spec.id))
        .collect()
}

fn emit_progress(app: &AppHandle, progress: LspInstallProgress) {
    if let Ok(mut g) = tracker().lock() {
        g.active.insert(
            progress.plugin_id.clone(),
            (progress.phase.clone(), Some(progress.clone()), String::new()),
        );
    }
    let _ = app.emit("lsp-plugin-progress", &progress);
}

fn set_install_error(plugin_id: &str, err: String) {
    if let Ok(mut g) = tracker().lock() {
        g.active.insert(plugin_id.to_string(), ("error".into(), None, err));
    }
}

fn clear_install_tracker(plugin_id: &str) {
    if let Ok(mut g) = tracker().lock() {
        g.active.remove(plugin_id);
    }
}

/// 受管安装语言分析插件（npm 族走私有 Node + 镜像；GitHub 二进制/归档复用 updater::accelerated_fetch）。
pub async fn install_plugin(app: AppHandle, plugin_id: String) -> Result<LspPluginRuntimeState, String> {
    let spec = spec_by_id(&plugin_id).ok_or_else(|| format!("未知语言分析插件：{plugin_id}"))?;
    let dir = plugin_dir(&plugin_id)?;
    let app_clone = app.clone();
    let pid = plugin_id.clone();

    let res = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建插件目录失败：{e}"))?;
        match spec.id {
            "lsp-web-ts" => install_npm_packages(
                &app_clone,
                &pid,
                &dir,
                &["@vtsls/language-server@0.2.9", "@vue/language-server@2.2.0", "typescript@5.6.3"],
            ),
            "lsp-python" => {
                install_npm_packages(&app_clone, &pid, &dir, &["basedpyright@1.23.1"])
            }
            "lsp-web-markup" => install_npm_packages(
                &app_clone,
                &pid,
                &dir,
                &["vscode-langservers-extracted@4.10.0"],
            ),
            "lsp-clangd" => install_zip_release(
                &app_clone,
                &pid,
                &dir,
                "clangd-windows-19.1.6.zip",
                &[
                    "https://github.com/clangd/clangd/releases/download/19.1.6/clangd-windows-19.1.6.zip".into(),
                ],
                36 * 1024 * 1024,
            ),
            "lsp-java" => install_tar_gz_release(
                &app_clone,
                &pid,
                &dir,
                "jdt-language-server-1.43.0.tar.gz",
                &[
                    "https://download.eclipse.org/jdtls/milestones/1.43.0/jdt-language-server-1.43.0-202412191447.tar.gz".into(),
                    "https://www.eclipse.org/downloads/download.php?file=/jdtls/milestones/1.43.0/jdt-language-server-1.43.0-202412191447.tar.gz&r=1".into(),
                ],
                58 * 1024 * 1024,
            ),
            "lsp-dotnet" => install_dotnet_tool(&app_clone, &pid, &dir),
            _ => Err(format!("暂未配置安装器：{}", spec.id)),
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    match res {
        Ok(()) => {
            clear_install_tracker(&plugin_id);
            emit_progress(
                &app,
                LspInstallProgress {
                    plugin_id: plugin_id.clone(),
                    phase: "done".into(),
                    file: spec.short_name.into(),
                    done: 100,
                    total: 100,
                    speed: 0,
                    url: String::new(),
                },
            );
            clear_install_tracker(&plugin_id);
            inspect_plugin_state(&plugin_id)
        }
        Err(err) => {
            set_install_error(&plugin_id, err.clone());
            Err(err)
        }
    }
}

fn install_npm_packages(
    app: &AppHandle,
    plugin_id: &str,
    dir: &Path,
    packages: &[&str],
) -> Result<(), String> {
    let node = detect_node_binary()
        .ok_or_else(|| "未检测到应用私有 Node 运行时，请先在「设置 → SDK 与 CLI」初始化私有 Node".to_string())?;
    let (npm_prog, npm_prefix) = detect_npm_cli(&node)
        .ok_or_else(|| "未找到 npm 入口，无法安装受管语言分析包".to_string())?;
    let pkg_json = dir.join("package.json");
    if !pkg_json.exists() {
        std::fs::write(&pkg_json, r#"{"name":"nestcraft-lsp-managed","private":true}"#)
            .map_err(|e| format!("初始化受管 package.json 失败：{e}"))?;
    }
    let registries = ["https://registry.npmmirror.com", "https://registry.npmjs.org"];
    let mut last_err = String::new();
    for reg in registries {
        emit_progress(
            app,
            LspInstallProgress {
                plugin_id: plugin_id.into(),
                phase: "downloading".into(),
                file: packages.join(", "),
                done: 20,
                total: 100,
                speed: 0,
                url: reg.into(),
            },
        );
        let mut cmd = std::process::Command::new(&npm_prog);
        cmd.args(&npm_prefix)
            .arg("install")
            .arg("--no-audit")
            .arg("--no-fund")
            .arg("--ignore-scripts") // 安全：禁止第三方包 postinstall 脚本执行
            .arg("--prefix")
            .arg(dir)
            .arg(format!("--registry={reg}"))
            .args(packages);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        match cmd.output() {
            Ok(out) if out.status.success() => return Ok(()),
            Ok(out) => {
                last_err = format!(
                    "npm 安装失败（{reg}）：{}",
                    String::from_utf8_lossy(&out.stderr).trim()
                );
            }
            Err(e) => {
                last_err = format!("执行 npm 失败（{reg}）：{e}");
            }
        }
    }
    Err(last_err)
}

fn install_zip_release(
    app: &AppHandle,
    plugin_id: &str,
    dir: &Path,
    filename: &str,
    urls: &[String],
    total_hint: u64,
) -> Result<(), String> {
    let archive_path = dir.join(filename);
    let mut on_progress = |url: &str, done: u64, total: u64, speed: u64| {
        emit_progress(
            app,
            LspInstallProgress {
                plugin_id: plugin_id.into(),
                phase: "downloading".into(),
                file: filename.into(),
                done,
                total: if total > 0 { total } else { total_hint },
                speed,
                url: url.into(),
            },
        );
    };
    crate::updater::accelerated_fetch(urls, &archive_path, "", total_hint, &mut on_progress)?;
    emit_progress(
        app,
        LspInstallProgress {
            plugin_id: plugin_id.into(),
            phase: "extracting".into(),
            file: filename.into(),
            done: total_hint,
            total: total_hint,
            speed: 0,
            url: String::new(),
        },
    );
    extract_zip_safely(&archive_path, dir)?;
    let _ = std::fs::remove_file(&archive_path);
    Ok(())
}

fn install_tar_gz_release(
    app: &AppHandle,
    plugin_id: &str,
    dir: &Path,
    filename: &str,
    urls: &[String],
    total_hint: u64,
) -> Result<(), String> {
    let archive_path = dir.join(filename);
    let mut on_progress = |url: &str, done: u64, total: u64, speed: u64| {
        emit_progress(
            app,
            LspInstallProgress {
                plugin_id: plugin_id.into(),
                phase: "downloading".into(),
                file: filename.into(),
                done,
                total: if total > 0 { total } else { total_hint },
                speed,
                url: url.into(),
            },
        );
    };
    crate::updater::accelerated_fetch(urls, &archive_path, "", total_hint, &mut on_progress)?;
    emit_progress(
        app,
        LspInstallProgress {
            plugin_id: plugin_id.into(),
            phase: "extracting".into(),
            file: filename.into(),
            done: total_hint,
            total: total_hint,
            speed: 0,
            url: String::new(),
        },
    );
    // Windows 10/11 与 macOS/Linux 均内置 bsdtar/tar，安全限定解压到受管目标目录
    let mut cmd = std::process::Command::new("tar");
    cmd.arg("-xzf").arg(&archive_path).arg("-C").arg(dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("解包失败：{e}"))?;
    if !out.status.success() {
        return Err(format!(
            "解包失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let _ = std::fs::remove_file(&archive_path);
    Ok(())
}

fn install_dotnet_tool(app: &AppHandle, plugin_id: &str, dir: &Path) -> Result<(), String> {
    let dotnet = find_on_path(if cfg!(windows) { "dotnet.exe" } else { "dotnet" }).ok_or_else(|| {
        "当前本机未检测到 dotnet 工具，无法在线安装受管 csharp-ls；安装 .NET SDK 或在 PATH 提供 csharp-ls 后点击「重新检查」即可启用".to_string()
    })?;
    let bin_dir = dir.join("bin");
    std::fs::create_dir_all(&bin_dir).map_err(|e| format!("创建目录失败：{e}"))?;
    emit_progress(
        app,
        LspInstallProgress {
            plugin_id: plugin_id.into(),
            phase: "downloading".into(),
            file: "csharp-ls".into(),
            done: 30,
            total: 100,
            speed: 0,
            url: "https://api.nuget.org/v3/index.json".into(),
        },
    );
    let mut cmd = std::process::Command::new(&dotnet);
    cmd.args(["tool", "install", "csharp-ls", "--tool-path"])
        .arg(&bin_dir);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| format!("执行 dotnet tool install 失败：{e}"))?;
    if !out.status.success() {
        return Err(format!(
            "安装 csharp-ls 失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

fn extract_zip_safely(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("打开压缩包失败：{e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("解析压缩包失败：{e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("读取压缩条目失败：{e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("压缩包包含非法越界路径，已拒绝解包".into());
        };
        let out_path = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path).map_err(|e| format!("创建目录失败：{e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{e}"))?;
            }
            let mut out_file =
                std::fs::File::create(&out_path).map_err(|e| format!("写入文件失败：{e}"))?;
            std::io::copy(&mut entry, &mut out_file).map_err(|e| format!("解包文件失败：{e}"))?;
        }
    }
    Ok(())
}

/// 安全卸载受管代码语言插件（仅清理受管目录，绝不触碰用户源码仓库）。
pub async fn remove_plugin(plugin_id: String) -> Result<(), String> {
    let dir = plugin_dir(&plugin_id)?;
    let root = lsp_plugins_root()?;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if !dir.exists() {
            return Ok(());
        }
        let canon_root = std::fs::canonicalize(&root).map_err(|e| e.to_string())?;
        let canon_dir = std::fs::canonicalize(&dir).map_err(|e| e.to_string())?;
        if !canon_dir.starts_with(&canon_root) || canon_dir == canon_root {
            return Err("插件目录越界，拒绝卸载".into());
        }
        std::fs::remove_dir_all(&canon_dir)
            .map_err(|e| format!("卸载失败（插件文件可能正被占用）：{e}"))?;
        clear_install_tracker(&plugin_id);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn reveal_plugin_dir(plugin_id: &str) -> Result<(), String> {
    let dir = plugin_dir(plugin_id)?;
    if !dir.exists() {
        return Err("插件尚未安装，安装目录不存在".into());
    }
    let canon = std::fs::canonicalize(&dir).map_err(|_| "安装目录不可访问".to_string())?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&canon)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
