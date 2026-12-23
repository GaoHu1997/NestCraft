//! 两种线协议，三个执行器的独立会话行为。只根据已取证字段处理，不自动重发或降级协议。
use serde_json::{json, Value};
use std::collections::BTreeSet;

use super::{
    transport::{RpcId, WireProtocol},
    turn::{Phase, Terminal, ToolState},
};

pub(super) struct Call {
    method: &'static str,
    params: Value,
}

impl Call {
    fn new(method: &'static str, params: Value) -> Self {
        Self { method, params }
    }

    pub fn request(self, wire: WireProtocol, id: u64) -> Value {
        wire.request(id, self.method, Some(self.params))
    }

    pub fn notification(self, wire: WireProtocol) -> Value {
        wire.notification(self.method, Some(self.params))
    }

    pub(super) fn method(&self) -> &'static str {
        self.method
    }

    pub(super) fn mcp_servers(mut self, servers: &[Value]) -> Self {
        self.params["mcpServers"] = Value::Array(servers.to_vec());
        self
    }
}

pub(super) struct Mimo;
pub(super) struct Dsh;
pub(super) struct Zcode;
pub(super) struct Kimi;

impl Kimi {
    pub fn open(cwd: &str, native: Option<&str>) -> Call {
        match native {
            Some(session) => Call::new(
                "session/resume",
                json!({"cwd":cwd,"mcpServers":[],"sessionId":session}),
            ),
            None => acp_new(cwd),
        }
    }

    pub fn configuration(native: &str, model: &str, effort: Option<&str>, mode: &str) -> Vec<Call> {
        let mut calls = vec![
            acp_configuration(native, "model", model),
            acp_configuration(native, "mode", mode),
        ];
        if let Some(effort) = effort {
            calls.push(acp_configuration(native, "thinking", effort));
        }
        calls
    }
}

impl Mimo {
    pub fn open(cwd: &str, native: Option<&str>) -> (Call, Phase) {
        match native {
            Some(session) => (
                Call::new(
                    "session/load",
                    json!({"cwd":cwd,"mcpServers":[],"sessionId":session}),
                ),
                Phase::Replay,
            ),
            None => (acp_new(cwd), Phase::Live),
        }
    }

    pub fn configuration(native: &str, exact_model_variant: &str, mode: &str) -> [Call; 2] {
        [
            acp_configuration(native, "model", exact_model_variant),
            acp_configuration(native, "mode", mode),
        ]
    }
}

impl Dsh {
    pub fn open(cwd: &str, native: Option<&str>) -> Call {
        match native {
            Some(session) => Call::new(
                "session/resume",
                json!({"cwd":cwd,"mcpServers":[],"sessionId":session}),
            ),
            None => acp_new(cwd),
        }
    }

    pub fn configuration(native: &str, model: &str, effort: Option<&str>) -> Vec<Call> {
        let mut calls = vec![acp_configuration(native, "model", model)];
        if let Some(effort) = effort {
            calls.push(acp_configuration(native, "reasoning_effort", effort));
        }
        calls
    }

    pub fn close(native: &str) -> Call {
        Call::new("session/close", json!({"sessionId":native}))
    }
}

pub(super) fn acp_initialize(client_version: &str) -> Call {
    Call::new(
        "initialize",
        json!({"protocolVersion":1,"clientCapabilities":{},
        "clientInfo":{"name":"NestCraft","version":client_version}}),
    )
}

pub(super) fn require_acp_v1(result: &Value) -> Result<(), &'static str> {
    if result["protocolVersion"].as_u64() == Some(1) {
        Ok(())
    } else {
        Err("EXECUTOR_ACP_VERSION_UNSUPPORTED")
    }
}

fn acp_new(cwd: &str) -> Call {
    Call::new("session/new", json!({"cwd":cwd,"mcpServers":[]}))
}

fn acp_configuration(native: &str, option: &str, value: &str) -> Call {
    Call::new(
        "session/set_config_option",
        json!({"sessionId":native,"configId":option,"value":value}),
    )
}

