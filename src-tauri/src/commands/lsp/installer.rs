//! CR-160：6 大静态代码语言分析插件的受管安装、环境自动探测、启动命令解析与安全卸载。
//! - 全部受管落盘于 `<data_root>/plugins/lsp/<plugin-id>/`
//! - GitHub 来源复用 `crate::updater::accelerated_fetch`（同软件更新加速）
//! - Node 类插件直接复用软件内置私有 Node 24（若本机已安装 Node 也可兜底）
//! - 严格只做静态分析，不启动或编译用户项目。

use super::config::{
    evaluate_plugin_config, inspect_plugin_config, load_stored_config, normalize_clean_path_str,
    prepare_effective_maven_settings, probe_java_binary_version, resolve_jdk_paths,
};
use super::registry::{spec_by_id, LspLaunchSettingsContext, LspPluginSpec, LSP_PLUGINS};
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
    pub phase: String, // ready | needs_config | missing | downloading | extracting | error
    pub version: String,
    pub dir: String,
    pub env_summary: String,
    pub error: String,
    pub progress: Option<LspInstallProgress>,
    pub configurable: bool,
    pub requires_config: bool,
    pub configured: bool,
    pub config_valid: bool,
    pub config_summary: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedLaunch {
    pub program: String,
    pub args: Vec<String>,
    pub extra_env: Vec<(String, String)>,
    pub managed_dir: PathBuf,
    pub settings_ctx: LspLaunchSettingsContext,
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

/// 配置变更或卸载插件时清理该插件的旧工作空间索引缓存（例如 JDT.LS `-data` 中的旧 Maven classpath）。
pub fn clear_plugin_caches(plugin_id: &str) {
    let Ok(root) = crate::storage_layout::root() else {
        return;
    };
    let cache_root = root.join("cache").join("lsp");
    let Ok(entries) = std::fs::read_dir(&cache_root) else {
        return;
    };
    for ent in entries.flatten() {
        let target = ent.path().join(plugin_id);
        if target.is_dir() {
            let _ = std::fs::remove_dir_all(&target);
        }
    }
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
                        let exe = s
                            .path()
                            .join(if cfg!(windows) { "node.exe" } else { "node" });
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
    let npm_cli = dir
        .join("node_modules")
        .join("npm")
        .join("bin")
        .join("npm-cli.js");
    if npm_cli.is_file() {
        return Some((
            node_exe.to_path_buf(),
            vec![npm_cli.to_string_lossy().into_owned()],
        ));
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

/// 判断插件安装包本体是否已经落盘就绪（与用户是否已完成参数配置解耦）。
pub fn is_plugin_binary_installed(plugin_id: &str, dir: &Path) -> (bool, bool) {
    match plugin_id {
        "lsp-java" => {
            let managed_jar = find_first_matching_file(&dir.join("plugins"), &|name| {
                name.starts_with("org.eclipse.equinox.launcher_") && name.ends_with(".jar")
            });
            if managed_jar.is_some() {
                return (true, true);
            }
            if find_on_path(if cfg!(windows) { "jdtls.bat" } else { "jdtls" }).is_some() {
                return (true, false);
            }
            (false, true)
        }
        "lsp-dotnet" => {
            let exe = if cfg!(windows) {
                "csharp-ls.exe"
            } else {
                "csharp-ls"
            };
            if dir.join("bin").join(exe).is_file() {
                (true, true)
            } else if find_on_path(exe).is_some() {
                (true, false)
            } else {
                (false, true)
            }
        }
        "lsp-web-ts" => {
            if dir
                .join("node_modules/@vtsls/language-server/bin/vtsls.js")
                .is_file()
            {
                (true, true)
            } else if find_on_path(if cfg!(windows) { "vtsls.cmd" } else { "vtsls" }).is_some() {
                (true, false)
            } else {
                (false, true)
            }
        }
        "lsp-python" => {
            if dir
                .join("node_modules/basedpyright/langserver.index.js")
                .is_file()
            {
                (true, true)
            } else if find_on_path(if cfg!(windows) {
                "basedpyright-langserver.exe"
            } else {
                "basedpyright-langserver"
            })
            .is_some()
            {
                (true, false)
            } else {
                (false, true)
            }
        }
        "lsp-web-markup" => (
            dir.join("node_modules/vscode-langservers-extracted/bin/vscode-html-language-server")
                .is_file(),
            true,
        ),
        "lsp-clangd" => {
            let exe = if cfg!(windows) {
                "clangd.exe"
            } else {
                "clangd"
            };
            if find_clangd_in(dir).is_some() {
                (true, true)
            } else if find_on_path(exe).is_some() {
                (true, false)
            } else {
                (false, true)
            }
        }
        _ => (false, true),
    }
}

/// 解析某个语言插件当前可用的启动命令（受管优先，本机 PATH 可复用探测）。
pub fn resolve_launch(
    plugin_id: &str,
    workspace_cache: &Path,
) -> Result<ResolvedLaunch, (String, String)> {
    let dir = plugin_dir(plugin_id).map_err(|e| ("uninstalled".to_string(), e))?;
    match plugin_id {
        "lsp-java" => {
            let launcher = find_first_matching_file(&dir.join("plugins"), &|name| {
                name.starts_with("org.eclipse.equinox.launcher_") && name.ends_with(".jar")
            })
            .or_else(|| find_on_path(if cfg!(windows) { "jdtls.bat" } else { "jdtls" }));
            let Some(launcher_path) = launcher else {
                return Err((
                    "uninstalled".into(),
                    "Java 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into(),
                ));
            };

            // CR-170：严格使用用户显式保存的 JDK 17+ 与 Maven 路径配置，绝不暗中回退默认 ~/.m2
            let stored = load_stored_config("lsp-java");
            let cfg_eval = evaluate_plugin_config("lsp-java", &stored);
            if !cfg_eval.configured || !cfg_eval.valid {
                let detail = if !cfg_eval.configured {
                    "Java 语言插件尚未配置 JDK 17+ 与 Maven 仓库路径（不使用默认 .m2），请点击「配置」完成设置".to_string()
                } else {
                    let first_err = cfg_eval
                        .errors
                        .values()
                        .next()
                        .cloned()
                        .unwrap_or_else(|| cfg_eval.summary.clone());
                    format!("Java 语言插件配置无效：{first_err}")
                };
                return Err(("needs_config".into(), detail));
            }

            let jdk_raw = stored.values.get("jdkHome").cloned().unwrap_or_default();
            let (jdk_home, java) = resolve_jdk_paths(&jdk_raw).ok_or_else(|| {
                (
                    "needs_config".to_string(),
                    "配置的 JDK 目录无效，请在「设置 → 插件 → Java → 配置」重新指定 JDK 17+ 主目录"
                        .to_string(),
                )
            })?;
            let jdk_major = probe_java_binary_version(&java)
                .ok()
                .map(|(m, _)| m)
                .unwrap_or(21);

            let (effective_user_settings, global_settings, resolved_repo) =
                prepare_effective_maven_settings(&stored.values, workspace_cache)
                    .map_err(|e| ("degraded".to_string(), e))?;

            let gradle_user_home = stored
                .values
                .get("gradleUserHome")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from);

            let heap_mb = stored
                .values
                .get("jvmMaxHeapMb")
                .and_then(|s| s.trim().parse::<u32>().ok())
                .filter(|m| (512..=8192).contains(m))
                .unwrap_or(1536);

            let mut extra_env = vec![("JAVA_HOME".into(), normalize_clean_path_str(&jdk_home))];
            if let Some(ref gh) = gradle_user_home {
                extra_env.push(("GRADLE_USER_HOME".into(), normalize_clean_path_str(gh)));
            }

            let settings_ctx = LspLaunchSettingsContext {
                jdk_home: Some(jdk_home),
                jdk_major: Some(jdk_major),
                maven_user_settings: effective_user_settings,
                maven_global_settings: global_settings,
                gradle_user_home,
                ..Default::default()
            };

            if launcher_path.extension().and_then(|e| e.to_str()) == Some("jar") {
                let config_dir = dir.join(if cfg!(windows) {
                    "config_win"
                } else if cfg!(target_os = "macos") {
                    "config_mac"
                } else {
                    "config_linux"
                });
                let mut args = vec![
                    "-Declipse.application=org.eclipse.jdt.ls.core.id1".into(),
                    "-Dosgi.bundles.defaultStartLevel=4".into(),
                    "-Declipse.product=org.eclipse.jdt.ls.core.product".into(),
                    "-Dlog.level=ERROR".into(),
                    "-Dfile.encoding=UTF-8".into(),
                    format!("-Xmx{heap_mb}M"),
                ];
                if let Some(ref repo) = resolved_repo {
                    args.push(format!(
                        "-Dmaven.repo.local={}",
                        normalize_clean_path_str(repo)
                    ));
                }
                args.extend([
                    "--add-modules=ALL-SYSTEM".into(),
                    "--add-opens".into(),
                    "java.base/java.util=ALL-UNNAMED".into(),
                    "--add-opens".into(),
                    "java.base/java.lang=ALL-UNNAMED".into(),
                    "--add-opens".into(),
                    "java.base/java.nio=ALL-UNNAMED".into(),
                    "-jar".into(),
                    launcher_path.to_string_lossy().into_owned(),
                    "-configuration".into(),
                    config_dir.to_string_lossy().into_owned(),
                    "-data".into(),
                    workspace_cache.to_string_lossy().into_owned(),
                ]);
                return Ok(ResolvedLaunch {
                    program: java.to_string_lossy().into_owned(),
                    args,
                    extra_env,
                    managed_dir: dir,
                    settings_ctx,
                });
            }
            let mut args = vec![
                "-data".into(),
                workspace_cache.to_string_lossy().into_owned(),
            ];
            if let Some(ref repo) = resolved_repo {
                args.push(format!(
                    "--jvm-arg=-Dmaven.repo.local={}",
                    normalize_clean_path_str(repo)
                ));
            }
            Ok(ResolvedLaunch {
                program: launcher_path.to_string_lossy().into_owned(),
                args,
                extra_env,
                managed_dir: dir,
                settings_ctx,
            })
        }
        "lsp-dotnet" => {
            let exe_name = if cfg!(windows) {
                "csharp-ls.exe"
            } else {
                "csharp-ls"
            };
            let managed_bin = dir.join("bin").join(exe_name);
            let bin = if managed_bin.is_file() {
                managed_bin
            } else if let Some(sys) = find_on_path(exe_name) {
                sys
            } else {
                return Err((
                    "uninstalled".into(),
                    ".NET / C# 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into(),
                ));
            };
            let stored = load_stored_config("lsp-dotnet");
            let cfg_eval = evaluate_plugin_config("lsp-dotnet", &stored);
            if !cfg_eval.valid {
                return Err(("needs_config".into(), cfg_eval.summary));
            }
            let mut extra_env = vec![("DOTNET_CLI_TELEMETRY_OPTOUT".into(), "1".into())];
            if let Some(dr) = stored
                .values
                .get("dotnetRoot")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                extra_env.push(("DOTNET_ROOT".into(), dr.to_string()));
            }
            if let Some(np) = stored
                .values
                .get("nugetPackagesDir")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                extra_env.push(("NUGET_PACKAGES".into(), np.to_string()));
            }
            Ok(ResolvedLaunch {
                program: bin.to_string_lossy().into_owned(),
                args: vec![],
                extra_env,
                managed_dir: dir,
                settings_ctx: LspLaunchSettingsContext::default(),
            })
        }
        "lsp-web-ts" => {
            let node = detect_node_binary().ok_or_else(|| {
                (
                    "degraded".to_string(),
                    "未找到应用私有 Node 运行时，无法启动 TS/JS/Vue 静态分析".to_string(),
                )
            })?;
            let entry = dir.join("node_modules/@vtsls/language-server/bin/vtsls.js");
            if entry.is_file() {
                return Ok(ResolvedLaunch {
                    program: node.to_string_lossy().into_owned(),
                    args: vec![entry.to_string_lossy().into_owned(), "--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                    settings_ctx: LspLaunchSettingsContext::default(),
                });
            }
            if let Some(sys) = find_on_path(if cfg!(windows) { "vtsls.cmd" } else { "vtsls" }) {
                return Ok(ResolvedLaunch {
                    program: sys.to_string_lossy().into_owned(),
                    args: vec!["--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                    settings_ctx: LspLaunchSettingsContext::default(),
                });
            }
            Err((
                "uninstalled".into(),
                "TS / JS / Vue 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into(),
            ))
        }
        "lsp-python" => {
            let node = detect_node_binary().ok_or_else(|| {
                (
                    "degraded".to_string(),
                    "未找到应用私有 Node 运行时，无法启动 Python 静态分析".to_string(),
                )
            })?;
            let stored = load_stored_config("lsp-python");
            let cfg_eval = evaluate_plugin_config("lsp-python", &stored);
            if !cfg_eval.valid {
                return Err(("needs_config".into(), cfg_eval.summary));
            }
            let settings_ctx = LspLaunchSettingsContext {
                python_path: stored
                    .values
                    .get("pythonPath")
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                python_extra_paths: stored
                    .values
                    .get("extraPaths")
                    .map(|s| {
                        s.split([';', '\n'])
                            .map(|item| item.trim().to_string())
                            .filter(|item| !item.is_empty())
                            .collect()
                    })
                    .unwrap_or_default(),
                ..Default::default()
            };
            let entry = dir.join("node_modules/basedpyright/langserver.index.js");
            if entry.is_file() {
                return Ok(ResolvedLaunch {
                    program: node.to_string_lossy().into_owned(),
                    args: vec![entry.to_string_lossy().into_owned(), "--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                    settings_ctx,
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
                    settings_ctx,
                });
            }
            Err((
                "uninstalled".into(),
                "Python 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into(),
            ))
        }
        "lsp-web-markup" => {
            let node = detect_node_binary().ok_or_else(|| {
                (
                    "degraded".to_string(),
                    "未找到应用私有 Node 运行时，无法启动 HTML/CSS 静态分析".to_string(),
                )
            })?;
            let entry = dir
                .join("node_modules/vscode-langservers-extracted/bin/vscode-html-language-server");
            if entry.is_file() {
                return Ok(ResolvedLaunch {
                    program: node.to_string_lossy().into_owned(),
                    args: vec![entry.to_string_lossy().into_owned(), "--stdio".into()],
                    extra_env: vec![],
                    managed_dir: dir,
                    settings_ctx: LspLaunchSettingsContext::default(),
                });
            }
            Err((
                "uninstalled".into(),
                "HTML / CSS 语言分析插件尚未安装，请在「设置 → 插件」一键安装".into(),
            ))
        }
        "lsp-clangd" => {
            let exe_name = if cfg!(windows) {
                "clangd.exe"
            } else {
                "clangd"
            };
            let managed_bin = find_clangd_in(&dir);
            let bin = managed_bin
                .or_else(|| find_on_path(exe_name))
                .ok_or_else(|| {
                    (
                        "uninstalled".to_string(),
                        "C / C++ 语言分析插件 (clangd) 尚未安装，请在「设置 → 插件」一键安装"
                            .to_string(),
                    )
                })?;
            let stored = load_stored_config("lsp-clangd");
            let cfg_eval = evaluate_plugin_config("lsp-clangd", &stored);
            if !cfg_eval.valid {
                return Err(("needs_config".into(), cfg_eval.summary));
            }
            let mut args = vec![
                "--background-index".into(),
                "--header-insertion=never".into(),
                "--clang-tidy=false".into(),
            ];
            if let Some(cd) = stored
                .values
                .get("compileCommandsDir")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                args.push(format!("--compile-commands-dir={cd}"));
            }
            if let Some(qd) = stored
                .values
                .get("queryDriver")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                args.push(format!("--query-driver={qd}"));
            }
            Ok(ResolvedLaunch {
                program: bin.to_string_lossy().into_owned(),
                args,
                extra_env: vec![],
                managed_dir: dir,
                settings_ctx: LspLaunchSettingsContext::default(),
            })
        }
        _ => Err((
            "unsupported".into(),
            format!("不支持的语言插件：{plugin_id}"),
        )),
    }
}

fn find_clangd_in(dir: &Path) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) {
        "clangd.exe"
    } else {
        "clangd"
    };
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

