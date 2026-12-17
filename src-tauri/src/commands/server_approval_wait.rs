//! CR-141 / FEAT-017：宿主把原审批绑定到父轮工具调用后，等待同一请求的真实结果。
//! 本模块从不提交或执行远程命令，也不根据模型参数授予审批权。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::watch;

/// 只能由宿主从已提交的真实审批取得；字段私有，不能由IPC／工具JSON构造。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ApprovalWaitBinding {
    request_id: String,
    project_id: Option<String>,
    session_id: String,
    turn_id: String,
    tool_call_id: String,
}

struct ActiveApproval {
    binding: ApprovalWaitBinding,
    abort: watch::Receiver<bool>,
}

fn active_approvals() -> &'static Mutex<HashMap<String, ActiveApproval>> {
    static ACTIVE: OnceLock<Mutex<HashMap<String, ActiveApproval>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

struct ActiveApprovalGuard(ApprovalWaitBinding);

impl Drop for ActiveApprovalGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = active_approvals().lock() {
            if active
                .get(&self.0.request_id)
                .is_some_and(|entry| entry.binding == self.0)
            {
                active.remove(&self.0.request_id);
            }
        }
    }
}

fn activate(
    binding: &ApprovalWaitBinding,
    abort: &watch::Receiver<bool>,
) -> Result<ActiveApprovalGuard, String> {
    let mut active = active_approvals()
        .lock()
        .map_err(|_| "审批宿主状态不可用")?;
    if active.contains_key(&binding.request_id) {
        return Err("原审批已有活动等待，未建立第二执行通道".into());
    }
    active.insert(
        binding.request_id.clone(),
        ActiveApproval {
            binding: binding.clone(),
            abort: abort.clone(),
        },
    );
    Ok(ActiveApprovalGuard(binding.clone()))
}

/// GUI决策与最后派发共同核对父轮仍在等待；数据库字段不自行授予宿主存活事实。
pub(crate) fn require_live(conn: &Connection, request_id: &str) -> Result<(), String> {
    with_live(conn, request_id, || Ok(()))
}

