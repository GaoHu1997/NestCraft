//! CR-224：模型检测三题整数指纹接入官方 lmfpd 引擎与参考数据。
//!
//! - 题目、请求体、数字解析、序列形态检查、库内排名与置信度校准全部由 `lmfpd = 0.4.0` 提供；
//! - 参考数据由 SDK 从官方公开地址下载并缓存到本机，下载请求不带密钥；
//! - 三道题仍由本机用已保存供应商配置（端点、协议、密钥、自定义请求头）直接发送，密钥不经过第三方；
//! - 报告契约与 CR-193/CR-201 一致，旧 20 针 `fingerprint` 模块保持不动。

use super::wire::{self, ProbeApi, Restriction};
use super::{
    apply_auth, read_stream, redact, text_of_non_stream, JsonResponse, Target, MAX_STREAM_BYTES,
};
use lmfpd::{Analysis, Api, Decision, DetectConfig, Detector, LoadOptions, Output};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

const ENGINE_VERSION: &str = "lmfpd-0.4.0";
const REQUEST_TIMEOUT_SECS: u64 = 120;
const MAX_RESPONSE_BYTES: u64 = 512 * 1024;
const MAX_CARRY: usize = 8;
const DETECTOR_CACHE_TTL: Duration = Duration::from_secs(300);

fn err(code: &str, message: impl Into<String>) -> SampleError {
    SampleError {
        code: code.into(),
        message: message.into(),
        http_status: 0,
        retry_after: None,
        diagnostic: Value::Null,
    }
}

struct SampleError {
    code: String,
    message: String,
    http_status: u16,
    retry_after: Option<u64>,
    diagnostic: Value,
}

struct CachedDetector {
    detector: Arc<Detector>,
    loaded_at: Instant,
}

static DETECTOR_CACHE: LazyLock<Mutex<Option<CachedDetector>>> = LazyLock::new(|| Mutex::new(None));

fn load_detector() -> Result<Arc<Detector>, String> {
    if let Ok(guard) = DETECTOR_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.loaded_at.elapsed() < DETECTOR_CACHE_TTL {
                return Ok(cached.detector.clone());
            }
        }
    }
    let options = LoadOptions {
        ttl: 0.0,
        ..LoadOptions::default()
    };
    let detector = Detector::load(&options).map_err(|e| {
        format!(
            "加载官方参考数据失败（首次使用需联网下载约 7.5 MB 并缓存到本机），请检查网络后重试：{e}"
        )
    })?;
    let detector = Arc::new(detector);
    if let Ok(mut guard) = DETECTOR_CACHE.lock() {
        *guard = Some(CachedDetector {
            detector: detector.clone(),
            loaded_at: Instant::now(),
        });
    }
    Ok(detector)
}

pub(super) fn challenge_version() -> String {
    ENGINE_VERSION.into()
}

/// 官方挑战模板的 11 种语言标签，仅用于题目卡片显示。
pub(super) fn language_label(prompt: &str) -> &'static str {
    let has = |range: std::ops::RangeInclusive<char>| prompt.chars().any(|c| range.contains(&c));
    if has('\u{3040}'..='\u{30ff}') {
        return "日本語";
    }
    if has('\u{ac00}'..='\u{d7af}') {
        return "한국어";
    }
    if has('\u{4e00}'..='\u{9fff}') {
        return "中文";
    }
    if has('\u{0400}'..='\u{04ff}') {
        return "Русский";
    }
    if prompt.contains("số nguyên") {
        return "Tiếng Việt";
    }
    if prompt.contains("ganze Zahlen") {
        return "Deutsch";
    }
    if prompt.contains("números enteros") {
        return "Español";
    }
    if prompt.contains("números inteiros") {
        return "Português";
    }
    if prompt.contains("numeri interi") {
        return "Italiano";
    }
    if prompt.contains("entiers") {
        return "Français";
    }
    "English"
}

