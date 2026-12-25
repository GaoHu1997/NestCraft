//! CR-193：模型检测＝三道整数挑战取样 + 指纹库候选概率排序。
//!
//! 与 CR-058 的 20 针探针分离：不使用评分／等级／真伪／渠道，也不展示客户端身份。
//! 题目由 [`model_detect_challenges`] 在进入页面时生成，前端「换一组提示词」重新生成，
//! [`model_detect_run`] 只按传入的三道题目取样并比对内置指纹库（81 个库内身份）。
//! 不写检测历史；旧 20 针探针与旧历史表保留、不展示。

use super::{fingerprint, is_reasoning_model, probe_selection, Target};
use crate::db;
use crate::models::new_id;
use serde::Deserialize;
use serde_json::{json, Value};

const MAX_PROMPT_BYTES: usize = 4096;

#[derive(Debug, Deserialize)]
pub struct DetectChallengeArg {
    pub prompt: String,
    pub count: u64,
}

/// 校验前端回传的三道题目：恰好三道、题目非空、数量 80..=1000。
fn validate_challenges(list: &[DetectChallengeArg]) -> Result<Vec<(String, u64)>, String> {
    if list.len() != 3 {
        return Err("需要恰好三道挑战，请换一组提示词后重试。".into());
    }
    let mut out = Vec::with_capacity(3);
    for item in list {
        if item.prompt.trim().is_empty() || item.prompt.len() > MAX_PROMPT_BYTES {
            return Err("挑战题目无效，请换一组提示词后重试。".into());
        }
        if !(80..=1000).contains(&item.count) {
            return Err("挑战要求数量无效，请换一组提示词后重试。".into());
        }
        out.push((item.prompt.clone(), item.count));
    }
    Ok(out)
}

/// 校验单题重试下标：只接受 0..=2。
fn validate_retry_index(index: i64) -> Result<usize, String> {
    if (0..=2).contains(&index) {
        Ok(index as usize)
    } else {
        Err("重试题号无效，请重新开始检测。".into())
    }
}

/// 校验单题重试请求携带的题目：非空且不超过 4096 字节，要求数量 80..=1000。
fn validate_retry_challenge(item: &DetectChallengeArg) -> Result<(String, u64), String> {
    if item.prompt.trim().is_empty() || item.prompt.len() > MAX_PROMPT_BYTES {
        return Err("重试题目无效，请重新开始检测。".into());
    }
    if !(80..=1000).contains(&item.count) {
        return Err("重试要求数量无效，请重新开始检测。".into());
    }
    Ok((item.prompt.clone(), item.count))
}

/// 进入检测页即生成三道独立挑战（语言、要求数量与措辞随机）。
#[tauri::command]
pub fn model_detect_challenges() -> Value {
    let items: Vec<Value> = fingerprint::challenges()
        .into_iter()
        .enumerate()
        .map(|(index, (prompt, count))| {
            json!({
                "index": index,
                "lang": fingerprint::language_of(&prompt),
                "prompt": prompt,
                "count": count,
            })
        })
        .collect();
    json!({
        "version": fingerprint::challenge_version(),
        "challenges": items,
    })
}

#[tauri::command]
pub fn model_detect_cancel(run_id: String) -> bool {
    fingerprint::cancel(&run_id)
}

#[tauri::command]
pub async fn model_detect_run(
    app: tauri::AppHandle,
    provider_id: String,
    model_id: String,
    run_id: Option<String>,
    challenges: Vec<DetectChallengeArg>,
    channel: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let prompts = validate_challenges(&challenges)?;
    let selection = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        probe_selection(conn, &provider_id, &model_id)?
    };
    let key = crate::commands::providers::secrets_read(&app)?
        .remove(&selection.secret_ref)
        .filter(|secret| !secret.trim().is_empty())
        .ok_or("所选模型的匹配密钥不可读取或为空")?;
    if key.contains(['\r', '\n']) {
        return Err("密钥含无效字符".into());
    }
    let protocol = selection.api.protocol().to_string();
    let provider_name = selection.provider_name;
    let model_display = selection.model_display;
    let target = Target::new(
        selection.url,
        selection.api,
        key,
        selection.extra_headers,
        selection.limits,
    );
    let run_key = run_id.unwrap_or_else(|| new_id("detect"));
    let ticket = fingerprint::register(&run_key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let send = |payload: Value| {
            let _ = channel.send(payload);
        };
        send(json!({ "type": "detect", "phase": "start" }));
        let pieces = fingerprint::detect_capture(
            &target,
            &model_id,
            is_reasoning_model(&model_id),
            &ticket.flag,
            &prompts,
            &send,
        );
        // CR-201：缓存本次 run 的原始输出与逐题样本，供单题重试只重发被点击的那一道题。
        fingerprint::remember_detect(
            &run_key,
            &provider_id,
            &model_id,
            &prompts,
            pieces.outputs,
            pieces.samples,
            pieces.duration_ms,
        );
        Ok(finish_report(
            pieces.report,
            provider_id,
            provider_name,
            model_id,
            model_display,
            protocol,
        ))
    })
    .await
    .map_err(|_| "检测任务异常".to_string())?
}

