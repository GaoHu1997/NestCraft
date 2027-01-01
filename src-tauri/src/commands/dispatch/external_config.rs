//! CR-139 / STORY-175：外部 CLI 的受管模型与原生认证配置。
use crate::commands::executor_capabilities::{self, ProviderSelection};
use crate::commands::model_route::ModelApi;
use serde_json::json;
use std::collections::BTreeMap;
use std::fmt;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::Url;

const STAGING: &str = "provider-config.pending";
const PUBLISHED: &str = "provider-config.json";
const NO_PLATFORM_TOOLS: &str = "mcp__nestcraft_disabled__*";

/// 包11持有本对象直到子进程退出。字段含执行环境，禁止 Debug/Serialize 和原样日志。
pub(crate) struct ExternalProviderConfig {
    pub env: BTreeMap<String, String>,
    pub args: Vec<String>,
    pub expected_model: String,
    pub expected_effort: Option<String>,
    pub expected_mode: Option<String>,
    pub profile_dir: PathBuf,
    pub configuration_fingerprint: String,
    pub strip_prefixes: Vec<String>,
    _document: Option<ManagedProviderDocument>,
    _kimi_config: Option<KimiConfigLease>,
}

const KEY_ENV: &str = "NESTCRAFT_PROVIDER_KEY";

/// 只来自平台启用与授权的MCP；含短期令牌，不可Debug/Serialize。
pub(crate) struct PlatformToolsConfig {
    pub mcp_servers: Vec<serde_json::Value>,
    pub allowed_patterns: Vec<String>,
    pub fingerprint: String,
    bridge: Option<crate::commands::cli_ssh_approval::CliApprovalBridge>,
    _image_scope: Option<crate::commands::image_artifacts::ChildScopeLease>,
}

impl PlatformToolsConfig {
    pub(crate) fn activate(&self) {
        if let Some(bridge) = &self.bridge {
            bridge.activate();
        }
    }
    pub(crate) async fn finish(&self) {
        if let Some(bridge) = &self.bridge {
            bridge.finish().await;
        }
    }
}

pub(crate) fn prepare_platform_tools(
    app: &tauri::AppHandle,
    session_id: &str,
    project_id: Option<&str>,
    permission: Option<&str>,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    abort: tokio::sync::watch::Receiver<bool>,
    dsh_broker: bool,
) -> Result<PlatformToolsConfig, String> {
    let root = crate::storage_layout::root()?;
    let mut rows = super::enabled_mcp_servers()?;
    let mut bridge = None;
    let broker_feature = if dsh_broker {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("会话数据库不可用")?;
        let (project, feature): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT projectId,featureId FROM session WHERE id=?1",
                [session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| "DSH MCP broker 会话范围不可读取")?;
        if project.as_deref() != project_id {
            return Err("DSH MCP broker 会话项目不匹配，未发布工具".into());
        }
        feature
    } else {
        None
    };
    if let Some((dir, project, feature)) =
        super::built_in_workbench_config(app, project_id, broker_feature.as_deref())?
    {
        rows = super::merge_built_in_workbench(
            rows,
            &dir,
            project.as_deref(),
            feature.as_deref(),
            Some(session_id),
        );
        let turn =
            crate::commands::chat::browser_turn(session_id).ok_or("平台工具缺少活跃会话轮次")?;
        let context = crate::commands::ai_tools::ToolContext {
            project_id: project_id.map(str::to_owned),
            data_dir: root,
            execution_feature_id: feature.clone(),
            session_id: Some(session_id.to_owned()),
        };
        let (parent, catalog) = {
            let guard = crate::db::conn()?;
            let conn = guard.as_ref().ok_or("会话数据库不可用")?;
            (
                crate::commands::platform_agent::ParentPermissionSnapshot::capture(
                    conn, session_id, permission,
                )?,
                if dsh_broker {
                    super::mcp_broker::snapshot(conn)?
                } else {
                    Vec::new()
                },
            )
        };
        let wire_catalog = super::mcp_broker::wire_catalog(&catalog)?;
        let authority =
            crate::commands::cli_ssh_approval::CliApprovalBridge::start_with_parent_and_mcp_app(
                context,
                &turn,
                &parent,
                None,
                channel.clone(),
                abort,
                None,
                dsh_broker.then(|| (app.clone(), catalog)),
            )?;
        if let Some(workbench) = rows.iter_mut().find(|row| row.builtin) {
            workbench.env.extend(authority.environment());
            if dsh_broker {
                workbench.env.insert("DSH_MCP_BROKER".into(), "1".into());
                workbench
                    .env
                    .insert("DSH_MCP_BROKER_TOOLS".into(), wire_catalog);
            }
        }
        bridge = Some(authority);
    }
    if dsh_broker {
        // DSH must never receive raw user stdio commands, environment secrets, HTTP URLs or tokens.
        rows.retain(|row| row.builtin);
    }
    let (mcp_servers, allowed_patterns, fingerprint) =
        platform_tool_projection(&rows, &|server| {
            crate::commands::capabilities::mcp_http_authorization(app, &server.id)
        })?;
    Ok(PlatformToolsConfig {
        mcp_servers,
        allowed_patterns,
        fingerprint,
        bridge,
        _image_scope: None,
    })
}

/// 平台子代理（含 ACP 新执行器）使用的工具投影：与旧 CLI 子代理同源的
/// child scope 与父轮审批桥，不能用普通会话的父授权代替。
pub(crate) fn prepare_subagent_platform_tools(
    app: &tauri::AppHandle,
    ctx: &crate::commands::ai_tools::ToolContext,
    parent_session_id: &str,
    parent_turn_id: &str,
    parent: &crate::commands::platform_agent::ParentPermissionSnapshot,
    run: &crate::commands::subagent::AgentRun,
    generation: u64,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    cancel: &tokio::sync::watch::Receiver<bool>,
) -> Result<PlatformToolsConfig, String> {
    let mut rows = super::enabled_mcp_servers()?;
    {
        let token_of = |server: &super::McpRow| -> Result<Option<String>, String> {
            crate::commands::capabilities::mcp_http_authorization(app, &server.id)
        };
        rows.retain(|server| super::subagent_mcp_server_usable(&run.cli, server, &token_of));
    }
    if let Some((dir, project, feature)) = super::built_in_workbench_config(
        app,
        ctx.project_id.as_deref(),
        ctx.execution_feature_id.as_deref(),
    )? {
        if ctx.data_dir != dir {
            return Err("子智能体工具的数据目录与宿主不同，未启动工具".into());
        }
        rows = super::merge_built_in_workbench(
            rows,
            &dir,
            project.as_deref(),
            feature.as_deref(),
            None,
        );
    }
    let mut bridge = None;
    let mut image_scope = None;
    if let Some(workbench) = rows.iter_mut().find(|server| server.builtin) {
        let project_id = ctx
            .project_id
            .as_deref()
            .ok_or("子智能体产物能力缺少项目身份")?;
        workbench.args.push("--require-child-scope".into());
        let scope = crate::commands::image_artifacts::issue_child_scope(
            &ctx.data_dir,
            parent_session_id,
            parent_turn_id,
            &run.agent_id,
            generation,
            project_id,
            ctx.execution_feature_id.as_deref(),
            &run.permission,
            &run.cli,
            parent,
        )?;
        scope.bind_cancel(cancel.clone())?;
        let scope_token = scope.token().to_owned();
        workbench.env.extend(scope.environment());
        let context = crate::commands::ai_tools::ToolContext {
            project_id: Some(project_id.to_owned()),
            data_dir: ctx.data_dir.clone(),
            execution_feature_id: ctx.execution_feature_id.clone(),
            session_id: Some(parent_session_id.to_owned()),
        };
        let approval = crate::commands::cli_ssh_approval::CliApprovalBridge::start_with_parent(
            context,
            parent_turn_id,
            parent,
            Some((
                run.agent_id.as_str(),
                generation,
                run.cli.as_str(),
                run.permission.as_str(),
            )),
            channel.clone(),
            cancel.clone(),
            Some(&scope_token),
        )?;
        workbench.env.extend(approval.environment());
        bridge = Some(approval);
        image_scope = Some(scope);
    }
    let (mcp_servers, allowed_patterns, fingerprint) =
        platform_tool_projection(&rows, &|server| {
            crate::commands::capabilities::mcp_http_authorization(app, &server.id)
        })?;
    Ok(PlatformToolsConfig {
        mcp_servers,
        allowed_patterns,
        fingerprint,
        bridge,
        _image_scope: image_scope,
    })
}

