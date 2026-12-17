//! CR-141：宿主审批通知的只读历史。复用setting_default，不把审计卡混入模型输入，
//! 不接受前端或模型写入。调用者必须绑定宿主本轮session/turn。
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const PREFIX: &str = "chat.approval.v1.";
fn scope(session: &str) -> String {
    format!("session:{session}")
}
fn valid(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

// 仅保存可信服务器结算的可选事实；旧记录缺字段时保持未知，不从详情推断。
fn server_facts(value: &Value) -> serde_json::Map<String, Value> {
    let mut facts = serde_json::Map::new();
    if let Some(executed) = value
        .get("executed")
        .filter(|value| value.is_boolean() || value.is_null())
    {
        facts.insert("executed".into(), executed.clone());
    }
    if let Some(status) = value["serverStatus"].as_str().filter(|status| {
        matches!(
            *status,
            "pending"
                | "approved"
                | "executing"
                | "dispatched"
                | "succeeded"
                | "failed"
                | "rejected"
                | "expired"
                | "cancelled"
                | "invalidated"
                | "unknown"
        )
    }) {
        facts.insert("serverStatus".into(), json!(status));
    }
    if let Some(reason) = value["cancelReason"].as_str().filter(|reason| {
        matches!(
            *reason,
            "cli-request-cancelled"
                | "cli-connection-lost"
                | "cli-run-ended"
                | "cli-child-stopped"
                | "parent-stopped"
        )
    }) {
        facts.insert("cancelReason".into(), json!(reason));
    }
    facts
}

fn identity(value: &Value) -> Option<Value> {
    for field in ["sessionId", "turnId", "toolId", "requestId"] {
        if !valid(value[field].as_str()?) {
            return None;
        }
    }
    match (
        value.get("agentId").and_then(Value::as_str),
        value.get("generation").and_then(Value::as_u64),
    ) {
        (None, None)
            if value.get("agentId").is_none_or(Value::is_null)
                && value.get("generation").is_none_or(Value::is_null) => {}
        (Some(agent), Some(generation)) if valid(agent) && generation > 0 => {}
        _ => return None,
    }
    Some(json!([
        value["sessionId"],
        value["turnId"],
        value["toolId"],
        value["requestId"],
        value.get("agentId").unwrap_or(&Value::Null),
        value.get("generation").unwrap_or(&Value::Null)
    ]))
}

pub(super) fn record(
    conn: &Connection,
    session: &str,
    turn: &str,
    event: &Value,
    now: i64,
) -> Result<(), String> {
    let identity = identity(event).ok_or("审批记录缺少可信身份")?;
    if event["sessionId"] != session || event["turnId"] != turn {
        return Err("审批记录与宿主本轮不匹配".into());
    }
    let key = format!(
        "{PREFIX}{:x}",
        Sha256::digest(identity.to_string().as_bytes())
    );
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let previous: Option<String> = tx
        .query_row(
            "SELECT value FROM setting_default WHERE scope=?1 AND key=?2",
            [&scope(session), &key],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let mut value = match event["type"].as_str() {
        Some("approvalRequest") => {
            if let Some(previous) = previous {
                return serde_json::from_str::<Value>(&previous)
                    .map(|_| ())
                    .map_err(|error| error.to_string());
            }
            if event["toolName"].as_str().is_none_or(|name| !valid(name))
                || event["inputJson"]
                    .as_str()
                    .is_none_or(|input| input.is_empty() || input.len() > 32768)
            {
                return Err("审批记录没有完整可审参数".into());
            }
            let mut request = serde_json::Map::new();
            for field in [
                "sessionId",
                "turnId",
                "toolId",
                "requestId",
                "agentId",
                "generation",
                "toolName",
                "inputJson",
                "risk",
                "toolTitle",
                "agentTask",
                "expiresAt",
                "source",
            ] {
                if let Some(value) = event.get(field) {
                    request.insert(field.into(), value.clone());
                }
            }
            json!({"identity":identity,"request":request,"status":"pending","createdAt":now})
        }
        Some("approvalSettled") => {
            let status = event["status"]
                .as_str()
                .filter(|status| {
                    matches!(
                        *status,
                        "allowed"
                            | "denied"
                            | "expired"
                            | "cancelled"
                            | "unavailable"
                            | "channel_error"
                            | "ended"
                    )
                })
                .ok_or("审批结算状态不可识别")?;
            let Some(previous) = previous else {
                return Ok(());
            };
            let mut value: Value =
                serde_json::from_str(&previous).map_err(|error| error.to_string())?;
            if value["identity"] != identity {
                return Err("审批历史身份冲突".into());
            }
            if value["status"] != "pending" {
                return Ok(());
            }
            value["status"] = json!(status);
            value["settledAt"] = json!(now);
            if let Some(detail) = event["detail"].as_str().filter(|text| text.len() <= 4096) {
                value["detail"] = json!(detail);
            }
            if value["request"]["source"] == "server" && event["source"] == "server" {
                for (field, fact) in server_facts(event) {
                    value[field] = fact;
                }
            }
            value
        }
        _ => return Err("不是审批历史事件".into()),
    };
    value["version"] = json!(1);
    tx.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,?3,?4) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![scope(session), key, value.to_string(), now]).map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) fn require_pending(
    conn: &Connection,
    session: &str,
    turn: &str,
    tool: &str,
    request: &str,
) -> Result<(), String> {
    require_pending_inner(conn, session, turn, Some(tool), request)
}

