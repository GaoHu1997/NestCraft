//! CR-155: node tools reuse the execution approval ledger with a host-owned scope.
//! No chat session is created and no client-supplied identity authorizes a write.
use super::store;
use crate::commands::execution as ex;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::watch;

const REQUEST_EVENT: &str = "node_tool_approval";
const CONSUMED_EVENT: &str = "node_tool_approval_consumed";
const MAX_ARGUMENTS: usize = 56 * 1024;
const MAX_TTL_MS: i64 = 300_000;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Authority {
    pub project_id: String,
    pub run_id: String,
    pub node_run_id: String,
    pub node_attempt: i64,
    pub execution_attempt_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct NodeToolApproval {
    pub id: String,
    pub project_id: String,
    pub run_id: String,
    pub node_run_id: String,
    pub attempt: i64,
    pub execution_attempt_id: String,
    pub tool_call_id: String,
    pub tool_name: String,
    pub arguments: Value,
    pub final_args_hash: String,
    pub decision: String,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    version: u32,
    authority: Authority,
    rpc_id: String,
    task_id: String,
    plan_hash: String,
    approval: NodeToolApproval,
}

struct Binding {
    task_id: String,
    plan_hash: String,
}

fn valid_id(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 1024 && !value.chars().any(char::is_control)
}

fn arguments_hash(tool: &str, arguments: &Value) -> Result<String, String> {
    if !matches!(tool, "fs_write" | "fs_edit") {
        return Err("NODE_APPROVAL_TOOL_DENIED".into());
    }
    let object = arguments
        .as_object()
        .ok_or("NODE_APPROVAL_ARGUMENTS_INVALID")?;
    let required: &[&str] = if tool == "fs_write" {
        &["path", "content"]
    } else {
        &["path", "oldText", "newText"]
    };
    if object.len() != required.len()
        || required
            .iter()
            .any(|key| !object.get(*key).is_some_and(Value::is_string))
    {
        return Err("NODE_APPROVAL_ARGUMENTS_INVALID".into());
    }
    let path = object["path"]
        .as_str()
        .ok_or("NODE_APPROVAL_ARGUMENTS_INVALID")?;
    if path.is_empty()
        || path.contains(['\\', ':', '\0'])
        || std::path::Path::new(path).is_absolute()
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("NODE_APPROVAL_PATH_DENIED".into());
    }
    let serialized = serde_json::to_vec(&json!({"tool":tool,"arguments":arguments}))
        .map_err(|_| "NODE_APPROVAL_ARGUMENTS_INVALID")?;
    if serialized.len() > MAX_ARGUMENTS {
        return Err("NODE_APPROVAL_ARGUMENTS_TOO_LARGE".into());
    }
    Ok(store::hash(serialized))
}

