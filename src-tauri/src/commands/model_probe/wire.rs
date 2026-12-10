use super::{push_frame, Frame, FrameKind, SseCapture};
use serde_json::{json, Value};
use std::io::Read;

pub(super) const CAPACITY_NOTE: &str = "模型配置的上下文窗口或最大输出不足以执行此探针。";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ProbeApi {
    Chat,
    Responses,
    Messages,
}

impl ProbeApi {
    pub(super) fn from_mode(mode: &str) -> Result<Self, String> {
        match mode {
            "Chat" => Ok(Self::Chat),
            "Responses" => Ok(Self::Responses),
            "Anthropic" => Ok(Self::Messages),
            _ => Err("模型检测不支持此供应商的 API 格式".into()),
        }
    }

    pub(super) fn protocol(self) -> &'static str {
        match self {
            Self::Chat | Self::Responses => "openai",
            Self::Messages => "anthropic",
        }
    }

    pub(super) fn format(self) -> &'static str {
        match self {
            Self::Chat => "chat_completions",
            Self::Responses => "responses",
            Self::Messages => "messages",
        }
    }

    pub(super) fn min_output(self) -> u64 {
        match self {
            Self::Responses => 16,
            Self::Chat | Self::Messages => 1,
        }
    }

    pub(super) fn endpoint(self, base: &str) -> Result<String, String> {
        let mut url = tauri::Url::parse(base.trim()).map_err(|_| "端点地址无效".to_string())?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("端点必须为不含凭证、查询或片段的 HTTP(S) 地址".into());
        }
        let mut path = url.path().trim_end_matches('/');
        let resource = match self {
            Self::Chat => "/chat/completions",
            Self::Responses => "/responses",
            Self::Messages => "/messages",
        };
        if !path.ends_with(resource) {
            for suffix in ["/chat/completions", "/responses", "/messages"] {
                if let Some(base) = path.strip_suffix(suffix) {
                    path = base;
                    break;
                }
            }
            let version = path.rsplit('/').next().unwrap_or("");
            let has_version = version.strip_prefix('v').is_some_and(|digits| {
                !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
            });
            let version = if has_version { "" } else { "/v1" };
            url.set_path(&format!("{path}{version}{resource}"));
        } else if url.path() != path {
            let path = path.to_owned();
            url.set_path(&path);
        }
        Ok(url.to_string())
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct ProbeLimits {
    pub(super) context_window: Option<u64>,
    pub(super) max_output: Option<u64>,
}

impl ProbeLimits {
    pub(super) fn from_config(
        context_window: Option<i64>,
        max_output: Option<i64>,
    ) -> Result<Self, String> {
        fn limit(value: Option<i64>, field: &str) -> Result<Option<u64>, String> {
            value
                .map(|n| {
                    if n > 0 {
                        Ok(n as u64)
                    } else {
                        Err(format!("模型配置的{field}必须大于 0"))
                    }
                })
                .transpose()
        }
        Ok(Self {
            context_window: limit(context_window, "上下文窗口")?,
            max_output: limit(max_output, "最大输出")?,
        })
    }

    pub(super) fn apply(self, body: &Value, api: ProbeApi) -> Result<Value, String> {
        let mut bounded = body.clone();
        let Some((field, requested)) = output_limit(body) else {
            return Ok(bounded);
        };
        let mut allowed = requested.min(self.max_output.unwrap_or(u64::MAX));
        if let Some(window) = self.context_window {
            allowed = allowed.min(window.saturating_sub(estimated_input(body)));
        }
        if allowed < api.min_output() {
            return Err(CAPACITY_NOTE.into());
        }
        bounded[field] = json!(allowed);
        Ok(bounded)
    }
}

pub(super) fn output_limit(body: &Value) -> Option<(&'static str, u64)> {
    ["max_output_tokens", "max_completion_tokens", "max_tokens"]
        .into_iter()
        .find_map(|field| body.get(field).and_then(Value::as_u64).map(|n| (field, n)))
}