fn platform_tool_projection(
    rows: &[super::McpRow],
    token_of: &dyn Fn(&super::McpRow) -> Result<Option<String>, String>,
) -> Result<(Vec<serde_json::Value>, Vec<String>, String), String> {
    use sha2::{Digest, Sha256};
    let mut servers = Vec::new();
    let mut patterns = Vec::new();
    let mut identities = Vec::new();
    let mut names = std::collections::BTreeSet::new();
    for row in rows {
        // Kimi 折叠连续下划线并把完整工具名限制为 64 字符。拒绝会截断前缀、
        // 发生归一化碰撞或冒充无工具哨兵的名字。
        if row.name.is_empty()
            || row.name.len() > 48
            || row.name.contains("__")
            || row.name.eq_ignore_ascii_case("nestcraft_disabled")
            || !row
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
            || !names.insert(row.name.to_ascii_lowercase())
        {
            return Err("平台MCP名称无效或重复".into());
        }
        // 同一个平台服务器使用稳定的私有工具前缀，避免 MiMo 的 `<server>_`
        // 通配许可恰好命中 `read_image` 等内置工具。
        let alias = format!("nc-{}", row.name);
        let server = match row.transport.as_str() {
            "stdio" => {
                let command = row
                    .command
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .ok_or("平台MCP缺少启动入口")?;
                let resolved = crate::util::resolve_command(command);
                if !Path::new(&resolved).is_absolute() {
                    return Err("平台MCP入口无法解析为绝对路径".into());
                }
                let resolved = native_path(Path::new(&resolved)).map_err(|e| e.to_string())?;
                json!({"name":alias,"command":resolved,"args":row.args,"env":row.env.iter().map(|(name,value)| json!({"name":name,"value":value})).collect::<Vec<_>>()})
            }
            "http" | "sse" => {
                let url = row.url.as_deref().ok_or("平台MCP缺少URL")?;
                validate_provider_target("platform-mcp", "tools", url)
                    .map_err(|_| "平台MCP URL无效")?;
                let token = super::http_mcp_token(row, token_of)?;
                let headers = token
                    .map(|token| {
                        vec![json!({"name":"Authorization","value":format!("Bearer {token}")})]
                    })
                    .unwrap_or_default();
                json!({"type":row.transport,"name":alias,"url":url,"headers":headers})
            }
            _ => return Err("平台MCP传输尚不受支持".into()),
        };
        let stable_env = row
            .env
            .iter()
            .filter(|(key, _)| {
                use crate::commands::cli_ssh_approval::{TOKEN_ENV, URL_ENV};
                !row.builtin
                    || !matches!(
                        key.as_str(),
                        TOKEN_ENV
                            | URL_ENV
                            | "NESTCRAFT_BROWSER_PORT"
                            | "NESTCRAFT_BROWSER_TOKEN"
                            | "NESTCRAFT_BROWSER_SESSION"
                    )
            })
            .collect::<BTreeMap<_, _>>();
        identities.push(json!({"id":row.id,"name":alias,"transport":row.transport,"command":server.get("command"),"args":row.args,"env":stable_env,"url":row.url,"authMode":row.auth_mode,"authStatus":row.auth_status}));
        patterns.push(format!("mcp__{alias}__*"));
        servers.push(server);
    }
    if patterns.is_empty() {
        patterns.push(NO_PLATFORM_TOOLS.into());
    }
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&identities).map_err(|_| "平台工具指纹失败")?)
    );
    Ok((servers, patterns, fingerprint))
}

pub(crate) fn project_single_user_mcp(
    row: &super::McpRow,
    token_of: &dyn Fn(&super::McpRow) -> Result<Option<String>, String>,
) -> Result<(Vec<serde_json::Value>, Vec<String>, String), String> {
    platform_tool_projection(std::slice::from_ref(row), token_of)
}

fn safe_external_custom_headers(selection: &ProviderSelection) -> BTreeMap<String, String> {
    if selection.route_candidate.is_some() {
        return BTreeMap::new();
    }
    let raw = super::load_provider_custom_headers(&selection.provider_id);
    super::sanitize_non_auth_headers(&raw)
        .into_iter()
        .filter(|(k, v)| {
            !k.contains("{env:")
                && !k.contains("{file:")
                && !v.contains("{env:")
                && !v.contains("{file:")
        })
        .collect()
}

pub(crate) fn prepare_provider(
    selection: &ProviderSelection,
    data_root: &Path,
    session_id: &str,
    permission: Option<&str>,
    app: Option<&tauri::AppHandle>,
) -> Result<ExternalProviderConfig, String> {
    prepare_provider_with_tools(
        selection,
        data_root,
        session_id,
        permission,
        app,
        &[NO_PLATFORM_TOOLS.into()],
    )
}

pub(crate) fn prepare_provider_with_tools(
    selection: &ProviderSelection,
    data_root: &Path,
    session_id: &str,
    permission: Option<&str>,
    app: Option<&tauri::AppHandle>,
    allowed_patterns: &[String],
) -> Result<ExternalProviderConfig, String> {
    prepare_provider_with_endpoint(
        selection,
        data_root,
        session_id,
        permission,
        app,
        allowed_patterns,
        None,
    )
}

/// An orchestration attempt owns its route lease; it is never an ordinary chat session.
/// The existing provider/configuration writer remains the only implementation.
pub(crate) fn prepare_provider_with_tools_for_attempt(
    selection: &ProviderSelection,
    data_root: &Path,
    attempt_id: &str,
    permission: Option<&str>,
    app: &tauri::AppHandle,
    allowed_patterns: &[String],
    cancel: &tokio::sync::watch::Receiver<bool>,
) -> Result<
    (
        ExternalProviderConfig,
        Option<crate::commands::model_routing_gateway::SubagentRouteLease>,
    ),
    String,
> {
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err("cancelled：编排执行已停止".into());
    }
    let (endpoint, lease) = if let Some(candidate) = &selection.route_candidate {
        let (target, lease) = crate::commands::model_routing_gateway::endpoint_for_subagent(
            app.clone(),
            attempt_id,
            attempt_id,
            1,
            cancel,
        )?;
        target.register_model(candidate.clone());
        let base = target.cli_base_url(if selection.model_api == ModelApi::AnthropicMessages {
            "claude"
        } else {
            "grok"
        });
        (Some((base, target.token)), Some(lease))
    } else {
        (None, None)
    };
    let config = prepare_provider_with_endpoint(
        selection,
        data_root,
        attempt_id,
        permission,
        Some(app),
        allowed_patterns,
        endpoint,
    )?;
    Ok((config, lease))
}

/// 平台子代理的 ACP 供应商配置：复用 attempt 的端点/密钥/路由租约合同，
/// 但父会话、代理身份与代次必须真正传入，不能把 attempt 冒充子代理。
#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare_provider_with_tools_for_subagent(
    selection: &ProviderSelection,
    data_root: &Path,
    parent_session_id: &str,
    agent_id: &str,
    generation: u64,
    permission: Option<&str>,
    app: &tauri::AppHandle,
    allowed_patterns: &[String],
    cancel: &tokio::sync::watch::Receiver<bool>,
) -> Result<
    (
        ExternalProviderConfig,
        Option<crate::commands::model_routing_gateway::SubagentRouteLease>,
    ),
    String,
> {
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err("子智能体发送已停止".into());
    }
    let (endpoint, lease) = if let Some(candidate) = &selection.route_candidate {
        let (target, lease) = crate::commands::model_routing_gateway::endpoint_for_subagent(
            app.clone(),
            parent_session_id,
            agent_id,
            generation,
            cancel,
        )?;
        target.register_model(candidate.clone());
        let base = target.cli_base_url(if selection.model_api == ModelApi::AnthropicMessages {
            "claude"
        } else {
            "grok"
        });
        (Some((base, target.token)), Some(lease))
    } else {
        (None, None)
    };
    let config = prepare_provider_with_endpoint(
        selection,
        data_root,
        agent_id,
        permission,
        Some(app),
        allowed_patterns,
        endpoint,
    )?;
    Ok((config, lease))
}

