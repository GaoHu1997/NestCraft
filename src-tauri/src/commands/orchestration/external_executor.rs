//! CR-155：在编排 attempt 范围内复用已签发的 ACP 外部执行器驱动。
//!
//! 该 runner 不创建普通聊天 session，不持久化原生 session，也不构造平台工具。
//! 调度宿主负责提供已授权的 MCP server、allowed patterns、事件与审批 sink。

use crate::commands::{
    dispatch::external_config,
    executor_capabilities::{self, ProviderSelection},
    external_chat::driver::{ApprovalSink, DriverResult, DriverSpec, EventSink, PreparedDriver},
    sdk,
};
use serde_json::Value;
use std::{fs::OpenOptions, path::Path};
use tokio::{sync::watch, time::Instant};

const NO_PLATFORM_TOOLS: &str = "mcp__nestcraft_disabled__*";

#[derive(Debug, PartialEq, Eq)]
struct TaskSelection {
    executor_id: String,
    provider_id: String,
    model_id: String,
    effort: Option<String>,
    permission: Option<String>,
}

fn required_text(config: &Value, key: &str) -> Result<String, String> {
    config
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty() && !value.chars().any(char::is_control))
        .map(str::to_owned)
        .ok_or_else(|| format!("编排执行配置缺少有效的 {key}"))
}

fn optional_text(config: &Value, key: &str) -> Result<Option<String>, String> {
    match config.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.is_empty() => Ok(None),
        Some(Value::String(value)) if !value.chars().any(char::is_control) => {
            Ok(Some(value.clone()))
        }
        _ => Err(format!("编排执行配置中的 {key} 无效")),
    }
}

fn task_selection(config: &Value) -> Result<TaskSelection, String> {
    Ok(TaskSelection {
        executor_id: required_text(config, "cli")?,
        provider_id: required_text(config, "providerId")?,
        model_id: required_text(config, "model")?,
        effort: optional_text(config, "effort")?,
        permission: optional_text(config, "permission")?,
    })
}

fn validate_attempt_id(attempt_id: &str) -> Result<(), String> {
    if attempt_id.trim().is_empty()
        || attempt_id.len() > 1024
        || attempt_id.chars().any(char::is_control)
    {
        return Err("编排 attempt 身份无效".into());
    }
    Ok(())
}

fn validate_mcp_bindings(
    servers: &[Value],
    allowed_patterns: &[String],
) -> Result<Vec<String>, String> {
    let mut patterns = if allowed_patterns.is_empty() && servers.is_empty() {
        vec![NO_PLATFORM_TOOLS.to_owned()]
    } else {
        allowed_patterns.to_vec()
    };

    if patterns.is_empty()
        || patterns.iter().any(|pattern| {
            if pattern == NO_PLATFORM_TOOLS {
                return false;
            }
            let Some(name) = pattern
                .strip_prefix("mcp__")
                .and_then(|value| value.strip_suffix("__*"))
            else {
                return true;
            };
            name.is_empty()
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        })
    {
        return Err("编排 MCP 工具范围无效".into());
    }

    let mut names = Vec::with_capacity(servers.len());
    for server in servers {
        let name = server
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| {
                !name.is_empty()
                    && name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
            .ok_or("编排 MCP server 缺少有效名称")?;
        let required_pattern = format!("mcp__{name}__*");
        if !patterns.iter().any(|pattern| pattern == &required_pattern) {
            return Err("编排 MCP server 未包含在本次工具范围内".into());
        }
        names.push(name.to_owned());
    }

    patterns.sort();
    patterns.dedup();
    names.sort();
    if names.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("编排 MCP server 名称重复".into());
    }
    names.dedup();
    let expected = if names.is_empty() {
        vec![NO_PLATFORM_TOOLS.to_owned()]
    } else {
        names.iter().map(|name| format!("mcp__{name}__*")).collect()
    };
    if patterns != expected {
        return Err("编排 MCP server 与本次工具范围不一致".into());
    }
    Ok(patterns)
}

fn check_deadline(deadline: Instant) -> Result<(), String> {
    if Instant::now() >= deadline {
        Err("timeout：编排节点执行截止时间已到".into())
    } else {
        Ok(())
    }
}