/// 进入模型检测页或点击「换一组提示词」时生成官方三道挑战。
pub(super) fn challenges() -> Result<Vec<Value>, String> {
    let list = lmfpd::generate_challenges(3).map_err(|e| format!("生成三道官方挑战失败：{e}"))?;
    Ok(list
        .into_iter()
        .enumerate()
        .map(|(index, challenge)| {
            json!({
                "index": index,
                "lang": language_label(&challenge.prompt),
                "prompt": challenge.prompt,
                "count": challenge.expected_count,
            })
        })
        .collect())
}

fn api_for(target: &Target) -> Api {
    match target.api {
        ProbeApi::Chat => Api::ChatCompletions,
        ProbeApi::Responses => Api::Responses,
        ProbeApi::Messages => Api::Messages,
    }
}

/// 用官方 `build_request` 生成与 lm.ikale.io 相同字段的请求体：
/// 默认不发送推理强度/服务等级，Chat/Responses 不写输出上限（Messages 固定 8192），宽松模式。
fn official_request(target: &Target, model: &str, prompt: &str) -> Result<Value, String> {
    let mut config = DetectConfig::new(target.url.clone(), target.key.clone(), model);
    config.api = api_for(target);
    config.stream = target.api == ProbeApi::Responses;
    let request =
        lmfpd::build_request(&config, prompt).map_err(|e| format!("采样请求构造失败：{e}"))?;
    Ok(request.body)
}

fn minimum_numbers(expected: u64) -> u64 {
    80.max((expected as f64 * 0.55).ceil() as u64)
}

fn numeric_usage(value: &Value) -> Value {
    let mut output = serde_json::Map::new();
    for key in [
        "input_tokens",
        "output_tokens",
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
    ] {
        if let Some(n) = value[key].as_u64() {
            output.insert(key.into(), json!(n));
        }
    }
    for key in ["reasoning_tokens", "cached_tokens"] {
        for section in [
            "completion_tokens_details",
            "prompt_tokens_details",
            "output_tokens_details",
            "input_tokens_details",
        ] {
            if let Some(n) = value[section][key].as_u64() {
                output.insert(key.into(), json!(n));
            }
        }
    }
    Value::Object(output)
}

fn network_error(error: ureq::Error) -> SampleError {
    let mut timed = false;
    let mut source: Option<&dyn std::error::Error> = Some(&error);
    while let Some(current) = source {
        timed |= current
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| e.kind() == std::io::ErrorKind::TimedOut);
        timed |= current
            .to_string()
            .to_ascii_lowercase()
            .contains("timed out");
        source = current.source();
    }
    if timed {
        err("TIMEOUT", "指纹采样超时，本条未生成数字。")
    } else {
        err("CONNECTION_ERROR", "指纹采样连接失败，请检查接口连接。")
    }
}

fn rate_limit_error(reason: &Restriction) -> SampleError {
    SampleError {
        code: reason.code().into(),
        message: reason.sample_note(),
        http_status: 429,
        retry_after: reason.retry_after,
        diagnostic: reason.diagnostic(),
    }
}