pub(super) fn is_json_response(response: &ureq::Response) -> bool {
    response.header("Content-Type").is_some_and(|header| {
        let mime = header.split(';').next().unwrap_or("").trim();
        mime.eq_ignore_ascii_case("application/json")
            || mime.to_ascii_lowercase().ends_with("+json")
    })
}

fn estimated_input(body: &Value) -> u64 {
    // 以报文字符加协议开销估算。图像数据由服务端解码，按探针固定尺寸预留图像 token。
    fn drop_image_data(value: &mut Value, count: &mut u64) {
        match value {
            Value::Object(map) => {
                if matches!(
                    map.get("type").and_then(Value::as_str),
                    Some("image" | "image_url" | "input_image")
                ) {
                    *count += 1;
                    map.remove("source");
                    map.remove("image_url");
                } else {
                    for v in map.values_mut() {
                        drop_image_data(v, count);
                    }
                }
            }
            Value::Array(items) => {
                for item in items {
                    drop_image_data(item, count);
                }
            }
            _ => {}
        }
    }
    let mut input = body.clone();
    let mut image_count = 0;
    drop_image_data(&mut input, &mut image_count);
    input
        .to_string()
        .chars()
        .map(|ch| u64::from(ch.len_utf16() as u32))
        .sum::<u64>()
        + 64
        + 1024 * image_count
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum RestrictionKind {
    Unknown,
    Rate,
    Quota,
}

#[derive(Clone, Debug)]
pub(super) struct Restriction {
    pub(super) kind: RestrictionKind,
    code: Option<String>,
    pub(super) retry_after: Option<u64>,
}

impl Restriction {
    pub(super) fn read(response: ureq::Response, key: &str) -> Self {
        let retry_after = response.header("Retry-After").and_then(retry_seconds);
        let mut bytes = Vec::new();
        let _ = response
            .into_reader()
            .take(16 * 1024)
            .read_to_end(&mut bytes);
        let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Self::from_parts(&body, retry_after, key)
    }

    fn from_parts(body: &Value, retry_after: Option<u64>, key: &str) -> Self {
        let raw_code = body
            .pointer("/error/code")
            .or_else(|| body.get("code"))
            .and_then(Value::as_str);
        let error_type = body
            .pointer("/error/type")
            .or_else(|| body.get("type"))
            .and_then(Value::as_str);
        let message = body
            .pointer("/error/message")
            .or_else(|| body.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        let signals = [raw_code, error_type];
        let kind = if signals.into_iter().flatten().any(|s| {
            matches!(
                s,
                "insufficient_quota" | "billing_hard_limit_reached" | "insufficient_balance"
            )
        }) || [
            "exceeded your current quota",
            "insufficient balance",
            "余额不足",
        ]
        .iter()
        .any(|p| message.contains(p))
        {
            RestrictionKind::Quota
        } else if signals.into_iter().flatten().any(|s| {
            matches!(
                s,
                "rate_limit_exceeded" | "rate_limit_error" | "too_many_requests"
            )
        }) || ["rate limit", "too many requests", "限流"]
            .iter()
            .any(|p| message.contains(p))
        {
            RestrictionKind::Rate
        } else {
            RestrictionKind::Unknown
        };
        let code = raw_code
            .or(error_type)
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 64
                    && s.bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_-".contains(&c))
                    && !(s.starts_with("sk-") || s.starts_with("bearer-"))
                    && (key.trim().is_empty() || !s.contains(key.trim()))
            })
            .map(str::to_owned);
        Self {
            kind,
            code,
            retry_after,
        }
    }

    pub(super) fn code(&self) -> &'static str {
        match self.kind {
            RestrictionKind::Quota => "QUOTA_EXCEEDED",
            RestrictionKind::Rate => "RATE_LIMITED",
            RestrictionKind::Unknown => "HTTP_429",
        }
    }

    pub(super) fn note(&self) -> String {
        match self.kind {
            RestrictionKind::Quota => "供应商配额限制（HTTP 429）。".into(),
            RestrictionKind::Rate => "暂受供应商速率限制（HTTP 429）。".into(),
            RestrictionKind::Unknown => "请求被供应商拒绝（HTTP 429），原因未明确。".into(),
        }
    }

    pub(super) fn sample_note(&self) -> String {
        match self.kind {
            RestrictionKind::Quota => "指纹采样受供应商配额限制（HTTP 429）。".into(),
            RestrictionKind::Rate => "指纹采样暂受供应商速率限制（HTTP 429）。".into(),
            RestrictionKind::Unknown => "指纹采样被供应商拒绝（HTTP 429），原因未明确。".into(),
        }
    }

    pub(super) fn diagnostic(&self) -> Value {
        json!({"httpStatus": 429, "reasonCode": self.code(), "upstreamCode": self.code, "retryAfterSeconds": self.retry_after})
    }
}

