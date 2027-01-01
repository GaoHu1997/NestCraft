//! CR-107 FEAT-025: one policy for visible tools, execution and trusted single-use decisions.
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};
use tokio::sync::{oneshot, watch};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Permission {
    Readonly,
    Limited,
    Full,
}
impl Permission {
    pub(crate) fn try_parse(value: Option<&str>) -> Result<Self, String> {
        match value {
            Some("readonly" | "platform:readonly") => Ok(Self::Readonly),
            Some("limited" | "platform:limited")
            | None
            | Some("default" | "plan" | "agent" | "auto") => Ok(Self::Limited),
            Some("full" | "platform:full") => Ok(Self::Full),
            _ => Err("平台会话权限无效，请重新选择".into()),
        }
    }

    pub(crate) fn from_stored(value: Option<&str>) -> Result<Self, String> {
        Self::try_parse(super::super::chat::stored_platform_permission(value)?)
    }

    pub fn parse(value: Option<&str>) -> Self {
        Self::from_stored(value).unwrap_or(Self::Readonly)
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Readonly => "readonly",
            Self::Limited => "limited",
            Self::Full => "full",
        }
    }
}

/// Host-only turn authority. Keep the stored value for revocation checks and
/// the admitted effective mode for execution; a legacy NULL is not that mode.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ParentPermissionSnapshot {
    pub(crate) runner: String,
    pub(crate) stored_permission: Option<String>,
    pub(crate) effective_permission: String,
}

impl ParentPermissionSnapshot {
    pub(crate) fn from_values(
        runner: &str,
        stored: Option<&str>,
        effective: Option<&str>,
    ) -> Result<Self, String> {
        let effective_permission = match runner {
            "platform" => {
                let stored_mode = Permission::from_stored(stored)?;
                let mode = match effective {
                    Some(mode) => Permission::try_parse(Some(mode))?,
                    None => stored_mode,
                };
                mode.as_str().to_string()
            }
            "cli" => {
                if stored.is_some_and(|mode| {
                    !matches!(mode, "default" | "plan" | "agent" | "auto" | "full")
                }) {
                    return Err("父轮CLI权限无效，不能派发".into());
                }
                match effective.or(stored).unwrap_or("default") {
                    mode @ ("default" | "plan" | "agent" | "auto" | "full") => mode.to_string(),
                    _ => return Err("父轮CLI权限无效，不能派发".into()),
                }
            }
            _ => return Err("父轮运行时无效，不能派发".into()),
        };
        Ok(Self {
            runner: runner.into(),
            stored_permission: stored.map(str::to_owned),
            effective_permission,
        })
    }

