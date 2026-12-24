//! CR-193：模型检测＝三道整数挑战取样 + 指纹库候选概率排序。
//!
//! 与 CR-058 的 20 针探针分离：不使用评分／等级／真伪／渠道，也不展示客户端身份。
//! 题目由 [`model_detect_challenges`] 在进入页面时生成，前端「换一组提示词」重新生成，
//! [`model_detect_run`] 只按传入的三道题目取样并比对内置指纹库（81 个库内身份）。
//! 历史写入独立表 `model_detect_history`（保留最近 10 条），旧 20 针历史不删除、不展示。

use super::{fingerprint, is_reasoning_model, probe_selection, Target};
use crate::db;
use crate::models::{new_id, now_ms};
use serde::Deserialize;
use serde_json::{json, Value};

const HISTORY_KEEP: usize = 10;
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
    let ticket = fingerprint::register(&run_id.unwrap_or_else(|| new_id("detect")))?;
    tauri::async_runtime::spawn_blocking(move || {
        let send = |payload: Value| {
            let _ = channel.send(payload);
        };
        send(json!({ "type": "detect", "phase": "start" }));
        let report = fingerprint::detect(
            &target,
            &model_id,
            is_reasoning_model(&model_id),
            &ticket.flag,
            &prompts,
            &send,
        );
        store_report(
            report,
            provider_id,
            provider_name,
            model_id,
            model_display,
            protocol,
        )
    })
    .await
    .map_err(|_| "检测任务异常".to_string())?
}

/// 组装最终报告并写入 `model_detect_history`（保留最近 10 条，不记录密钥）。
fn store_report(
    report: Value,
    provider_id: String,
    provider_name: String,
    model_id: String,
    model_display: String,
    protocol: String,
) -> Result<Value, String> {
    let history_id = new_id("mdt");
    let created_at = now_ms();
    let state = report["state"].as_str().unwrap_or("failed").to_string();
    let valid_samples = report["validSamples"].as_i64().unwrap_or(0);
    let duration_ms = report["durationMs"].as_i64().unwrap_or(0);
    let top = report["candidates"]
        .as_array()
        .and_then(|list| list.first())
        .cloned()
        .unwrap_or(Value::Null);
    let top_name = top["name"].as_str().unwrap_or("").to_string();
    let top_probability = top["probability"].as_f64();
    let full = json!({
        "type": "report",
        "schemaVersion": 1,
        "historyId": history_id,
        "providerId": provider_id,
        "providerName": provider_name,
        "modelId": model_id,
        "modelDisplayName": model_display,
        "protocol": protocol,
        "state": state,
        "validSamples": valid_samples,
        "durationMs": duration_ms,
        "libraryCount": report["libraryCount"],
        "challengeVersion": report["challengeVersion"],
        "samples": report["samples"],
        "candidates": report["candidates"],
        "note": report["note"],
        "reference": report["reference"],
        "createdAt": created_at,
    });
    let result_json = serde_json::to_string(&full).map_err(|e| e.to_string())?;
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        conn.execute(
            "INSERT INTO model_detect_history (id, providerId, providerName, modelId, modelDisplayName, protocol, state, topName, topProbability, validSamples, durationMs, resultJson, createdAt)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            rusqlite::params![
                history_id,
                full["providerId"].as_str().unwrap_or_default(),
                full["providerName"].as_str().unwrap_or_default(),
                full["modelId"].as_str().unwrap_or_default(),
                full["modelDisplayName"].as_str().unwrap_or_default(),
                full["protocol"].as_str().unwrap_or_default(),
                full["state"].as_str().unwrap_or_default(),
                top_name,
                top_probability,
                valid_samples,
                duration_ms,
                result_json,
                created_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM model_detect_history WHERE id NOT IN (SELECT id FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT ?1)",
            rusqlite::params![HISTORY_KEEP as i64],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(full)
}

/// 只读取新格式检测历史（最近 10 条）；旧 20 针历史保留在 `model_probe_history`，不在此展示。
#[tauri::command]
pub fn model_detect_history_list() -> Result<Vec<Value>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut stmt = conn
        .prepare(
            "SELECT id, providerName, modelId, modelDisplayName, state, topName, topProbability, validSamples, createdAt, resultJson
             FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT 10",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let result_json: String = r.get(9)?;
            let report: Value = serde_json::from_str(&result_json).unwrap_or(Value::Null);
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "providerName": r.get::<_, String>(1)?,
                "modelId": r.get::<_, String>(2)?,
                "modelDisplayName": r.get::<_, String>(3)?,
                "state": r.get::<_, String>(4)?,
                "topName": r.get::<_, String>(5)?,
                "topProbability": r.get::<_, Option<f64>>(6)?,
                "validSamples": r.get::<_, i64>(7)?,
                "createdAt": r.get::<_, i64>(8)?,
                "report": report,
            }))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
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
}
