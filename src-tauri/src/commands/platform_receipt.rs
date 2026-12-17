//! FEAT-025: terminal tool receipts and a recoverable, host-bound turn snapshot.
//! Recovery materializes local history only. It never calls a business tool.
use super::*;
use crate::commands::platform_context as memory;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const MAX_CHECKPOINT_BYTES: usize = 64 * 1024 * 1024;
const MAX_RECOVERY_TURNS: usize = 128;
/// 检查点结构防篡改上限，与代理工具调用次数无关（CR-154 已取消代理总次数上限）。
const MAX_CHECKPOINT_RECEIPTS: usize = 65_536;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    call_id: String,
    tool: String,
    args: Value,
    operation_hash: String,
    // Empty only for checkpoints written before permission was bound.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    permission: String,
    state: String,
    result: String,
    is_error: bool,
}

struct Checkpoint {
    scope_hash: String,
    user_hash: String,
    messages: Vec<ChatMsg>,
    receipts: Vec<Receipt>,
}

#[derive(Clone)]
pub(super) struct Input<'a> {
    pub session: &'a str,
    pub turn: &'a str,
    pub scope_hash: String,
    pub base_len: usize,
    pub messages: &'a [ChatMsg],
    pub call: &'a ToolCall,
    pub args: &'a Value,
    pub outcome: &'a StreamOutcome,
}

pub(super) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS platform_turn_checkpoint (
        sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        turnId TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
        scopeHash TEXT NOT NULL,userHash TEXT NOT NULL,transcriptJson TEXT NOT NULL,
        receiptJson TEXT NOT NULL,checkpointHash TEXT NOT NULL,
        createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,
        PRIMARY KEY(sessionId,turnId));",
    )
    .map_err(|e| e.to_string())
}

fn invalid() -> String {
    "OPERATION_RECEIPT_INVALID：中断回执身份或来源无法核验，未自动重放".into()
}

fn permission_label(permission: policy::Permission) -> &'static str {
    match permission {
        policy::Permission::Readonly => "readonly",
        policy::Permission::Limited => "limited",
        policy::Permission::Full => "full",
    }
}

fn permission_matches(receipts: &[Receipt], current: &str) -> bool {
    receipts
        .iter()
        .all(|receipt| receipt.permission.is_empty() || receipt.permission == current)
}

fn user_hash_source(
    conn: &Connection,
    session: &str,
    turn: &str,
    stable: bool,
) -> Result<Value, String> {
    let (content, refs, meta): (String, Option<String>, Option<String>) = conn.query_row(
        "SELECT content,refsJson,metaJson FROM message WHERE sessionId=?1 AND id=?2 AND role='user'",
        params![session, turn], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_| invalid())?;
    // Preserve the checkpoint's array serialization contract, while sharing
    // the host-field projection with the durable lifecycle.
    let mut meta = meta
        .map(|text| serde_json::from_str::<Value>(&text))
        .transpose()
        .map_err(|_| invalid())?;
    if let Some(Value::Object(object)) = meta.as_mut() {
        crate::commands::platform_turn_lifecycle::strip_host_observations(object, stable);
        if object.is_empty() {
            meta = None;
        }
    }
    Ok(json!([session, turn, content, refs, meta]))
}

fn user_hash(conn: &Connection, session: &str, turn: &str) -> Result<String, String> {
    let source = user_hash_source(conn, session, turn, true)?;
    Ok(format!(
        "{}{}",
        crate::commands::platform_turn_lifecycle::INPUT_HASH_VERSION,
        memory::hash(&source.to_string())
    ))
}

fn user_matches(
    conn: &Connection,
    session: &str,
    turn: &str,
    stored: &str,
) -> Result<bool, String> {
    let stable = user_hash(conn, session, turn)?;
    let prefix = crate::commands::platform_turn_lifecycle::INPUT_HASH_VERSION;
    if stored.starts_with(prefix) {
        return Ok(stored == stable);
    }
    if !crate::commands::platform_turn_lifecycle::is_legacy_input_hash(stored) {
        return Ok(false);
    }
    if Some(stored) == stable.strip_prefix(prefix) {
        return Ok(true);
    }
    Ok(stored == memory::hash(&user_hash_source(conn, session, turn, false)?.to_string()))
}

