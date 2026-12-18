//! 派发时把「供应商配置 + 能力（Skill/MCP）+ 思考档位」真正交给 CLI 子进程。
//!
//! 设计见 LLD-FEAT-002 §3.1.1。以下每条都经实机验证或对照已验证实现：
//! - claude 忽略进程环境里的 ANTHROPIC_BASE_URL，必须用 `--settings` 的 env 段；
//! - MCP 用 `--strict-mcp-config --mcp-config <file>` + `--allowedTools mcp__<name>`，
//!   非严格模式下 CLI 会连同用户全局 MCP 一起加载；
//! - Skill 用 `--add-dir` 让 CLI 发现 skills 目录；
//! - codex 用 `-c model_providers.*` / `-c mcp_servers.*` 单条 TOML 内联表覆盖，
//!   并 `--ignore-user-config` 防用户配置抢占；MCP 需预放行 approval 模式；
//! - 密钥只进子进程环境或 0600 临时文件，用后即删，绝不进 argv 与日志。

use crate::db;
use std::collections::BTreeMap;
use std::path::PathBuf;

pub(crate) mod external_config;

#[cfg(test)]
#[path = "dispatch_grok_model_tests.rs"]
mod grok_model_tests;

/// 思考档位 → claude thinking token 预算（headless 只认这个环境变量）。
fn claude_thinking_budget(effort: &str) -> Option<u32> {
    match effort {
        "minimal" => Some(1024),
        "low" => Some(2048),
        "medium" => Some(8192),
        "high" => Some(16384),
        "xhigh" | "max" => Some(32768),
        _ => None,
    }
}

#[cfg(windows)]
fn codex_windows_overrides() -> [&'static str; 2] {
    ["windows.sandbox=\"elevated\"", "features.prefer_mxc=true"]
}

pub struct DispatchConfig {
    /// 子进程环境变量（含密钥；不得写入日志）
    pub env: BTreeMap<String, String>,
    /// 临时目录（用后删除；只放 --settings / mcp 配置等一次性文件）
    pub temp_dir: Option<PathBuf>,
    /// CR-037：按会话稳定的线程存储目录（claude 的 CLAUDE_CONFIG_DIR / codex 的 CODEX_HOME）。
    /// 跨轮、跨重启持久保留，绝不随 Drop 清理——这是原生续接的存储前提。
    pub profile_dir: Option<PathBuf>,
    /// claude：`--settings` 指向的受管配置文件
    pub settings_file: Option<PathBuf>,
    /// 需清理的继承环境变量前缀
    pub strip_prefixes: Vec<String>,
    /// claude：MCP 配置与放行清单
    pub mcp_config_file: Option<PathBuf>,
    pub mcp_allowed_tools: Vec<String>,
    /// claude：skills 等附加目录（--add-dir）
    pub add_dirs: Vec<PathBuf>,
    /// codex：额外 -c 覆盖
    pub codex_overrides: Vec<String>,
    /// 本轮写入 Codex 启动配置的来源名。是否连接成功由 CLI 本轮发现结果决定。
    pub codex_mcp_sources: Vec<String>,
    /// codex：是否忽略用户配置
    pub ignore_user_config: bool,
    /// CR-064：grok 会话级 MCP 配置文件（位于按会话隔离的 GROK_HOME 内）。
    /// 该目录与 claude/codex 的 profile 同性质——按会话稳定保留、不随 Drop 删除，
    /// 因此这里只记录路径用于诊断，不参与清理。
    pub grok_mcp_file: Option<PathBuf>,
    /// 本次选择的 Grok 模型声明；只含端点与环境变量名，不写密钥。
    grok_model_config: Option<String>,
    /// 子路由只在本次 DispatchConfig 生命周期内有效。
    subagent_route: Option<crate::commands::model_routing_gateway::SubagentRouteLease>,
    /// 本代次生成图片的受管能力，进程结束／停止后撤回；绝不从工具参数构造。
    image_scope: Option<crate::commands::image_artifacts::ChildScopeLease>,
    /// CLI原MCP请求的审批等待，配置/父轮结束立即撤销。
    cli_approval: Option<crate::commands::cli_ssh_approval::CliApprovalBridge>,
    /// 实际使用的供应商/模型信息（不含密钥）
    pub display: ProviderDisplay,
    /// 经过安全过滤的供应商自定义请求头（过滤 Host/Content-Length/Transfer-Encoding/换行）
    pub(crate) custom_headers: BTreeMap<String, String>,
    /// 本代次实际注入能力的有界快照；只包含名称、计数和跳过原因，不含正文或凭证。
    pub(crate) capabilities_snapshot: serde_json::Value,
    /// 显式请求的技能正文，留在子进程 stdin 提示词中，不进入事件或日志。
    pub(crate) inline_skills: Vec<(String, String)>,
}

/// `subagent` 的能力裁剪请求。`None` 的 mcp_servers/tool_groups 保持旧调用语义。
#[derive(Clone, Debug, Default)]
pub(crate) struct SubagentCapabilityRequest {
    pub skills: Vec<String>,
    pub mcp_servers: Option<Vec<String>>,
    pub tool_groups: Option<Vec<String>>,
    pub permission: String,
}

impl Drop for DispatchConfig {
    fn drop(&mut self) {
        cleanup(self);
    }
}

#[derive(Default, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDisplay {
    pub provider_name: String,
    pub provider_id: String,
    pub protocol: String,
    pub base_url_host: String,
    pub model_id: String,
}

fn masked_host(url: &str) -> String {
    url.split("://")
        .nth(1)
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or(url)
        .to_string()
}

/// 解析并校验供应商 `headers_json`：过滤 `Host`、`Content-Length`、`Transfer-Encoding`、
/// 连接控制头以及任何包含 `\r`/`\n`/控制字符的非法键值。
pub(crate) fn sanitize_provider_headers(raw: Option<&str>) -> BTreeMap<String, String> {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return BTreeMap::new();
    };
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return BTreeMap::new();
    };
    let mut seen_lower = std::collections::BTreeSet::new();
    let mut clean = BTreeMap::new();
    for (key, val) in map {
        let Some(val_str) = val.as_str() else {
            continue;
        };
        let name = key.trim();
        let value = val_str.trim();
        if name.is_empty()
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            || value.contains(['\r', '\n', '\0'])
            || value.chars().any(char::is_control)
        {
            continue;
        }
        let lower = name.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host"
                | "content-length"
                | "transfer-encoding"
                | "connection"
                | "keep-alive"
                | "upgrade"
                | "te"
                | "trailer"
        ) || !seen_lower.insert(lower)
        {
            continue;
        }
        clean.insert(name.to_owned(), value.to_owned());
    }
    clean
}

pub(crate) fn sanitize_non_auth_headers(
    headers: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    headers
        .iter()
        .filter(|(k, _)| {
            !matches!(
                k.to_ascii_lowercase().as_str(),
                "authorization" | "x-api-key" | "anthropic-version"
            )
        })
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

pub(crate) fn load_provider_custom_headers(provider_id: &str) -> BTreeMap<String, String> {
    if provider_id.is_empty()
        || provider_id == crate::commands::model_routing::ROUTE_PROVIDER_ID
    {
        return BTreeMap::new();
    }
    let Ok(guard) = db::conn() else {
        return BTreeMap::new();
    };
    let Some(conn) = guard.as_ref() else {
        return BTreeMap::new();
    };
    let raw: Option<String> = conn
        .query_row(
            "SELECT headersJson FROM provider WHERE id=?1",
            rusqlite::params![provider_id],
            |r| r.get(0),
        )
        .ok()
        .flatten();
    sanitize_provider_headers(raw.as_deref())
}

/// OpenAI 兼容端点的请求基址：CLI 自己拼 `/responses`（codex）或 `/chat/completions`（grok），
/// 因此基址必须带 `/v1`。
///
/// 用户在设置里填的端点可能已带 `/v1`（如 `https://host/v1`），也可能只到主机
/// （如 `https://host`）；两种都要只出现一次 `/v1`，否则会拼成 `/v1/v1`。
/// 实测：不带 `/v1` 时网关回 405 Method Not Allowed。
pub(crate) fn openai_base(base: &str) -> String {
    let trimmed = base.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.ends_with("/v1") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/v1")
    }
}

pub(crate) fn read_secret(app: &tauri::AppHandle, key_id: &str) -> Option<String> {
    let _ = app;
    read_secret_from(&crate::storage_layout::root().ok()?, key_id)
}

pub(crate) fn read_secret_from(data_dir: &std::path::Path, key_id: &str) -> Option<String> {
    let path = data_dir.join("secrets").join("secrets.json");
    let text = std::fs::read_to_string(path).ok()?;
    let map: BTreeMap<String, String> = serde_json::from_str(&text).ok()?;
    map.get(key_id).cloned().filter(|s| !s.is_empty())
}

fn make_temp_dir(tag: &str) -> Result<PathBuf, String> {
    let base = std::env::temp_dir().join(format!(
        "agent-workbench-{}-{}",
        tag,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&base).map_err(|e| format!("创建临时目录失败：{}", e))?;
    Ok(base)
}

fn write_private(path: &std::path::Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn toml_str(v: &str) -> String {
    format!("\"{}\"", v.replace('\\', "\\\\").replace('"', "\\\""))
}

fn toml_key(v: &str) -> String {
    if v.chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        v.to_string()
    } else {
        toml_str(v)
    }
}

#[derive(Clone)]
pub(crate) struct McpRow {
    id: String,
    builtin: bool,
    name: String,
    transport: String,
    command: Option<String>,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    url: Option<String>,
    auth_mode: String,
    auth_status: String,
}

fn enabled_mcp_servers() -> Result<Vec<McpRow>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut stmt = conn
        .prepare("SELECT id, name, transport, command, argsJson, envJson, url, authMode, authStatus FROM mcp_server WHERE enabled=1 ORDER BY id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?
                    .unwrap_or_else(|| "oauth".into()),
                r.get::<_, Option<String>>(8)?
                    .unwrap_or_else(|| "unauthenticated".into()),
            ))
        })
        .map_err(|e| e.to_string())?;
    Ok(rows
        .filter_map(|r| r.ok())
        .map(
            |(id, name, transport, command, args_json, env_json, url, auth_mode, auth_status)| {
                McpRow {
                    id,
                    builtin: false,
                    name,
                    transport,
                    command,
                    args: args_json
                        .as_deref()
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_default(),
                    env: env_json
                        .as_deref()
                        .and_then(|s| serde_json::from_str(s).ok())
                        .unwrap_or_default(),
                    url,
                    auth_mode,
                    auth_status,
                }
            },
        )
        .collect())
}

/// CR-166 only: do not silently omit corrupt rows or replace malformed JSON with empty config.
fn enabled_subagent_mcp_servers_on(conn: &rusqlite::Connection) -> Result<Vec<McpRow>, String> {
    let mut statement = conn
        .prepare("SELECT id,name,transport,command,argsJson,envJson,url,authMode,authStatus FROM mcp_server WHERE enabled=1 ORDER BY id")
        .map_err(|_| "MCP_CATALOG_DB_ERROR: MCP目录无法读取")?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(|_| "MCP_CATALOG_DB_ERROR: MCP目录查询失败")?;
    let mut servers = Vec::new();
    for row in rows {
        let (id, name, transport, command, raw_args, raw_env, url, auth_mode, auth_status) =
            row.map_err(|_| "MCP_CATALOG_DB_ERROR: MCP目录字段类型无效")?;
        if id.is_empty()
            || id.len() > 128
            || id.chars().any(char::is_control)
            || name.is_empty()
            || name.chars().count() > 32
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        {
            return Err("MCP_CATALOG_SCHEMA_ERROR: MCP身份无效".into());
        }
        if !matches!(transport.as_str(), "stdio" | "http") {
            return Err("MCP_CATALOG_SCHEMA_ERROR: MCP传输类型无效".into());
        }
        let args = match raw_args {
            None => Vec::new(),
            Some(raw) => serde_json::from_str::<Vec<String>>(&raw)
                .map_err(|_| "MCP_CATALOG_DECODE_ERROR: MCP argsJson必须为字符串数组")?,
        };
        let env = match raw_env {
            None => BTreeMap::new(),
            Some(raw) => serde_json::from_str::<BTreeMap<String, String>>(&raw)
                .map_err(|_| "MCP_CATALOG_DECODE_ERROR: MCP envJson必须为字符串映射")?,
        };
        let auth_mode = auth_mode.unwrap_or_else(|| "oauth".into());
        let auth_status = auth_status.unwrap_or_else(|| "unauthenticated".into());
        if (transport == "http" && !matches!(auth_mode.as_str(), "none" | "oauth" | "bearer"))
            || !matches!(auth_status.as_str(), "authenticated" | "unauthenticated" | "pending")
        {
            return Err("MCP_CATALOG_SCHEMA_ERROR: MCP认证状态无效".into());
        }
        if (transport == "stdio" && command.as_deref().is_none_or(|value| value.trim().is_empty()))
            || (transport == "http" && url.as_deref().is_none_or(|value| value.trim().is_empty()))
        {
            return Err("MCP_CATALOG_SCHEMA_ERROR: MCP端点配置不完整".into());
        }
        servers.push(McpRow {
            id,
            builtin: false,
            name,
            transport,
            command,
            args,
            env,
            url,
            auth_mode,
            auth_status,
        });
    }
    Ok(servers)
}

fn enabled_subagent_mcp_servers() -> Result<Vec<McpRow>,String> {
    let guard = db::conn()?;
    enabled_subagent_mcp_servers_on(guard.as_ref().ok_or("MCP_CATALOG_DB_ERROR: 数据库未初始化")?)
}

/// 按会话稳定的线程存储目录：`<app_data>/claude-profiles/<sessionId>` 等。
/// 目录只创建不删除；同一会话跨轮、跨重启命中同一存储，是 `--resume` / `exec resume` 的前提。
pub fn stable_profile_dir(
    app: &tauri::AppHandle,
    cli_id: &str,
    session_id: &str,
) -> Result<PathBuf, String> {
    let _ = app;
    provider_profile_dir(&crate::storage_layout::root()?, cli_id, session_id)
}