    pub(crate) fn capture(
        conn: &Connection,
        session_id: &str,
        effective: Option<&str>,
    ) -> Result<Self, String> {
        let (runner, stored): (String, Option<String>) = conn
            .query_row(
                "SELECT runner,permissionMode FROM session WHERE id=?1",
                [session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| "父轮会话不存在，不能派发")?;
        Self::from_values(&runner, stored.as_deref(), effective)
    }

    pub(crate) fn recheck(&self, conn: &Connection, session_id: &str) -> Result<(), String> {
        let (runner, stored): (String, Option<String>) = conn
            .query_row(
                "SELECT runner,permissionMode FROM session WHERE id=?1",
                [session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| "父轮会话不存在，授权已失效")?;
        if runner != self.runner || stored != self.stored_permission {
            return Err("父轮权限或运行时已变更，授权已失效".into());
        }
        Self::from_values(
            &self.runner,
            self.stored_permission.as_deref(),
            Some(&self.effective_permission),
        )?;
        Ok(())
    }
}
/// Fail closed: a future/unknown tool and every external MCP tool require write permission.
pub(crate) fn is_write_tool(name: &str) -> bool {
    !crate::browser::is_observation_tool(name)
        && !matches!(
            name,
            "get_context"
                | "list_projects"
                | "get_requirements"
                | "read_requirement_doc"
                | "list_kbs"
                | "list_servers"
                | "read_skill"
                | "fs_read"
                | "knowledge_list"
                | "knowledge_search"
                | "knowledge_read"
                | "knowledge_read_many"
                | "knowledge_links"
                | "knowledge_graph"
                | "knowledge_cards"
                | "ssh_exec_status"
                | "fs_grep"
                | "fs_glob"
                | "web_search"
                | "web_fetch"
                | "memory_search"
                | "memory_list"
                | "profile_get"
                | "context_status"
                | "search_context"
                | "read_context"
                | "open_panel"
                | "orchestration_template_draft"
                | "enable_tool_group"
                | "knowledge_operation_status"
                | "compress_context"
                | "discover_tools"
                | "list_tool_groups"
                | "load_tool_group"
                | "execution_task_list"
                | "execution_event_list"
                | "execution_task_get"
                | "execution_artifact_list"
                | "get_requirement_sources"
                | "requirement_sources"
                | "requirement_manifest"
                | "reverse_list"
                | "reverse_read"
                | "reverse_draft_get"
                | "reverse_draft_list"
                | "execution_status"
                | "execution_evidence"
                | "ssh_managed_status"
                | "reverse_document"
                | "server_operation_status"
                | "reverse_source_read"
                | "reverse_revision_read"
                | "server_deployment_plan"
                | "server_deployment_status"
                | "artifact_publication_list"
                | "artifact_publication_detail"
                | "artifact_publication_read"
                | "image_artifact_read"
        )
}
pub(super) fn permission(conn: &Connection, session: &str) -> Result<Permission, String> {
    let value: Option<String> = conn
        .query_row(
            "SELECT permissionMode FROM session WHERE id=?1",
            [session],
            |r| r.get(0),
        )
        .map_err(|e| format!("无法读取平台会话权限：{e}"))?;
    Permission::from_stored(value.as_deref())
}
pub(super) fn visible(mode: Permission, name: &str) -> bool {
    mode != Permission::Readonly || !is_write_tool(name)
}

struct Pending {
    session: String,
    abort: watch::Receiver<bool>,
    sender: oneshot::Sender<bool>,
}
static PENDING: OnceLock<Mutex<BTreeMap<String, Pending>>> = OnceLock::new();
fn pending() -> &'static Mutex<BTreeMap<String, Pending>> {
    PENDING.get_or_init(Default::default)
}
/// Only chat_approve_tool trusted host IPC calls this function; never registered as an AI tool.
pub(crate) fn decide(session_id: &str, request_id: &str, decision: &str) -> Result<(), String> {
    let approved = match decision {
        "approve" => true,
        "reject" => false,
        _ => return Err("审批决定必须是 approve 或 reject".into()),
    };
    let mut requests = pending().lock().map_err(|_| "审批状态锁不可用")?;
    if requests
        .get(request_id)
        .map(|request| request.session.as_str())
        != Some(session_id)
    {
        return Err("审批已过期、已处理或不属于当前会话".into());
    }
    if requests
        .get(request_id)
        .is_some_and(|request| *request.abort.borrow())
    {
        requests.remove(request_id);
        return Err("会话已停止，该审批已失效".into());
    }
    let request = requests.remove(request_id).ok_or("审批已失效")?;
    drop(requests);
    request
        .sender
        .send(approved)
        .map_err(|_| "审批请求已停止或过期".into())
}
static EPOCHS: OnceLock<Mutex<BTreeMap<String, u64>>> = OnceLock::new();
static BACKGROUND: OnceLock<Mutex<BTreeMap<String, usize>>> = OnceLock::new();
pub(crate) struct BackgroundGuard(String);
pub(crate) fn track_background(session: &str) -> Result<BackgroundGuard, String> {
    let mut active = BACKGROUND
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "后台工具状态不可用")?;
    *active.entry(session.into()).or_default() += 1;
    Ok(BackgroundGuard(session.into()))
}
impl Drop for BackgroundGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = BACKGROUND.get_or_init(Default::default).lock() {
            if let Some(count) = active.get_mut(&self.0) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    active.remove(&self.0);
                }
            }
        }
    }
}
pub(super) fn approval_epoch(session: &str) -> u64 {
    EPOCHS
        .get_or_init(Default::default)
        .lock()
        .map(|all| all.get(session).copied().unwrap_or(0))
        .unwrap_or(u64::MAX)
}
/// The synchronous transport claim is ordered against invalidation; no I/O under this lock.
pub(super) fn with_approval_epoch<T>(
    session: &str,
    expected: u64,
    claim: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let epochs = EPOCHS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "审批状态不可用")?;
    if epochs.get(session).copied().unwrap_or(0) != expected {
        return Err("MCP 审批已失效；未认领发送".into());
    }
    claim()
}
pub(crate) fn invalidate(session: &str) {
    if let Ok(mut all) = EPOCHS.get_or_init(Default::default).lock() {
        let value = all.entry(session.into()).or_default();
        *value = value.saturating_add(1);
    }
    if let Ok(mut all) = pending().lock() {
        all.retain(|_, request| request.session != session);
    }
}
struct PendingGuard<'a> {
    id: String,
    session: &'a str,
    turn: &'a str,
    tool_id: &'a str,
    child: Option<(&'a str, u64)>,
    channel: &'a tauri::ipc::Channel<Value>,
    status: &'static str,
}
impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut all) = pending().lock() {
            all.remove(&self.id);
        }
        let _=self.channel.send(serde_json::json!({"type":"approvalSettled","requestId":self.id,
            "sessionId":self.session,"turnId":self.turn,"toolId":self.tool_id,"status":self.status,
            "agentId":self.child.map(|(agent, _)| agent),"generation":self.child.map(|(_, generation)| generation)}));
    }
}
pub(super) async fn request_approval(
    session: &str,
    turn: &str,
    tool_id: &str,
    tool: &str,
    arguments: &Value,
    channel: &tauri::ipc::Channel<Value>,
    abort: &watch::Receiver<bool>,
) -> Result<u64, String> {
    request_child_approval(
        session, turn, tool_id, tool, arguments, channel, abort, None,
    )
    .await
}