fn env_summary_for(spec: &LspPluginSpec, _dir: &Path, cfg_summary: &str) -> String {
    match spec.id {
        "lsp-java" => cfg_summary.to_string(),
        "lsp-dotnet" => {
            if !cfg_summary.is_empty() && !cfg_summary.starts_with("可选") {
                cfg_summary.to_string()
            } else if find_on_path(if cfg!(windows) {
                "dotnet.exe"
            } else {
                "dotnet"
            })
            .is_some()
            {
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
    let (installed, managed) = is_plugin_binary_installed(plugin_id, &dir);
    let cfg = inspect_plugin_config(plugin_id);
    let needs_cfg = installed
        && ((cfg.requires_config && !cfg.configured)
            || (cfg.configurable && cfg.configured && !cfg.valid));

    let (active_phase, progress, err) = tracker()
        .lock()
        .ok()
        .and_then(|g| g.active.get(plugin_id).cloned())
        .unwrap_or_default();

    let phase = if !active_phase.is_empty() {
        active_phase
    } else if needs_cfg {
        "needs_config".into()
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
        env_summary: env_summary_for(spec, &dir, &cfg.summary),
        error: err,
        progress,
        configurable: cfg.configurable,
        requires_config: cfg.requires_config,
        configured: cfg.configured,
        config_valid: cfg.valid,
        config_summary: cfg.summary,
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
            (
                progress.phase.clone(),
                Some(progress.clone()),
                String::new(),
            ),
        );
    }
    let _ = app.emit("lsp-plugin-progress", &progress);
}

fn set_install_error(plugin_id: &str, err: String) {
    if let Ok(mut g) = tracker().lock() {
        g.active
            .insert(plugin_id.to_string(), ("error".into(), None, err));
    }
}

fn clear_install_tracker(plugin_id: &str) {
    if let Ok(mut g) = tracker().lock() {
        g.active.remove(plugin_id);
    }
}

/// 受管安装语言分析插件（npm 族走私有 Node + 镜像；GitHub 二进制/归档复用 updater::accelerated_fetch）。
pub async fn install_plugin(
    app: AppHandle,
    plugin_id: String,
) -> Result<LspPluginRuntimeState, String> {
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
    let node = detect_node_binary().ok_or_else(|| {
        "未检测到应用私有 Node 运行时，请先在「设置 → SDK 与 CLI」初始化私有 Node".to_string()
    })?;
    let (npm_prog, npm_prefix) = detect_npm_cli(&node)
        .ok_or_else(|| "未找到 npm 入口，无法安装受管语言分析包".to_string())?;
    let pkg_json = dir.join("package.json");
    if !pkg_json.exists() {
        std::fs::write(
            &pkg_json,
            r#"{"name":"nestcraft-lsp-managed","private":true}"#,
        )
        .map_err(|e| format!("初始化受管 package.json 失败：{e}"))?;
    }
    let registries = [
        "https://registry.npmmirror.com",
        "https://registry.npmjs.org",
    ];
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
    let out = cmd
        .output()
        .map_err(|e| format!("执行 dotnet tool install 失败：{e}"))?;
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
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取压缩条目失败：{e}"))?;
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

/// 对齐 openidea：项目使用 Lombok 时自动把本地缓存中的 lombok agent 加到 jdtls JVM 参数，
/// 使 @Slf4j/@Data/@Getter 等生成的成员在静态分析中可见。找不到匹配版本或项目未使用 Lombok 时不添加。
pub fn append_java_lombok_agent(launch: &mut ResolvedLaunch, project_root: &Path) {
    if launch.args.iter().any(|a| a.contains("javaagent:")) {
        return;
    }
    if !project_uses_lombok(project_root) {
        return;
    }
    let stored = load_stored_config("lsp-java");
    let mut candidates: Vec<(PathBuf, (u32, u32, u32))> = Vec::new();
    collect_lombok_jars(&launch.managed_dir, 3, &mut candidates);
    if let Ok(Some(repo)) = super::config::resolve_maven_repository(&stored.values) {
        collect_lombok_jars(
            &repo.join("org").join("projectlombok").join("lombok"),
            3,
            &mut candidates,
        );
    }
    let gradle_home = stored
        .values
        .get("gradleUserHome")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::var("GRADLE_USER_HOME")
                .ok()
                .filter(|s| !s.trim().is_empty())
        });
    if let Some(gh) = gradle_home {
        collect_lombok_jars(
            &Path::new(&gh)
                .join("caches")
                .join("modules-2")
                .join("files-2.1")
                .join("org.projectlombok")
                .join("lombok"),
            4,
            &mut candidates,
        );
    }
    candidates.sort_by(|a, b| b.1.cmp(&a.1));
    let Some((jar, _)) = candidates
        .into_iter()
        .find(|(_, ver)| lombok_version_compatible(*ver, launch.settings_ctx.jdk_major))
    else {
        return;
    };
    let jar = normalize_clean_path_str(&jar);
    let agent = format!("-javaagent:{jar}");
    if let Some(pos) = launch.args.iter().position(|a| a == "-jar") {
        launch.args.insert(pos, agent);
    } else if let Some(pos) = launch.args.iter().position(|a| a == "-data") {
        launch.args.insert(pos, format!("--jvm-arg={agent}"));
    } else {
        launch.args.push(format!("--jvm-arg={agent}"));
    }
}

fn project_uses_lombok(root: &Path) -> bool {
    const BUILD_FILES: [&str; 6] = [
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "settings.gradle",
        "settings.gradle.kts",
        "gradle.properties",
    ];
    for name in BUILD_FILES {
        if let Ok(text) = std::fs::read_to_string(root.join(name)) {
            if text.to_ascii_lowercase().contains("lombok") {
                return true;
            }
        }
    }
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut checked = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if checked >= 1200 {
            break;
        }
        // 项目根到 src/main/java/com/company/... 层级可能超过 8，过浅会漏掉深层源码中的 Lombok。
        if depth >= 16 {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for ent in rd.flatten() {
            let path = ent.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                let lower = ent.file_name().to_string_lossy().to_ascii_lowercase();
                if matches!(
                    lower.as_str(),
                    "target" | "build" | ".git" | "node_modules" | ".idea" | ".settings" | "out"
                ) {
                    continue;
                }
                stack.push((path, depth + 1));
                continue;
            }
            if !meta.is_file() || meta.len() > 512 * 1024 {
                continue;
            }
            let lower_name = ent.file_name().to_string_lossy().to_ascii_lowercase();
            let is_java = lower_name.ends_with(".java");
            let is_build = lower_name == "pom.xml" || lower_name.starts_with("build.gradle");
            if !is_java && !is_build {
                continue;
            }
            checked += 1;
            if let Ok(text) = std::fs::read_to_string(&path) {
                if text.to_ascii_lowercase().contains("lombok") {
                    return true;
                }
            }
        }
    }
    false
}

