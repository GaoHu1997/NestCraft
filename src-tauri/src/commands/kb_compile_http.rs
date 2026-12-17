//! Bounded HTTP transport for an already-resolved, authorized provider route.
//! Route resolution/credential lookup stays with the host's existing provider service.
use super::{stopped, Completion, Model, MAX_TEXT};
use serde_json::{json, Value};
use std::{io::Read, sync::atomic::AtomicBool, time::Duration};
#[derive(Clone, Copy)]
pub enum Protocol {
    Chat,
    Responses,
    Anthropic,
}
/// Deliberately no Debug/Serialize: endpoint credentials must not enter logs or DB.
pub struct HttpModel {
    endpoint: String,
    model: String,
    secret: String,
    protocol: Protocol,
    headers: Vec<(String, String)>,
}
impl HttpModel {
    pub fn new(
        endpoint: String,
        model: String,
        secret: String,
        protocol: Protocol,
        headers: Vec<(String, String)>,
    ) -> Result<Self, String> {
        if !(endpoint.starts_with("https://") || endpoint.starts_with("http://"))
            || endpoint.contains(['\r', '\n'])
            || model.trim().is_empty()
            || secret.trim().is_empty()
        {
            return Err("COMPILE_ROUTE".into());
        }
        for (k, v) in &headers {
            if k.is_empty()
                || k.contains(['\r', '\n'])
                || v.contains(['\r', '\n'])
                || [
                    "authorization",
                    "x-api-key",
                    "host",
                    "cookie",
                    "proxy-authorization",
                    "content-length",
                    "content-type",
                    "connection",
                ]
                .contains(&k.to_ascii_lowercase().as_str())
            {
                return Err("COMPILE_HEADER".into());
            }
        }
        Ok(Self {
            endpoint,
            model,
            secret,
            protocol,
            headers,
        })
    }
    fn payload(&self, instruction: &str, data: &str, tokens: usize) -> Value {
        match self.protocol {
            Protocol::Anthropic => {
                json!({"model":self.model,"max_tokens":tokens,"system":instruction,"messages":[{"role":"user","content":data}]})
            }
            Protocol::Responses => {
                json!({"model":self.model,"max_output_tokens":tokens,"instructions":instruction,"input":data,"store":false})
            }
            Protocol::Chat => {
                json!({"model":self.model,"max_tokens":tokens,"messages":[{"role":"system","content":instruction},{"role":"user","content":data}],"stream":false})
            }
        }
    }
}
impl Model for HttpModel {
    fn complete(
        &mut self,
        _stage: &str,
        instruction: &str,
        data: &str,
        max_output_tokens: usize,
        cancel: &AtomicBool,
    ) -> Result<Completion, String> {
        self.complete_bounded(
            instruction,
            data,
            max_output_tokens,
            cancel,
            Duration::from_secs(90),
            MAX_TEXT * 2,
        )
    }
}
impl HttpModel {
    pub(crate) fn complete_bounded(
        &mut self,
        instruction: &str,
        data: &str,
        max_output_tokens: usize,
        cancel: &AtomicBool,
        timeout: Duration,
        max_response_bytes: usize,
    ) -> Result<Completion, String> {
        stopped(cancel)?;
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(timeout)
            .build();
        let mut req = agent
            .post(&self.endpoint)
            .set("Content-Type", "application/json");
        req = match self.protocol {
            Protocol::Anthropic => req
                .set("x-api-key", &self.secret)
                .set("anthropic-version", "2023-06-01"),
            _ => req.set("Authorization", &format!("Bearer {}", self.secret)),
        };
        for (k, v) in &self.headers {
            req = req.set(k, v);
        }
        let response = req
            .send_string(
                &self
                    .payload(instruction, data, max_output_tokens)
                    .to_string(),
            )
            .map_err(|e| match e {
                ureq::Error::Status(code, _) => format!("COMPILE_HTTP_STATUS_{code}"),
                _ => "COMPILE_HTTP_FAILED".into(),
            })?;
        let mut bytes = vec![];
        response
            .into_reader()
            .take((max_response_bytes + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "COMPILE_HTTP_READ")?;
        stopped(cancel)?;
        if bytes.len() > max_response_bytes {
            return Err("COMPILE_HTTP_BUDGET".into());
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| "COMPILE_HTTP_JSON")?;
        parse_response(self.protocol, &value, max_output_tokens)
    }
}
pub fn parse_response(
    protocol: Protocol,
    value: &Value,
    max_tokens: usize,
) -> Result<Completion, String> {
    if value
        .pointer("/choices/0/message/tool_calls")
        .and_then(Value::as_array)
        .is_some_and(|calls| !calls.is_empty())
        || value
            .pointer("/choices/0/message/function_call")
            .is_some_and(|call| !call.is_null())
        || value
            .get("content")
            .and_then(Value::as_array)
            .is_some_and(|blocks| blocks.iter().any(|block| block["type"] == "tool_use"))
        || value
            .get("output")
            .and_then(Value::as_array)
            .is_some_and(|blocks| {
                blocks.iter().any(|block| {
                    block["type"]
                        .as_str()
                        .is_some_and(|kind| kind.ends_with("_call"))
                })
            })
    {
        return Err("COMPILE_HTTP_TOOL_OUTPUT".into());
    }
    let (text, used) = match protocol {
        Protocol::Chat => {
            if value["choices"][0]["finish_reason"] != "stop" {
                return Err("COMPILE_HTTP_INCOMPLETE".into());
            }
            (
                value["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap_or("")
                    .to_string(),
                value["usage"]["completion_tokens"].as_u64(),
            )
        }
        Protocol::Responses => {
            if value["status"] != "completed" {
                return Err("COMPILE_HTTP_INCOMPLETE".into());
            }
            (
                value["output"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .flat_map(|v| v["content"].as_array().into_iter().flatten())
                            .filter_map(|v| {
                                if v["type"] == "output_text" {
                                    v["text"].as_str()
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("")
                    })
                    .unwrap_or_default(),
                value["usage"]["output_tokens"].as_u64(),
            )
        }
        Protocol::Anthropic => {
            if value["stop_reason"] != "end_turn" {
                return Err("COMPILE_HTTP_INCOMPLETE".into());
            }
            (
                value["content"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| {
                                if v["type"] == "text" {
                                    v["text"].as_str()
                                } else {
                                    None
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("")
                    })
                    .unwrap_or_default(),
                value["usage"]["output_tokens"].as_u64(),
            )
        }
    };
    if text.trim().is_empty() || text.len() > MAX_TEXT {
        return Err("COMPILE_HTTP_OUTPUT".into());
    }
    // Missing usage reserves the whole requested allowance; never pretend zero tokens.
    let used = used.map(|v| v as usize).unwrap_or(max_tokens);
    if used > max_tokens {
        return Err("COMPILE_OUTPUT_BUDGET".into());
    }
    Ok(Completion {
        text,
        output_tokens: used,
    })
}

#[cfg(test)]
#[path = "chat_title_http_tests.rs"]
mod title_tests;
