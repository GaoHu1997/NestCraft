//! CR-130: platform session policy and one-shot approvals on the shared chat card protocol.
use super::PlatformTool;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Mutex, time::Duration};
use tauri::ipc::Channel;
use tokio::sync::{oneshot, watch};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Policy {
    Legacy,
    Readonly,
    Limited,
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Action {
    Allow,
    Ask,
    Deny,
}

impl Policy {
    pub(super) fn from_session(
        session: &crate::models::SessionMeta,
        requested: Option<&str>,
    ) -> Result<Self, String> {
        if session.runner != "platform" {
            return Err("会话运行时已变更，请重新发送".into());
        }
        let stored = super::policy::Permission::from_stored(session.permission_mode.as_deref())?;
        if let Some(requested) = requested {
            if !matches!(requested, "readonly" | "limited" | "full")
                || super::policy::Permission::try_parse(Some(requested))? != stored
            {
                return Err("平台会话权限已变更，请重新选择权限后发送".into());
            }
        }
        if session.session_role != "ordinary" {
            return Ok(Self::Legacy);
        }
        match stored {
            super::policy::Permission::Readonly => Ok(Self::Readonly),
            super::policy::Permission::Limited => Ok(Self::Limited),
            super::policy::Permission::Full => Ok(Self::Full),
        }
    }

    pub(super) fn frozen_mode(self) -> Option<super::policy::Permission> {
        match self {
            Self::Legacy => None,
            Self::Readonly => Some(super::policy::Permission::Readonly),
            Self::Limited => Some(super::policy::Permission::Limited),
            Self::Full => Some(super::policy::Permission::Full),
        }
    }

    pub(super) fn action(self, name: &str) -> Action {
        match self {
            Self::Legacy | Self::Full if name == "browser_batch" => Action::Ask,
            Self::Legacy | Self::Full => Action::Allow,
            Self::Readonly | Self::Limited if readonly_tool(name) => Action::Allow,
            Self::Limited => Action::Ask,
            Self::Readonly => Action::Deny,
        }
    }

    pub(super) fn filter(self, defs: &mut Vec<PlatformTool>) {
        defs.retain(|tool| self.action(&tool.name) != Action::Deny);
    }
}

// A tool must be audited here before it can run without approval. A description or
// a capability id by itself does not establish that a tool has no side effects.
fn readonly_tool(name: &str) -> bool {
    crate::browser::is_observation_tool(name)
        || matches!(
            name,
            "get_context"
                | "list_projects"
                | "get_requirements"
                | "read_requirement_doc"
                | "list_kbs"
                | "list_servers"
                | "read_skill"
                | "fs_read"
                | "fs_grep"
                | "fs_glob"
                | "knowledge_list"
                | "knowledge_search"
                | "knowledge_read"
                | "knowledge_read_many"
                | "knowledge_links"
                | "knowledge_entities"
                | "knowledge_graph"
                | "knowledge_cards"
                | "memory_search"
                | "memory_list"
                | "profile_get"
                | "context_status"
                | "search_context"
                | "read_context"
                | "list_subagents"
                | "image_artifact_read"
        )
}

pub(super) const APPROVAL_PREFIX: &str = "platform-";
const REVIEW_LIMIT: usize = 16 * 1024;
const REVIEW_ERROR: &str = "无法完整、安全地展示工具参数，操作未执行";
struct PendingRequest {
    session_id: String,
    abort: watch::Receiver<bool>,
    sender: oneshot::Sender<bool>,
}
static PENDING: Mutex<BTreeMap<String, PendingRequest>> = Mutex::new(BTreeMap::new());

pub(super) fn answer(session_id: &str, id: &str, decision: &str) -> Result<(), String> {
    let allow = match decision {
        "allowOnce" => true,
        "deny" => false,
        _ => return Err("无效的工具审批决定".into()),
    };
    let mut requests = PENDING.lock().map_err(|_| "审批状态不可用")?;
    let request = requests.get(id).ok_or("该审批请求已结束")?;
    if session_id.is_empty() || request.session_id != session_id {
        return Err("该审批不属于当前会话".into());
    }
    let stopped = *request.abort.borrow();
    let request = requests.remove(id).ok_or("该审批请求已结束")?;
    drop(requests);
    if stopped {
        return Err("会话已停止，该审批已失效".into());
    }
    request
        .sender
        .send(allow)
        .map_err(|_| "该审批请求已结束".into())
}

// Normalize to the same complete object shown in the card and passed to the executor.
// Refuse input that would need redaction or truncation. Inspect string values as
// well as the rendered JSON because JSON escaping can hide sensitive tokens.
pub(super) fn reviewable_input(raw: &str) -> Result<String, &'static str> {
    if raw.len() > REVIEW_LIMIT {
        return Err(REVIEW_ERROR);
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| REVIEW_ERROR)?;
    let mut decoded = String::new();
    if !value.is_object() || !collect_review_text(&value, &mut decoded) || !safe_text(&decoded) {
        return Err(REVIEW_ERROR);
    }
    let formatted = serde_json::to_string_pretty(&value).map_err(|_| REVIEW_ERROR)?;
    if formatted.len() > REVIEW_LIMIT || !safe_text(&formatted) {
        return Err(REVIEW_ERROR);
    }
    Ok(formatted)
}

