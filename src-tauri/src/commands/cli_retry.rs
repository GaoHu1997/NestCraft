use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;

pub(crate) const DEFAULT_MAX_RETRIES: i64 = 2;
const MAX_RETRY_AFTER_MS: i64 = 300_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FailureKind {
    RateLimited,
    TransientTransport,
    Timeout,
}

impl FailureKind {
    pub(crate) fn class(self) -> &'static str {
        match self {
            Self::RateLimited => "rate_limited",
            Self::TransientTransport => "transient_transport",
            Self::Timeout => "timeout",
        }
    }

    pub(crate) fn reason(self) -> &'static str {
        match self {
            Self::RateLimited => "供应商限流 429",
            Self::TransientTransport => "供应商暂时不可用",
            Self::Timeout => "模型请求暂时超时",
        }
    }
}

pub(crate) fn http_status(raw: &str) -> Option<u16> {
    if let Ok(status) = raw.trim().parse::<u16>() {
        if (400..600).contains(&status) {
            return Some(status);
        }
    }
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN
        .get_or_init(|| {
            Regex::new(
                r#"(?i)\b(?:http(?:/\d(?:\.\d)?)?\s+|status(?:_?code)?["'=:\s]+)(4\d\d|5\d\d)\b"#,
            )
            .expect("HTTP status pattern")
        })
        .captures(raw)
        .and_then(|captures| captures.get(1))
        .and_then(|status| status.as_str().parse().ok())
}

pub(crate) fn retryable_failure(raw: &str) -> Option<FailureKind> {
    let text = raw.to_ascii_lowercase();
    if [
        "cancelled",
        "source_scope_changed",
        "local_validation_limit",
        "cr151_relay_request_limit",
        "permission_denied",
        "permission denied",
        "unauthorized",
        "forbidden",
        "authentication failed",
        "authentication required",
        "authentication error",
        "authorization failed",
        "authorization required",
        "quota_or_model",
        "insufficient_quota",
        "quota_exceeded",
        "quota exceeded",
        "current quota",
        "quota exhausted",
        "billing_hard_limit",
        "billing limit",
        "insufficient balance",
        "insufficient_balance",
        "model_not_found",
        "model not found",
        "invalid model",
        "unknown model",
        "config_missing",
        "invalid_request",
        "invalid request",
        "unexpected argument",
        "unrecognized argument",
        "额度不足",
        "余额不足",
        "模型不可用",
        "权限不足",
    ]
    .iter()
    .any(|marker| text.contains(marker))
    {
        return None;
    }
    let status = http_status(raw);
    if status
        .is_some_and(|status| (400..500).contains(&status) && !matches!(status, 408 | 425 | 429))
    {
        return None;
    }
    if status == Some(429)
        || [
            "rate_limited",
            "rate_limit",
            "rate limit",
            "too many requests",
            "resource exhausted",
        ]
        .iter()
        .any(|marker| text.contains(marker))
    {
        Some(FailureKind::RateLimited)
    } else if status == Some(408)
        || ["timeout", "timed out", "deadline exceeded", "超时"]
            .iter()
            .any(|marker| text.contains(marker))
    {
        Some(FailureKind::Timeout)
    } else if status == Some(425)
        || status.is_some_and(|status| (500..600).contains(&status))
        || [
            "transient_transport",
            "temporarily unavailable",
            "service unavailable",
            "connection reset",
            "connection refused",
            "connection aborted",
            "connection closed before message completed",
            "broken pipe",
            "econnreset",
            "eai_again",
            "network is unreachable",
            "host is unreachable",
            "temporary failure in name resolution",
            "socket hang up",
        ]
        .iter()
        .any(|marker| text.contains(marker))
    {
        Some(FailureKind::TransientTransport)
    } else {
        None
    }
}

fn retry_after_value(value: &str, milliseconds: bool, now: i64) -> Option<i64> {
    if !milliseconds {
        if let Ok(date) = chrono::DateTime::parse_from_rfc2822(value.trim()) {
            return Some(date.timestamp_millis().saturating_sub(now).max(0));
        }
    }
    let number = value.split_whitespace().next()?.parse::<f64>().ok()?;
    let delay = number * if milliseconds { 1.0 } else { 1000.0 };
    (delay.is_finite() && delay >= 0.0 && delay < i64::MAX as f64).then(|| delay.ceil() as i64)
}