fn check_cancel(cancel: &watch::Receiver<bool>) -> Result<(), String> {
    if cancel.has_changed().is_err() {
        return Err("cancelled：编排取消状态通道已关闭".into());
    }
    if *cancel.borrow() {
        return Err("cancelled：编排节点已停止".into());
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AbortState {
    Requested,
    Closed,
}

async fn wait_for_abort(mut cancel: watch::Receiver<bool>) -> AbortState {
    if *cancel.borrow() {
        return AbortState::Requested;
    }
    loop {
        match cancel.changed().await {
            Ok(()) if *cancel.borrow() => return AbortState::Requested,
            Ok(()) => continue,
            Err(_) => return AbortState::Closed,
        }
    }
}

/// 每个 attempt 使用独立外部 profile，锁文件只排斥同一个 profile 的并发 owner。
fn profile_lock(root: &Path) -> Result<std::fs::File, String> {
    let root = root
        .canonicalize()
        .map_err(|_| "执行器 attempt 目录不可用")?;
    let path = root.join(".nestcraft-session-owner.lock");
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000).share_mode(3);
    }
    let file = options.open(&path).map_err(|_| "执行器 attempt 锁不可用")?;
    if !file
        .metadata()
        .map_err(|_| "执行器 attempt 锁不可用")?
        .is_file()
        || path.canonicalize().ok().as_ref() != Some(&path)
    {
        return Err("执行器 attempt 锁身份无效".into());
    }
    file.try_lock()
        .map_err(|_| "该编排 attempt profile 仍由另一进程使用")?;
    Ok(file)
}

fn resolve_selection(
    selection: &TaskSelection,
) -> Result<(sdk::ExternalInstanceLease, ProviderSelection), String> {
    let root = crate::storage_layout::root()?;
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("执行器数据库不可用")?;

    executor_capabilities::ensure_external_chat_release(conn, &selection.executor_id)?;
    let readiness = sdk::executor_readiness(conn, &selection.executor_id)?;
    let instance = readiness
        .instance
        .as_ref()
        .ok_or("executorNotInstalled：请先安装并检测执行器")?;
    if !crate::commands::external_chat::driver::supports_release(
        &selection.executor_id,
        &instance.version,
    ) {
        return Err("adapterReleaseUnavailable：当前执行器版本未签发 ACP runner 合同".into());
    }
    let lease = sdk::lease_external_instance(
        conn,
        &root,
        &selection.executor_id,
        &instance.instance_id,
        readiness.revision,
    )?;
    let provider = executor_capabilities::resolve_provider_selection(
        conn,
        &selection.executor_id,
        &selection.provider_id,
        &selection.model_id,
        selection.effort.as_deref(),
    )?;
    Ok((lease, provider))
}

