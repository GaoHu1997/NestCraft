//! CR-160：编码区通用静态只读 LSP 宿主与 Tauri IPC 命令入口。
//! - 按 `(root_key, plugin_id)` 懒启动、并发复用、切换项目/卸载自动回收；
//! - 完整支持 `definition`、`implementation`（含方法级）、`typeDefinition`、`references`、`hover`、
//!   以及 Java `jdt://` / .NET `csharp-meta://` / 外部依赖包只读打开与链式跳转。

pub mod config;
pub mod diag;
pub mod external;
pub mod installer;
pub mod registry;
pub mod transport;

use config::{
    configs_file_path, detect_draft_candidates, evaluate_plugin_config, inspect_plugin_config,
    requires_explicit_config, save_stored_config_to, LspPluginConfigState, StoredPluginConfig,
};
use external::{
    display_name_for_uri, file_uri_to_path, infer_package_label, is_external_path,
    is_forbidden_sensitive_path, path_to_file_uri, read_archive_entry, read_external_file,
    strip_windows_verbatim, ReadonlyAllowlist, ReadonlyDocPayload,
};
use installer::{
    clear_plugin_caches, inspect_all_states, inspect_plugin_state, install_plugin, lsp_cache_dir,
    remove_plugin, resolve_launch, reveal_plugin_dir, LspPluginRuntimeState,
};
use registry::{initialization_options, language_id_for_path, spec_for_path, workspace_settings};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tokio::sync::Mutex;
use transport::LspTransport;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NavKind {
    Definition,
    Implementation,
    TypeDefinition,
    References,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspLocationTarget {
    pub uri: String,
    pub path: String,
    pub display_path: String,
    pub is_external: bool,
    pub is_decompiled: bool,
    pub package_label: Option<String>,
    pub line: u32,
    pub col: u32,
    pub name: String,
    pub kind: String,
    pub relation: Option<String>,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspNavResult {
    pub engine_ready: bool,
    pub plugin_id: Option<String>,
    pub status: String, // ready | indexing | uninstalled | degraded | unsupported
    pub message: Option<String>,
    pub targets: Vec<LspLocationTarget>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspHoverResult {
    pub signature: String,
    pub documentation: String,
    pub engine_label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspStatusInfo {
    pub supported: bool,
    pub plugin_id: Option<String>,
    pub plugin_name: Option<String>,
    pub status: String, // ready | needs_config | indexing | starting | uninstalled | degraded | unsupported
    pub progress_message: Option<String>,
    pub progress_percent: Option<u32>,
    pub supports_implementation: bool,
    pub supports_decompile: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspPluginConfigSaveResult {
    pub saved: bool,
    pub config: LspPluginConfigState,
    pub plugin: LspPluginRuntimeState,
}

#[derive(Debug, Clone, Default)]
struct ServerCaps {
    definition: bool,
    implementation: bool,
    type_definition: bool,
    references: bool,
    hover: bool,
}

struct OpenedDoc {
    version: i32,
    language_id: String,
    text: String,
}

struct ServerInstance {
    plugin_id: String,
    root_path: PathBuf,
    transport: Arc<LspTransport>,
    caps: ServerCaps,
    opened_docs: Mutex<HashMap<String, OpenedDoc>>,
    /// Set when a document is opened/changed before JDT.LS finishes importing the workspace.
    /// Those documents bind to the standalone fallback project and must be reopened afterwards.
    pending_rebind: AtomicBool,
    progress: Arc<std::sync::Mutex<(Option<String>, Option<u32>)>>,
    service_ready: Arc<AtomicBool>,
    last_used: Mutex<Instant>,
}

impl ServerInstance {
    fn needs_import_binding(&self) -> bool {
        self.plugin_id == "lsp-java"
    }

    /// Reopen every open document once jdtls has imported the workspace so documents that were
    /// opened during import rebind to the real Java project instead of the standalone fallback.
    async fn rebind_open_documents(&self) {
        // Hold the map lock across the notifications so a concurrent didChange cannot interleave
        // between didClose and didOpen and leave the server with stale text.
        let opened = self.opened_docs.lock().await;
        if opened.is_empty() {
            return;
        }
        let mut items: Vec<(String, OpenedDoc)> = opened
            .iter()
            .map(|(uri, doc)| {
                (
                    uri.clone(),
                    OpenedDoc {
                        version: doc.version,
                        language_id: doc.language_id.clone(),
                        text: doc.text.clone(),
                    },
                )
            })
            .collect();
        items.sort_by(|a, b| a.0.cmp(&b.0));
        for (uri, doc) in items {
            let _ = self
                .transport
                .notify(
                    "textDocument/didClose",
                    json!({ "textDocument": { "uri": uri } }),
                )
                .await;
            let _ = self
                .transport
                .notify(
                    "textDocument/didOpen",
                    json!({
                        "textDocument": {
                            "uri": uri,
                            "languageId": doc.language_id,
                            "version": doc.version,
                            "text": doc.text
                        }
                    }),
                )
                .await;
        }
        drop(opened);
    }

    async fn ensure_bound_after_import(&self) -> bool {
        if !self.needs_import_binding() || !self.service_ready.load(Ordering::Acquire) {
            return false;
        }
        if self.pending_rebind.swap(false, Ordering::AcqRel) {
            self.rebind_open_documents().await;
            true
        } else {
            false
        }
    }
}

#[derive(Default)]
struct LspManager {
    instances: Mutex<HashMap<(String, String), Arc<ServerInstance>>>,
    start_locks: Mutex<HashMap<(String, String), Arc<Mutex<()>>>>,
    allowlist: ReadonlyAllowlist,
}

static MANAGER: OnceLock<LspManager> = OnceLock::new();

fn manager() -> &'static LspManager {
    MANAGER.get_or_init(LspManager::default)
}

fn canonical_root_key(root_uri: &str) -> (PathBuf, String) {
    let raw_p = std::fs::canonicalize(root_uri).unwrap_or_else(|_| PathBuf::from(root_uri));
    let p = strip_windows_verbatim(&raw_p);
    let raw = p.to_string_lossy().replace('\\', "/");
    let key = if cfg!(windows) {
        raw.to_ascii_lowercase()
    } else {
        raw
    };
    (p, key)
}

fn short_hash(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let hex = format!("{:x}", h.finalize());
    hex[..16].to_string()
}

fn to_lsp_uri(doc_path_or_uri: &str) -> String {
    if doc_path_or_uri.contains("://") || doc_path_or_uri.starts_with("jar:") {
        doc_path_or_uri.to_string()
    } else {
        path_to_file_uri(Path::new(doc_path_or_uri))
    }
}

fn parse_capabilities(init_result: &Value) -> ServerCaps {
    let caps = &init_result["capabilities"];
    let enabled = |v: &Value| -> bool { v.as_bool().unwrap_or(false) || v.is_object() };
    ServerCaps {
        definition: enabled(&caps["definitionProvider"]),
        implementation: enabled(&caps["implementationProvider"]),
        type_definition: enabled(&caps["typeDefinitionProvider"]),
        references: enabled(&caps["referencesProvider"]),
        hover: enabled(&caps["hoverProvider"]),
    }
}

impl LspManager {
    async fn get_or_start(
        &self,
        root_uri: &str,
        plugin_id: &str,
    ) -> Result<Arc<ServerInstance>, (String, String)> {
        let (root_path, root_key) = canonical_root_key(root_uri);
        let key = (root_key.clone(), plugin_id.to_string());
        if let Some(inst) = self.live_instance(&key).await {
            return Ok(inst);
        }

        // Single-flight startup per (root, plugin): prewarm, hover and click may race while
        // the first initialize is still running; only one language server may be spawned.
        let start_lock = {
            let mut locks = self.start_locks.lock().await;
            Arc::clone(
                locks
                    .entry(key.clone())
                    .or_insert_with(|| Arc::new(Mutex::new(()))),
            )
        };
        let _start_guard = start_lock.lock().await;
        if let Some(inst) = self.live_instance(&key).await {
            return Ok(inst);
        }

        let cache = lsp_cache_dir(&short_hash(&root_key), plugin_id)
            .map_err(|e| ("degraded".to_string(), e))?;
        let mut launch = resolve_launch(plugin_id, &cache)?;
        if plugin_id == "lsp-java" {
            installer::append_java_lombok_agent(&mut launch, &root_path);
        }
        let ws_settings = workspace_settings(plugin_id, &launch.managed_dir, &launch.settings_ctx);
        let init_opts =
            initialization_options(plugin_id, &launch.managed_dir, &launch.settings_ctx);

        let progress_state: Arc<std::sync::Mutex<(Option<String>, Option<u32>)>> = Arc::new(
            std::sync::Mutex::new((Some("正在初始化静态分析引擎…".into()), None)),
        );
        let service_ready = Arc::new(AtomicBool::new(plugin_id != "lsp-java"));
        let prog_cb_state = Arc::clone(&progress_state);
        let cb: transport::ProgressCallback = Arc::new(move |msg, pct| {
            if let Ok(mut g) = prog_cb_state.lock() {
                *g = (msg, pct);
            }
        });
        let ready_flag = Arc::clone(&service_ready);
        let ready_cb: transport::ServiceReadyCallback = Arc::new(move || {
            ready_flag.store(true, Ordering::Release);
        });

        let transport = LspTransport::spawn(
            &launch.program,
            &launch.args,
            &root_path,
            &launch.extra_env,
            ws_settings.clone(),
            Some(cb),
            Some(ready_cb),
        )
        .map_err(|e| ("degraded".to_string(), e))?;

        let root_file_uri = path_to_file_uri(&root_path);
        let init_params = json!({
            "processId": std::process::id(),
            "rootUri": root_file_uri,
            "workspaceFolders": [{
                "uri": root_file_uri,
                "name": root_path.file_name().and_then(|n| n.to_str()).unwrap_or("workspace")
            }],
            "initializationOptions": init_opts,
            "capabilities": {
                "workspace": {
                    "configuration": true,
                    "didChangeConfiguration": { "dynamicRegistration": false }
                },
                "textDocument": {
                    "synchronization": { "didSave": true, "dynamicRegistration": false },
                    "definition": { "linkSupport": true },
                    "implementation": { "linkSupport": true },
                    "typeDefinition": { "linkSupport": true },
                    "references": {},
                    "hover": { "contentFormat": ["markdown", "plaintext"] }
                },
                "window": { "workDoneProgress": true }
            }
        });

        // openidea 对 jdtls 首次导入给予较长等待（其 READY_TIMEOUT 240s）；冷启动加载 OSGi 与 Maven
        // 工程时 30s 容易超时误判失败，Java 使用 240s，其余语言维持 30s。
        let init_timeout = if plugin_id == "lsp-java" {
            Duration::from_secs(240)
        } else {
            Duration::from_secs(30)
        };
        let init_res = transport
            .request("initialize", init_params, init_timeout)
            .await;
        let init_value = match init_res {
            Ok(v) => v,
            Err(e) => {
                let stderr_tail = transport
                    .last_stderr_summary()
                    .map(|s| format!("（{s}）"))
                    .unwrap_or_default();
                transport.shutdown().await;
                return Err((
                    "degraded".to_string(),
                    format!("LSP 初始化失败：{e}{stderr_tail}"),
                ));
            }
        };
        let _ = transport.notify("initialized", json!({})).await;
        let _ = transport
            .notify(
                "workspace/didChangeConfiguration",
                json!({ "settings": ws_settings }),
            )
            .await;
        if plugin_id == "lsp-java" {
            if let Ok(mut g) = progress_state.lock() {
                *g = (Some("正在静态解析项目与 Maven 依赖索引…".into()), None);
            }
        } else if let Ok(mut g) = progress_state.lock() {
            *g = (None, None);
        }

        let caps = parse_capabilities(&init_value);
        let inst = Arc::new(ServerInstance {
            plugin_id: plugin_id.to_string(),
            root_path,
            transport,
            caps,
            opened_docs: Mutex::new(HashMap::new()),
            pending_rebind: AtomicBool::new(false),
            progress: progress_state,
            service_ready,
            last_used: Mutex::new(Instant::now()),
        });
        let mut map = self.instances.lock().await;
        map.insert(key, Arc::clone(&inst));
        drop(map);
        if plugin_id == "lsp-java" {
            let weak = Arc::downgrade(&inst);
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    let Some(inst) = weak.upgrade() else { break };
                    if !inst.transport.is_alive() {
                        break;
                    }
                    if inst.service_ready.load(Ordering::Acquire) {
                        inst.ensure_bound_after_import().await;
                        break;
                    }
                }
            });
        }
        Ok(inst)
    }

    async fn live_instance(&self, key: &(String, String)) -> Option<Arc<ServerInstance>> {
        let mut map = self.instances.lock().await;
        if let Some(inst) = map.get(key) {
            if inst.transport.is_alive() {
                *inst.last_used.lock().await = Instant::now();
                return Some(Arc::clone(inst));
            }
            map.remove(key);
        }
        None
    }

    async fn shutdown_root(&self, root_uri: &str) {
        let (_, root_key) = canonical_root_key(root_uri);
        self.allowlist.clear_root(&root_key);
        let victims: Vec<Arc<ServerInstance>> = {
            let mut map = self.instances.lock().await;
            let keys: Vec<(String, String)> = map
                .keys()
                .filter(|(rk, _)| rk == &root_key)
                .cloned()
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for inst in victims {
            inst.transport.shutdown().await;
        }
    }

    async fn shutdown_plugin(&self, plugin_id: &str) {
        let victims: Vec<Arc<ServerInstance>> = {
            let mut map = self.instances.lock().await;
            let keys: Vec<(String, String)> = map
                .keys()
                .filter(|(_, pid)| pid == plugin_id)
                .cloned()
                .collect();
            keys.into_iter().filter_map(|k| map.remove(&k)).collect()
        };
        for inst in victims {
            inst.transport.shutdown().await;
        }
    }
}

fn read_preview_line(uri: &str, line_1based: u32) -> String {
    let Some(path) = file_uri_to_path(uri) else {
        return String::new();
    };
    if is_forbidden_sensitive_path(&path) {
        return String::new();
    }
    let Ok(meta) = std::fs::metadata(&path) else {
        return String::new();
    };
    if !meta.is_file() || meta.len() > 2 * 1024 * 1024 {
        return String::new();
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return String::new();
    };
    text.lines()
        .nth(line_1based.saturating_sub(1) as usize)
        .map(|s| s.trim().chars().take(200).collect())
        .unwrap_or_default()
}

fn parse_lsp_locations(
    val: &Value,
    root_path: &Path,
    root_key: &str,
    allowlist: &ReadonlyAllowlist,
    relation: Option<&str>,
) -> Vec<LspLocationTarget> {
    let raw_items: Vec<&Value> = if let Some(arr) = val.as_array() {
        arr.iter().collect()
    } else if val.is_object() {
        vec![val]
    } else {
        Vec::new()
    };

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in raw_items {
        // 兼容 Location 与 LocationLink
        let uri_opt = item
            .get("targetUri")
            .or_else(|| item.get("uri"))
            .and_then(|v| v.as_str());
        let Some(uri) = uri_opt else { continue };
        let range = item
            .get("targetSelectionRange")
            .or_else(|| item.get("targetRange"))
            .or_else(|| item.get("range"));
        let line = range.and_then(|r| r["start"]["line"].as_u64()).unwrap_or(0) as u32 + 1;
        let col = range
            .and_then(|r| r["start"]["character"].as_u64())
            .unwrap_or(0) as u32
            + 1;

        let dedup = format!("{uri}#{line}:{col}");
        if !seen.insert(dedup) {
            continue;
        }

        let is_virtual = uri.starts_with("jdt://")
            || uri.starts_with("csharp-meta://")
            || uri.starts_with("csharp:/")
            || uri.starts_with("jar:")
            || uri.starts_with("zip:")
            || uri.starts_with("jrt:");

        let (path_str, is_external, is_decompiled, display_path, pkg_label) = if is_virtual {
            allowlist.issue(root_key, uri);
            let pkg = infer_package_label(uri);
            let name = display_name_for_uri(uri);
            (
                uri.to_string(),
                true,
                uri.starts_with("jdt://")
                    || uri.starts_with("csharp-meta://")
                    || uri.starts_with("csharp:/"),
                format!("{pkg} › {name}"),
                Some(pkg),
            )
        } else if let Some(p) = file_uri_to_path(uri) {
            let p = strip_windows_verbatim(&p);
            if is_forbidden_sensitive_path(&p) {
                continue;
            }
            let ext = is_external_path(root_path, &p);
            if ext {
                allowlist.issue(root_key, uri);
                let pkg = infer_package_label(uri);
                let disp = format!("{pkg} › {}", display_name_for_uri(uri));
                (uri.to_string(), true, false, disp, Some(pkg))
            } else {
                let p_str = p.to_string_lossy().to_string();
                let rel = p
                    .strip_prefix(root_path)
                    .map(|r| r.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_else(|_| p_str.clone());
                (p_str, false, false, rel, None)
            }
        } else {
            continue;
        };

        let preview = if is_decompiled {
            "来自依赖包反编译 / 元数据（只读）".into()
        } else {
            read_preview_line(uri, line)
        };

        out.push(LspLocationTarget {
            uri: uri.to_string(),
            path: path_str,
            display_path,
            is_external,
            is_decompiled,
            package_label: pkg_label,
            line,
            col,
            name: display_name_for_uri(uri),
            kind: if is_external {
                "external".into()
            } else {
                "symbol".into()
            },
            relation: relation.map(|s| s.to_string()),
            preview,
        });
        if out.len() >= 50 {
            break;
        }
    }
    out
}

fn is_java_ident_start(c: char) -> bool {
    c == '_' || c == '$' || c.is_alphabetic()
}

fn is_java_ident_part(c: char) -> bool {
    c == '_' || c == '$' || c.is_alphanumeric()
}

/// Alternate anchor for an annotation click (UTF-16 column, same line):
/// - click on `@` -> first identifier character of the annotation type
/// - click inside an annotation name (including qualified `@pkg.Name`) -> its `@`
///
/// JDT.LS resolves annotations at different positions depending on whether the open document
/// is bound to the imported Java project; trying the raw click first and this alternate anchor
/// only when the first query is empty keeps both healthy and pre-import states working.
fn annotation_fallback_position(
    text: Option<&str>,
    line: u32,
    character: u32,
) -> Option<(u32, u32)> {
    let src = text?;
    let line_str = src.lines().nth(line as usize)?;
    let utf16: Vec<u16> = line_str.encode_utf16().collect();
    let idx = character as usize;
    if idx >= utf16.len() {
        return None;
    }
    let ch = |i: usize| -> Option<char> { utf16.get(i).and_then(|u| char::from_u32(*u as u32)) };
    if utf16[idx] == b'@' as u16 {
        let mut next = idx + 1;
        while next < utf16.len() && matches!(ch(next), Some(' ' | '\t')) {
            next += 1;
        }
        if ch(next).is_some_and(is_java_ident_start) {
            return Some((line, next as u32));
        }
        return None;
    }
    if !ch(idx).is_some_and(is_java_ident_part) {
        return None;
    }
    let mut start = idx;
    while start > 0 && ch(start - 1).is_some_and(is_java_ident_part) {
        start -= 1;
    }
    loop {
        let mut at = start;
        while at > 0 && matches!(ch(at - 1), Some(' ' | '\t')) {
            at -= 1;
        }
        if at > 0 && utf16[at - 1] == b'@' as u16 {
            return Some((line, (at - 1) as u32));
        }
        if at > 0 && utf16[at - 1] == b'.' as u16 {
            let mut prev = at - 1;
            while prev > 0 && matches!(ch(prev - 1), Some(' ' | '\t')) {
                prev -= 1;
            }
            if prev > 0 && ch(prev - 1).is_some_and(is_java_ident_part) {
                let mut s = prev;
                while s > 0 && ch(s - 1).is_some_and(is_java_ident_part) {
                    s -= 1;
                }
                start = s;
                continue;
            }
        }
        return None;
    }
}

/* ---------------- Tauri Commands ---------------- */

#[tauri::command]
pub fn lsp_plugins_state() -> Result<Vec<LspPluginRuntimeState>, String> {
    inspect_all_states()
}

#[tauri::command]
pub fn lsp_plugin_state(plugin_id: String) -> Result<LspPluginRuntimeState, String> {
    inspect_plugin_state(&plugin_id)
}

#[tauri::command]
pub async fn lsp_plugin_install(
    app: AppHandle,
    plugin_id: String,
) -> Result<LspPluginRuntimeState, String> {
    install_plugin(app, plugin_id).await
}

#[tauri::command]
pub async fn lsp_plugin_remove(plugin_id: String) -> Result<(), String> {
    manager().shutdown_plugin(&plugin_id).await;
    remove_plugin(plugin_id).await
}

#[tauri::command]
pub fn lsp_plugin_reveal(plugin_id: String) -> Result<(), String> {
    reveal_plugin_dir(&plugin_id)
}

#[tauri::command]
pub fn lsp_plugin_config_get(plugin_id: String) -> Result<LspPluginConfigState, String> {
    Ok(inspect_plugin_config(&plugin_id))
}

#[tauri::command]
pub fn lsp_plugin_config_detect(plugin_id: String) -> Result<HashMap<String, String>, String> {
    Ok(detect_draft_candidates(&plugin_id))
}

#[tauri::command]
pub async fn lsp_plugin_config_save(
    plugin_id: String,
    values: HashMap<String, String>,
) -> Result<LspPluginConfigSaveResult, String> {
    let mut cleaned = HashMap::new();
    for (k, v) in values {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cleaned.insert(k, t);
        }
    }
    let candidate = StoredPluginConfig {
        configured: !cleaned.is_empty() || !requires_explicit_config(&plugin_id),
        updated_at: 0,
        values: cleaned.clone(),
    };
    let eval = evaluate_plugin_config(&plugin_id, &candidate);
    if !eval.valid || (eval.requires_config && !eval.configured) {
        let plugin = inspect_plugin_state(&plugin_id)?;
        return Ok(LspPluginConfigSaveResult {
            saved: false,
            config: eval,
            plugin,
        });
    }
    let cfg_file = configs_file_path()?;
    let stored = save_stored_config_to(&cfg_file, &plugin_id, cleaned)?;
    // 关闭正在运行的旧实例并清理旧工作空间索引缓存，使新 JDK / Maven 仓库配置立即生效
    manager().shutdown_plugin(&plugin_id).await;
    clear_plugin_caches(&plugin_id);
    let fresh_config = evaluate_plugin_config(&plugin_id, &stored);
    let fresh_plugin = inspect_plugin_state(&plugin_id)?;
    Ok(LspPluginConfigSaveResult {
        saved: true,
        config: fresh_config,
        plugin: fresh_plugin,
    })
}

#[tauri::command]
pub async fn lsp_status(root_uri: String, path: String) -> Result<LspStatusInfo, String> {
    let Some(spec) = spec_for_path(&path) else {
        return Ok(LspStatusInfo {
            supported: false,
            plugin_id: None,
            plugin_name: None,
            status: "unsupported".into(),
            progress_message: None,
            progress_percent: None,
            supports_implementation: false,
            supports_decompile: false,
        });
    };

    let (_, root_key) = canonical_root_key(&root_uri);
    let key = (root_key, spec.id.to_string());
    let running = {
        let map = manager().instances.lock().await;
        map.get(&key).cloned()
    };
    if let Some(inst) = running {
        if inst.transport.is_alive() {
            let (msg, pct) = inst
                .progress
                .lock()
                .ok()
                .map(|g| g.clone())
                .unwrap_or((None, None));
            // 语言服务是否可导航以真实导入信号为准（Java 为 ServiceReady），不再按固定
            // 25 秒强行标记 ready，避免导入尚未完成时误导用户与关闭等待逻辑。
            let importing =
                !inst.service_ready.load(Ordering::Acquire) || pct.is_some() || msg.is_some();
            let status = if importing { "indexing" } else { "ready" };
            let progress_message = if importing {
                msg.or_else(|| Some("正在导入项目与依赖索引…".into()))
            } else {
                None
            };
            return Ok(LspStatusInfo {
                supported: true,
                plugin_id: Some(spec.id.into()),
                plugin_name: Some(spec.short_name.into()),
                status: status.into(),
                progress_message,
                progress_percent: pct,
                supports_implementation: inst.caps.implementation || spec.supports_implementation,
                supports_decompile: spec.supports_decompile,
            });
        }
    }

    let plugin_state = inspect_plugin_state(spec.id)?;
    let (status, progress_message) = if plugin_state.phase == "needs_config" {
        ("needs_config", Some(plugin_state.config_summary))
    } else if plugin_state.installed {
        ("ready", None)
    } else if plugin_state.phase == "downloading" || plugin_state.phase == "extracting" {
        ("starting", None)
    } else {
        ("uninstalled", None)
    };
    Ok(LspStatusInfo {
        supported: true,
        plugin_id: Some(spec.id.into()),
        plugin_name: Some(spec.short_name.into()),
        status: status.into(),
        progress_message,
        progress_percent: None,
        supports_implementation: spec.supports_implementation,
        supports_decompile: spec.supports_decompile,
    })
}

#[tauri::command]
pub async fn lsp_sync_document(
    root_uri: String,
    doc_path: String,
    text: String,
    version: i32,
    closed: Option<bool>,
) -> Result<(), String> {
    let Some(spec) = spec_for_path(&doc_path) else {
        return Ok(());
    };
    let uri = to_lsp_uri(&doc_path);
    let inst = match manager().get_or_start(&root_uri, spec.id).await {
        Ok(i) => i,
        Err(_) => return Ok(()),
    };
    let mut opened = inst.opened_docs.lock().await;
    if closed.unwrap_or(false) {
        if opened.remove(&uri).is_some() {
            let _ = inst
                .transport
                .notify(
                    "textDocument/didClose",
                    json!({ "textDocument": { "uri": uri } }),
                )
                .await;
        }
        return Ok(());
    }
    if let Some(prev) = opened.get_mut(&uri) {
        if version > prev.version {
            prev.version = version;
            prev.text = text.clone();
            let _ = inst
                .transport
                .notify(
                    "textDocument/didChange",
                    json!({
                        "textDocument": { "uri": uri, "version": version },
                        "contentChanges": [{ "text": text }]
                    }),
                )
                .await;
        }
    } else {
        let language_id = language_id_for_path(&doc_path).to_string();
        opened.insert(
            uri.clone(),
            OpenedDoc {
                version,
                language_id: language_id.clone(),
                text: text.clone(),
            },
        );
        if inst.needs_import_binding() && !inst.service_ready.load(Ordering::Acquire) {
            inst.pending_rebind.store(true, Ordering::Release);
        }
        let _ = inst
            .transport
            .notify(
                "textDocument/didOpen",
                json!({
                    "textDocument": {
                        "uri": uri,
                        "languageId": language_id,
                        "version": version,
                        "text": text
                    }
                }),
            )
            .await;
    }
    Ok(())
}

fn nav_params(method: &str, uri: &str, line: u32, character: u32) -> Value {
    let mut params = json!({
        "textDocument": { "uri": uri },
        "position": { "line": line, "character": character }
    });
    if method == "textDocument/references" {
        params["context"] = json!({ "includeDeclaration": false });
    }
    params
}

async fn query_nav(
    inst: &ServerInstance,
    root_key: &str,
    method: &str,
    relation: Option<&str>,
    uri: &str,
    line: u32,
    character: u32,
) -> Result<Vec<LspLocationTarget>, String> {
    let val = inst
        .transport
        .request(
            method,
            nav_params(method, uri, line, character),
            Duration::from_secs(10),
        )
        .await?;
    Ok(parse_lsp_locations(
        &val,
        &inst.root_path,
        root_key,
        &manager().allowlist,
        relation,
    ))
}

fn nav_diag_file(root_path: &Path, doc_path: &str) -> String {
    let clean = strip_windows_verbatim(Path::new(doc_path));
    clean
        .strip_prefix(root_path)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| {
            clean
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "(unknown)".to_string())
        })
}

