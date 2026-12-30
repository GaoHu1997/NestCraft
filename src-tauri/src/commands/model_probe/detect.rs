//! CR-193：模型检测＝三道整数挑战取样 + 指纹库候选概率排序。
//!
//! 与 CR-058 的 20 针探针分离：不使用评分／等级／真伪／渠道，也不展示客户端身份。
//! 题目由 [`model_detect_challenges`] 在进入页面时生成，前端「换一组提示词」重新生成，
//! [`model_detect_run`] 只按传入的三道题目取样并比对内置指纹库。
//! CR-226：历史记录落库到 `model_detect_history`（仅保留最近 20 条；单题重试更新同一条），
//! 提供 `model_detect_history_list` / `model_detect_history_get` 供界面只读回看；不记录密钥、
//! 请求头值或原始响应正文。旧 20 针探针与旧历史表 `model_probe_history` 保留、不展示。

use super::{fingerprint, lmfpd_detect, probe_selection, Target};
use crate::db;
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

const MAX_PROMPT_BYTES: usize = 4096;
/// CR-226：历史记录只保留最近 20 条（DB-CR226）。
const HISTORY_KEEP: usize = 20;
const HISTORY_DEFAULT_LIMIT: i64 = 20;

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

/// 进入检测页即生成三道官方挑战（语言、要求数量与措辞随机）。
#[tauri::command]
pub fn model_detect_challenges() -> Result<Value, String> {
    let items = lmfpd_detect::challenges()?;
    Ok(json!({
        "version": lmfpd_detect::challenge_version(),
        "challenges": items,
    }))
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
    let history_id = history_id_for_run(&run_key);
    let ticket = fingerprint::register(&run_key)?;
    let report = tauri::async_runtime::spawn_blocking(move || {
        let send = |payload: Value| {
            let _ = channel.send(payload);
        };
        send(json!({ "type": "detect", "phase": "start" }));
        let pieces =
            lmfpd_detect::detect_capture(&target, &model_id, &ticket.flag, &prompts, &send)?;
        // CR-201：缓存本次 run 的原始输出与逐题样本，供单题重试只重发被点击的那一道题。
        lmfpd_detect::remember_detect(
            &run_key,
            &provider_id,
            &model_id,
            &prompts,
            pieces.outputs,
            pieces.samples,
            pieces.duration_ms,
        );
        Ok::<Value, String>(finish_report(
            pieces.report,
            provider_id,
            provider_name,
            model_id,
            model_display,
            protocol,
        ))
    })
    .await
    .map_err(|_| "检测任务异常".to_string())??;
    if let Err(error) = store_history(&report, &history_id, false) {
        eprintln!("模型检测历史写入失败：{error}");
    }
    Ok(report)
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
    let history_id = history_id_for_run(&run_id);
    let ticket = fingerprint::register(&run_id)?;
    let report = tauri::async_runtime::spawn_blocking(move || {
        let send = |payload: Value| {
            let _ = channel.send(payload);
        };
        let report = lmfpd_detect::retry_detect(
            &run_id,
            &provider_id,
            &model_id,
            idx,
            &prompt,
            count,
            &target,
            &ticket.flag,
            &send,
        )?;
        Ok::<Value, String>(finish_report(
            report,
            provider_id,
            provider_name,
            model_id,
            model_display,
            protocol,
        ))
    })
    .await
    .map_err(|_| "检测任务异常".to_string())??;
    if let Err(error) = store_history(&report, &history_id, true) {
        eprintln!("模型检测历史更新失败：{error}");
    }
    Ok(report)
}

/// CR-226：一次检测（runId）对应一条历史记录；单题重试复用同一 runId，更新同一条记录。
fn history_id_for_run(run_key: &str) -> String {
    format!("mdt_{run_key}")
}

/// 组装报告并写入历史（`update=true` 更新同一次检测记录；保留最近 20 条）。
/// 失败时由调用方只记录日志，不阻断检测结果返回；错误不含报告正文与密钥。
fn store_history(report: &Value, history_id: &str, update: bool) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    store_history_conn(conn, report, history_id, update)
}

