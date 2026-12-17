//! CR-160：编码区通用静态只读 LSP 宿主与 Tauri IPC 命令入口。
//! - 按 `(root_key, plugin_id)` 懒启动、并发复用、切换项目/卸载自动回收；
//! - 完整支持 `definition`、`implementation`（含方法级）、`typeDefinition`、`references`、`hover`、
//!   以及 Java `jdt://` / .NET `csharp-meta://` / 外部依赖包只读打开与链式跳转。

pub mod external;
pub mod installer;
pub mod registry;
pub mod transport;

use external::{
    display_name_for_uri, file_uri_to_path, infer_package_label, is_external_path,
    is_forbidden_sensitive_path, path_to_file_uri, read_archive_entry, read_external_file,
    ReadonlyAllowlist, ReadonlyDocPayload,
};
use installer::{
    inspect_all_states, inspect_plugin_state, install_plugin, lsp_cache_dir, remove_plugin,
    resolve_launch, reveal_plugin_dir, LspPluginRuntimeState,
};
use registry::{initialization_options, language_id_for_path, spec_for_path};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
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
    pub status: String, // ready | indexing | starting | uninstalled | degraded | unsupported
    pub progress_message: Option<String>,
    pub progress_percent: Option<u32>,
    pub supports_implementation: bool,
    pub supports_decompile: bool,
}

#[derive(Debug, Clone, Default)]
struct ServerCaps {
    definition: bool,
    implementation: bool,
    type_definition: bool,
    references: bool,
    hover: bool,
}

struct ServerInstance {
    plugin_id: String,
    root_path: PathBuf,
    transport: Arc<LspTransport>,
    caps: ServerCaps,
    opened_versions: Mutex<HashMap<String, i32>>,
    progress: Arc<std::sync::Mutex<(Option<String>, Option<u32>)>>,
    last_used: Mutex<Instant>,
}

#[derive(Default)]
struct LspManager {
    instances: Mutex<HashMap<(String, String), Arc<ServerInstance>>>,
    allowlist: ReadonlyAllowlist,
}

static MANAGER: OnceLock<LspManager> = OnceLock::new();

fn manager() -> &'static LspManager {
    MANAGER.get_or_init(LspManager::default)
}

