//! FEAT-025：平台接受轮次的持久生命周期。只记录host已提交的轮次状态，
//! 不改变工具回执、权限或协议回放合同。

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::sync::OnceLock;

static OWNER_EPOCH: OnceLock<String> = OnceLock::new();
pub(crate) const INPUT_HASH_VERSION: &str = "input-v2:";

pub(crate) fn is_legacy_input_hash(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(|digest| {
        digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

pub(crate) fn strip_host_observations(object: &mut serde_json::Map<String, Value>, stable: bool) {
    object.remove("sessionStats");
    if stable {
        for field in ["turnId", "workDurationMs", "workDurationSource"] {
            object.remove(field);
        }
    }
}

pub(crate) fn owner_epoch() -> &'static str {
    OWNER_EPOCH.get_or_init(|| crate::models::new_id("platform-owner-epoch"))
}

pub(crate) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS platform_turn_lifecycle (
            sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
            turnId TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
            state TEXT NOT NULL CHECK(state IN ('accepted','completed','interrupted')),
            ownerEpoch TEXT NOT NULL,
            scopeHash TEXT NOT NULL,
            inputHash TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY(sessionId,turnId)
         );
         CREATE INDEX IF NOT EXISTS idx_platform_turn_lifecycle_state
            ON platform_turn_lifecycle(sessionId,state);",
    )
    .map_err(|error| error.to_string())
}