/// CR-201：单题重试——只请求指定下标的挑战，另外两题复用缓存样本并重算完整报告。
#[tauri::command]
pub async fn model_detect_retry(
    app: tauri::AppHandle,
    provider_id: String,
    model_id: String,
    run_id: String,
    index: i64,
    challenge: DetectChallengeArg,
    channel: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let idx = validate_retry_index(index)?;
    let (prompt, count) = validate_retry_challenge(&challenge)?;
    let selection = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        probe_selection(conn, &provider_id, &model_id)?
    };
    let key = crate::commands::providers::secrets_read(&app)?
        .remove(&selection.secret_ref)
        .filter(|secret| !secret.trim().is_empty())
        .ok_or("所选模型的匹配密钥不可读取或为空")?;
    if key.contains(['\r', '\n']) {
        return Err("密钥含无效字符".into());
    }
    let protocol = selection.api.protocol().to_string();
    let provider_name = selection.provider_name;
    let model_display = selection.model_display;
    let target = Target::new(
        selection.url,
        selection.api,
        key,
        selection.extra_headers,
        selection.limits,
    );
    let ticket = fingerprint::register(&run_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let send = |payload: Value| {
            let _ = channel.send(payload);
        };
        let report = fingerprint::retry_detect(
            &run_id,
            &provider_id,
            &model_id,
            idx,
            &prompt,
            count,
            &target,
            is_reasoning_model(&model_id),
            &ticket.flag,
            &send,
        )?;
        Ok(finish_report(
            report,
            provider_id,
            provider_name,
            model_id,
            model_display,
            protocol,
        ))
    })
    .await
    .map_err(|_| "检测任务异常".to_string())?
}

/// 组装最终报告（不写数据库、不记录密钥，仅供本次界面展示）。
fn finish_report(
    report: Value,
    provider_id: String,
    provider_name: String,
    model_id: String,
    model_display: String,
    protocol: String,
) -> Value {
    json!({
        "type": "report",
        "schemaVersion": 1,
        "providerId": provider_id,
        "providerName": provider_name,
        "modelId": model_id,
        "modelDisplayName": model_display,
        "protocol": protocol,
        "state": report["state"],
        "validSamples": report["validSamples"],
        "durationMs": report["durationMs"],
        "libraryCount": report["libraryCount"],
        "challengeVersion": report["challengeVersion"],
        "samples": report["samples"],
        "candidates": report["candidates"],
        "note": report["note"],
        "reference": report["reference"],
        "createdAt": crate::models::now_ms(),
    })
}


#[cfg(test)]
mod tests {
    use super::*;

    fn arg(prompt: &str, count: u64) -> DetectChallengeArg {
        DetectChallengeArg {
            prompt: prompt.into(),
            count,
        }
    }

    #[test]
    fn challenges_must_be_exactly_three_with_valid_shape() {
        assert!(validate_challenges(&[arg("a", 300), arg("b", 301), arg("c", 302)]).is_ok());
        assert!(validate_challenges(&[arg("a", 300), arg("b", 301)]).is_err());
        assert!(validate_challenges(&[arg("a", 300), arg("b", 301), arg(" ", 302)]).is_err());
        assert!(validate_challenges(&[arg("a", 300), arg("b", 301), arg("c", 79)]).is_err());
        assert!(validate_challenges(&[arg("a", 300), arg("b", 301), arg("c", 1001)]).is_err());
        let huge = "x".repeat(MAX_PROMPT_BYTES + 1);
        assert!(validate_challenges(&[arg(&huge, 300), arg("b", 301), arg("c", 302)]).is_err());
    }

    #[test]
    fn retry_index_and_single_challenge_validation_rejects_out_of_range() {
        assert_eq!(validate_retry_index(0).unwrap(), 0);
        assert_eq!(validate_retry_index(2).unwrap(), 2);
        assert!(validate_retry_index(-1).is_err());
        assert!(validate_retry_index(3).is_err());
        assert_eq!(
            validate_retry_challenge(&arg("题目", 300)).unwrap(),
            ("题目".to_string(), 300)
        );
        assert!(validate_retry_challenge(&arg(" ", 300)).is_err());
        assert!(validate_retry_challenge(&arg("", 300)).is_err());
        let huge = "x".repeat(MAX_PROMPT_BYTES + 1);
        assert!(validate_retry_challenge(&arg(&huge, 300)).is_err());
        assert!(validate_retry_challenge(&arg("题目", 79)).is_err());
        assert!(validate_retry_challenge(&arg("题目", 1001)).is_err());
        assert!(validate_retry_challenge(&arg("题目", 80)).is_ok());
        assert!(validate_retry_challenge(&arg("题目", 1000)).is_ok());
        // 4096 字节按 UTF-8 字节数校验。
        assert!(validate_retry_challenge(&arg(&"题".repeat(1366), 300)).is_err());
        assert!(validate_retry_challenge(&arg(&"题".repeat(1365), 300)).is_ok());
    }
}