pub(super) async fn request_child_approval(
    session: &str,
    turn: &str,
    tool_id: &str,
    tool: &str,
    arguments: &Value,
    channel: &tauri::ipc::Channel<Value>,
    abort: &watch::Receiver<bool>,
    child: Option<(&str, u64)>,
) -> Result<u64, String> {
    let epoch = approval_epoch(session);
    if *abort.borrow() {
        return Err("发送已停止；工具未执行".into());
    }
    let invalid =
        |value: &str| value.is_empty() || value.len() > 256 || value.chars().any(char::is_control);
    if [session, turn, tool_id, tool].into_iter().any(invalid)
        || child.is_some_and(|(agent, generation)| invalid(agent) || generation == 0)
    {
        return Err("审批调用身份无效；工具未执行".into());
    }
    let input =
        super::permission::reviewable_input(&arguments.to_string()).map_err(str::to_owned)?;
    let id = crate::models::new_id("platform-approval");
    let (sender, receiver) = oneshot::channel();
    pending().lock().map_err(|_| "审批状态锁不可用")?.insert(
        id.clone(),
        Pending {
            session: session.into(),
            abort: abort.clone(),
            sender,
        },
    );
    let mut guard = PendingGuard {
        id: id.clone(),
        session,
        turn,
        tool_id,
        child,
        channel,
        status: "unavailable",
    };
    channel.send(serde_json::json!({"type":"approvalRequest","requestId":id,"sessionId":session,
        "turnId":turn,"toolId":tool_id,"toolName":tool,"inputJson":input,"risk":"write",
        "agentId":child.map(|(agent, _)| agent),"generation":child.map(|(_, generation)| generation),
        "expiresAt":crate::models::now_ms().saturating_add(300_000)})).map_err(|_| {
            guard.status="channel_error";"审批界面不可用；工具未执行".to_string()
        })?;
    let mut stopped = abort.clone();
    tokio::select! {
        biased;
        result = stopped.wait_for(|value|*value) => {
            if result.is_ok() {guard.status="cancelled";Err("发送已停止；工具未执行".into())}
            else {Err("会话控制通道已失效；工具未执行".into())}
        },
        decision = receiver => match decision {
            Ok(true) if !*abort.borrow() && approval_epoch(session)==epoch => {guard.status="allowed";Ok(epoch)},
            Ok(true) => Err("审批已失效；工具未执行".into()),
            Ok(false) => {guard.status="denied";Err("用户拒绝本次操作；工具未执行".into())},
            Err(_) => Err("审批已失效；工具未执行".into()),
        },
        _ = tokio::time::sleep(std::time::Duration::from_secs(300)) => {guard.status="expired";Err("审批已过期；工具未执行".into())},
    }
}