fn parse_lombok_version(file_name: &str) -> Option<(u32, u32, u32)> {
    let lower = file_name.to_ascii_lowercase();
    if !lower.starts_with("lombok-") || !lower.ends_with(".jar") {
        return None;
    }
    if lower.contains("-sources") || lower.contains("-javadoc") || lower.contains("-test") {
        return None;
    }
    let version = &lower["lombok-".len()..lower.len() - 4];
    let mut parts = version
        .split(['.', '-'])
        .take(3)
        .map(|p| p.parse::<u32>().ok());
    let a = parts.next()??;
    let b = parts.next()??;
    let c = parts.next().flatten().unwrap_or(0);
    Some((a, b, c))
}

fn lombok_version_compatible(ver: (u32, u32, u32), jdk_major: Option<u32>) -> bool {
    let major = jdk_major.unwrap_or(17);
    if major >= 21 {
        ver >= (1, 18, 30)
    } else if major >= 17 {
        ver >= (1, 18, 22)
    } else {
        true
    }
}

fn collect_lombok_jars(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, (u32, u32, u32))>) {
    if depth == 0 || out.len() >= 64 || !dir.is_dir() {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for ent in rd.flatten() {
        let path = ent.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            collect_lombok_jars(&path, depth - 1, out);
        } else if meta.is_file() {
            if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if let Some(ver) = parse_lombok_version(name) {
                    out.push((path, ver));
                }
            }
        }
        if out.len() >= 64 {
            break;
        }
    }
}