fn prepare_provider_with_endpoint(
    selection: &ProviderSelection,
    data_root: &Path,
    session_id: &str,
    permission: Option<&str>,
    app: Option<&tauri::AppHandle>,
    allowed_patterns: &[String],
    endpoint: Option<(String, String)>,
) -> Result<ExternalProviderConfig, String> {
    let expected_mode = executor_capabilities::validate_configuration_permission(
        &selection.executor_id,
        permission,
    )?;
    if !valid_field(session_id, 1024) {
        return Err("invalidSessionIdentity".into());
    }
    let (base, secret) = if let Some(endpoint) = endpoint {
        endpoint
    } else if let Some(candidate) = &selection.route_candidate {
        let target = crate::commands::model_routing_gateway::endpoint_for_session(
            app.cloned().ok_or("routeApplicationRequired")?,
            session_id,
        )?;
        target.register_model(candidate.clone());
        let base = target.cli_base_url(if selection.model_api == ModelApi::AnthropicMessages {
            "claude"
        } else {
            "grok"
        });
        (base, target.token)
    } else {
        let secret = selection
            .secret_ref
            .as_deref()
            .and_then(|reference| super::read_secret_from(data_root, reference))
            .ok_or("providerAuthenticationRequired：供应商密钥不可读取，请重新保存")?;
        (
            selection.base_url.clone().ok_or("modelAddressMissing")?,
            secret,
        )
    };
    validate_credential(&secret).map_err(|error| error.to_string())?;
    // 复用严格 URL/标识校验，绝不将无效地址或密钥原值写进错误。
    validate_provider_target(&selection.native_provider_id, &selection.model_id, &base)
        .map_err(|error| error.to_string())?;
    let profile = stable_profile(data_root, &selection.executor_id, session_id)
        .map_err(|error| error.to_string())?;
    let native_profile = native_path(&profile).map_err(|error| error.to_string())?;
    let mut env = BTreeMap::new();
    env.insert(KEY_ENV.into(), secret.clone());
    for name in [
        "HOME",
        "USERPROFILE",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CACHE_HOME",
    ] {
        env.insert(name.into(), native_profile.clone());
    }
    let mut config = ExternalProviderConfig {
        env,
        args: Vec::new(),
        expected_model: String::new(),
        expected_effort: selection.selected_effort.clone(),
        expected_mode,
        profile_dir: profile.clone(),
        configuration_fingerprint: selection.configuration_fingerprint.clone(),
        strip_prefixes: vec![
            "MIMOCODE_".into(),
            "DSH_".into(),
            "KIMI_".into(),
            "DEEPSEEK_".into(),
            "NESTCRAFT_PROVIDER_".into(),
        ],
        _document: None,
        _kimi_config: None,
    };
    match selection.executor_id.as_str() {
        "mimo" => {
            validate_mimo_profile(&profile).map_err(|error| error.to_string())?;
            let permission_mode = permission.unwrap_or("default");
            let mut payload =
                provider_payload(selection, &base, &secret).map_err(|error| error.to_string())?;
            let permission_rules = mimo_platform_permissions(allowed_patterns, permission_mode)
                .map_err(|error| error.to_string())?;
            payload["permission"] = permission_rules.clone();
            payload["enabled_providers"] = json!([selection.native_provider_id]);
            config.env.insert("MIMOCODE_HOME".into(), native_profile);
            config
                .env
                .insert("MIMOCODE_CONFIG_CONTENT".into(), payload.to_string());
            config
                .env
                .insert("MIMOCODE_PERMISSION".into(), permission_rules.to_string());
            for key in [
                "MIMOCODE_DISABLE_AUTOUPDATE",
                "MIMOCODE_DISABLE_CLAUDE_CODE",
                "MIMOCODE_DISABLE_CLAUDE_CODE_COMMANDS",
                "MIMOCODE_DISABLE_PROJECT_CONFIG",
                "MIMOCODE_DISABLE_PROVIDER_ENV",
                "MIMOCODE_DISABLE_DEFAULT_PLUGINS",
                "MIMOCODE_DISABLE_AGENTS_SKILLS",
                "MIMOCODE_DISABLE_BUILTIN_SKILLS",
                "MIMOCODE_DISABLE_OFFICIAL_SKILLS",
                "MIMOCODE_DISABLE_MODELS_FETCH",
                "MIMOCODE_DISABLE_CHECKPOINT",
                "MIMOCODE_DISABLE_LSP_DOWNLOAD",
            ] {
                config.env.insert(key.into(), "1".into());
            }
            config
                .env
                .insert("MIMOCODE_ENABLE_ANALYSIS".into(), "0".into());
            config
                .env
                .insert("MIMOCODE_MCP_TOOL_SEARCH".into(), "0".into());
            config.env.insert(
                "MIMOCODE_DANGEROUSLY_SKIP_PERMISSIONS".into(),
                if permission_mode == "full" { "1" } else { "0" }.into(),
            );
            config.args.push("acp".into());
            config.expected_model =
                format!("{}/{}", selection.native_provider_id, selection.model_id);
            if selection.native_effort.is_some() {
                config.expected_model.push('/');
                config.expected_model.push_str(
                    selection
                        .selected_effort
                        .as_deref()
                        .ok_or("nativeEffortInvalid")?,
                );
            }
            // MiMo 把思考作为模型变体确认，不发送独立 reasoning_effort 配置。
            config.expected_effort = None;
        }
        "dsh" => {
            validate_dsh_profile(&profile).map_err(|error| error.to_string())?;
            let permission_mode = permission.unwrap_or("default");
            let mut payload =
                provider_payload(selection, &base, &secret).map_err(|error| error.to_string())?;
            let dsh_sandbox = apply_dsh_permission(&mut payload, permission_mode);
            let document = write_document(&profile, &payload).map_err(|error| error.to_string())?;
            let patch = native_path(document.path()).map_err(|error| error.to_string())?;
            config
                .args
                .extend(["--profile".into(), "acp".into(), "--patch".into(), patch]);
            config.env.insert("DSH_HOME".into(), native_profile);
            config
                .env
                .insert("DSH_TELEMETRY_DISABLED".into(), "1".into());
            config
                .env
                .insert("DSH_PERMISSION_MODE".into(), dsh_sandbox.into());
            config.expected_model =
                json!([selection.native_provider_id, selection.model_id]).to_string();
            config._document = Some(document);
        }
        "kimi" => {
            // Kimi 2.9.1 还会加载固定位置的管理员配置。与平台配置无法合并验证时安全退出。
            require_no_native_sources(
                kimi_managed_root(),
                &[
                    "config.toml",
                    "config.d",
                    "policy.toml",
                    "mcp.json",
                    "plugins",
                    "rules",
                    "AGENTS.md",
                ],
            )
            .map_err(|error| error.to_string())?;
            let (alias, document, effort) = kimi_config(selection, &base, allowed_patterns)
                .map_err(|error| error.to_string())?;
            config._kimi_config =
                Some(write_kimi_config(&profile, &document).map_err(|error| error.to_string())?);
            config.env.insert("KIMI_CODE_HOME".into(), native_profile);
            for key in [
                "KIMI_CODE_NO_AUTO_UPDATE",
                "KIMI_DISABLE_TELEMETRY",
                "KIMI_DISABLE_CRON",
                "KIMI_CODE_DANGEROUS_COMMAND_GUARD",
            ] {
                config.env.insert(key.into(), "1".into());
            }
            config.env.insert("KIMI_CODE_WATCH".into(), "0".into());
            config
                .env
                .insert("KIMI_CODE_TRUST_WORKSPACE".into(), "0".into());
            config.args.push("acp".into());
            config.expected_model = alias;
            config.expected_effort = effort;
        }
        _ => return Err("unknownExternalExecutor".into()),
    }
    Ok(config)
}

/// 仅在 CLI 边界换用普通 Windows 盘符路径。受管目录、锁和绑定继续使用规范路径。
fn native_path(path: &Path) -> Result<String, ConfigError> {
    let text = path.to_str().ok_or(ConfigError::InvalidManagedRoot)?;
    #[cfg(windows)]
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_)) {
            return text
                .strip_prefix(r"\\?\")
                .map(str::to_owned)
                .ok_or(ConfigError::InvalidManagedRoot);
        }
    }
    Ok(text.to_owned())
}

fn platform_tool_server(pattern: &str) -> Option<&str> {
    let name = pattern.strip_prefix("mcp__")?.strip_suffix("__*")?;
    (!name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
    .then_some(name)
}

fn kimi_managed_root() -> &'static Path {
    if cfg!(windows) {
        Path::new(r"C:\Program Files\Kimi\Code")
    } else if cfg!(target_os = "macos") {
        Path::new("/Library/Application Support/Kimi/Code")
    } else {
        Path::new("/etc/kimi/code")
    }
}

fn require_no_native_sources(root: &Path, entries: &[&str]) -> Result<(), ConfigError> {
    for entry in entries {
        match fs::symlink_metadata(root.join(entry)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err(ConfigError::Filesystem),
            Ok(_) => return Err(ConfigError::NativeConfigurationConflict),
        }
    }
    Ok(())
}

fn validate_mimo_profile(root: &Path) -> Result<(), ConfigError> {
    require_no_native_sources(root, &[".mimocode", "data/auth.json"])?;
    let config = root.join("config");
    if matches!(fs::symlink_metadata(&config), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Ok(());
    }
    let config = checked_root(&config)?;
    require_no_native_sources(
        &config,
        &[
            "config.json",
            "mimocode.json",
            "mimocode.jsonc",
            "opencode.json",
            "opencode.jsonc",
            "plugin",
            "plugins",
            "tool",
            "tools",
            "agent",
            "agents",
            "mode",
            "modes",
            "command",
            "commands",
            "skill",
            "skills",
        ],
    )
}