pub(super) fn verify_acp_configuration(
    result: &Value,
    option: &str,
    expected: &str,
) -> Result<(), &'static str> {
    let mut matches = result["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["id"].as_str() == Some(option));
    if matches.next().is_some_and(|item| {
        item["type"] == "select" && item["currentValue"].as_str() == Some(expected)
    }) && matches.next().is_none()
    {
        Ok(())
    } else {
        Err("EXECUTOR_CONFIGURATION_NOT_CONFIRMED")
    }
}

pub(super) fn acp_prompt(native: &str, text: &str) -> Call {
    Call::new(
        "session/prompt",
        json!({"sessionId":native,"prompt":[{"type":"text","text":text}]}),
    )
}

pub(super) fn acp_cancel(native: &str) -> Call {
    Call::new("session/cancel", json!({"sessionId":native}))
}

pub(super) fn acp_terminal(result: &Value) -> Result<Terminal, &'static str> {
    match result["stopReason"].as_str() {
        Some("end_turn") => Ok(Terminal::Completed),
        Some("cancelled") => Ok(Terminal::Cancelled),
        Some("max_tokens" | "max_turn_requests" | "refusal") => Ok(Terminal::Failed),
        _ => Err("EXECUTOR_TERMINAL_UNRECOGNIZED"),
    }
}

pub(super) struct ScopedApproval {
    allow_once: Value,
    deny: Value,
}

impl ScopedApproval {
    pub fn reply(self, protocol: WireProtocol, id: &RpcId, allow: bool) -> Value {
        protocol.result(id, if allow { self.allow_once } else { self.deny })
    }
}

fn unique_option<'a>(params: &'a Value, check: impl Fn(&Value) -> bool) -> Option<&'a Value> {
    let mut options = params["options"]
        .as_array()?
        .iter()
        .filter(|option| check(option));
    let selected = options.next()?;
    options.next().is_none().then_some(selected)
}

fn acp_permission(params: &Value, native: &str, fully_reviewable: bool) -> Option<ScopedApproval> {
    if !fully_reviewable || params["sessionId"].as_str() != Some(native) {
        return None;
    }
    let select = |kind: &str| {
        unique_option(params, |option| option["kind"].as_str() == Some(kind))?["optionId"]
            .as_str()
            .filter(|id| !id.is_empty())
    };
    let allow = select("allow_once")?;
    let deny = select("reject_once")?;
    if allow == deny {
        return None;
    }
    Some(ScopedApproval {
        allow_once: json!({"outcome":{"outcome":"selected","optionId":allow}}),
        deny: json!({"outcome":{"outcome":"selected","optionId":deny}}),
    })
}

pub(super) enum ReverseRequest {
    Approval(ScopedApproval),
    Reply(Value),
    RejectAndStop(Value),
}

pub(super) fn acp_reverse(
    method: &str,
    id: &RpcId,
    params: &Value,
    native: &str,
    fully_reviewable: bool,
) -> ReverseRequest {
    if method == "session/request_permission" {
        return match acp_permission(params, native, fully_reviewable) {
            Some(approval) => ReverseRequest::Approval(approval),
            None => ReverseRequest::RejectAndStop(
                WireProtocol::Acp.result(id, json!({"outcome":{"outcome":"cancelled"}})),
            ),
        };
    }
    ReverseRequest::RejectAndStop(WireProtocol::Acp.unsupported(id))
}

impl Zcode {
    pub fn open(cwd: &str, workspace_key: &str, mode: &str, native: Option<&str>) -> Call {
        let workspace = json!({"workspacePath":cwd,"workspaceKey":workspace_key});
        match native {
            Some(session) => Call::new(
                "session/resume",
                json!({"workspace":workspace,"sessionId":session}),
            ),
            None => Call::new("session/create", json!({"workspace":workspace,"mode":mode})),
        }
    }

