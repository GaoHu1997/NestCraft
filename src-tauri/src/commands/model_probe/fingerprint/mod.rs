//! CR-120：固定公开参考的本地研究排名。此模块不接受身份归因，也不把闭集概率当真伪概率。
mod analysis;
mod data;
mod error;
mod features;
mod ranker;
mod types;

use error::Error;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, LazyLock, Mutex,
};
use std::time::{Duration, Instant};
use types::*;

use super::{
    build_body, family_of, normalize_model_name, redact, text_of_non_stream, ProbeOutcome, Status,
    Target,
};
use super::{wire, ProbeApi, Restriction, RestrictionKind};

const BANK: &[u8] = include_bytes!("assets/model_bank.json");
const MANIFEST: &str = include_str!("assets/manifest.json");
const TEMPLATES: &str = include_str!("assets/templates.json");
static REFERENCE: LazyLock<Result<data::ReferenceData, Error>> = LazyLock::new(|| {
    verify_assets(BANK, TEMPLATES.as_bytes())?;
    data::decode_data(BANK, "model_bank.json")
});
static RUNS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) struct RunTicket {
    pub flag: Arc<AtomicBool>,
    id: String,
}
impl Drop for RunTicket {
    fn drop(&mut self) {
        if let Ok(mut runs) = RUNS.lock() {
            runs.remove(&self.id);
        }
    }
}
pub(super) fn register(id: &str) -> Result<RunTicket, String> {
    if id.len() < 8
        || id.len() > 100
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err("检测任务标识无效".into());
    }
    let mut runs = RUNS.lock().map_err(|_| "检测任务状态不可用")?;
    if runs.contains_key(id) {
        return Err("检测任务正在运行".into());
    }
    if runs.len() >= 8 {
        return Err("同时检测任务过多".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    runs.insert(id.into(), flag.clone());
    Ok(RunTicket {
        id: id.into(),
        flag,
    })
}
pub(super) fn cancel(id: &str) -> bool {
    RUNS.lock()
        .ok()
        .and_then(|runs| runs.get(id).cloned())
        .map(|flag| {
            flag.store(true, Ordering::SeqCst);
            true
        })
        .unwrap_or(false)
}

fn verify_assets(bank: &[u8], templates: &[u8]) -> Result<(), Error> {
    let manifest: Value =
        serde_json::from_str(MANIFEST).map_err(|_| Error::new("ARTIFACT_MISMATCH"))?;
    for (name, bytes) in [("model_bank.json", bank), ("templates.json", templates)] {
        let digest = format!("{:x}", Sha256::digest(bytes));
        if manifest["files"][name].as_str() != Some(digest.as_str()) {
            return Err(Error::new("ARTIFACT_MISMATCH"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Language {
    space: String,
    openings: Vec<String>,
    actions: Vec<String>,
    request: String,
    rules: String,
    endings: Vec<String>,
    separators: Vec<String>,
    start: String,
}
#[derive(Deserialize)]
struct Templates {
    languages: Vec<Language>,
}
static PROMPTS: LazyLock<Templates> =
    LazyLock::new(|| serde_json::from_str(TEMPLATES).expect("checked built-in templates"));

pub(super) fn challenges() -> Vec<(String, u64)> {
    let mut lengths: Vec<u64> = (292..=332).collect();
    (0..3)
        .map(|_| {
            let count = lengths.remove(super::random_num(lengths.len() as u64 - 1) as usize);
            let lang =
                &PROMPTS.languages[super::random_num(PROMPTS.languages.len() as u64 - 1) as usize];
            let pick = |v: &[String]| v[super::random_num(v.len() as u64 - 1) as usize].clone();
            let request = lang
                .request
                .replacen("{action}", &pick(&lang.actions), 1)
                .replacen("{count}", &count.to_string(), 1);
            (
                [
                    pick(&lang.openings),
                    request,
                    lang.rules.clone(),
                    pick(&lang.endings),
                    pick(&lang.separators),
                    lang.start.clone(),
                ]
                .join(&lang.space),
                count,
            )
        })
        .collect()
}

fn reference_json(data: Option<&data::ReferenceData>) -> Value {
    if let Some(data) = data {
        return json!({
            "version": serde_json::from_str::<Value>(MANIFEST).ok()
                .and_then(|manifest| manifest["version"].as_str().map(str::to_owned))
                .unwrap_or_else(|| "fp-aw".into()),
            "modelCount": data.models.len(),
            "sourceTier": data.source_tier,
            "retrievedAt": "2026-12-04",
            "builtAt": data.built_at,
            "collectedAt": "按型号与采样批次记录，部分未知",
            "scope": data.source_scope,
            "referenceSha256": data.source_reference_sha256,
            "bankSha256": data.bank_sha256,
            "sourceCommit": data.source_commit,
            "algorithmVersion": data.algorithm_version,
            "featureVersion": data.feature_version,
            "challengeVersion": data.challenge_version
        });
    }
    let bank: Value = serde_json::from_slice(BANK).unwrap_or(Value::Null);
    let manifest: Value = serde_json::from_str(MANIFEST).unwrap_or(Value::Null);
    json!({
        "version": manifest["version"],
        "modelCount": bank["models"].as_array().map(Vec::len).unwrap_or(0),
        "sourceTier": bank["sourceTier"],
        "retrievedAt": "2026-12-04",
        "builtAt": bank["builtAt"],
        "collectedAt": "按型号与采样批次记录，部分未知",
        "scope": bank["sourceScope"],
        "referenceSha256": bank["sourceReferenceSha256"],
        "bankSha256": manifest["files"]["model_bank.json"],
        "sourceCommit": bank["sourceCommit"],
        "algorithmVersion": bank["algorithmVersion"],
        "featureVersion": bank["feature"]["version"],
        "challengeVersion": bank["challengeVersion"]
    })
}

fn unavailable(model: &str, state: &str, reason: &str, note: &str, samples: Vec<Value>) -> Value {
    json!({ "schemaVersion":2, "consistency":"unknown", "claimedFamily":family_of(model), "executionState":state,
        "attributionState":"unavailable", "reasonCodes":[reason], "note":note, "validSamples":0, "candidates":[], "reference":reference_json(None), "samples":samples, "probabilityScope":null })
}

/// 自研评分额外拒绝负数、小数和科学记数法，避免它们被宽松解析成正整数。
fn invalid_numeric_text(text: &str) -> bool {
    static RE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?:[-−]\s*\d|\d\s*\.\s*\d|\d[eE][+-]?\d)").unwrap());
    RE.is_match(text)
}

pub(super) fn analyze(
    model: &str,
    outputs: &[Output],
    mut samples: Vec<Value>,
    compatible: bool,
    cancelled: bool,
) -> Value {
    let data = match REFERENCE.as_ref() {
        Ok(d) => d,
        Err(_) => {
            return unavailable(
                model,
                "failed",
                "ARTIFACT_MISMATCH",
                "参考数据版本校验失败，已停止归因。",
                samples,
            );
        }
    };
    let prepared: Vec<Output> = outputs
        .iter()
        .map(|o| Output {
            text: if invalid_numeric_text(&o.text) {
                String::new()
            } else {
                o.text.clone()
            },
            expected_count: o.expected_count,
        })
        .collect();
    let analysis = match analysis::analyze_outputs(&prepared, data, false) {
        Ok(a) => a,
        Err(_) => {
            return unavailable(
                model,
                "failed",
                "SCORING_ERROR",
                "本地排名计算失败，未生成归因。",
                samples,
            );
        }
    };
    for diagnostic in &analysis.diagnostics {
        if let Some(sample) = samples.get_mut(diagnostic.index) {
            sample["valid"] = json!(diagnostic.accepted);
            sample["parsedNumbers"] = json!(diagnostic.parsed_numbers);
            sample["minimumNumbers"] = json!(diagnostic.minimum_numbers);
        }
    }
    let valid = analysis.used_outputs;
    let mut reasons: Vec<String> = samples
        .iter()
        .filter_map(|s| {
            s["reasonCode"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .collect();
    if valid < 3 && reasons.is_empty() {
        reasons.push("INSUFFICIENT_NUMBERS".into());
    }
    if !compatible {
        reasons.push("CONDITION_MISMATCH".into());
    }
    if !data
        .models
        .iter()
        .any(|m| m.id == normalize_model_name(model))
    {
        reasons.push("BASELINE_NOT_ENROLLED".into());
    }
    if invalid_numeric_text(
        &outputs
            .iter()
            .map(|o| o.text.as_str())
            .collect::<Vec<_>>()
            .join("\n"),
    ) {
        reasons.push("INVALID_SEQUENCE".into());
    }
    let disagreement = if valid == 3 {
        let winners: Vec<_> = prepared
            .iter()
            .filter_map(|o| {
                let n = features::parse_numbers(&o.text);
                let n = features::requested_numbers(&n, o.expected_count).to_vec();
                data.ranker.rank(&[n]).and_then(|scores| {
                    scores
                        .iter()
                        .enumerate()
                        .max_by(|a, b| a.1.total_cmp(b.1))
                        .map(|(i, _)| i)
                })
            })
            .collect();
        winners.len() == 3 && winners.iter().any(|w| *w != winners[0])
    } else {
        false
    };
    if disagreement {
        reasons.push("SAMPLE_DISAGREEMENT".into());
    }
    if cancelled {
        reasons.push("CANCELLED".into());
    }
    reasons.push("REJECTION_UNVALIDATED".into());
    reasons.sort();
    reasons.dedup();
    let probability_allowed = valid == 3 && compatible && !cancelled && !disagreement;
    let candidates: Vec<Value> = analysis.results.iter().take(3).map(|c| json!({"name":c.display_name,"modelId":c.model,"family":c.family,"rankScore":c.score,"probability":if probability_allowed { c.probability } else { None }})).collect();
    let note = if cancelled {
        "指纹采样已停止；其余探针结果已保留。".to_string()
    } else if analysis.decision == Decision::NotModel {
        reasons.push("INVALID_SEQUENCE".into());
        "数字序列形态异常，未生成排名；请检查是否使用工具、排序或规则序列。".into()
    } else if valid == 0 {
        samples
            .iter()
            .find_map(|s| {
                s["error"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "没有足够的有效数字回复，无法归因。".into())
    } else if valid < 3 {
        match samples.iter().find(|s| {
            matches!(
                s["reasonCode"].as_str(),
                Some("QUOTA_EXCEEDED" | "RATE_LIMITED" | "HTTP_429" | "CONTEXT_BUDGET_EXCEEDED")
            )
        }) {
            Some(sample) => format!(
                "{}仅展示部分排名，无校准概率。",
                sample["error"].as_str().unwrap_or("")
            ),
            None => format!(
                "样本不足：{} / 3 条有效；仅展示部分排名，无校准概率。",
                valid
            ),
        }
    } else if disagreement {
        "多条样本的首选候选不一致，无法接受身份归因。".into()
    } else if !compatible {
        "采样条件与参考未确认兼容；仅展示探索性排名，无校准概率。".into()
    } else {
        "仅库内排名，库外识别与身份归因尚未独立验证。".into()
    };
    json!({ "schemaVersion":2, "consistency":"unknown", "claimedFamily":family_of(model), "executionState":if cancelled {"cancelled"} else if valid==0 {"failed"} else if valid<3 {"partial"} else {"complete"},
        "attributionState":if candidates.is_empty(){"unavailable"}else if disagreement{"ambiguous"}else{"ranked"}, "reasonCodes":reasons,"note":note,
        "validSamples":valid,"candidates":candidates,"reference":reference_json(Some(data)),"samples":samples,
        "probabilityScope":if probability_allowed && analysis.probability.is_some() {Some("closed_set")}else{None}, "calibration":if probability_allowed {analysis.calibration}else{None}, "method":analysis.method,
        "provenance":{"algorithm":"project-owned","sourceTier":data.source_tier} })
}

/// 与公开参考记录匹配协议／推理档位；只作采样配置，不用于操控候选排名。
fn sampling_condition(model: &str, api: ProbeApi) -> (Option<String>, Option<u64>, bool) {
    let bank: Value = serde_json::from_slice(BANK).expect("checked built-in metadata");
    let id = normalize_model_name(model);
    let format = api.format();
    let rows = bank["samplingConditions"][&id].as_array();
    let row = rows.and_then(|rows| rows.iter().find(|r| r["format"] == format));
    let effort = row
        .and_then(|r| r["reasoning_effort"].as_str())
        .filter(|e| !["default", "none", ""].contains(e))
        .map(str::to_string);
    // Anthropic档位可能需要额外thinking契约；本轮不猜测转换。
    let supported = row.is_some() && (api != ProbeApi::Messages || effort.is_none());
    (
        if api == ProbeApi::Messages {
            None
        } else {
            effort
        },
        row.and_then(|r| r["max_tokens"].as_u64())
            .filter(|limit| *limit > 0),
        supported,
    )
}

fn sample_body(
    target: &Target,
    model: &str,
    prompt: &str,
    count: u64,
    reasoning: bool,
    effort: Option<&str>,
    reference_max: Option<u64>,
) -> Value {
    let extra = match (target.api, effort) {
        (ProbeApi::Chat, Some(e)) => json!({"reasoning_effort":e}),
        (ProbeApi::Responses, Some(e)) => json!({"reasoning":{"effort":e}}),
        _ => Value::Null,
    };
    // 每个整数及分隔符可占约三个输出 token，另留少量正文和推理空间。
    let estimated = (count * 3 + 32) * if reasoning { 2 } else { 1 };
    let requested = estimated.min(reference_max.unwrap_or(u64::MAX));
    build_body(
        target,
        model,
        None,
        &[("user", prompt)],
        requested as u32,
        target.api == ProbeApi::Responses,
        reasoning,
        &extra,
    )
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

enum SampleReply {
    Response(super::JsonResponse),
    Restricted(Restriction),
}

fn request_sample(target: &Target, body: &Value) -> Result<SampleReply, (&'static str, String)> {
    use std::io::Read;
    let payload =
        serde_json::to_vec(body).map_err(|_| ("REQUEST_FAILED", "采样请求构造失败".into()))?;
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(45))
        .build();
    let start = Instant::now();
    let request = super::apply_auth(
        agent
            .post(&target.url)
            .set("Content-Type", "application/json")
            .set(
                "Accept",
                if target.api == ProbeApi::Responses {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            ),
        target,
    );
    let response = match request.send_bytes(&payload) {
        Err(ureq::Error::Status(429, r)) => {
            return Ok(SampleReply::Restricted(Restriction::read(r, &target.key)))
        }
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(e) => {
            let mut timed = false;
            let mut source: Option<&dyn std::error::Error> = Some(&e);
            while let Some(error) = source {
                timed |= error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::TimedOut);
                timed |= error.to_string().to_ascii_lowercase().contains("timed out");
                source = error.source();
            }
            return Err(if timed {
                ("TIMEOUT", "指纹采样超时，本条未生成数字。".into())
            } else {
                (
                    "CONNECTION_ERROR",
                    "指纹采样连接失败，请检查接口连接。".into(),
                )
            });
        }
    };
    let status = response.status();
    let ttfb_ms = start.elapsed().as_millis() as u64;
    if target.api == ProbeApi::Responses
        && (200..300).contains(&status)
        && !wire::is_json_response(&response)
    {
        let body = super::read_stream(
            target.api,
            response.into_reader(),
            start,
            super::MAX_STREAM_BYTES,
        )
        .and_then(|capture| capture.into_responses_body())
        .map_err(|note| ("INVALID_RESPONSE", note))?;
        return Ok(SampleReply::Response(super::JsonResponse {
            status,
            body,
            headers: vec![],
            ttfb_ms,
        }));
    }
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(256 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ("RESPONSE_READ_ERROR", "指纹响应读取失败。".into()))?;
    if bytes.len() > 256 * 1024 {
        return Err(("RESPONSE_TOO_LARGE", "指纹响应超过大小限制。".into()));
    }
    let body = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) if !(200..300).contains(&status) => json!({}),
        Err(_) => return Err(("INVALID_RESPONSE", "接口返回了无法解析的响应。".into())),
    };
    Ok(SampleReply::Response(super::JsonResponse {
        status,
        body,
        headers: vec![],
        ttfb_ms,
    }))
}

pub(super) fn probe(
    target: &Target,
    model: &str,
    reasoning: bool,
    cancelled: &AtomicBool,
    progress: &dyn Fn(usize, usize),
) -> (ProbeOutcome, Value) {
    let start = Instant::now();
    if REFERENCE.is_err() {
        return (
            ProbeOutcome {
                status: Status::Na,
                ms: 0,
                note: "参考数据校验失败，已停止指纹归因".into(),
            },
            unavailable(
                model,
                "failed",
                "ARTIFACT_MISMATCH",
                "参考数据版本校验失败，已停止归因。",
                vec![],
            ),
        );
    }
    if let Some(restriction) = target.restriction() {
        if !cancelled.load(Ordering::SeqCst) {
            let mut attr = unavailable(
                model,
                "skipped",
                restriction.code(),
                &restriction.sample_note(),
                vec![],
            );
            attr["restriction"] = restriction.diagnostic();
            return (
                ProbeOutcome {
                    status: Status::Na,
                    ms: 0,
                    note: restriction.sample_note(),
                },
                attr,
            );
        }
    }
    let (effort, reference_max, mut compatible) = sampling_condition(model, target.api);
    let mut outputs = Vec::new();
    let mut samples = Vec::new();
    let mut retry_used = false;
    for (i, (prompt, count)) in challenges().into_iter().enumerate() {
        if cancelled.load(Ordering::SeqCst) {
            break;
        }
        let body = sample_body(
            target,
            model,
            &prompt,
            count,
            reasoning,
            effort.as_deref(),
            reference_max,
        );
        let bounded = target.limits.apply(&body, target.api);
        let effective_max = bounded
            .as_ref()
            .ok()
            .and_then(wire::output_limit)
            .map(|(_, limit)| limit);
        if reference_max.is_some() && effective_max != reference_max {
            compatible = false;
        }
        let began = Instant::now();
        let mut text = String::new();
        let mut error = String::new();
        let mut code = String::new();
        let mut finish = Value::Null;
        let mut usage = Value::Null;
        let mut http = 0;
        let mut diagnostic = Value::Null;
        let mut first_restriction = Value::Null;
        let mut attempts = 0;
        let mut interrupted = false;
        const CAPACITY: &str = "模型配置的上下文或输出额度不足以采集有效指纹。";
        let result = match bounded.as_ref().ok().filter(|_| {
            effective_max.is_some_and(|n| {
                n >= features::minimum_numbers(count)
                    .saturating_mul(2)
                    .saturating_sub(1)
            })
        }) {
            None => Err(("CONTEXT_BUDGET_EXCEEDED", CAPACITY.into())),
            Some(body) => {
                attempts = 1;
                let initial = request_sample(target, body);
                if let Ok(SampleReply::Restricted(reason)) = &initial {
                    if reason.kind == RestrictionKind::Rate
                        && !retry_used
                        && reason.retry_after.is_some_and(|n| n <= 3)
                    {
                        let until =
                            Instant::now() + Duration::from_secs(reason.retry_after.unwrap_or(0));
                        while !cancelled.load(Ordering::SeqCst) && Instant::now() < until {
                            std::thread::sleep(
                                Duration::from_millis(50)
                                    .min(until.saturating_duration_since(Instant::now())),
                            );
                        }
                        if !cancelled.load(Ordering::SeqCst) {
                            retry_used = true;
                            attempts += 1;
                            first_restriction = reason.diagnostic();
                            request_sample(target, body)
                        } else {
                            initial
                        }
                    } else {
                        initial
                    }
                } else {
                    initial
                }
            }
        };
        match result {
            Err((reason, e)) => {
                code = reason.into();
                error = e;
            }
            Ok(SampleReply::Restricted(reason)) => {
                http = 429;
                code = reason.code().into();
                error = reason.sample_note();
                diagnostic = reason.diagnostic();
                target.restrict(&reason);
                interrupted = true;
            }
            Ok(SampleReply::Response(r)) => {
                http = r.status;
                if !(200..300).contains(&r.status) {
                    code = "HTTP_ERROR".into();
                    let message = r
                        .body
                        .pointer("/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if r.status == 400
                        && message.to_ascii_lowercase().contains("unsupported")
                        && [
                            "temperature",
                            "reasoning_effort",
                            "max_completion_tokens",
                            "max_output_tokens",
                        ]
                        .iter()
                        .any(|p| message.contains(p))
                    {
                        code = "UNSUPPORTED_PARAMETER".into();
                    }
                    error = format!(
                        "指纹采样请求失败（HTTP {}）：{}",
                        r.status,
                        redact(message, &target.key)
                            .chars()
                            .take(240)
                            .collect::<String>()
                    );
                } else {
                    text = text_of_non_stream(target, &r);
                    finish = wire::finish_reason(target.api, &r.body)
                        .filter(|r| {
                            [
                                "stop",
                                "end_turn",
                                "length",
                                "max_tokens",
                                "max_output_tokens",
                                "tool_calls",
                                "tool_use",
                                "stop_sequence",
                                "refusal",
                                "content_filter",
                            ]
                            .contains(r)
                        })
                        .map(|r| json!(r))
                        .unwrap_or(Value::Null);
                    usage = numeric_usage(&r.body["usage"]);
                    if matches!(
                        finish.as_str(),
                        Some(
                            "length"
                                | "max_tokens"
                                | "max_output_tokens"
                                | "content_filter"
                                | "refusal"
                        )
                    ) {
                        code = "TRUNCATED_OUTPUT".into();
                        error = "数字输出未完整结束，本条不参与归因。".into();
                        text.clear();
                    } else if text.is_empty() {
                        code = "EMPTY_VISIBLE_OUTPUT".into();
                        error = "接口没有返回可见数字，无法归因。".into();
                    } else if invalid_numeric_text(&text) {
                        code = "INVALID_SEQUENCE".into();
                        error = "数字回复含负数、小数或科学记数法，本条不参与排名。".into();
                        text.clear();
                    } else if features::parse_numbers(&text).len()
                        < features::minimum_numbers(count) as usize
                    {
                        code = "INSUFFICIENT_NUMBERS".into();
                        error = "数字回复过短，本条没有足够有效样本。".into();
                    }
                }
            }
        }
        if text.len() > 64 * 1024 {
            text.clear();
            code = "INVALID_SEQUENCE".into();
            error = "数字回复超过采样大小限制。".into();
        }
        let safe = redact(&text, &target.key);
        outputs.push(Output {
            text: safe.clone(),
            expected_count: count,
        });
        samples.push(json!({"index": i, "expectedCount": count, "text": safe, "promptSha256": format!("{:x}",Sha256::digest(prompt.as_bytes())),
            "reasonCode": code, "error": error, "httpStatus": http, "finishReason": finish, "usage": usage, "durationMs": began.elapsed().as_millis() as u64,
            "attempts": attempts, "restriction": diagnostic, "firstRestriction": first_restriction,
            "condition": {"protocol": target.api.protocol(), "format": target.api.format(), "reasoningEffort": effort, "temperature": null, "maxTokens": effective_max}}));
        progress(
            i + 1,
            outputs
                .iter()
                .filter(|o| {
                    features::parse_numbers(&o.text).len()
                        >= features::minimum_numbers(o.expected_count) as usize
                })
                .count(),
        );
        if interrupted {
            break;
        }
    }
    let was_cancelled = cancelled.load(Ordering::SeqCst);
    if outputs.is_empty() {
        return (
            ProbeOutcome {
                status: Status::Na,
                ms: start.elapsed().as_millis() as u64,
                note: "指纹采样已停止".into(),
            },
            unavailable(
                model,
                "cancelled",
                "CANCELLED",
                "指纹采样已停止；其余探针结果已保留。",
                samples,
            ),
        );
    }
    let attr = analyze(model, &outputs, samples, compatible, was_cancelled);
    (
        ProbeOutcome {
            status: Status::Na,
            ms: start.elapsed().as_millis() as u64,
            note: attr["note"].as_str().unwrap_or("无法归因").into(),
        },
        attr,
    )
}

/* ==========================================================================
 * CR-193：模型检测＝三道整数挑战取样 + 指纹库候选概率排序。
 * 复用本模块的挑战模板、数字解析、混合特征、收缩判别与温度校准；
 * 不再运行 20 针探针，也不再输出评分／等级／真伪／渠道。
 * ========================================================================== */

pub(super) fn challenge_version() -> String {
    serde_json::from_str::<Value>(TEMPLATES)
        .ok()
        .and_then(|v| v["version"].as_str().map(str::to_owned))
        .unwrap_or_else(|| "aw-challenge".into())
}

/// 挑战语言标签：只按题面是否含 CJK 判定，供界面展示；不参与排名。
pub(super) fn language_of(prompt: &str) -> &'static str {
    if prompt.chars().any(|c| {
        ('\u{4e00}'..='\u{9fff}').contains(&c)
            || ('\u{3040}'..='\u{30ff}').contains(&c)
            || ('\u{ac00}'..='\u{d7af}').contains(&c)
    }) {
        "中文"
    } else {
        "English"
    }
}

/// CR-193 单轮检测：固定三道传入挑战（由 `model_detect_challenges` 生成，
/// 允许前端换一组提示词后再发起；这里不再自行换题）。
///
/// 事件通过 `on_event` 推送：
/// - `{"type":"detect","phase":"sample-start","index":i}`
/// - `{"type":"detect","phase":"sample-done","index":i,"sample":{…}}`
/// - `{"type":"detect","phase":"progress","completed":n,"valid":v}`
pub(super) fn detect(
    target: &Target,
    model: &str,
    reasoning: bool,
    cancelled: &AtomicBool,
    challenges: &[(String, u64)],
    on_event: &dyn Fn(Value),
) -> Value {
    let started = Instant::now();
    let data = match REFERENCE.as_ref() {
        Ok(d) => d,
        Err(_) => {
            return json!({
                "schemaVersion": 1, "state": "failed", "validSamples": 0,
                "durationMs": started.elapsed().as_millis() as u64,
                "libraryCount": 0, "samples": [], "candidates": [],
                "note": "参考数据版本校验失败，已停止检测。", "reference": reference_json(None)
            });
        }
    };
    let (effort, reference_max, _compatible) = sampling_condition(model, target.api);
    let mut outputs: Vec<Output> = Vec::new();
    let mut details: Vec<Value> = Vec::new();
    let mut retry_used = false;
    if target.restriction().is_none() {
        for (i, (prompt, count)) in challenges.iter().enumerate() {
            if cancelled.load(Ordering::SeqCst) {
                break;
            }
            on_event(json!({ "type": "detect", "phase": "sample-start", "index": i }));
            let body =
                sample_body(target, model, prompt, *count, reasoning, effort.as_deref(), reference_max);
            let bounded = target.limits.apply(&body, target.api);
            let effective_max = bounded
                .as_ref()
                .ok()
                .and_then(wire::output_limit)
                .map(|(_, limit)| limit);
            let began = Instant::now();
            let mut text = String::new();
            let mut error = String::new();
            let mut code = String::new();
            let mut finish = Value::Null;
            let mut usage = Value::Null;
            let mut http = 0u16;
            let mut diagnostic = Value::Null;
            let mut first_restriction = Value::Null;
            let mut attempts = 0u32;
            let mut interrupted = false;
            const CAPACITY: &str = "模型配置的上下文或输出额度不足以采集有效数字。";
            let result = match bounded.as_ref().ok().filter(|_| {
                effective_max.is_some_and(|n| {
                    n >= features::minimum_numbers(*count)
                        .saturating_mul(2)
                        .saturating_sub(1)
                })
            }) {
                None => Err(("CONTEXT_BUDGET_EXCEEDED", CAPACITY.into())),
                Some(body) => {
                    attempts = 1;
                    let initial = request_sample(target, body);
                    if let Ok(SampleReply::Restricted(reason)) = &initial {
                        if reason.kind == RestrictionKind::Rate
                            && !retry_used
                            && reason.retry_after.is_some_and(|n| n <= 3)
                        {
                            let until =
                                Instant::now() + Duration::from_secs(reason.retry_after.unwrap_or(0));
                            while !cancelled.load(Ordering::SeqCst) && Instant::now() < until {
                                std::thread::sleep(
                                    Duration::from_millis(50)
                                        .min(until.saturating_duration_since(Instant::now())),
                                );
                            }
                            if !cancelled.load(Ordering::SeqCst) {
                                retry_used = true;
                                attempts += 1;
                                first_restriction = reason.diagnostic();
                                request_sample(target, body)
                            } else {
                                initial
                            }
                        } else {
                            initial
                        }
                    } else {
                        initial
                    }
                }
            };
            match result {
                Err((reason, e)) => {
                    code = reason.into();
                    error = e;
                }
                Ok(SampleReply::Restricted(reason)) => {
                    http = 429;
                    code = reason.code().into();
                    error = reason.sample_note();
                    diagnostic = reason.diagnostic();
                    target.restrict(&reason);
                    interrupted = true;
                }
                Ok(SampleReply::Response(r)) => {
                    http = r.status;
                    if !(200..300).contains(&r.status) {
                        code = "HTTP_ERROR".into();
                        let message = r
                            .body
                            .pointer("/error/message")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        if r.status == 400
                            && message.to_ascii_lowercase().contains("unsupported")
                            && [
                                "temperature",
                                "reasoning_effort",
                                "max_completion_tokens",
                                "max_output_tokens",
                            ]
                            .iter()
                            .any(|p| message.contains(p))
                        {
                            code = "UNSUPPORTED_PARAMETER".into();
                        }
                        error = format!(
                            "检测请求失败（HTTP {}）：{}",
                            r.status,
                            redact(message, &target.key)
                                .chars()
                                .take(240)
                                .collect::<String>()
                        );
                    } else {
                        text = text_of_non_stream(target, &r);
                        finish = wire::finish_reason(target.api, &r.body)
                            .filter(|r| {
                                [
                                    "stop",
                                    "end_turn",
                                    "length",
                                    "max_tokens",
                                    "max_output_tokens",
                                    "tool_calls",
                                    "tool_use",
                                    "stop_sequence",
                                    "refusal",
                                    "content_filter",
                                ]
                                .contains(r)
                            })
                            .map(|r| json!(r))
                            .unwrap_or(Value::Null);
                        usage = numeric_usage(&r.body["usage"]);
                        if matches!(
                            finish.as_str(),
                            Some(
                                "length"
                                    | "max_tokens"
                                    | "max_output_tokens"
                                    | "content_filter"
                                    | "refusal"
                            )
                        ) {
                            code = "TRUNCATED_OUTPUT".into();
                            error = "数字输出未完整结束，本条不参与排名。".into();
                            text.clear();
                        } else if text.is_empty() {
                            code = "EMPTY_VISIBLE_OUTPUT".into();
                            error = "接口没有返回可见数字。".into();
                        } else if invalid_numeric_text(&text) {
                            code = "INVALID_SEQUENCE".into();
                            error = "回复含负数、小数或科学记数法，本条不参与排名。".into();
                            text.clear();
                        } else if features::parse_numbers(&text).len()
                            < features::minimum_numbers(*count) as usize
                        {
                            code = "INSUFFICIENT_NUMBERS".into();
                            error = "数字回复过短，没有足够有效整数。".into();
                        }
                    }
                }
            }
            if text.len() > 64 * 1024 {
                text.clear();
                code = "INVALID_SEQUENCE".into();
                error = "数字回复超过采样大小限制。".into();
            }
            let safe = redact(&text, &target.key);
            let duration_ms = began.elapsed().as_millis() as u64;
            let nums = features::parse_numbers(&safe);
            let minimum = features::minimum_numbers(*count);
            let accepted = nums.len() as u64 >= minimum;
            let min_value: Option<u32> = if accepted {
                features::requested_numbers(&nums, *count)
                    .iter()
                    .min()
                    .copied()
            } else {
                None
            };
            let anomaly = accepted && min_value.is_some_and(|v| v >= 200);
            let status = if accepted {
                if anomaly {
                    "anomaly"
                } else {
                    "ok"
                }
            } else if code.is_empty() || code == "INSUFFICIENT_NUMBERS" {
                "invalid"
            } else {
                "failed"
            };
            let detail = json!({
                "index": i, "lang": language_of(prompt), "prompt": prompt,
                "expectedCount": count, "status": status,
                "validNumbers": nums.len(), "minimumNumbers": minimum,
                "minimumValue": min_value, "durationMs": duration_ms,
                "reasonCode": code, "error": error, "httpStatus": http,
                "finishReason": finish,
            });
            on_event(json!({
                "type": "detect", "phase": "sample-done", "index": i,
                "sample": detail.clone(),
                "usage": usage, "attempts": attempts,
                "restriction": diagnostic, "firstRestriction": first_restriction,
                "condition": {"protocol": target.api.protocol(), "format": target.api.format(), "reasoningEffort": effort, "maxTokens": effective_max},
            }));
            details.push(detail);
            outputs.push(Output {
                text: safe,
                expected_count: *count,
            });
            let valid = details
                .iter()
                .filter(|s| matches!(s["status"].as_str(), Some("ok" | "anomaly")))
                .count();
            on_event(json!({
                "type": "detect", "phase": "progress",
                "completed": details.len(), "valid": valid,
            }));
            if interrupted {
                break;
            }
        }
    }
    let was_cancelled = cancelled.load(Ordering::SeqCst);
    let valid_count = details
        .iter()
        .filter(|s| matches!(s["status"].as_str(), Some("ok" | "anomaly")))
        .count();
    // 与既有归因相同：负数／小数／科学记数法回复清空后再评分。
    let prepared: Vec<Output> = outputs
        .iter()
        .map(|o| Output {
            text: if invalid_numeric_text(&o.text) {
                String::new()
            } else {
                o.text.clone()
            },
            expected_count: o.expected_count,
        })
        .collect();
    let analysis = if prepared.is_empty() {
        None
    } else {
        analysis::analyze_outputs(&prepared, data, false).ok()
    };
    let mut candidates: Vec<Value> = Vec::new();
    let mut state = "failed";
    let mut note = "没有足够的有效数字回复，无法给出候选模型。".to_string();
    if let Some(a) = &analysis {
        match a.decision {
            Decision::Scored => {
                state = "complete";
                note = "仅库内排名，库外模型与身份归因尚未独立验证。".into();
            }
            Decision::Partial => {
                state = if was_cancelled { "cancelled" } else { "partial" };
                note = format!("有效样本 {} / 3，仅显示排名，不计算置信度。", a.used_outputs);
            }
            Decision::NotModel => {
                if valid_count == 3 {
                    state = "not_model";
                    note = "数字序列形态异常，未生成排名。".into();
                } else {
                    state = if was_cancelled { "cancelled" } else { "partial" };
                    note = format!("有效样本 {} / 3，仅显示排名，不计算置信度。", a.used_outputs);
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
        if !a.results.is_empty() {
            let complete = state == "complete";
            candidates = a
                .results
                .iter()
                .map(|c| {
                    json!({
                        "modelId": c.model, "name": c.display_name,
                        "family": c.family, "familyName": c.family_name,
                        "rankScore": c.score,
                        "probability": if complete { c.probability } else { None },
                    })
                })
                .collect();
        }
    }
    json!({
        "schemaVersion": 1,
        "state": state,
        "validSamples": valid_count,
        "durationMs": started.elapsed().as_millis() as u64,
        "libraryCount": data.models.len(),
        "challengeVersion": challenge_version(),
        "samples": details,
        "candidates": candidates,
        "note": note,
        "reference": reference_json(Some(data)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn assets_are_pinned_and_corruption_rejected() {
        assert!(REFERENCE.is_ok());
        assert_eq!(REFERENCE.as_ref().as_ref().unwrap().models.len(), 81);
        let mut corrupt = BANK.to_vec();
        corrupt[100] ^= 1;
        assert!(verify_assets(&corrupt, TEMPLATES.as_bytes()).is_err());
    }
    #[test]
    fn invalid_numeric_tokens_do_not_turn_positive() {
        for t in ["-12, 3,4", "3.14,8", "2e3,20", "−7,20"] {
            assert!(invalid_numeric_text(t));
        }
        assert!(!invalid_numeric_text("[12, 355, 80]"));
    }
    #[test]
    fn challenges_are_three_independent_supported_shapes() {
        let c = challenges();
        assert_eq!(c.len(), 3);
        let mut counts = c.iter().map(|c| c.1).collect::<Vec<_>>();
        counts.sort();
        counts.dedup();
        assert_eq!(counts.len(), 3);
        assert!(counts.iter().all(|n| (292..=332).contains(n)));
        assert!(c.iter().all(|c| !c.0.contains("{count}")));
    }
    #[test]
    fn cancel_registry_is_scoped_and_cleans_up() {
        let run = register("cr120-test-cancel").unwrap();
        assert!(cancel("cr120-test-cancel"));
        assert!(run.flag.load(Ordering::SeqCst));
        assert!(register("cr120-test-cancel").is_err());
        drop(run);
        assert!(!cancel("cr120-test-cancel"));
    }
    #[test]
    fn reasoning_body_omits_unsupported_temperature() {
        let t = Target::new(
            "http://127.0.0.1".into(),
            ProbeApi::Chat,
            "placeholder".into(),
            vec![],
            Default::default(),
        );
        let b = sample_body(&t, "gpt-6.2-sol", "prompt", 300, true, Some("low"), None);
        assert!(b.get("temperature").is_none());
        assert!(b["max_completion_tokens"]
            .as_u64()
            .is_some_and(|n| n >= 900 && n < 8192));
        assert_eq!(b["reasoning_effort"], "low");
    }
    #[test]
    fn replay_keeps_research_unknown_and_partial_unprobabilistic() {
        let fixtures: Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        for f in fixtures.as_array().unwrap() {
            let outputs: Vec<Output> = serde_json::from_value(f["outputs"].clone()).unwrap();
            let full = analyze(f["model"].as_str().unwrap(), &outputs, vec![], true, false);
            assert_eq!(full["validSamples"], 3);
            assert_eq!(full["consistency"], "unknown");
            assert!(!full["candidates"].as_array().unwrap().is_empty());
            assert_eq!(
                full["candidates"][0]["modelId"].as_str(),
                Some(f["model"].as_str().unwrap())
            );
            let part = analyze("custom-alias", &outputs[..2], vec![], true, false);
            assert_eq!(part["executionState"], "partial");
            assert!(part["candidates"]
                .as_array()
                .unwrap()
                .iter()
                .all(|c| c["probability"].is_null()));
        }
    }

    fn loopback_server(
        responses: Vec<(u16, Value)>,
    ) -> (Target, std::thread::JoinHandle<Vec<Value>>) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        let join = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for (status, body) in responses {
                let deadline = Instant::now() + Duration::from_secs(8);
                let (mut socket, _) = loop {
                    match listener.accept() {
                        Ok(s) => break s,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            assert!(Instant::now() < deadline, "expected loopback request");
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        Err(e) => panic!("{e}"),
                    }
                };
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(8)))
                    .unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut size = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    if line.to_ascii_lowercase().starts_with("content-length:") {
                        size = line.split(':').nth(1).unwrap().trim().parse().unwrap();
                    }
                }
                let mut bytes = vec![0; size];
                reader.read_exact(&mut bytes).unwrap();
                requests.push(serde_json::from_slice(&bytes).unwrap());
                let body = body.to_string();
                write!(socket,"HTTP/1.1 {status} Response\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            }
            requests
        });
        (
            Target::new(
                format!("http://{address}/v1/chat/completions"),
                ProbeApi::Chat,
                "test-placeholder-secret".into(),
                vec![],
                Default::default(),
            ),
            join,
        )
    }

    #[test]
    fn real_http_three_samples_and_failure_reasons() {
        let (target, server) = loopback_server(vec![
            (
                400,
                json!({"error":{"message":"unsupported reasoning_effort test-placeholder-secret"}}),
            ),
            (
                200,
                json!({"choices":[{"message":{"content":""},"finish_reason":"stop"}]}),
            ),
            (
                200,
                json!({"choices":[{"message":{"content":"12, 80, 42"},"finish_reason":"length"}],"usage":{"completion_tokens":3,"private":"test-placeholder-secret"}}),
            ),
        ]);
        let (_, attr) = probe(
            &target,
            "gpt-6.2-sol",
            true,
            &AtomicBool::new(false),
            &|_, _| {},
        );
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests.iter().all(
            |r| r.get("temperature").is_none() && r["messages"].as_array().unwrap().len() == 1
        ));
        let samples = attr["samples"].as_array().unwrap();
        assert_eq!(samples[0]["reasonCode"], "UNSUPPORTED_PARAMETER");
        assert_eq!(samples[1]["reasonCode"], "EMPTY_VISIBLE_OUTPUT");
        assert_eq!(samples[2]["reasonCode"], "TRUNCATED_OUTPUT");
        assert_eq!(attr["validSamples"], 0);
        assert_eq!(attr["executionState"], "failed");
        assert!(!attr.to_string().contains("test-placeholder-secret"));
        assert!(!attr["note"].as_str().unwrap().contains("库外"));
    }

    /// CR-193：三题有效 → 库内全量候选 + 概率（合计 1），逐题给出状态与有效整数。
    #[test]
    fn detect_three_valid_answers_ranks_full_library_with_probabilities() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        let model = fixture[0]["model"].as_str().unwrap().to_string();
        let outputs = fixture[0]["outputs"].as_array().unwrap();
        let challenges: Vec<(String, u64)> = outputs
            .iter()
            .enumerate()
            .map(|(i, o)| (format!("挑战 {} 题面", i + 1), o["expected_count"].as_u64().unwrap()))
            .collect();
        let replies: Vec<(u16, Value)> = outputs
            .iter()
            .map(|o| {
                (
                    200,
                    json!({"choices":[{"message":{"content":o["text"]},"finish_reason":"stop"}]}),
                )
            })
            .collect();
        let (target, server) = loopback_server(replies);
        let events = std::sync::Mutex::new(Vec::<Value>::new());
        let report = detect(
            &target,
            &model,
            false,
            &AtomicBool::new(false),
            &challenges,
            &|ev| events.lock().unwrap().push(ev),
        );
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 3);
        assert!(requests.iter().all(|r| r["messages"].as_array().unwrap().len() == 1));
        assert_eq!(report["state"], "complete");
        assert_eq!(report["validSamples"], 3);
        assert_eq!(report["libraryCount"], 81);
        let samples = report["samples"].as_array().unwrap();
        assert_eq!(samples.len(), 3);
        assert!(samples
            .iter()
            .all(|s| s["status"] == "ok" && s["prompt"].as_str().is_some() && s["lang"].is_string()));
        let candidates = report["candidates"].as_array().unwrap();
        assert_eq!(candidates.len(), 81);
        assert_eq!(candidates[0]["modelId"].as_str(), Some(model.as_str()));
        assert!(candidates
            .iter()
            .all(|c| c["probability"].as_f64().is_some() && c["name"].is_string()));
        let sum: f64 = candidates
            .iter()
            .map(|c| c["probability"].as_f64().unwrap())
            .sum();
        assert!((sum - 1.0).abs() < 1e-6, "probabilities must sum to 1, got {sum}");
        let events = events.into_inner().unwrap();
        assert!(events
            .iter()
            .any(|e| e["phase"] == "sample-start" && e["index"] == 0));
        assert!(events
            .iter()
            .any(|e| e["phase"] == "sample-done" && e["sample"]["status"] == "ok"));
        assert!(events
            .iter()
            .any(|e| e["phase"] == "progress" && e["completed"] == 3 && e["valid"] == 3));
        assert!(!report.to_string().contains("test-placeholder-secret"));
    }

    #[test]
    fn detect_partial_only_ranks_without_probabilities() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        let outputs = fixture[0]["outputs"].as_array().unwrap();
        let challenges: Vec<(String, u64)> = outputs
            .iter()
            .map(|o| ("题面".to_string(), o["expected_count"].as_u64().unwrap()))
            .collect();
        let replies = vec![
            (
                200,
                json!({"choices":[{"message":{"content":outputs[0]["text"]},"finish_reason":"stop"}]}),
            ),
            (
                200,
                json!({"choices":[{"message":{"content":"12, 80, 42"},"finish_reason":"stop"}]}),
            ),
            (
                200,
                json!({"choices":[{"message":{"content":outputs[2]["text"]},"finish_reason":"length"}]}),
            ),
        ];
        let (target, server) = loopback_server(replies);
        let report = detect(
            &target,
            fixture[0]["model"].as_str().unwrap(),
            false,
            &AtomicBool::new(false),
            &challenges,
            &|_| {},
        );
        assert_eq!(server.join().unwrap().len(), 3);
        assert_eq!(report["state"], "partial");
        assert_eq!(report["validSamples"], 1);
        let samples = report["samples"].as_array().unwrap();
        assert_eq!(samples[0]["status"], "ok");
        assert_eq!(samples[1]["status"], "invalid");
        assert_eq!(samples[1]["reasonCode"], "INSUFFICIENT_NUMBERS");
        assert_eq!(samples[2]["status"], "failed");
        let candidates = report["candidates"].as_array().unwrap();
        assert_eq!(candidates.len(), 81);
        assert!(candidates.iter().all(|c| c["probability"].is_null()));
    }

    #[test]
    fn detect_sorted_replies_are_not_model_and_anomaly_is_flagged() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        let outputs = fixture[0]["outputs"].as_array().unwrap();
        let challenges: Vec<(String, u64)> = outputs
            .iter()
            .map(|o| ("题面".to_string(), o["expected_count"].as_u64().unwrap()))
            .collect();
        // 1..=N 排序序列 → 不像语言模型回答。
        let sorted: Vec<String> = (1..=200).map(|n| n.to_string()).collect();
        let sorted = sorted.join(", ");
        let replies = vec![
            (200, json!({"choices":[{"message":{"content":sorted},"finish_reason":"stop"}]})),
            (200, json!({"choices":[{"message":{"content":sorted},"finish_reason":"stop"}]})),
            (200, json!({"choices":[{"message":{"content":sorted},"finish_reason":"stop"}]})),
        ];
        let (target, server) = loopback_server(replies);
        let report = detect(
            &target,
            "gpt-6.2-sol",
            false,
            &AtomicBool::new(false),
            &challenges,
            &|_| {},
        );
        assert_eq!(server.join().unwrap().len(), 3);
        assert_eq!(report["validSamples"], 3);
        assert_eq!(report["state"], "not_model");
        assert!(report["candidates"].as_array().unwrap().is_empty());

        // 最小有效数字 ≥ 200 → 分布异常（单题状态与 minimumValue）。
        let high: Vec<String> = (0..210).map(|n| (200 + (n % 156)).to_string()).collect();
        let high = high.join(", ");
        let replies = vec![
            (200, json!({"choices":[{"message":{"content":high},"finish_reason":"stop"}]})),
            (200, json!({"choices":[{"message":{"content":high},"finish_reason":"stop"}]})),
            (200, json!({"choices":[{"message":{"content":high},"finish_reason":"stop"}]})),
        ];
        let (target, server) = loopback_server(replies);
        let report = detect(
            &target,
            "gpt-6.2-sol",
            false,
            &AtomicBool::new(false),
            &challenges,
            &|_| {},
        );
        let _ = server.join().unwrap();
        let samples = report["samples"].as_array().unwrap();
        assert!(samples.iter().all(|s| s["status"] == "anomaly"));
        assert!(samples
            .iter()
            .all(|s| s["minimumValue"].as_u64() == Some(200)));
    }

    #[test]
    fn stopping_after_first_response_prevents_later_http_requests() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        let text = fixture[0]["outputs"][0]["text"].as_str().unwrap();
        let (target, server) = loopback_server(vec![(
            200,
            json!({"choices":[{"message":{"content":text},"finish_reason":"stop"}]}),
        )]);
        let cancel = AtomicBool::new(false);
        let (_, attr) = probe(&target, "glm-5.3", false, &cancel, &|_, _| {
            cancel.store(true, Ordering::SeqCst)
        });
        assert_eq!(server.join().unwrap().len(), 1);
        assert_eq!(attr["executionState"], "cancelled");
        assert_eq!(attr["samples"].as_array().unwrap().len(), 1);
        assert_eq!(attr["consistency"], "unknown");
    }

    #[test]
    fn anthropic_three_visible_samples_use_messages_and_keep_usage_numeric() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/cr120-reference-replay.json"
        ))
        .unwrap();
        let replies=fixture[1]["outputs"].as_array().unwrap().iter().map(|o|(200,json!({"content":[{"type":"text","text":o["text"]}],"stop_reason":"end_turn","usage":{"input_tokens":50,"output_tokens":700,"private":"test-placeholder-secret"}}))).collect();
        let (mut target, server) = loopback_server(replies);
        target.url = ProbeApi::Messages.endpoint(&target.url).unwrap();
        target.api = ProbeApi::Messages;
        let (_, attr) = probe(
            &target,
            "claude-sonnet-5",
            false,
            &AtomicBool::new(false),
            &|_, _| {},
        );
        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 3);
        assert_eq!(attr["validSamples"], 3);
        assert_eq!(attr["consistency"], "unknown");
        assert!(requests
            .iter()
            .zip(attr["samples"].as_array().unwrap())
            .all(|(r, sample)| {
                r.get("temperature").is_none()
                    && r.get("system").is_none()
                    && r["max_tokens"] == sample["condition"]["maxTokens"]
                    && r["max_tokens"].as_u64().is_some_and(|n| n < 8192)
            }));
        assert!(attr["samples"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["usage"]["private"].is_null() && s["finishReason"] == "end_turn"));
    }
}