fn retry_seconds(value: &str) -> Option<u64> {
    value.trim().parse().ok().or_else(|| {
        let date = chrono::NaiveDateTime::parse_from_str(value.trim(), "%a, %d %b %Y %H:%M:%S GMT")
            .ok()?
            .and_utc();
        Some((date.timestamp() - chrono::Utc::now().timestamp()).max(0) as u64)
    })
}

pub(super) fn responses_text(body: &Value) -> String {
    body["output"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["type"] == "message" && item["role"] == "assistant")
        .flat_map(|item| item["content"].as_array().into_iter().flatten())
        .filter(|part| part["type"] == "output_text")
        .filter_map(|part| part["text"].as_str())
        .collect::<String>()
}

pub(super) fn finish_reason(api: ProbeApi, body: &Value) -> Option<&str> {
    match api {
        ProbeApi::Chat => body.pointer("/choices/0/finish_reason")?.as_str(),
        ProbeApi::Messages => body.get("stop_reason")?.as_str(),
        ProbeApi::Responses => match body["status"].as_str()? {
            "completed" => Some("stop"),
            "incomplete" => body.pointer("/incomplete_details/reason")?.as_str(),
            _ => None,
        },
    }
}

pub(super) fn parse_responses_line(
    line: &str,
    ms: u64,
    capture: &mut SseCapture,
) -> Result<bool, String> {
    if line.starts_with(':') {
        capture.frames.push(Frame {
            t_ms: ms,
            kind: FrameKind::KeepAlive,
        });
    }
    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
        return Ok(false);
    };
    if data == "[DONE]" {
        return Ok(true);
    }
    let Ok(event) = serde_json::from_str::<Value>(data) else {
        return Ok(false);
    };
    let response = &event["response"];
    if capture.response_id.is_none() {
        capture.response_id = response["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
    }
    if capture.model_echo.is_none() {
        capture.model_echo = response["model"].as_str().map(str::to_owned);
    }
    match event["type"].as_str() {
        Some("response.output_text.delta") => {
            push_frame(capture, ms, event["delta"].as_str().unwrap_or(""))
        }
        Some("response.completed" | "response.incomplete") => {
            capture.completion_tokens = response
                .pointer("/usage/output_tokens")
                .and_then(Value::as_i64);
            capture.finish_reason = finish_reason(ProbeApi::Responses, response).map(str::to_owned);
            capture.responses_terminal = response.as_object().map(|_| response.clone());
            return Ok(true);
        }
        Some("response.failed" | "error") => return Err("Responses 事件流报告执行失败".into()),
        _ => {}
    }
    Ok(false)
}

impl SseCapture {
    pub(super) fn into_responses_body(self) -> Result<Value, String> {
        let mut body = self
            .responses_terminal
            .ok_or("Responses 事件流缺少终态响应")?;
        // 某些兼容网关只在 delta 中返回可见正文。
        if !self.text.is_empty() && responses_text(&body).is_empty() {
            if !body["output"].is_array() {
                body["output"] = json!([]);
            }
            if let Some(output) = body["output"].as_array_mut() {
                output.push(json!({"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": self.text}]}));
            }
        }
        Ok(body)
    }
}