    pub fn subscribe(native: &str, after_sequence: Option<u64>) -> Call {
        let mut params =
            json!({"sessionId":native,"deliveryKind":"desktop-continuous","includeSnapshot":false});
        if let Some(seq) = after_sequence {
            params["afterSeq"] = json!(seq);
        }
        Call::new("session/subscribe", params)
    }

    pub fn read(native: &str) -> Call {
        Call::new("session/read", json!({"sessionId":native}))
    }

    pub fn prompt(native: &str, text: &str) -> Call {
        Call::new("session/send", json!({"sessionId":native,"content":text}))
    }

    pub fn stop(native: &str) -> Call {
        Call::new("session/stop", json!({"sessionId":native}))
    }

    pub fn admitted(result: &Value, native: &str) -> bool {
        result["accepted"] == true
            && result["sessionId"].as_str() == Some(native)
            && result["stateRevision"].as_u64().is_some()
    }
}

#[derive(Default)]
pub(super) struct ZcodePreferences {
    native_session: Option<String>,
    runtime_materialization: bool,
    user_execution: bool,
}

impl ZcodePreferences {
    /// 在 create 返回前收到偏好请求时，暂存原生身份，之后须与可信会话快照相符。
    fn answer(&mut self, params: &Value) -> Option<Value> {
        let session = params["sessionId"].as_str().filter(|s| !s.is_empty())?;
        if self
            .native_session
            .as_deref()
            .is_some_and(|native| native != session)
        {
            return None;
        }
        match params["scope"].as_str()? {
            "runtime-materialization" => self.runtime_materialization = true,
            "user-execution" => self.user_execution = true,
            _ => return None,
        }
        self.native_session.get_or_insert_with(|| session.into());
        Some(
            json!({"memoryEnabled":false,"nativeSearchEnhancementsEnabled":false,
            "askUserQuestionAutoResolutionEnabled":false,"appControlEnabled":false,
            "subagentRuntimeConfigEnabled":false,"agentAlwaysBackgroundEnabled":false,
            "toolSearchMode":"off","totalTokensReminderEnabled":false}),
        )
    }

    pub fn ready(&self, native: &str) -> bool {
        self.native_session.as_deref() == Some(native)
            && self.runtime_materialization
            && self.user_execution
    }
}

pub(super) fn zcode_reverse(
    prefs: &mut ZcodePreferences,
    method: &str,
    id: &RpcId,
    params: &Value,
    native: &str,
    fully_reviewable: bool,
) -> ReverseRequest {
    let wire = WireProtocol::Zcode;
    if method == "session/requestRuntimePreferences" {
        if let Some(settings) = prefs.answer(params) {
            return ReverseRequest::Reply(wire.result(id, settings));
        }
        // -32601 对此方法会开启原生自动答问的兼容分支。给错误后终止连接。
        let mut frame = wire.unsupported(id);
        frame["error"]["code"] = json!(-32602);
        frame["error"]["message"] = json!("Invalid runtime preferences request");
        return ReverseRequest::RejectAndStop(frame);
    }
    if method == "interaction/requestPermission" {
        if fully_reviewable && params["sessionId"].as_str() == Some(native) {
            // 首期仅接受线形状能证明逐次审批的选项；裸 allow 未证实持久范围时不放行。
            if let (Some(allow), Some(deny)) = (
                unique_option(params, |option| {
                    option["response"]["decision"] == "allow"
                        && option["response"]["scope"] == "once"
                }),
                unique_option(params, |option| option["response"]["decision"] == "deny"),
            ) {
                return ReverseRequest::Approval(ScopedApproval {
                    allow_once: allow["response"].clone(),
                    deny: deny["response"].clone(),
                });
            }
        }
        return ReverseRequest::RejectAndStop(wire.result(id, json!({"decision":"deny"})));
    }
    // 用户问题尚无受检答案 schema。显式拒绝并停止，避免继续运行。
    ReverseRequest::RejectAndStop(wire.unsupported(id))
}