fn read_error_response(response: ureq::Response, status: u16, key: &str) -> SampleError {
    let mut bytes = Vec::new();
    let _ = response
        .into_reader()
        .take(16 * 1024)
        .read_to_end(&mut bytes);
    let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    let message = body
        .pointer("/error/message")
        .or_else(|| body.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let lower = message.to_ascii_lowercase();
    let code = if status == 400
        && lower.contains("unsupported")
        && [
            "temperature",
            "reasoning_effort",
            "reasoning",
            "max_completion_tokens",
            "max_output_tokens",
        ]
        .iter()
        .any(|p| lower.contains(p))
    {
        "UNSUPPORTED_PARAMETER"
    } else {
        "HTTP_ERROR"
    };
    let detail = if message.is_empty() {
        format!("检测请求失败（HTTP {status}）。")
    } else {
        format!(
            "检测请求失败（HTTP {status}）：{}",
            redact(message, key).chars().take(240).collect::<String>()
        )
    };
    SampleError {
        code: code.into(),
        message: detail,
        http_status: status,
        retry_after: None,
        diagnostic: Value::Null,
    }
}

/// 用本机供应商配置直接发送官方请求体；不经过任何第三方代理。
fn send_official(target: &Target, body: &Value) -> Result<JsonResponse, SampleError> {
    let payload =
        serde_json::to_vec(body).map_err(|_| err("REQUEST_FAILED", "采样请求构造失败"))?;
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .build();
    let start = Instant::now();
    let streaming = target.api == ProbeApi::Responses;
    let request = apply_auth(
        agent
            .post(&target.url)
            .set("Content-Type", "application/json")
            .set(
                "Accept",
                if streaming {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            ),
        target,
    );
    let response = match request.send_bytes(&payload) {
        Ok(response) => response,
        Err(ureq::Error::Status(429, response)) => {
            let reason = Restriction::read(response, &target.key);
            target.restrict(&reason);
            return Err(rate_limit_error(&reason));
        }
        Err(ureq::Error::Status(status, response)) => {
            return Err(read_error_response(response, status, &target.key));
        }
        Err(error) => return Err(network_error(error)),
    };
    let status = response.status();
    let ttfb_ms = start.elapsed().as_millis() as u64;
    if status == 429 {
        let reason = Restriction::read(response, &target.key);
        target.restrict(&reason);
        return Err(rate_limit_error(&reason));
    }
    if !(200..300).contains(&status) {
        return Err(read_error_response(response, status, &target.key));
    }
    if streaming && !wire::is_json_response(&response) {
        let body = read_stream(target.api, response.into_reader(), start, MAX_STREAM_BYTES)
            .and_then(|capture| capture.into_responses_body())
            .map_err(|note| {
                if note.contains("超时") {
                    err("TIMEOUT", "指纹采样超时，本条未生成数字。")
                } else {
                    err("INVALID_RESPONSE", note)
                }
            })?;
        return Ok(JsonResponse {
            status,
            body,
            headers: vec![],
            ttfb_ms,
        });
    }
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| err("RESPONSE_READ_ERROR", "指纹响应读取失败。"))?;
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        return Err(err("RESPONSE_TOO_LARGE", "指纹响应超过大小限制。"));
    }
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|_| err("INVALID_RESPONSE", "接口返回了无法解析的响应。"))?;
    Ok(JsonResponse {
        status,
        body,
        headers: vec![],
        ttfb_ms,
    })
}

fn upstream_error(body: &Value) -> Option<String> {
    let error = body.get("error")?;
    if error.is_null() {
        return None;
    }
    let message = error
        .pointer("/message")
        .or_else(|| error.get("message"))
        .or_else(|| body.get("message"))
        .and_then(Value::as_str)
        .or_else(|| error.as_str())
        .unwrap_or("上游返回错误");
    Some(format!(
        "上游错误：{}",
        message.chars().take(240).collect::<String>()
    ))
}

struct SampledChallenge {
    output: Output,
    detail: Value,
    meta: Value,
}