fn store_history_conn(
    conn: &Connection,
    report: &Value,
    history_id: &str,
    update: bool,
) -> Result<(), String> {
    let created_at = report["createdAt"].as_i64().unwrap_or_else(now_ms);
    let provider_id = report["providerId"].as_str().unwrap_or("");
    let provider_name = report["providerName"].as_str().unwrap_or("");
    let model_id = report["modelId"].as_str().unwrap_or("");
    let model_display = report["modelDisplayName"].as_str().unwrap_or("");
    let protocol = report["protocol"].as_str().unwrap_or("");
    let state = report["state"].as_str().unwrap_or("failed");
    let valid_samples = report["validSamples"].as_i64().unwrap_or(0);
    let duration_ms = report["durationMs"].as_i64().unwrap_or(0);
    let top = report["candidates"]
        .as_array()
        .and_then(|list| list.first());
    let top_name = top.and_then(|c| c["name"].as_str()).unwrap_or("");
    let top_probability = top.and_then(|c| c["probability"].as_f64());
    let mut full = report.clone();
    if let Some(obj) = full.as_object_mut() {
        obj.insert("historyId".to_string(), json!(history_id));
    }
    let result_json = serde_json::to_string(&full).map_err(|e| e.to_string())?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if update {
        let updated = tx
            .execute(
                "UPDATE model_detect_history SET providerId=?2, providerName=?3, modelId=?4, modelDisplayName=?5, protocol=?6, state=?7, topName=?8, topProbability=?9, validSamples=?10, durationMs=?11, resultJson=?12 WHERE id=?1",
                params![
                    history_id,
                    provider_id,
                    provider_name,
                    model_id,
                    model_display,
                    protocol,
                    state,
                    top_name,
                    top_probability,
                    valid_samples,
                    duration_ms,
                    result_json.as_str(),
                ],
            )
            .map_err(|e| e.to_string())?;
        if updated == 0 {
            tx.execute(
                "INSERT INTO model_detect_history (id, providerId, providerName, modelId, modelDisplayName, protocol, state, topName, topProbability, validSamples, durationMs, resultJson, createdAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
                params![
                    history_id,
                    provider_id,
                    provider_name,
                    model_id,
                    model_display,
                    protocol,
                    state,
                    top_name,
                    top_probability,
                    valid_samples,
                    duration_ms,
                    result_json.as_str(),
                    created_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
    } else {
        tx.execute(
            "INSERT INTO model_detect_history (id, providerId, providerName, modelId, modelDisplayName, protocol, state, topName, topProbability, validSamples, durationMs, resultJson, createdAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) ON CONFLICT(id) DO UPDATE SET providerId=excluded.providerId, providerName=excluded.providerName, modelId=excluded.modelId, modelDisplayName=excluded.modelDisplayName, protocol=excluded.protocol, state=excluded.state, topName=excluded.topName, topProbability=excluded.topProbability, validSamples=excluded.validSamples, durationMs=excluded.durationMs, resultJson=excluded.resultJson",
            params![
                history_id,
                provider_id,
                provider_name,
                model_id,
                model_display,
                protocol,
                state,
                top_name,
                top_probability,
                valid_samples,
                duration_ms,
                result_json.as_str(),
                created_at,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "DELETE FROM model_detect_history WHERE id NOT IN (SELECT id FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT ?1)",
        params![HISTORY_KEEP as i64],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn history_list_conn(conn: &Connection, limit: i64) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, providerId, providerName, modelId, modelDisplayName, state, topName, topProbability, validSamples, durationMs, createdAt
             FROM model_detect_history ORDER BY createdAt DESC, rowid DESC LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![limit], |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?,
                "providerId": r.get::<_, String>(1)?,
                "providerName": r.get::<_, String>(2)?,
                "modelId": r.get::<_, String>(3)?,
                "modelDisplayName": r.get::<_, String>(4)?,
                "state": r.get::<_, String>(5)?,
                "topName": r.get::<_, String>(6)?,
                "topProbability": r.get::<_, Option<f64>>(7)?,
                "validSamples": r.get::<_, i64>(8)?,
                "durationMs": r.get::<_, i64>(9)?,
                "createdAt": r.get::<_, i64>(10)?,
            }))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

fn history_get_conn(conn: &Connection, id: &str) -> Result<Value, String> {
    let row = conn
        .query_row(
            "SELECT id, createdAt, resultJson FROM model_detect_history WHERE id = ?1",
            params![id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((id, created_at, result_json)) = row else {
        return Err("检测记录不存在或已被清理".into());
    };
    let report: Value =
        serde_json::from_str(&result_json).map_err(|_| "检测记录内容无法读取".to_string())?;
    if !report.is_object() {
        return Err("检测记录内容无法读取".into());
    }
    Ok(json!({ "id": id, "createdAt": created_at, "report": report }))
}

/// CR-226：历史记录列表（摘要，时间倒序；默认最近 20 条，最多 20 条）。
#[tauri::command]
pub fn model_detect_history_list(limit: Option<i64>) -> Result<Vec<Value>, String> {
    let limit = limit
        .unwrap_or(HISTORY_DEFAULT_LIMIT)
        .clamp(1, HISTORY_KEEP as i64);
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    history_list_conn(conn, limit)
}

/// CR-226：读取一条历史记录的完整报告用于界面只读回显。
#[tauri::command]
pub fn model_detect_history_get(id: String) -> Result<Value, String> {
    if id.trim().is_empty() {
        return Err("检测记录不存在".into());
    }
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    history_get_conn(conn, &id)
}

/// CR-226：重新匹配——只用本次检测已取到的样本重新比对指纹库，不重新发送挑战。
#[tauri::command]
pub fn model_detect_match(
    provider_id: String,
    model_id: String,
    run_id: String,
    provider_name: String,
    model_display: String,
    protocol: String,
) -> Result<Value, String> {
    let report = lmfpd_detect::rematch_detect(&run_id, &provider_id, &model_id)?;
    let full = finish_report(
        report,
        provider_id,
        provider_name,
        model_id,
        model_display,
        protocol,
    );
    if let Err(error) = store_history(&full, &history_id_for_run(&run_id), true) {
        eprintln!("模型检测历史更新失败：{error}");
    }
    Ok(full)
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

    fn history_report(created_at: i64, top_name: &str, state: &str) -> Value {
        json!({
            "type": "report",
            "schemaVersion": 1,
            "providerId": "prv-1",
            "providerName": "OpenAI 官方",
            "modelId": "gpt-6.2-sol",
            "modelDisplayName": "GPT-6.2 Sol",
            "protocol": "openai",
            "state": state,
            "validSamples": 3,
            "durationMs": 26400,
            "libraryCount": 89,
            "challengeVersion": "v1",
            "samples": [],
            "candidates": [
                { "modelId": "m1", "name": top_name, "family": "GPT", "familyName": "GPT", "rankScore": 1.0, "probability": 0.86 }
            ],
            "note": "",
            "reference": Value::Null,
            "createdAt": created_at,
        })
    }

    #[test]
    fn history_store_keeps_latest_twenty_and_updates_same_run() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate_cr226_model_detect_history(&conn).unwrap();
        for i in 1..=22i64 {
            let id = history_id_for_run(&format!("run-{i}"));
            let report = history_report(i, &format!("cand-{i}"), "complete");
            store_history_conn(&conn, &report, &id, false).unwrap();
        }
        let rows = history_list_conn(&conn, 20).unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows[0]["id"], "mdt_run-22");
        assert_eq!(rows[0]["topName"], "cand-22");
        assert_eq!(rows[19]["id"], "mdt_run-3");
        assert!(rows
            .iter()
            .all(|r| r["id"] != "mdt_run-1" && r["id"] != "mdt_run-2"));

        // 单题重试更新同一条记录：不新增、保留首次 createdAt、窗口仍为 20 条。
        let mut updated = history_report(999, "cand-22-retry", "partial");
        let id22 = history_id_for_run("run-22");
        store_history_conn(&conn, &updated, &id22, true).unwrap();
        let rows = history_list_conn(&conn, 20).unwrap();
        assert_eq!(rows.len(), 20);
        assert_eq!(rows[0]["id"], "mdt_run-22");
        assert_eq!(rows[0]["state"], "partial");
        assert_eq!(rows[0]["topName"], "cand-22-retry");
        assert_eq!(rows[0]["createdAt"], 22);
        assert_eq!(rows[19]["id"], "mdt_run-3");

        // update=true 且原行不存在时插入，并剪枝最旧。
        updated["state"] = json!("complete");
        let missing = history_id_for_run("run-404");
        store_history_conn(&conn, &updated, &missing, true).unwrap();
        let got = history_get_conn(&conn, &missing).unwrap();
        assert_eq!(got["id"], "mdt_run-404");
        assert_eq!(got["report"]["historyId"], "mdt_run-404");

        // 读取命中：含 historyId 且不含密钥类字段。
        let first = history_get_conn(&conn, &id22).unwrap();
        assert_eq!(first["id"], "mdt_run-22");
        assert_eq!(first["createdAt"], 22);
        assert_eq!(first["report"]["candidates"][0]["name"], "cand-22-retry");
        assert!(first["report"].get("apiKey").is_none());
        assert!(history_get_conn(&conn, "mdt_missing").is_err());
        assert_eq!(history_list_conn(&conn, 5).unwrap().len(), 5);
    }

    #[test]
    fn history_get_rejects_corrupt_report_and_empty_id() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate_cr226_model_detect_history(&conn).unwrap();
        conn.execute(
            "INSERT INTO model_detect_history (id, providerId, providerName, modelId, modelDisplayName, protocol, state, topName, topProbability, validSamples, durationMs, resultJson, createdAt) VALUES ('bad', 'p', 'P', 'm', 'M', 'openai', 'complete', '', NULL, 0, 0, 'not-json', 1)",
            [],
        )
        .unwrap();
        assert_eq!(
            history_get_conn(&conn, "bad").unwrap_err(),
            "检测记录内容无法读取"
        );
        assert!(model_detect_history_get("   ".to_string()).is_err());
    }
}
