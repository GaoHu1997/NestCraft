//! FEAT-031 host-owned tool broker. CLI processes never receive user MCP commands
//! or credentials. Every call revalidates node authority and the current target.
use crate::commands::execution::delivery::managed_command::{
    HostNetworkPolicy, ManagedCommandRequest, ManagedCommandStatus, ManagedNodeAuthority,
};
use crate::commands::execution::delivery::verifier;
use crate::commands::{capabilities, execution, orchestration as orch, platform_agent};
use orch::{
    review_artifact_transport as transport,
    tool_approvals::{self, Authority, ConnectionSource, HostConnection},
    types::NodeRun,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::{sync::watch, time::Instant};

#[path = "node_command_config.rs"]
pub(crate) mod command_config;

#[derive(Clone)]
struct UserTool {
    server: String,
    original: String,
    fingerprint: String,
    definition: Value,
}

/// Tests exercise the same broker and real MCP transport without constructing a
/// Tauri application or replacing business execution with a fabricated success.
#[async_trait::async_trait]
trait McpInvoker: Send + Sync + 'static {
    async fn invoke(
        &self,
        server: &str,
        tool: &str,
        arguments: Value,
        abort: watch::Receiver<bool>,
        deadline: Instant,
        fingerprint: &str,
    ) -> Result<capabilities::McpCallOutcome, String>;
}

struct HostMcpInvoker {
    app: tauri::AppHandle,
}

#[async_trait::async_trait]
impl McpInvoker for HostMcpInvoker {
    async fn invoke(
        &self,
        server: &str,
        tool: &str,
        arguments: Value,
        abort: watch::Receiver<bool>,
        deadline: Instant,
        fingerprint: &str,
    ) -> Result<capabilities::McpCallOutcome, String> {
        let check = |conn: &Connection| {
            if server_fingerprint(conn, server)? != fingerprint {
                return Err(
                    "NODE_MCP_CONFIGURATION_CHANGED：工具配置已改变，请重新运行节点".into(),
                );
            }
            Ok(())
        };
        capabilities::mcp_call_tool_checked(
            &self.app, server, tool, arguments, &abort, None, deadline, &check,
        )
        .await
    }
}

fn server_fingerprint(conn: &Connection, id: &str) -> Result<String, String> {
    let fields: (String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, i64, Option<i64>, Option<String>) = conn.query_row(
        "SELECT name,transport,command,argsJson,envJson,url,toolsJson,authMode,authRevision,allowInsecureLocalTls,authStatus FROM mcp_server WHERE id=?1 AND enabled=1",
        [id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?,r.get(10)?)))
        .map_err(|_| "NODE_MCP_SERVER_DISABLED_OR_MISSING")?;
    match fields.1.as_str() {
        "stdio" => {
            if fields
                .2
                .as_deref()
                .is_none_or(|command| command.trim().is_empty() || command.contains('\0'))
            {
                return Err("NODE_MCP_COMMAND_CONFIGURATION_INVALID".into());
            }
            if fields
                .3
                .as_deref()
                .is_some_and(|args| serde_json::from_str::<Vec<String>>(args).is_err())
                || fields.4.as_deref().is_some_and(|env| {
                    serde_json::from_str::<BTreeMap<String, String>>(env).is_err()
                })
            {
                return Err("NODE_MCP_COMMAND_ARGUMENTS_CONFIGURATION_INVALID".into());
            }
        }
        "http" => {
            if fields
                .5
                .as_deref()
                .is_none_or(|url| url.trim().is_empty() || url.contains('\0'))
            {
                return Err("NODE_MCP_HTTP_CONFIGURATION_INVALID".into());
            }
        }
        _ => return Err("NODE_MCP_TRANSPORT_NOT_SUPPORTED".into()),
    }
    Ok(orch::store::hash(
        serde_json::to_vec(&fields).map_err(|_| "NODE_MCP_FINGERPRINT_INVALID")?,
    ))
}