pub(super) enum ZcodeEvent<'a> {
    Started,
    Assistant(&'a str),
    Thought(&'a str),
    Tool(&'a str, ToolState),
    Terminal(Terminal),
    Other,
}

pub(super) fn zcode_event(params: &Value) -> Option<(&str, &str, u64, ZcodeEvent<'_>)> {
    let session = params["sessionId"].as_str().filter(|s| !s.is_empty())?;
    let turn = params["turnId"].as_str().filter(|s| !s.is_empty())?;
    let seq = params["seq"].as_u64()?;
    let payload = &params["payload"];
    let event = match params["type"].as_str()? {
        "turn.started" => ZcodeEvent::Started,
        "turn.completed" => ZcodeEvent::Terminal(Terminal::Completed),
        "turn.failed" => ZcodeEvent::Terminal(Terminal::Failed),
        "turn.cancelled" => ZcodeEvent::Terminal(Terminal::Cancelled),
        "model.streaming" => match payload["kind"].as_str()? {
            "text_delta" => ZcodeEvent::Assistant(payload["delta"].as_str()?),
            "reasoning_delta" => ZcodeEvent::Thought(payload["delta"].as_str()?),
            _ => ZcodeEvent::Other,
        },
        "tool.updated" => {
            let tool = payload["toolCallId"].as_str().filter(|s| !s.is_empty())?;
            match payload["kind"].as_str()? {
                "scheduled" => ZcodeEvent::Tool(tool, ToolState::Pending),
                "started" => ZcodeEvent::Tool(tool, ToolState::Running),
                "result" => match payload["result"]["success"].as_bool() {
                    Some(true) => ZcodeEvent::Tool(tool, ToolState::Completed),
                    Some(false) => ZcodeEvent::Tool(tool, ToolState::Failed),
                    None => return None,
                },
                "error" => ZcodeEvent::Tool(tool, ToolState::Failed),
                _ => ZcodeEvent::Other,
            }
        }
        _ => ZcodeEvent::Other,
    };
    Some((session, turn, seq, event))
}

/// MiMo load replay 没有逐内容片段的稳定 event id。按已持久化的原生消息或工具 ID
/// 跳过整项已有投影，仍保留同一新消息的所有分片，不用文本散列去重。
#[derive(Default)]
pub(super) struct MimoReplay {
    persisted_messages: BTreeSet<String>,
    persisted_tools: BTreeSet<String>,
}

impl MimoReplay {
    pub fn new(persisted_messages: BTreeSet<String>, persisted_tools: BTreeSet<String>) -> Self {
        Self {
            persisted_messages,
            persisted_tools,
        }
    }

    pub fn should_project(&self, phase: Phase, is_tool: bool, identity: Option<&str>) -> bool {
        if phase == Phase::Live {
            return true;
        }
        let Some(id) = identity.filter(|s| !s.is_empty()) else {
            return false;
        };
        let persisted = if is_tool {
            &self.persisted_tools
        } else {
            &self.persisted_messages
        };
        !persisted.contains(id)
    }
}

#[cfg(test)]
mod tests {
    use super::super::transport::{FrameReader, FrameWriter, RpcFrame, RpcReply};
    use super::*;
    use std::time::Duration;
    use tokio::{
        io::{duplex, split, AsyncBufReadExt, BufReader},
        time::Instant,
    };

    #[test]
    fn acp_brands_do_not_share_resume_and_mode_semantics() {
        let (mimo, phase) = Mimo::open("workspace", Some("thread"));
        assert_eq!(mimo.request(WireProtocol::Acp, 1)["method"], "session/load");
        assert_eq!(phase, Phase::Replay);
        assert_eq!(
            Dsh::open("workspace", Some("thread")).request(WireProtocol::Acp, 1)["method"],
            "session/resume"
        );
        assert_eq!(
            Dsh::close("thread").request(WireProtocol::Acp, 2)["method"],
            "session/close"
        );
        let [model, mode] = Mimo::configuration("thread", "exact:variant", "plan");
        assert_eq!(
            model.request(WireProtocol::Acp, 2)["params"]["value"],
            "exact:variant"
        );
        assert_eq!(
            mode.request(WireProtocol::Acp, 3)["params"]["configId"],
            "mode"
        );
        let dsh = Dsh::configuration("thread", "dsh-exact", Some("high"));
        assert_eq!(dsh[1].params["configId"], "reasoning_effort");
        assert!(verify_acp_configuration(
            &json!({"configOptions":[{"id":"model","type":"select","currentValue":"fallback"}]}),
            "model",
            "exact:variant"
        )
        .is_err());
    }

    #[test]
    fn approvals_are_scoped_and_unknown_questions_get_no_synthetic_answer() {
        let id = RpcId::String("1".into());
        let params = json!({"sessionId":"thread","options":[{"kind":"allow_always","optionId":"a"},
            {"kind":"allow_once","optionId":"b"},{"kind":"reject_once","optionId":"c"}]});
        let ReverseRequest::Approval(approval) =
            acp_reverse("session/request_permission", &id, &params, "thread", true)
        else {
            panic!("unrecognized approval");
        };
        let reply = approval.reply(WireProtocol::Acp, &id, true);
        assert_eq!(reply["id"], "1");
        assert_eq!(reply["result"]["outcome"]["optionId"], "b");
        let ReverseRequest::RejectAndStop(reply) =
            acp_reverse("session/request_permission", &id, &params, "other", true)
        else {
            panic!("mismatched request was accepted");
        };
        assert_eq!(reply["result"]["outcome"]["outcome"], "cancelled");
        let ReverseRequest::RejectAndStop(reply) = zcode_reverse(
            &mut ZcodePreferences::default(),
            "interaction/requestUserInput",
            &id,
            &params,
            "thread",
            true,
        ) else {
            panic!("unsupported request was accepted");
        };
        assert_eq!(reply["error"]["code"], -32601);
        assert!(reply.get("result").is_none());
    }

    #[test]
    fn zcode_requires_both_preference_scopes_before_prompt_and_rejects_fallback_codes() {
        let id = RpcId::String("server-1".into());
        let mut prefs = ZcodePreferences::default();
        for scope in ["runtime-materialization", "user-execution"] {
            let result = zcode_reverse(
                &mut prefs,
                "session/requestRuntimePreferences",
                &id,
                &json!({"sessionId":"thread","scope":scope}),
                "",
                false,
            );
            let ReverseRequest::Reply(reply) = result else {
                panic!("preference request was rejected");
            };
            assert_eq!(
                reply["result"]["askUserQuestionAutoResolutionEnabled"],
                false
            );
            assert!(reply.get("jsonrpc").is_none());
            assert_eq!(prefs.ready("thread"), scope == "user-execution");
        }
        assert!(!prefs.ready("other"));
        let ReverseRequest::RejectAndStop(frame) = zcode_reverse(
            &mut prefs,
            "session/requestRuntimePreferences",
            &id,
            &json!({"sessionId":"other","scope":"user-execution"}),
            "thread",
            false,
        ) else {
            panic!("mismatched session was accepted");
        };
        assert_eq!(frame["error"]["code"], -32602);
    }

    #[test]
    fn tool_result_requires_an_explicit_typed_outcome() {
        for result in [
            Value::Null,
            json!({}),
            json!({"success":"false"}),
            json!({"success":1}),
        ] {
            let event = json!({"sessionId":"thread","turnId":"turn","seq":1,"type":"tool.updated",
                "payload":{"kind":"result","toolCallId":"tool","result":result}});
            assert!(zcode_event(&event).is_none());
        }
        let mut event = json!({"sessionId":"thread","turnId":"turn","seq":1,"type":"tool.updated",
            "payload":{"kind":"result","toolCallId":"tool","result":{"success":true}}});
        assert!(matches!(
            zcode_event(&event),
            Some((_, _, _, ZcodeEvent::Tool("tool", ToolState::Completed)))
        ));
        event["payload"]["result"]["success"] = json!(false);
        assert!(matches!(
            zcode_event(&event),
            Some((_, _, _, ZcodeEvent::Tool("tool", ToolState::Failed)))
        ));
    }
    #[test]
    fn replay_is_keyed_on_stable_id_and_keeps_identical_text_from_distinct_messages() {
        let replay = MimoReplay::new(
            BTreeSet::from(["message-1".into()]),
            BTreeSet::from(["tool-1".into()]),
        );
        assert!(!replay.should_project(Phase::Replay, false, Some("message-1")));
        assert!(!replay.should_project(Phase::Replay, false, None));
        assert!(replay.should_project(Phase::Replay, false, Some("message-2")));
        assert!(replay.should_project(Phase::Replay, false, Some("tool-1")));
        assert!(!replay.should_project(Phase::Replay, true, Some("tool-1")));
    }

    async fn next_zcode_request<R: tokio::io::AsyncBufRead + Unpin>(
        lines: &mut tokio::io::Lines<R>,
        deadline: Instant,
    ) -> Value {
        let line = tokio::time::timeout_at(deadline, lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        assert!(value["id"].as_u64().is_some());
        assert!(value.get("jsonrpc").is_none());
        value
    }

    #[tokio::test]
    async fn zcode_early_event_ack_and_terminal_are_distinct_frames() {
        let (client, agent) = duplex(8 * 1024);
        let (client_read, client_write) = split(client);
        let (agent_read, agent_write) = split(agent);
        let deadline = Instant::now() + Duration::from_secs(3);
        let agent = tokio::spawn(async move {
            let mut lines = BufReader::new(agent_read).lines();
            let mut write = FrameWriter::new(agent_write);
            assert_eq!(
                next_zcode_request(&mut lines, deadline).await["method"],
                "session/subscribe"
            );
            write
                .send(
                    &json!({"id":1,"result":{"sessionId":"thread","eventSeq":5,"events":[]}}),
                    deadline,
                )
                .await
                .unwrap();
            assert_eq!(
                next_zcode_request(&mut lines, deadline).await["method"],
                "session/send"
            );
            write.send(&json!({"method":"session/event","params":{"sessionId":"thread","turnId":"native-turn","seq":6,"type":"turn.started","payload":{}}}), deadline).await.unwrap();
            write.send(&json!({"id":2,"result":{"sessionId":"thread","accepted":true,"stateRevision":3}}), deadline).await.unwrap();
            write.send(&json!({"method":"session/event","params":{"sessionId":"thread","turnId":"native-turn","seq":7,"type":"turn.completed","payload":{}}}), deadline).await.unwrap();
        });
        let mut read = FrameReader::new(WireProtocol::Zcode, BufReader::new(client_read));
        let mut write = FrameWriter::new(client_write);
        write
            .send(
                &Zcode::subscribe("thread", None).request(WireProtocol::Zcode, 1),
                deadline,
            )
            .await
            .unwrap();
        assert!(matches!(
            read.read(deadline).await.unwrap(),
            Some(RpcFrame::Response { .. })
        ));
        write
            .send(
                &Zcode::prompt("thread", "synthetic").request(WireProtocol::Zcode, 2),
                deadline,
            )
            .await
            .unwrap();
        let Some(RpcFrame::Notification {
            params: Some(first),
            ..
        }) = read.read(deadline).await.unwrap()
        else {
            panic!("early event missing");
        };
        assert!(matches!(
            zcode_event(&first),
            Some(("thread", "native-turn", 6, ZcodeEvent::Started))
        ));
        let Some(RpcFrame::Response {
            reply: RpcReply::Result(reply),
            ..
        }) = read.read(deadline).await.unwrap()
        else {
            panic!("ack missing");
        };
        assert!(Zcode::admitted(&reply, "thread"));
        let Some(RpcFrame::Notification {
            params: Some(last), ..
        }) = read.read(deadline).await.unwrap()
        else {
            panic!("terminal missing");
        };
        assert!(matches!(
            zcode_event(&last),
            Some((
                "thread",
                "native-turn",
                7,
                ZcodeEvent::Terminal(Terminal::Completed)
            ))
        ));
        agent.await.unwrap();
    }
}