const JAVA_IMPORT_WAIT: Duration = Duration::from_secs(30);

#[tauri::command]
pub async fn lsp_prewarm(root_uri: String) -> Result<bool, String> {
    if root_uri.trim().is_empty() {
        return Ok(false);
    }
    let (root_path, _) = canonical_root_key(&root_uri);
    let markers = [
        "pom.xml",
        "build.gradle",
        "build.gradle.kts",
        "settings.gradle",
        "settings.gradle.kts",
        "build.xml",
        ".classpath",
    ];
    if !markers.iter().any(|name| root_path.join(name).is_file()) {
        return Ok(false);
    }
    match manager().get_or_start(&root_uri, "lsp-java").await {
        Ok(_) => Ok(true),
        Err(_) => Ok(false),
    }
}

#[tauri::command]
pub async fn lsp_navigate(
    root_uri: String,
    doc_path: String,
    version: i32,
    line: u32,
    character: u32,
    kind: NavKind,
    text: Option<String>,
) -> Result<LspNavResult, String> {
    let started = Instant::now();
    let Some(spec) = spec_for_path(&doc_path) else {
        return Ok(LspNavResult {
            engine_ready: false,
            plugin_id: None,
            status: "unsupported".into(),
            message: Some("当前文件类型暂无语言分析插件".into()),
            targets: vec![],
        });
    };
    let (_, root_key) = canonical_root_key(&root_uri);
    let root_hash = short_hash(&root_key);
    let kind_label = format!("{kind:?}").to_lowercase();

    let inst = match manager().get_or_start(&root_uri, spec.id).await {
        Ok(i) => i,
        Err((status, msg)) => {
            let res = LspNavResult {
                engine_ready: false,
                plugin_id: Some(spec.id.into()),
                status,
                message: Some(msg),
                targets: vec![],
            };
            let diag_file = nav_diag_file(Path::new(&root_uri), &doc_path);
            diag::record_nav(&diag::NavDiag {
                ts_ms: diag::now_ms(),
                root_hash: &root_hash,
                file: &diag_file,
                plugin_id: spec.id,
                kind: &kind_label,
                line,
                character,
                alt_line: None,
                alt_character: None,
                used_alt_anchor: false,
                service_ready_before: false,
                service_ready_after: false,
                waited_ms: 0,
                rebound: false,
                elapsed_ms: started.elapsed().as_millis() as u64,
                status: res.status.as_str(),
                result_count: 0,
                target_schemes: vec![],
                server_alive: false,
                message: res.message.as_deref(),
            });
            return Ok(res);
        }
    };

    let uri = to_lsp_uri(&doc_path);
    let service_ready_before = inst.service_ready.load(Ordering::Acquire);
    if let Some(content) = text.clone() {
        // Reconcile the exact current editor snapshot before querying. The
        // document version is monotonic per open editor; sending a constant 1
        // is rejected once didChange has advanced the server's version.
        let _ = lsp_sync_document(
            root_uri.clone(),
            doc_path.clone(),
            content,
            version.max(1),
            Some(false),
        )
        .await;
    }
    let anchor_text = match text.as_deref() {
        Some(t) => Some(t.to_string()),
        None => inst
            .opened_docs
            .lock()
            .await
            .get(&uri)
            .map(|d| d.text.clone()),
    };
    let alt = if matches!(&kind, NavKind::Definition) {
        annotation_fallback_position(anchor_text.as_deref(), line, character)
    } else {
        None
    };
    let (method, relation): (&str, Option<&str>) = match kind {
        NavKind::Definition => ("textDocument/definition", None),
        NavKind::Implementation => ("textDocument/implementation", Some("direct")),
        NavKind::TypeDefinition => ("textDocument/typeDefinition", Some("super")),
        NavKind::References => ("textDocument/references", Some("reference")),
    };

    let mut targets: Vec<LspLocationTarget> = Vec::new();
    let mut used_alt = false;
    let mut waited_ms = 0u64;
    let mut rebound = false;
    let mut first_err: Option<String> = None;

    match query_nav(&inst, &root_key, method, relation, &uri, line, character).await {
        Ok(list) => targets = list,
        Err(e) => first_err = Some(e),
    }
    if first_err.is_none() && targets.is_empty() {
        if let Some((alt_line, alt_char)) = alt {
            if let Ok(list) =
                query_nav(&inst, &root_key, method, relation, &uri, alt_line, alt_char).await
            {
                if !list.is_empty() {
                    targets = list;
                    used_alt = true;
                }
            }
        }
    }

    // 首次点击发生在项目导入完成前时，JDT.LS 可能返回空或请求超时；等待真实导入信号，
    // 再重绑已打开文档并重试，避免冷启动首点被误报为「未找到定义」或降级超时。
    // 注意也覆盖「查询期间 ServiceReady 才到达」的情况：此时首查已超时/为空，但应立刻重试一次。
    if targets.is_empty()
        && inst.needs_import_binding()
        && inst.transport.is_alive()
        && (!service_ready_before || !inst.service_ready.load(Ordering::Acquire))
    {
        let wait_start = Instant::now();
        let deadline = wait_start + JAVA_IMPORT_WAIT;
        while !inst.service_ready.load(Ordering::Acquire)
            && Instant::now() < deadline
            && inst.transport.is_alive()
        {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        waited_ms = wait_start.elapsed().as_millis() as u64;
        if inst.service_ready.load(Ordering::Acquire) {
            rebound = inst.ensure_bound_after_import().await;
            first_err = None;
            // ServiceReady 刚到达时 JDT 仍可能正在完成索引，单次 10s 查询可能再次超时；
            // 有界重试最多 3 次，直到得到响应或服务退出。
            for attempt in 0..3 {
                match query_nav(&inst, &root_key, method, relation, &uri, line, character).await {
                    Ok(list) => {
                        targets = list;
                        first_err = None;
                        break;
                    }
                    Err(e) => {
                        first_err = Some(e);
                        if attempt == 2 || !inst.transport.is_alive() {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                }
            }
            if targets.is_empty() && first_err.is_none() {
                if let Some((alt_line, alt_char)) = alt {
                    if let Ok(list) =
                        query_nav(&inst, &root_key, method, relation, &uri, alt_line, alt_char)
                            .await
                    {
                        if !list.is_empty() {
                            targets = list;
                            used_alt = true;
                        }
                    }
                }
            }
        }
    }

    // Definition 未命中时（例如某些工具变量/注解属性引用），自动尝试 typeDefinition 兜底。
    if first_err.is_none()
        && targets.is_empty()
        && matches!(&kind, NavKind::Definition)
        && inst.caps.type_definition
    {
        if let Ok(list) = query_nav(
            &inst,
            &root_key,
            "textDocument/typeDefinition",
            Some("super"),
            &uri,
            line,
            character,
        )
        .await
        {
            targets = list;
        }
        if targets.is_empty() {
            if let Some((alt_line, alt_char)) = alt {
                if let Ok(list) = query_nav(
                    &inst,
                    &root_key,
                    "textDocument/typeDefinition",
                    Some("super"),
                    &uri,
                    alt_line,
                    alt_char,
                )
                .await
                {
                    if !list.is_empty() {
                        targets = list;
                        used_alt = true;
                    }
                }
            }
        }
    }

    let service_ready_after = inst.service_ready.load(Ordering::Acquire);
    let result = if !targets.is_empty() {
        LspNavResult {
            engine_ready: true,
            plugin_id: Some(spec.id.into()),
            status: "ready".into(),
            message: None,
            targets,
        }
    } else if inst.needs_import_binding() && !service_ready_after && inst.transport.is_alive() {
        LspNavResult {
            engine_ready: false,
            plugin_id: Some(spec.id.into()),
            status: "indexing".into(),
            message: Some("Java 语言服务正在后台建立 Maven 依赖与源码索引，请稍候几秒再试".into()),
            targets: vec![],
        }
    } else if let Some(err) = first_err {
        LspNavResult {
            engine_ready: false,
            plugin_id: Some(spec.id.into()),
            status: "degraded".into(),
            message: Some(err),
            targets: vec![],
        }
    } else {
        LspNavResult {
            engine_ready: true,
            plugin_id: Some(spec.id.into()),
            status: "ready".into(),
            message: None,
            targets,
        }
    };

    let diag_file = nav_diag_file(&inst.root_path, &doc_path);
    let schemes: Vec<&'static str> = result
        .targets
        .iter()
        .map(|t| diag::scheme_of(&t.uri))
        .collect();
    diag::record_nav(&diag::NavDiag {
        ts_ms: diag::now_ms(),
        root_hash: &root_hash,
        file: &diag_file,
        plugin_id: spec.id,
        kind: &kind_label,
        line,
        character,
        alt_line: alt.map(|p| p.0),
        alt_character: alt.map(|p| p.1),
        used_alt_anchor: used_alt,
        service_ready_before,
        service_ready_after,
        waited_ms,
        rebound,
        elapsed_ms: started.elapsed().as_millis() as u64,
        status: result.status.as_str(),
        result_count: result.targets.len(),
        target_schemes: schemes,
        server_alive: inst.transport.is_alive(),
        message: result.message.as_deref(),
    });
    Ok(result)
}

#[tauri::command]
pub async fn lsp_hover(
    root_uri: String,
    doc_path: String,
    line: u32,
    character: u32,
) -> Result<Option<LspHoverResult>, String> {
    let Some(spec) = spec_for_path(&doc_path) else {
        return Ok(None);
    };
    let inst = match manager().get_or_start(&root_uri, spec.id).await {
        Ok(i) => i,
        Err(_) => return Ok(None),
    };
    let uri = to_lsp_uri(&doc_path);
    let params = json!({
        "textDocument": { "uri": uri },
        "position": { "line": line, "character": character }
    });
    let Ok(val) = inst
        .transport
        .request("textDocument/hover", params, Duration::from_secs(3))
        .await
    else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let text = extract_hover_text(&val["contents"]);
    if text.trim().is_empty() {
        return Ok(None);
    }
    let (sig, doc) = split_hover_signature(&text);
    Ok(Some(LspHoverResult {
        signature: sig,
        documentation: doc,
        engine_label: spec.short_name.to_string(),
    }))
}

fn extract_hover_text(contents: &Value) -> String {
    if let Some(s) = contents.as_str() {
        return s.to_string();
    }
    if let Some(obj) = contents.as_object() {
        if let Some(v) = obj.get("value").and_then(|x| x.as_str()) {
            return v.to_string();
        }
    }
    if let Some(arr) = contents.as_array() {
        return arr
            .iter()
            .map(extract_hover_text)
            .filter(|s| !s.trim().is_empty())
            .collect::<Vec<_>>()
            .join("\n\n");
    }
    String::new()
}

fn split_hover_signature(raw: &str) -> (String, String) {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        if let Some(nl) = rest.find('\n') {
            let after_lang = &rest[nl + 1..];
            if let Some(end) = after_lang.find("```") {
                let sig = after_lang[..end].trim().to_string();
                let doc = after_lang[end + 3..].trim().to_string();
                return (sig, doc);
            }
        }
    }
    let mut lines = trimmed.lines();
    let first = lines.next().unwrap_or("").trim().to_string();
    let rest = lines.collect::<Vec<_>>().join("\n").trim().to_string();
    (first, rest)
}

/// 读取 LSP 返回的外部依赖源码或虚拟反编译文档（严格校验会话级只读白名单）。
#[tauri::command]
pub async fn lsp_read_readonly_doc(
    root_uri: String,
    doc_uri: String,
) -> Result<ReadonlyDocPayload, String> {
    let (_, root_key) = canonical_root_key(&root_uri);
    if !manager().allowlist.is_allowed(&root_key, &doc_uri) {
        return Err("拒绝访问：该外部路径未由当前项目的语言分析引擎签发".into());
    }
    let lang = language_id_for_path(&doc_uri);

    // 1. Java jdt:// 虚拟反编译 / sources.jar 内容（由 jdtls 提供）
    if doc_uri.starts_with("jdt://") {
        let inst = manager()
            .get_or_start(&root_uri, "lsp-java")
            .await
            .map_err(|(_, m)| m)?;
        let res = inst
            .transport
            .request(
                "java/classFileContents",
                json!({ "uri": doc_uri }),
                Duration::from_secs(10),
            )
            .await?;
        let content = res
            .as_str()
            .ok_or_else(|| "jdtls 未返回可读的 class 文件源码或反编译文本".to_string())?
            .to_string();
        let pkg = infer_package_label(&doc_uri);
        let name = display_name_for_uri(&doc_uri);
        return Ok(ReadonlyDocPayload {
            uri: doc_uri.clone(),
            display_name: name.clone(),
            display_path: format!("{pkg} › {name}"),
            package_label: pkg,
            language_id: "java".into(),
            source_kind: "decompiled".into(),
            content,
            read_only: true,
        });
    }

    // 2. .NET csharp-meta:// 或 csharp:/ 元数据反编译内容
    if doc_uri.starts_with("csharp-meta://") || doc_uri.starts_with("csharp:/") {
        let inst = manager()
            .get_or_start(&root_uri, "lsp-dotnet")
            .await
            .map_err(|(_, m)| m)?;
        let res = inst
            .transport
            .request(
                "csharp/metadata",
                json!({ "textDocument": { "uri": doc_uri } }),
                Duration::from_secs(10),
            )
            .await?;
        let content = res
            .get("source")
            .and_then(|v| v.as_str())
            .or_else(|| res.as_str())
            .ok_or_else(|| ".NET 分析引擎未返回反编译元数据".to_string())?
            .to_string();
        let pkg = infer_package_label(&doc_uri);
        let name = display_name_for_uri(&doc_uri);
        return Ok(ReadonlyDocPayload {
            uri: doc_uri.clone(),
            display_name: name.clone(),
            display_path: format!("{pkg} › {name}"),
            package_label: pkg,
            language_id: "csharp".into(),
            source_kind: "decompiled".into(),
            content,
            read_only: true,
        });
    }

    // 3. jar:// 或 zip:// 归档内源码
    if doc_uri.starts_with("jar:") || doc_uri.starts_with("zip:") {
        return read_archive_entry(&doc_uri, lang);
    }

    // 4. 外部本地只读依赖源码文件（node_modules / .venv / site-packages / include）
    read_external_file(&doc_uri, lang)
}

#[tauri::command]
pub async fn lsp_shutdown_root(root_uri: String) -> Result<(), String> {
    manager().shutdown_root(&root_uri).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annotation_fallback_maps_at_sign_and_name_both_ways() {
        let src = "package demo;\n  @Autowired\n  private PayService svc;\n";
        // 点击 '@'（第 1 行第 2 列）→ 回退到注解名首字符 'A'（第 3 列）
        assert_eq!(annotation_fallback_position(Some(src), 1, 2), Some((1, 3)));
        // 点击注解名任意位置 → 回退到 '@'
        assert_eq!(annotation_fallback_position(Some(src), 1, 3), Some((1, 2)));
        assert_eq!(annotation_fallback_position(Some(src), 1, 10), Some((1, 2)));
        // 普通标识符没有注解锚点
        assert_eq!(annotation_fallback_position(Some(src), 2, 12), None);
        // 没有文本时不猜测
        assert_eq!(annotation_fallback_position(None, 1, 2), None);
    }

    #[test]
    fn annotation_fallback_handles_qualified_names_and_spacing() {
        let src = "@ org.springframework.boot.autoconfigure.SpringBootApplication\n";
        assert_eq!(annotation_fallback_position(Some(src), 0, 0), Some((0, 2)));
        assert_eq!(annotation_fallback_position(Some(src), 0, 12), Some((0, 0)));
        assert_eq!(annotation_fallback_position(Some(src), 0, 50), Some((0, 0)));
    }

    #[test]
    fn nav_params_only_adds_reference_context_for_references() {
        let def = nav_params("textDocument/definition", "file:///a.java", 1, 2);
        assert!(def.get("context").is_none());
        assert_eq!(def["position"]["line"], 1);
        assert_eq!(def["position"]["character"], 2);
        let refs = nav_params("textDocument/references", "file:///a.java", 1, 2);
        assert_eq!(refs["context"]["includeDeclaration"], false);
    }

    #[test]
    fn nav_diag_file_is_relative_or_basename_only() {
        let root = Path::new(r"D:\work\Trust.Service.Broker");
        assert_eq!(
            nav_diag_file(root, r"\\?\D:\work\Trust.Service.Broker\src\A.java"),
            "src/A.java"
        );
        assert_eq!(nav_diag_file(root, r"D:\other\B.java"), "B.java");
    }

    #[test]
    fn splits_fenced_hover_signature_and_doc() {
        let raw = "```java\nPayReceipt charge(String orderId)\n```\n执行扣款并返回回执";
        let (sig, doc) = split_hover_signature(raw);
        assert_eq!(sig, "PayReceipt charge(String orderId)");
        assert_eq!(doc, "执行扣款并返回回执");
    }

    #[tokio::test]
    async fn rejects_unissued_external_readonly_doc() {
        let err = lsp_read_readonly_doc(
            "D:\\demo".into(),
            "file:///C:/Windows/System32/drivers/etc/hosts".into(),
        )
        .await
        .unwrap_err();
        assert!(err.contains("拒绝访问"));
    }
}