/// 同步决定／派发持取消读守卫到数据库写入完成，不在 await 或远程 I/O 中持锁。
pub(crate) fn with_live<T>(
    conn: &Connection,
    request_id: &str,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let source: Option<(Option<String>, Option<String>, Option<String>, Option<String>)> = conn.query_row(
        "SELECT projectId,sessionId,sourceTurnId,sourceToolCallId FROM tool_approval WHERE id=?1 AND operationJson IS NULL",
        [request_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
    ).optional().map_err(|error| error.to_string())?;
    let Some((project_id, session_id, turn_id, tool_call_id)) = source else {
        return action();
    };
    if turn_id.is_none() && tool_call_id.is_none() {
        return action();
    }
    let active = active_approvals()
        .lock()
        .map_err(|_| "审批宿主状态不可用")?;
    let entry = active
        .get(request_id)
        .ok_or("审批原父轮已结束或未建立等待，未执行")?;
    if entry.binding.project_id != project_id
        || Some(&entry.binding.session_id) != session_id.as_ref()
        || Some(&entry.binding.turn_id) != turn_id.as_ref()
        || Some(&entry.binding.tool_call_id) != tool_call_id.as_ref()
        || *entry.abort.borrow()
        || entry.abort.has_changed().is_err()
    {
        return Err("审批原父轮已停止或身份已变化，未执行".into());
    }
    let binding = entry.binding.clone();
    let abort = entry.abort.clone();
    // 先释放等待表，再以 CLI→等待表→取消读守卫的固定顺序执行同步写入。
    drop(active);
    crate::commands::cli_ssh_approval::with_server_authority(conn, request_id, |cli_protected| {
        let active = active_approvals()
            .lock()
            .map_err(|_| "审批宿主状态不可用")?;
        if active
            .get(request_id)
            .is_none_or(|entry| entry.binding != binding)
        {
            return Err("审批原父轮已结束或未建立等待，未执行".into());
        }
        if cli_protected {
            action()
        } else {
            let stopped = abort.borrow();
            if *stopped || abort.has_changed().is_err() {
                return Err("审批原父轮已停止或身份已变化，未执行".into());
            }
            action()
        }
    })
}

/// 来自可信channel的引用只可选择已有绑定，不能借GUI参数重新绑定审批。
pub(crate) fn require_decision_source(
    conn: &Connection,
    request_id: &str,
    scope: Option<(&str, &str, &str)>,
) -> Result<(), String> {
    with_decision_source(conn, request_id, scope, || Ok(()))
}

/// 来源校验与原决定写入共享取消守卫，禁止校验后才写入迟到的批准／拒绝。
pub(crate) fn with_decision_source<T>(
    conn: &Connection,
    request_id: &str,
    scope: Option<(&str, &str, &str)>,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    // 平台提案写入与宿主绑定之间也必须只走会话入口；未绑定时任何入口均不能决定。
    let routed = conn
        .query_row(
            &format!(
                "SELECT {} FROM tool_approval AS a WHERE a.id=?1",
                super::CHAT_APPROVAL_ROUTE
            ),
            [request_id],
            |row| row.get::<_, bool>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some(routed) = routed else {
        return Err("审批请求不存在或已处理".into());
    };
    let Some((session_id, turn_id, tool_call_id)) = scope else {
        return if routed {
            Err("请在发起操作的原会话审批".into())
        } else {
            action()
        };
    };
    if ![request_id, session_id, turn_id, tool_call_id]
        .into_iter()
        .all(valid_id)
    {
        return Err("审批决策来源无效".into());
    }
    let matches: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM tool_approval WHERE id=?1 AND sessionId=?2 AND sourceTurnId=?3
          AND sourceToolCallId=?4 AND operationJson IS NULL AND origin IN ('builtin-tool','server-ai'))",
        params![request_id,session_id,turn_id,tool_call_id], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if !matches {
        return Err("审批不属于当前会话、原轮次或原工具调用".into());
    }
    super::validate_request_scope(conn, request_id)?;
    with_live(conn, request_id, action)
}

/// 事件参数从原提案/冻结目标读取，模型提供的同名字段不进入审批通知。
pub(crate) fn approval_event(
    conn: &Connection,
    binding: &ApprovalWaitBinding,
) -> Result<Value, String> {
    require_binding(conn, binding)?;
    let (command, target, created_at): (String, Option<String>, i64) = conn
        .query_row(
            "SELECT command,targetJson,createdAt FROM tool_approval WHERE id=?1",
            [&binding.request_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| error.to_string())?;
    let mut target: Value = target
        .and_then(|text| serde_json::from_str(&text).ok())
        .ok_or("审批缺少可信冻结目标")?;
    if let Some(target) = target.as_object_mut() {
        target.remove("credentialRevision");
        target.remove("operationEpoch");
    }
    Ok(
        json!({"type":"approvalRequest","source":"server","requestId":binding.request_id,
        "sessionId":binding.session_id,"turnId":binding.turn_id,"toolId":binding.tool_call_id,
        "toolName":"ssh_exec","toolTitle":"服务器命令审批","risk":"远程命令 · 仅本次",
        "inputJson":json!({"target":target,"command":command}).to_string(),
        "expiresAt":created_at.saturating_add(super::APPROVAL_TTL_MS)}),
    )
}

pub(crate) fn settled_event(binding: &ApprovalWaitBinding, status: &str) -> Value {
    settled_result_event(binding, &json!({"status":status}))
}

pub(crate) fn settled_result_event(binding: &ApprovalWaitBinding, view: &Value) -> Value {
    let result_status = view["status"].as_str().unwrap_or("unknown");
    let raw_result = &view["result"]["result"];
    let cancel_reason = if result_status == "cancelled" {
        view["result"]["reason"]
            .as_str()
            .or_else(|| view["cancelReason"].as_str())
    } else {
        view["cancelReason"].as_str()
    };
    let (status, detail) = match result_status {
        "succeeded" => ("allowed", "服务器命令已执行，退出码 0。".to_owned()),
        "failed" => {
            let detail = raw_result["exitCode"]
                .as_i64()
                .map(|code| format!("服务器命令执行失败，退出码 {code}。"))
                .unwrap_or_else(|| "服务器命令在发出前失败。".into());
            ("ended", detail)
        }
        "rejected" => ("denied", "你拒绝了本次服务器操作，命令未执行。".into()),
        "expired" => ("expired", "服务器审批已过期，命令未执行。".into()),
        "cancelled" if cancel_reason.is_some() || view["waitingStopped"] == true => (
            "cancelled",
            cancellation_message(cancel_reason.unwrap_or("parent-stopped"), false),
        ),
        "cancelled" => ("cancelled", "服务器审批已取消，原命令未执行。".into()),
        "invalidated" if view["result"]["reason"] == "notification-undelivered" => (
            "channel_error",
            "服务器审批通知未送达，原命令未执行。".into(),
        ),
        "invalidated" => ("unavailable", "服务器操作授权已失效，原命令未执行。".into()),
        "executing" if view["waitingStopped"] == true => (
            "ended",
            cancellation_message(cancel_reason.unwrap_or("parent-stopped"), true),
        ),
        _ => (
            "ended",
            "原服务器操作的执行结果未知，请核对原审批记录。请勿重放该请求。".into(),
        ),
    };
    json!({"type":"approvalSettled","source":"server","requestId":binding.request_id,
        "sessionId":binding.session_id,"turnId":binding.turn_id,"toolId":binding.tool_call_id,
        "status":status,"detail":detail,"serverStatus":result_status,"decision":view["decision"],
        "executed":view["executed"],"exitCode":raw_result["exitCode"],"cancelReason":cancel_reason})
}

fn cancellation_reason(reason: &str) -> &'static str {
    match reason {
        "cli-request-cancelled" => "cli-request-cancelled",
        "cli-connection-lost" => "cli-connection-lost",
        "cli-run-ended" => "cli-run-ended",
        "cli-child-stopped" => "cli-child-stopped",
        _ => "parent-stopped",
    }
}

fn cancellation_message(reason: &str, dispatched: bool) -> String {
    let cause = match cancellation_reason(reason) {
        "cli-request-cancelled" => "CLI 已取消本次服务器请求",
        "cli-connection-lost" => "CLI 工具连接已断开",
        "cli-run-ended" => "CLI 原轮已结束",
        "cli-child-stopped" => "CLI 子运行已停止",
        _ => "父会话已停止",
    };
    if dispatched {
        format!("{cause}，已停止等待。原命令已派发，请核对其执行结果。请勿重放该请求。")
    } else {
        format!("{cause}，原服务器命令未执行。")
    }
}

pub(super) fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

/// 绑定不产生批准或执行，只阻止另一轮／调用收走同一审批结果。
pub(crate) fn bind_to_turn(
    conn: &Connection,
    request_id: &str,
    project_id: Option<&str>,
    session_id: &str,
    turn_id: &str,
    tool_call_id: &str,
) -> Result<ApprovalWaitBinding, String> {
    if ![request_id, session_id, turn_id, tool_call_id]
        .into_iter()
        .all(valid_id)
        || project_id.is_some_and(|id| !valid_id(id))
    {
        return Err("审批等待身份无效".into());
    }
    super::migrate(conn)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    super::validate_scope(&tx, project_id, session_id, None)?;
    let changed = tx
        .execute(
            "UPDATE tool_approval SET sourceTurnId=?4,sourceToolCallId=?5
         WHERE id=?1 AND sessionId=?2 AND projectId IS ?3
           AND origin IN ('builtin-tool','server-ai')
           AND operationJson IS NULL
           AND (sourceTurnId IS NULL OR sourceTurnId=?4)
           AND (sourceToolCallId IS NULL OR sourceToolCallId=?5)",
            params![request_id, session_id, project_id, turn_id, tool_call_id],
        )
        .map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err("审批请求不存在、不属于当前会话或已绑定其他调用".into());
    }
    super::validate_request_scope(&tx, request_id)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(ApprovalWaitBinding {
        request_id: request_id.into(),
        project_id: project_id.map(str::to_owned),
        session_id: session_id.into(),
        turn_id: turn_id.into(),
        tool_call_id: tool_call_id.into(),
    })
}