fn authorize(conn: &Connection, authority: &Authority, now: i64) -> Result<Binding, String> {
    if authority.node_attempt <= 0
        || [
            &authority.project_id,
            &authority.run_id,
            &authority.node_run_id,
            &authority.execution_attempt_id,
        ]
        .iter()
        .any(|value| !valid_id(value))
    {
        return Err("NODE_APPROVAL_AUTHORITY_INVALID".into());
    }
    store::run_access(conn, &authority.project_id, &authority.run_id)?;
    store::authorized(conn, &authority.project_id)?;
    let (task_id, node_id, definition): (String, String, String) = conn.query_row(
        "SELECT n.executionTaskId,n.nodeId,v.definitionJson FROM orchestration_node_run n
         JOIN orchestration_run r ON r.id=n.runId AND r.projectId=n.projectId
         JOIN orchestration_flow_version v ON v.id=r.versionId AND v.projectId=r.projectId
         JOIN execution_task t ON t.id=n.executionTaskId AND t.projectId=n.projectId
         JOIN execution_attempt a ON a.id=n.executionAttemptId AND a.projectId=n.projectId AND a.taskId=t.id
         WHERE n.projectId=?1 AND n.runId=?2 AND n.id=?3 AND n.attempt=?4 AND n.executionAttemptId=?5
           AND n.status='running' AND n.type<>'review' AND r.status IN ('running','waiting_human')
           AND t.status='running' AND t.currentAttemptId=a.id AND t.currentStepId=a.stepId
           AND t.fencingToken=a.taskFence AND t.stopPending=0 AND t.finalBlocked=0
           AND a.status IN ('claimed','running') AND a.leaseUntil>?6
           AND n.attempt=(SELECT MAX(n2.attempt) FROM orchestration_node_run n2 WHERE n2.projectId=n.projectId AND n2.runId=n.runId AND n2.nodeId=n.nodeId)",
        params![authority.project_id,authority.run_id,authority.node_run_id,authority.node_attempt,authority.execution_attempt_id,now],
        |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).map_err(|_| "NODE_APPROVAL_ATTEMPT_NOT_ACTIVE")?;
    let definition: Value =
        serde_json::from_str(&definition).map_err(|_| "NODE_APPROVAL_DEFINITION_INVALID")?;
    let config = definition["nodes"]
        .as_array()
        .and_then(|nodes| {
            nodes
                .iter()
                .find(|node| node["id"].as_str() == Some(node_id.as_str()))
        })
        .and_then(|node| node.get("config"))
        .ok_or("NODE_APPROVAL_DEFINITION_INVALID")?;
    if config["readOnly"] == true || config["permission"] == "plan" {
        return Err("NODE_APPROVAL_READ_ONLY".into());
    }
    let plan_hash: String = conn.query_row(
        "SELECT p.planHash FROM execution_plan p WHERE p.projectId=?1 AND p.taskId=?2
         AND EXISTS(SELECT 1 FROM execution_plan_authorization auth WHERE auth.projectId=p.projectId AND auth.planHash=p.planHash AND auth.revokedAt IS NULL AND (auth.expiresAt IS NULL OR auth.expiresAt>?3))
         ORDER BY p.createdAt DESC,p.rowid DESC LIMIT 1",
        params![authority.project_id,task_id,now],|row|row.get(0),
    ).map_err(|_| "NODE_APPROVAL_PLAN_NOT_AUTHORIZED")?;
    Ok(Binding { task_id, plan_hash })
}

fn call_identity(authority: &Authority, rpc_id: &str, args_hash: &str) -> Result<String, String> {
    if !valid_id(rpc_id) {
        return Err("NODE_APPROVAL_CALL_INVALID".into());
    }
    Ok(format!(
        "node-tool:{}",
        store::hash(
            serde_json::to_vec(&(authority, rpc_id, args_hash))
                .map_err(|_| "NODE_APPROVAL_CALL_INVALID")?
        )
    ))
}

fn read_envelope(
    conn: &Connection,
    pid: &str,
    rid: &str,
    approval_id: &str,
) -> Result<Envelope, String> {
    let text: String = conn.query_row(
        "SELECT payloadJson FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType=?3 AND json_extract(payloadJson,'$.approval.id')=?4 ORDER BY seq LIMIT 1",
        params![pid,rid,REQUEST_EVENT,approval_id],|row|row.get(0),
    ).map_err(|_| "NODE_APPROVAL_NOT_FOUND")?;
    let envelope: Envelope =
        serde_json::from_str(&text).map_err(|_| "NODE_APPROVAL_ENVELOPE_INVALID")?;
    let item = &envelope.approval;
    if envelope.version != 1
        || envelope.authority.project_id != pid
        || envelope.authority.run_id != rid
        || item.id != approval_id
        || item.project_id != pid
        || item.run_id != rid
        || item.node_run_id != envelope.authority.node_run_id
        || item.attempt != envelope.authority.node_attempt
        || item.execution_attempt_id != envelope.authority.execution_attempt_id
        || item.final_args_hash != arguments_hash(&item.tool_name, &item.arguments)?
        || item.tool_call_id
            != call_identity(&envelope.authority, &envelope.rpc_id, &item.final_args_hash)?
    {
        return Err("NODE_APPROVAL_ENVELOPE_INVALID".into());
    }
    let approval = ex::read_approval(conn, pid, approval_id)?;
    if approval.task_id.as_deref() != Some(envelope.task_id.as_str())
        || approval.plan_hash != envelope.plan_hash
        || approval.tool_call_id != item.tool_call_id
        || approval.final_args_hash != item.final_args_hash
        || approval.expires_at != Some(item.expires_at)
    {
        return Err("NODE_APPROVAL_LEDGER_MISMATCH".into());
    }
    Ok(envelope)
}

fn consumed(conn: &Connection, id: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM orchestration_event WHERE eventId=?1 AND eventType=?2)",
        params![format!("node-tool-consumed-{id}"), CONSUMED_EVENT],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn projected(conn: &Connection, envelope: &Envelope, now: i64) -> Result<NodeToolApproval, String> {
    let mut item = envelope.approval.clone();
    let approval = ex::read_approval(conn, &item.project_id, &item.id)?;
    item.decision = if consumed(conn, &item.id)? {
        "consumed".into()
    } else if authorize(conn, &envelope.authority, now).is_err() {
        "cancelled".into()
    } else if now >= item.expires_at {
        "expired".into()
    } else {
        approval.decision
    };
    Ok(item)
}

