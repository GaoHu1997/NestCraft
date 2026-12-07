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
        if session.session_role != "ordinary" {
            return Ok(Self::Legacy);
        }
        let Some(stored) = super::super::chat::stored_platform_permission(session.permission_mode.as_deref())? else {
            return Ok(Self::Legacy);
        };
        if requested.is_some_and(|value| value != stored) {
            return Err("平台会话权限已变更，请重新选择权限后发送".into());
        }
        match stored {
            "readonly" => Ok(Self::Readonly),
            "limited" => Ok(Self::Limited),
            "full" => Ok(Self::Full),
            _ => Err("平台会话权限无效，请重新选择".into()),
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
    crate::browser::is_observation_tool(name) || matches!(name,
        "get_context" | "list_projects" | "get_requirements" | "read_requirement_doc"
        | "list_kbs" | "list_servers" | "read_skill" | "fs_read" | "fs_grep" | "fs_glob"
        | "knowledge_list" | "knowledge_search" | "knowledge_read" | "knowledge_read_many"
        | "knowledge_links" | "knowledge_entities" | "knowledge_graph" | "knowledge_cards"
        | "memory_search" | "memory_list" | "profile_get"
        | "context_status" | "search_context" | "read_context" | "list_subagents"
    )
}

pub(super) const APPROVAL_PREFIX: &str = "platform-";
const REVIEW_LIMIT: usize = 16 * 1024;
const REVIEW_ERROR: &str = "无法完整、安全地展示工具参数，操作未执行";
static PENDING: Mutex<BTreeMap<String, oneshot::Sender<bool>>> = Mutex::new(BTreeMap::new());

pub(super) fn answer(id: &str, decision: &str) -> Result<(), String> {
    let allow = match decision {
        "allowOnce" => true,
        "deny" => false,
        _ => return Err("无效的工具审批决定".into()),
    };
    let answer = PENDING.lock().map_err(|_| "审批状态不可用")?
        .remove(id).ok_or("该审批请求已结束")?;
    answer.send(allow).map_err(|_| "该审批请求已结束".into())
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
    trimmed.is_empty() || super::super::chat::sanitize_error_detail(trimmed).as_deref() == Some(trimmed)
}

fn collect_review_text(value: &Value, decoded: &mut String) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            let key_name = key.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_lowercase();
            if matches!(key_name.as_str(), "authorization" | "apikey" | "xapikey" | "token"
                | "accesstoken" | "refreshtoken" | "password" | "secret" | "clientsecret"
                | "privatekey" | "credentials" | "credential" | "cookie" | "setcookie")
            {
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
    channel: &'a Channel<Value>,
    status: &'static str,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut requests) = PENDING.lock() {
            requests.remove(&self.id);
        }
        let _ = self.channel.send(json!({"type":"approvalSettled", "requestId":self.id, "status":self.status}));
    }
}

pub(super) async fn approve(
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    name: &str,
    input: &str,
) -> Result<(), &'static str> {
    approve_with_timeout(channel, abort, name, input, Duration::from_secs(300)).await
}

#[cfg(test)]
#[path = "platform_permission_tests.rs"]
mod tests;

async fn approve_with_timeout(
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    name: &str,
    input: &str,
    timeout: Duration,
) -> Result<(), &'static str> {
    if *abort.borrow() {
        return Err("会话已停止，工具未执行");
    }
    if name.is_empty() || name.len() > 256 || !safe_text(name) {
        return Err(REVIEW_ERROR);
    }
    let id = format!("{APPROVAL_PREFIX}{}", uuid::Uuid::new_v4());
    let (sender, receiver) = oneshot::channel();
    PENDING.lock().map_err(|_| "审批状态不可用，工具未执行")?.insert(id.clone(), sender);
    let mut pending = Pending { id, channel, status: "ended" };
    channel.send(json!({
        "type":"approvalRequest", "requestId":pending.id, "toolName":name,
        "inputJson":input, "risk":"工具操作", "toolTitle":name
    })).map_err(|_| "无法显示工具审批，操作未执行")?;

    let mut cancelled = abort.clone();
    tokio::select! {
        biased;
        _ = cancelled.wait_for(|stopped| *stopped) => Err("会话已停止，工具未执行"),
        result = tokio::time::timeout(timeout, receiver) => match result {
            Ok(Ok(true)) if !*abort.borrow() => {
                pending.status = "allowed";
                Ok(())
            }
            Ok(Ok(true)) => Err("会话已停止，工具未执行"),
            Ok(Ok(false)) => {
                pending.status = "denied";
                Err("用户已拒绝本次工具操作")
            }
            _ => Err("工具审批已结束，操作未执行"),
        }
    }
}