/// 运行一个由编排宿主授权的外部执行器 attempt。
///
/// 输入 MCP 与工具范围必须由宿主针对 project/run/attempt 构造；runner 不读取真实会话，
/// 不调用普通会话的 `prepare_platform_tools`，也不把完整宿主环境复制给 MCP。
pub(super) async fn execute(
    app: &tauri::AppHandle,
    config: &Value,
    prompt: &str,
    cwd: &Path,
    attempt_id: &str,
    mcp_servers: Vec<Value>,
    allowed_patterns: Vec<String>,
    approvals: ApprovalSink,
    deadline: Instant,
    cancel: watch::Receiver<bool>,
    events: EventSink,
) -> Result<DriverResult, String> {
    validate_attempt_id(attempt_id)?;
    let task = task_selection(config)?;
    let patterns = validate_mcp_bindings(&mcp_servers, &allowed_patterns)?;
    check_deadline(deadline)?;
    check_cancel(&cancel)?;

    let cwd = cwd.canonicalize().map_err(|_| "编排执行工作目录不可访问")?;
    if !cwd.is_dir() {
        return Err("编排执行工作目录无效".into());
    }

    // DB/readiness/provider/lease 都在短同步区内完成；不得跨 await 持有连接锁。
    let (lease, selection) = resolve_selection(&task)?;
    check_deadline(deadline)?;
    check_cancel(&cancel)?;

    let data_root = crate::storage_layout::root()?;
    let (provider_config, route_lease) = external_config::prepare_provider_with_tools_for_attempt(
        &selection,
        &data_root,
        attempt_id,
        task.permission.as_deref(),
        app,
        &patterns,
        &cancel,
    )?;
    let owner = profile_lock(&provider_config.profile_dir)?;
    check_deadline(deadline)?;
    check_cancel(&cancel)?;

    let mut args = lease.args_prefix.clone();
    args.extend(provider_config.args.clone());
    let spec = DriverSpec {
        executor_id: selection.executor_id.clone(),
        program: lease.program.clone(),
        args,
        cwd,
        env: provider_config.env.clone(),
        strip_prefixes: provider_config.strip_prefixes.clone(),
        exact_model: provider_config.expected_model.clone(),
        effort: provider_config.expected_effort.clone(),
        mode: provider_config.expected_mode.clone(),
        mcp_servers,
    };

    // prepare 的 async future 被 deadline/cancel 截断时，局部 PreparedDriver/Child 立即 drop。
    let prepare_cancel = cancel.clone();
    let prepare = PreparedDriver::prepare(spec, None, prepare_cancel, events, approvals);
    tokio::pin!(prepare);
    let abort = wait_for_abort(cancel.clone());
    tokio::pin!(abort);
    let mut driver = tokio::select! {
        biased;
        state = &mut abort => {
            return Err(match state {
                AbortState::Requested => "cancelled：编排节点已停止".into(),
                AbortState::Closed => "cancelled：编排取消状态通道已关闭".into(),
            });
        }
        result = tokio::time::timeout_at(deadline, &mut prepare) => match result {
            Ok(Ok(driver)) => driver,
            Ok(Err(error)) => return Err(error.message),
            Err(_) => return Err("timeout：执行器初始化超过节点截止时间".into()),
        },
    };

    // CR-222：编排节点与运行均不设时长上限。本轮等待沿用节点截止（无上限时为远未来哨兵），
    // 不再套用普通会话的固定 1200 秒 turn 上限；仍可被 abort / 手动停止取消。
    let prompt_result = match tokio::time::timeout_at(
        deadline,
        driver.prompt_until(prompt, cancel.clone(), deadline),
    )
    .await
    {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(error)) => Err(error.message),
            Err(_) => Err("timeout：执行器请求超过编排节点截止时间".into()),
        };

    // 先终止/回收本 attempt 子进程，再释放 profile owner、provider config 与 SDK lease。
    drop(driver);
    drop(owner);
    drop(provider_config);
    drop(route_lease);
    drop(lease);

    // A completed driver turn can race a cancellation signal at the orchestration
    // boundary; do not publish success after the host has already revoked the attempt.
    check_cancel(&cancel)?;
    prompt_result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_exact_executor_and_model_identity_without_fallback() {
        let parsed = task_selection(&json!({
            "cli":"kimi",
            "providerId":"provider-7",
            "model":"model/precise",
            "effort":"high",
            "permission":"default"
        }))
        .unwrap();
        assert_eq!(parsed.executor_id, "kimi");
        assert_eq!(parsed.provider_id, "provider-7");
        assert_eq!(parsed.model_id, "model/precise");
        assert_eq!(parsed.effort.as_deref(), Some("high"));
        assert_eq!(parsed.permission.as_deref(), Some("default"));
        assert!(task_selection(&json!({
            "cli":"kimi",
            "providerId":"provider-7",
            "model":""
        }))
        .is_err());
    }

    #[test]
    fn validates_attempt_identity_and_mcp_scope() {
        assert!(validate_attempt_id("attempt-123").is_ok());
        assert!(validate_attempt_id("\n").is_err());
        assert!(validate_attempt_id(&"x".repeat(1025)).is_err());

        let servers = vec![json!({"name":"nc-review","command":"runner"})];
        let allowed = vec!["mcp__nc-review__*".to_owned()];
        assert_eq!(validate_mcp_bindings(&servers, &allowed).unwrap(), allowed);
        assert!(validate_mcp_bindings(&servers, &[]).is_err());
        assert!(validate_mcp_bindings(
            &servers,
            &["mcp__nc-review__*".into(), "mcp__unbound__*".into()]
        )
        .is_err());
        assert!(validate_mcp_bindings(&[], &[])
            .unwrap()
            .contains(&NO_PLATFORM_TOOLS.into()));
    }

    #[test]
    fn refuses_expired_attempt_deadline() {
        let expired = Instant::now() - std::time::Duration::from_millis(1);
        assert!(check_deadline(expired).is_err());
        assert!(check_deadline(Instant::now() + std::time::Duration::from_secs(1)).is_ok());
    }
}