fn input_source(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
    stable: bool,
) -> Result<Value, String> {
    let row: Option<(String, String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT role,content,refsJson,metaJson FROM message WHERE id=?1 AND sessionId=?2",
            params![turn_id, session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let (role, content, refs, meta) = row.ok_or("平台轮次原消息不存在")?;
    if role != "user" {
        return Err("平台轮次关联的消息不是用户消息".into());
    }
    let mut meta = match meta {
        Some(raw) => serde_json::from_str::<Value>(&raw).map_err(|_| "原消息元信息无效")?,
        None => json!({}),
    };
    let object = meta.as_object_mut().ok_or("原消息元信息不是对象")?;
    // These fields are observations written by the host after acceptance. Keep
    // all other metadata (including attachments) in the immutable user input.
    strip_host_observations(object, stable);
    Ok(json!({"sessionId":session_id,"turnId":turn_id,"role":role,
        "content":content,"refsJson":refs,"meta":meta}))
}

fn user_input_hash(conn: &Connection, session_id: &str, turn_id: &str) -> Result<String, String> {
    let source = input_source(conn, session_id, turn_id, true)?;
    Ok(format!(
        "{INPUT_HASH_VERSION}{}",
        crate::commands::platform_context::hash(&source.to_string())
    ))
}

fn input_matches(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
    stored: &str,
) -> Result<bool, String> {
    let stable = user_input_hash(conn, session_id, turn_id)?;
    if stored.starts_with(INPUT_HASH_VERSION) {
        return Ok(stored == stable);
    }
    // The existing hash helper includes a sha256: algorithm prefix. A prior
    // accepted row predates the input version prefix and normally host timing.
    // A legacy row already containing timing is checked against its exact old
    // projection as well. Unknown versions and non-digests fail closed.
    if !is_legacy_input_hash(stored) {
        return Ok(false);
    }
    if Some(stored) == stable.strip_prefix(INPUT_HASH_VERSION) {
        return Ok(true);
    }
    let legacy = input_source(conn, session_id, turn_id, false)?;
    Ok(stored == crate::commands::platform_context::hash(&legacy.to_string()))
}

pub(crate) fn accept(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
    scope_hash: &str,
    epoch: &str,
) -> Result<(), String> {
    let input_hash = user_input_hash(conn, session_id, turn_id)?;
    let now = crate::models::now_ms();
    conn.execute(
        "INSERT INTO platform_turn_lifecycle(sessionId,turnId,state,ownerEpoch,scopeHash,inputHash,reason,createdAt,updatedAt)
         VALUES(?1,?2,'accepted',?3,?4,?5,'',?6,?6)",
        params![session_id, turn_id, epoch, scope_hash, input_hash, now],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn complete(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
    epoch: &str,
) -> Result<(), String> {
    let stored: Option<(String, String)> = conn
        .query_row(
            "SELECT state,inputHash FROM platform_turn_lifecycle WHERE sessionId=?1 AND turnId=?2 AND ownerEpoch=?3",
            params![session_id, turn_id, epoch],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match stored {
        Some((state, input_hash))
            if state == "accepted" && input_matches(conn, session_id, turn_id, &input_hash)? => {}
        Some((_, input_hash)) if !input_matches(conn, session_id, turn_id, &input_hash)? => {
            return Err("平台轮次原输入已变化".into())
        }
        Some(_) => return Err("平台轮次状态不允许完成".into()),
        None => return Err("平台轮次接受记录不存在".into()),
    }
    let changed = conn
        .execute(
            "UPDATE platform_turn_lifecycle SET state='completed',reason='',updatedAt=?4
             WHERE sessionId=?1 AND turnId=?2 AND ownerEpoch=?3 AND state='accepted'",
            params![session_id, turn_id, epoch, crate::models::now_ms()],
        )
        .map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err("平台轮次状态在保存期间已变化".into());
    }
    Ok(())
}

/// Close a currently accepted turn as an explicit same-process interruption.
/// The caller must invoke this on the transaction that persists any partial
/// assistant/tool transcript so the durable lifecycle state cannot claim a
/// completed turn after a known run error or user stop.
pub(crate) fn interrupt_in_transaction(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
    epoch: &str,
    reason: &str,
) -> Result<bool, String> {
    let safe_reason = match reason {
        "run-aborted" | "terminal-persist-failed" => reason,
        _ => return Err("平台轮次中断原因无效".into()),
    };
    let stored: Option<(String, String)> = conn
        .query_row(
            "SELECT state,inputHash FROM platform_turn_lifecycle WHERE sessionId=?1 AND turnId=?2 AND ownerEpoch=?3",
            params![session_id, turn_id, epoch],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match stored {
        Some((state, input_hash))
            if state == "accepted" && input_matches(conn, session_id, turn_id, &input_hash)? => {}
        Some((_, input_hash)) if !input_matches(conn, session_id, turn_id, &input_hash)? => {
            return Err("平台轮次原输入已变化".into())
        }
        Some(_) => return Err("平台轮次状态不允许中断".into()),
        None => return Err("平台轮次接受记录不存在".into()),
    }
    let changed = conn
        .execute(
            "UPDATE platform_turn_lifecycle SET state='interrupted',reason=?4,updatedAt=?5
             WHERE sessionId=?1 AND turnId=?2 AND ownerEpoch=?3 AND state='accepted'",
            params![
                session_id,
                turn_id,
                epoch,
                safe_reason,
                crate::models::now_ms()
            ],
        )
        .map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err("平台轮次状态在保存期间已变化".into());
    }
    Ok(true)
}

pub(crate) fn interrupt_aborted(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
    epoch: &str,
) -> Result<bool, String> {
    let has_accepted: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM platform_turn_lifecycle WHERE sessionId=?1 AND turnId=?2 AND state='accepted' AND ownerEpoch=?3)",
            params![session_id, turn_id, epoch],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !has_accepted {
        return Ok(false);
    }
    interrupt_in_transaction(conn, session_id, turn_id, epoch, "run-aborted")
}

/// Called only after confirming the session has no live turn. A failed same-host
/// cleanup must not let the next operation consume the still-accepted input.
pub(crate) fn require_settled_current_epoch(
    conn: &Connection,
    session_id: &str,
) -> Result<(), String> {
    let pending: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM platform_turn_lifecycle WHERE sessionId=?1 AND state='accepted' AND ownerEpoch=?2)",
        params![session_id, owner_epoch()],
        |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if pending {
        return Err("上一轮未能记录结束状态，请重新打开应用后再试".into());
    }
    Ok(())
}

/// Only an epoch mismatch proves that a prior accepted turn belongs to a
/// different host lifetime. Current-process accepted turns remain untouched.
pub(crate) fn reconcile_old_epoch(
    conn: &Connection,
    session_id: &str,
    current_epoch: &str,
) -> Result<usize, String> {
    let mut statement = conn
        .prepare(
            "SELECT turnId,inputHash FROM platform_turn_lifecycle
             WHERE sessionId=?1 AND state='accepted' AND ownerEpoch<>?2 ORDER BY createdAt,turnId",
        )
        .map_err(|error| error.to_string())?;
    let records = statement
        .query_map(params![session_id, current_epoch], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    drop(statement);

    if records.is_empty() {
        return Ok(0);
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut changed = 0;
    for (turn_id, expected_hash) in records {
        if !input_matches(&tx, session_id, &turn_id, &expected_hash)? {
            return Err("平台轮次原输入已变化；中断状态未作推断".into());
        }
        changed += tx
            .execute(
                "UPDATE platform_turn_lifecycle SET state='interrupted',reason='process-exit',updatedAt=?3
                 WHERE sessionId=?1 AND turnId=?2 AND state='accepted' AND ownerEpoch<>?4",
                params![session_id, turn_id, crate::models::now_ms(), current_epoch],
            )
            .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(changed)
}

#[derive(Clone, Debug)]
pub(crate) struct InterruptedTurn {
    pub turn_id: String,
    pub created_at: i64,
    pub content: String,
    reason: String,
}

pub(crate) fn interrupted_for_session(
    conn: &Connection,
    session_id: &str,
) -> Result<Vec<InterruptedTurn>, String> {
    let mut statement = conn
        .prepare(
            "SELECT lifecycle.turnId,lifecycle.inputHash,lifecycle.reason,message.createdAt
             FROM platform_turn_lifecycle lifecycle
             JOIN message ON message.id=lifecycle.turnId AND message.sessionId=lifecycle.sessionId
             WHERE lifecycle.sessionId=?1 AND lifecycle.state='interrupted'
             ORDER BY message.createdAt,message.rowid",
        )
        .map_err(|error| error.to_string())?;
    let records = statement
        .query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    drop(statement);
    records
        .into_iter()
        .map(|(turn_id, expected_hash, reason, created_at)| {
            if !input_matches(conn, session_id, &turn_id, &expected_hash)? {
                return Err("平台轮次原输入已变化；中断提示不可核验".into());
            }
            let content = match reason.as_str() {
                "process-exit" => {
                    "应用在上一轮回复完成前退出。原问题已保留，未自动重新发送。可输入新的消息继续。"
                }
                "run-aborted" => {
                    "上一轮未能完成。原问题已保留，未自动重新发送。可输入新的消息继续。"
                }
                "terminal-persist-failed" => {
                    "上一轮回复保存失败。原问题与已记录的工具回执已保留，未自动重新执行。"
                }
                _ => return Err("平台轮次中断原因无法核验".into()),
            };
            Ok(InterruptedTurn {
                turn_id,
                created_at,
                content: content.into(),
                reason,
            })
        })
        .collect()
}

/// Rebind the verified, terminal fact to the new message in the fork's copy
/// transaction. A fork has no source transcript or authority to inherit.
pub(crate) fn copy_interruption(
    tx: &rusqlite::Transaction<'_>,
    session_id: &str,
    turn_id: &str,
    source: &InterruptedTurn,
) -> Result<(), String> {
    let input_hash = user_input_hash(tx, session_id, turn_id)?;
    let now = crate::models::now_ms();
    tx.execute(
        "INSERT INTO platform_turn_lifecycle(sessionId,turnId,state,ownerEpoch,scopeHash,inputHash,reason,createdAt,updatedAt)
         VALUES(?1,?2,'interrupted',?3,'',?4,?5,?6,?6)",
        params![session_id, turn_id, owner_epoch(), input_hash, source.reason, now],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn interrupted_turn_ids(
    conn: &Connection,
    session_id: &str,
) -> Result<std::collections::BTreeSet<String>, String> {
    Ok(interrupted_for_session(conn, session_id)?
        .into_iter()
        .map(|record| record.turn_id)
        .collect())
}

pub(crate) fn projection_message(
    conn: &Connection,
    session_id: &str,
    record: &InterruptedTurn,
) -> Result<crate::models::ChatMessage, String> {
    let content = if has_unverified_operation(conn, session_id, &record.turn_id)? {
        "上一轮有工具调用结果尚未核实。原问题和调用记录已保留，未自动重新执行；为避免重复操作，相关操作仍被阻止，核实前不能重试。"
    } else {
        &record.content
    };
    Ok(crate::models::ChatMessage {
        id: format!("platform-turn-interrupted:{}", record.turn_id),
        session_id: session_id.into(),
        role: "system".into(),
        content: content.into(),
        meta_json: Some(
            json!({"kind":"platform-turn-interrupted","turnId":record.turn_id}).to_string(),
        ),
        refs_json: None,
        git_context_json: None,
        created_at: record.created_at,
    })
}

fn has_unverified_operation(
    conn: &Connection,
    session_id: &str,
    turn_id: &str,
) -> Result<bool, String> {
    // The operation journal is created lazily by platform turns. A fresh
    // database need not contain it simply to read a chat session.
    let has_table = |name: &str| {
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [name],
            |row| row.get::<_, bool>(0),
        )
        .map_err(|error| error.to_string())
    };
    if !has_table("platform_operation")? {
        return Ok(false);
    }
    let sql = if has_table("platform_operation_reconciliation")? {
        "SELECT EXISTS(SELECT 1 FROM platform_operation o
          WHERE o.sessionId=?1 AND o.turnId=?2 AND (
            o.state='started' OR (o.state='unknown' AND NOT EXISTS(
              SELECT 1 FROM platform_operation_reconciliation r
              WHERE r.sessionId=o.sessionId AND r.turnId=o.turnId AND r.operationHash=o.operationHash
            ))
          ))"
    } else {
        "SELECT EXISTS(SELECT 1 FROM platform_operation
          WHERE sessionId=?1 AND turnId=?2 AND state IN ('started','unknown'))"
    };
    conn.query_row(sql, params![session_id, turn_id], |row| row.get(0))
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE session(id TEXT PRIMARY KEY);
            CREATE TABLE message(id TEXT PRIMARY KEY,sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
              role TEXT NOT NULL,content TEXT NOT NULL,refsJson TEXT,metaJson TEXT,createdAt INTEGER NOT NULL);
            INSERT INTO session(id) VALUES('s');").unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn user(conn: &Connection, turn: &str) {
        conn.execute("INSERT INTO message(id,sessionId,role,content,refsJson,metaJson,createdAt) VALUES(?1,'s','user','question','[]','{}',1)",[turn]).unwrap();
    }

    #[test]
    fn migration_is_idempotent_and_does_not_infer_legacy_turns() {
        let conn = fixture();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        user(&conn, "legacy");
        assert!(interrupted_for_session(&conn, "s").unwrap().is_empty());
        assert_eq!(
            conn.query_row("SELECT count(*) FROM platform_turn_lifecycle", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn epoch_reconciliation_is_idempotent_and_completed_never_regresses() {
        let conn = fixture();
        user(&conn, "u1");
        user(&conn, "u2");
        accept(&conn, "s", "u1", "scope", "epoch-old").unwrap();
        accept(&conn, "s", "u2", "scope", "epoch-current").unwrap();
        assert_eq!(reconcile_old_epoch(&conn, "s", "epoch-current").unwrap(), 1);
        assert_eq!(reconcile_old_epoch(&conn, "s", "epoch-current").unwrap(), 0);
        assert_eq!(
            interrupted_for_session(&conn, "s")
                .unwrap()
                .iter()
                .map(|row| row.turn_id.as_str())
                .collect::<Vec<_>>(),
            vec!["u1"]
        );
        complete(&conn, "s", "u2", "epoch-current").unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT state FROM platform_turn_lifecycle WHERE turnId='u2'",
                [],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "completed"
        );
        assert_eq!(interrupted_for_session(&conn, "s").unwrap().len(), 1);
    }

    #[test]
    fn input_hash_ignores_only_host_statistics_and_rejects_body_drift() {
        let conn = fixture();
        user(&conn, "u1");
        accept(&conn, "s", "u1", "scope", "epoch").unwrap();
        conn.execute(
            "UPDATE message SET metaJson=?1 WHERE id='u1'",
            [r#"{"sessionStats":{"complete":true}}"#],
        )
        .unwrap();
        assert!(reconcile_old_epoch(&conn, "s", "other").is_ok());
        assert_eq!(interrupted_for_session(&conn, "s").unwrap().len(), 1);
        let changed = fixture();
        user(&changed, "u1");
        accept(&changed, "s", "u1", "scope", "epoch").unwrap();
        changed
            .execute("UPDATE message SET content='tampered' WHERE id='u1'", [])
            .unwrap();
        assert!(reconcile_old_epoch(&changed, "s", "other")
            .unwrap_err()
            .contains("原输入已变化"));
        assert_eq!(
            changed
                .query_row(
                    "SELECT state FROM platform_turn_lifecycle WHERE turnId='u1'",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
            "accepted"
        );
    }

    #[test]
    fn cr141_host_observations_do_not_change_frozen_input() {
        for terminal in ["complete", "abort", "restart"] {
            let conn = fixture();
            user(&conn, "u1");
            conn.execute(
                "UPDATE message SET metaJson=?1 WHERE id='u1'",
                [r#"{"attachments":[{"name":"input.png"}],"origin":"managed"}"#],
            )
            .unwrap();
            accept(&conn, "s", "u1", "scope", "epoch").unwrap();
            let stored: String = conn
                .query_row(
                    "SELECT inputHash FROM platform_turn_lifecycle WHERE turnId='u1'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(stored.starts_with(INPUT_HASH_VERSION));
            conn.execute("UPDATE message SET metaJson=?1 WHERE id='u1'", [r#"{"attachments":[{"name":"input.png"}],"origin":"managed","turnId":"u1","workDurationMs":1234,"workDurationSource":"host_monotonic","sessionStats":{"complete":true}}"#]).unwrap();
            match terminal {
                "complete" => complete(&conn, "s", "u1", "epoch").unwrap(),
                "abort" => {
                    interrupt_in_transaction(&conn, "s", "u1", "epoch", "terminal-persist-failed")
                        .unwrap();
                }
                _ => {
                    reconcile_old_epoch(&conn, "s", "new-epoch").unwrap();
                }
            }
            assert_eq!(
                conn.query_row(
                    "SELECT inputHash FROM platform_turn_lifecycle WHERE turnId='u1'",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
                stored
            );
        }
    }

    #[test]
    fn cr141_body_refs_attachments_and_managed_origin_remain_frozen() {
        for mutation in [
            "UPDATE message SET content='changed' WHERE id='u1'",
            "UPDATE message SET refsJson='[{\"objectId\":\"other\"}]' WHERE id='u1'",
            "UPDATE message SET metaJson='{\"attachments\":[{\"name\":\"other.png\"}],\"origin\":\"managed\"}' WHERE id='u1'",
            "UPDATE message SET metaJson='{\"attachments\":[{\"name\":\"input.png\"}],\"origin\":\"ordinary\"}' WHERE id='u1'",
        ] {
            let conn = fixture(); user(&conn, "u1");
            conn.execute("UPDATE message SET metaJson=?1 WHERE id='u1'", [r#"{"attachments":[{"name":"input.png"}],"origin":"managed"}"#]).unwrap();
            accept(&conn, "s", "u1", "scope", "epoch").unwrap();
            conn.execute_batch(mutation).unwrap();
            assert!(complete(&conn, "s", "u1", "epoch").unwrap_err().contains("原输入已变化"));
            assert!(interrupt_in_transaction(&conn, "s", "u1", "epoch", "terminal-persist-failed").is_err());
        }
    }

    #[test]
    fn cr141_legacy_hash_compatibility_is_bounded_and_unknown_versions_rejected() {
        for already_timed in [false, true] {
            let conn = fixture();
            user(&conn, "u1");
            if already_timed {
                conn.execute(
                    "UPDATE message SET metaJson=?1 WHERE id='u1'",
                    [r#"{"turnId":"u1","workDurationMs":7,"workDurationSource":"host_monotonic"}"#],
                )
                .unwrap();
            }
            let old = crate::commands::platform_context::hash(
                &input_source(&conn, "s", "u1", false).unwrap().to_string(),
            );
            accept(&conn, "s", "u1", "scope", "epoch").unwrap();
            conn.execute("UPDATE platform_turn_lifecycle SET inputHash=?1", [&old])
                .unwrap();
            if !already_timed {
                conn.execute(
                    "UPDATE message SET metaJson=?1 WHERE id='u1'",
                    [r#"{"turnId":"u1","workDurationMs":8,"workDurationSource":"host_monotonic"}"#],
                )
                .unwrap();
            }
            complete(&conn, "s", "u1", "epoch").unwrap();
        }
        let conn = fixture();
        user(&conn, "u1");
        accept(&conn, "s", "u1", "scope", "epoch").unwrap();
        conn.execute(
            "UPDATE platform_turn_lifecycle SET inputHash='input-v999:unknown'",
            [],
        )
        .unwrap();
        assert!(complete(&conn, "s", "u1", "epoch")
            .unwrap_err()
            .contains("原输入已变化"));
    }

    #[test]
    fn interrupted_projection_is_virtual_stable_and_cascades_with_message() {
        let conn = fixture();
        user(&conn, "u1");
        accept(&conn, "s", "u1", "scope", "old").unwrap();
        reconcile_old_epoch(&conn, "s", "new").unwrap();
        let turns = interrupted_for_session(&conn, "s").unwrap();
        let projected = projection_message(&conn, "s", &turns[0]).unwrap();
        assert_eq!(projected.id, "platform-turn-interrupted:u1");
        assert_eq!(projected.role, "system");
        assert!(projected
            .meta_json
            .as_deref()
            .unwrap()
            .contains("platform-turn-interrupted"));
        assert_eq!(
            conn.query_row("SELECT count(*) FROM message", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        conn.execute("DELETE FROM message WHERE id='u1'", [])
            .unwrap();
        assert_eq!(
            conn.query_row("SELECT count(*) FROM platform_turn_lifecycle", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            0
        );
    }

    #[test]
    fn same_process_abort_is_terminal_and_never_completed() {
        let conn = fixture();
        user(&conn, "u1");
        accept(&conn, "s", "u1", "scope", "epoch").unwrap();
        assert!(interrupt_in_transaction(&conn, "s", "u1", "epoch", "run-aborted").unwrap());
        assert!(!interrupt_aborted(&conn, "s", "u1", "epoch").unwrap());
        assert_eq!(
            conn.query_row(
                "SELECT state,reason FROM platform_turn_lifecycle WHERE turnId='u1'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            )
            .unwrap(),
            ("interrupted".to_string(), "run-aborted".to_string())
        );
        assert!(complete(&conn, "s", "u1", "epoch")
            .unwrap_err()
            .contains("状态不允许完成"));
    }

    #[test]
    fn interrupted_projection_reports_only_unverified_operations_of_the_original_turn() {
        let conn = fixture();
        user(&conn, "u1");
        accept(&conn, "s", "u1", "scope", "old").unwrap();
        reconcile_old_epoch(&conn, "s", "new").unwrap();
        let turns = interrupted_for_session(&conn, "s").unwrap();
        let content = || projection_message(&conn, "s", &turns[0]).unwrap().content;
        let ordinary = content();
        assert!(ordinary.contains("未自动重新发送"));

        // Use the real ledger initializer and its public view before seeding
        // decision outcomes that ordinarily require an external tool.
        super::super::platform_agent::unknown_operations(&conn, "s").unwrap();
        conn.execute_batch("INSERT INTO session VALUES('other');
            INSERT INTO platform_operation(sessionId,turnId,operationHash,tool,state,startedAt) VALUES
                ('other','u1','operation','write','unknown',1),
                ('s','another-turn','operation','write','unknown',1),
                ('s','u1','good','write','succeeded',1),
                ('s','u1','bad','write','failed',1),
                ('s','u1','reviewed','write','unknown',1);
            INSERT INTO platform_operation_reconciliation VALUES('s','u1','reviewed','已核对原操作记录',2);").unwrap();
        assert_eq!(content(), ordinary);

        conn.execute(
            "INSERT INTO platform_operation(sessionId,turnId,operationHash,tool,state,startedAt)
            VALUES('s','u1','operation','write','started',1)",
            [],
        )
        .unwrap();
        let expected = "上一轮有工具调用结果尚未核实。原问题和调用记录已保留，未自动重新执行；为避免重复操作，相关操作仍被阻止，核实前不能重试。";
        assert_eq!(content(), expected);
        let pending = super::super::platform_agent::unknown_operations(&conn, "s").unwrap();
        assert!(pending.iter().any(|row| row["operationHash"] == "operation"
            && row["turnId"] == "u1"
            && row["state"] == "started"));

        conn.execute("UPDATE platform_operation SET state='unknown' WHERE sessionId='s' AND turnId='u1' AND operationHash='operation'", []).unwrap();
        assert_eq!(content(), expected);
        super::super::platform_agent::reconcile_operation(
            &conn,
            "s",
            "u1",
            "operation",
            "已人工检查原操作日志记录",
            true,
        )
        .unwrap();
        assert_eq!(content(), ordinary);
    }
}