pub(crate) fn bind_global(
    request_id: &str,
    project_id: Option<&str>,
    session_id: &str,
    turn_id: &str,
    tool_call_id: &str,
) -> Result<ApprovalWaitBinding, String> {
    let guard = crate::db::conn()?;
    bind_to_turn(
        guard.as_ref().ok_or("db not initialized")?,
        request_id,
        project_id,
        session_id,
        turn_id,
        tool_call_id,
    )
}

fn require_binding(conn: &Connection, binding: &ApprovalWaitBinding) -> Result<(), String> {
    super::validate_scope(
        conn,
        binding.project_id.as_deref(),
        &binding.session_id,
        None,
    )?;
    let matches: bool = conn
        .query_row(
        "SELECT EXISTS(SELECT 1 FROM tool_approval WHERE id=?1 AND sessionId=?2
           AND projectId IS ?3 AND sourceTurnId=?4 AND sourceToolCallId=?5 AND operationJson IS NULL)",
            params![
                binding.request_id,
                binding.session_id,
                binding.project_id,
                binding.turn_id,
                binding.tool_call_id
            ],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !matches {
        return Err("审批等待绑定已失效".into());
    }
    super::validate_request_scope(conn, &binding.request_id)
}

pub(crate) fn poll_bound(
    conn: &Connection,
    binding: &ApprovalWaitBinding,
) -> Result<Value, String> {
    require_binding(conn, binding)?;
    super::status_view_scoped(
        conn,
        &binding.request_id,
        binding.project_id.as_deref(),
        &binding.session_id,
    )
}