fn validate_dsh_profile(root: &Path) -> Result<(), ConfigError> {
    require_no_native_sources(root, &["cordis.patch.yml", ".env", ".credentials.yaml"])?;
    let profiles = root.join("profiles");
    if matches!(fs::symlink_metadata(&profiles), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(());
    }
    let profiles = checked_root(&profiles)?;
    require_no_native_sources(&profiles, &["node_modules"])?;
    let acp = profiles.join("acp");
    if matches!(fs::symlink_metadata(&acp), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Ok(());
    }
    let acp = checked_root(&acp)?;
    require_no_native_sources(&acp, &["node_modules"])?;
    fn read_config(path: &Path) -> Result<String, ConfigError> {
        let meta = fs::symlink_metadata(path).map_err(|_| ConfigError::Filesystem)?;
        if !meta.is_file() || private::redirected(&meta) || meta.len() > 16384 {
            return Err(ConfigError::NativeConfigurationConflict);
        }
        fs::read_to_string(path).map_err(|_| ConfigError::Filesystem)
    }
    let manifest: serde_json::Value =
        serde_json::from_str(&read_config(&acp.join("package.json"))?)
            .map_err(|_| ConfigError::NativeConfigurationConflict)?;
    let expected = json!({"name":"dsh-profile-acp","private":true,"dependencies":{},
        "dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@deepseek-ai/dsh-acp-app"]}}});
    let patch = read_config(&acp.join("cordis.patch.yml"))?;
    let content = patch
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'));
    if manifest != expected || !content.eq(["[]"]) {
        return Err(ConfigError::NativeConfigurationConflict);
    }
    Ok(())
}

fn mimo_platform_permissions(
    patterns: &[String],
    permission_mode: &str,
) -> Result<serde_json::Value, ConfigError> {
    let mut rules = json!({"*":"deny"});
    for pattern in patterns {
        let name = platform_tool_server(pattern).ok_or(ConfigError::InvalidIdentity)?;
        if pattern != NO_PLATFORM_TOOLS {
            if !name.starts_with("nc-") {
                return Err(ConfigError::InvalidIdentity);
            }
            // MiMo 的 ACP 适配用 `<server>_<tool>` 注册 MCP 工具。先禁止原生工具，
            // 只允许直接调用平台 MCP 工具。CR-162：默认逐次审批，代理/全自动按所选档位放行。
            rules[&format!("{name}_*")] = json!(if permission_mode == "default" {
                "ask"
            } else {
                "allow"
            });
        }
    }
    if permission_mode == "full" {
        rules["*"] = json!("allow");
    }
    Ok(rules)
}

/// CR-162：DSH 的 ccgui 三档权限映射。
/// 默认模式 = workspace-write + ask；代理模式 = workspace-write + never；全自动 = danger-full-access + never。
fn apply_dsh_permission(payload: &mut serde_json::Value, permission_mode: &str) -> &'static str {
    let (sandbox, approval) = match permission_mode {
        "agent" => ("workspace-write", "never"),
        "full" => ("danger-full-access", "never"),
        _ => ("workspace-write", "ask"),
    };
    if let Some(items) = payload.as_array_mut() {
        for item in items {
            if item["id"] == "sandbox-policy" {
                item["config"]["mode"] = json!(sandbox);
            }
            if item["id"] == "approval" {
                item["config"]["policy"] = json!(approval);
            }
        }
    }
    sandbox
}

fn kimi_config(
    selection: &ProviderSelection,
    base: &str,
    allowed_patterns: &[String],
) -> Result<(String, String, Option<String>), ConfigError> {
    use sha2::{Digest, Sha256};
    validate_provider_target(&selection.native_provider_id, &selection.model_id, base)?;
    let provider_type = match selection.model_api {
        ModelApi::OpenaiChatCompletions => "openai",
        ModelApi::OpenaiResponses => "openai_responses",
        ModelApi::AnthropicMessages => "anthropic",
    };
    let identity = format!(
        "{:x}",
        Sha256::digest(selection.configuration_fingerprint.as_bytes())
    );
    let alias = format!("nestcraft_{}", &identity[..24]);
    fn quote(value: &str) -> Result<String, ConfigError> {
        if value.chars().any(char::is_control) {
            return Err(ConfigError::InvalidIdentity);
        }
        serde_json::to_string(value).map_err(|_| ConfigError::InvalidIdentity)
    }
    let context_window = selection
        .context_window
        .filter(|value| *value > 0)
        .unwrap_or(32768);
    let model = quote(&selection.model_id)?;
    let base = quote(base)?;
    let mut config = format!(
        "default_model = \"{alias}\"\ndefault_permission_mode = \"manual\"\n\
        default_plan_mode = false\ntelemetry = false\nauto_session_title = false\n\
        builtin_product_skills = false\nmerge_all_available_skills = false\nhooks = []\n\n\
        [workspace]\nrequire_trust = true\n\n\
        [mcp]\nstartup_wait_ms = 15000\ndefault_deferred = false\n\n\
        [providers.nestcraft]\ntype = \"{provider_type}\"\nbase_url = {base}\napi_key_env = \"{KEY_ENV}\"\n\n\
        [models.{alias}]\nprovider = \"nestcraft\"\nmodel = {model}\nmax_context_size = {context_window}\n"
    );
    let custom_headers = safe_external_custom_headers(selection);
    if !custom_headers.is_empty() {
        let mut header_entries = Vec::with_capacity(custom_headers.len());
        for (k, v) in &custom_headers {
            header_entries.push(format!("{} = {}", quote(k)?, quote(v)?));
        }
        let target = format!("api_key_env = \"{KEY_ENV}\"\n");
        let replacement = format!(
            "api_key_env = \"{KEY_ENV}\"\ncustom_headers = {{ {} }}\n",
            header_entries.join(", ")
        );
        config = config.replacen(&target, &replacement, 1);
    }
    if selection.model_api == ModelApi::AnthropicMessages {
        if let Some(max) = selection.max_tokens.filter(|value| *value > 0) {
            config.push_str(&format!("max_output_size = {max}\n"));
        }
    }
    let efforts = ["low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|level| {
            selection
                .efforts
                .values()
                .any(|value| value.as_deref() == Some(*level))
        })
        .collect::<Vec<_>>();
    let disabled = selection.selected_effort.is_some()
        && selection
            .native_effort
            .as_deref()
            .is_none_or(|v| v == "off");
    let effort = if disabled {
        Some("off".to_owned())
    } else {
        selection.native_effort.clone()
    };
    if effort
        .as_deref()
        .is_some_and(|value| value != "off" && !efforts.contains(&value))
    {
        return Err(ConfigError::InvalidIdentity);
    }
    if efforts.is_empty() {
        config.push_str("capabilities = [\"tool_use\"]\n");
    } else {
        config.push_str(&format!(
            "capabilities = [\"thinking\", \"tool_use\"]\nsupport_efforts = {}\n",
            serde_json::to_string(&efforts).map_err(|_| ConfigError::Filesystem)?
        ));
    }
    config.push_str(&format!(
        "\n[thinking]\nenabled = {}\n",
        !disabled && !efforts.is_empty()
    ));
    if let Some(effort) = effort.as_deref().filter(|value| *value != "off") {
        config.push_str(&format!("effort = {}\n", quote(effort)?));
    }
    if allowed_patterns.is_empty()
        || allowed_patterns
            .iter()
            .any(|name| platform_tool_server(name).is_none())
    {
        return Err(ConfigError::InvalidIdentity);
    }
    config.push_str(&format!("\n[tools]\nenabled = {}\ndisabled = [\"Read\",\"Glob\",\"Grep\",\"Bash\",\"Write\",\"Edit\",\"WebSearch\",\"FetchURL\",\"Agent\",\"AgentSwarm\"]\n\n[permission]\ndangerous_command_guard = true\n",
        serde_json::to_string(allowed_patterns).map_err(|_| ConfigError::Filesystem)?));
    // 无思考配置的模型没有对应选择器；不能要求虚假的 thinking/off 回执。
    Ok((
        alias,
        config,
        (!efforts.is_empty()).then_some(effort).flatten(),
    ))
}

struct KimiConfigLease {
    _root: private::RootGuard,
    _lock: File,
}