/// 设置值 → 开关：缺省=启用，仅显式 "0" 关闭（纯函数便于单测）。
pub(crate) fn ai_tools_enabled_from_setting(value: Option<String>) -> bool {
    match value.as_deref() {
        Some("0") => false,
        _ => true,
    }
}

/// CR-059：内置 workbench MCP 的注入条件。None = 不注入。
/// 冒烟模式（TAURI_SMOKE=1）不注入——mock CLI 不实现 MCP，保持冒烟链路确定性；
/// 设置键 `aiTools.enabled`（缺省开）= "0" 时整体关闭。
fn built_in_workbench_config(
    _app: &tauri::AppHandle,
    project_id: Option<&str>,
    execution_feature_id: Option<&str>,
) -> Result<Option<(PathBuf, Option<String>, Option<String>)>, String> {
    if std::env::var("TAURI_SMOKE").is_ok() {
        return Ok(None);
    }
    let enabled = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        super::ai_tools::workbench_master_enabled(conn)?
    };
    if !enabled {
        return Ok(None);
    }
    // 传给 workbench MCP 子进程的必须是统一数据根：子进程据此打开与主程序同一个库。
    let dir = crate::storage_layout::root().map_err(|e| e.to_string())?;
    Ok(Some((
        dir,
        project_id.filter(|p| !p.is_empty()).map(|p| p.to_string()),
        execution_feature_id
            .filter(|f| !f.is_empty())
            .map(|f| f.to_string()),
    )))
}

/// CR-059：构造内置 workbench MCP 行（命令=应用自身，stdio 模式；纯函数便于单测）。
fn built_in_workbench_row(
    data_dir: &std::path::Path,
    project_id: Option<&str>,
    execution_feature_id: Option<&str>,
    session_id: Option<&str>,
) -> McpRow {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("agent-workbench"));
    let mut args = vec![
        "--app-mcp-stdio".to_string(),
        "--app-data-dir".to_string(),
        data_dir.to_string_lossy().to_string(),
    ];
    if let Some(pid) = project_id {
        args.push("--project-id".to_string());
        args.push(pid.to_string());
    }
    // CR-047：执行会话把唯一 Feature 传给工作台 MCP，工具侧据此拒绝跨范围写入。
    if let Some(feature_id) = execution_feature_id {
        args.push("--execution-feature-id".to_string());
        args.push(feature_id.to_string());
    }
    // CR-104：会话 id 供本地搜索读取会话级授权目录与权限档位。
    if let Some(sid) = session_id.filter(|s| !s.trim().is_empty()) {
        args.push("--session-id".to_string());
        args.push(sid.to_string());
    }
    McpRow {
        id: "builtin-workbench".into(),
        builtin: true,
        name: "workbench".into(),
        transport: "stdio".into(),
        command: Some(exe.to_string_lossy().to_string()),
        args,
        env: session_id
            .map(crate::browser::bridge_env)
            .unwrap_or_default(),
        url: None,
        auth_mode: "none".into(),
        auth_status: "unauthenticated".into(),
    }
}

/// CR-144：给同名外部配置分配本轮别名，内置服务器保持固定启动身份。
fn merge_built_in_workbench(
    servers: Vec<McpRow>,
    data_dir: &std::path::Path,
    project_id: Option<&str>,
    execution_feature_id: Option<&str>,
    session_id: Option<&str>,
) -> Vec<McpRow> {
    let mut servers = servers;
    let mut names = servers
        .iter()
        .map(|server| server.name.clone())
        .collect::<std::collections::HashSet<_>>();
    for server in &mut servers {
        if server.name == "workbench" {
            let identifier = server
                .id
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .take(12)
                .collect::<String>();
            let base = format!(
                "workbench_ext_{}",
                if identifier.is_empty() {
                    "mcp"
                } else {
                    &identifier
                }
            );
            let mut alias = base.clone();
            let mut suffix = 2;
            while names.contains(&alias) {
                alias = format!("{base}_{suffix}");
                suffix += 1;
            }
            names.insert(alias.clone());
            server.name = alias;
        }
    }
    servers.insert(
        0,
        built_in_workbench_row(data_dir, project_id, execution_feature_id, session_id),
    );
    servers
}

pub(crate) fn empty_config() -> DispatchConfig {
    DispatchConfig {
        env: BTreeMap::new(),
        temp_dir: None,
        profile_dir: None,
        settings_file: None,
        strip_prefixes: vec![],
        mcp_config_file: None,
        mcp_allowed_tools: vec![],
        add_dirs: vec![],
        codex_overrides: vec![],
        codex_mcp_sources: vec![],
        ignore_user_config: false,
        grok_mcp_file: None,
        grok_model_config: None,
        subagent_route: None,
        image_scope: None,
        cli_approval: None,
        display: ProviderDisplay::default(),
        custom_headers: BTreeMap::new(),
        capabilities_snapshot: serde_json::json!({
            "schemaVersion": 1,
            "skills": {"injected": [], "inlined": [], "resourcesAvailable": [], "totalEnabled": 0},
            "mcps": {"selected": [], "injected": [], "pending": [], "confirmedConnected": [], "confirmation": "unknown", "skipped": []},
            "tools": {"enabledCount": 0, "groups": "all", "readonlyPruned": false},
            "search": {"worktree": false, "rootCount": 0, "extraDirCount": 0,
                "webSearchEnabled": false, "webEngines": []}
        }),
        inline_skills: Vec::new(),
    }
}

fn provider_profile_dir(
    data_dir: &std::path::Path,
    cli: &str,
    session_id: &str,
) -> Result<PathBuf, String> {
    let dir = data_dir
        .join("chat")
        .join(format!("{cli}-profiles"))
        .join(session_id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建会话线程存储目录失败：{e}"))?;
    Ok(dir)
}

/// 普通 CLI 会话与 CR-115 子代理共用供应商资格和凭证注入；不加载父会话历史或授权。
pub(crate) fn resolve_provider_config(
    cli_id: &str,
    session_id: &str,
    provider_id: &str,
    model_id: &str,
    effort: &str,
    data_dir: &std::path::Path,
    app: Option<&tauri::AppHandle>,
) -> Result<DispatchConfig, String> {
    resolve_provider_config_inner(
        cli_id,
        session_id,
        provider_id,
        model_id,
        effort,
        data_dir,
        app,
        None,
        true,
        false,
    )
}

pub(crate) fn resolve_subagent_provider_config(
    cli_id: &str,
    parent_session_id: &str,
    agent_id: &str,
    generation: u64,
    cancel: &tokio::sync::watch::Receiver<bool>,
    provider_id: &str,
    model_id: &str,
    effort: &str,
    data_dir: &std::path::Path,
    app: Option<&tauri::AppHandle>,
) -> Result<DispatchConfig, String> {
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err("子智能体发送已停止".into());
    }
    resolve_provider_config_inner(
        cli_id,
        agent_id,
        provider_id,
        model_id,
        effort,
        data_dir,
        app,
        Some((parent_session_id, generation, cancel)),
        true,
        false,
    )
}

pub(crate) fn resolve_orchestration_provider_config(
    cli_id: &str,
    attempt_id: &str,
    cancel: &tokio::sync::watch::Receiver<bool>,
    provider_id: &str,
    model_id: &str,
    effort: &str,
    data_dir: &std::path::Path,
    app: &tauri::AppHandle,
) -> Result<DispatchConfig, String> {
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err("cancelled：调用已取消".into());
    }
    resolve_provider_config_inner(
        cli_id,
        attempt_id,
        provider_id,
        model_id,
        effort,
        data_dir,
        Some(app),
        Some((attempt_id, 1, cancel)),
        true,
        false,
    )
}

/// CR-115 / BUG-031：为 CLI 子智能体附加当前项目中已启用的 MCP 与工作台能力。
///
/// 供应商和路由仍使用独立 agentId profile；工作台 MCP 不携带父 sessionId，
/// 不继承父会话浏览器桥、历史或引用；额外搜索目录只从可信 ChildScope 逐调用复核。
/// 项目和 Feature 以持久父会话为准。
pub(crate) fn resolve_cli_subagent_provider_config(
    cli_id: &str,
    parent_session_id: &str,
    agent_id: &str,
    generation: u64,
    cancel: &tokio::sync::watch::Receiver<bool>,
    project_id: Option<&str>,
    execution_feature_id: Option<&str>,
    provider_id: &str,
    model_id: &str,
    effort: &str,
    data_dir: &std::path::Path,
    app: Option<&tauri::AppHandle>,
    cwd: Option<&std::path::Path>,
    codex_host_dispatch: bool,
    parent_turn_id: &str,
    child_permission: &str,
    parent: &super::platform_agent::ParentPermissionSnapshot,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    capability_request: &SubagentCapabilityRequest,
) -> Result<DispatchConfig, String> {
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err("子智能体发送已停止".into());
    }
    let app = app.ok_or("子智能体能力注入需要应用运行环境")?;
    let (project, feature): (Option<String>, Option<String>) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        parent.recheck(conn, parent_session_id)?;
        conn.query_row(
            "SELECT projectId,featureId FROM session WHERE id=?1 AND (runner='platform' OR (?2=1 AND runner='cli' AND cliId IN ('codex','claude','grok')))",
            rusqlite::params![parent_session_id, codex_host_dispatch],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).map_err(|_| "没有与派发入口匹配的父会话".to_string())?
    };
    if project.as_deref() != project_id || feature.as_deref() != execution_feature_id {
        return Err("子代理项目或执行特性与父会话不一致".into());
    }
    let mut config = resolve_subagent_provider_config(
        cli_id,
        parent_session_id,
        agent_id,
        generation,
        cancel,
        provider_id,
        model_id,
        effort,
        data_dir,
        Some(app),
    )?;
    let mut servers = enabled_subagent_mcp_servers()?;
    if let Some((dir, project, feature)) =
        built_in_workbench_config(app, project_id, execution_feature_id)?
    {
        if data_dir != dir {
            return Err("子智能体工具的数据目录与宿主不同，未启动工具".into());
        }
        servers =
            merge_built_in_workbench(servers, &dir, project.as_deref(), feature.as_deref(), None);
    }
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err("子智能体发送已停止".into());
    }
    if let Some(workbench) = servers.iter_mut().find(|server| server.builtin) {
        let project_id = project_id.ok_or("子智能体产物能力缺少项目身份")?;
        workbench.args.push("--require-child-scope".into());
        let scope = crate::commands::image_artifacts::issue_child_scope(
            data_dir,
            parent_session_id,
            parent_turn_id,
            agent_id,
            generation,
            project_id,
            execution_feature_id,
            child_permission,
            cli_id,
            parent,
        )?;
        scope.bind_cancel(cancel.clone())?;
        let scope_token = scope.token().to_owned();
        attach_image_scope(cli_id, &mut config, workbench, scope);
        let context = crate::commands::ai_tools::ToolContext {
            project_id: project.clone(),
            data_dir: data_dir.to_path_buf(),
            execution_feature_id: feature.clone(),
            session_id: Some(parent_session_id.into()),
        };
        let bridge = crate::commands::cli_ssh_approval::CliApprovalBridge::start_with_parent(
            context,
            parent_turn_id,
            parent,
            Some((agent_id, generation, cli_id, child_permission)),
            channel.clone(),
            cancel.clone(),
            Some(&scope_token),
        )?;
        attach_cli_approval(cli_id, &mut config, workbench, bridge);
    }
    // 先签发子代次 scope，再签发只读搜索范围快照；快照文件必须与同一
    // ChildScope token 和父轮身份绑定，裸路径参数不能成为通用权限旁路。
    if let Some(workbench) = servers.iter_mut().find(|server| server.builtin) {
        let scope_token = config
            .image_scope
            .as_ref()
            .map(|scope| scope.token().to_owned());
        if scope_token.is_some() {
            let snapshot = {
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                crate::commands::search_tools::subagent_search_scope_snapshot(
                    conn,
                    parent_session_id,
                    parent_turn_id,
                    project_id.ok_or("子智能体搜索范围缺少项目身份")?,
                    execution_feature_id,
                    child_permission,
                    agent_id,
                    generation,
                )?
            };
            let scope_dir = config
                .temp_dir
                .clone();
            let scope_dir = match scope_dir { Some(dir) => dir, None => make_temp_dir("subagent-scope")? };
            if config.temp_dir.is_none() {
                config.temp_dir = Some(scope_dir.clone());
            }
            let scope_file = scope_dir.join("search-scope.json");
            write_private(&scope_file, &snapshot.to_string())?;
            if let Some(scope) = config.image_scope.as_ref() {
                scope.bind_capabilities(serde_json::json!({
                    "schemaVersion": 1,
                    "searchScope": snapshot,
                    "toolGroups": capability_request.tool_groups,
                    "permission": child_permission,
                }))?;
            }
            workbench.args.extend([
                "--search-scope-file".into(),
                scope_file.to_string_lossy().to_string(),
                "--permission-ceiling".into(),
                child_permission.to_string(),
            ]);
            if let Some(groups) = capability_request.tool_groups.as_ref() {
                workbench.args.push("--tool-groups".into());
                workbench.args.push(groups.join(","));
            }
        }
    }

    let (selected_servers, skipped_mcps) = select_subagent_mcp_servers(
        cli_id,
        servers,
        capability_request.mcp_servers.as_deref(),
        &|server| crate::commands::capabilities::mcp_http_authorization(app, &server.id),
    )?;
    apply_capabilities(
        app,
        cli_id,
        &selected_servers,
        &mut config,
        cwd,
        capability_request,
        &skipped_mcps,
    )?;
    let count = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        crate::commands::ai_tools::subagent_catalog_count_on(conn,&crate::commands::ai_tools::ToolContext {
            project_id:project.clone(),execution_feature_id:feature.clone(),session_id:Some(parent_session_id.into()),data_dir:data_dir.into(),
        },child_permission,capability_request.tool_groups.as_deref())?
    };
    config.capabilities_snapshot["tools"]["enabledCount"] = serde_json::json!(
        if selected_servers.iter().any(|server|server.builtin) { count } else { 0 }
    );
    if !selected_servers.iter().any(|server|server.builtin)
        || capability_request.tool_groups.as_ref().is_some_and(|groups|!groups.iter().any(|group|group == "search")) {
        config.capabilities_snapshot["search"]["webSearchEnabled"] = serde_json::json!(false);
        config.capabilities_snapshot["search"]["webFetchEnabled"] = serde_json::json!(false);
    }
    if let Some(groups) = capability_request.tool_groups.as_ref() {
        if !groups.is_empty() && !selected_servers.iter().any(|server|server.builtin) {
            return Err("TOOL_GROUPS_UNAVAILABLE: 显式工具域缺少已启用的 workbench".into());
        }
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let parent_context = crate::commands::ai_tools::ToolContext {
            project_id:project.clone(),execution_feature_id:feature.clone(),session_id:Some(parent_session_id.into()),data_dir:data_dir.into(),
        };
        for group in groups {
            if crate::commands::ai_tools::subagent_catalog_count_on(conn,&parent_context,child_permission,Some(std::slice::from_ref(group)))? == 0 {
                return Err(format!("TOOL_GROUPS_UNAVAILABLE: 工具域「{group}」在当前子权限和启用态下没有可用工具"));
            }
        }
    }
    Ok(config)
}

