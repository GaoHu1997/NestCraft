//! Node consumers use the ordinary session decoder without session persistence.
use super::{parse_cli_line, StreamOutcome, TurnSegment};
use serde_json::{json, Value};

pub(crate) struct CliProjection {
    outcome: StreamOutcome,
    channel: tauri::ipc::Channel<Value>,
    final_text: Option<String>,
    cost: Option<f64>,
    truncated: bool,
    observed_tool: bool,
}

impl Default for CliProjection {
    fn default() -> Self {
        Self {
            outcome: StreamOutcome::default(),
            channel: tauri::ipc::Channel::new(|_| Ok(())),
            final_text: None,
            cost: None,
            truncated: false,
            observed_tool: false,
        }
    }
}

pub(crate) struct Projection {
    pub text: String,
    pub complete: bool,
    pub failed: bool,
    pub failure: Option<String>,
    pub used_tool: bool,
    pub truncated: bool,
    pub usage: Option<(i64, i64, i64)>,
    pub cost: Option<f64>,
    pub messages: Vec<(String, String, Value)>,
}

impl CliProjection {
    pub(crate) fn ingest(&mut self, cli: &str, value: &Value) {
        self.observed_tool |= cli == "codex"
            && matches!(
                value["type"].as_str(),
                Some("item.started" | "item.completed")
            )
            && matches!(
                value["item"]["type"].as_str(),
                Some(
                    "command_execution"
                        | "mcp_tool_call"
                        | "file_change"
                        | "web_search"
                        | "collab_tool_call"
                )
            );
        parse_cli_line(value, cli, &mut self.outcome, &self.channel);
        self.truncated |= value["message"]["stop_reason"] == "max_tokens"
            || value["event"]["delta"]["stop_reason"] == "max_tokens"
            || value["stop_reason"] == "max_tokens";
        if cli == "claude" && value["type"] == "result" {
            self.final_text = value["result"].as_str().map(str::to_owned);
            self.cost = value["total_cost_usd"].as_f64();
        } else if cli == "codex"
            && value["type"] == "item.completed"
            && value["item"]["type"] == "agent_message"
        {
            self.final_text = value["item"]["text"].as_str().map(str::to_owned);
        }
    }

    /// ACP adapters already emit the same chunks; this conversion is shared by
    /// Grok and the released external drivers and never invokes session storage.
    pub(crate) fn ingest_acp(&mut self, value: &Value) {
        let chunk = |kind: &str, text: &str| json!({"type":kind,"data":text});
        match value["sessionUpdate"].as_str().unwrap_or("") {
            "agent_message_chunk" => self.ingest(
                "grok",
                &chunk(
                    "text",
                    value
                        .pointer("/content/text")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                ),
            ),
            "agent_thought_chunk" => self.ingest(
                "grok",
                &chunk(
                    "thought",
                    value
                        .pointer("/content/text")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                ),
            ),
            "tool_call" => {
                let id = value["toolCallId"].as_str().unwrap_or("");
                let name = value["title"].as_str().unwrap_or("tool");
                let raw = value.get("rawInput").cloned().unwrap_or_else(|| json!({}));
                self.ingest(
                    "grok",
                    &json!({"type":"tool_call","id":id,"name":name,"rawInput":raw}),
                );
            }
            "tool_call_update"
                if matches!(
                    value["status"].as_str(),
                    Some("completed" | "failed" | "cancelled")
                ) =>
            {
                let text = value["content"]
                    .as_array()
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                item.pointer("/content/text")
                                    .and_then(Value::as_str)
                                    .or_else(|| item["text"].as_str())
                            })
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
                    .unwrap_or_default();
                self.ingest("grok", &json!({"type":"tool_result","id":value["toolCallId"],"data":text,"isError":value["status"] != "completed"}));
            }
            _ => {}
        }
    }

    pub(crate) fn complete_acp(&mut self, completed: bool, cancelled: bool) {
        self.outcome.protocol_completed = completed;
        self.outcome.aborted = cancelled;
    }

    pub(crate) fn snapshot(&self, cli: &str) -> Projection {
        let mut messages = Vec::new();
        for segment in &self.outcome.segments {
            let row = match segment {
                TurnSegment::Text(text) => Some(("assistant", text.clone(), json!({"cli":cli}))),
                TurnSegment::Thinking(text) => Some(("thinking", text.clone(), json!({"cli":cli}))),
                TurnSegment::ToolUse(index) => self.outcome.tool_uses.get(*index).map(|(id, name, input)| ("tool_use", name.clone(), json!({"cli":cli,"toolId":id,"name":name,"input":serde_json::from_str::<Value>(input).unwrap_or(Value::String(input.clone()))}))),
                TurnSegment::ToolResult(index, exit) => self.outcome.tool_results.get(*index).map(|(id, content, failed)| {
                    let content = if cli == "claude" { serde_json::from_str::<Vec<Value>>(content).ok()
                        .filter(|blocks| blocks.iter().all(|block| block["type"] == "text"))
                        .map(|blocks| blocks.iter().filter_map(|block|block["text"].as_str()).collect::<Vec<_>>().join("\n"))
                        .unwrap_or_else(||content.clone()) } else { content.clone() };
                    ("tool_result", content, json!({"cli":cli,"toolId":id,"isError":failed,"exitCode":exit}))
                }),
                _ => None,
            };
            if let Some((role, content, meta)) = row {
                messages.push((role.into(), content, meta));
            }
        }
        let text = self.final_text.clone().unwrap_or_else(|| {
            self.outcome
                .segments
                .iter()
                .rev()
                .find_map(|segment| match segment {
                    TurnSegment::Text(text) => Some(text.clone()),
                    _ => None,
                })
                .unwrap_or_default()
        });
        Projection {
            text,
            complete: self.outcome.protocol_completed,
            failed: self.outcome.is_error || self.outcome.terminal_error.is_some(),
            failure: self
                .outcome
                .terminal_error_detail
                .clone()
                .or_else(|| self.outcome.terminal_error.clone()),
            used_tool: self.observed_tool
                || !self.outcome.tool_uses.is_empty()
                || !self.outcome.tool_results.is_empty(),
            truncated: self.truncated,
            usage: self.outcome.usage,
            cost: self.cost,
            messages,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_decode_uses_last_codex_answer_and_common_tool_projection() {
        let mut projection = CliProjection::default();
        projection.ingest(
            "codex",
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"working"}}),
        );
        projection.ingest(
            "codex",
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"final"}}),
        );
        projection.ingest(
            "codex",
            &json!({"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":4}}),
        );
        let result = projection.snapshot("codex");
        assert_eq!(result.text, "final");
        assert!(result.complete && !result.failed);
        assert_eq!(result.usage.unwrap().0, 3);
    }
    #[test]
    fn acp_events_preserve_identity_and_completion_is_host_owned() {
        let mut projection = CliProjection::default();
        projection.ingest_acp(
            &json!({"sessionUpdate":"agent_message_chunk","content":{"text":"answer"}}),
        );
        assert!(!projection.snapshot("kimi").complete);
        projection.complete_acp(true, false);
        assert_eq!(projection.snapshot("kimi").text, "answer");
        assert!(projection.snapshot("kimi").complete);
    }
}