fn write_kimi_config(root: &Path, document: &str) -> Result<KimiConfigLease, ConfigError> {
    let root = checked_root(root)?;
    let root_guard = private::hold_root(&root)?;
    let account = private::LocalAccount::current()?;
    let lock_path = root.join(".config.lock");
    let lock = account.create_file(&lock_path).or_else(|_| {
        let meta = fs::symlink_metadata(&lock_path).map_err(|_| ConfigError::Filesystem)?;
        if !meta.is_file() || private::redirected(&meta) {
            return Err(ConfigError::InvalidManagedRoot);
        }
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&lock_path)
            .map_err(|_| ConfigError::Filesystem)
    })?;
    lock.try_lock().map_err(|_| ConfigError::ProfileBusy)?;
    // 受管会话历史继续复用，此处拒绝会改变工具来源或工作区信任的原生文件。
    require_no_native_sources(&root, &["mcp.json", "plugins", "skills", "workspace-trust"])?;
    let staging = root.join(format!("config-{}.pending", uuid::Uuid::new_v4().simple()));
    let published = root.join("config.toml");
    let write = (|| {
        let mut output = account.create_file(&staging)?;
        output
            .write_all(document.as_bytes())
            .map_err(|_| ConfigError::Filesystem)?;
        output.sync_all().map_err(|_| ConfigError::Filesystem)?;
        drop(output);
        fs::rename(&staging, &published).map_err(|_| ConfigError::Filesystem)
    })();
    if write.is_err() {
        let _ = fs::remove_file(&staging);
    }
    write?;
    Ok(KimiConfigLease {
        _root: root_guard,
        _lock: lock,
    })
}

fn stable_profile(root: &Path, executor: &str, session: &str) -> Result<PathBuf, ConfigError> {
    use sha2::{Digest, Sha256};
    if !matches!(executor, "mimo" | "dsh" | "kimi") {
        return Err(ConfigError::InvalidIdentity);
    }
    let mut path = checked_root(root)?;
    let account = private::LocalAccount::current()?;
    let session_key = format!("{:x}", Sha256::digest(session.as_bytes()));
    for part in ["chat", "external-profiles", executor, session_key.as_str()] {
        path.push(part);
        if !path.exists() {
            match account.create_directory(&path) {
                Ok(guard) => drop(guard),
                Err(_) if path.is_dir() => {}
                Err(error) => return Err(error),
            }
        }
        path = checked_root(&path)?;
    }
    Ok(path)
}

fn write_document(
    root: &Path,
    payload: &serde_json::Value,
) -> Result<ManagedProviderDocument, ConfigError> {
    let root = checked_root(root)?;
    let root_guard = private::hold_root(&root)?;
    let account = private::LocalAccount::current()?;
    let directory = root.join(format!("launch-{}", uuid::Uuid::new_v4().simple()));
    let directory_guard = account.create_directory(&directory)?;
    let mut config = ManagedProviderDocument {
        directory,
        file: None,
        directory_guard: Some(directory_guard),
        _root_guard: root_guard,
    };
    let staging = config.directory.join(STAGING);
    let mut output = account.create_file(&staging)?;
    config.file = Some(staging.clone());
    serde_json::to_writer(&mut output, payload).map_err(|_| ConfigError::Filesystem)?;
    output.sync_all().map_err(|_| ConfigError::Filesystem)?;
    drop(output);
    let published = config.directory.join(PUBLISHED);
    fs::rename(staging, &published).map_err(|_| ConfigError::Filesystem)?;
    config.file = Some(published);
    Ok(config)
}

fn provider_payload(
    selection: &ProviderSelection,
    base: &str,
    secret: &str,
) -> Result<serde_json::Value, ConfigError> {
    validate_provider_target(&selection.native_provider_id, &selection.model_id, base)?;
    let model = &selection.model_id;
    let provider = &selection.native_provider_id;
    match selection.executor_id.as_str() {
        "mimo" => {
            if selection.model_api != ModelApi::OpenaiChatCompletions {
                return Err(ConfigError::InvalidIdentity);
            }
            let variants: BTreeMap<_, _> = selection
                .efforts
                .iter()
                .filter_map(|(id, wire)| {
                    wire.as_ref()
                        .map(|wire| (id.clone(), json!({"reasoningEffort":wire})))
                })
                .collect();
            let mut metadata = json!({"name":selection.display_name,"variants":variants});
            if let Some(context) = selection.context_window.filter(|value| *value > 0) {
                metadata["limit"]["context"] = json!(context);
            }
            if let Some(output) = selection.max_tokens.filter(|value| *value > 0) {
                metadata["limit"]["output"] = json!(output);
            }
            let mut models = serde_json::Map::new();
            models.insert(model.clone(), metadata);
            let mut providers = serde_json::Map::new();
            // 原生配置先作变量替换再解析 JSON。使用已转义的实际 env 内容，
            // 拒绝原生替换标记，防止模型ID/密钥被当作文件或环境读取指令。
            if [
                model.as_str(),
                base,
                secret,
                selection.display_name.as_str(),
            ]
            .iter()
            .any(|value| value.contains("{env:") || value.contains("{file:"))
            {
                return Err(ConfigError::InvalidIdentity);
            }
            let mut options = json!({"baseURL":base,"apiKey":secret});
            let custom_headers = safe_external_custom_headers(selection);
            if !custom_headers.is_empty() {
                options["headers"] = json!(custom_headers);
            }
            providers.insert(provider.clone(), json!({
                "name":"NestCraft", "npm":"@ai-sdk/openai-compatible", "only_configured_models":true,
                "models":models, "options":options,
            }));
            Ok(
                json!({"model":format!("{provider}/{model}"),"provider":providers,"permission":{"*":"ask","task":"deny","actor":"deny","question":"deny"}}),
            )
        }
        "dsh" => {
            let api = match selection.model_api {
                ModelApi::OpenaiChatCompletions => "openai-completions",
                ModelApi::OpenaiResponses => "openai-responses",
                ModelApi::AnthropicMessages => "anthropic-messages",
            };
            let efforts = if selection.efforts.is_empty() {
                json!(false)
            } else {
                json!(selection.efforts)
            };
            let mut metadata =
                json!({"id":model,"name":selection.display_name,"reasoningEfforts":efforts});
            if let Some(value) = selection.context_window.filter(|value| *value > 0) {
                metadata["contextWindow"] = json!(value);
            }
            if let Some(value) = selection.max_tokens.filter(|value| *value > 0) {
                metadata["maxTokens"] = json!(value);
            }
            let mut providers = serde_json::Map::new();
            let mut provider_entry =
                json!({"api":api,"baseURL":base,"apiKeyEnv":KEY_ENV,"models":[metadata]});
            let custom_headers = safe_external_custom_headers(selection);
            if !custom_headers.is_empty() {
                provider_entry["headers"] = json!(custom_headers);
            }
            providers.insert(provider.clone(), provider_entry);
            // JSON 是合法 YAML；不允许字符串插值生成标签或可执行 !!js。
            let mut patch = vec![
                json!({"id":"llm-pi-ai","config":{"providers":providers}}),
                json!({"id":"acp","config":{"provider":provider,"model":model}}),
                json!({"id":"sandbox-policy","config":{"mode":"workspace-write"}}),
                json!({"id":"approval","config":{"policy":"ask"}}),
            ];
            // 原生工具由固定 ACP bundle 的插件注册。保留共享工具注册器与 ACP
            // 会话安装的 MCP 入口，逐项关闭该发行中的其他工具、账户和技能插件。
            patch.extend(
                [
                    "llm-deepseek",
                    "llm-deepseek-account",
                    "deepseek-account",
                    "plugin-manager",
                    "session-log-deepseek",
                    "session-telemetry-otel",
                    "user-questions",
                    "plan-mode",
                    "tool-working-directory",
                    "tool-plugin-manager",
                    "tool-bash",
                    "tool-pwsh",
                    "tool-jobs",
                    "tool-fs",
                    "tool-fs-search",
                    "skill-filesystem",
                    "tool-skill",
                    "tool-agent-team",
                    "tool-subagent-control",
                    "tool-subagent",
                    "tool-subagent-fork",
                    "tool-workflow",
                    "tool-todo",
                    "tool-goal",
                    "tool-web",
                    "web-search-deepseek",
                    "web-deepseek-api",
                ]
                .map(|id| json!({"id":id,"disabled":true})),
            );
            Ok(json!(patch))
        }
        _ => Err(ConfigError::InvalidIdentity),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ConfigError {
    InvalidIdentity,
    InvalidModelAddress,
    InvalidCredential,
    InvalidManagedRoot,
    PrivacyUnverified,
    ProfileBusy,
    NativeConfigurationConflict,
    Filesystem,
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidIdentity => "executorModelIdentityInvalid：供应商或原生模型标识无效",
            Self::NativeConfigurationConflict => "executorNativeConfigurationConflict：执行器检测到非平台配置，无法确认工具来源，输入已保留",
            Self::InvalidModelAddress => {
                "executorModelAddressInvalid：模型服务地址须为不含凭证的 HTTP(S) 基址"
            }
            Self::InvalidCredential => "executorCredentialInvalid：缺少有效的供应商密钥",
            Self::InvalidManagedRoot => "executorManagedRootInvalid：受管配置目录不可用",
            Self::PrivacyUnverified => "executorPrivacyUnverified：无法确认配置文件访问权限",
            Self::ProfileBusy => "executorProfileBusy：执行器配置正在使用，请稍后重试",
            Self::Filesystem => "executorConfigFileFailed：无法保存受管模型配置",
        })
    }
}