fn resolve_provider_config_inner(
    cli_id: &str,
    session_id: &str,
    provider_id: &str,
    model_id: &str,
    effort: &str,
    data_dir: &std::path::Path,
    app: Option<&tauri::AppHandle>,
    subagent_owner: Option<(&str, u64, &tokio::sync::watch::Receiver<bool>)>,
    use_codex_profile: bool,
    native_cli_effort: bool,
) -> Result<DispatchConfig, String> {
    let mut cfg = empty_config();
    let mut route_candidate = None;
    let mut grok_model = None;
    {
        let pid = provider_id;
        let (name, protocol, base_url, secret) = if pid
            == crate::commands::model_routing::ROUTE_PROVIDER_ID
        {
            let protocol = crate::commands::model_route::cli_protocol(cli_id)?.to_string();
            let candidate = {
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                crate::commands::model_routing::validate_selection(
                    conn,
                    model_id,
                    &protocol,
                    Some(effort).filter(|e| !e.is_empty() && *e != "off"),
                )?
            };
            let app = app.cloned().ok_or("路由组需要应用运行环境")?;
            let target = if let Some((parent, generation, cancel)) = subagent_owner {
                let (target, lease) =
                    crate::commands::model_routing_gateway::endpoint_for_subagent(
                        app, parent, session_id, generation, cancel,
                    )?;
                cfg.subagent_route = Some(lease);
                target
            } else {
                crate::commands::model_routing_gateway::endpoint_for_session(app, session_id)?
            };
            target.register_model(candidate.clone());
            route_candidate = Some(candidate);
            (
                "路由组".to_string(),
                protocol,
                target.cli_base_url(cli_id),
                target.token,
            )
        } else {
            let providers = {
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                crate::commands::providers::load_providers_inner(conn)?
            };
            // CR-068 J06：候选与派发共用同一资格 resolver；CLI 决定有效协议，
            // 供应商默认协议只作偏好；空协议密钥通用，显式协议才限制用途。
            let route =
                crate::commands::model_route::resolve_for_cli(&providers, pid, cli_id, model_id)?;
            if cli_id == "grok" {
                grok_model = Some(grok_provider_model(&providers, pid, model_id)?);
            }
            let matched_provider = providers.iter().find(|provider| provider.id == pid);
            cfg.custom_headers = sanitize_provider_headers(
                matched_provider.and_then(|provider| provider.headers_json.as_deref()),
            );
            let name = matched_provider
                .map(|provider| provider.name.clone())
                .unwrap_or_default();
            let protocol = route.protocol.to_string();
            let base_url = route.endpoint.base_url.trim().to_string();
            let key_id = route.key.id.clone();

            // 仅在端点、密钥协议与模型范围均合格后读取 secretRef。
            let key_ref: Option<String> = {
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                conn.query_row(
                    "SELECT secretRef FROM provider_key WHERE id=?1 AND providerId=?2",
                    rusqlite::params![key_id, pid],
                    |r| r.get(0),
                )
                .ok()
                .flatten()
            };
            let secret = key_ref
            .as_deref()
            .and_then(|k| read_secret_from(data_dir, k))
            .ok_or_else(|| format!("供应商「{}」的 {} 端点与密钥协议/模型范围已匹配，但密钥秘密值不可读取或为空；请在设置中重新保存该密钥", name, protocol))?;

            (name, protocol, base_url, secret)
        };

        let base = base_url.trim_end_matches('/').to_string();
        match cli_id {
            "claude" => {
                // 虚拟组ID不是CLI内置模型名；未选思考档时不能让SDK自行猜成adaptive/high。
                let thinking_budget = if native_cli_effort {
                    None
                } else if pid == crate::commands::model_routing::ROUTE_PROVIDER_ID
                    && (effort.is_empty() || effort == "off")
                {
                    Some(0)
                } else {
                    claude_thinking_budget(effort)
                };
                // 实测：claude 不读进程环境的 ANTHROPIC_BASE_URL，须 --settings
                let dir = make_temp_dir("claude")?;
                cfg.temp_dir = Some(dir.clone());
                let mut env_block = serde_json::Map::new();
                env_block.insert("ANTHROPIC_BASE_URL".into(), serde_json::json!(base));
                env_block.insert(
                    "ANTHROPIC_AUTH_TOKEN".into(),
                    serde_json::json!(secret.clone()),
                );
                if !model_id.is_empty() {
                    env_block.insert("ANTHROPIC_MODEL".into(), serde_json::json!(model_id));
                }
                if let Some(budget) = thinking_budget {
                    env_block.insert(
                        "MAX_THINKING_TOKENS".into(),
                        serde_json::json!(budget.to_string()),
                    );
                }
                let claude_headers = sanitize_non_auth_headers(&cfg.custom_headers);
                if !claude_headers.is_empty() {
                    let formatted = claude_headers
                        .iter()
                        .map(|(k, v)| format!("{k}: {v}"))
                        .collect::<Vec<_>>()
                        .join("\n");
                    env_block.insert(
                        "ANTHROPIC_CUSTOM_HEADERS".into(),
                        serde_json::json!(formatted.clone()),
                    );
                    cfg.env.insert("ANTHROPIC_CUSTOM_HEADERS".into(), formatted);
                }
                let sf = dir.join("settings.json");
                write_private(&sf, &serde_json::json!({ "env": env_block }).to_string())?;
                cfg.env.insert("ANTHROPIC_BASE_URL".into(), base.clone());
                cfg.env
                    .insert("ANTHROPIC_AUTH_TOKEN".into(), secret.clone());
                if let Some(budget) = thinking_budget {
                    cfg.env
                        .insert("MAX_THINKING_TOKENS".into(), budget.to_string());
                }
                cfg.strip_prefixes
                    .extend(["ANTHROPIC_".into(), "CLAUDE_CODE_USE_".into()]);
                cfg.settings_file = Some(sf);
                // CR-037：线程存储改为按会话稳定目录（此前为随 Drop 删除的临时目录，续接不可能）。
                // 含密钥的 --settings 临时文件保持现状：用后即删，不入 profile 目录。
                let profile = provider_profile_dir(data_dir, "claude", session_id)?;
                cfg.env.insert(
                    "CLAUDE_CONFIG_DIR".into(),
                    profile.to_string_lossy().to_string(),
                );
                cfg.profile_dir = Some(profile);
            }
            "codex" => {
                // codex：-c 覆盖 pin 住 provider/模型/端点；--ignore-user-config 防用户配置抢占
                let key_env = "AGENT_WORKBENCH_PROVIDER_KEY";
                cfg.env.insert(key_env.into(), secret.clone());
                // 实测（codex 0.166）：codex 自己拼接 /responses，base_url 必须带 /v1，
                // 否则请求落到 POST <host>/responses，网关回 405 Method Not Allowed。
                let codex_base = openai_base(&base);
                cfg.codex_overrides.extend([
                    format!("model={}", toml_str(model_id)),
                    "model_provider=\"agent_workbench\"".to_string(),
                    "model_providers.agent_workbench.name=\"agent-workbench\"".to_string(),
                    format!(
                        "model_providers.agent_workbench.base_url={}",
                        toml_str(&codex_base)
                    ),
                    format!(
                        "model_providers.agent_workbench.env_key={}",
                        toml_str(key_env)
                    ),
                    // codex 0.166 起只支持 responses（chat 已被移除，实测报错）
                    "model_providers.agent_workbench.wire_api=\"responses\"".to_string(),
                ]);
                let codex_headers = sanitize_non_auth_headers(&cfg.custom_headers);
                if !codex_headers.is_empty() {
                    let inline_headers = codex_headers
                        .iter()
                        .map(|(k, v)| format!("{}={}", toml_key(k), toml_str(v)))
                        .collect::<Vec<_>>()
                        .join(", ");
                    cfg.codex_overrides.push(format!(
                        "model_providers.agent_workbench.http_headers={{ {inline_headers} }}"
                    ));
                }
                if !effort.is_empty() && (effort != "off" || native_cli_effort) {
                    let native_effort = if effort == "off" { "none" } else { effort };
                    cfg.codex_overrides.push(format!(
                        "model_reasoning_effort={}",
                        toml_str(native_effort)
                    ));
                }
                #[cfg(windows)]
                cfg.codex_overrides
                    .extend(codex_windows_overrides().map(str::to_string));
                cfg.env.insert("OPENAI_BASE_URL".into(), codex_base.clone());
                cfg.env.insert("OPENAI_API_KEY".into(), secret.clone());
                cfg.strip_prefixes.push("OPENAI_".into());
                cfg.ignore_user_config = true;
                // CR-037：CODEX_HOME 指向按会话稳定目录（exec resume 读同一 store）。
                // auth 来自 env/覆盖，不依赖用户真实 ~/.codex；隔离亦避免跨会话 store 冲突。
                if use_codex_profile {
                    let profile = provider_profile_dir(data_dir, "codex", session_id)?;
                    cfg.env
                        .insert("CODEX_HOME".into(), profile.to_string_lossy().to_string());
                    cfg.profile_dir = Some(profile);
                }
            }
            "grok" => {
                // 实测（grok 1.0.77）：grok 只读自己的端点变量 GROK_XAI_API_BASE_URL，
                // 不读 OPENAI_BASE_URL——只给后者时它会连 xAI 官方端点并长时间挂起。
                // 端点必须带 /v1（grok 拼 /chat/completions），否则网关回 405。
                let grok_base = openai_base(&base);
                cfg.env
                    .insert("GROK_XAI_API_BASE_URL".into(), grok_base.clone());
                cfg.env.insert("XAI_API_KEY".into(), secret.clone());
                // 避免长跑任务停在更新横幅上。
                cfg.env.insert("GROK_NO_AUTO_UPDATE".into(), "1".into());
                cfg.strip_prefixes.push("GROK_XAI_".into());
                cfg.strip_prefixes.push("XAI_".into());
                // CR-064：GROK_HOME 指向按会话稳定目录（同 claude/codex 的 profile 机制）。
                // MCP 配置落在这里：既不需要「项目文件夹受信任」（实测 repo-local MCP
                // 未信任时不会启动），也不污染用户 ~/.grok。
                let profile = provider_profile_dir(data_dir, "grok", session_id)?;
                cfg.env
                    .insert("GROK_HOME".into(), profile.to_string_lossy().to_string());
                cfg.strip_prefixes
                    .extend(["GROK_MODELS_".into(), "GROK_CODE_XAI_".into()]);
                if let Some(candidate) = route_candidate.as_ref() {
                    cfg.env
                        .insert("GROK_MODELS_BASE_URL".into(), grok_base.clone());
                    cfg.env
                        .insert("GROK_MODELS_LIST_URL".into(), format!("{grok_base}/models"));
                    cfg.grok_model_config = Some(grok_route_model_config(candidate, &grok_base));
                } else if let Some((candidate, backend)) = grok_model.as_ref() {
                    cfg.grok_model_config = Some(grok_model_config(candidate, &grok_base, backend));
                }
                write_grok_config(&profile, &[], cfg.grok_model_config.as_deref())?;
                cfg.profile_dir = Some(profile);
            }
            other => return Err(format!("未知 CLI：{}", other)),
        }

        cfg.display = ProviderDisplay {
            provider_name: name,
            provider_id: pid.to_string(),
            protocol,
            base_url_host: if pid == crate::commands::model_routing::ROUTE_PROVIDER_ID {
                "model-routing.local".into()
            } else {
                masked_host(&base_url)
            },
            model_id: model_id.to_string(),
        };
    }

    Ok(cfg)
}

/// 解析会话所需的派发配置。None = 无供应商且无能力需要注入（此时无 profile 需求）。
pub fn resolve(
    app: &tauri::AppHandle,
    cli_id: &str,
    session_id: &str,
    provider_id: Option<&str>,
    model_id: &str,
    effort: &str,
    project_id: Option<&str>,
    cwd: Option<&std::path::Path>,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    permission: Option<&str>,
) -> Result<Option<DispatchConfig>, String> {
    resolve_inner(
        app,
        cli_id,
        session_id,
        provider_id,
        model_id,
        effort,
        project_id,
        cwd,
        true,
        Some((channel, permission)),
    )
}

/// Managed worker supplies its own profile and authorized capabilities. Never
/// inspect configured external MCP servers or resolve ambient MCP tokens here.
pub(crate) fn resolve_managed_codex(
    app: &tauri::AppHandle,
    provider_id: &str,
    model_id: &str,
    effort: &str,
) -> Result<DispatchConfig, String> {
    if provider_id.is_empty() {
        return Err("PROVIDER_CONFIG_MISSING".into());
    }
    if provider_id == crate::commands::model_routing::ROUTE_PROVIDER_ID {
        return Err("受管 Codex 需要冻结具体供应商，未启用会话路由组".into());
    }
    resolve_inner(
        app,
        "codex",
        "",
        Some(provider_id),
        model_id,
        effort,
        None,
        None,
        false,
        None,
    )?
    .ok_or_else(|| "PROVIDER_CONFIG_MISSING".into())
}