pub(super) fn request(
    conn: &Connection,
    authority: &Authority,
    rpc_id: &str,
    tool_name: &str,
    args: &Value,
    now: i64,
    deadline_ms: i64,
) -> Result<NodeToolApproval, String> {
    let binding = authorize(conn, authority, now)?;
    let hash = arguments_hash(tool_name, args)?;
    let identity = call_identity(authority, rpc_id, &hash)?;
    let expires_at = deadline_ms.min(now.saturating_add(MAX_TTL_MS));
    if expires_at <= now {
        return Err("NODE_APPROVAL_EXPIRED".into());
    }
    let approval = ex::request_approval(
        conn,
        &ex::ApprovalRequestInput {
            project_id: authority.project_id.clone(),
            plan_hash: binding.plan_hash.clone(),
            task_id: Some(binding.task_id.clone()),
            tool_call_id: identity.clone(),
            final_args_hash: hash.clone(),
            risk: "medium".into(),
            expires_at: Some(expires_at),
        },
    )?;
    if let Ok(envelope) =
        read_envelope(conn, &authority.project_id, &authority.run_id, &approval.id)
    {
        return projected(conn, &envelope, now);
    }
    if approval.final_args_hash != hash
        || approval.tool_call_id != identity
        || approval.task_id.as_deref() != Some(binding.task_id.as_str())
    {
        return Err("NODE_APPROVAL_LEDGER_MISMATCH".into());
    }
    let item = NodeToolApproval {
        id: approval.id.clone(),
        project_id: authority.project_id.clone(),
        run_id: authority.run_id.clone(),
        node_run_id: authority.node_run_id.clone(),
        attempt: authority.node_attempt,
        execution_attempt_id: authority.execution_attempt_id.clone(),
        tool_call_id: identity,
        tool_name: tool_name.into(),
        arguments: args.clone(),
        final_args_hash: hash,
        decision: approval.decision,
        created_at: approval.created_at,
        expires_at: approval.expires_at.ok_or("NODE_APPROVAL_EXPIRED")?,
    };
    let envelope = Envelope {
        version: 1,
        authority: authority.clone(),
        rpc_id: rpc_id.into(),
        task_id: binding.task_id,
        plan_hash: binding.plan_hash,
        approval: item.clone(),
    };
    store::event(
        conn,
        &authority.project_id,
        None,
        Some(&authority.run_id),
        Some(&authority.node_run_id),
        REQUEST_EVENT,
        serde_json::to_value(envelope).map_err(|_| "NODE_APPROVAL_ENVELOPE_INVALID")?,
    )?;
    Ok(item)
}