/// 单题取样：官方请求体 + 本机发送 + 官方宽松判定（写够 N 个取前 N 个；自然结束达到门槛可计分；
/// 写够 N 个被长度截断可计分；未写够 N 个且被长度截断判失败）。
#[allow(clippy::too_many_arguments)]
fn sample_challenge(
    target: &Target,
    model: &str,
    cancelled: &AtomicBool,
    retry_used: &mut bool,
    index: usize,
    prompt: &str,
    count: u64,
) -> SampledChallenge {
    let began = Instant::now();
    let minimum = minimum_numbers(count);
    let lang = language_label(prompt);

    let mut code = String::new();
    let mut error = String::new();
    let http;
    let mut finish = Value::Null;
    let mut usage = Value::Null;
    let mut attempts = 0u32;
    let mut effective_max: Option<u64> = None;
    let mut first_restriction = Value::Null;
    let mut restriction = Value::Null;

    let mut outcome: Result<JsonResponse, SampleError> = if let Some(reason) = target.restriction()
    {
        Err(rate_limit_error(&reason))
    } else {
        match official_request(target, model, prompt) {
            Err(message) => Err(err("REQUEST_FAILED", message)),
            Ok(body) => {
                effective_max = wire::output_limit(&body).map(|(_, limit)| limit);
                attempts = 1;
                let initial = send_official(target, &body);
                match &initial {
                    Err(first)
                        if !*retry_used
                            && first.http_status == 429
                            && first.retry_after.is_some_and(|n| n <= 10) =>
                    {
                        let seconds = first.retry_after.unwrap_or(0);
                        let until = Instant::now() + Duration::from_secs(seconds);
                        while !cancelled.load(Ordering::SeqCst) && Instant::now() < until {
                            std::thread::sleep(
                                Duration::from_millis(50)
                                    .min(until.saturating_duration_since(Instant::now())),
                            );
                        }
                        if cancelled.load(Ordering::SeqCst) {
                            initial
                        } else {
                            *retry_used = true;
                            attempts += 1;
                            first_restriction = first.diagnostic.clone();
                            send_official(target, &body)
                        }
                    }
                    _ => initial,
                }
            }
        }
    };

    let mut parsed_count = 0usize;
    let mut min_value: Option<u32> = None;
    let mut accepted = false;
    let mut output_text = String::new();

    match outcome.as_mut() {
        Err(failure) => {
            code = failure.code.clone();
            error = failure.message.clone();
            http = failure.http_status;
            if failure.http_status == 429 {
                restriction = failure.diagnostic.clone();
            }
        }
        Ok(response) => {
            http = response.status;
            if let Some(message) = upstream_error(&response.body) {
                code = "UPSTREAM_ERROR".into();
                error = redact(&message, &target.key);
            } else {
                let text = text_of_non_stream(target, response);
                finish = wire::finish_reason(target.api, &response.body)
                    .map(|r| json!(r))
                    .unwrap_or(Value::Null);
                usage = numeric_usage(&response.body["usage"]);
                let normal = matches!(finish.as_str(), Some("stop" | "end_turn" | "completed"));
                let nums = lmfpd::parse_numbers(&text);
                parsed_count = nums.len();
                let count_usize = count as usize;
                let enough_all = parsed_count as u64 >= count;
                let enough_min = parsed_count as u64 >= minimum;
                if text.is_empty() && parsed_count == 0 {
                    code = "EMPTY_VISIBLE_OUTPUT".into();
                    error = "接口没有返回可见数字。".into();
                } else if enough_all || (enough_min && normal) {
                    let take = parsed_count.min(count_usize);
                    let used = &nums[..take];
                    min_value = used.iter().copied().min();
                    output_text = used
                        .iter()
                        .map(u32::to_string)
                        .collect::<Vec<_>>()
                        .join(", ");
                    accepted = !used.is_empty();
                } else if !normal {
                    code = "TRUNCATED_OUTPUT".into();
                    error = "数字输出未完整结束，本条不参与排名。".into();
                } else {
                    code = "INSUFFICIENT_NUMBERS".into();
                    error = "数字回复过短，没有足够有效整数。".into();
                }
            }
        }
    }

    let anomaly = accepted && min_value.is_some_and(|v| v >= 200);
    let status = if accepted {
        if anomaly {
            "anomaly"
        } else {
            "ok"
        }
    } else if code == "INSUFFICIENT_NUMBERS" {
        "invalid"
    } else {
        "failed"
    };
    let duration_ms = began.elapsed().as_millis() as u64;
    let detail = json!({
        "index": index, "lang": lang, "prompt": prompt,
        "expectedCount": count, "status": status,
        "validNumbers": parsed_count, "minimumNumbers": minimum,
        "minimumValue": min_value, "durationMs": duration_ms,
        "reasonCode": code, "error": error, "httpStatus": http,
        "finishReason": finish,
    });
    let meta = json!({
        "usage": usage, "attempts": attempts,
        "restriction": restriction, "firstRestriction": first_restriction,
        "condition": {
            "protocol": target.api.protocol(),
            "format": target.api.format(),
            "reasoningEffort": null,
            "maxTokens": effective_max,
        },
    });
    SampledChallenge {
        output: Output {
            text: if accepted { output_text } else { String::new() },
            expected_count: count,
        },
        detail,
        meta,
    }
}