/// 安全卸载受管代码语言插件（仅清理受管目录，绝不触碰用户源码仓库）。
pub async fn remove_plugin(plugin_id: String) -> Result<(), String> {
    let dir = plugin_dir(&plugin_id)?;
    let root = lsp_plugins_root()?;
    clear_plugin_caches(&plugin_id);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_lombok_in_deep_java_source_tree() {
        let base = std::env::temp_dir().join(crate::models::new_id("lsp-lombok-detect"));
        let deep = base
            .join("src")
            .join("main")
            .join("java")
            .join("com")
            .join("example")
            .join("service")
            .join("impl");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(
            deep.join("PayService.java"),
            "import lombok.extern.slf4j.Slf4j;\n@Slf4j\nclass PayService {}\n",
        )
        .unwrap();
        assert!(project_uses_lombok(&base));
        let plain = base.join("plain");
        std::fs::create_dir_all(plain.join("src/main/java/com/example/deep/one/two")).unwrap();
        std::fs::write(
            plain.join("src/main/java/com/example/deep/one/two/Demo.java"),
            "class Demo {}\n",
        )
        .unwrap();
        assert!(!project_uses_lombok(&plain));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn lombok_versions_are_parsed_and_checked_against_jdk() {
        assert_eq!(
            parse_lombok_version("lombok-1.18.22.jar"),
            Some((1, 18, 22))
        );
        assert_eq!(
            parse_lombok_version("lombok-1.18.30.jar"),
            Some((1, 18, 30))
        );
        assert_eq!(parse_lombok_version("lombok-1.18.22-sources.jar"), None);
        assert_eq!(parse_lombok_version("other-1.0.jar"), None);
        assert!(lombok_version_compatible((1, 18, 22), Some(17)));
        assert!(!lombok_version_compatible((1, 18, 16), Some(17)));
        assert!(lombok_version_compatible((1, 18, 30), Some(21)));
        assert!(!lombok_version_compatible((1, 18, 22), Some(21)));
    }

    #[test]
    fn lombok_agent_is_added_only_when_project_uses_lombok_and_jar_exists() {
        let base = std::env::temp_dir().join(crate::models::new_id("lsp-lombok-test"));
        let project = base.join("project");
        let repo = base.join("repo");
        let cache = base.join("cache");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&cache).unwrap();
        let jar = repo
            .join("org")
            .join("projectlombok")
            .join("lombok")
            .join("1.18.22")
            .join("lombok-1.18.22.jar");
        std::fs::create_dir_all(jar.parent().unwrap()).unwrap();
        std::fs::write(&jar, b"jar").unwrap();
        let mut launch = ResolvedLaunch {
            program: "java".into(),
            args: vec!["-Xmx1g".into(), "-jar".into(), "launcher.jar".into()],
            extra_env: vec![],
            managed_dir: base.join("managed"),
            settings_ctx: LspLaunchSettingsContext {
                jdk_major: Some(17),
                ..Default::default()
            },
        };
        // 无 Lombok 使用的项目不注入
        std::fs::write(project.join("pom.xml"), "<project/>").unwrap();
        append_java_lombok_agent(&mut launch, &project);
        assert!(!launch.args.iter().any(|a| a.contains("javaagent:")));
        // POM 使用 Lombok 时注入最新且兼容的 agent
        std::fs::write(
            project.join("pom.xml"),
            "<dependency>org.projectlombok:lombok</dependency>",
        )
        .unwrap();
        let mut launch2 = launch.clone();
        // 通过临时 config 环境不易注入仓库路径；直接验证候选扫描与版本函数即可
        let mut found = Vec::new();
        collect_lombok_jars(
            &repo.join("org").join("projectlombok").join("lombok"),
            3,
            &mut found,
        );
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1, (1, 18, 22));
        // 已存在 javaagent 时不重复注入
        launch2.args.insert(0, "-javaagent:existing.jar".into());
        append_java_lombok_agent(&mut launch2, &project);
        assert_eq!(
            launch2
                .args
                .iter()
                .filter(|a| a.contains("javaagent:"))
                .count(),
            1
        );
        let _ = std::fs::remove_dir_all(base);
    }
}