/// 父轮停止不等于远程操作停止。仅在尚未发出时取消；已派发保持真实执行事实。
pub(crate) fn cancel_bound(
    conn: &Connection,
    binding: &ApprovalWaitBinding,
    now: i64,
) -> Result<Value, String> {
    cancel_bound_with_reason(conn, binding, now, "parent-stopped")
}

fn cancel_bound_with_reason(
    conn: &Connection,
    binding: &ApprovalWaitBinding,
    now: i64,
    reason: &str,
) -> Result<Value, String> {
    let reason = cancellation_reason(reason);
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    require_binding(&tx, binding)?;
    tx.execute(
        "UPDATE tool_approval SET status='cancelled',
           decision=CASE WHEN decision IS NULL THEN 'cancelled' ELSE decision END,
           decidedAt=COALESCE(decidedAt,?6),completedAt=?6,
           note=?7
         WHERE id=?1 AND sessionId=?2 AND projectId IS ?3
           AND sourceTurnId=?4 AND sourceToolCallId=?5
           AND (status='pending' OR (status='executing' AND dispatchedAt IS NULL))",
        params![binding.request_id, binding.session_id, binding.project_id,
            binding.turn_id, binding.tool_call_id, now,
            json!({"state":"cancelled","reason":reason,"message":cancellation_message(reason,false),
                "executed":false,"replayAllowed":false}).to_string()],
    )
    .map_err(|error| error.to_string())?;
    let mut view = super::status_view(&tx, &binding.request_id)?;
    tx.commit().map_err(|error| error.to_string())?;
    view["waitingStopped"] = json!(true);
    let persisted_reason = view["result"]["reason"]
        .as_str()
        .filter(|_| view["status"] == "cancelled");
    view["cancelReason"] = json!(persisted_reason.unwrap_or(reason));
    view["replayAllowed"] = json!(false);
    if view["status"] == "executing" {
        view["message"] = json!(cancellation_message(reason, true));
        view["executed"] = Value::Null;
    }
    Ok(view)
}

/// 最后派发拒绝按原请求的可信原因结算，不能抢写成普通执行失败。
pub(crate) fn settle_dispatch_failure(
    conn: &Connection,
    request_id: &str,
    epoch: &str,
    failure: &str,
    now: i64,
) -> Result<Value, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let source: (Option<String>, Option<String>, Option<String>) = tx
        .query_row(
            "SELECT sourceTurnId,sourceToolCallId,operationJson
         FROM tool_approval WHERE id=?1",
            [request_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| error.to_string())?;
    // 已有发送事实时只读取原状态，迟到的门禁失败不能把它改写成「未执行」。
    let may_settle: bool = tx.query_row(
        "SELECT status='executing' AND executorEpoch=?2 AND dispatchedAt IS NULL FROM tool_approval WHERE id=?1",
        params![request_id,epoch], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if may_settle && (source.2.is_some() || source.0.is_none() && source.1.is_none()) {
        super::finish(
            &tx,
            request_id,
            epoch,
            json!({"message":failure,"executed":false}),
            "failed",
            now,
        )?;
    } else if may_settle {
        let cli_reason = crate::commands::cli_ssh_approval::server_cancel_reason(&tx, request_id)?;
        let parent_stopped = {
            let active = active_approvals()
                .lock()
                .map_err(|_| "审批宿主状态不可用")?;
            active
                .get(request_id)
                .is_some_and(|entry| *entry.abort.borrow())
        };
        let reason = cli_reason.or(parent_stopped.then_some("parent-stopped"));
        let (state, note) = if let Some(reason) = reason {
            let reason = cancellation_reason(reason);
            (
                "cancelled",
                json!({"state":"cancelled","reason":reason,"message":cancellation_message(reason,false),
                "executed":false,"replayAllowed":false}),
            )
        } else {
            (
                "invalidated",
                json!({"state":"invalidated","reason":"dispatch-authority-unavailable",
                "message":failure,"executed":false,"replayAllowed":false}),
            )
        };
        tx.execute(
            "UPDATE tool_approval SET status=?3,completedAt=?4,note=?5
             WHERE id=?1 AND executorEpoch=?2 AND status='executing' AND dispatchedAt IS NULL",
            params![request_id, epoch, state, now, note.to_string()],
        )
        .map_err(|error| error.to_string())?;
    }
    let view = super::status_view(&tx, request_id)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(view)
}

fn invalidate_undelivered(
    conn: &Connection,
    binding: &ApprovalWaitBinding,
) -> Result<Value, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    require_binding(&tx, binding)?;
    tx.execute(
        "UPDATE tool_approval SET status='invalidated',completedAt=?6,note=?7
         WHERE id=?1 AND sessionId=?2 AND projectId IS ?3 AND sourceTurnId=?4 AND sourceToolCallId=?5
           AND status='pending'",
        params![binding.request_id, binding.session_id, binding.project_id, binding.turn_id,
            binding.tool_call_id, crate::models::now_ms(),
            json!({"state":"invalidated","reason":"notification-undelivered",
                "message":"服务器审批通知未送达，原命令未执行。","executed":false,"replayAllowed":false}).to_string()],
    ).map_err(|error| error.to_string())?;
    let view = super::status_view(&tx, &binding.request_id)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(view)
}