fn safe_text(text: &str) -> bool {
    let trimmed = text.trim();
    if text.chars().any(|ch| matches!(ch, '\u{001b}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')) {
        return false;
    }
    trimmed.is_empty()
        || super::super::chat::sanitize_error_detail(trimmed).as_deref() == Some(trimmed)
}

fn collect_review_text(value: &Value, decoded: &mut String) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            let key_name = key
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .collect::<String>()
                .to_ascii_lowercase();
            if matches!(
                key_name.as_str(),
                "authorization"
                    | "apikey"
                    | "xapikey"
                    | "token"
                    | "accesstoken"
                    | "refreshtoken"
                    | "password"
                    | "secret"
                    | "clientsecret"
                    | "privatekey"
                    | "credentials"
                    | "credential"
                    | "cookie"
                    | "setcookie"
            ) {
                return false;
            }
            decoded.push_str(key);
            decoded.push('\n');
            collect_review_text(value, decoded)
        }),
        Value::Array(items) => items.iter().all(|item| collect_review_text(item, decoded)),
        Value::String(text) => {
            decoded.push_str(text);
            decoded.push('\n');
            true
        }
        _ => true,
    }
}

struct Pending<'a> {
    id: String,
    session_id: &'a str,
    turn_id: &'a str,
    tool_id: &'a str,
    channel: &'a Channel<Value>,
    abort: watch::Receiver<bool>,
    status: &'static str,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut requests) = PENDING.lock() {
            requests.remove(&self.id);
        }
        let status = if *self.abort.borrow() && !matches!(self.status, "allowed" | "denied") {
            "cancelled"
        } else {
            self.status
        };
        let _ = self.channel.send(json!({"type":"approvalSettled", "requestId":self.id,
            "sessionId":self.session_id, "turnId":self.turn_id, "toolId":self.tool_id, "status":status}));
    }
}

pub(super) async fn approve(
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    session_id: &str,
    turn_id: &str,
    tool_id: &str,
    name: &str,
    input: &str,
) -> Result<(), &'static str> {
    approve_with_timeout(
        channel,
        abort,
        session_id,
        turn_id,
        tool_id,
        name,
        input,
        Duration::from_secs(300),
    )
    .await
}

#[cfg(test)]
#[path = "platform_permission_tests.rs"]
mod tests;

async fn approve_with_timeout(
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    session_id: &str,
    turn_id: &str,
    tool_id: &str,
    name: &str,
    input: &str,
    timeout: Duration,
) -> Result<(), &'static str> {
    if *abort.borrow() {
        return Err("会话已停止，工具未执行");
    }
    if [session_id, turn_id, tool_id, name]
        .iter()
        .any(|value| value.is_empty() || value.len() > 256 || !safe_text(value))
    {
        return Err(REVIEW_ERROR);
    }
    let input = reviewable_input(input)?;
    let id = format!("{APPROVAL_PREFIX}{}", uuid::Uuid::new_v4());
    let (sender, receiver) = oneshot::channel();
    PENDING
        .lock()
        .map_err(|_| "审批状态不可用，工具未执行")?
        .insert(
            id.clone(),
            PendingRequest {
                session_id: session_id.into(),
                abort: abort.clone(),
                sender,
            },
        );
    let mut pending = Pending {
        id,
        session_id,
        turn_id,
        tool_id,
        channel,
        abort: abort.clone(),
        status: "unavailable",
    };
    channel.send(json!({
        "type":"approvalRequest", "requestId":pending.id, "toolName":name,
        "sessionId":session_id, "turnId":turn_id, "toolId":tool_id,
        "inputJson":input, "risk":"工具操作", "toolTitle":name,
        "expiresAt":crate::models::now_ms().saturating_add(timeout.as_millis().min(i64::MAX as u128) as i64)
    })).map_err(|_| { pending.status = "channel_error"; "无法显示工具审批，操作未执行" })?;

    let mut cancelled = abort.clone();
    tokio::select! {
        biased;
        result = cancelled.wait_for(|stopped| *stopped) => {
            if result.is_ok() {
                pending.status = "cancelled";
                Err("会话已停止，工具未执行")
            } else {
                Err("会话控制通道已失效，工具未执行")
            }
        },
        result = tokio::time::timeout(timeout, receiver) => match result {
            Ok(Ok(true)) if !*abort.borrow() => {
                pending.status = "allowed";
                Ok(())
            }
            Ok(Ok(true)) => {
                pending.status = "cancelled";
                Err("会话已停止，工具未执行")
            },
            Ok(Ok(false)) => {
                pending.status = "denied";
                Err("用户已拒绝本次工具操作")
            }
            Ok(Err(_)) => Err("工具审批通道已失效，操作未执行"),
            Err(_) => {
                pending.status = "expired";
                Err("工具审批已过期，操作未执行")
            },
        }
    }
}