pub(super) fn list(
    conn: &Connection,
    pid: &str,
    rid: &str,
) -> Result<Vec<NodeToolApproval>, String> {
    store::project(conn, pid, None)?;
    let belongs: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_run WHERE id=?1 AND projectId=?2)",
            params![rid, pid],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !belongs {
        return Err("NODE_APPROVAL_RUN_NOT_FOUND".into());
    }
    let mut statement = conn.prepare("SELECT json_extract(payloadJson,'$.approval.id') FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType=?3 ORDER BY seq DESC LIMIT 100").map_err(|error|error.to_string())?;
    let ids = statement
        .query_map(params![pid, rid, REQUEST_EVENT], |row| {
            row.get::<_, String>(0)
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let now = crate::models::now_ms();
    ids.into_iter()
        .map(|id| {
            read_envelope(conn, pid, rid, &id).and_then(|envelope| projected(conn, &envelope, now))
        })
        .collect()
}

pub(super) fn decide(
    conn: &Connection,
    pid: &str,
    rid: &str,
    approval_id: &str,
    expected_args_hash: &str,
    decision: &str,
    now: i64,
) -> Result<NodeToolApproval, String> {
    if !matches!(decision, "approved" | "rejected") {
        return Err("NODE_APPROVAL_DECISION_INVALID".into());
    }
    let envelope = read_envelope(conn, pid, rid, approval_id)?;
    let binding = authorize(conn, &envelope.authority, now)?;
    if binding.task_id != envelope.task_id || binding.plan_hash != envelope.plan_hash {
        return Err("NODE_APPROVAL_LEDGER_MISMATCH".into());
    }
    if envelope.approval.final_args_hash != expected_args_hash {
        return Err("NODE_APPROVAL_ARGUMENTS_CHANGED".into());
    }
    if consumed(conn, approval_id)? {
        return Err("NODE_APPROVAL_ALREADY_CONSUMED".into());
    }
    ex::decide_approval(conn, pid, approval_id, decision, "local-user", now)?;
    projected(conn, &envelope, now)
}

fn consume(
    conn: &Connection,
    authority: &Authority,
    approval_id: &str,
    now: i64,
) -> Result<(), String> {
    let envelope = read_envelope(conn, &authority.project_id, &authority.run_id, approval_id)?;
    if envelope.authority != *authority {
        return Err("NODE_APPROVAL_AUTHORITY_MISMATCH".into());
    }
    let binding = authorize(conn, authority, now)?;
    if binding.task_id != envelope.task_id || binding.plan_hash != envelope.plan_hash {
        return Err("NODE_APPROVAL_LEDGER_MISMATCH".into());
    }
    let current = ex::read_approval(conn, &authority.project_id, approval_id)?;
    if current.decision != "approved" || current.expires_at.is_none_or(|expires| expires <= now) {
        return Err("NODE_APPROVAL_NOT_APPROVED".into());
    }
    conn.execute("INSERT INTO orchestration_event(eventId,projectId,runId,nodeRunId,eventType,payloadJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![format!("node-tool-consumed-{approval_id}"),authority.project_id,authority.run_id,authority.node_run_id,CONSUMED_EVENT,
            json!({"approvalId":approval_id,"executionAttemptId":authority.execution_attempt_id,"argsHash":envelope.approval.final_args_hash}).to_string(),now])
        .map_err(|_| "NODE_APPROVAL_ALREADY_CONSUMED")?;
    Ok(())
}

/// Called on the dedicated MCP worker thread. Every DB access is short; no lock
/// is retained while waiting for a person, cancellation, or the original deadline.
pub(super) fn await_decision(
    authority: &Authority,
    rpc_id: &str,
    tool_name: &str,
    args: &Value,
    deadline: tokio::time::Instant,
    cancel: watch::Receiver<bool>,
) -> Result<(), String> {
    await_decision_with_check(
        authority,
        rpc_id,
        tool_name,
        args,
        deadline,
        cancel,
        &|| Ok(()),
    )
}

