//! 简化轮次投影。发送回执、原生终态、停止意图及静止确认分别记录。
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Identity {
    pub instance_id: String,
    pub platform_session_id: String,
    pub native_session_id: String,
    pub turn_id: String,
    pub attempt_id: String,
    pub generation: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
    Replay,
    Live,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Terminal {
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Status {
    Running,
    Stopping,
    Completed,
    Failed,
    Stopped,
    TerminationUnconfirmed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
pub(super) enum ToolState {
    Pending,
    Running,
    Completed,
    Failed,
}

impl ToolState {
    fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed)
    }
}

#[derive(Debug)]
pub(super) struct Turn {
    identity: Identity,
    next_sequence: Option<u64>,
    native_turn_id: Option<String>,
    tool_states: BTreeMap<String, ToolState>,
    approvals: BTreeSet<String>,
    seen_approvals: BTreeSet<String>,
    status: Status,
    needs_close: bool,
    admitted: bool,
    stop_intent: bool,
    terminal: Option<Terminal>,
}

impl Turn {
    pub fn new(identity: Identity, following_sequence: Option<u64>, needs_close: bool) -> Self {
        Self {
            identity,
            next_sequence: following_sequence,
            native_turn_id: None,
            tool_states: BTreeMap::new(),
            approvals: BTreeSet::new(),
            seen_approvals: BTreeSet::new(),
            status: Status::Running,
            needs_close,
            admitted: false,
            stop_intent: false,
            terminal: None,
        }
    }

    /// 原生轮次由已订阅连接的 turn.started 绑定。重复开始不得更换当前轮次。
    pub fn bind_native_turn(&mut self, identity: &Identity, id: &str) -> bool {
        if !self.accepting(identity) || id.is_empty() {
            return false;
        }
        if let Some(existing) = self.native_turn_id.as_deref() {
            return existing == id;
        }
        self.native_turn_id = Some(id.into());
        true
    }

    fn accepting(&self, identity: &Identity) -> bool {
        self.identity == *identity && matches!(self.status, Status::Running | Status::Stopping)
    }

    /// 对支持顺序编号的流，仅接受当前轮次且连续的序号。遇缺口交给调用者停止或重新订阅。
    pub fn accept_sequence(
        &mut self,
        identity: &Identity,
        native_turn: &str,
        sequence: u64,
    ) -> Result<bool, &'static str> {
        if !self.accepting(identity) || self.native_turn_id.as_deref() != Some(native_turn) {
            return Ok(false);
        }
        let Some(next) = self.next_sequence else {
            return Err("EXECUTOR_EVENT_SEQUENCE_UNKNOWN");
        };
        if sequence < next {
            return Ok(false);
        }
        if sequence > next {
            return Err("EXECUTOR_EVENT_SEQUENCE_GAP");
        }
        self.next_sequence = Some(
            next.checked_add(1)
                .ok_or("EXECUTOR_EVENT_SEQUENCE_OVERFLOW")?,
        );
        Ok(true)
    }

    pub fn acknowledge(&mut self, identity: &Identity) -> bool {
        if !self.accepting(identity) || self.admitted {
            return false;
        }
        self.admitted = true;
        self.settle();
        true
    }

    pub fn update_tool(&mut self, identity: &Identity, id: &str, state: ToolState) -> bool {
        if !self.accepting(identity) || id.is_empty() {
            return false;
        }
        if self
            .tool_states
            .get(id)
            .is_some_and(|old| old.is_terminal() || *old >= state)
        {
            return false;
        }
        self.tool_states.insert(id.into(), state);
        self.settle();
        true
    }

    pub fn request_approval(&mut self, identity: &Identity, native_request_id: &str) -> bool {
        self.accepting(identity)
            && self.status == Status::Running
            && self.terminal.is_none()
            && !native_request_id.is_empty()
            && native_request_id.len() <= 4096
            && self.approvals.len() < 32
            && self.seen_approvals.len() < 4096
            && self.seen_approvals.insert(native_request_id.into())
            && self.approvals.insert(native_request_id.into())
    }

    pub fn settle_approval(&mut self, identity: &Identity, native_request_id: &str) -> bool {
        if !self.accepting(identity) || !self.approvals.remove(native_request_id) {
            return false;
        }
        self.settle();
        true
    }

    pub fn observe_terminal(&mut self, identity: &Identity, terminal: Terminal) -> bool {
        if !self.accepting(identity) || self.terminal.is_some() {
            return false;
        }
        self.terminal = Some(terminal);
        self.settle();
        true
    }

    pub fn stop(&mut self, identity: &Identity) -> Vec<String> {
        if self.identity != *identity
            || !(self.status == Status::Running
                || self.needs_close && self.status == Status::Failed)
        {
            return Vec::new();
        }
        self.stop_intent = true;
        self.status = Status::Stopping;
        std::mem::take(&mut self.approvals).into_iter().collect()
    }

    /// 兼容的 close 回执与后代清理一起验证后，才能认定 DSH 会话停止。
    pub fn confirm_close(
        &mut self,
        identity: &Identity,
        descendants_drained: bool,
        persisted: bool,
    ) -> bool {
        if self.identity != *identity
            || !self.needs_close
            || self.status != Status::Stopping
            || self.terminal.is_none()
            || !descendants_drained
            || !persisted
        {
            return false;
        }
        self.status = Status::Stopped;
        true
    }

    pub fn disconnect(&mut self, identity: &Identity) {
        if !self.accepting(identity) {
            return;
        }
        self.approvals.clear();
        self.status = if self.stop_intent {
            Status::TerminationUnconfirmed
        } else {
            Status::Failed
        };
    }

    pub fn status(&self) -> Status {
        self.status
    }

    fn settle(&mut self) {
        match self.terminal {
            Some(Terminal::Cancelled) if self.stop_intent && !self.needs_close => {
                self.status = Status::Stopped
            }
            _ if self.stop_intent => {} // MiMo 的 end_turn 也可能来自取消。必须独立核对停止。
            Some(Terminal::Failed | Terminal::Cancelled) => {
                self.approvals.clear();
                self.status = Status::Failed;
            }
            Some(Terminal::Completed)
                if self.admitted
                    && self.approvals.is_empty()
                    && self.tool_states.values().all(|state| state.is_terminal()) =>
            {
                self.status = Status::Completed
            }
            _ => {}
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Tokens {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cache_read_tokens: Option<u64>,
    pub cache_write_tokens: Option<u64>,
    pub thought_tokens: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Usage {
    pub turn_tokens: Option<Tokens>,
    pub reported_message_tokens: Option<Tokens>,
    pub context_used: Option<u64>,
    pub context_size: Option<u64>,
    pub session_cost_usd: Option<f64>,
}

impl Usage {
    pub fn use_reported_message(&mut self, input: &Value) {
        self.reported_message_tokens = decode_usage(input);
    }

    pub fn use_covered_turn(&mut self, input: &Value, coverage_is_verified: bool) {
        if coverage_is_verified {
            self.turn_tokens = decode_usage(input);
        }
    }

    pub fn apply_context_snapshot(&mut self, input: &Value, phase: Phase) {
        if phase == Phase::Replay {
            return;
        }
        self.context_used = input["used"].as_u64();
        self.context_size = input["size"].as_u64().filter(|size| *size > 0);
        self.session_cost_usd = input
            .pointer("/cost/amount")
            .and_then(Value::as_f64)
            .filter(|amount| amount.is_finite() && *amount >= 0.0)
            .filter(|_| input.pointer("/cost/currency").and_then(Value::as_str) == Some("USD"));
    }
}

fn decode_usage(input: &Value) -> Option<Tokens> {
    let tokens = Tokens {
        input_tokens: input["inputTokens"].as_u64(),
        output_tokens: input["outputTokens"].as_u64(),
        cache_read_tokens: input["cachedReadTokens"].as_u64(),
        cache_write_tokens: input["cachedWriteTokens"].as_u64(),
        thought_tokens: input["thoughtTokens"].as_u64(),
    };
    [
        tokens.input_tokens,
        tokens.output_tokens,
        tokens.cache_read_tokens,
        tokens.cache_write_tokens,
        tokens.thought_tokens,
    ]
    .into_iter()
    .any(|value| value.is_some())
    .then_some(tokens)
}

/// 规范化事件只更新当前版本键并保留原 metadata 及未来版本的字段。
/// 现有 metadata 若无法按对象解释，由调用方保留原消息并拒绝覆盖。
fn merge_message_metadata(
    original: Option<&str>,
    executor_event: Value,
) -> Result<String, &'static str> {
    let mut original = match original {
        Some(source) => serde_json::from_str::<Value>(source)
            .map_err(|_| "EXECUTOR_MESSAGE_METADATA_INVALID")?,
        None => Value::Object(serde_json::Map::new()),
    };
    let object = original
        .as_object_mut()
        .ok_or("EXECUTOR_MESSAGE_METADATA_INVALID")?;
    if !executor_event.is_object() {
        return Err("EXECUTOR_EVENT_METADATA_INVALID");
    }
    object.insert("executorEventV1".into(), executor_event);
    Ok(original.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn identity() -> Identity {
        Identity {
            instance_id: "instance".into(),
            platform_session_id: "platform".into(),
            native_session_id: "native".into(),
            turn_id: "turn".into(),
            attempt_id: "attempt".into(),
            generation: 4,
        }
    }

    #[test]
    fn early_terminal_and_ack_wait_for_correlated_tools_and_pending_approval() {
        let id = identity();
        let mut wrong = id.clone();
        wrong.generation += 1;
        let mut turn = Turn::new(id.clone(), Some(8), false);
        assert!(turn.bind_native_turn(&id, "native-turn"));
        assert!(!turn.bind_native_turn(&id, "other"));
        assert!(!turn.accept_sequence(&wrong, "native-turn", 8).unwrap());
        assert!(!turn.accept_sequence(&id, "other", 8).unwrap());
        assert_eq!(
            turn.accept_sequence(&id, "native-turn", 9),
            Err("EXECUTOR_EVENT_SEQUENCE_GAP")
        );
        assert!(turn.accept_sequence(&id, "native-turn", 8).unwrap());
        assert!(!turn.accept_sequence(&id, "native-turn", 8).unwrap());
        assert!(turn.update_tool(&id, "tool", ToolState::Running));
        assert!(!turn.update_tool(&id, "tool", ToolState::Pending));
        assert!(turn.request_approval(&id, "approval"));
        assert!(!turn.request_approval(&id, "approval"));
        assert!(turn.observe_terminal(&id, Terminal::Completed));
        assert!(turn.acknowledge(&id));
        assert_eq!(turn.status(), Status::Running);
        assert!(turn.update_tool(&id, "tool", ToolState::Completed));
        assert!(!turn.update_tool(&id, "tool", ToolState::Failed));
        assert!(!turn.settle_approval(&wrong, "approval"));
        assert_eq!(turn.status(), Status::Running);
        assert!(turn.settle_approval(&id, "approval"));
        assert_eq!(turn.status(), Status::Completed);
        assert!(!turn.observe_terminal(&id, Terminal::Failed));
    }

    #[test]
    fn stop_intent_invalidates_approvals_and_dsh_requires_close_evidence() {
        let id = identity();
        let mut dsh = Turn::new(id.clone(), None, true);
        assert!(dsh.request_approval(&id, "old"));
        assert_eq!(dsh.stop(&id), vec!["old"]);
        assert!(!dsh.settle_approval(&id, "old"));
        assert!(dsh.observe_terminal(&id, Terminal::Cancelled));
        assert!(!dsh.confirm_close(&id, false, true));
        assert_eq!(dsh.status(), Status::Stopping);
        assert!(dsh.confirm_close(&id, true, true));
        assert_eq!(dsh.status(), Status::Stopped);

        let mut mimo = Turn::new(id.clone(), None, false);
        assert!(mimo.acknowledge(&id));
        mimo.stop(&id);
        assert!(mimo.observe_terminal(&id, Terminal::Completed));
        assert_eq!(mimo.status(), Status::Stopping);
        mimo.disconnect(&id);
        assert_eq!(mimo.status(), Status::TerminationUnconfirmed);
    }

    #[test]
    fn settled_native_approval_cannot_be_reopened_after_answer_or_invalidation() {
        let id = identity();
        let mut turn = Turn::new(id.clone(), None, false);
        for native in ["allowed", "denied", "expired"] {
            assert!(turn.request_approval(&id, native));
            assert!(turn.settle_approval(&id, native));
            assert!(!turn.request_approval(&id, native));
        }
        assert!(turn.request_approval(&id, "stopped"));
        assert_eq!(turn.stop(&id), vec!["stopped"]);
        assert!(!turn.request_approval(&id, "stopped"));
    }

    #[test]
    fn dsh_close_quiescence_is_independent_of_the_prompt_outcome() {
        let id = identity();
        for fail_before_stop in [true, false] {
            let mut dsh = Turn::new(id.clone(), None, true);
            if fail_before_stop {
                assert!(dsh.observe_terminal(&id, Terminal::Failed));
            }
            dsh.stop(&id);
            assert_eq!(dsh.status(), Status::Stopping);
            if !fail_before_stop {
                assert!(dsh.observe_terminal(&id, Terminal::Failed));
            }
            assert!(!dsh.confirm_close(&id, true, false));
            assert!(dsh.confirm_close(&id, true, true));
            assert_eq!(dsh.status(), Status::Stopped);
            // 本投影没有账本解除权限；输入是否已入队须走 ledger 的独立证据。
        }
    }
    #[test]
    fn updates_context_and_cost_as_snapshots_without_promoting_partial_usage() {
        let mut usage = Usage::default();
        let partial = json!({"inputTokens":12,"outputTokens":4});
        usage.use_reported_message(&partial);
        assert_eq!(
            usage.reported_message_tokens.as_ref().unwrap().input_tokens,
            Some(12)
        );
        assert_eq!(
            usage
                .reported_message_tokens
                .as_ref()
                .unwrap()
                .cache_read_tokens,
            None
        );
        usage.use_covered_turn(&partial, false);
        assert_eq!(usage.turn_tokens, None);
        let snapshot = json!({"used":20,"size":100,"cost":{"amount":0.07,"currency":"USD"}});
        usage.apply_context_snapshot(&snapshot, Phase::Live);
        usage.apply_context_snapshot(&snapshot, Phase::Live);
        usage.apply_context_snapshot(&json!({"used":33}), Phase::Replay);
        assert_eq!(
            (
                usage.context_used,
                usage.context_size,
                usage.session_cost_usd
            ),
            (Some(20), Some(100), Some(0.07))
        );
    }

    #[test]
    fn metadata_merge_retains_existing_projected_fields_and_fails_without_overwrite() {
        let new = json!({"generation":4,"phase":"replay"});
        let result = merge_message_metadata(
            Some(r#"{"toolId":"t","future":{"x":1},"executorEventV1":{"old":true}}"#),
            new.clone(),
        )
        .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&result).unwrap(),
            json!({"toolId":"t","future":{"x":1},"executorEventV1":new})
        );
        assert!(merge_message_metadata(Some("[]"), json!({})).is_err());
        assert!(merge_message_metadata(Some("broken"), json!({})).is_err());
    }
}