struct RankedOutputs {
    state: &'static str,
    valid_count: usize,
    candidates: Vec<Value>,
    note: String,
    library_count: usize,
    base_sha256: Option<String>,
    method: Option<String>,
}

fn rank_outputs(
    detector: &Detector,
    outputs: &[Output],
    details: &[Value],
    was_cancelled: bool,
) -> RankedOutputs {
    let valid_count = details
        .iter()
        .filter(|s| matches!(s["status"].as_str(), Some("ok" | "anomaly")))
        .count();
    let analysis: Option<Analysis> = if outputs.is_empty() {
        None
    } else {
        detector.analyze(outputs, false).ok()
    };
    let mut candidates: Vec<Value> = Vec::new();
    let mut state = if was_cancelled { "cancelled" } else { "failed" };
    let mut note = if was_cancelled {
        "检测已停止，未取得有效样本。".to_string()
    } else {
        "没有足够的有效数字回复，无法给出候选模型。".to_string()
    };
    if let Some(analysis) = &analysis {
        match analysis.decision {
            Decision::Scored => {
                state = "complete";
                note = "仅库内排名，库外模型与身份归因尚未独立验证。".into();
            }
            Decision::Partial => {
                state = if was_cancelled {
                    "cancelled"
                } else {
                    "partial"
                };
                note = format!(
                    "有效样本 {} / 3，仅显示排名，不计算置信度。",
                    analysis.used_outputs
                );
            }
            Decision::NotModel => {
                if valid_count == 3 {
                    state = "not_model";
                    note = "数字序列形态异常，未生成排名。".into();
                } else {
                    state = if was_cancelled {
                        "cancelled"
                    } else {
                        "partial"
                    };
                    note = format!(
                        "有效样本 {} / 3，仅显示排名，不计算置信度。",
                        analysis.used_outputs
                    );
                }
            }
            Decision::Unscorable => {
                state = if was_cancelled { "cancelled" } else { "failed" };
                note = if was_cancelled {
                    "检测已停止，未取得有效样本。".into()
                } else {
                    "没有足够的有效数字回复，无法给出候选模型。".into()
                };
            }
        }
        if !analysis.results.is_empty() {
            let complete = state == "complete";
            candidates = analysis
                .results
                .iter()
                .map(|candidate| {
                    json!({
                        "modelId": candidate.model,
                        "name": candidate.display_name,
                        "family": candidate.family,
                        "familyName": candidate.family_name,
                        "rankScore": candidate.score,
                        "probability": if complete { candidate.probability } else { None },
                    })
                })
                .collect();
        }
    }
    RankedOutputs {
        state,
        valid_count,
        candidates,
        note,
        library_count: analysis
            .as_ref()
            .map(|analysis| analysis.results.len())
            .unwrap_or(0),
        base_sha256: analysis
            .as_ref()
            .map(|analysis| analysis.model_version.base_sha256.clone()),
        method: analysis.as_ref().map(|analysis| analysis.method.clone()),
    }
}

fn reference_json(detector_built_at: &str, ranked: &RankedOutputs) -> Value {
    json!({
        "version": ENGINE_VERSION,
        "builtAt": detector_built_at,
        "modelCount": ranked.library_count,
        "baseSha256": ranked.base_sha256,
        "method": ranked.method,
        "scope": "lmfpd-public-reference-closed-set",
    })
}

pub(super) struct DetectPieces {
    pub report: Value,
    pub outputs: Vec<Output>,
    pub samples: Vec<Value>,
    pub duration_ms: u64,
}