/// Waits for a node-tool decision while rechecking the live transport scope.
/// The callback is always invoked outside the orchestration DB lock so it may
/// safely inspect current run/task state itself.
pub(super) fn await_decision_with_check(
    authority: &Authority,
    rpc_id: &str,
    tool_name: &str,
    args: &Value,
    deadline: tokio::time::Instant,
    cancel: watch::Receiver<bool>,
    live_check: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    let check = || {
        if *cancel.borrow() || cancel.has_changed().is_err() {
            return Err("cancelled：节点审批已取消".to_owned());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("timeout：节点审批已达到原截止时间".to_owned());
        }
        live_check()?;
        Ok(())
    };
    check()?;
    let now = crate::models::now_ms();
    let deadline_ms = now.saturating_add(
        deadline
            .saturating_duration_since(tokio::time::Instant::now())
            .as_millis()
            .min(i64::MAX as u128) as i64,
    );
    let requested = super::with_conn(|conn| {
        request(conn, authority, rpc_id, tool_name, args, now, deadline_ms)
    })?;
    loop {
        check()?;
        let state = super::with_conn(|conn| {
            let envelope = read_envelope(
                conn,
                &authority.project_id,
                &authority.run_id,
                &requested.id,
            )?;
            let item = projected(conn, &envelope, crate::models::now_ms())?;
            Ok((item.decision, item.id))
        })?;
        match state.0.as_str() {
            "approved" => {
                check()?;
                super::with_conn(|conn| {
                    consume(conn, authority, &state.1, crate::models::now_ms())
                })?;
                check()?;
                return Ok(());
            }
            "pending" => std::thread::sleep(Duration::from_millis(50)),
            "rejected" => return Err("permission_denied：节点工具操作已拒绝".into()),
            "expired" => return Err("timeout：节点工具审批已过期".into()),
            _ => return Err("cancelled：节点审批所属尝试已失效或审批已消费".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::orchestration::{flow, ledger, run, types::*};

    fn setup() -> (Connection, Authority) {
        let conn = store::test_db();
        conn.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','fixture','.',0,0)",[]).unwrap();
        let definition: FlowDefinition = serde_json::from_value(json!({"schemaVersion":1,"direction":"forward","origin":"manual",
            "nodes":[
                {"id":"start","type":"start","title":"start","x":0,"y":0,"config":{}},
                {"id":"work","type":"exec","title":"work","x":0,"y":1,"config":{"cli":"codex","providerId":"p","model":"fixture","permission":"default","prompt":"fixture"}},
                {"id":"end","type":"end","title":"end","x":0,"y":2,"config":{}}],
            "edges":[{"id":"a","from":"start","to":"work"},{"id":"b","from":"work","to":"end"}]})).unwrap();
        let draft = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: None,
                name: "approval fixture".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        flow::publish(&conn, "p", &draft.summary.id, draft.summary.revision).unwrap();
        let rid = run::create(&conn, "p", &draft.summary.id, "manual", None, json!({})).unwrap();
        let detail = run::advance(&conn, "p", &rid).unwrap();
        let node = detail
            .nodes
            .iter()
            .find(|node| node.node_id == "work")
            .unwrap();
        let claim = ledger::begin(
            &conn,
            "p",
            &rid,
            node,
            "fixture-call",
            &node.config,
            "fixture",
        )
        .unwrap();
        run::update_node(&conn, "p", &rid, &node.id, "running", None, None, None).unwrap();
        let auth = Authority {
            project_id: "p".into(),
            run_id: rid,
            node_run_id: node.id.clone(),
            node_attempt: node.attempt,
            execution_attempt_id: claim.attempt_id,
        };
        (conn, auth)
    }

    fn args() -> Value {
        json!({"path":"result.txt","content":"approved body"})
    }

    #[test]
    fn approval_reuses_execution_ledger_and_consumes_only_once() {
        let (conn, auth) = setup();
        let now = crate::models::now_ms();
        let first = request(
            &conn,
            &auth,
            "rpc-1",
            "fs_write",
            &args(),
            now,
            now + 30_000,
        )
        .unwrap();
        let replay = request(
            &conn,
            &auth,
            "rpc-1",
            "fs_write",
            &args(),
            now + 1,
            now + 29_000,
        )
        .unwrap();
        assert_eq!(first.id, replay.id);
        assert_eq!(first.expires_at, replay.expires_at);
        assert_eq!(
            ex::read_approval(&conn, "p", &first.id).unwrap().decision,
            "pending"
        );
        let shown = list(&conn, "p", &auth.run_id).unwrap();
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].arguments, args());
        let approved = decide(
            &conn,
            "p",
            &auth.run_id,
            &first.id,
            &first.final_args_hash,
            "approved",
            now + 2,
        )
        .unwrap();
        assert_eq!(approved.decision, "approved");
        consume(&conn, &auth, &first.id, now + 3).unwrap();
        assert_eq!(
            list(&conn, "p", &auth.run_id).unwrap()[0].decision,
            "consumed"
        );
        assert!(consume(&conn, &auth, &first.id, now + 4)
            .unwrap_err()
            .contains("CONSUMED"));
        assert!(decide(
            &conn,
            "p",
            &auth.run_id,
            &first.id,
            &first.final_args_hash,
            "approved",
            now + 5
        )
        .is_err());
    }

    #[test]
    fn rejection_expiry_and_hash_mismatch_never_grant_a_permit() {
        let (conn, auth) = setup();
        let now = crate::models::now_ms();
        let first = request(
            &conn,
            &auth,
            "rpc-1",
            "fs_write",
            &args(),
            now,
            now + 30_000,
        )
        .unwrap();
        assert!(decide(
            &conn,
            "p",
            &auth.run_id,
            &first.id,
            "sha256:changed",
            "approved",
            now + 1
        )
        .is_err());
        assert_eq!(
            ex::read_approval(&conn, "p", &first.id).unwrap().decision,
            "pending"
        );
        decide(
            &conn,
            "p",
            &auth.run_id,
            &first.id,
            &first.final_args_hash,
            "rejected",
            now + 2,
        )
        .unwrap();
        assert!(consume(&conn, &auth, &first.id, now + 3).is_err());
        let expired = request(&conn, &auth, "rpc-2", "fs_write", &args(), now, now + 10).unwrap();
        assert!(decide(
            &conn,
            "p",
            &auth.run_id,
            &expired.id,
            &expired.final_args_hash,
            "approved",
            now + 11
        )
        .is_err());
        assert_eq!(
            ex::read_approval(&conn, "p", &expired.id).unwrap().decision,
            "expired"
        );
        assert!(request(&conn, &auth, "rpc-late", "fs_write", &args(), now, now).is_err());
    }

    #[test]
    fn scope_drift_cross_run_and_revocation_are_rejected() {
        let (conn, auth) = setup();
        let now = crate::models::now_ms();
        let first = request(
            &conn,
            &auth,
            "rpc-1",
            "fs_write",
            &args(),
            now,
            now + 30_000,
        )
        .unwrap();
        assert!(decide(
            &conn,
            "q",
            &auth.run_id,
            &first.id,
            &first.final_args_hash,
            "approved",
            now + 1
        )
        .is_err());
        assert!(decide(
            &conn,
            "p",
            "foreign-run",
            &first.id,
            &first.final_args_hash,
            "approved",
            now + 1
        )
        .is_err());
        let mut old = auth.clone();
        old.node_attempt += 1;
        assert!(request(&conn, &old, "rpc-2", "fs_write", &args(), now, now + 1000).is_err());
        let mut foreign = auth.clone();
        foreign.execution_attempt_id = "foreign-attempt".into();
        assert!(request(
            &conn,
            &foreign,
            "rpc-2",
            "fs_write",
            &args(),
            now,
            now + 1000
        )
        .is_err());
        conn.execute(
            "UPDATE orchestration_authorization SET enabled=0 WHERE projectId='p'",
            [],
        )
        .unwrap();
        assert!(decide(
            &conn,
            "p",
            &auth.run_id,
            &first.id,
            &first.final_args_hash,
            "approved",
            now + 1
        )
        .is_err());
        assert_eq!(
            list(&conn, "p", &auth.run_id).unwrap()[0].decision,
            "cancelled"
        );
    }

    #[test]
    fn fence_lease_stop_and_read_only_node_are_enforced() {
        for mutation in [
            "UPDATE execution_task SET fencingToken=fencingToken+1",
            "UPDATE execution_task SET stopPending=1",
            "UPDATE execution_attempt SET leaseUntil=0",
            "UPDATE orchestration_run SET status='stopping'",
        ] {
            let (conn, auth) = setup();
            let now = crate::models::now_ms();
            conn.execute(mutation, []).unwrap();
            assert!(
                request(&conn, &auth, "rpc-1", "fs_write", &args(), now, now + 1000).is_err(),
                "{mutation}"
            );
        }
        let (conn, auth) = setup();
        let now = crate::models::now_ms();
        conn.execute(
            "UPDATE orchestration_node_run SET type='review' WHERE id=?1",
            [&auth.node_run_id],
        )
        .unwrap();
        assert!(request(&conn, &auth, "rpc-1", "fs_write", &args(), now, now + 1000).is_err());
    }

    #[test]
    fn exact_tool_arguments_and_cancel_before_request_are_fail_closed() {
        let (conn, auth) = setup();
        let now = crate::models::now_ms();
        for (name, args) in [
            ("shell", json!({"command":"x"})),
            ("fs_write", json!({"path":"../escape","content":"x"})),
            (
                "fs_edit",
                json!({"path":"x","oldText":"a","newText":"b","root":"foreign"}),
            ),
        ] {
            assert!(request(&conn, &auth, "rpc-1", name, &args, now, now + 1000).is_err());
        }
        let (stop, cancel) = watch::channel(false);
        stop.send(true).unwrap();
        assert!(await_decision(
            &auth,
            "rpc",
            "fs_write",
            &args(),
            tokio::time::Instant::now() + Duration::from_secs(1),
            cancel
        )
        .unwrap_err()
        .starts_with("cancelled"));
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM execution_approval", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn live_transport_gate_rejects_before_persisting_approval() {
        let (conn, auth) = setup();
        let (_stop, cancel) = watch::channel(false);
        let gate_calls = std::sync::atomic::AtomicUsize::new(0);
        let result = await_decision_with_check(
            &auth,
            "rpc-live-gate",
            "fs_write",
            &args(),
            tokio::time::Instant::now() + Duration::from_secs(1),
            cancel,
            &|| {
                gate_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Err("cancelled：transport scope closed".into())
            },
        );
        assert_eq!(result.unwrap_err(), "cancelled：transport scope closed");
        assert_eq!(gate_calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM execution_approval", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }
}