fn user_catalog(
    conn: &Connection,
    readonly: bool,
) -> Result<(BTreeMap<String, UserTool>, Vec<Value>), String> {
    let mut tools = BTreeMap::new();
    let mut skipped = Vec::new();
    let mut stmt = conn
        .prepare("SELECT id,name,transport,toolsJson FROM mcp_server WHERE enabled=1 ORDER BY id")
        .map_err(|_| "NODE_MCP_DIRECTORY_UNAVAILABLE")?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|_| "NODE_MCP_DIRECTORY_UNAVAILABLE")?;
    for row in rows {
        let (id, label, kind, raw) = row.map_err(|_| "NODE_MCP_DIRECTORY_INVALID")?;
        let reason = if readonly {
            Some("readonly_unknown_side_effect")
        } else if !matches!(kind.as_str(), "stdio" | "http") {
            Some("transport_not_supported")
        } else if raw.is_none() {
            Some("tools_not_discovered")
        } else {
            None
        };
        if let Some(reason) = reason {
            skipped.push(json!({"serverId":id,"reason":reason}));
            continue;
        }
        let list: Vec<Value> = serde_json::from_str(raw.as_deref().unwrap_or(""))
            .map_err(|_| "NODE_MCP_CACHED_CATALOG_INVALID：请重新发现MCP工具")?;
        if list.len() > 512 || tools.len().saturating_add(list.len()) > 1024 {
            return Err("NODE_MCP_CATALOG_LIMIT".into());
        }
        let fingerprint = server_fingerprint(conn, &id)?;
        for item in list {
            let original = item["name"]
                .as_str()
                .filter(|name| {
                    !name.is_empty()
                        && name.len() <= 128
                        && name
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                })
                .ok_or("NODE_MCP_TOOL_NAME_INVALID")?;
            let digest = orch::store::hash(format!("{id}\0{original}"));
            let digest = digest.strip_prefix("sha256:").unwrap_or(&digest);
            let name = format!("user_mcp_{}", &digest[..24]);
            let schema = item
                .get("inputSchema")
                .or_else(|| item.get("input_schema"))
                .filter(|schema| schema.is_object() && schema["type"] == "object")
                .cloned()
                .ok_or("NODE_MCP_TOOL_SCHEMA_INVALID")?;
            let description = item["description"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(1024)
                .collect::<String>();
            let definition = json!({"name":name,"description":format!("用户MCP {label} / {original}。未知副作用按写处理，须遵守节点审批。{description}"),"inputSchema":schema});
            if tools
                .insert(
                    name,
                    UserTool {
                        server: id.clone(),
                        original: original.into(),
                        fingerprint: fingerprint.clone(),
                        definition,
                    },
                )
                .is_some()
            {
                return Err("NODE_MCP_TOOL_COLLISION".into());
            }
        }
    }
    Ok((tools, skipped))
}

fn mcp_check<S: ConnectionSource>(source: &S, tool: &UserTool) -> Result<(), String> {
    source.with_conn(|conn| {
        if server_fingerprint(conn, &tool.server)? != tool.fingerprint {
            return Err("NODE_MCP_CONFIGURATION_CHANGED：工具配置已改变，请重新运行节点".into());
        }
        Ok(())
    })
}

fn managed_tool_definition_for(config: &Value) -> Value {
    let aliases = command_config::selected_aliases(config);
    let description = if aliases.is_empty() {
        "受管终端/构建当前没有宿主已登记且已选择的可用程序；请由可信主窗口配置安装与程序。"
    } else {
        "受管终端/构建只接受宿主发现并由节点配置选择的程序别名与参数；工作目录、安装句柄、权限和网络策略由宿主冻结。"
    };
    let mut definition = json!({
        "name":"managed_command",
        "description":description,
        "inputSchema":{"type":"object","additionalProperties":false,
            "properties":{"programAlias":{"type":"string"},"args":{"type":"array","items":{"type":"string"}}},
            "required":["programAlias","args"]}
    });
    if !aliases.is_empty() {
        definition["inputSchema"]["properties"]["programAlias"]["enum"] = json!(aliases);
    }
    definition
}

fn managed_blocked_result(reason: &str) -> Value {
    let content = json!({
        "status":"blocked", "phase":"preflight", "exitCode":Value::Null,
        "stdout":"", "stderr":"", "outputComplete":false, "outputTruncated":false,
        "treeStopped":true, "executed":false, "unknownReason":reason,
        "cleanupComplete":true, "cleanupError":Value::Null,
    });
    json!({"isError":true,"content":[{"type":"text","text":content.to_string()}],"structuredContent":content})
}

fn is_managed_preflight_error(error: &str) -> bool {
    [
        "NODE_TERMINAL_",
        "NODE_PROGRAM_",
        "VERIFIER_CONFIGURATION_UNAVAILABLE",
        "VERIFIER_PROGRAM_NOT_TRUSTED",
        "VERIFIER_INSTALLATION_",
        "VERIFIER_DEADLINE_EXPIRED",
        "VERIFIER_MANAGED_COMMAND_INVALID",
        "VERIFIER_PREFLIGHT_",
        "VERIFIER_HELPER_",
        "VERIFIER_RUNNER_",
        "VERIFIER_COMPANION_",
    ]
    .iter()
    .any(|prefix| error.starts_with(prefix))
}