pub(super) fn require_pending_request(
    conn: &Connection,
    session: &str,
    turn: &str,
    request: &str,
) -> Result<(), String> {
    require_pending_inner(conn, session, turn, None, request)
}

fn require_pending_inner(
    conn: &Connection,
    session: &str,
    turn: &str,
    tool: Option<&str>,
    request: &str,
) -> Result<(), String> {
    let query = "SELECT EXISTS(SELECT 1 FROM setting_default WHERE scope=?1 AND key LIKE 'chat.approval.v1.%'
        AND json_valid(value) AND json_extract(value,'$.status')='pending'
        AND COALESCE(json_extract(value,'$.request.source'),'') <> 'server'
        AND json_extract(value,'$.request.sessionId')=?2 AND json_extract(value,'$.request.turnId')=?3
        AND (?4 IS NULL OR json_extract(value,'$.request.toolId')=?4) AND json_extract(value,'$.request.requestId')=?5)";
    let exists: bool = conn
        .query_row(
            query,
            rusqlite::params![scope(session), session, turn, tool, request],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if exists {
        Ok(())
    } else {
        Err("该审批已结束或不属于原工具调用".into())
    }
}

pub(super) fn messages(
    conn: &Connection,
    session: &str,
    active_turn: Option<&str>,
) -> Result<Vec<crate::models::ChatMessage>, String> {
    let mut stmt = conn.prepare("SELECT value FROM setting_default WHERE scope=?1 AND key LIKE 'chat.approval.v1.%' ORDER BY rowid")
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([scope(session)], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        let Ok(value) = serde_json::from_str::<Value>(&row.map_err(|error| error.to_string())?)
        else {
            continue;
        };
        let request = &value["request"];
        let Some(identity) = identity(request) else {
            continue;
        };
        if request["sessionId"] != session {
            continue;
        }
        let pending = value["status"] == "pending";
        let current = active_turn.is_some_and(|turn| request["turnId"] == turn);
        let status = if pending && !current {
            "unavailable"
        } else {
            value["status"].as_str().unwrap_or("unavailable")
        };
        let mut meta = json!({"kind":"grokApproval","approvalId":request["requestId"],"approvalStatus":status,
            "approvalSessionId":session,"turnId":request["turnId"],"toolId":request["toolId"],"toolName":request["toolName"],
            "input":request["inputJson"],"producerId":request["agentId"],"generation":request["generation"],
            "producerTask":request["agentTask"],"risk":request["risk"],"expiresAt":request["expiresAt"],"approvalSource":request["source"],
            "approvalDetail":if pending && !current {Some("宿主不再保留该轮审批通道，历史参数仍可查看")} else {value["detail"].as_str()}});
        if request["source"] == "server" {
            for (field, fact) in server_facts(&value) {
                let key = match field.as_str() {
                    "executed" => "approvalExecuted",
                    "serverStatus" => "approvalServerStatus",
                    _ => "approvalCancelReason",
                };
                meta[key] = fact;
            }
        }
        result.push(crate::models::ChatMessage {
            id: format!("approval-{identity}"),
            session_id: session.into(),
            role: "system".into(),
            content: request["toolTitle"]
                .as_str()
                .or_else(|| request["toolName"].as_str())
                .unwrap_or("工具审批")
                .into(),
            meta_json: Some(meta.to_string()),
            refs_json: None,
            git_context_json: None,
            created_at: value["createdAt"].as_i64().unwrap_or(0),
        });
    }
    Ok(result)
}

pub(super) fn forget(conn: &Connection, session: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM setting_default WHERE scope=?1 AND key LIKE 'chat.approval.v1.%'",
        [scope(session)],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
#[path = "chat_approval_history_tests.rs"]
mod tests;