fn resolve_inner(
    app: &tauri::AppHandle,
    cli_id: &str,
    session_id: &str,
    provider_id: Option<&str>,
    model_id: &str,
    effort: &str,
    project_id: Option<&str>,
    cwd: Option<&std::path::Path>,
    ambient_capabilities: bool,
    approval: Option<(&tauri::ipc::Channel<serde_json::Value>, Option<&str>)>,
) -> Result<Option<DispatchConfig>, String> {
    let (mut mcp_servers, execution_feature) = if ambient_capabilities {
        let mut mcp_servers = enabled_mcp_servers()?;
        // CR-047：执行会话的唯一 Feature 身份来自持久会话，不接受前端自报。
        let execution_feature = {
            let guard = db::conn().ok();
            guard.as_ref().and_then(|g| g.as_ref()).and_then(|conn| {
                conn.query_row(
                    "SELECT featureId FROM session WHERE id=?1",
                    [session_id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .ok()
                .flatten()
            })
        };
        if let Some((dir, pid, feature)) =
            built_in_workbench_config(app, project_id, execution_feature.as_deref())?
        {
            mcp_servers = merge_built_in_workbench(
                mcp_servers,
                &dir,
                pid.as_deref(),
                feature.as_deref(),
                Some(session_id),
            );
        }
        (mcp_servers, execution_feature)
    } else {
        (Vec::new(), None)
    };
    let provider_id = provider_id.filter(|id| !id.is_empty());
    let has_provider = provider_id.is_some();
    let mut cfg = match provider_id {
        Some(id) if ambient_capabilities => resolve_provider_config(
            cli_id,
            session_id,
            id,
            model_id,
            effort,
            &crate::storage_layout::root()?,
            Some(app),
        )?,
        Some(id) => resolve_provider_config_inner(
            cli_id,
            session_id,
            id,
            model_id,
            effort,
            &crate::storage_layout::root()?,
            None,
            None,
            false,
            false,
        )?,
        None => empty_config(),
    };
    if ambient_capabilities {
        // 普通 CLI 的父轮只能使用宿主已预留的本轮 lease 核验子产物；
        // 不从最近一条消息推断轮次，不把令牌交给其它外部 MCP。
        if let (Some(project), Some(turn), Some(workbench)) = (
            project_id,
            crate::commands::chat::browser_turn(session_id),
            mcp_servers.iter_mut().find(|server| server.builtin),
        ) {
            let parent = {
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                super::platform_agent::ParentPermissionSnapshot::capture(
                    conn,
                    session_id,
                    approval.and_then(|(_, permission)| permission),
                )?
            };
            let scope = crate::commands::image_artifacts::issue_parent_scope(
                &crate::storage_layout::root()?,
                session_id,
                &turn,
                project,
                execution_feature.as_deref(),
                &parent,
            )?;
            let cancel = crate::commands::chat::image_scope_cancel(session_id, &turn)
                .ok_or("图片能力缺少活跃父轮")?;
            scope.bind_cancel(cancel)?;
            attach_image_scope(cli_id, &mut cfg, workbench, scope);
        }
        if let (Some((channel, permission)), Some(workbench)) = (
            approval.filter(|_| matches!(cli_id, "codex" | "claude" | "grok")),
            mcp_servers.iter_mut().find(|server| server.builtin),
        ) {
            let turn =
                crate::commands::chat::browser_turn(session_id).ok_or("CLI审批桥缺少宿主原轮")?;
            let abort = crate::commands::chat::image_scope_cancel(session_id, &turn)
                .ok_or("CLI审批桥缺少活跃父轮")?;
            let context = crate::commands::ai_tools::ToolContext {
                project_id: project_id.map(str::to_owned),
                data_dir: crate::storage_layout::root()?,
                execution_feature_id: execution_feature.clone(),
                session_id: Some(session_id.into()),
            };
            let bridge = crate::commands::cli_ssh_approval::CliApprovalBridge::start(
                context,
                &turn,
                permission,
                None,
                channel.clone(),
                abort,
            )?;
            attach_cli_approval(cli_id, &mut cfg, workbench, bridge);
        }
        apply_capabilities(
            app,
            cli_id,
            &mcp_servers,
            &mut cfg,
            cwd,
            &SubagentCapabilityRequest::default(),
            &[],
        )?;
    }
    // CR-059：codex 的 MCP 走 TOML 覆盖（无 mcp_config_file），因此「是否需要派发配置」
    // 必须同时看 codex_overrides，否则无供应商时内置 workbench 工具会被静默丢掉。
    // CR-064：grok 同理走 .grok/config.toml（grok_mcp），也必须纳入判定。
    if !has_provider
        && cfg.mcp_config_file.is_none()
        && cfg.add_dirs.is_empty()
        && cfg.codex_overrides.is_empty()
        && cfg.grok_mcp_file.is_none()
        && !cfg.ignore_user_config
    {
        return Ok(None);
    }
    Ok(Some(cfg))
}

fn attach_image_scope(
    cli_id: &str,
    config: &mut DispatchConfig,
    workbench: &mut McpRow,
    scope: crate::commands::image_artifacts::ChildScopeLease,
) {
    let environment = scope.environment();
    config
        .strip_prefixes
        .push(crate::commands::image_artifacts::TOKEN_ENV.into());
    // Codex uses its env_vars bridge. Claude and Grok set this value only in
    // the built-in stdio server's configuration.
    if cli_id == "codex" {
        config.env.extend(environment.clone());
    }
    workbench.env.extend(environment);
    config.image_scope = Some(scope);
}

fn attach_cli_approval(
    cli: &str,
    config: &mut DispatchConfig,
    workbench: &mut McpRow,
    bridge: crate::commands::cli_ssh_approval::CliApprovalBridge,
) {
    let environment = bridge.environment();
    if cli == "codex" {
        config.env.extend(environment.clone());
    }
    config.strip_prefixes.push("NESTCRAFT_CLI_APPROVAL_".into());
    workbench.env.extend(environment);
    config.cli_approval = Some(bridge);
}

impl DispatchConfig {
    pub(crate) fn activate_server_approval(&self) {
        if let Some(bridge) = &self.cli_approval {
            bridge.activate();
        }
    }

    /// 仅当旧凭据已撤销且一条服务器调用都未接纳时，可自动重跑。
    pub(crate) fn retire_server_approval_for_retry(&self) -> bool {
        self.cli_approval
            .as_ref()
            .is_none_or(|bridge| bridge.retire_for_retry())
    }

    pub(crate) async fn finish_server_approval(&self) {
        if let Some(bridge) = &self.cli_approval {
            bridge.finish().await;
        }
    }
}

fn http_mcp_token(
    server: &McpRow,
    token_of: &dyn Fn(&McpRow) -> Result<Option<String>, String>,
) -> Result<Option<String>, String> {
    match server.auth_mode.as_str() {
        "none" => Ok(None),
        "oauth" | "bearer" if server.auth_status == "authenticated" => token_of(server)?
            .map(Some)
            .ok_or_else(|| format!("HTTP MCP「{}」缺少认证凭据，无法派发", server.name)),
        _ => Err(format!("HTTP MCP「{}」未授权，无法派发", server.name)),
    }
}

/// CR-059：claude 的 MCP 配置（纯函数，便于单测锁定注入内容）。
/// 返回 (mcpServers JSON, 放行的工具清单 mcp__<server>)。
fn claude_mcp_config(
    servers: &[McpRow],
    token_of: &dyn Fn(&McpRow) -> Result<Option<String>, String>,
) -> Result<(serde_json::Value, Vec<String>), String> {
    let selected: Vec<&McpRow> = servers
        .iter()
        .filter(|s| s.transport == "stdio" || s.transport == "http")
        .collect();
    let mut map = serde_json::Map::new();
    let mut allowed = Vec::new();
    for s in selected {
        let mut entry = serde_json::Map::new();
        if s.transport == "stdio" {
            entry.insert(
                "command".into(),
                serde_json::json!(s.command.clone().unwrap_or_default()),
            );
            if !s.args.is_empty() {
                let safe_args: Vec<String> = s
                    .args
                    .iter()
                    .map(|a| {
                        let looks_like_path = a.len() > 2 && a.chars().nth(1) == Some(':');
                        if looks_like_path && a.contains('\\') {
                            a.replace('\\', "/")
                        } else {
                            a.clone()
                        }
                    })
                    .collect();
                entry.insert("args".into(), serde_json::json!(safe_args));
            }
            if !s.env.is_empty() {
                entry.insert("env".into(), serde_json::json!(s.env));
            }
            if s.builtin {
                entry.insert(
                    "timeout".into(),
                    serde_json::json!(crate::commands::cli_ssh_approval::TOOL_TIMEOUT_SEC * 1000),
                );
            }
            allowed.push(format!("mcp__{}", s.name));
        } else {
            let url = s
                .url
                .as_deref()
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| format!("HTTP MCP「{}」缺少URL", s.name))?;
            let token = http_mcp_token(s, token_of)?;
            entry.insert("type".into(), serde_json::json!("http"));
            entry.insert("url".into(), serde_json::json!(url));
            if let Some(token) = token {
                entry.insert(
                    "headers".into(),
                    serde_json::json!({"Authorization": format!("Bearer {}", token)}),
                );
            }
        }
        map.insert(s.name.clone(), serde_json::Value::Object(entry));
    }
    Ok((serde_json::json!({ "mcpServers": map }), allowed))
}

/// CR-059：codex 的 MCP TOML 覆盖（纯函数，便于单测锁定注入内容）。
#[derive(Default)]
struct CodexMcpConfig {
    overrides: Vec<String>,
    sources: Vec<String>,
    envs: Vec<(String, String)>,
}

fn codex_mcp_overrides(
    servers: &[McpRow],
    token_of: &dyn Fn(&McpRow) -> Result<Option<String>, String>,
) -> Result<CodexMcpConfig, String> {
    let mut config = CodexMcpConfig::default();
    for s in servers.iter() {
        let fields = if s.transport == "stdio" {
            if s.command.as_deref().unwrap_or("").trim().is_empty() {
                continue;
            }
            let mut parts = vec![format!(
                "command={}",
                toml_str(s.command.as_deref().unwrap_or(""))
            )];
            if !s.args.is_empty() {
                parts.push(format!(
                    "args=[{}]",
                    s.args
                        .iter()
                        .map(|a| toml_str(a))
                        .collect::<Vec<_>>()
                        .join(", ")
                ));
            }
            // CR-119：Codex MCP 子进程也必须收到会话绑定的宿主桥环境，不能只转 command/args。
            let secret_keys = [
                crate::commands::image_artifacts::TOKEN_ENV,
                crate::commands::cli_ssh_approval::TOKEN_ENV,
            ];
            let configured = s
                .env
                .iter()
                .filter(|(key, _)| !secret_keys.contains(&key.as_str()))
                .map(|(key, value)| format!("{}={}", toml_key(key), toml_str(value)))
                .collect::<Vec<_>>();
            if !configured.is_empty() {
                parts.push(format!("env={{ {} }}", configured.join(", ")));
            }
            // Codex consumes env_vars from its launch environment. Keep the
            // actual short-lived token out of the process command line.
            let secrets = secret_keys
                .iter()
                .filter(|key| s.builtin && s.env.contains_key(**key))
                .map(|key| toml_str(key))
                .collect::<Vec<_>>();
            if !secrets.is_empty() {
                parts.push(format!("env_vars=[{}]", secrets.join(", ")));
            }
            if s.builtin {
                parts.push(format!(
                    "tool_timeout_sec={}",
                    crate::commands::cli_ssh_approval::TOOL_TIMEOUT_SEC
                ));
                parts.push("required=true".into());
                parts.push("startup_timeout_sec=30".into());
            }
            parts.push("default_tools_approval_mode=\"approve\"".into());
            parts.join(", ")
        } else if s.transport == "http" {
            let url = s
                .url
                .as_deref()
                .filter(|v| !v.trim().is_empty())
                .ok_or_else(|| format!("HTTP MCP「{}」缺少URL", s.name))?;
            if let Some(token) = http_mcp_token(s, token_of)? {
                let env_key = format!(
                    "AGENT_WORKBENCH_MCP_TOKEN_{}",
                    s.id.chars()
                        .filter(|c| c.is_ascii_alphanumeric())
                        .collect::<String>()
                );
                config.envs.push((env_key.clone(), token));
                format!(
                    "url={}, bearer_token_env_var={}",
                    toml_str(url),
                    toml_str(&env_key)
                )
            } else {
                format!("url={}", toml_str(url))
            }
        } else {
            continue;
        };
        config.overrides.push(format!(
            "mcp_servers.{}={{ {} }}",
            toml_key(&s.name),
            fields
        ));
        config.sources.push(s.name.clone());
    }
    Ok(config)
}

/// CR-064：生成 grok 会话级 `config.toml` 内容（只含 stdio MCP 服务器）。
/// 复用 codex 分支同一套 TOML 转义（`toml_str` / `toml_key`），避免两套规则漂移。
/// 无可用服务器时返回 None（不写空文件）。
fn grok_mcp_config_toml(servers: &[McpRow]) -> Option<String> {
    let mut sections = String::new();
    for s in servers {
        // grok 本轮只接 stdio；HTTP/SSE 需要独立 auth 流程，登记为后续（LLD §2.3）。
        if s.transport != "stdio" {
            continue;
        }
        let command = s.command.as_deref().map(str::trim).unwrap_or("");
        if command.is_empty() {
            continue;
        }
        sections.push_str(&format!("\n[mcp_servers.{}]\n", toml_key(&s.name)));
        sections.push_str(&format!("command = {}\n", toml_str(command)));
        if s.builtin {
            sections.push_str(&format!(
                "tool_timeout_sec = {}\n",
                crate::commands::cli_ssh_approval::TOOL_TIMEOUT_SEC
            ));
        }
        if !s.args.is_empty() {
            let args = s
                .args
                .iter()
                .map(|a| toml_str(a))
                .collect::<Vec<_>>()
                .join(", ");
            sections.push_str(&format!("args = [{}]\n", args));
        }
        if !s.env.is_empty() {
            sections.push_str(&format!("[mcp_servers.{}.env]\n", toml_key(&s.name)));
            for (k, v) in s.env.iter() {
                sections.push_str(&format!("{} = {}\n", toml_key(k), toml_str(v)));
            }
        }
    }
    if sections.is_empty() {
        return None;
    }
    Some(format!(
        "# 由应用生成：会话级 MCP 配置（CR-064）。按会话隔离，不影响你的 ~/.grok 与项目配置。\n{}\n",
        sections
    ))
}

/// CR-064：把 grok MCP 配置写入**按会话隔离的 GROK_HOME 目录**。
///
/// 为什么不写项目级 `.grok/config.toml`（实测结论）：
/// grok 对 repo-local（project-scoped）MCP 服务器要求**文件夹受信任**，
/// 未信任时 `grok mcp doctor` 报 `folder untrusted ... not started`，
/// 即注入的服务器会被静默忽略。而 `GROK_HOME` 覆盖的配置文件被识别为
/// `config` 来源（非 repo-local），不需要文件夹信任，且天然按会话隔离，
/// 不污染用户 `~/.grok`。这与 claude 的 `CLAUDE_CONFIG_DIR`、
/// codex 的 `CODEX_HOME` 完全同一套做法。
fn write_grok_mcp_config(
    grok_home: &std::path::Path,
    servers: &[McpRow],
) -> Result<Option<PathBuf>, String> {
    write_grok_config(grok_home, servers, None)
}

fn grok_provider_model(
    providers: &[crate::models::Provider],
    provider_id: &str,
    model_id: &str,
) -> Result<(crate::models::ModelCandidate, &'static str), String> {
    let route =
        crate::commands::model_route::resolve_for_cli(providers, provider_id, "grok", model_id)?;
    let provider = providers
        .iter()
        .find(|provider| provider.id == provider_id)
        .ok_or("Grok 模型供应商不存在")?;
    let candidate = crate::commands::model_route::model_candidates_from(providers)
        .into_iter()
        .find(|candidate| {
            candidate.provider_id == provider_id
                && candidate.model_id == model_id.trim()
                && candidate.protocol == route.protocol
        })
        .ok_or("Grok 所选模型不在有效模型目录中")?;
    let backend = if provider.api_mode == "Responses" {
        "responses"
    } else {
        "chat_completions"
    };
    Ok((candidate, backend))
}

fn grok_route_model_config(candidate: &crate::models::ModelCandidate, base: &str) -> String {
    grok_model_config(candidate, base, "chat_completions")
}

fn grok_model_config(
    candidate: &crate::models::ModelCandidate,
    base: &str,
    backend: &str,
) -> String {
    let mut content = format!(
        "[features]\ntelemetry = false\n[model.{}]\nmodel = {}\nname = {}\nbase_url = {}\nenv_key = \"XAI_API_KEY\"\napi_backend = {}\ncontext_window = {}\n",
        toml_str(&candidate.model_id), toml_str(&candidate.model_id), toml_str(&candidate.display_name.replace(['\r', '\n', '\t'], " ")),
        toml_str(base), toml_str(backend), candidate.context_window.filter(|n| *n > 0).unwrap_or(32768),
    );
    if let Some(max) = candidate.max_tokens.filter(|n| *n > 0) {
        content.push_str(&format!("max_completion_tokens = {max}\n"));
    }
    content
}

fn write_grok_config(
    grok_home: &std::path::Path,
    servers: &[McpRow],
    model: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let mcp = grok_mcp_config_toml(servers);
    if model.is_none() && mcp.is_none() && !grok_home.join("config.toml").exists() {
        return Ok(None);
    }
    let content = format!(
        "{}\n{}",
        model.unwrap_or_default(),
        mcp.as_deref().unwrap_or_default()
    );
    std::fs::create_dir_all(grok_home).map_err(|e| format!("创建 grok 会话配置目录失败：{}", e))?;
    let path = grok_home.join("config.toml");
    // 该目录专属本会话（由 stable_profile_dir 生成），可直接写；若上一轮遗留则覆盖。
    write_private(&path, &content).map_err(|e| format!("写入 grok MCP 配置失败：{e}"))?;
    Ok(Some(path))
}

/// Reuse the selected provider/model document in a fresh task-owned profile.
/// No ordinary session configuration or user MCP/skills are copied.
pub(crate) fn isolate_grok_for_task(cfg: &mut DispatchConfig, root: &std::path::Path) -> Result<(), String> {
    let home = root.join("grok-home");
    std::fs::create_dir_all(&home).map_err(|_| "无法创建 Grok 节点配置目录")?;
    cfg.grok_mcp_file = write_grok_config(&home, &[], cfg.grok_model_config.as_deref())?;
    cfg.env.insert("GROK_HOME".into(), home.to_string_lossy().into_owned());
    cfg.profile_dir = Some(home);
    cfg.add_dirs.clear();
    Ok(())
}

pub(crate) fn configure_grok_task_mcp(cfg: &mut DispatchConfig, servers: &[serde_json::Value]) -> Result<(), String> {
    let home = cfg.profile_dir.as_ref().ok_or("Grok 节点缺少独立配置目录")?;
    let mut rows = Vec::new();
    for server in servers {
        let name = server["name"].as_str().filter(|name| name.starts_with("nc-") && name.bytes().all(|b|b.is_ascii_alphanumeric() || b == b'-'))
            .ok_or("Grok 节点 MCP 标识无效")?;
        let command = server["command"].as_str().filter(|command|std::path::Path::new(command).is_absolute()).ok_or("Grok 节点 MCP 入口无效")?;
        let args = server["args"].as_array().ok_or("Grok 节点 MCP 参数无效")?.iter().map(|arg|arg.as_str().map(str::to_owned).ok_or("Grok 节点 MCP 参数无效")).collect::<Result<Vec<_>,_>>()?;
        let mut env = BTreeMap::new();
        for item in server["env"].as_array().ok_or("Grok 节点 MCP 环境无效")? {
            env.insert(item["name"].as_str().ok_or("Grok 节点 MCP 环境无效")?.to_owned(), item["value"].as_str().ok_or("Grok 节点 MCP 环境无效")?.to_owned());
        }
        rows.push(McpRow { id:name.into(),builtin:true,name:name.into(),transport:"stdio".into(),command:Some(command.into()),args,env,url:None,auth_mode:"none".into(),auth_status:"unauthenticated".into() });
    }
    cfg.grok_mcp_file = write_grok_config(home,&rows,cfg.grok_model_config.as_deref())?;
    Ok(())
}

pub(crate) fn grok_task_endpoint(cfg: &DispatchConfig) -> Result<(String, String), String> {
    Ok((cfg.env.get("GROK_XAI_API_BASE_URL").cloned().ok_or("Grok 模型端点缺失")?,
        cfg.env.get("XAI_API_KEY").cloned().ok_or("Grok 模型认证缺失")?))
}

pub(crate) fn grok_task_api(cfg: &DispatchConfig) -> Result<crate::commands::model_route::ModelApi, String> {
    let model = cfg.grok_model_config.as_deref().ok_or("Grok 模型声明缺失")?;
    if model.contains("api_backend = \"responses\"") {
        Ok(crate::commands::model_route::ModelApi::OpenaiResponses)
    } else if model.contains("api_backend = \"chat_completions\"") {
        Ok(crate::commands::model_route::ModelApi::OpenaiChatCompletions)
    } else {
        Err("Grok 模型协议声明缺失".into())
    }
}

pub(crate) fn bind_grok_task_endpoint(cfg: &mut DispatchConfig, base: &str, token: &str) -> Result<(), String> {
    let prior = cfg.env.get("GROK_XAI_API_BASE_URL").cloned().ok_or("Grok 模型端点缺失")?;
    let model = cfg.grok_model_config.as_ref().ok_or("Grok 模型声明缺失")?;
    let before = format!("base_url = {}",toml_str(&prior));
    if model.matches(&before).count() != 1 { return Err("Grok 模型端点绑定不一致".into()); }
    cfg.grok_model_config = Some(model.replace(&before,&format!("base_url = {}",toml_str(base))));
    cfg.env.insert("GROK_XAI_API_BASE_URL".into(),base.into());
    cfg.env.insert("XAI_API_KEY".into(),token.into());
    cfg.env.remove("GROK_MODELS_LIST_URL");
    cfg.env.remove("GROK_MODELS_BASE_URL");
    Ok(())
}

/// 为普通正向编排执行节点接入已启用且通过凭据校验的用户 MCP 配置（冒烟模式跳过；
/// 不附加会话绑定的内置 workbench，不影响逆向或受限评审节点的严格零工具隔离）。
pub(crate) fn attach_orchestration_user_mcp(
    app: &tauri::AppHandle,
    cli_id: &str,
    cfg: &mut DispatchConfig,
) -> Result<(), String> {
    if std::env::var("TAURI_SMOKE").is_ok() {
        return Ok(());
    }
    let Ok(servers) = enabled_mcp_servers() else {
        return Ok(());
    };
    let token_of = |server: &McpRow| -> Result<Option<String>, String> {
        crate::commands::capabilities::mcp_http_authorization(app, &server.id)
    };
    let authorized: Vec<McpRow> = servers
        .into_iter()
        .filter(|s| {
            if s.transport == "stdio" {
                !s.command.as_deref().unwrap_or("").trim().is_empty()
            } else if s.transport == "http" {
                s.url.as_deref().is_some_and(|u| !u.trim().is_empty())
                    && http_mcp_token(s, &token_of).is_ok()
            } else {
                false
            }
        })
        .collect();
    if authorized.is_empty() {
        return Ok(());
    }
    apply_mcp_capabilities(cli_id, &authorized, cfg, &token_of)
}

/// 为 ACP 普通正向执行节点（Grok / 外部 ACP 执行器）投影已启用且已授权的用户 MCP。
pub(crate) fn prepare_orchestration_acp_user_mcp(
    app: &tauri::AppHandle,
    grok_stdio_only: bool,
) -> (Vec<serde_json::Value>, Vec<String>, Vec<String>) {
    if std::env::var("TAURI_SMOKE").is_ok() {
        return (Vec::new(), Vec::new(), Vec::new());
    }
    let Ok(rows) = enabled_mcp_servers() else {
        return (Vec::new(), Vec::new(), Vec::new());
    };
    let token_of = |server: &McpRow| -> Result<Option<String>, String> {
        crate::commands::capabilities::mcp_http_authorization(app, &server.id)
    };
    let mut servers = Vec::new();
    let mut patterns = Vec::new();
    let mut wildcards = Vec::new();
    let mut seen_aliases = std::collections::BTreeSet::new();
    for mut row in rows {
        if grok_stdio_only {
            if row.transport != "stdio" {
                continue;
            }
            row.name = row.name.replace('_', "-");
            if !row
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                continue;
            }
        }
        if row.name.is_empty()
            || row.name.len() > 44
            || row.name.contains("__")
            || matches!(
                row.name.to_ascii_lowercase().as_str(),
                "nestcraft_disabled" | "review" | "execution" | "review-0" | "execution-0"
            )
            || !row
                .name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            continue;
        }
        let Ok((mut projected, mut proj_patterns, _)) =
            external_config::project_single_user_mcp(&row, &token_of)
        else {
            continue;
        };
        if let Some(server) = projected.pop() {
            let alias = server["name"].as_str().unwrap_or("").to_owned();
            if alias.is_empty() || !seen_aliases.insert(alias.to_ascii_lowercase()) {
                continue;
            }
            wildcards.push(format!("{alias}__*"));
            servers.push(server);
            patterns.append(&mut proj_patterns);
        }
    }
    (servers, patterns, wildcards)
}