fn with_approval_connection<T>(
    database: Option<&Arc<Mutex<Connection>>>,
    action: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    if let Some(database) = database {
        let conn = database.lock().map_err(|_| "隔离审批数据库不可用")?;
        action(&conn)
    } else {
        let guard = crate::db::conn()?;
        action(guard.as_ref().ok_or("db not initialized")?)
    }
}

/// 无固定轮询总时限：原审批的持久10分钟TTL／执行硬期限决定真实终态。
/// 取消优先；每次读取后释放DB锁，绝不在await期间持锁。
pub(crate) async fn wait_for_approval(
    binding: &ApprovalWaitBinding,
    abort: &watch::Receiver<bool>,
    database: Option<&Arc<Mutex<Connection>>>,
    publish: impl FnOnce(Value) -> Result<(), String>,
) -> Result<Value, String> {
    wait_for_approval_with_cancel_reason(binding, abort, database, publish, || "parent-stopped")
        .await
}

/// CLI 取消的原因只由可信宿主提供，不能从工具参数中取得。
pub(crate) async fn wait_for_approval_with_cancel_reason(
    binding: &ApprovalWaitBinding,
    abort: &watch::Receiver<bool>,
    database: Option<&Arc<Mutex<Connection>>>,
    publish: impl FnOnce(Value) -> Result<(), String>,
    cancel_reason: impl Fn() -> &'static str,
) -> Result<Value, String> {
    let stop = || {
        with_approval_connection(database, |conn| {
            cancel_bound_with_reason(conn, binding, crate::models::now_ms(), cancel_reason())
        })
    };
    if *abort.borrow() {
        return stop();
    }
    let _active = activate(binding, abort)?;
    let first = with_approval_connection(database, |conn| poll_bound(conn, binding))?;
    if first["status"] == "pending" {
        let event = with_approval_connection(database, |conn| approval_event(conn, binding))?;
        if *abort.borrow() {
            return stop();
        }
        if publish(event).is_err() {
            return with_approval_connection(database, |conn| {
                invalidate_undelivered(conn, binding)
            });
        }
    }
    wait_with(
        abort,
        || with_approval_connection(database, |conn| poll_bound(conn, binding)),
        stop,
        Duration::from_millis(150),
    )
    .await
}

/// 兼容受管等待的调用者；交互入口应显式发布原审批通知。
pub(crate) async fn wait_global(
    binding: &ApprovalWaitBinding,
    abort: &watch::Receiver<bool>,
) -> Result<Value, String> {
    wait_for_approval(binding, abort, None, |_| Ok(())).await
}

async fn wait_with(
    abort: &watch::Receiver<bool>,
    mut read: impl FnMut() -> Result<Value, String>,
    mut stop: impl FnMut() -> Result<Value, String>,
    interval: Duration,
) -> Result<Value, String> {
    let mut stopped = abort.clone();
    loop {
        if *stopped.borrow() {
            return stop();
        }
        let view = read()?;
        match view["status"].as_str() {
            Some("pending" | "executing") => {}
            Some(
                "succeeded" | "failed" | "rejected" | "expired" | "invalidated" | "cancelled"
                | "unknown",
            ) => return Ok(view),
            _ => return Err("原审批状态不可确认，未重新执行操作".into()),
        }
        tokio::select! {
            biased;
            changed = stopped.wait_for(|value| *value) => {
                if changed.is_err() { return Err("父会话控制通道已失效；未记录为用户停止，请核对原审批结果".into()) }
                return stop();
            },
            _ = tokio::time::sleep(interval) => {}
        }
    }
}

#[cfg(test)]
#[path = "server_approval_wait_tests.rs"]
mod tests;