fn checkpoint_hash(session: &str, turn: &str, checkpoint: &Checkpoint) -> Result<String, String> {
    let text = serde_json::to_string(&(
        session,
        turn,
        &checkpoint.scope_hash,
        &checkpoint.user_hash,
        &checkpoint.messages,
        &checkpoint.receipts,
    ))
    .map_err(|e| e.to_string())?;
    if text.len() > MAX_CHECKPOINT_BYTES {
        return Err("OPERATION_RECEIPT_LIMIT：恢复检查点超出预算".into());
    }
    Ok(memory::hash(&text))
}

fn load(conn: &Connection, session: &str, turn: &str) -> Result<Option<Checkpoint>, String> {
    let row: Option<(String,String,String,String,String)> = conn.query_row(
        "SELECT scopeHash,userHash,transcriptJson,receiptJson,checkpointHash FROM platform_turn_checkpoint WHERE sessionId=?1 AND turnId=?2",
        params![session,turn], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|e|e.to_string())?;
    let Some((scope_hash, user_hash, transcript, receipts, stored_hash)) = row else {
        return Ok(None);
    };
    if transcript.len().saturating_add(receipts.len()) > MAX_CHECKPOINT_BYTES {
        return Err(invalid());
    }
    let checkpoint = Checkpoint {
        scope_hash,
        user_hash,
        messages: serde_json::from_str(&transcript).map_err(|_| invalid())?,
        receipts: serde_json::from_str(&receipts).map_err(|_| invalid())?,
    };
    if checkpoint_hash(session, turn, &checkpoint)? != stored_hash {
        return Err(invalid());
    }
    Ok(Some(checkpoint))
}

fn input_receipts(conn: &Connection, input: &Input<'_>) -> Result<Vec<Receipt>, String> {
    migrate(conn)?;
    if parse_tool_arguments(&input.call.arguments).map_err(|_| invalid())? != *input.args {
        return Err(invalid());
    }
    let Some(previous) = load(conn, input.session, input.turn)? else {
        return Ok(Vec::new());
    };
    if !user_matches(conn, input.session, input.turn, &previous.user_hash)? {
        return Err(invalid());
    }
    Ok(previous.receipts)
}