fn canonical_root_key(root_uri: &str) -> (PathBuf, String) {
    let p = std::fs::canonicalize(root_uri).unwrap_or_else(|_| PathBuf::from(root_uri));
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
    let enabled = |v: &Value| -> bool {
        v.as_bool().unwrap_or(false) || v.is_object()
    };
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
        {
            let mut map = self.instances.lock().await;
            if let Some(inst) = map.get(&key) {
                if inst.transport.is_alive() {
                    *inst.last_used.lock().await = Instant::now();
                    return Ok(Arc::clone(inst));
                }
                map.remove(&key);
            }
        }

        let cache = lsp_cache_dir(&short_hash(&root_key), plugin_id)
            .map_err(|e| ("degraded".to_string(), e))?;
        let launch = resolve_launch(plugin_id, &cache)
            .map_err(|e| ("uninstalled".to_string(), e))?;

        let progress_state: Arc<std::sync::Mutex<(Option<String>, Option<u32>)>> =
            Arc::new(std::sync::Mutex::new((Some("正在初始化静态分析引擎…".into()), None)));
        let prog_cb_state = Arc::clone(&progress_state);
        let cb: transport::ProgressCallback = Arc::new(move |msg, pct| {
            if let Ok(mut g) = prog_cb_state.lock() {
                *g = (if msg.is_empty() { None } else { Some(msg) }, pct);
            }
        });

        let transport = LspTransport::spawn(
            &launch.program,
            &launch.args,
            &root_path,
            &launch.extra_env,
            Some(cb),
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
            "initializationOptions": initialization_options(plugin_id, &launch.managed_dir),
            "capabilities": {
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

        let init_res = transport
            .request("initialize", init_params, Duration::from_secs(20))
            .await;
        let init_value = match init_res {
            Ok(v) => v,
            Err(e) => {
                transport.shutdown().await;
                return Err(("degraded".to_string(), format!("LSP 初始化失败：{e}")));
            }
        };
        let _ = transport.notify("initialized", json!({})).await;
        if let Ok(mut g) = progress_state.lock() {
            *g = (None, None);
        }

        let caps = parse_capabilities(&init_value);
        let inst = Arc::new(ServerInstance {
            plugin_id: plugin_id.to_string(),
            root_path,
            transport,
            caps,
            opened_versions: Mutex::new(HashMap::new()),
            progress: progress_state,
            last_used: Mutex::new(Instant::now()),
        });
        let mut map = self.instances.lock().await;
        map.insert(key, Arc::clone(&inst));
        Ok(inst)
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
        let line = range
            .and_then(|r| r["start"]["line"].as_u64())
            .unwrap_or(0) as u32
            + 1;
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
            || uri.starts_with("zip:");

        let (path_str, is_external, is_decompiled, display_path, pkg_label) = if is_virtual {
            allowlist.issue(root_key, uri);
            let pkg = infer_package_label(uri);
            let name = display_name_for_uri(uri);
            (
                uri.to_string(),
                true,
                uri.starts_with("jdt://") || uri.starts_with("csharp-meta://") || uri.starts_with("csharp:/"),
                format!("{pkg} › {name}"),
                Some(pkg),
            )
        } else if let Some(p) = file_uri_to_path(uri) {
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
            kind: if is_external { "external".into() } else { "symbol".into() },
            relation: relation.map(|s| s.to_string()),
            preview,
        });
        if out.len() >= 50 {
            break;
        }
    }
    out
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
            let status = if pct.is_some() || msg.is_some() {
                "indexing"
            } else {
                "ready"
            };
            return Ok(LspStatusInfo {
                supported: true,
                plugin_id: Some(spec.id.into()),
                plugin_name: Some(spec.short_name.into()),
                status: status.into(),
                progress_message: msg,
                progress_percent: pct,
                supports_implementation: inst.caps.implementation || spec.supports_implementation,
                supports_decompile: spec.supports_decompile,
            });
        }
    }

    let plugin_state = inspect_plugin_state(spec.id)?;
    let status = if plugin_state.installed {
        "ready"
    } else if plugin_state.phase == "downloading" || plugin_state.phase == "extracting" {
        "starting"
    } else {
        "uninstalled"
    };
    Ok(LspStatusInfo {
        supported: true,
        plugin_id: Some(spec.id.into()),
        plugin_name: Some(spec.short_name.into()),
        status: status.into(),
        progress_message: None,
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
    let mut opened = inst.opened_versions.lock().await;
    if closed.unwrap_or(false) {
        if opened.remove(&uri).is_some() {
            let _ = inst
                .transport
                .notify("textDocument/didClose", json!({ "textDocument": { "uri": uri } }))
                .await;
        }
        return Ok(());
    }
    if let Some(prev) = opened.get_mut(&uri) {
        if version > *prev {
            *prev = version;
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
        opened.insert(uri.clone(), version);
        let _ = inst
            .transport
            .notify(
                "textDocument/didOpen",
                json!({
                    "textDocument": {
                        "uri": uri,
                        "languageId": language_id_for_path(&doc_path),
                        "version": version,
                        "text": text
                    }
                }),
            )
            .await;
    }
    Ok(())
}

#[tauri::command]
pub async fn lsp_navigate(
    root_uri: String,
    doc_path: String,
    line: u32,
    character: u32,
    kind: NavKind,
    text: Option<String>,
) -> Result<LspNavResult, String> {
    let Some(spec) = spec_for_path(&doc_path) else {
        return Ok(LspNavResult {
            engine_ready: false,
            plugin_id: None,
            status: "unsupported".into(),
            message: Some("当前文件类型暂无语言分析插件".into()),
            targets: vec![],
        });
    };

    let inst = match manager().get_or_start(&root_uri, spec.id).await {
        Ok(i) => i,
        Err((status, msg)) => {
            return Ok(LspNavResult {
                engine_ready: false,
                plugin_id: Some(spec.id.into()),
                status,
                message: Some(msg),
                targets: vec![],
            });
        }
    };

    let uri = to_lsp_uri(&doc_path);
    if let Some(content) = text {
        let _ = lsp_sync_document(root_uri.clone(), doc_path.clone(), content, 1, Some(false)).await;
    }

    let (method, relation, params) = match kind {
        NavKind::Definition => (
            "textDocument/definition",
            None,
            json!({
                "textDocument": { "uri": uri },
                "position": { "line": line, "character": character }
            }),
        ),
        NavKind::Implementation => (
            "textDocument/implementation",
            Some("direct"),
            json!({
                "textDocument": { "uri": uri },
                "position": { "line": line, "character": character }
            }),
        ),
        NavKind::TypeDefinition => (
            "textDocument/typeDefinition",
            Some("super"),
            json!({
                "textDocument": { "uri": uri },
                "position": { "line": line, "character": character }
            }),
        ),
        NavKind::References => (
            "textDocument/references",
            Some("reference"),
            json!({
                "textDocument": { "uri": uri },
                "position": { "line": line, "character": character },
                "context": { "includeDeclaration": false }
            }),
        ),
    };

    let (_, root_key) = canonical_root_key(&root_uri);
    match inst
        .transport
        .request(method, params, Duration::from_secs(8))
        .await
    {
        Ok(val) => {
            let targets = parse_lsp_locations(
                &val,
                &inst.root_path,
                &root_key,
                &manager().allowlist,
                relation,
            );
            Ok(LspNavResult {
                engine_ready: true,
                plugin_id: Some(spec.id.into()),
                status: "ready".into(),
                message: None,
                targets,
            })
        }
        Err(err) => Ok(LspNavResult {
            engine_ready: false,
            plugin_id: Some(spec.id.into()),
            status: "degraded".into(),
            message: Some(err),
            targets: vec![],
        }),
    }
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