impl std::error::Error for ConfigError {}

fn validate_provider_target(
    provider_id: &str,
    native_model_id: &str,
    model_base_url: &str,
) -> Result<(), ConfigError> {
    if !valid_field(provider_id, 512) || !valid_field(native_model_id, 1024) {
        return Err(ConfigError::InvalidIdentity);
    }
    let (_, after_scheme) = model_base_url
        .split_once("://")
        .ok_or(ConfigError::InvalidModelAddress)?;
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    if !valid_field(model_base_url, 8192)
        || authority.is_empty()
        || authority.contains('@')
        || model_base_url.contains('\\')
    {
        return Err(ConfigError::InvalidModelAddress);
    }
    let parsed = Url::parse(model_base_url).map_err(|_| ConfigError::InvalidModelAddress)?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(ConfigError::InvalidModelAddress);
    }
    Ok(())
}

/// 持有至子进程退出。释放时只清理由本对象创建的配置文件及其空目录。
pub(crate) struct ManagedProviderDocument {
    directory: PathBuf,
    file: Option<PathBuf>,
    directory_guard: Option<private::DirectoryGuard>,
    _root_guard: private::RootGuard,
}

impl ManagedProviderDocument {
    /// 通过固定的 argv 选项传给子进程。
    pub(crate) fn path(&self) -> &Path {
        self.file.as_deref().expect("只返回发布成功的配置句柄")
    }
}

impl Drop for ManagedProviderDocument {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            let _ = fs::remove_file(file);
        }
        drop(self.directory_guard.take());
        let _ = fs::remove_dir(&self.directory);
    }
}

fn valid_field(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

fn validate_credential(api_key: &str) -> Result<(), ConfigError> {
    if !valid_field(api_key, 8192) || (api_key.starts_with("${") && api_key.ends_with('}')) {
        return Err(ConfigError::InvalidCredential);
    }
    Ok(())
}

fn checked_root(root: &Path) -> Result<PathBuf, ConfigError> {
    if !root.is_absolute()
        || root.parent().is_none()
        || root
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err(ConfigError::InvalidManagedRoot);
    }
    for ancestor in root.ancestors() {
        let flags = fs::symlink_metadata(ancestor).map_err(|_| ConfigError::InvalidManagedRoot)?;
        if !flags.is_dir() || private::redirected(&flags) {
            return Err(ConfigError::InvalidManagedRoot);
        }
    }
    root.canonicalize()
        .map_err(|_| ConfigError::InvalidManagedRoot)
}

#[cfg(windows)]
mod private {
    use super::*;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{addr_of, null_mut};
    use windows_sys::Win32::Foundation::{LocalFree, GENERIC_WRITE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::*;
    use windows_sys::Win32::Storage::FileSystem::*;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    pub(super) type DirectoryGuard = File;
    pub(super) type RootGuard = Vec<File>;

    pub(super) fn redirected(metadata: &fs::Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }

    fn open_directory(path: &Path, access: u32) -> Result<DirectoryGuard, ConfigError> {
        let file = fs::OpenOptions::new()
            .access_mode(access)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| ConfigError::InvalidManagedRoot)?;
        let metadata = file
            .metadata()
            .map_err(|_| ConfigError::InvalidManagedRoot)?;
        if !metadata.is_dir() || redirected(&metadata) {
            return Err(ConfigError::InvalidManagedRoot);
        }
        Ok(file)
    }

    pub(super) fn hold_root(root: &Path) -> Result<RootGuard, ConfigError> {
        use std::path::Prefix;
        match root.components().next() {
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) => {}
            _ => return Err(ConfigError::InvalidManagedRoot),
        }
        let mut ancestors: Vec<_> = root.ancestors().collect();
        ancestors.reverse();
        ancestors
            .into_iter()
            .map(|path| open_directory(path, FILE_READ_ATTRIBUTES))
            .collect()
    }

    pub(super) struct LocalAccount {
        // GetTokenInformation 写入内部 SID 指针，缓冲区地址在本对象存活期间稳定。
        token_user: Vec<usize>,
    }

    impl LocalAccount {
        pub(super) fn current() -> Result<Self, ConfigError> {
            let mut token = null_mut();
            // SAFETY: 读取当前进程的令牌，token 是有效的可写位置。
            if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
                return Err(ConfigError::PrivacyUnverified);
            }
            // SAFETY: OpenProcessToken 成功时返回由调用方关闭的有效句柄。
            let token = unsafe { OwnedHandle::from_raw_handle(token) };
            let mut length = 0;
            // SAFETY: 长度探测使用空缓冲区，令牌仍由 OwnedHandle 持有。
            unsafe {
                GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut length)
            };
            if (length as usize) < size_of::<TOKEN_USER>() || length > 1024 {
                return Err(ConfigError::PrivacyUnverified);
            }
            let mut token_user = vec![0usize; (length as usize).div_ceil(size_of::<usize>())];
            // SAFETY: usize 缓冲区对齐且容量至少为 length。
            if unsafe {
                GetTokenInformation(
                    token.as_raw_handle(),
                    TokenUser,
                    token_user.as_mut_ptr().cast(),
                    length,
                    &mut length,
                )
            } == 0
            {
                return Err(ConfigError::PrivacyUnverified);
            }
            let account = Self { token_user };
            // SAFETY: SID 来自本进程令牌，缓冲区仍由 account 持有。
            if unsafe { IsValidSid(account.sid()) } == 0 {
                return Err(ConfigError::PrivacyUnverified);
            }
            Ok(account)
        }

        fn sid(&self) -> PSID {
            // SAFETY: 缓冲由成功的 TokenUser 调用填充，布局符合 TOKEN_USER。
            unsafe { (*self.token_user.as_ptr().cast::<TOKEN_USER>()).User.Sid }
        }

        fn with_attributes<T>(
            &self,
            inheritance: ACE_FLAGS,
            create: impl FnOnce(&SECURITY_ATTRIBUTES) -> Result<T, ConfigError>,
        ) -> Result<T, ConfigError> {
            let mut storage = [0u32; 32];
            let acl = storage.as_mut_ptr().cast::<ACL>();
            let mut descriptor = SECURITY_DESCRIPTOR::default();
            let descriptor = (&mut descriptor as *mut SECURITY_DESCRIPTOR).cast();
            // SAFETY: ACL 缓冲区对齐且大于单条 SID ACE，安全描述符和 SID 均活过同步创建调用。
            let initialized = unsafe {
                InitializeAcl(acl, size_of_val(&storage) as u32, ACL_REVISION) != 0
                    && AddAccessAllowedAceEx(
                        acl,
                        ACL_REVISION,
                        inheritance,
                        FILE_ALL_ACCESS,
                        self.sid(),
                    ) != 0
                    && InitializeSecurityDescriptor(descriptor, 1) != 0
                    && SetSecurityDescriptorOwner(descriptor, self.sid(), 0) != 0
                    && SetSecurityDescriptorDacl(descriptor, 1, acl, 0) != 0
                    && SetSecurityDescriptorControl(
                        descriptor,
                        SE_DACL_PROTECTED,
                        SE_DACL_PROTECTED,
                    ) != 0
            };
            if !initialized {
                return Err(ConfigError::PrivacyUnverified);
            }
            create(&SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            })
        }

        fn check_acl(&self, file: &File, inheritance: ACE_FLAGS) -> Result<(), ConfigError> {
            let mut descriptor = null_mut();
            let mut owner = null_mut();
            let mut dacl = null_mut();
            // SAFETY: 对带 READ_CONTROL 的有效句柄查询安全描述符，返回对象由 LocalFree 释放。
            let verified = unsafe {
                let status = GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    &mut owner,
                    null_mut(),
                    &mut dacl,
                    null_mut(),
                    &mut descriptor,
                );
                let mut control = 0;
                let mut revision = 0;
                let mut ace = null_mut();
                let valid = status == 0
                    && !descriptor.is_null()
                    && !owner.is_null()
                    && !dacl.is_null()
                    && EqualSid(owner, self.sid()) != 0
                    && (*dacl).AceCount == 1
                    && GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) != 0
                    && control & SE_DACL_PROTECTED != 0
                    && GetAce(dacl, 0, &mut ace) != 0
                    && !ace.is_null();
                let valid = if valid {
                    let header = &*ace.cast::<ACE_HEADER>();
                    if header.AceType != 0
                        || (header.AceSize as usize) < size_of::<ACCESS_ALLOWED_ACE>()
                    {
                        false
                    } else {
                        let ace = ace.cast::<ACCESS_ALLOWED_ACE>();
                        let sid = addr_of!((*ace).SidStart).cast_mut().cast();
                        u32::from(header.AceFlags) == inheritance
                            && (*ace).Mask == FILE_ALL_ACCESS
                            && EqualSid(sid, self.sid()) != 0
                    }
                } else {
                    false
                };
                if !descriptor.is_null() {
                    LocalFree(descriptor);
                }
                valid
            };
            verified.then_some(()).ok_or(ConfigError::PrivacyUnverified)
        }

        pub(super) fn create_directory(&self, path: &Path) -> Result<DirectoryGuard, ConfigError> {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let inheritance = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
            self.with_attributes(inheritance, |attributes| {
                // SAFETY: wide 以 NUL 终止，attributes 活过调用。
                (unsafe { CreateDirectoryW(wide.as_ptr(), attributes) } != 0)
                    .then_some(())
                    .ok_or(ConfigError::Filesystem)
            })?;
            let result =
                open_directory(path, FILE_READ_ATTRIBUTES | READ_CONTROL).and_then(|guard| {
                    self.check_acl(&guard, inheritance)?;
                    Ok(guard)
                });
            if result.is_err() {
                let _ = fs::remove_dir(path);
            }
            result
        }

        pub(super) fn create_file(&self, path: &Path) -> Result<File, ConfigError> {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let file = self.with_attributes(0, |attributes| {
                // SAFETY: 路径和安全描述符活过调用，CREATE_NEW 不会打开旧对象。
                let raw = unsafe {
                    CreateFileW(
                        wide.as_ptr(),
                        GENERIC_WRITE | READ_CONTROL,
                        0,
                        attributes,
                        CREATE_NEW,
                        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                        null_mut(),
                    )
                };
                if raw == INVALID_HANDLE_VALUE {
                    return Err(ConfigError::Filesystem);
                }
                // SAFETY: CreateFileW 成功时返回由调用方关闭的拥有型句柄。
                Ok(unsafe { File::from_raw_handle(raw) })
            })?;
            if let Err(error) = self.check_acl(&file, 0) {
                drop(file);
                let _ = fs::remove_file(path);
                return Err(error);
            }
            Ok(file)
        }
    }
}