fn store(
    conn: &Connection,
    input: &Input<'_>,
    receipts: Vec<Receipt>,
    result: Option<&ToolOutcome>,
) -> Result<(), String> {
    let session = input.session;
    let turn = input.turn;
    let start = input.base_len.saturating_sub(1);
    let mut messages = input.messages.get(start..).ok_or_else(invalid)?.to_vec();
    if !matches!(messages.first(), Some(ChatMsg::User(_))) {
        return Err(invalid());
    }
    let matching = messages
        .iter()
        .filter_map(|message| match message {
            ChatMsg::Assistant { tool_calls, .. } => Some(tool_calls),
            _ => None,
        })
        .flatten()
        .filter(|call| call.id == input.call.id)
        .collect::<Vec<_>>();
    if matching.len() != 1
        || matching[0].name != input.call.name
        || matching[0].arguments != input.call.arguments
    {
        return Err(invalid());
    }
    let raw: BTreeMap<_, _> = input
        .outcome
        .tool_results
        .iter()
        .map(|(id, content, _)| (id, content))
        .collect();
    for message in &mut messages {
        if let ChatMsg::Tool {
            call_id, content, ..
        } = message
        {
            if let Some(original) = raw.get(call_id) {
                *content = (*original).clone();
            }
        }
    }
    if let Some(result) = result {
        messages.push(ChatMsg::Tool {
            call_id: input.call.id.clone(),
            content: result.content.clone(),
            is_error: result.is_error,
        });
    }
    let checkpoint = Checkpoint {
        scope_hash: input.scope_hash.clone(),
        user_hash: user_hash(conn, session, turn)?,
        messages,
        receipts,
    };
    checked_messages(conn, session, turn, &checkpoint)?;
    let stamp = checkpoint_hash(session, turn, &checkpoint)?;
    conn.execute("INSERT INTO platform_turn_checkpoint(sessionId,turnId,scopeHash,userHash,transcriptJson,receiptJson,checkpointHash,createdAt,updatedAt)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8) ON CONFLICT(sessionId,turnId) DO UPDATE SET
        scopeHash=excluded.scopeHash,userHash=excluded.userHash,transcriptJson=excluded.transcriptJson,
        receiptJson=excluded.receiptJson,checkpointHash=excluded.checkpointHash,updatedAt=excluded.updatedAt",
        params![session,turn,checkpoint.scope_hash,checkpoint.user_hash,
            serde_json::to_string(&checkpoint.messages).map_err(|e|e.to_string())?,
            serde_json::to_string(&checkpoint.receipts).map_err(|e|e.to_string())?,stamp,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    Ok(())
}

pub(super) fn start(conn: &Connection, input: &Input<'_>) -> Result<(), String> {
    let mut receipts = input_receipts(conn, input)?;
    let permission = permission_label(policy::permission(conn, input.session)?);
    if !permission_matches(&receipts, permission) {
        return Err(invalid());
    }
    let operation_hash = policy::operation_hash(&input.call.name, input.args);
    if receipts
        .iter()
        .any(|receipt| receipt.call_id == input.call.id || receipt.operation_hash == operation_hash)
    {
        return Err(invalid());
    }
    receipts.push(Receipt {
        call_id: input.call.id.clone(),
        tool: input.call.name.clone(),
        args: input.args.clone(),
        operation_hash,
        permission: permission.into(),
        state: "started".into(),
        result: String::new(),
        is_error: true,
    });
    store(conn, input, receipts, None)
}

pub(super) fn save(
    conn: &Connection,
    input: Input<'_>,
    result: &ToolOutcome,
    state: &str,
) -> Result<(), String> {
    let mut receipts = input_receipts(conn, &input)?;
    let permission = permission_label(policy::permission(conn, input.session)?);
    if !permission_matches(&receipts, permission) {
        return Err(invalid());
    }
    let operation_hash = policy::operation_hash(&input.call.name, input.args);
    if let Some(previous) = receipts.iter().find(|receipt| {
        receipt.call_id == input.call.id || receipt.operation_hash == operation_hash
    }) {
        if previous.call_id != input.call.id
            || previous.tool != input.call.name
            || previous.args != *input.args
            || previous.operation_hash != operation_hash
            || previous.state != "started"
            || !previous.permission.is_empty() && previous.permission != permission
        {
            return Err(invalid());
        }
        receipts.retain(|receipt| receipt.call_id != input.call.id);
    }
    receipts.push(Receipt {
        call_id: input.call.id.clone(),
        tool: input.call.name.clone(),
        args: input.args.clone(),
        operation_hash,
        permission: permission.into(),
        state: state.into(),
        result: result.content.clone(),
        is_error: result.is_error,
    });
    store(conn, &input, receipts, Some(result))
}

fn checked_messages(
    conn: &Connection,
    session: &str,
    turn: &str,
    checkpoint: &Checkpoint,
) -> Result<Vec<ChatMsg>, String> {
    if checkpoint.messages.is_empty()
        || !matches!(checkpoint.messages.first(), Some(ChatMsg::User(_)))
        || checkpoint
            .messages
            .iter()
            .enumerate()
            .any(|(i, m)| matches!(m, ChatMsg::System(_)) || i > 0 && matches!(m, ChatMsg::User(_)))
    {
        return Err(invalid());
    }
    let mut calls = BTreeMap::new();
    let mut call_order = Vec::new();
    let mut results = BTreeMap::new();
    for message in &checkpoint.messages {
        match message {
            ChatMsg::Assistant { tool_calls, .. } => {
                for call in tool_calls {
                    if calls.insert(call.id.clone(), call).is_some() {
                        return Err(invalid());
                    }
                    call_order.push(call.id.clone());
                }
            }
            ChatMsg::Tool {
                call_id,
                content,
                is_error,
            } => {
                if results
                    .insert(call_id.clone(), (content, *is_error))
                    .is_some()
                {
                    return Err(invalid());
                }
            }
            _ => (),
        }
    }
    if calls.len() > MAX_CHECKPOINT_RECEIPTS
        || checkpoint.receipts.is_empty()
        || checkpoint.receipts.len() > MAX_CHECKPOINT_RECEIPTS
    {
        return Err(invalid());
    }
    if !permission_matches(
        &checkpoint.receipts,
        permission_label(policy::permission(conn, session)?),
    ) {
        return Err(invalid());
    }
    let mut receipt_ids = std::collections::BTreeSet::new();
    for receipt in &checkpoint.receipts {
        let call = calls.get(&receipt.call_id).ok_or_else(invalid)?;
        let args = parse_tool_arguments(&call.arguments).map_err(|_| invalid())?;
        if !receipt_ids.insert(&receipt.call_id)
            || call.name != receipt.tool
            || args != receipt.args
            || policy::operation_hash(&receipt.tool, &receipt.args) != receipt.operation_hash
        {
            return Err(invalid());
        }
        let state: String = conn.query_row("SELECT state FROM platform_operation WHERE sessionId=?1 AND turnId=?2 AND operationHash=?3 AND tool=?4",
            params![session,turn,receipt.operation_hash,receipt.tool],|r|r.get(0)).map_err(|_|invalid())?;
        if receipt.state == "started" {
            if !matches!(state.as_str(), "started" | "unknown")
                || !receipt.result.is_empty()
                || !receipt.is_error
                || results.contains_key(&receipt.call_id)
            {
                return Err(invalid());
            }
        } else if state != receipt.state
            || !matches!(state.as_str(), "succeeded" | "failed" | "unknown")
            || results.get(&receipt.call_id) != Some(&(&receipt.result, receipt.is_error))
        {
            return Err(invalid());
        }
    }
    let mut messages = checkpoint.messages.clone();
    for id in call_order {
        let call = calls.get(&id).ok_or_else(invalid)?;
        if results.contains_key(&id) {
            continue;
        }
        let state: Option<String> = match parse_tool_arguments(&call.arguments) {
            Ok(args) => {
                let hash = policy::operation_hash(&call.name, &args);
                if checkpoint
                    .receipts
                    .iter()
                    .any(|r| r.operation_hash == hash && r.call_id != id)
                {
                    None
                } else {
                    conn.query_row("SELECT state FROM platform_operation WHERE sessionId=?1 AND turnId=?2 AND operationHash=?3 AND tool=?4",
                    params![session,turn,hash,call.name],|r|r.get(0)).optional().map_err(|e|e.to_string())?
                }
            }
            Err(_) => None,
        };
        let content = match state.as_deref() {
            None => "未执行：发送已停止".to_string(),
            Some("started" | "unknown") => {
                "OPERATION_UNKNOWN：操作结果未知，未自动重放；请先核实外部实际结果".to_string()
            }
            _ => return Err(invalid()),
        };
        messages.push(ChatMsg::Tool {
            call_id: id,
            content,
            is_error: true,
        });
    }
    memory::validate_pairs(&messages).map_err(|_| invalid())?;
    Ok(messages)
}

fn display_outcome(messages: &[ChatMsg]) -> StreamOutcome {
    let mut outcome = StreamOutcome::default();
    outcome.aborted = true;
    for message in messages {
        match message {
            ChatMsg::Assistant {
                text,
                tool_calls,
                raw_blocks,
            } => {
                for block in raw_blocks {
                    if block["type"] == "thinking" {
                        if let Some(text) = block["thinking"].as_str() {
                            outcome.push_thinking(text);
                        }
                    }
                }
                outcome.push_text(text);
                for call in tool_calls {
                    outcome.push_tool_use(
                        call.id.clone(),
                        call.name.clone(),
                        visible_tool_input(call),
                    );
                }
            }
            ChatMsg::Tool {
                call_id,
                content,
                is_error,
            } => outcome.push_tool_result(call_id.clone(), content.clone(), *is_error, None),
            _ => (),
        }
    }
    outcome
}

/// Only the beginning of a newly reserved send uses this recovery entry point.
/// Source validation happens before any recovered bytes become model history.
pub(super) fn recover(
    conn: &Connection,
    session: &crate::models::SessionMeta,
    managed: bool,
) -> Result<(), String> {
    migrate(conn)?;
    policy::recover(conn, &session.id)?;
    let legacy_orphan:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM platform_operation o JOIN message m ON m.id=o.turnId AND m.sessionId=o.sessionId AND m.role='user'
        WHERE o.sessionId=?1 AND o.state IN ('succeeded','failed')
        AND NOT EXISTS(SELECT 1 FROM session_context_turn t WHERE t.sessionId=o.sessionId AND t.userMessageId=o.turnId)
        AND NOT EXISTS(SELECT 1 FROM platform_turn_checkpoint c WHERE c.sessionId=o.sessionId AND c.turnId=o.turnId))",
        [&session.id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if legacy_orphan {
        return Err(
            "OPERATION_RESULT_PENDING：旧轮次工具结果不可恢复，已阻止新发送，需人工核实原操作"
                .into(),
        );
    }
    let mut stmt=conn.prepare("SELECT c.turnId FROM platform_turn_checkpoint c JOIN message m ON m.id=c.turnId AND m.sessionId=c.sessionId AND m.role='user'
        WHERE c.sessionId=?1 AND NOT EXISTS(SELECT 1 FROM session_context_turn t WHERE t.sessionId=c.sessionId AND t.userMessageId=c.turnId)
        ORDER BY m.rowid LIMIT ?2").map_err(|e|e.to_string())?;
    let turns = stmt
        .query_map(params![session.id, (MAX_RECOVERY_TURNS + 1) as i64], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(stmt);
    if turns.len() > MAX_RECOVERY_TURNS {
        return Err("OPERATION_RECEIPT_LIMIT：待恢复轮次超出预算".into());
    }
    for turn in turns {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM session_context_turn WHERE sessionId=?1 AND userMessageId=?2)",params![session.id,turn],|r|r.get(0)).map_err(|e|e.to_string())?;
        if exists {
            continue;
        }
        let checkpoint = load(&tx, &session.id, &turn)?.ok_or_else(invalid)?;
        // Normal recovery occurs before the next user is accepted. Older
        // interleaved legacy turns cannot safely append rows to this group.
        let later_user:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM message WHERE sessionId=?1 AND role='user' AND rowid>(SELECT rowid FROM message WHERE id=?2))",
            params![session.id,turn],|r|r.get(0)).map_err(|e|e.to_string())?;
        if later_user {
            return Err(
                "OPERATION_RECEIPT_INVALID：旧中断轮次已有后续输入，需核实原历史，未自动重放"
                    .into(),
            );
        }
        if !user_matches(&tx, &session.id, &turn, &checkpoint.user_hash)? {
            return Err(invalid());
        }
        let scope = if managed {
            memory::managed_scope_stamp(session)
        } else {
            memory::scope_stamp(&tx, session)?
        };
        let accepted = if managed {
            scope.value == checkpoint.scope_hash
        } else {
            memory::accepted_scope(&tx, &scope, &checkpoint.scope_hash)?
        };
        if !accepted {
            return Err(
                "CONTEXT_SOURCE_CHANGED：中断回执的资料来源或授权已变化，未自动重放".into(),
            );
        }
        let mut messages = checked_messages(&tx, &session.id, &turn, &checkpoint)?;
        let outcome = display_outcome(&messages);
        if !managed {
            for message in &mut messages {
                if let ChatMsg::Tool {
                    call_id, content, ..
                } = message
                {
                    if content.len() > memory::MAX_PAGE_BYTES {
                        *content = context_runtime::result_preview(&turn, call_id, content);
                    }
                }
            }
            memory::project_live_knowledge(&tx, &scope, &turn, &messages)?;
        }
        crate::commands::chat::insert_assistant_messages(&tx, &session.id, &outcome)
            .map_err(|e| e.to_string())?;
        memory::save_transcript(&tx, &scope, &turn, &messages)?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod cr141_tests {
    use super::*;

    #[test]
    fn cr141_receipt_input_uses_the_same_host_field_projection_and_reads_legacy() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE message(id TEXT,sessionId TEXT,role TEXT,content TEXT,refsJson TEXT,metaJson TEXT);
            INSERT INTO message VALUES('u','s','user','question','[]','{\"origin\":\"managed\",\"attachments\":[1]}');").unwrap();
        let stable = user_hash(&conn, "s", "u").unwrap();
        let legacy = memory::hash(
            &user_hash_source(&conn, "s", "u", false)
                .unwrap()
                .to_string(),
        );
        conn.execute("UPDATE message SET metaJson=?1", [r#"{"origin":"managed","attachments":[1],"turnId":"u","workDurationMs":42,"workDurationSource":"host_monotonic","sessionStats":{"complete":false}}"#]).unwrap();
        assert!(user_matches(&conn, "s", "u", &stable).unwrap());
        assert!(user_matches(&conn, "s", "u", &legacy).unwrap());
        conn.execute(
            "UPDATE message SET metaJson=?1",
            [r#"{"origin":"ordinary","attachments":[1]}"#],
        )
        .unwrap();
        assert!(!user_matches(&conn, "s", "u", &stable).unwrap());
        assert!(!user_matches(&conn, "s", "u", &legacy).unwrap());
        assert!(!user_matches(&conn, "s", "u", "input-v999:unknown").unwrap());
    }
}