pub(super) fn detect_capture(
    target: &Target,
    model: &str,
    cancelled: &AtomicBool,
    challenges: &[(String, u64)],
    on_event: &dyn Fn(Value),
) -> Result<DetectPieces, String> {
    let started = Instant::now();
    let detector = load_detector()?;
    let mut outputs: Vec<Output> = Vec::new();
    let mut details: Vec<Value> = Vec::new();
    let mut retry_used = false;
    for (index, (prompt, count)) in challenges.iter().enumerate() {
        if cancelled.load(Ordering::SeqCst) || target.restriction().is_some() {
            break;
        }
        on_event(json!({ "type": "detect", "phase": "sample-start", "index": index }));
        let sampled = sample_challenge(
            target,
            model,
            cancelled,
            &mut retry_used,
            index,
            prompt,
            *count,
        );
        on_event(json!({
            "type": "detect", "phase": "sample-done", "index": index,
            "sample": sampled.detail.clone(),
            "usage": sampled.meta["usage"].clone(),
            "attempts": sampled.meta["attempts"].clone(),
            "restriction": sampled.meta["restriction"].clone(),
            "firstRestriction": sampled.meta["firstRestriction"].clone(),
            "condition": sampled.meta["condition"].clone(),
        }));
        details.push(sampled.detail);
        outputs.push(sampled.output);
        let valid = details
            .iter()
            .filter(|s| matches!(s["status"].as_str(), Some("ok" | "anomaly")))
            .count();
        on_event(json!({
            "type": "detect", "phase": "progress",
            "completed": details.len(), "valid": valid,
        }));
    }
    let was_cancelled = cancelled.load(Ordering::SeqCst);
    let ranked = rank_outputs(&detector, &outputs, &details, was_cancelled);
    let duration_ms = started.elapsed().as_millis() as u64;
    let report = json!({
        "schemaVersion": 1,
        "state": ranked.state,
        "validSamples": ranked.valid_count,
        "durationMs": duration_ms,
        "libraryCount": ranked.library_count,
        "challengeVersion": challenge_version(),
        "samples": details.clone(),
        "candidates": ranked.candidates,
        "note": ranked.note,
        "reference": reference_json(detector.built_at(), &ranked),
    });
    Ok(DetectPieces {
        report,
        outputs,
        samples: details,
        duration_ms,
    })
}

/* ---------- 内存检测会话缓存：供 CR-201 单题重试复用其余样本，不落库 ---------- */

#[derive(Clone)]
struct DetectCarry {
    seq: u64,
    provider_id: String,
    model_id: String,
    challenges: Vec<(String, u64)>,
    outputs: Vec<Option<Output>>,
    samples: Vec<Option<Value>>,
    duration_ms: u64,
}

static DETECT_CARRY: LazyLock<Mutex<HashMap<String, DetectCarry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static DETECT_CARRY_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn store_carry_locked(
    map: &mut HashMap<String, DetectCarry>,
    run_id: &str,
    mut carry: DetectCarry,
) {
    if let Some(existing) = map.get(run_id) {
        carry.seq = existing.seq;
        map.insert(run_id.to_string(), carry);
        return;
    }
    while map.len() >= MAX_CARRY {
        let Some(oldest) = map
            .iter()
            .min_by_key(|(_, value)| value.seq)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        map.remove(&oldest);
    }
    carry.seq = DETECT_CARRY_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    map.insert(run_id.to_string(), carry);
}