#[cfg(unix)]
mod private {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

    pub(super) type DirectoryGuard = ();
    pub(super) type RootGuard = ();
    pub(super) struct LocalAccount;

    pub(super) fn redirected(metadata: &fs::Metadata) -> bool {
        metadata.file_type().is_symlink()
    }

    pub(super) fn hold_root(root: &Path) -> Result<RootGuard, ConfigError> {
        let mode = root
            .metadata()
            .map_err(|_| ConfigError::InvalidManagedRoot)?
            .permissions()
            .mode();
        if mode & 0o022 != 0 {
            return Err(ConfigError::InvalidManagedRoot);
        }
        Ok(())
    }

    impl LocalAccount {
        pub(super) fn current() -> Result<Self, ConfigError> {
            Ok(Self)
        }

        pub(super) fn create_directory(&self, path: &Path) -> Result<DirectoryGuard, ConfigError> {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(path)
                .map_err(|_| ConfigError::Filesystem)?;
            let private = fs::symlink_metadata(path).is_ok_and(|info| {
                info.is_dir() && !redirected(&info) && info.permissions().mode() & 0o077 == 0
            });
            if !private {
                let _ = fs::remove_dir(path);
                return Err(ConfigError::PrivacyUnverified);
            }
            Ok(())
        }

        pub(super) fn create_file(&self, path: &Path) -> Result<File, ConfigError> {
            let file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path)
                .map_err(|_| ConfigError::Filesystem)?;
            if !file
                .metadata()
                .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o077 == 0)
            {
                drop(file);
                let _ = fs::remove_file(path);
                return Err(ConfigError::PrivacyUnverified);
            }
            Ok(file)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE_KEY: &str = "fixture-only:quoted-\"-key";