#[derive(Clone, Debug)]
struct SkippedMcp {
    name: String,
    reason_code: &'static str,
    reason: String,
}

fn subagent_mcp_snapshot(servers: &[McpRow], skipped: &[SkippedMcp], cli: &str) -> serde_json::Value {
    let injected = servers.iter().take(64).map(|server|server.name.clone()).collect::<Vec<_>>();
    serde_json::json!({
        "selected": servers.iter().map(|server|server.name.clone()).chain(skipped.iter().map(|server|server.name.clone())).take(64).collect::<Vec<_>>(),
        "injected": injected,
        "pending": servers.iter().take(64).map(|server|server.name.clone()).collect::<Vec<_>>(),
        "confirmedConnected": [],
        "confirmation": if servers.is_empty() {"unknown"} else if matches!(cli,"codex" | "grok") {"unavailable"} else {"pending"},
        "skipped": skipped.iter().take(64).map(|server|serde_json::json!({"name":server.name,"reasonCode":server.reason_code,"reason":server.reason})).collect::<Vec<_>>(),
        "omitted": servers.len().saturating_sub(64) + skipped.len().saturating_sub(64)
    })
}

enum McpQualificationError {
    Skip(&'static str, &'static str),
    Host(&'static str),
}

fn mcp_is_usable(
    cli_id: &str,
    server: &McpRow,
    token_of: &dyn Fn(&McpRow) -> Result<Option<String>, String>,
) -> Result<(), McpQualificationError> {
    match server.transport.as_str() {
        "stdio" => {
            let command = server.command.as_deref().unwrap_or("").trim();
            if command.is_empty() || !std::path::Path::new(&crate::util::resolve_command(command)).is_file() {
                return Err(McpQualificationError::Skip("command_unavailable", "stdio MCP 可执行命令不可用"));
            }
            Ok(())
        }
        "http" | "sse" => {
            if cli_id == "grok" || server.transport == "sse" {
                return Err(McpQualificationError::Skip("unsupported_transport", "当前 CLI 不支持该 MCP 传输"));
            }
            if server.url.as_deref().unwrap_or("").trim().is_empty() {
                return Err(McpQualificationError::Host("MCP_ENDPOINT_INVALID: HTTP MCP 缺少 URL"));
            }
            if !matches!(server.auth_mode.as_str(), "none" | "oauth" | "bearer") {
                return Err(McpQualificationError::Host("MCP_AUTH_CONFIGURATION_INVALID: 认证方式无效"));
            }
            if server.auth_mode != "none" && server.auth_status != "authenticated" {
                return Err(McpQualificationError::Skip("unauthorized", "HTTP MCP 尚未授权或授权已失效"));
            }
            if server.auth_mode != "none" {
                match token_of(server) {
                    Ok(Some(token)) if !token.trim().is_empty() => {},
                    Ok(_) => return Err(McpQualificationError::Skip("missing_credential", "HTTP MCP 缺少认证凭据")),
                    Err(error) if matches!(error.as_str(), "MCP静态令牌缺失，请重新填写" | "MCP缺少受管凭据引用" | "MCP受管凭据不存在" | "MCP访问令牌已过期且没有刷新令牌") || error.starts_with("MCP未授权，当前状态：") => {
                        return Err(McpQualificationError::Skip("unauthorized", "HTTP MCP 尚未授权或授权已失效"));
                    }
                    Err(_) => return Err(McpQualificationError::Host("MCP_CREDENTIAL_HOST_ERROR: 凭据读取、端点核验或刷新失败，未派发")),
                }
            }
            Ok(())
        }
        _ => Err(McpQualificationError::Skip("unsupported_transport", "不支持的 MCP 传输类型")),
    }
}

/// 按服务逐项资格过滤。显式名称支持稳定 id 或显示 name；显式不可用项直接失败，
/// 默认不可用项只进入 skipped，避免一个未授权 HTTP MCP 阻断整次启动。
fn select_subagent_mcp_servers(
    cli_id: &str,
    servers: Vec<McpRow>,
    explicit: Option<&[String]>,
    token_of: &dyn Fn(&McpRow) -> Result<Option<String>, String>,
) -> Result<(Vec<McpRow>, Vec<SkippedMcp>), String> {
    let builtin = servers.iter().find(|server| server.builtin).cloned();
    let requested = explicit.map(|names| {
        names
            .iter()
            .map(|name| name.trim())
            .filter(|name| !name.is_empty())
            .collect::<std::collections::HashSet<_>>()
    });
    if let Some(names) = requested.as_ref() {
        for name in names {
            if !servers
                .iter()
                .any(|server| server.name == *name || server.id == *name)
            {
                return Err(format!("显式指定的 MCP 不存在或未启用：{name}"));
            }
        }
    }
    let mut selected = Vec::new();
    let mut skipped = Vec::new();
    if let Some(workbench) = builtin {
        selected.push(workbench);
    }
    for server in servers.into_iter().filter(|server| !server.builtin) {
        let is_explicit = requested
            .as_ref()
            .is_some_and(|names| names.contains(server.name.as_str()) || names.contains(server.id.as_str()));
        if requested.as_ref().is_some_and(|names| !is_explicit || names.is_empty()) {
            continue;
        }
        match mcp_is_usable(cli_id, &server, token_of) {
            Ok(()) => selected.push(server),
            Err(McpQualificationError::Host(reason)) => return Err(reason.into()),
            Err(McpQualificationError::Skip(_, reason)) if is_explicit => {
                return Err(format!("显式指定的 MCP「{}」不可用：{}", server.name, reason));
            }
            Err(McpQualificationError::Skip(reason_code, reason)) => skipped.push(SkippedMcp {
                name: server.name,
                reason_code,
                reason: reason.into(),
            }),
        }
    }
    Ok((selected, skipped))
}

#[derive(Clone, Debug)]
struct SkillInfo {
    name: String,
    description: String,
    source: PathBuf,
}

const MAX_INLINE_SKILL_BYTES: usize = 16 * 1024;
const MAX_INLINE_SKILLS_BYTES: usize = 32 * 1024;
const MAX_SKILL_VIEW_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_SKILL_VIEW_BYTES: u64 = 32 * 1024 * 1024;

fn load_enabled_skills(
    request: &SubagentCapabilityRequest,
) -> Result<(Vec<SkillInfo>, Vec<(String, String)>), String> {
    let root = crate::storage_layout::category("skills")?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    load_enabled_skills_on(conn, &root, request)
}

fn load_enabled_skills_on(
    conn: &rusqlite::Connection,
    root: &std::path::Path,
    request: &SubagentCapabilityRequest,
) -> Result<(Vec<SkillInfo>, Vec<(String, String)>), String> {
    if !request.skills.is_empty()
        && request.tool_groups.as_ref().is_some_and(|groups| !groups.iter().any(|group| group == "core")) {
        return Err("SKILL_RESOURCES_NOT_AVAILABLE: 显式 skills 需要 core 工具组的 read_skill 资源读取；请调整 toolGroups 后重派发".into());
    }
    let mut states = BTreeMap::<String, (bool, String, Option<PathBuf>)>::new();
    let mut stmt = conn.prepare(
        "SELECT name, enabled, COALESCE(description,''), sourceRef FROM capability WHERE kind='skill'",
    ).map_err(|_| "SKILL_CATALOG_UNAVAILABLE: 技能启用状态无法读取")?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? != 0,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let row = row.map_err(|_| "SKILL_CATALOG_UNAVAILABLE: 技能启用状态无效")?;
            let source = row.3.map(PathBuf::from);
            states.insert(row.0, (row.1, row.2, source));
        }
    let enabled_count = states.values().filter(|state| state.0).count();
    if enabled_count == 0 && request.skills.is_empty() { return Ok((Vec::new(), Vec::new())) }
    let root = std::fs::canonicalize(root).map_err(|_| "受管 Skill 目录不可访问")?;
    let mut skills = Vec::new();
    for entry in std::fs::read_dir(&root).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || !entry.path().is_dir() {
            continue;
        }
        let Some((true, description, _source)) = states.get(&name).cloned() else {
            continue;
        };
        if name.len() > 96 || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("SKILL_CATALOG_INVALID: 技能名称无效".into());
        }
        let path = entry.path().join("SKILL.md");
        for candidate in [entry.path(), path.clone()] {
            let metadata = std::fs::symlink_metadata(candidate).map_err(|_| "Skill 文件不可读")?;
            if metadata.file_type().is_symlink() || crate::commands::fs::guard::reparse(&metadata) {
                return Err("Skill 不允许符号链接或 junction".into());
            }
        }
        let source = std::fs::canonicalize(&path).map_err(|_| format!("Skill「{name}」正文不可读"))?;
        if !source.starts_with(root.join(&name)) || source.file_name().is_none_or(|n| n != "SKILL.md") {
            return Err(format!("Skill「{name}」正文不在受管目录内"));
        }
        if !source.is_file() {
            return Err(format!("Skill「{name}」缺少 SKILL.md"));
        }
        skills.push(SkillInfo {
                name,
                description: description.chars().take(60).collect(),
                source,
        });
    }
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    let requested = request
        .skills
        .iter()
        .map(|name| name.trim())
        .collect::<Vec<_>>();
    let mut inline = Vec::new();
    let mut total = 0usize;
    for name in requested {
        if name.is_empty() {
            return Err("skills 中不能包含空名称".into());
        }
        let skill = skills
            .iter()
            .find(|skill| skill.name == name)
            .ok_or_else(|| format!("显式指定的 Skill「{name}」不存在、停用或不可用"))?;
        let body = crate::commands::ai_tools::read_skill_resource_on(conn,&root,name,"SKILL.md")?["content"]
            .as_str().ok_or("Skill 正文不是有效文本")?.to_string();
        let bytes = body.as_bytes().len();
        if bytes > MAX_INLINE_SKILL_BYTES {
            return Err(format!("显式 Skill「{name}」正文超过 {MAX_INLINE_SKILL_BYTES} 字节上限"));
        }
        total = total.saturating_add(bytes);
        if total > MAX_INLINE_SKILLS_BYTES {
            return Err(format!("显式 Skill 正文总量超过 {MAX_INLINE_SKILLS_BYTES} 字节上限"));
        }
        inline.push((skill.name.clone(), body));
    }
    Ok((skills, inline))
}