fn json_retry_after(value: &Value, now: i64) -> Option<i64> {
    match value {
        Value::Object(fields) => fields.iter().find_map(|(key, value)| {
            let normalized = key.to_ascii_lowercase().replace(['-', '_'], "");
            if matches!(normalized.as_str(), "retryafter" | "retryafterms") {
                let text = match value {
                    Value::String(text) => text.clone(),
                    Value::Number(number) => number.to_string(),
                    _ => return None,
                };
                retry_after_value(&text, normalized.ends_with("ms"), now)
            } else {
                json_retry_after(value, now)
            }
        }),
        Value::Array(values) => values.iter().find_map(|value| json_retry_after(value, now)),
        _ => None,
    }
}

pub(crate) fn retry_after_delay_ms(raw: &str, now: i64) -> Option<i64> {
    if let Some(delay) = serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|value| json_retry_after(&value, now))
    {
        return Some(delay);
    }
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN
        .get_or_init(|| {
            Regex::new(
                r"(?i)\bretry[-_]after(?P<milliseconds>[-_]ms)?\s*:\s*(?P<value>[^\r\n;；]*)",
            )
            .expect("Retry-After pattern")
        })
        .captures_iter(raw)
        .find_map(|captures| {
            retry_after_value(
                captures.name("value")?.as_str(),
                captures.name("milliseconds").is_some(),
                now,
            )
        })
}

pub(crate) fn retry_delay_ms(retry_no: i64, now: i64, error: &str) -> Option<i64> {
    if retry_no <= 0 {
        return None;
    }
    let server_delay = retry_after_delay_ms(error, now).unwrap_or_default();
    if server_delay > MAX_RETRY_AFTER_MS {
        return None;
    }
    let backoff = (750_i64 * (1_i64 << (retry_no - 1).min(16))).min(30_000);
    Some(backoff.max(server_delay))
}

pub(crate) fn next_retry_at(retry_no: i64, now: i64, deadline: i64, error: &str) -> Option<i64> {
    retryable_failure(error)?;
    let retry_at = now.checked_add(retry_delay_ms(retry_no, now, error)?)?;
    (retry_at < deadline).then_some(retry_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_requires_http_context_or_exact_status() {
        assert_eq!(http_status("429"), Some(429));
        assert_eq!(http_status("HTTP/1.1 503 Service Unavailable"), Some(503));
        assert_eq!(http_status(r#"{"statusCode":425}"#), Some(425));
        assert_eq!(http_status("request id: req_503_401_429"), None);
        assert_eq!(http_status("HTTP 5030 is not a status"), None);
    }

    #[test]
    fn transient_failures_retry_but_permanent_failures_do_not() {
        for error in [
            "HTTP 429 rate limit",
            "HTTP 408",
            "HTTP 425",
            "HTTP 503",
            "connection reset",
            "temporarily unavailable",
        ] {
            assert!(retryable_failure(error).is_some(), "{error}");
        }
        for error in [
            "HTTP 401 unauthorized",
            "HTTP 403 forbidden",
            "model_not_found",
            "invalid request",
            "quota exceeded",
            "HTTP 429 exceeded your current quota",
            "local_validation_limit",
        ] {
            assert_eq!(retryable_failure(error), None, "{error}");
        }
        assert_eq!(
            retryable_failure("HTTP 503 request id contains 401")
                .unwrap()
                .class(),
            "transient_transport"
        );
    }

    #[test]
    fn retry_after_honors_seconds_milliseconds_dates_and_deadline() {
        assert_eq!(
            retry_after_delay_ms("Retry-After: 8 secret", 10_000),
            Some(8_000)
        );
        assert_eq!(
            retry_after_delay_ms("retry-after-ms: 8000 cli_exit_code=1", 10_000),
            Some(8_000)
        );
        assert_eq!(
            retry_after_delay_ms(r#"{"retryAfterMs":8000}"#, 10_000),
            Some(8_000)
        );
        assert_eq!(
            retry_after_delay_ms("Retry-After: Thu, 01 Jan 1970 00:00:10 GMT", 0),
            Some(10_000)
        );
        assert_eq!(retry_delay_ms(1, 10_000, "HTTP 429"), Some(750));
        assert_eq!(retry_delay_ms(2, 10_000, "HTTP 503"), Some(1_500));
        assert_eq!(next_retry_at(1, 10_000, 10_750, "HTTP 429"), None);
        assert_eq!(
            next_retry_at(1, 10_000, 200_000, "HTTP 401 unauthorized"),
            None
        );
        assert_eq!(
            next_retry_at(1, 10_000, 200_000, "HTTP 429 exceeded your current quota"),
            None
        );
        assert_eq!(retry_delay_ms(1, 0, "HTTP 429\nRetry-After: 301"), None);
    }
}