pub(super) fn ensure_journal(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS platform_operation (
        sessionId TEXT NOT NULL,turnId TEXT NOT NULL,operationHash TEXT NOT NULL,tool TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('started','succeeded','failed','unknown')),
        startedAt INTEGER NOT NULL,finishedAt INTEGER,
        PRIMARY KEY(sessionId,turnId,operationHash),FOREIGN KEY(sessionId) REFERENCES session(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS platform_operation_pending ON platform_operation(sessionId,operationHash,state);")
        .map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS platform_operation_reconciliation (
        sessionId TEXT NOT NULL,turnId TEXT NOT NULL,operationHash TEXT NOT NULL,
        evidence TEXT NOT NULL,confirmedAt INTEGER NOT NULL,
        PRIMARY KEY(sessionId,turnId,operationHash),
        FOREIGN KEY(sessionId,turnId,operationHash) REFERENCES platform_operation(sessionId,turnId,operationHash) ON DELETE CASCADE
    );").map_err(|e|e.to_string())
}
pub(super) fn recover(conn: &Connection, session: &str) -> Result<(), String> {
    ensure_journal(conn)?;
    conn.execute("UPDATE platform_operation SET state='unknown',finishedAt=?2 WHERE sessionId=?1 AND state='started'",
        params![session, crate::models::now_ms()]).map_err(|e| e.to_string())?;
    Ok(())
}
pub(super) fn operation_hash(name: &str, arguments: &Value) -> String {
    let mut h = Sha256::new();
    h.update(name.as_bytes());
    h.update([0]);
    h.update(arguments.to_string().as_bytes());
    format!("{:x}", h.finalize())
}
pub(super) fn begin(
    conn: &Connection,
    session: &str,
    turn: &str,
    name: &str,
    hash: &str,
) -> Result<(), String> {
    ensure_journal(conn)?;
    let unknown: Option<String> = conn.query_row(
        "SELECT state FROM platform_operation o WHERE sessionId=?1 AND (state='started' OR (state='unknown' AND NOT EXISTS(SELECT 1 FROM platform_operation_reconciliation r WHERE r.sessionId=o.sessionId AND r.turnId=o.turnId AND r.operationHash=o.operationHash))) LIMIT 1",
        [session], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if unknown.is_some() {
        return Err(
            "OPERATION_UNKNOWN：本会话存在未对账副作用，已阻止自动重放；请先核实外部实际结果"
                .into(),
        );
    }
    let inserted = conn.execute("INSERT OR IGNORE INTO platform_operation(sessionId,turnId,operationHash,tool,state,startedAt) VALUES(?1,?2,?3,?4,'started',?5)",
        params![session,turn,hash,name,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    if inserted != 1 {
        return Err("OPERATION_DUPLICATE：本轮相同操作已处理，未重复执行".into());
    }
    Ok(())
}
pub(super) fn finish(
    conn: &Connection,
    session: &str,
    turn: &str,
    hash: &str,
    state: &str,
) -> Result<(), String> {
    if !matches!(state, "succeeded" | "failed" | "unknown") {
        return Err("无效操作终态".into());
    }
    let changed=conn.execute("UPDATE platform_operation SET state=?4,finishedAt=?5 WHERE sessionId=?1 AND turnId=?2 AND operationHash=?3 AND state='started'",
        params![session,turn,hash,state,crate::models::now_ms()]).map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("OPERATION_UNKNOWN：原操作未处于可提交状态".into());
    }
    Ok(())
}

pub(super) fn unknown_operations(conn: &Connection, session: &str) -> Result<Vec<Value>, String> {
    ensure_journal(conn)?;
    let mut stmt=conn.prepare("SELECT o.turnId,o.operationHash,o.tool,o.state,o.startedAt,r.evidence,r.confirmedAt FROM platform_operation o LEFT JOIN platform_operation_reconciliation r ON r.sessionId=o.sessionId AND r.turnId=o.turnId AND r.operationHash=o.operationHash WHERE o.sessionId=?1 AND o.state IN ('started','unknown') ORDER BY r.confirmedAt IS NOT NULL,o.startedAt DESC LIMIT 100").map_err(|e|e.to_string())?;
    let rows=stmt.query_map([session],|r|Ok(serde_json::json!({"turnId":r.get::<_,String>(0)?,"operationHash":r.get::<_,String>(1)?,"tool":r.get::<_,String>(2)?,"state":r.get::<_,String>(3)?,"startedAt":r.get::<_,i64>(4)?,"evidence":r.get::<_,Option<String>>(5)?,"confirmedAt":r.get::<_,Option<i64>>(6)?}))).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
/// Trusted user IPC only. Keep the unknown receipt; a separate attestation
/// permits a new intent after background execution has actually settled.
pub(super) fn reconcile(
    conn: &Connection,
    session: &str,
    turn: &str,
    hash: &str,
    evidence: &str,
    confirmed: bool,
) -> Result<(), String> {
    ensure_journal(conn)?;
    if !confirmed || evidence.trim().chars().count() < 8 || evidence.len() > 4096 {
        return Err("请明确确认并填写8字以上、4096字节以内的核实依据".into());
    }
    let active = BACKGROUND
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "后台工具状态不可用")?;
    if active.get(session).copied().unwrap_or(0) > 0 {
        return Err("后台工具仍在执行，暂不能记录对账".into());
    }
    let state:Option<String>=conn.query_row("SELECT state FROM platform_operation WHERE sessionId=?1 AND turnId=?2 AND operationHash=?3",params![session,turn,hash],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if state.as_deref() != Some("unknown") {
        return Err("操作不存在、不属于本会话或尚未进入未知状态".into());
    }
    conn.execute("INSERT INTO platform_operation_reconciliation(sessionId,turnId,operationHash,evidence,confirmedAt) VALUES(?1,?2,?3,?4,?5)",params![session,turn,hash,evidence.trim(),crate::models::now_ms()]).map_err(|_|"该操作已记录对账，请刷新查询".to_string())?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn readonly_unknown_is_not_read() {
        assert!(is_write_tool("memory_forget"));
        assert!(is_write_tool("ssh_exec"));
        assert!(is_write_tool("mcp__x__read"));
        assert!(!is_write_tool("knowledge_read"));
        assert!(!visible(Permission::Readonly, "knowledge_create"));
        assert_eq!(Permission::parse(Some("default")), Permission::Limited);
        for name in ["requirement_manifest", "reverse_list", "reverse_read"] {
            assert!(!is_write_tool(name), "{name}");
        }
    }
    #[test]
    fn cr144_platform_modes_separate_stored_and_effective_full() {
        for (bare, expected) in [
            ("readonly", Permission::Readonly),
            ("limited", Permission::Limited),
            ("full", Permission::Full),
        ] {
            assert_eq!(Permission::try_parse(Some(bare)), Ok(expected));
            assert_eq!(
                Permission::try_parse(Some(&format!("platform:{bare}"))),
                Ok(expected)
            );
        }
        assert_eq!(
            Permission::from_stored(Some("full")),
            Ok(Permission::Limited)
        );
        assert_eq!(
            Permission::from_stored(Some("platform:full")),
            Ok(Permission::Full)
        );
        for value in ["", "FULL", "platform:auto", "platform:full:full", "future"] {
            assert!(Permission::try_parse(Some(value)).is_err(), "{value}");
            assert_eq!(Permission::parse(Some(value)), Permission::Readonly);
        }
        assert_eq!(Permission::try_parse(None), Ok(Permission::Limited));
    }

    #[test]
    fn cr144_parent_snapshot_keeps_effective_mode_and_revokes_on_stored_change() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,runner TEXT,permissionMode TEXT);INSERT INTO session VALUES('s','cli',NULL);").unwrap();
        let parent = ParentPermissionSnapshot::capture(&conn, "s", Some("full")).unwrap();
        assert_eq!(parent.stored_permission, None);
        assert_eq!(parent.effective_permission, "full");
        parent.recheck(&conn, "s").unwrap();
        conn.execute("UPDATE session SET permissionMode='plan' WHERE id='s'", [])
            .unwrap();
        assert!(parent.recheck(&conn, "s").is_err());
        assert!(
            ParentPermissionSnapshot::from_values("platform", Some("platform:future"), None)
                .is_err()
        );
        assert!(ParentPermissionSnapshot::from_values(
            "platform",
            Some("platform:future"),
            Some("full")
        )
        .is_err());
        assert!(
            ParentPermissionSnapshot::from_values("cli", Some("future"), Some("full")).is_err()
        );
        assert!(ParentPermissionSnapshot::from_values("future", None, Some("full")).is_err());
    }

    #[test]
    fn journal_blocks_cross_round_and_unknown_replay_but_not_new_intent() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE session(id TEXT PRIMARY KEY);INSERT INTO session VALUES('s');",
        )
        .unwrap();
        let h = operation_hash("write", &serde_json::json!({"b":2,"a":1}));
        assert_eq!(
            h,
            operation_hash("write", &serde_json::json!({"a":1,"b":2}))
        );
        begin(&conn, "s", "turn1", "write", &h).unwrap();
        finish(&conn, "s", "turn1", &h, "succeeded").unwrap();
        assert!(begin(&conn, "s", "turn1", "write", &h).is_err());
        begin(&conn, "s", "turn2", "write", &h).unwrap();
        recover(&conn, "s").unwrap();
        assert!(begin(&conn, "s", "turn3", "write", &h)
            .unwrap_err()
            .contains("OPERATION_UNKNOWN"));
    }
    #[tokio::test]
    async fn approvals_are_single_use_and_revocable() {
        let (_stop, abort) = watch::channel(false);
        let (tx, rx) = oneshot::channel();
        pending().lock().unwrap().insert(
            "test-approval".into(),
            Pending {
                session: "s".into(),
                abort: abort.clone(),
                sender: tx,
            },
        );
        assert!(decide("other", "test-approval", "approve").is_err());
        decide("s", "test-approval", "approve").unwrap();
        assert!(rx.await.unwrap());
        assert!(decide("s", "test-approval", "approve").is_err());
        let (tx, rx) = oneshot::channel();
        pending().lock().unwrap().insert(
            "test-revoke".into(),
            Pending {
                session: "s".into(),
                abort,
                sender: tx,
            },
        );
        invalidate("s");
        assert!(rx.await.is_err());
    }
    #[tokio::test]
    async fn cr141_legacy_approval_binds_turn_tool_and_settles_once() {
        use std::sync::Arc;
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let observed = events.clone();
        let channel = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let event: Value = serde_json::from_str(&raw).unwrap();
                if event["type"] == "approvalRequest" {
                    assert_eq!(event["sessionId"], "cr141-policy-bound");
                    assert_eq!(event["turnId"], "turn-bound");
                    assert_eq!(event["toolId"], "tool-bound");
                    let id = event["requestId"].as_str().unwrap();
                    assert!(decide("another-session", id, "approve").is_err());
                    decide("cr141-policy-bound", id, "approve").unwrap();
                    assert!(decide("cr141-policy-bound", id, "approve").is_err());
                }
                observed.lock().unwrap().push(event);
            }
            Ok(())
        });
        let (_stop, abort) = watch::channel(false);
        request_approval(
            "cr141-policy-bound",
            "turn-bound",
            "tool-bound",
            "write",
            &serde_json::json!({"target":"fixture"}),
            &channel,
            &abort,
        )
        .await
        .unwrap();
        let observed = events.lock().unwrap();
        assert_eq!(observed.len(), 2);
        assert_eq!(observed[1]["type"], "approvalSettled");
        assert_eq!(observed[1]["status"], "allowed");
        assert_eq!(observed[1]["toolId"], "tool-bound");
    }
    #[tokio::test]
    async fn cr141_legacy_approval_stop_cannot_be_user_denial_or_late_allow() {
        use std::sync::Arc;
        let (stop, abort) = watch::channel(false);
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let observed = events.clone();
        let channel = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
                let event: Value = serde_json::from_str(&raw).unwrap();
                if event["type"] == "approvalRequest" {
                    stop.send(true).unwrap();
                    assert!(decide(
                        "cr141-policy-stopped",
                        event["requestId"].as_str().unwrap(),
                        "approve"
                    )
                    .is_err());
                }
                observed.lock().unwrap().push(event);
            }
            Ok(())
        });
        let error = request_approval(
            "cr141-policy-stopped",
            "turn-stopped",
            "tool-stopped",
            "write",
            &serde_json::json!({"target":"fixture"}),
            &channel,
            &abort,
        )
        .await
        .unwrap_err();
        assert!(error.contains("停止"));
        assert_eq!(
            events.lock().unwrap().last().unwrap()["status"],
            "cancelled"
        );
    }
    #[test]
    fn reconciliation_preserves_unknown_and_requires_settled_scope() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE session(id TEXT PRIMARY KEY);INSERT INTO session VALUES('reconcile-s');").unwrap();
        begin(&conn, "reconcile-s", "t", "write", "hash").unwrap();
        finish(&conn, "reconcile-s", "t", "hash", "unknown").unwrap();
        assert!(reconcile(&conn, "other", "t", "hash", "核对本地夹具实际结果", true).is_err());
        assert!(reconcile(
            &conn,
            "reconcile-s",
            "t",
            "hash",
            "核对本地夹具实际结果",
            false
        )
        .is_err());
        let guard = track_background("reconcile-s").unwrap();
        assert!(reconcile(
            &conn,
            "reconcile-s",
            "t",
            "hash",
            "核对本地夹具实际结果",
            true
        )
        .is_err());
        drop(guard);
        reconcile(
            &conn,
            "reconcile-s",
            "t",
            "hash",
            "核对本地夹具实际结果",
            true,
        )
        .unwrap();
        assert_eq!(
            unknown_operations(&conn, "reconcile-s").unwrap()[0]["state"],
            "unknown"
        );
        assert!(reconcile(
            &conn,
            "reconcile-s",
            "t",
            "hash",
            "核对本地夹具实际结果",
            true
        )
        .is_err());
        begin(&conn, "reconcile-s", "t2", "write", "newhash").unwrap();
        conn.execute("DELETE FROM session WHERE id='reconcile-s'", [])
            .unwrap();
        assert!(unknown_operations(&conn, "reconcile-s").unwrap().is_empty());
    }
}