fn managed_receipt_json(
    receipt: execution::delivery::managed_command::ManagedCommandReceipt,
) -> Value {
    let is_error = receipt.status != ManagedCommandStatus::Succeeded
        || receipt.exit_code != Some(0)
        || !receipt.executed
        || !receipt.output_complete
        || !receipt.tree_stopped
        || !receipt.cleanup_complete
        || receipt.cleanup_error.is_some();
    let status = match receipt.status {
        ManagedCommandStatus::Succeeded => "succeeded",
        ManagedCommandStatus::Failed => "failed",
        ManagedCommandStatus::Cancelled => "cancelled",
        ManagedCommandStatus::Unknown => "unknown",
        ManagedCommandStatus::Blocked => "blocked",
    };
    let phase = match receipt.phase {
        verifier::ManagedExecutionPhase::Preflight => "preflight",
        verifier::ManagedExecutionPhase::LauncherStarted => "launcher_started",
        verifier::ManagedExecutionPhase::NotStarted => "not_started",
        verifier::ManagedExecutionPhase::WorkloadResumed => "workload_resumed",
        verifier::ManagedExecutionPhase::TreeStopped => "tree_stopped",
        verifier::ManagedExecutionPhase::Complete => "complete",
    };
    let result = json!({
        "status":status,
        "phase":phase,
        "exitCode":receipt.exit_code,
        "stdout":String::from_utf8_lossy(&receipt.stdout),
        "stderr":String::from_utf8_lossy(&receipt.stderr),
        "outputComplete":receipt.output_complete,
        "outputTruncated":receipt.output_truncated,
        "treeStopped":receipt.tree_stopped,
        "executed":receipt.executed,
        "unknownReason":receipt.unknown_reason,
        "cleanupComplete":receipt.cleanup_complete,
        "cleanupError":receipt.cleanup_error,
    });
    json!({"isError":is_error,"content":[{"type":"text","text":result.to_string()}],"structuredContent":result})
}

/// Normalize a host-side call result into the MCP result envelope. Errors stay
/// `isError=true`, so the scoped transport can cache the failure for the RPC id
/// without turning it into a successful tool result or replaying a side effect.
fn mcp_call_result(result: Result<Value, String>) -> Value {
    match result {
        Ok(value) if value.get("isError").and_then(Value::as_bool) == Some(true) => value,
        Ok(value) => value,
        Err(error) => json!({
            "isError": true,
            "content": [{"type":"text","text":error}],
        }),
    }
}

fn mcp_error_text(value: &Value) -> Option<&str> {
    if value.get("isError").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    value.pointer("/content/0/text").and_then(Value::as_str)
}

fn run_managed_command_call<S: ConnectionSource>(
    source: Arc<S>,
    config: &Value,
    cwd: &Path,
    authority: &Authority,
    rpc_id: &str,
    args: &Value,
    deadline: Instant,
    cancel: watch::Receiver<bool>,
    requires_approval: bool,
    live: &dyn Fn() -> Result<(), String>,
    closing: Arc<AtomicBool>,
) -> Result<Value, String> {
    if args.as_object().is_none_or(|object| {
        object.len() != 2
            || object
                .keys()
                .any(|key| !matches!(key.as_str(), "programAlias" | "args"))
    }) {
        return Err("NODE_TERMINAL_ARGUMENTS_INVALID：仅接受programAlias/args，不能传入绝对路径、权限、cwd、网络或安装身份".into());
    }
    let program_alias = args
        .get("programAlias")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or("NODE_PROGRAM_SELECTION_INVALID")?;
    let raw_args = args
        .get("args")
        .and_then(Value::as_array)
        .ok_or("NODE_TERMINAL_ARGS_INVALID")?;
    if raw_args.len() > 256 {
        return Err("NODE_TERMINAL_ARGS_TOO_LARGE".into());
    }
    let command_args = raw_args
        .iter()
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or("NODE_TERMINAL_ARGS_INVALID")
        })
        .collect::<Result<Vec<_>, _>>()?;
    let selected_program = command_config::resolve(config, program_alias)?;
    let installation_id = config
        .get("selectedInstallationId")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or("VERIFIER_CONFIGURATION_UNAVAILABLE:INSTALLATION_NOT_CONFIGURED")?;
    let cwd_hash = orch::store::hash(cwd.to_string_lossy().as_bytes());
    let program_hash = selected_program.identity["sha256"]
        .as_str()
        .ok_or("NODE_PROGRAM_IDENTITY_INVALID")?;
    let approval_args = json!({"programAlias":program_alias,"programHash":program_hash,
        "installationId":installation_id,"args":command_args,"cwdHash":cwd_hash});
    live()?;
    tool_approvals::check_active_with(source.as_ref(), authority, true)?;
    let installation =
        source.with_conn(|conn| verifier::verified_installation_handle(conn, installation_id))?;
    if requires_approval {
        tool_approvals::await_decision_with_source(
            source.as_ref(),
            authority,
            rpc_id,
            "terminal:managed_command",
            &approval_args,
            deadline,
            cancel.clone(),
            live,
        )?;
    }
    live()?;
    tool_approvals::check_active_with(source.as_ref(), authority, true)?;
    source.with_conn(|conn| verifier::installation_is_current(conn, &installation))?;
    command_config::verify(config, &selected_program)?;
    let program = selected_program.program;
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err("VERIFIER_DEADLINE_EXPIRED：未启动受管命令".into());
    }
    let authority_for_runner = authority.clone();
    let runner_source = source.clone();
    let live_check = Arc::new(move || {
        tool_approvals::check_active_with(runner_source.as_ref(), &authority_for_runner, true)
    });
    let cancel_check = cancel.clone();
    let cancel = Arc::new(move || {
        closing.load(Ordering::SeqCst)
            || *cancel_check.borrow()
            || cancel_check.has_changed().is_err()
    });
    let network = if matches!(orch::executors::permission(config), Some("full")) {
        HostNetworkPolicy::Allowed
    } else {
        HostNetworkPolicy::Disabled
    };
    let request = ManagedCommandRequest {
        program,
        args: command_args,
        cwd: cwd.to_path_buf(),
        deadline: std::time::Instant::now() + remaining,
        max_output_bytes: 8 * 1024 * 1024,
        shell: None,
    };
    let managed = execution::delivery::managed_command::run_managed_command(
        request,
        ManagedNodeAuthority {
            live_check,
            installation_current: Arc::new(move |handle| {
                source.with_conn(|conn| verifier::installation_is_current(conn, handle))
            }),
            cancel,
            installation,
            network,
        },
    )?;
    Ok(managed_receipt_json(managed))
}