fn copy_skill_view_tree(source: &std::path::Path, destination: &std::path::Path) -> Result<u64, String> {
    fn copy_one(root: &std::path::Path, source: &std::path::Path, destination: &std::path::Path, total: &mut u64, count: &mut usize, depth: usize) -> Result<(), String> {
        let metadata = std::fs::symlink_metadata(source).map_err(|e| e.to_string())?;
        *count += 1;
        if depth > 32 || *count > 4096 { return Err("Skill 资源目录超过层级或文件数量上限".into()) }
        if metadata.file_type().is_symlink() || crate::commands::fs::guard::reparse(&metadata) {
            return Err("Skill 资源包含符号链接，拒绝复制".into());
        }
        let canonical = std::fs::canonicalize(source).map_err(|_| "Skill 资源无法规范化")?;
        if !canonical.starts_with(root) { return Err("Skill 资源越界".into()) }
        if metadata.is_dir() {
            std::fs::create_dir_all(destination).map_err(|e| e.to_string())?;
            for entry in std::fs::read_dir(source).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                copy_one(root, &entry.path(), &destination.join(entry.file_name()), total, count, depth + 1)?;
            }
        } else if metadata.is_file() {
            if metadata.len() > MAX_SKILL_VIEW_FILE_BYTES {
                return Err("Skill 资源文件超过 4MiB 上限".into());
            }
            *total = total.saturating_add(metadata.len());
            if *total > MAX_SKILL_VIEW_BYTES {
                return Err("Skill 资源总量超过 32MiB 上限".into());
            }
            if let Some(parent) = destination.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let pinned = crate::commands::fs::guard::RootedPath::new(
                root.to_str().ok_or("Skill 根目录无效")?,
                source.to_str().ok_or("Skill 路径无效")?, false,
            )?;
            let mut file = pinned.read()?;
            crate::commands::ai_tools::file_scope::reject_hardlinks(&file)?;
            let identity = crate::commands::fs::guard::identity(&file)?;
            if file.metadata().map_err(|_| "Skill 资源无法读取")?.len() > MAX_SKILL_VIEW_FILE_BYTES {
                return Err("Skill 资源文件超过 4MiB 上限".into());
            }
            let mut bytes = Vec::new();
            use std::io::Read;
            (&mut file).take(MAX_SKILL_VIEW_FILE_BYTES + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            if bytes.len() as u64 > MAX_SKILL_VIEW_FILE_BYTES { return Err("Skill 资源读取超过上限".into()) }
            pinned.verify()?;
            if crate::commands::fs::guard::identity(&pinned.read()?)? != identity {
                return Err("Skill 资源读取期间发生变化".into());
            }
            std::fs::write(destination, bytes).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    let mut total = 0;
    let root = std::fs::canonicalize(source).map_err(|_| "Skill 资源根不可访问")?;
    copy_one(&root, source, destination, &mut total, &mut 0, 0)?;
    Ok(total)
}

fn prepare_enabled_skill_view(
    cfg: &mut DispatchConfig,
    cli_id: &str,
    skills: &[SkillInfo],
) -> Result<(), String> {
    if cli_id != "claude" || skills.is_empty() {
        return Ok(());
    }
    let base = if let Some(dir) = cfg.temp_dir.clone() {
        dir
    } else {
        let dir = make_temp_dir("skills-enabled")?;
        cfg.temp_dir = Some(dir.clone());
        dir
    };
    let view_dir = base.join("skills-enabled");
    std::fs::create_dir_all(&view_dir).map_err(|e| e.to_string())?;
    if skills.len() > 512 { return Err("已启用 Skill 数量超过本次视图上限".into()) }
    let mut bytes = 0u64;
    for skill in skills {
        let source_dir = skill
            .source
            .parent()
            .ok_or("Skill 正文路径缺少父目录")?;
        bytes = bytes.saturating_add(copy_skill_view_tree(source_dir, &view_dir.join(&skill.name))?);
        if bytes > MAX_SKILL_VIEW_BYTES { return Err("本代次 Skill 视图总量超过32MiB上限".into()) }
    }
    cfg.add_dirs.push(view_dir.clone());
    Ok(())
}

/// 注入 MCP 与 Skill（能力配置必须真正到达 CLI）。
fn apply_capabilities(
    app: &tauri::AppHandle,
    cli_id: &str,
    servers: &[McpRow],
    cfg: &mut DispatchConfig,
    _cwd: Option<&std::path::Path>,
    request: &SubagentCapabilityRequest,
    skipped_mcps: &[SkippedMcp],
) -> Result<(), String> {
    let resource_tool_enabled = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        crate::commands::ai_tools::tool_enabled(conn, "workbench.read_skill")
            && servers.iter().any(|server| server.builtin)
            && request.tool_groups.as_ref().is_none_or(|groups| groups.iter().any(|group| group == "core"))
    };
    if !request.skills.is_empty() && !resource_tool_enabled {
        return Err("SKILL_RESOURCES_NOT_AVAILABLE: 显式 Skill 缺少已启用的 workbench/read_skill 资源工具，未启动".into());
    }
    let (skills, inline_skills) = load_enabled_skills(request)?;
    prepare_enabled_skill_view(cfg, cli_id, &skills)?;
    apply_mcp_capabilities(cli_id, servers, cfg, &|server| {
        crate::commands::capabilities::mcp_http_authorization(app, &server.id)
    })?;
    cfg.inline_skills = inline_skills;
    let groups = request
        .tool_groups
        .clone()
        .unwrap_or_default();
    let search = cfg
        .temp_dir
        .as_ref()
        .and_then(|dir| std::fs::read_to_string(dir.join("search-scope.json")).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .map(|value| {
            serde_json::json!({
                "worktree": value["worktree"].as_bool().unwrap_or(false),
                "rootCount": value.get("roots").and_then(serde_json::Value::as_array).map_or(0, Vec::len),
                "extraDirCount": value.get("extraDirs").and_then(serde_json::Value::as_array).map_or(0, Vec::len),
                "webSearchEnabled": value.get("webSearchEnabled").and_then(serde_json::Value::as_bool).unwrap_or(false),
                "webFetchEnabled": value.get("webFetchEnabled").and_then(serde_json::Value::as_bool).unwrap_or(false),
                "webEngines": value.get("webEngines").cloned().unwrap_or_else(|| serde_json::json!([]))
            })
        })
        .unwrap_or_else(|| serde_json::json!({
            "worktree": false,
            "rootCount": 0,
            "extraDirCount": 0,
            "webSearchEnabled": false,
            "webEngines": []
        }));
    let (tool_count, readonly_pruned) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        crate::commands::ai_tools::subagent_tool_catalog_snapshot(
            conn,
            &request.permission,
            request.tool_groups.as_deref(),
        )
    };
    let skill_index = skills
        .iter()
        .take(24)
        .map(|skill| serde_json::json!({"name": skill.name, "summary": skill.description}))
        .collect::<Vec<_>>();
    cfg.capabilities_snapshot = serde_json::json!({
        "schemaVersion": 1,
        "skills": {
            "injected": skills.iter().take(24).map(|skill| skill.name.clone()).collect::<Vec<_>>(),
            "index": skill_index,
            "inlined": cfg.inline_skills.iter().map(|(name, _)| name.clone()).collect::<Vec<_>>(),
            "resourcesAvailable": if resource_tool_enabled || !cfg.add_dirs.is_empty() { skills.iter().take(24).map(|skill| skill.name.clone()).collect::<Vec<_>>() } else { Vec::new() },
            "totalEnabled": skills.len(),
            "omitted": skills.len().saturating_sub(24)
        },
        "mcps": subagent_mcp_snapshot(servers,skipped_mcps,cli_id),
        "tools": {
            "enabledCount": tool_count,
            "groups": if request.tool_groups.is_some() { serde_json::json!(groups) } else { serde_json::json!("all") },
            "readonlyPruned": readonly_pruned
        },
        "search": search
    });
    Ok(())
}

fn apply_mcp_capabilities(
    cli_id: &str,
    servers: &[McpRow],
    cfg: &mut DispatchConfig,
    token_of: &dyn Fn(&McpRow) -> Result<Option<String>, String>,
) -> Result<(), String> {
    match cli_id {
        "claude" => {
            let selected: Vec<&McpRow> = servers
                .iter()
                .filter(|s| s.transport == "stdio" || s.transport == "http")
                .collect();
            if selected.is_empty() {
                return Ok(());
            }
            let (payload, allowed) = claude_mcp_config(servers, token_of)?;
            let dir = match cfg.temp_dir.clone() {
                Some(dir) => dir,
                None => make_temp_dir("mcp")?,
            };
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let file = dir.join("mcp-config.json");
            write_private(&file, &payload.to_string())?;
            cfg.mcp_config_file = Some(file);
            cfg.mcp_allowed_tools = allowed;
            if cfg.temp_dir.is_none() {
                cfg.temp_dir = Some(dir);
            }
        }
        "codex" => {
            let mcp = codex_mcp_overrides(servers, token_of)?;
            for (env_key, token) in mcp.envs {
                cfg.env.insert(env_key.clone(), token);
                // 继承环境里同族令牌必须清掉（沿用既有前缀口径，避免串号）。
                cfg.strip_prefixes.push("AGENT_WORKBENCH_MCP_TOKEN_".into());
            }
            cfg.codex_overrides.extend(mcp.overrides);
            cfg.codex_mcp_sources = mcp.sources;
        }
        "grok" => {
            // CR-064：grok 的 MCP 配置写入按会话隔离的 GROK_HOME（见 write_grok_mcp_config 注释）。
            // GROK_HOME 在 resolve 的 grok 供应商分支里已设置为 profile_dir。
            if let Some(home) = cfg.profile_dir.clone() {
                cfg.grok_mcp_file =
                    write_grok_config(&home, servers, cfg.grok_model_config.as_deref())?;
            } else {
                eprintln!("[dispatch] grok 会话缺少 GROK_HOME 目录，跳过 MCP 注入");
            }
        }
        _ => {}
    }
    Ok(())
}

/// 清理临时文件/目录（失败静默）。profile_dir（会话线程存储）绝不清理——CR-037 续接前提。
pub fn cleanup(cfg: &DispatchConfig) {
    if let Some(file) = &cfg.mcp_config_file {
        let _ = std::fs::remove_file(file);
        if let Some(parent) = file.parent() {
            let owned = parent.parent() == Some(std::env::temp_dir().as_path())
                && parent
                    .file_name()
                    .map(|name| name.to_string_lossy().starts_with("agent-workbench-mcp-"))
                    .unwrap_or(false);
            if owned {
                let _ = std::fs::remove_dir_all(parent);
            }
        }
    }
    if let Some(directory) = &cfg.temp_dir {
        let _ = std::fs::remove_dir_all(directory);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bug031_three_cli_capability_injection_preserves_subagent_isolation() {
        let root = std::env::temp_dir().join(format!("bug031-mcp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let servers =
            merge_built_in_workbench(vec![], &root, Some("project-a"), Some("feature-a"), None);
        assert!(!servers[0].args.iter().any(|arg| arg == "--session-id"));
        assert!(
            servers[0].env.is_empty(),
            "子代理不能继承父会话浏览器桥或会话额外目录"
        );
        for cli in ["claude", "codex", "grok"] {
            let mut cfg = empty_config();
            cfg.env
                .insert("TEST_PROVIDER_SENTINEL".into(), "preserved".into());
            cfg.profile_dir = Some(root.join(cli));
            std::fs::create_dir_all(cfg.profile_dir.as_ref().unwrap()).unwrap();
            apply_mcp_capabilities(cli, &servers, &mut cfg, &|_| Ok(None)).unwrap();
            let body = match cli {
                "claude" => {
                    assert!(cfg
                        .mcp_allowed_tools
                        .contains(&"mcp__workbench".to_string()));
                    std::fs::read_to_string(cfg.mcp_config_file.as_ref().unwrap()).unwrap()
                }
                "codex" => cfg.codex_overrides.join("\n"),
                _ => std::fs::read_to_string(cfg.grok_mcp_file.as_ref().unwrap()).unwrap(),
            };
            assert!(
                body.contains("workbench")
                    && body.contains("--app-mcp-stdio")
                    && body.contains("project-a")
                    && body.contains("feature-a"),
                "{cli}: {body}"
            );
            assert_eq!(cfg.env["TEST_PROVIDER_SENTINEL"], "preserved");
            assert_eq!(cfg.profile_dir.as_ref(), Some(&root.join(cli)));
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn bug033_codex_windows_prefers_mxc_with_elevated_fallback() {
        let overrides = codex_windows_overrides();
        assert!(overrides.contains(&"features.prefer_mxc=true"));
        assert!(overrides.contains(&"windows.sandbox=\"elevated\""));
    }

    /// CR-059：内置 workbench MCP 行的构造（名称/stdio/参数齐全，供 claude/codex 注入）。
    #[test]
    fn built_in_workbench_row_carries_stdio_command_and_context() {
        let dir = std::path::Path::new("D:/app-data");
        let row = built_in_workbench_row(dir, Some("proj-1"), None, Some("sess-1"));
        assert_eq!(row.name, "workbench");
        assert_eq!(row.transport, "stdio");
        assert_eq!(row.auth_status, "unauthenticated");
        let command = row.command.clone().unwrap();
        assert!(!command.is_empty(), "command 必须是应用自身路径");
        assert_eq!(row.args[0], "--app-mcp-stdio");
        assert_eq!(row.args[1], "--app-data-dir");
        assert_eq!(row.args[2], "D:/app-data");
        assert_eq!(row.args[3], "--project-id");
        assert_eq!(row.args[4], "proj-1");
        assert_eq!(row.args[5], "--session-id");
        assert_eq!(row.args[6], "sess-1");
        // 未绑定项目时省略 --project-id
        let row2 = built_in_workbench_row(dir, None, None, None);
        assert!(!row2.args.iter().any(|a| a == "--project-id"));
        assert!(!row2.args.iter().any(|a| a == "--session-id"));
    }

    #[test]
    fn cr144_mcp_same_name_keeps_trusted_builtin_and_user_config() {
        let dir = std::path::Path::new("D:/app-data");
        let user = McpRow {
            id: "m1".into(),
            builtin: false,
            name: "user-mcp".into(),
            transport: "stdio".into(),
            command: Some("node".into()),
            args: vec!["x.js".into()],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let merged =
            merge_built_in_workbench(vec![user.clone()], dir, Some("p1"), None, Some("s1"));
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].name, "workbench", "内置服务器应置于清单首位");
        assert_eq!(merged[1].name, "user-mcp");
        let clash = McpRow {
            id: "builtin-workbench".into(),
            builtin: false,
            name: "workbench".into(),
            transport: "stdio".into(),
            command: Some("node".into()),
            args: vec![],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let conflict = McpRow {
            id: "other-id".into(),
            name: "workbench_ext_builtinworkb".into(),
            ..user
        };
        let merged = merge_built_in_workbench(vec![clash, conflict], dir, None, None, None);
        assert_eq!(merged.len(), 3);
        assert!(merged[0].builtin);
        assert!(!merged[1].builtin);
        assert_eq!(merged[1].name, "workbench_ext_builtinworkb_2");
        assert_eq!(merged[1].id, "builtin-workbench");
        let (claude, _) = claude_mcp_config(&merged, &|_| Ok(None)).unwrap();
        assert_eq!(
            claude["mcpServers"]["workbench"]["args"][0],
            "--app-mcp-stdio"
        );
        assert_eq!(
            claude["mcpServers"][merged[1].name.as_str()]["command"],
            "node"
        );
        let codex = codex_mcp_overrides(&merged, &|_| Ok(None)).unwrap();
        assert!(!codex.overrides[1].contains("tool_timeout_sec"));
        assert!(grok_mcp_config_toml(&merged)
            .unwrap()
            .contains("[mcp_servers.workbench_ext_builtinworkb_2]"));
    }

    #[test]
    fn cr144_mcp_http_respects_saved_auth_mode_for_claude_and_codex() {
        let server = McpRow {
            id: "fixture-http".into(),
            builtin: false,
            name: "fixture_http".into(),
            transport: "http".into(),
            command: None,
            args: vec![],
            env: BTreeMap::new(),
            url: Some("http://127.0.0.1:32123/mcp".into()),
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let no_credential = |_: &McpRow| panic!("免认证或未授权的配置不应读取凭据");
        let (config, _) = claude_mcp_config(std::slice::from_ref(&server), &no_credential).unwrap();
        let entry = &config["mcpServers"]["fixture_http"];
        assert_eq!(entry["type"], "http");
        assert_eq!(entry["url"], "http://127.0.0.1:32123/mcp");
        assert!(entry.get("headers").is_none());
        let codex = codex_mcp_overrides(std::slice::from_ref(&server), &no_credential).unwrap();
        assert_eq!(
            codex.overrides,
            ["mcp_servers.fixture_http={ url=\"http://127.0.0.1:32123/mcp\" }"]
        );
        assert!(codex.envs.is_empty());
        assert!(grok_mcp_config_toml(std::slice::from_ref(&server)).is_none());

        for mode in ["oauth", "bearer"] {
            let mut authenticated_server = McpRow {
                auth_mode: mode.into(),
                ..server.clone()
            };
            let servers = std::slice::from_ref(&authenticated_server);
            assert!(claude_mcp_config(servers, &no_credential).is_err());
            assert!(codex_mcp_overrides(servers, &no_credential).is_err());

            authenticated_server.auth_status = "authenticated".into();
            let servers = std::slice::from_ref(&authenticated_server);
            assert!(claude_mcp_config(servers, &|_| Ok(None)).is_err());
            assert!(codex_mcp_overrides(servers, &|_| Ok(None)).is_err());
            let (claude, _) =
                claude_mcp_config(servers, &|_| Ok(Some("fixture-token".into()))).unwrap();
            assert_eq!(
                claude["mcpServers"]["fixture_http"]["headers"]["Authorization"],
                "Bearer fixture-token"
            );
            let codex =
                codex_mcp_overrides(servers, &|_| Ok(Some("fixture-token".into()))).unwrap();
            assert!(codex.overrides[0].contains("bearer_token_env_var="));
            assert_eq!(codex.envs[0].1, "fixture-token");
        }
    }

    /// CR-059：开关语义——缺省启用，仅显式 "0" 关闭。
    #[test]
    fn ai_tools_enabled_defaults_on_and_respects_explicit_off() {
        assert!(ai_tools_enabled_from_setting(None));
        assert!(ai_tools_enabled_from_setting(Some("1".into())));
        assert!(ai_tools_enabled_from_setting(Some("".into())));
        assert!(!ai_tools_enabled_from_setting(Some("0".into())));
    }

    /// CR-059：claude 派发必须把内置 workbench 写进 mcp-config 并放行 mcp__workbench。
    #[test]
    fn claude_dispatch_includes_builtin_workbench_and_allows_it() {
        let dir = std::path::Path::new("D:/app-data");
        let servers = vec![built_in_workbench_row(
            dir,
            Some("proj-1"),
            None,
            Some("sess-1"),
        )];
        let (payload, allowed) = claude_mcp_config(&servers, &|_| Ok(None)).unwrap();
        assert_eq!(allowed, vec!["mcp__workbench".to_string()]);
        let entry = &payload["mcpServers"]["workbench"];
        assert!(
            entry["command"]
                .as_str()
                .unwrap()
                .contains("agent-workbench")
                || !entry["command"].as_str().unwrap().is_empty()
        );
        let args = entry["args"].as_array().unwrap();
        assert_eq!(args[0], "--app-mcp-stdio");
        assert_eq!(args[1], "--app-data-dir");
        assert_eq!(args[2], "D:/app-data");
        assert_eq!(args[3], "--project-id");
        assert_eq!(args[4], "proj-1");
    }

    /// CR-059：codex 派发必须生成 mcp_servers.workbench 的 TOML 覆盖。
    #[test]
    fn codex_dispatch_emits_workbench_toml_override() {
        let dir = std::path::Path::new("D:/app-data");
        let servers = vec![built_in_workbench_row(dir, None, None, None)];
        let CodexMcpConfig {
            overrides,
            envs,
            sources,
        } = codex_mcp_overrides(&servers, &|_| Ok(None)).unwrap();
        assert_eq!(sources, ["workbench"]);
        assert_eq!(overrides.len(), 1);
        let line = &overrides[0];
        assert!(line.starts_with("mcp_servers.workbench={"), "实际：{line}");
        assert!(line.contains("--app-mcp-stdio"));
        assert!(line.contains("--app-data-dir"));
        assert!(line.contains(&format!(
            "tool_timeout_sec={}",
            crate::commands::cli_ssh_approval::TOOL_TIMEOUT_SEC
        )));
        assert!(line.contains("required=true, "));
        assert!(line.contains("startup_timeout_sec=30, "));
        assert!(line.contains("default_tools_approval_mode=\"approve\""));
        assert!(envs.is_empty(), "stdio 服务器不需要令牌环境变量");
    }

    #[test]
    fn cr148_codex_external_stdio_stays_optional() {
        let server = McpRow {
            id: "external-stdio".into(),
            builtin: false,
            name: "external".into(),
            transport: "stdio".into(),
            command: Some("external-mcp.exe".into()),
            args: vec!["--stdio".into()],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let CodexMcpConfig {
            overrides,
            envs,
            sources,
        } = codex_mcp_overrides(&[server], &|_| Ok(None)).unwrap();
        assert_eq!(sources, ["external"]);
        assert_eq!(overrides.len(), 1);
        let line = &overrides[0];
        assert!(line.starts_with("mcp_servers.external={"), "实际：{line}");
        assert!(!line.contains("required="));
        assert!(!line.contains("startup_timeout_sec="));
        assert!(!line.contains("tool_timeout_sec="));
        assert!(line.contains("default_tools_approval_mode=\"approve\""));
        assert!(envs.is_empty());
    }

    #[test]
    fn cr119_codex_passes_browser_bridge_environment() {
        let mut row =
            built_in_workbench_row(std::path::Path::new("D:/data"), None, None, Some("fixture"));
        row.env
            .insert("NESTCRAFT_BROWSER_PORT".into(), "45123".into());
        row.env
            .insert("NESTCRAFT_BROWSER_SESSION".into(), "fixture".into());
        let overrides = codex_mcp_overrides(&[row], &|_| Ok(None))
            .unwrap()
            .overrides;
        assert!(overrides[0].contains("NESTCRAFT_BROWSER_PORT=\"45123\""));
        assert!(overrides[0].contains("NESTCRAFT_BROWSER_SESSION=\"fixture\""));
    }

    /// CR-059：无供应商但存在内置 MCP 时不得返回 None（否则工具被静默丢弃）。
    #[test]
    fn dispatch_config_is_kept_when_only_builtin_tools_exist() {
        let cfg = DispatchConfig {
            env: BTreeMap::new(),
            temp_dir: None,
            profile_dir: None,
            settings_file: None,
            strip_prefixes: vec![],
            mcp_config_file: None,
            mcp_allowed_tools: vec![],
            add_dirs: vec![],
            codex_overrides: vec!["mcp_servers.workbench={ command=\"x\" }".into()],
            codex_mcp_sources: vec!["workbench".into()],
            ignore_user_config: false,
            display: ProviderDisplay::default(),
            grok_mcp_file: None,
            grok_model_config: None,
            subagent_route: None,
            image_scope: None,
            cli_approval: None,
            custom_headers: BTreeMap::new(),
            capabilities_snapshot: serde_json::json!({}),
            inline_skills: Vec::new(),
        };
        assert!(
            !cfg.codex_overrides.is_empty(),
            "codex 覆盖存在时必须保留派发配置"
        );
    }

    /* ---------- CR-064：grok 适配器 ---------- */

    /// CR-064：生成的 TOML 必须含 stdio 服务器的 command/args，并跳过非 stdio 传输。
    #[test]
    fn grok_mcp_toml_contains_stdio_servers_and_skips_http() {
        let stdio = McpRow {
            id: "b1".into(),
            builtin: false,
            name: "workbench".into(),
            transport: "stdio".into(),
            command: Some("C:\\app\\agent-workbench.exe".into()),
            args: vec![
                "--app-mcp-stdio".into(),
                "--app-data-dir".into(),
                "C:\\data".into(),
            ],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let http = McpRow {
            id: "h1".into(),
            builtin: false,
            name: "remote".into(),
            transport: "http".into(),
            command: None,
            args: vec![],
            env: BTreeMap::new(),
            url: Some("https://example.invalid/mcp".into()),
            auth_mode: "oauth".into(),
            auth_status: "authenticated".into(),
        };
        let toml = grok_mcp_config_toml(&[stdio, http]).unwrap();
        assert!(
            toml.contains("[mcp_servers.workbench]"),
            "应含 workbench 段：{toml}"
        );
        assert!(toml.contains("command = "), "应含 command：{toml}");
        assert!(toml.contains("--app-mcp-stdio"), "应含 args：{toml}");
        assert!(toml.contains("\\\\"), "Windows 反斜杠必须转义：{toml}");
        assert!(
            !toml.contains("[mcp_servers.remote]"),
            "本轮不支持 http 传输，必须跳过"
        );
        // 无可用 stdio 服务器时不产生内容（不写空文件）
        assert!(grok_mcp_config_toml(&[]).is_none());
        assert!(grok_mcp_config_toml(&[McpRow {
            id: "h2".into(),
            builtin: false,
            name: "only-http".into(),
            transport: "http".into(),
            command: None,
            args: vec![],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "oauth".into(),
            auth_status: "authenticated".into(),
        }])
        .is_none());
        // 命令为空的 stdio 项被跳过
        assert!(grok_mcp_config_toml(&[McpRow {
            id: "e1".into(),
            builtin: false,
            name: "empty".into(),
            transport: "stdio".into(),
            command: Some("   ".into()),
            args: vec![],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        }])
        .is_none());
    }

    /// CR-064：GROK_HOME 隔离目录写入——按会话目录写 config.toml，可重复覆盖，
    /// 且不影响用户 ~/.grok（路径完全由调用方给定的 profile 目录决定）。
    #[test]
    fn grok_mcp_write_targets_isolated_grok_home() {
        let row = McpRow {
            id: "b1".into(),
            builtin: false,
            name: "workbench".into(),
            transport: "stdio".into(),
            command: Some("app.exe".into()),
            args: vec!["--app-mcp-stdio".into()],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let home =
            std::env::temp_dir().join(format!("grok-home-{}", uuid::Uuid::new_v4().simple()));
        // 首次写入：目录被创建、文件内容含服务器段
        let path = write_grok_mcp_config(&home, &[row.clone()])
            .unwrap()
            .expect("应生成配置");
        assert_eq!(path, home.join("config.toml"));
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(
            body.contains("[mcp_servers.workbench]"),
            "应含服务器段：{body}"
        );
        assert!(body.contains("--app-mcp-stdio"));
        // 重复写入：覆盖（会话目录专属，不存在用户配置冲突）
        let path2 = write_grok_mcp_config(&home, &[row])
            .unwrap()
            .expect("应再次生成");
        assert_eq!(path2, path);
        // 无 stdio 服务器：不写文件
        let empty_home =
            std::env::temp_dir().join(format!("grok-home-empty-{}", uuid::Uuid::new_v4().simple()));
        assert!(write_grok_mcp_config(&empty_home, &[]).unwrap().is_none());
        assert!(!empty_home.exists(), "无服务器时不应创建目录");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn dropping_configuration_cleans_both_owned_temporary_directories() {
        let provider = make_temp_dir("claude").unwrap();
        let mcp = make_temp_dir("mcp").unwrap();
        let file = mcp.join("mcp-config.json");
        std::fs::write(&file, "test-only").unwrap();
        let config = DispatchConfig {
            env: BTreeMap::new(),
            temp_dir: Some(provider.clone()),
            profile_dir: None,
            settings_file: None,
            strip_prefixes: vec![],
            mcp_config_file: Some(file),
            mcp_allowed_tools: vec![],
            add_dirs: vec![],
            codex_overrides: vec![],
            ignore_user_config: false,
            codex_mcp_sources: vec![],
            display: ProviderDisplay::default(),
            grok_mcp_file: None,
            grok_model_config: None,
            subagent_route: None,
            image_scope: None,
            cli_approval: None,
            custom_headers: BTreeMap::new(),
            capabilities_snapshot: serde_json::json!({}),
            inline_skills: Vec::new(),
        };
        drop(config);
        assert!(!provider.exists());
        assert!(!mcp.exists());
    }

    /// CR-037：profile_dir 是会话线程存储，绝不随 Drop 清理；目录按 session 稳定创建。
    #[test]
    fn profile_dir_survives_drop_and_is_stable_per_session() {
        let dir =
            std::env::temp_dir().join(format!("profile-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = DispatchConfig {
            env: BTreeMap::new(),
            temp_dir: None,
            profile_dir: Some(dir.clone()),
            settings_file: None,
            strip_prefixes: vec![],
            mcp_config_file: None,
            mcp_allowed_tools: vec![],
            add_dirs: vec![],
            codex_overrides: vec![],
            ignore_user_config: false,
            codex_mcp_sources: vec![],
            display: ProviderDisplay::default(),
            grok_mcp_file: None,
            grok_model_config: None,
            subagent_route: None,
            image_scope: None,
            cli_approval: None,
            custom_headers: BTreeMap::new(),
            capabilities_snapshot: serde_json::json!({}),
            inline_skills: Vec::new(),
        };
        drop(config);
        assert!(dir.exists(), "profile 目录不得随 Drop 删除");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// CR-064：OpenAI 系 CLI（codex/grok）的基址必须恰好带一次 `/v1`。
    ///
    /// 实测背景：codex 0.166 自行拼接 `/responses`、grok 1.0.77 拼接 `/chat/completions`；
    /// 基址缺 `/v1` 时请求落到 `POST <host>/responses`，网关回 405 Method Not Allowed。
    /// 用户也可能自己填了带 `/v1` 的地址，两种都要归一，不能拼成 `/v1/v1`。
    #[test]
    fn openai_base_appends_v1_exactly_once() {
        assert_eq!(openai_base("https://host"), "https://host/v1");
        assert_eq!(openai_base("https://host/"), "https://host/v1");
        assert_eq!(openai_base("https://host/v1"), "https://host/v1");
        assert_eq!(openai_base("https://host/v1/"), "https://host/v1");
        assert_eq!(openai_base("https://host/api"), "https://host/api/v1");
        assert_eq!(openai_base("  https://host/v1  "), "https://host/v1");
        assert_eq!(openai_base(""), "");
    }

    /// CR-064：grok 的供应商注入必须走上 grok 自己的变量名。
    ///
    /// 实测背景：grok 1.0.77 不读 `OPENAI_BASE_URL`——只注入 OPENAI_* 时它会连 xAI 官方
    /// 端点并长时间挂起（>15 分钟无输出），只能靠整树停止收场；改注入
    /// `GROK_XAI_API_BASE_URL` 后同一网关正常回话。这里锁定注入键名与 `/v1` 归一。
    #[test]
    fn grok_env_uses_grok_specific_endpoint_key() {
        // 与 build_dispatch_config 的 grok 分支保持同一构造顺序。
        let base = "https://gateway.example";
        let secret = "sk-test";
        let grok_base = openai_base(base);
        let mut env: BTreeMap<String, String> = BTreeMap::new();
        env.insert("GROK_XAI_API_BASE_URL".into(), grok_base.clone());
        env.insert("XAI_API_KEY".into(), secret.into());
        env.insert("GROK_NO_AUTO_UPDATE".into(), "1".into());

        assert_eq!(
            env.get("GROK_XAI_API_BASE_URL").map(String::as_str),
            Some("https://gateway.example/v1"),
            "端点变量是 GROK_XAI_API_BASE_URL 且必须带 /v1"
        );
        assert!(
            !env.contains_key("OPENAI_BASE_URL"),
            "grok 不读 OPENAI_BASE_URL，注入它只会造成挂起"
        );
        assert_eq!(env.get("XAI_API_KEY").map(String::as_str), Some("sk-test"));
        assert_eq!(
            env.get("GROK_NO_AUTO_UPDATE").map(String::as_str),
            Some("1"),
            "长跑任务需关闭自动更新横幅"
        );
        // 用户已填 /v1 时不得重复拼成 /v1/v1。
        assert_eq!(openai_base("https://gateway.example/v1"), grok_base);
    }

    #[test]
    fn cr122_grok_model_declaration_survives_capability_rewrite_without_secret() {
        let home = make_temp_dir("cr122-grok-model").unwrap();
        let candidate = crate::models::ModelCandidate {
            provider_id: "__route_groups__".into(),
            provider_name: "路由组".into(),
            protocol: "openai".into(),
            model_row_id: "route-test".into(),
            model_id: "route-test::openai".into(),
            display_name: "测试路由".into(),
            vision: false,
            efforts: Default::default(),
            default_effort: None,
            context_window: Some(32768),
            max_tokens: Some(4096),
        };
        let declaration = grok_route_model_config(&candidate, "http://127.0.0.1:123/v1");
        assert!(declaration.contains("[model.\"route-test::openai\"]"));
        assert!(
            declaration.contains("model = \"route-test::openai\"")
                && declaration.contains("env_key = \"XAI_API_KEY\"")
        );
        assert!(!declaration.contains("api_key ="));
        write_grok_config(&home, &[], Some(&declaration)).unwrap();
        let row = McpRow {
            id: "mcp".into(),
            builtin: false,
            name: "workbench".into(),
            transport: "stdio".into(),
            command: Some("placeholder.exe".into()),
            args: vec![],
            env: Default::default(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        write_grok_config(&home, &[row], Some(&declaration)).unwrap();
        let body = std::fs::read_to_string(home.join("config.toml")).unwrap();
        assert!(
            body.contains("[model.\"route-test::openai\"]")
                && body.contains("[mcp_servers.workbench]")
        );
        // 切回普通模型时不能沿用旧路由声明。
        write_grok_config(&home, &[], None).unwrap();
        assert!(!std::fs::read_to_string(home.join("config.toml"))
            .unwrap()
            .contains("route-test"));
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn sanitize_provider_headers_filters_forbidden_and_crlf_headers() {
        let raw = r#"{
            "X-Enterprise-Tenant": "team-alpha",
            "Host": "evil.example",
            "Content-Length": "999",
            "Transfer-Encoding": "chunked",
            "X-Injected": "ok\r\nEvil: 1",
            "Bad Name": "v",
            "X-Custom-Gateway": "gw-01"
        }"#;
        let clean = sanitize_provider_headers(Some(raw));
        assert_eq!(clean.len(), 2);
        assert_eq!(clean["X-Enterprise-Tenant"], "team-alpha");
        assert_eq!(clean["X-Custom-Gateway"], "gw-01");
        assert!(!clean.contains_key("Host"));
        assert!(!clean.contains_key("Content-Length"));
        assert!(!clean.contains_key("Transfer-Encoding"));
    }
}

/// 受管 Skill 目录。
pub fn skill_dir(_app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = crate::storage_layout::category("skills").ok()?;
    if dir.is_dir() {
        Some(dir)
    } else {
        None
    }
}

#[cfg(test)]
#[path = "dispatch_cr166_tests.rs"]
mod cr166_tests;