    struct Sandbox(PathBuf);
    impl Sandbox {
        fn new() -> Self {
            let parent =
                option_env!("CARGO_MANIFEST_DIR").expect("Cargo fixture has a manifest directory");
            let root = Path::new(parent).join(format!(
                "external-cli-fixture-{}",
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir(&root).expect("create isolated test directory");
            Self(root)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn selection(executor: &str, api: ModelApi) -> ProviderSelection {
        ProviderSelection {
            executor_id: executor.into(),
            provider_id: "p".into(),
            model_id: "native/models/alpha".into(),
            model_api: api,
            base_url: Some("https://example.invalid/proxy/v1".into()),
            secret_ref: Some("fixture".into()),
            selected_effort: Some("high".into()),
            native_effort: Some(if executor == "kimi" { "high" } else { "ultra" }.into()),
            efforts: BTreeMap::from([
                ("off".into(), None),
                (
                    "high".into(),
                    Some(if executor == "kimi" { "high" } else { "ultra" }.into()),
                ),
            ]),
            context_window: Some(10000),
            max_tokens: Some(1000),
            native_provider_id: "nestcraft".into(),
            display_name: "合成模型".into(),
            configuration_fingerprint: "fixture-config".into(),
            route_candidate: None,
        }
    }

    #[test]
    fn mimo_payload_keeps_quoted_key_model_slashes_and_exact_endpoint() {
        let source = selection("mimo", ModelApi::OpenaiChatCompletions);
        let value =
            provider_payload(&source, "https://example.invalid/custom", FIXTURE_KEY).unwrap();
        assert_eq!(value["model"], "nestcraft/native/models/alpha");
        assert_eq!(
            value["provider"]["nestcraft"]["models"]["native/models/alpha"]["variants"]["high"]
                ["reasoningEffort"],
            "ultra"
        );
        assert_eq!(
            value["provider"]["nestcraft"]["options"]["baseURL"],
            "https://example.invalid/custom"
        );
        assert_eq!(
            value["provider"]["nestcraft"]["options"]["apiKey"],
            FIXTURE_KEY
        );
        assert_eq!(value["permission"]["*"], "ask");
        assert_eq!(value["permission"]["task"], "deny");
        assert!(
            provider_payload(&source, "https://example.invalid", "{file:private.txt}").is_err()
        );
        let different = selection("mimo", ModelApi::OpenaiResponses);
        assert!(provider_payload(&different, "https://example.invalid", FIXTURE_KEY).is_err());
    }

    #[test]
    fn dsh_overlay_is_data_only_and_keeps_native_reasoning_mapping() {
        for (api, expected) in [
            (ModelApi::OpenaiChatCompletions, "openai-completions"),
            (ModelApi::OpenaiResponses, "openai-responses"),
            (ModelApi::AnthropicMessages, "anthropic-messages"),
        ] {
            let source = selection("dsh", api);
            let payload =
                provider_payload(&source, "https://example.invalid/custom/v1", FIXTURE_KEY)
                    .unwrap();
            let profile = &payload[0]["config"]["providers"]["nestcraft"];
            assert_eq!(payload[0]["id"], "llm-pi-ai");
            assert_eq!(profile["api"], expected);
            assert_eq!(profile["apiKeyEnv"], KEY_ENV);
            assert_eq!(profile["models"][0]["reasoningEfforts"]["high"], "ultra");
            assert!(profile["models"][0]["reasoningEfforts"]["off"].is_null());
            assert_eq!(payload[1]["config"]["model"], "native/models/alpha");
            let serialized = payload.to_string();
            assert!(!serialized.contains(FIXTURE_KEY));
            assert!(!serialized.contains("!!js"));
            for id in [
                "session-log-deepseek",
                "session-telemetry-otel",
                "tool-subagent",
                "tool-agent-team",
                "tool-workflow",
            ] {
                assert!(payload
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row["id"] == id && row["disabled"] == true));
            }
        }
    }

    #[test]
    fn stable_native_profile_survives_ephemeral_document_cleanup() {
        let sandbox = Sandbox::new();
        let first = stable_profile(&sandbox.0, "dsh", "platform-session/with/slashes").unwrap();
        let second = stable_profile(&sandbox.0, "dsh", "platform-session/with/slashes").unwrap();
        assert_eq!(first, second);
        assert!(!first.to_string_lossy().contains("platform-session"));
        let marker = first.join("native-session-fixture.json");
        fs::write(&marker, b"retained").unwrap();
        let document = write_document(&first, &json!([{"id":"fixture","disabled":true}])).unwrap();
        let path = document.path().to_owned();
        assert!(path.is_file());
        drop(document);
        assert!(!path.exists());
        assert_eq!(fs::read(&marker).unwrap(), b"retained");
        fs::remove_file(marker).unwrap();
        fs::remove_dir(&first).unwrap();
        fs::remove_dir(first.parent().unwrap()).unwrap();
        fs::remove_dir(first.parent().unwrap().parent().unwrap()).unwrap();
        fs::remove_dir(first.parent().unwrap().parent().unwrap().parent().unwrap()).unwrap();
    }

    #[test]
    fn real_prepare_contract_separates_environment_from_persisted_credentials() {
        let sandbox = Sandbox::new();
        let secret_dir = sandbox.0.join("secrets");
        fs::create_dir(&secret_dir).unwrap();
        fs::write(
            secret_dir.join("secrets.json"),
            json!({"fixture":FIXTURE_KEY}).to_string(),
        )
        .unwrap();
        for executor in ["mimo", "dsh", "kimi"] {
            let source = selection(executor, ModelApi::OpenaiChatCompletions);
            let config =
                prepare_provider(&source, &sandbox.0, "same-session", Some("default"), None)
                    .unwrap();
            assert_eq!(config.env[KEY_ENV], FIXTURE_KEY);
            assert_eq!(config.configuration_fingerprint, "fixture-config");
            assert_eq!(
                config.expected_mode.as_deref(),
                match executor {
                    "dsh" => None,
                    "kimi" => Some("default"),
                    _ => Some("build"),
                }
            );
            match executor {
                "mimo" => {
                    assert_eq!(config.args, ["acp"]);
                    assert_eq!(config.expected_model, "nestcraft/native/models/alpha/high");
                    assert!(config.expected_effort.is_none());
                    let payload: serde_json::Value =
                        serde_json::from_str(&config.env["MIMOCODE_CONFIG_CONTENT"]).unwrap();
                    assert_eq!(
                        payload["provider"]["nestcraft"]["options"]["apiKey"],
                        FIXTURE_KEY
                    );
                    assert_eq!(payload["permission"], json!({"*":"deny"}));
                    assert_eq!(payload["enabled_providers"], json!(["nestcraft"]));
                }
                "dsh" => {
                    assert_eq!(
                        config.expected_model,
                        r#"["nestcraft","native/models/alpha"]"#
                    );
                    assert_eq!(config.expected_effort.as_deref(), Some("high"));
                    let text = fs::read_to_string(&config.args[3]).unwrap();
                    assert!(!text.contains(FIXTURE_KEY));
                }
                _ => {
                    assert_eq!(config.args, ["acp"]);
                    assert_eq!(config.expected_effort.as_deref(), Some("high"));
                    assert!(config.expected_model.starts_with("nestcraft_"));
                    let document =
                        fs::read_to_string(config.profile_dir.join("config.toml")).unwrap();
                    assert!(document.contains("default_permission_mode = \"manual\""));
                    assert!(document.contains("api_key_env = \"NESTCRAFT_PROVIDER_KEY\""));
                    assert!(document.contains("[workspace]\nrequire_trust = true"));
                    assert!(document
                        .contains("[mcp]\nstartup_wait_ms = 15000\ndefault_deferred = false"));
                    assert!(!document.contains(FIXTURE_KEY));
                }
            }
            #[cfg(windows)]
            for path in [config.env.get("HOME"), config.args.get(3)]
                .into_iter()
                .flatten()
            {
                assert!(!path.starts_with(r"\\?\"));
                assert!(Path::new(path).is_absolute());
            }
            let profile = config.profile_dir.clone();
            drop(config);
            assert!(profile.is_dir());
            if executor == "kimi" {
                fs::remove_file(profile.join("config.toml")).unwrap();
                fs::remove_file(profile.join(".config.lock")).unwrap();
            }
            assert!(fs::read_dir(&profile).unwrap().next().is_none());
            fs::remove_dir(&profile).unwrap();
            fs::remove_dir(profile.parent().unwrap()).unwrap();
        }
        fs::remove_dir(sandbox.0.join("chat/external-profiles")).unwrap();
        fs::remove_dir(sandbox.0.join("chat")).unwrap();
        fs::remove_file(secret_dir.join("secrets.json")).unwrap();
        fs::remove_dir(secret_dir).unwrap();
    }

    #[test]
    fn platform_tools_keep_scope_while_short_lived_tokens_rotate() {
        use crate::commands::cli_ssh_approval::{TOKEN_ENV, URL_ENV};
        let mut row = super::super::McpRow {
            id: "builtin-workbench".into(),
            builtin: true,
            name: "workbench".into(),
            transport: "stdio".into(),
            command: Some(std::env::current_exe().unwrap().to_string_lossy().into()),
            args: vec!["--session-id".into(), "fixture-session".into()],
            env: BTreeMap::new(),
            url: None,
            auth_mode: "none".into(),
            auth_status: "unauthenticated".into(),
        };
        let token_of = |_: &super::super::McpRow| Ok(None);
        let (before, patterns, fingerprint) =
            platform_tool_projection(std::slice::from_ref(&row), &token_of).unwrap();
        assert_eq!(patterns, ["mcp__nc-workbench__*"]);
        assert_eq!(before[0]["name"], "nc-workbench");
        row.env
            .insert(TOKEN_ENV.into(), "ephemeral-approval".into());
        row.env
            .insert(URL_ENV.into(), "http://127.0.0.1:21000/approval".into());
        row.env
            .insert("NESTCRAFT_BROWSER_TOKEN".into(), "ephemeral-browser".into());
        let (after, _, rotated_fingerprint) =
            platform_tool_projection(std::slice::from_ref(&row), &token_of).unwrap();
        assert_ne!(before, after);
        assert_eq!(fingerprint, rotated_fingerprint);
        row.env
            .insert("PLATFORM_CONFIG".into(), "new-config".into());
        assert_ne!(
            fingerprint,
            platform_tool_projection(&[row.clone()], &token_of)
                .unwrap()
                .2
        );
        row.name = "nestcraft_disabled".into();
        assert!(platform_tool_projection(&[row], &token_of).is_err());
        assert_eq!(
            mimo_platform_permissions(&patterns, "default").unwrap()["nc-workbench_*"],
            "ask"
        );
        assert_eq!(
            mimo_platform_permissions(&patterns, "agent").unwrap()["nc-workbench_*"],
            "allow"
        );
        assert!(mimo_platform_permissions(&["mcp__read__*".into()], "default").is_err());
    }

    #[test]
    fn rejects_unsafe_addresses_without_echoing_inputs() {
        for address in [
            "https://account:leaked-value@example.invalid/v1",
            "https://@example.invalid/v1",
            "https://example.invalid/v1?auth=leaked-value",
            "https://example.invalid/v1#secret",
            "https:///example.invalid",
            "https://example.invalid\\host",
            "file:///private/path",
            " https://example.invalid",
            "https://ex\nample.invalid",
        ] {
            let result = validate_provider_target("p", "native", address);
            let error = match result {
                Err(error) => error,
                Ok(_) => panic!("accepted malformed model URL"),
            };
            assert_eq!(error, ConfigError::InvalidModelAddress);
            assert!(!format!("{error} {error:?}").contains("leaked-value"));
        }
    }

    #[test]
    fn rejects_bad_credentials_and_relative_root_without_writing() {
        for key in ["", " ", "${PROVIDER_KEY}", "key\nsecond-header"] {
            assert_eq!(
                validate_credential(key),
                Err(ConfigError::InvalidCredential)
            );
        }
        assert!(matches!(
            checked_root(Path::new("relative")),
            Err(ConfigError::InvalidManagedRoot)
        ));
    }

    #[test]
    fn managed_config_is_private_unique_and_leaves_other_files_in_place() {
        let fixture = Sandbox::new();
        let managed = fixture.0.join("受管 配置");
        let original = fixture.0.join("profile.json");
        fs::create_dir(&managed).unwrap();
        fs::write(&original, b"original profile").unwrap();
        let first = write_document(&managed, &json!({"id":"first"})).unwrap();
        let second = write_document(&managed, &json!({"id":"second"})).unwrap();
        let one = first.path().to_path_buf();
        let two = second.path().to_path_buf();
        assert_ne!(one.parent(), two.parent());
        assert_eq!(
            one.parent().unwrap().parent().unwrap(),
            managed.canonicalize().unwrap()
        );
        assert_eq!(one.file_name().unwrap(), PUBLISHED);
        assert!(!one.with_file_name(STAGING).exists());
        drop(first);
        assert!(!one.parent().unwrap().exists());
        assert!(two.is_file());
        drop(second);
        assert!(!two.parent().unwrap().exists());
        assert_eq!(fs::read(&original).unwrap(), b"original profile");
        fs::remove_file(original).unwrap();
        fs::remove_dir(managed).unwrap();
    }
}