#[allow(clippy::too_many_arguments)]
fn call_user<S: ConnectionSource, I: McpInvoker>(
    source: &S,
    invoker: &I,
    tool: &UserTool,
    args: &Value,
    authority: &Authority,
    rpc_id: &str,
    deadline: Instant,
    cancel: watch::Receiver<bool>,
    live: &dyn Fn() -> Result<(), String>,
    uncertain: &AtomicBool,
) -> Result<Value, String> {
    live()?;
    mcp_check(source, tool)?;
    tool_approvals::check_active_with(source, authority, true)?;
    let unresolved: bool = source.with_conn(|conn| conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM orchestration_event e WHERE e.projectId=?1 AND e.runId=?2 AND e.nodeRunId=?3 AND e.eventType='node_mcp_call_state'
         AND json_extract(e.payloadJson,'$.executionAttemptId')=?4
         AND (json_extract(e.payloadJson,'$.state')='unknown' OR (json_extract(e.payloadJson,'$.state')='started'
         AND NOT EXISTS(SELECT 1 FROM orchestration_event ended WHERE ended.projectId=e.projectId AND ended.runId=e.runId AND ended.nodeRunId=e.nodeRunId AND ended.eventType=e.eventType
         AND json_extract(ended.payloadJson,'$.callId')=json_extract(e.payloadJson,'$.callId')
         AND json_extract(ended.payloadJson,'$.state') IN ('completed','failed','blocked','cancelled','unknown')))))",
        params![authority.project_id,authority.run_id,authority.node_run_id,authority.execution_attempt_id], |row|row.get(0))
        .map_err(|_| "NODE_MCP_CALL_LEDGER_UNAVAILABLE".into()))?;
    if unresolved {
        uncertain.store(true, Ordering::SeqCst);
        return Err(
            "NODE_MCP_PREVIOUS_RESULT_UNKNOWN：本次尝试有未核副作用，禁止以新调用ID自动重放".into(),
        );
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "NODE_MCP_RUNTIME_UNAVAILABLE")?;
    let identity = orch::store::hash(
        serde_json::to_vec(&(authority, rpc_id, &tool.server, &tool.original, args))
            .map_err(|_| "NODE_MCP_CALL_IDENTITY_INVALID")?,
    );
    let event = |state: &str, reason: Option<&str>, result: Option<&Value>| {
        source.with_conn(|conn| {
            orch::store::event(
                conn,
                &authority.project_id,
                None,
                Some(&authority.run_id),
                Some(&authority.node_run_id),
                "node_mcp_call_state",
                json!({"callId":identity,"executionAttemptId":authority.execution_attempt_id,
                "rpcId":rpc_id,"serverId":tool.server,"toolName":tool.original,
                    "configurationHash":tool.fingerprint,"state":state,"reason":reason,
                    "outcomeScope":if reason.is_some_and(|reason|reason.contains("MCP_AUTH_REFRESH")){"oauth_refresh"}else{"tool_call"},
                    "toolCallSent":if reason.is_some_and(|reason|reason.contains("MCP_AUTH_REFRESH")){Value::Bool(false)}else{Value::Null},
                "resultHash":result.map(|value| orch::store::hash(value.to_string())),
                "localTransportFinished":state != "started" && state != "stopping",
                "cleanupComplete":state != "started" && state != "stopping"
                    && !reason.is_some_and(|reason| reason.contains("MCP_CLEANUP_INCOMPLETE")),
                "automaticReplayAllowed":false}),
            )
        })
    };
    // Persist before dispatch. Failure to track a potentially writing request is
    // a preflight failure, never a reason to invoke the server without a receipt.
    event("started", None, None)?;
    let result = runtime.block_on(async {
        let (stop, stopped) = watch::channel(false);
        let call = invoker.invoke(&tool.server, &tool.original, args.clone(), stopped, deadline, &tool.fingerprint);
        tokio::pin!(call);
        let monitor = async {
            loop {
                if *cancel.borrow() || cancel.has_changed().is_err() || Instant::now() >= deadline {
                    return "NODE_MCP_CANCELLED_OR_DEADLINE";
                }
                if tool_approvals::check_active_with(source, authority, true).is_err()
                    || mcp_check(source, tool).is_err() || live().is_err() {
                    return "NODE_MCP_AUTHORITY_OR_CONFIG_CHANGED";
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        };
        tokio::pin!(monitor);
        tokio::select! {
            biased;
            reason = &mut monitor => {
                let _ = stop.send(true);
                let tracked = event("stopping", Some(reason), None);
                // Deadline stops new business work, not cleanup ownership. The
                // production MCP client bounds HTTP I/O and reaps its stdio
                // child. Await that terminal state; never drop/detach it at 2s.
                let completion = (&mut call).await;
                tracked?;
                let local_result = completion.err().unwrap_or_else(|| "MCP_CANCELLED_UNKNOWN".into());
                Err(format!("{reason}：本地MCP调用已收尾；{local_result}；外部副作用需对账，禁止自动重放"))
            }
            result = &mut call => {
                let result = result?;
                let value: Value = serde_json::from_str(&result.content).map_err(|_| "NODE_MCP_RECEIPT_INVALID")?;
                if result.is_error && value.get("isError").and_then(Value::as_bool) != Some(true) {
                    return Ok(json!({"isError":true,"content":[{"type":"text","text":result.content}],"structuredContent":value}));
                }
                Ok(value)
            }
        }
    });
    let state = match &result {
        Ok(value) if value.get("isError").and_then(Value::as_bool) != Some(true) => "completed",
        Ok(_) => "failed",
        Err(error)
            if error.contains("MCP_UNKNOWN")
                || error.contains("MCP_CANCELLED_UNKNOWN")
                || error.starts_with("NODE_MCP_RECEIPT_INVALID") =>
        {
            "unknown"
        }
        Err(error) if error.contains("MCP_CANCELLED") => "cancelled",
        Err(_) => "blocked",
    };
    if state == "unknown" {
        uncertain.store(true, Ordering::SeqCst);
    }
    event(
        state,
        result.as_ref().err().map(String::as_str),
        result.as_ref().ok(),
    )
    .map_err(|_| {
        uncertain.store(true, Ordering::SeqCst);
        "NODE_MCP_TERMINAL_RECEIPT_UNAVAILABLE：调用已收尾但持久回执失败，禁止自动重放"
    })?;
    result
}

pub(crate) struct NodeBroker {
    pub(crate) gateway: transport::ScopedGatewayGuard,
    pub(crate) names: Vec<String>,
    uncertain: Arc<AtomicBool>,
    closing: Arc<AtomicBool>,
}

impl NodeBroker {
    /// Join every outstanding call before considering the CLI's final message.
    /// A model cannot turn an unknown side effect into a successful node by
    /// ignoring its tool error. This also covers calls still running at CLI exit.
    pub(crate) fn finish(self) -> Result<(), String> {
        let Self {
            gateway,
            uncertain,
            closing,
            ..
        } = self;
        closing.store(true, Ordering::SeqCst);
        drop(gateway);
        if uncertain.load(Ordering::SeqCst) {
            Err("NODE_TOOL_RESULT_UNKNOWN：本次节点仍有未核副作用，禁止自动重放或声明成功".into())
        } else {
            Ok(())
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn start(
    app: &tauri::AppHandle,
    pid: &str,
    rid: &str,
    node: &NodeRun,
    config: &Value,
    cwd: &Path,
    call_id: &str,
    reverse: bool,
    deadline: Instant,
    cancel: watch::Receiver<bool>,
) -> Result<NodeBroker, String> {
    let authority = Authority {
        project_id: pid.into(),
        run_id: rid.into(),
        node_run_id: node.id.clone(),
        node_attempt: node.attempt,
        execution_attempt_id: call_id.into(),
    };
    let readonly = node_readonly(config) || reverse;
    let platform = super::NodePlatformTools::new(pid, readonly)?;
    start_with(
        Arc::new(HostConnection),
        Arc::new(HostMcpInvoker { app: app.clone() }),
        authority,
        config,
        cwd,
        reverse,
        deadline,
        cancel,
        Some(platform),
    )
}

fn node_readonly(config: &Value) -> bool {
    config
        .get("readOnly")
        .is_some_and(|v| v != &Value::Bool(false))
        || matches!(
            orch::executors::permission(config),
            Some("plan" | "readonly" | "readOnly")
        )
}

#[allow(clippy::too_many_arguments)]
fn start_with<S: ConnectionSource, I: McpInvoker>(
    source: Arc<S>,
    invoker: Arc<I>,
    authority: Authority,
    config: &Value,
    cwd: &Path,
    reverse: bool,
    deadline: Instant,
    cancel: watch::Receiver<bool>,
    platform: Option<super::NodePlatformTools>,
) -> Result<NodeBroker, String> {
    tool_approvals::check_configuration_with(source.as_ref(), &authority, config)?;
    let readonly = node_readonly(config);
    let closing = Arc::new(AtomicBool::new(false));
    let checked_closing = closing.clone();
    let checked_authority = authority.clone();
    let checked_source = source.clone();
    let check_cancel = cancel.clone();
    let check: transport::ScopeCheck = Arc::new(move || {
        if checked_closing.load(Ordering::SeqCst)
            || *check_cancel.borrow()
            || check_cancel.has_changed().is_err()
            || Instant::now() >= deadline
        {
            return Err("NODE_TOOL_CANCELLED_OR_DEADLINE".into());
        }
        tool_approvals::check_active_with(checked_source.as_ref(), &checked_authority, false)
    });
    check()?;
    let prefix = format!(".nestcraft/orchestration-runs/{}", authority.run_id);
    let files = orch::execution_tools::ExecutionFiles::new_with_scope(
        cwd,
        readonly,
        reverse,
        Some(&prefix),
        check.clone(),
    )?;
    let (user, skipped) = source.with_conn(|conn| user_catalog(conn, readonly || reverse))?;
    source.with_conn(|conn| orch::store::event(conn, &authority.project_id, None, Some(&authority.run_id), Some(&authority.node_run_id),
        "node_tool_capabilities", json!({"executionAttemptId":authority.execution_attempt_id,"skipped":skipped,"userToolCount":user.len(),"readonly":readonly})))?;
    let mut names = files
        .catalog()
        .as_array()
        .ok_or("NODE_FILE_CATALOG_INVALID")?
        .iter()
        .map(|tool| {
            tool["name"]
                .as_str()
                .map(str::to_owned)
                .ok_or("NODE_FILE_CATALOG_INVALID")
        })
        .collect::<Result<Vec<_>, _>>()?;
    if let Some(platform) = &platform {
        names.extend(platform.names()?);
    }
    names.extend(user.keys().cloned());
    if !readonly && !reverse {
        names.push("managed_command".into());
    }
    let requires_approval = !matches!(orch::executors::permission(config), Some("agent" | "full"));
    let call_cancel = cancel.clone();
    let broker_config = config.clone();
    let broker_cwd = cwd.to_path_buf();
    let uncertain = Arc::new(AtomicBool::new(false));
    let call_uncertain = uncertain.clone();
    let call_closing = closing.clone();
    let dispatch: transport::ScopeDispatch = Arc::new(move |message, live| {
        match message["method"].as_str().unwrap_or("") {
            "initialize" => Ok(
                json!({"protocolVersion":message["params"]["protocolVersion"].as_str().unwrap_or("2024-11-05"),"capabilities":{"tools":{}},"serverInfo":{"name":"nestcraft_node","version":"2"}}),
            ),
            "ping" => Ok(json!({})),
            "tools/list" => {
                let mut list = files
                    .catalog()
                    .as_array()
                    .cloned()
                    .ok_or("NODE_FILE_CATALOG_INVALID")?;
                if let Some(platform) = &platform {
                    list.extend(
                        platform
                            .catalog()?
                            .as_array()
                            .cloned()
                            .ok_or("NODE_PLATFORM_CATALOG_INVALID")?,
                    );
                }
                for tool in user.values() {
                    mcp_check(source.as_ref(), tool)?;
                    list.push(tool.definition.clone());
                }
                if !readonly && !reverse {
                    list.push(managed_tool_definition_for(&broker_config));
                }
                Ok(json!({"tools":list}))
            }
            "tools/call" => {
                // Return errors as MCP results too, so the gateway caches the receipt
                // for a repeated RPC id and never replays an uncertain side effect.
                let result = (|| -> Result<Value, String> {
                    let name = message["params"]["name"]
                        .as_str()
                        .ok_or("NODE_TOOL_NAME_INVALID")?;
                    let args = message["params"]
                        .get("arguments")
                        .filter(|v| v.is_object())
                        .ok_or("NODE_TOOL_ARGUMENTS_INVALID")?;
                    let writes = name == "managed_command"
                        || user.contains_key(name)
                        || platform_agent::is_write_tool(name);
                    tool_approvals::check_active_with(source.as_ref(), &authority, writes)?;
                    live()?;
                    if name == "managed_command" {
                        if readonly || reverse {
                            return Err(
                                "NODE_TERMINAL_READ_ONLY：只读/计划/逆向受限节点不能执行受管命令"
                                    .into(),
                            );
                        }
                        let result = run_managed_command_call(
                            source.clone(),
                            &broker_config,
                            &broker_cwd,
                            &authority,
                            &message["id"].to_string(),
                            args,
                            deadline,
                            call_cancel.clone(),
                            requires_approval,
                            live,
                            call_closing.clone(),
                        );
                        if let Err(error) = &result {
                            if is_managed_preflight_error(error) {
                                return Ok(managed_blocked_result(error));
                            }
                        }
                        if result.as_ref().is_ok_and(|value| {
                            value["structuredContent"]["status"] == "unknown"
                                || value["structuredContent"]["treeStopped"] == false
                                || value["structuredContent"]["cleanupComplete"] == false
                        }) {
                            call_uncertain.store(true, Ordering::SeqCst);
                        }
                        return result;
                    }
                    let target = if let Some(tool) = user.get(name) {
                        format!("mcp:{}:{}:{}", tool.server, tool.original, tool.fingerprint)
                    } else if orch::EXECUTION_FILE_TOOLS.contains(&name) {
                        name.to_owned()
                    } else {
                        format!("platform:{name}")
                    };
                    let approve = || {
                        let approval_live = || {
                            live()?;
                            tool_approvals::check_active_with(source.as_ref(), &authority, writes)?;
                            if let Some(tool) = user.get(name) {
                                mcp_check(source.as_ref(), tool)?;
                            }
                            Ok(())
                        };
                        approval_live()?;
                        if writes && requires_approval {
                            tool_approvals::await_decision_with_source(
                                source.as_ref(),
                                &authority,
                                &message["id"].to_string(),
                                &target,
                                args,
                                deadline,
                                call_cancel.clone(),
                                &approval_live,
                            )?;
                        }
                        approval_live()
                    };
                    if let Some(tool) = user.get(name) {
                        approve()?;
                        mcp_check(source.as_ref(), tool)?;
                        call_user(
                            source.as_ref(),
                            invoker.as_ref(),
                            tool,
                            args,
                            &authority,
                            &message["id"].to_string(),
                            deadline,
                            call_cancel.clone(),
                            live,
                            call_uncertain.as_ref(),
                        )
                    } else if orch::EXECUTION_FILE_TOOLS.contains(&name) {
                        approve()?;
                        files.call(name, args)
                    } else {
                        platform
                            .as_ref()
                            .ok_or("NODE_PLATFORM_TOOL_DENIED")?
                            .call_checked(name, args, &approve)
                    }
                })();
                Ok(mcp_call_result(result))
            }
            "resources/list" => Ok(json!({"resources":[]})),
            "resources/templates/list" => Ok(json!({"resourceTemplates":[]})),
            _ => Err("NODE_TOOL_METHOD_DENIED".into()),
        }
    });
    Ok(NodeBroker {
        gateway: transport::start_scoped(cancel, deadline, check, dispatch)?,
        names,
        uncertain,
        closing,
    })
}

#[cfg(test)]
#[path = "node_tool_broker_transport_tests.rs"]
mod transport_tests; // integration fixture source is part of the crate test fingerprint

#[cfg(test)]
mod tests {
    use super::*;

    fn receipt(
        status: ManagedCommandStatus,
    ) -> execution::delivery::managed_command::ManagedCommandReceipt {
        execution::delivery::managed_command::ManagedCommandReceipt {
            status,
            phase: verifier::ManagedExecutionPhase::Complete,
            exit_code: Some(0),
            stdout: b"real captured stdout".to_vec(),
            stderr: b"real captured stderr".to_vec(),
            output_complete: true,
            output_truncated: false,
            tree_stopped: true,
            executed: true,
            unknown_reason: None,
            cleanup_complete: true,
            cleanup_error: None,
        }
    }

    #[test]
    fn managed_receipts_report_only_complete_success_as_mcp_success() {
        for status in [
            ManagedCommandStatus::Failed,
            ManagedCommandStatus::Cancelled,
            ManagedCommandStatus::Unknown,
            ManagedCommandStatus::Blocked,
        ] {
            let value = managed_receipt_json(receipt(status));
            assert_eq!(value["isError"], true, "{status:?}");
            assert_eq!(value["structuredContent"]["stdout"], "real captured stdout");
            assert_eq!(
                serde_json::from_str::<Value>(value["content"][0]["text"].as_str().unwrap())
                    .unwrap(),
                value["structuredContent"]
            );
        }
        let success = managed_receipt_json(receipt(ManagedCommandStatus::Succeeded));
        assert_eq!(success["isError"], false);
        assert_eq!(success["structuredContent"]["phase"], "complete");
        for incomplete in ["exit", "output", "tree", "executed", "cleanup"] {
            let mut value = receipt(ManagedCommandStatus::Succeeded);
            match incomplete {
                "exit" => value.exit_code = Some(7),
                "output" => value.output_complete = false,
                "tree" => value.tree_stopped = false,
                "executed" => value.executed = false,
                _ => {
                    value.cleanup_complete = false;
                    value.cleanup_error = Some("cleanup failed".into());
                }
            }
            assert_eq!(managed_receipt_json(value)["isError"], true, "{incomplete}");
        }
    }

    #[test]
    fn unknown_tools_are_writes_and_cached_catalog_is_strict() {
        assert!(platform_agent::is_write_tool("user_mcp_0123"));
        let conn = Connection::open_in_memory().unwrap();
        assert!(user_catalog(&conn, false).is_err());
        conn.execute_batch("CREATE TABLE mcp_server(id TEXT,name TEXT,transport TEXT,toolsJson TEXT,enabled INTEGER,command TEXT,argsJson TEXT,envJson TEXT,url TEXT,authMode TEXT,authRevision INTEGER,allowInsecureLocalTls INTEGER,authStatus TEXT); INSERT INTO mcp_server VALUES('s','synthetic','stdio','broken',1,'never-launched-fixture',NULL,NULL,NULL,'oauth',0,0,'none');").unwrap();
        assert!(user_catalog(&conn, false).is_err());
        let (tools, skipped) = user_catalog(&conn, true).unwrap();
        assert!(tools.is_empty());
        assert_eq!(skipped.len(), 1);
        conn.execute(
            "UPDATE mcp_server SET toolsJson=?1",
            params![json!([{"name":"update_record","inputSchema":{"type":"object"}}]).to_string()],
        )
        .unwrap();
        let (tools, _) = user_catalog(&conn, false).unwrap();
        assert_eq!(tools.len(), 1);
        let first = tools.values().next().unwrap();
        assert!(first.definition["name"]
            .as_str()
            .unwrap()
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')));
        let before = first.fingerprint.clone();
        conn.execute("UPDATE mcp_server SET authRevision=1", [])
            .unwrap();
        assert_ne!(before, server_fingerprint(&conn, "s").unwrap());
        let revision_fingerprint = server_fingerprint(&conn, "s").unwrap();
        conn.execute(
            "UPDATE mcp_server SET authMode='none', allowInsecureLocalTls=1",
            [],
        )
        .unwrap();
        assert_ne!(
            revision_fingerprint,
            server_fingerprint(&conn, "s").unwrap()
        );
        conn.execute("UPDATE mcp_server SET enabled=0", []).unwrap();
        assert!(server_fingerprint(&conn, "s").is_err());
    }

    #[test]
    fn broker_errors_remain_mcp_errors_and_never_become_success() {
        let rejected = mcp_call_result(Err("permission_denied：节点工具操作已拒绝".into()));
        assert_eq!(rejected["isError"], true);
        assert_eq!(
            mcp_error_text(&rejected),
            Some("permission_denied：节点工具操作已拒绝")
        );
        let blocked = mcp_call_result(Ok(json!({
            "isError": true,
            "content": [{"type":"text","text":"VERIFIER_CONFIGURATION_UNAVAILABLE"}],
        })));
        assert_eq!(
            mcp_error_text(&blocked),
            Some("VERIFIER_CONFIGURATION_UNAVAILABLE")
        );
        assert!(mcp_call_result(Ok(json!({"status":"succeeded"})))
            .get("isError")
            .is_none());
    }

    #[test]
    fn broker_target_and_argument_replay_are_not_equivalent() {
        let first = json!({"server":"mcp-a","tool":"update_record","arguments":{"id":"1","status":"queued"}});
        let second =
            json!({"server":"mcp-a","tool":"update_record","arguments":{"id":"1","status":"done"}});
        let first_hash = orch::store::hash(serde_json::to_vec(&first).unwrap());
        let second_hash = orch::store::hash(serde_json::to_vec(&second).unwrap());
        assert_ne!(
            first_hash, second_hash,
            "parameter tampering must produce a new approval identity"
        );
        let different_server = json!({"server":"mcp-b","tool":"update_record","arguments":{"id":"1","status":"queued"}});
        assert_ne!(
            first_hash,
            orch::store::hash(serde_json::to_vec(&different_server).unwrap())
        );
    }
}