pub(super) fn remember_detect(
    run_id: &str,
    provider_id: &str,
    model_id: &str,
    challenges: &[(String, u64)],
    outputs: Vec<Output>,
    samples: Vec<Value>,
    duration_ms: u64,
) {
    let carry = DetectCarry {
        seq: 0,
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
        challenges: challenges.to_vec(),
        outputs: (0..3).map(|i| outputs.get(i).cloned()).collect(),
        samples: (0..3).map(|i| samples.get(i).cloned()).collect(),
        duration_ms,
    };
    if let Ok(mut map) = DETECT_CARRY.lock() {
        store_carry_locked(&mut map, run_id, carry);
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn retry_detect(
    run_id: &str,
    provider_id: &str,
    model_id: &str,
    index: usize,
    prompt: &str,
    count: u64,
    target: &Target,
    cancelled: &AtomicBool,
    on_event: &dyn Fn(Value),
) -> Result<Value, String> {
    const EXPIRED: &str = "检测会话已过期，请重新开始检测。";
    let detector = load_detector()?;
    let mut carry = {
        let map = DETECT_CARRY
            .lock()
            .map_err(|_| "检测缓存状态不可用".to_string())?;
        let entry = map.get(run_id).ok_or(EXPIRED)?;
        if entry.provider_id != provider_id
            || entry.model_id != model_id
            || entry.challenges.len() != 3
            || index >= 3
        {
            return Err(EXPIRED.to_string());
        }
        entry.clone()
    };
    let started = Instant::now();
    on_event(json!({ "type": "detect", "phase": "sample-start", "index": index }));
    let mut retry_used = false;
    if !cancelled.load(Ordering::SeqCst) {
        let sampled = sample_challenge(
            target,
            model_id,
            cancelled,
            &mut retry_used,
            index,
            prompt,
            count,
        );
        on_event(json!({
            "type": "detect", "phase": "sample-done", "index": index,
            "sample": sampled.detail.clone(),
            "usage": sampled.meta["usage"].clone(),
            "attempts": sampled.meta["attempts"].clone(),
            "restriction": sampled.meta["restriction"].clone(),
            "firstRestriction": sampled.meta["firstRestriction"].clone(),
            "condition": sampled.meta["condition"].clone(),
        }));
        carry.outputs[index] = Some(sampled.output);
        carry.samples[index] = Some(sampled.detail);
        carry.challenges[index] = (prompt.to_string(), count);
    }
    let completed = carry.samples.iter().flatten().count();
    let present_outputs: Vec<Output> = carry.outputs.iter().flatten().cloned().collect();
    let present_samples: Vec<Value> = carry.samples.iter().flatten().cloned().collect();
    let valid = present_samples
        .iter()
        .filter(|s| matches!(s["status"].as_str(), Some("ok" | "anomaly")))
        .count();
    on_event(json!({
        "type": "detect", "phase": "progress",
        "completed": completed, "valid": valid,
    }));
    let was_cancelled = cancelled.load(Ordering::SeqCst);
    let ranked = rank_outputs(&detector, &present_outputs, &present_samples, was_cancelled);
    let elapsed = started.elapsed().as_millis() as u64;
    carry.duration_ms = carry.duration_ms.saturating_add(elapsed);
    let report_duration = carry.duration_ms;
    if let Ok(mut map) = DETECT_CARRY.lock() {
        let same_session = map
            .get(run_id)
            .is_some_and(|slot| slot.provider_id == provider_id && slot.model_id == model_id);
        if same_session || !map.contains_key(run_id) {
            store_carry_locked(&mut map, run_id, carry);
        }
    }
    Ok(json!({
        "schemaVersion": 1,
        "state": ranked.state,
        "validSamples": ranked.valid_count,
        "durationMs": report_duration,
        "libraryCount": ranked.library_count,
        "challengeVersion": challenge_version(),
        "samples": present_samples,
        "candidates": ranked.candidates,
        "note": ranked.note,
        "reference": reference_json(detector.built_at(), &ranked),
    }))
}

/// CR-226：只用本次检测已取到的样本重新比对指纹库，不重新向供应商发送挑战。
/// 读取内存检测会话（与单题重试共用，≤8 个）；会话过期/不存在或没有有效样本时返回固定中文错误。
pub(super) fn rematch_detect(
    run_id: &str,
    provider_id: &str,
    model_id: &str,
) -> Result<Value, String> {
    const EXPIRED: &str = "检测会话已过期，请重新开始检测。";
    let detector = load_detector()?;
    let carry = {
        let map = DETECT_CARRY
            .lock()
            .map_err(|_| "检测缓存状态不可用".to_string())?;
        let entry = map.get(run_id).ok_or(EXPIRED)?;
        if entry.provider_id != provider_id || entry.model_id != model_id {
            return Err(EXPIRED.to_string());
        }
        entry.clone()
    };
    let present_outputs: Vec<Output> = carry.outputs.iter().flatten().cloned().collect();
    let present_samples: Vec<Value> = carry.samples.iter().flatten().cloned().collect();
    let valid = present_samples
        .iter()
        .filter(|s| matches!(s["status"].as_str(), Some("ok" | "anomaly")))
        .count();
    if valid == 0 {
        return Err("没有有效样本，无法匹配指纹库".to_string());
    }
    let ranked = rank_outputs(&detector, &present_outputs, &present_samples, false);
    Ok(json!({
        "schemaVersion": 1,
        "state": ranked.state,
        "validSamples": ranked.valid_count,
        "durationMs": carry.duration_ms,
        "libraryCount": ranked.library_count,
        "challengeVersion": challenge_version(),
        "samples": present_samples,
        "candidates": ranked.candidates,
        "note": ranked.note,
        "reference": reference_json(detector.built_at(), &ranked),
    }))
}

#[cfg(test)]
pub(super) fn clear_detect_carry() {
    if let Ok(mut map) = DETECT_CARRY.lock() {
        map.clear();
    }
}

#[cfg(test)]
pub(super) fn detect_carry_len() -> usize {
    DETECT_CARRY.lock().map(|map| map.len()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_labels_cover_official_languages() {
        assert_eq!(language_label("请在官方模板写出整数"), "中文");
        assert_eq!(language_label("Choose integers from 1 to 355"), "English");
        assert_eq!(language_label("整数を選んでください"), "日本語");
        assert_eq!(language_label("정수를 고르세요"), "한국어");
        assert_eq!(language_label("Выберите целых чисел"), "Русский");
        assert_eq!(
            language_label("Hãy chọn số nguyên từ 1 đến 355"),
            "Tiếng Việt"
        );
        assert_eq!(language_label("Wählen Sie ganze Zahlen"), "Deutsch");
        assert_eq!(language_label("Elige números enteros"), "Español");
        assert_eq!(language_label("Escolha números inteiros"), "Português");
        assert_eq!(language_label("Scegli numeri interi"), "Italiano");
        assert_eq!(language_label("Choisissez des entiers"), "Français");
    }

    #[test]
    fn official_challenges_are_three_distinct_valid_counts() {
        let list = challenges().expect("official challenges");
        assert_eq!(list.len(), 3);
        let mut counts = std::collections::HashSet::new();
        for (index, item) in list.iter().enumerate() {
            assert_eq!(item["index"].as_u64(), Some(index as u64));
            let count = item["count"].as_u64().expect("count");
            assert!((292..=332).contains(&count));
            assert!(counts.insert(count));
            let prompt = item["prompt"].as_str().expect("prompt");
            assert!(!prompt.trim().is_empty());
            assert!(prompt.len() <= 4096);
            assert!(item["lang"].as_str().is_some_and(|l| !l.is_empty()));
        }
    }

    #[test]
    fn official_request_defaults_match_lmfpd() {
        let target = Target::new(
            "https://api.example.com/v1/chat/completions".into(),
            ProbeApi::Chat,
            "sk-test".into(),
            vec![],
            wire::ProbeLimits::default(),
        );
        let body = official_request(&target, "gpt-test", "prompt").expect("body");
        assert_eq!(body["model"], "gpt-test");
        assert_eq!(body["stream"], false);
        assert!(body.get("messages").is_some());
        assert!(body.get("max_tokens").is_none());
        assert!(body.get("max_completion_tokens").is_none());
        assert!(body.get("reasoning_effort").is_none());
        assert!(body.get("temperature").is_none());
        assert!(body.get("service_tier").is_none());

        let responses = Target::new(
            "https://api.example.com/v1/responses".into(),
            ProbeApi::Responses,
            "sk-test".into(),
            vec![],
            wire::ProbeLimits::default(),
        );
        let body = official_request(&responses, "gpt-test", "prompt").expect("body");
        assert_eq!(body["stream"], true);
        assert!(body.get("max_output_tokens").is_none());
        assert!(body.get("reasoning").is_none());

        let messages = Target::new(
            "https://api.example.com/v1/messages".into(),
            ProbeApi::Messages,
            "sk-test".into(),
            vec![],
            wire::ProbeLimits::default(),
        );
        let body = official_request(&messages, "claude-test", "prompt").expect("body");
        assert_eq!(body["stream"], false);
        assert_eq!(body["max_tokens"], 8192);
    }

    #[test]
    fn minimum_numbers_matches_official_threshold() {
        for count in 292..=332u64 {
            let expected = 80.max(((count as f64) * 0.55).ceil() as u64);
            assert_eq!(minimum_numbers(count), expected);
        }
    }
}
