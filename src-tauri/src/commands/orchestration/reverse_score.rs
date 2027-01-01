//! CR-208 / FEAT-005 / STORY-142 AC-41～45：逆向特性评分台账与来源台账。
//!
//! 设计单源：docs/DB/DB-CR208-逆向特性评分台账数据设计.md、
//! docs/LLD/LLD-CR208-逆向特性评分节点与需求树评分标记实现方案.md §2.2。
//! 台账是逆向运行事实，独立于需求 Markdown 与 `requirement_index`，不从需求文档重建；
//! CR-221：来源与评分台账支持史诗／特性／用户故事（`EPIC-…`／`FEAT-…`／`STORY-…`）；历史遗留不回溯。
use super::{store, with_conn};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// 来源台账当前唯一允许的来源类型（DB-CR208 §1）。
pub(crate) const ORIGIN_AI_REVERSE: &str = "ai-reverse";
/// 历史评分列表最多返回条数（按 createdAt/id 倒序）。
pub const SCORE_HISTORY_LIMIT: i64 = 20;
/// 总分权重（十分之一粒度，避免浮点误差）：0.4 × 可证性 + 0.3 × 覆盖 + 0.3 × 语义。
/// 权重集中定义于此；FEAT-031 节点侧直接复用 [`compose_total`]。
pub const SCORE_WEIGHT_EVIDENCE_TENTHS: i64 = 4;
pub const SCORE_WEIGHT_COVERAGE_TENTHS: i64 = 3;
pub const SCORE_WEIGHT_SEMANTICS_TENTHS: i64 = 3;
pub const SCORE_WEIGHT_TOTAL_TENTHS: i64 = 10;
/// 分档阈值（PRD-CR208 §3 / UI-CR208-v1）：高 80–100、中 60–79、低 0–59。
pub const SCORE_BAND_HIGH_MIN: i64 = 80;
pub const SCORE_BAND_MID_MIN: i64 = 60;
/// failed 行允许的失败分类（DB-CR208 §2 failureCategory）。
pub const FAILURE_CATEGORIES: [&str; 4] = ["timeout", "invalid_output", "model_error", "budget"];

/// 幂等建表；由 `db.rs::migrate` 调用，同时各读写入口自检（测试/旧连接不依赖迁移代数）。
pub(crate) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS requirement_reverse_origin (
            projectId TEXT NOT NULL,
            entityId TEXT NOT NULL,
            origin TEXT NOT NULL CHECK (origin IN ('ai-reverse')),
            firstRunId TEXT NOT NULL,
            firstWrittenAt TEXT NOT NULL,
            lastRunId TEXT NOT NULL,
            lastWrittenAt TEXT NOT NULL,
            lastWriteAction TEXT NOT NULL CHECK (lastWriteAction IN ('create','update')),
            docHashAtWrite TEXT NOT NULL,
            createdAt TEXT NOT NULL,
            PRIMARY KEY (projectId, entityId)
        );
        CREATE TABLE IF NOT EXISTS requirement_reverse_score (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            projectId TEXT NOT NULL,
            entityId TEXT NOT NULL,
            runId TEXT NOT NULL,
            nodeRunId TEXT NOT NULL,
            documentHash TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('scored','failed')),
            score INTEGER CHECK (score IS NULL OR score BETWEEN 0 AND 100),
            evidenceScore INTEGER CHECK (evidenceScore IS NULL OR evidenceScore BETWEEN 0 AND 100),
            coverageScore INTEGER CHECK (coverageScore IS NULL OR coverageScore BETWEEN 0 AND 100),
            semanticsScore INTEGER CHECK (semanticsScore IS NULL OR semanticsScore BETWEEN 0 AND 100),
            scorerProvider TEXT,
            scorerModel TEXT,
            promptVersion TEXT,
            failureCategory TEXT,
            createdAt TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reqrevscore_latest
            ON requirement_reverse_score(projectId, entityId, createdAt DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_reqrevscore_run
            ON requirement_reverse_score(runId);
        "#,
    )
    .map_err(|e| e.to_string())
}

/// ISO8601（UTC，固定毫秒）时间戳；固定宽度便于 `createdAt DESC` 文本排序。
fn iso_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn valid_requirement_id(entity_id: &str) -> bool {
    (entity_id.starts_with("EPIC-")
        || entity_id.starts_with("FEAT-")
        || entity_id.starts_with("STORY-"))
        && entity_id.len() <= 120
        && entity_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn clean_required(field: &str, value: &str, max: usize) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > max || trimmed.contains('\0') {
        return Err(format!(
            "reverse_score_invalid：{field} 不能为空、不能包含非法字符且不超过 {max} 字节"
        ));
    }
    Ok(trimmed.to_owned())
}

fn clean_optional(field: &str, value: Option<&str>, max: usize) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > max || trimmed.contains('\0') {
        return Err(format!(
            "reverse_score_invalid：{field} 超过 {max} 字节或包含非法字符"
        ));
    }
    Ok(Some(trimmed.to_owned()))
}

/// 宿主确定性合成总分：`round(0.4×可证性 + 0.3×覆盖 + 0.3×语义)`。
/// 以十分之一整数运算并采用四舍五入（half-up），结果必为 0–100 整数。
pub fn compose_total(
    evidence_score: i64,
    coverage_score: i64,
    semantics_score: i64,
) -> Result<i64, String> {
    for (field, value) in [
        ("evidenceScore", evidence_score),
        ("coverageScore", coverage_score),
        ("semanticsScore", semantics_score),
    ] {
        if !(0..=100).contains(&value) {
            return Err(format!(
                "reverse_score_invalid：{field}={value} 超出 0–100 范围"
            ));
        }
    }
    let weighted = SCORE_WEIGHT_EVIDENCE_TENTHS * evidence_score
        + SCORE_WEIGHT_COVERAGE_TENTHS * coverage_score
        + SCORE_WEIGHT_SEMANTICS_TENTHS * semantics_score;
    let total = (weighted + SCORE_WEIGHT_TOTAL_TENTHS / 2) / SCORE_WEIGHT_TOTAL_TENTHS;
    Ok(total.clamp(0, 100))
}

/// 分档（与 UI-CR208-v1 的 `band` 命名一致）：high 80–100 / mid 60–79 / low 0–59。
pub fn score_band(score: i64) -> &'static str {
    if score >= SCORE_BAND_HIGH_MIN {
        "high"
    } else if score >= SCORE_BAND_MID_MIN {
        "mid"
    } else {
        "low"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StoredScore {
    id: i64,
    project_id: String,
    entity_id: String,
    run_id: String,
    node_run_id: String,
    document_hash: String,
    status: String,
    score: Option<i64>,
    evidence_score: Option<i64>,
    coverage_score: Option<i64>,
    semantics_score: Option<i64>,
    scorer_provider: Option<String>,
    scorer_model: Option<String>,
    prompt_version: Option<String>,
    failure_category: Option<String>,
    created_at: String,
}

const SCORE_COLUMNS: &str =
    "id, projectId, entityId, runId, nodeRunId, documentHash, status, score, \
evidenceScore, coverageScore, semanticsScore, scorerProvider, scorerModel, promptVersion, \
failureCategory, createdAt";

fn map_score_row(row: &Row<'_>) -> rusqlite::Result<StoredScore> {
    Ok(StoredScore {
        id: row.get(0)?,
        project_id: row.get(1)?,
        entity_id: row.get(2)?,
        run_id: row.get(3)?,
        node_run_id: row.get(4)?,
        document_hash: row.get(5)?,
        status: row.get(6)?,
        score: row.get(7)?,
        evidence_score: row.get(8)?,
        coverage_score: row.get(9)?,
        semantics_score: row.get(10)?,
        scorer_provider: row.get(11)?,
        scorer_model: row.get(12)?,
        prompt_version: row.get(13)?,
        failure_category: row.get(14)?,
        created_at: row.get(15)?,
    })
}

fn load_score_by_id(
    conn: &Connection,
    project_id: &str,
    id: i64,
) -> Result<Option<StoredScore>, String> {
    conn.query_row(
        &format!(
            "SELECT {SCORE_COLUMNS} FROM requirement_reverse_score WHERE projectId=?1 AND id=?2"
        ),
        params![project_id, id],
        map_score_row,
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// 评分写入入参（Tauri 命令按键名映射后组装）。
#[derive(Debug, Clone, Default)]
pub(crate) struct ScoreInput {
    pub(crate) project_id: String,
    pub(crate) entity_id: String,
    pub(crate) run_id: String,
    pub(crate) node_run_id: String,
    pub(crate) document_hash: String,
    pub(crate) status: String,
    pub(crate) score: Option<i64>,
    pub(crate) evidence_score: Option<i64>,
    pub(crate) coverage_score: Option<i64>,
    pub(crate) semantics_score: Option<i64>,
    pub(crate) scorer_provider: Option<String>,
    pub(crate) scorer_model: Option<String>,
    pub(crate) prompt_version: Option<String>,
    pub(crate) failure_category: Option<String>,
}

/// 校验并写入一条评分台账；写入后按主键回读逐字段校验。
///
/// 规则（LLD-CR208 §2.2 / DB-CR208 §2）：
/// - `status` 仅 `scored` / `failed`；`entityId` 支持 `EPIC-…`／`FEAT-…`／`STORY-…`。
/// - `scored` 要求三项分项齐全且均在 0–100；总分只由服务端按 [`compose_total`] 合成，
///   若调用方同时传入 `score` 且与服务端合成值不一致则拒绝（确定行为：以服务端公式为准，不静默改分）。
/// - 同一 `(projectId, runId, entityId)` 只保留一条 `scored` 有效行：重试就地更新该行（保留 id），
///   不产生第二条；其他 run 的历史行全部保留。
/// - `failed` 仅写审计行（可多条），不携带分数与分项；不参与最新评分展示。
/// - 任何非法输入在写库前拒绝，不产生台账行。
pub(crate) fn upsert_score(conn: &Connection, input: &ScoreInput) -> Result<Value, String> {
    ensure_schema(conn)?;
    let project_id = clean_required("projectId", &input.project_id, 200)?;
    let entity_id = clean_required("entityId", &input.entity_id, 120)?;
    if !valid_requirement_id(&entity_id) {
        return Err(
            "reverse_score_invalid：仅史诗／特性／用户故事（EPIC-／FEAT-／STORY-）可写入评分台账"
                .into(),
        );
    }
    let run_id = clean_required("runId", &input.run_id, 200)?;
    let node_run_id = clean_required("nodeRunId", &input.node_run_id, 200)?;
    let document_hash = clean_required("documentHash", &input.document_hash, 256)?;
    let scorer_provider = clean_optional("scorerProvider", input.scorer_provider.as_deref(), 200)?;
    let scorer_model = clean_optional("scorerModel", input.scorer_model.as_deref(), 200)?;
    let prompt_version = clean_optional("promptVersion", input.prompt_version.as_deref(), 200)?;
    let status = input.status.trim();

    let (score, evidence_score, coverage_score, semantics_score, failure_category) = match status {
        "scored" => {
            if input
                .failure_category
                .as_deref()
                .map(str::trim)
                .is_some_and(|value| !value.is_empty())
            {
                return Err("reverse_score_invalid：scored 行不允许携带 failureCategory".into());
            }
            let evidence = input
                .evidence_score
                .ok_or("reverse_score_invalid：scored 必须提供 evidenceScore")?;
            let coverage = input
                .coverage_score
                .ok_or("reverse_score_invalid：scored 必须提供 coverageScore")?;
            let semantics = input
                .semantics_score
                .ok_or("reverse_score_invalid：scored 必须提供 semanticsScore")?;
            let composed = compose_total(evidence, coverage, semantics)?;
            if let Some(declared) = input.score {
                if declared != composed {
                    return Err(format!(
                        "reverse_score_invalid：传入 score={declared} 与服务端合成值 {composed} 不一致；总分由服务端按 0.4/0.3/0.3 合成"
                    ));
                }
            }
            (
                Some(composed),
                Some(evidence),
                Some(coverage),
                Some(semantics),
                None,
            )
        }
        "failed" => {
            if input.score.is_some()
                || input.evidence_score.is_some()
                || input.coverage_score.is_some()
                || input.semantics_score.is_some()
            {
                return Err("reverse_score_invalid：failed 行不携带 score 或评分分项".into());
            }
            let category = match input
                .failure_category
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                Some(value) => {
                    if !FAILURE_CATEGORIES.contains(&value) {
                        return Err(format!(
                            "reverse_score_invalid：failureCategory 仅允许 {}",
                            FAILURE_CATEGORIES.join("/")
                        ));
                    }
                    Some(value.to_owned())
                }
                None => None,
            };
            (None, None, None, None, category)
        }
        _ => return Err("reverse_score_invalid：status 仅允许 scored 或 failed".into()),
    };

    let now = iso_now();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let inserted;
    let id = if status == "scored" {
        let existing: Option<i64> = tx
            .query_row(
                "SELECT id FROM requirement_reverse_score
                 WHERE projectId=?1 AND runId=?2 AND entityId=?3 AND status='scored'
                 ORDER BY createdAt DESC, id DESC LIMIT 1",
                params![project_id, run_id, entity_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(id) = existing {
            tx.execute(
                "UPDATE requirement_reverse_score SET nodeRunId=?1, documentHash=?2, score=?3,
                    evidenceScore=?4, coverageScore=?5, semanticsScore=?6, scorerProvider=?7,
                    scorerModel=?8, promptVersion=?9, failureCategory=NULL, createdAt=?10
                 WHERE id=?11 AND projectId=?12",
                params![
                    node_run_id,
                    document_hash,
                    score,
                    evidence_score,
                    coverage_score,
                    semantics_score,
                    scorer_provider,
                    scorer_model,
                    prompt_version,
                    now,
                    id,
                    project_id
                ],
            )
            .map_err(|e| e.to_string())?;
            inserted = false;
            id
        } else {
            tx.execute(
                "INSERT INTO requirement_reverse_score
                    (projectId, entityId, runId, nodeRunId, documentHash, status, score,
                     evidenceScore, coverageScore, semanticsScore, scorerProvider, scorerModel,
                     promptVersion, failureCategory, createdAt)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'scored', ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, ?13)",
                params![
                    project_id,
                    entity_id,
                    run_id,
                    node_run_id,
                    document_hash,
                    score,
                    evidence_score,
                    coverage_score,
                    semantics_score,
                    scorer_provider,
                    scorer_model,
                    prompt_version,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
            inserted = true;
            tx.last_insert_rowid()
        }
    } else {
        tx.execute(
            "INSERT INTO requirement_reverse_score
                (projectId, entityId, runId, nodeRunId, documentHash, status, score,
                 evidenceScore, coverageScore, semanticsScore, scorerProvider, scorerModel,
                 promptVersion, failureCategory, createdAt)
             VALUES (?1, ?2, ?3, ?4, ?5, 'failed', NULL, NULL, NULL, NULL, ?6, ?7, ?8, ?9, ?10)",
            params![
                project_id,
                entity_id,
                run_id,
                node_run_id,
                document_hash,
                scorer_provider,
                scorer_model,
                prompt_version,
                failure_category,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        inserted = true;
        tx.last_insert_rowid()
    };
    tx.commit().map_err(|e| e.to_string())?;

    // 写后回读校验：逐字段与本次写入期望值比对，不一致即报错（不返回未验证的成功）。
    let stored = load_score_by_id(conn, &project_id, id)?
        .ok_or_else(|| format!("reverse_score_readback_missing：id={id}"))?;
    let expected = StoredScore {
        id,
        project_id: project_id.clone(),
        entity_id: entity_id.clone(),
        run_id: run_id.clone(),
        node_run_id: node_run_id.clone(),
        document_hash: document_hash.clone(),
        status: status.to_owned(),
        score,
        evidence_score,
        coverage_score,
        semantics_score,
        scorer_provider: scorer_provider.clone(),
        scorer_model: scorer_model.clone(),
        prompt_version: prompt_version.clone(),
        failure_category: failure_category.clone(),
        created_at: now.clone(),
    };
    if stored != expected {
        return Err(format!("reverse_score_readback_mismatch：id={id}"));
    }
    Ok(json!({
        "id": stored.id,
        "projectId": stored.project_id,
        "entityId": stored.entity_id,
        "runId": stored.run_id,
        "nodeRunId": stored.node_run_id,
        "documentHash": stored.document_hash,
        "status": stored.status,
        "score": stored.score,
        "band": stored.score.map(score_band),
        "evidenceScore": stored.evidence_score,
        "coverageScore": stored.coverage_score,
        "semanticsScore": stored.semantics_score,
        "scorerProvider": stored.scorer_provider,
        "scorerModel": stored.scorer_model,
        "promptVersion": stored.prompt_version,
        "failureCategory": stored.failure_category,
        "createdAt": stored.created_at,
        "inserted": inserted,
        "deduplicated": status == "scored" && !inserted,
    }))
}

/// 来源台账写入（逆向自动写入路径专用；人工编辑/人工删除不调用本函数）。
///
/// - `action="create"`：逆向自动新建该 Feature；若同 `(projectId, entityId)` 已有旧行，
///   视为同编号重建的新实体，整行替换（不继承旧实体的 first*）。
/// - `action="update"`：逆向自动成功更新该 Feature；保留 first* 与 createdAt，只更新 last*。
/// 写入后回读校验；任何字段非法时拒绝且不写库。
pub(crate) fn record_reverse_origin(
    conn: &Connection,
    project_id: &str,
    entity_id: &str,
    run_id: &str,
    action: &str,
    document_hash: &str,
) -> Result<(), String> {
    ensure_schema(conn)?;
    let project_id = clean_required("projectId", project_id, 200)?;
    let entity_id = clean_required("entityId", entity_id, 120)?;
    if !valid_requirement_id(&entity_id) {
        return Err(
            "reverse_origin_invalid：仅史诗／特性／用户故事（EPIC-／FEAT-／STORY-）记录来源台账"
                .into(),
        );
    }
    let run_id = clean_required("runId", run_id, 200)?;
    let document_hash = clean_required("documentHash", document_hash, 256)?;
    let now = iso_now();
    match action {
        "create" => conn
            .execute(
                "INSERT INTO requirement_reverse_origin
                    (projectId, entityId, origin, firstRunId, firstWrittenAt, lastRunId,
                     lastWrittenAt, lastWriteAction, docHashAtWrite, createdAt)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?5, 'create', ?6, ?5)
                 ON CONFLICT(projectId, entityId) DO UPDATE SET
                    origin=excluded.origin,
                    firstRunId=excluded.firstRunId,
                    firstWrittenAt=excluded.firstWrittenAt,
                    lastRunId=excluded.lastRunId,
                    lastWrittenAt=excluded.lastWrittenAt,
                    lastWriteAction=excluded.lastWriteAction,
                    docHashAtWrite=excluded.docHashAtWrite,
                    createdAt=excluded.createdAt",
                params![
                    project_id,
                    entity_id,
                    ORIGIN_AI_REVERSE,
                    run_id,
                    now,
                    document_hash
                ],
            )
            .map_err(|e| e.to_string())?,
        "update" => conn
            .execute(
                "INSERT INTO requirement_reverse_origin
                    (projectId, entityId, origin, firstRunId, firstWrittenAt, lastRunId,
                     lastWrittenAt, lastWriteAction, docHashAtWrite, createdAt)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?5, 'update', ?6, ?5)
                 ON CONFLICT(projectId, entityId) DO UPDATE SET
                    origin='ai-reverse',
                    lastRunId=excluded.lastRunId,
                    lastWrittenAt=excluded.lastWrittenAt,
                    lastWriteAction='update',
                    docHashAtWrite=excluded.docHashAtWrite",
                params![
                    project_id,
                    entity_id,
                    ORIGIN_AI_REVERSE,
                    run_id,
                    now,
                    document_hash
                ],
            )
            .map_err(|e| e.to_string())?,
        other => {
            return Err(format!(
                "reverse_origin_invalid：不支持的写入动作 {other}（仅 create/update）"
            ))
        }
    };
    let stored: Option<(String, String, String, String)> = conn
        .query_row(
            "SELECT origin, lastRunId, lastWriteAction, docHashAtWrite
             FROM requirement_reverse_origin WHERE projectId=?1 AND entityId=?2",
            params![project_id, entity_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match stored {
        Some((origin, last_run, last_action, hash))
            if origin == ORIGIN_AI_REVERSE
                && last_run == run_id
                && last_action == action
                && hash == document_hash =>
        {
            Ok(())
        }
        _ => Err("reverse_origin_readback_mismatch".into()),
    }
}

/// 从登记回执（`materialize_checked` 返回的 JSON 字符串）中提取应写入来源台账的 Epic／Feature／Story 记录。
/// 只认逆向宿主写入回执：`kind ∈ epic/feature/story` 且 `mode` 为 created/reconciled（→create）或 updated（→update）；
/// reused/reuse/needs_review 不触碰台账。
pub(crate) fn origin_records_from_receipt(receipt: &Value) -> Vec<(String, &'static str, String)> {
    let Some(rows) = receipt["requirements"].as_array() else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|row| {
            if !matches!(row["kind"].as_str(), Some("epic" | "feature" | "story")) {
                return None;
            }
            let action = match row["mode"].as_str()? {
                "created" | "reconciled" => "create",
                "updated" => "update",
                _ => return None,
            };
            let entity_id = row["entityId"].as_str()?.to_owned();
            let document_hash = row["documentHash"].as_str()?.to_owned();
            if entity_id.is_empty() || document_hash.is_empty() {
                return None;
            }
            Some((entity_id, action, document_hash))
        })
        .collect()
}

/// 登记回执落盘后接入来源台账（best-effort：台账失败只记日志，不影响登记回执与需求写入）。
pub(crate) fn record_reverse_origins_from_receipts(
    project_id: &str,
    run_id: &str,
    receipt_json: &str,
) {
    let Ok(receipt) = serde_json::from_str::<Value>(receipt_json) else {
        return;
    };
    let records = origin_records_from_receipt(&receipt);
    if records.is_empty() {
        return;
    }
    if let Err(error) = with_conn(|conn| {
        for (entity_id, action, document_hash) in &records {
            record_reverse_origin(conn, project_id, entity_id, run_id, action, document_hash)?;
        }
        Ok(())
    }) {
        eprintln!("CR-208 来源台账写入失败（不影响登记回执）：{error}");
    }
}

fn score_row_json(row: &StoredScore, current_hash: Option<&str>, with_current: bool) -> Value {
    let matches_current = row.status == "scored"
        && current_hash.is_some_and(|hash| hash == row.document_hash.as_str());
    let mut value = json!({
        "id": row.id,
        "runId": row.run_id,
        "nodeRunId": row.node_run_id,
        "documentHash": row.document_hash,
        "status": row.status,
        "score": row.score,
        "band": row.score.map(score_band),
        "evidenceScore": row.evidence_score,
        "coverageScore": row.coverage_score,
        "semanticsScore": row.semantics_score,
        "scorerProvider": row.scorer_provider,
        "scorerModel": row.scorer_model,
        "promptVersion": row.prompt_version,
        "failureCategory": row.failure_category,
        "createdAt": row.created_at,
    });
    if with_current {
        value["current"] = json!(matches_current);
    }
    value
}

/// 只读汇总（供前端与单测复用）。
///
/// - `current_hashes`：`entityId → 当前 Epic／Feature／Story 文档哈希`（`projects::document_hash`，`sha256:…`）。
/// - `hash_scan_state`：`"ok"` / `"project_unavailable"` / `"scan_failed"`；哈希缺失时 `current=false`
///   并通过 `currentReason` 如实说明（`source_missing` / `project_unavailable` / `scan_failed`）。
pub(crate) fn list_scores_with_hashes(
    conn: &Connection,
    project_id: &str,
    current_hashes: &BTreeMap<String, String>,
    hash_scan_state: &str,
) -> Result<Value, String> {
    ensure_schema(conn)?;
    let project_id = clean_required("projectId", project_id, 200)?;

    let mut origins: BTreeMap<String, Value> = BTreeMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT entityId, origin, firstRunId, firstWrittenAt, lastRunId, lastWrittenAt,
                        lastWriteAction, docHashAtWrite, createdAt
                 FROM requirement_reverse_origin WHERE projectId=?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    json!({
                        "origin": row.get::<_, String>(1)?,
                        "firstRunId": row.get::<_, String>(2)?,
                        "firstWrittenAt": row.get::<_, String>(3)?,
                        "lastRunId": row.get::<_, String>(4)?,
                        "lastWrittenAt": row.get::<_, String>(5)?,
                        "lastWriteAction": row.get::<_, String>(6)?,
                        "docHashAtWrite": row.get::<_, String>(7)?,
                        "createdAt": row.get::<_, String>(8)?,
                    }),
                ))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (entity_id, value) = row.map_err(|e| e.to_string())?;
            if valid_requirement_id(&entity_id) {
                origins.insert(entity_id, value);
            }
        }
    }

    let mut entities: BTreeSet<String> = origins.keys().cloned().collect();
    {
        let mut stmt = conn
            .prepare("SELECT DISTINCT entityId FROM requirement_reverse_score WHERE projectId=?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![project_id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let entity_id = row.map_err(|e| e.to_string())?;
            if valid_requirement_id(&entity_id) {
                entities.insert(entity_id);
            }
        }
    }

    let mut items = Vec::with_capacity(entities.len());
    for entity_id in entities {
        let current_hash = current_hashes.get(&entity_id).map(String::as_str);
        let latest_scored: Option<StoredScore> = conn
            .query_row(
                &format!(
                    "SELECT {SCORE_COLUMNS} FROM requirement_reverse_score
                     WHERE projectId=?1 AND entityId=?2 AND status='scored'
                     ORDER BY createdAt DESC, id DESC LIMIT 1"
                ),
                params![project_id, entity_id],
                map_score_row,
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let latest_failed: Option<StoredScore> = conn
            .query_row(
                &format!(
                    "SELECT {SCORE_COLUMNS} FROM requirement_reverse_score
                     WHERE projectId=?1 AND entityId=?2 AND status='failed'
                     ORDER BY createdAt DESC, id DESC LIMIT 1"
                ),
                params![project_id, entity_id],
                map_score_row,
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let history: Vec<Value> = {
            let mut stmt = conn
                .prepare(&format!(
                    "SELECT {SCORE_COLUMNS} FROM requirement_reverse_score
                     WHERE projectId=?1 AND entityId=?2
                     ORDER BY createdAt DESC, id DESC LIMIT ?3"
                ))
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(
                    params![project_id, entity_id, SCORE_HISTORY_LIMIT],
                    map_score_row,
                )
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                let row = row.map_err(|e| e.to_string())?;
                out.push(score_row_json(&row, current_hash, true));
            }
            out
        };
        let latest = latest_scored
            .as_ref()
            .map(|row| {
                let mut value = score_row_json(row, current_hash, true);
                let (current, reason) = match current_hash {
                    Some(hash) if hash == row.document_hash.as_str() => (true, "matched"),
                    Some(_) => (false, "hash_mismatch"),
                    None => (
                        false,
                        if hash_scan_state == "ok" {
                            "source_missing"
                        } else {
                            hash_scan_state
                        },
                    ),
                };
                value["current"] = json!(current);
                value["currentReason"] = json!(reason);
                value["scoredAt"] = json!(row.created_at);
                value
            })
            .unwrap_or(Value::Null);
        let latest_failed_json = latest_failed
            .as_ref()
            .map(|row| score_row_json(row, current_hash, false))
            .unwrap_or(Value::Null);
        items.push(json!({
            "entityId": entity_id,
            "origin": origins.get(&entity_id).cloned().unwrap_or(Value::Null),
            "latest": latest,
            "latestFailed": latest_failed_json,
            "history": history,
        }));
    }

    Ok(json!({
        "projectId": project_id,
        "hashScanState": hash_scan_state,
        "items": items,
    }))
}

/// 本次运行经逆向自动登记（create/update）的 Epic／Feature／Story 来源记录：`(entityId, docHashAtWrite)`。
/// 评分节点以宿主来源台账为权威目标清单，不因自动对账回执后续失真而丢失已登记目标。
pub(crate) fn list_origins_for_run(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<Vec<(String, String)>, String> {
    ensure_schema(conn)?;
    let mut statement = conn
        .prepare(
            "SELECT entityId, docHashAtWrite FROM requirement_reverse_origin
             WHERE projectId=?1 AND lastRunId=?2 AND lastWriteAction IN ('create','update')
             ORDER BY entityId",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![project_id, run_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

/// 命令实现：读取项目根并扫描当前 Epic／Feature／Story 文档哈希后查询台账。
/// 不修改任何需求文档与索引；台账查询失败时由调用方决定降级，不阻塞需求树。
fn list_for_project(project_id: &str) -> Result<Value, String> {
    if project_id.trim().is_empty() {
        return Err("reverse_score_invalid：projectId 不能为空".into());
    }
    let root = with_conn(|conn| store::project(conn, project_id, None));
    let mut current_hashes = BTreeMap::new();
    let mut scan_state = "ok";
    match root {
        Ok(root) => match crate::commands::projects::collect_requirement_sources(
            std::path::Path::new(&root),
        ) {
            Ok(sources) => {
                for source in &sources.sources {
                    if let Some(node) = &source.node {
                        if matches!(node.kind.as_str(), "epic" | "feature" | "story") {
                            if let Some(hash) = &source.document_hash {
                                current_hashes.insert(node.entity_id.clone(), hash.clone());
                            }
                        }
                    }
                }
            }
            Err(_) => scan_state = "scan_failed",
        },
        Err(_) => scan_state = "project_unavailable",
    }
    with_conn(|conn| list_scores_with_hashes(conn, project_id, &current_hashes, scan_state))
}

/// 评分台账写入（宿主校验后调用；普通会话与 AI 工具无写权限，仅宿主节点/命令可调用）。
///
/// 入参（前端 invoke 使用 camelCase 键名；Rust 侧按键名自动映射）：
/// `projectId, entityId, runId, nodeRunId, documentHash, status ('scored'|'failed'),
///  evidenceScore?, coverageScore?, semanticsScore?, scorerProvider?, scorerModel?,
///  promptVersion?, failureCategory?, score?`。
/// - 总分由服务端按 `round(0.4×可证性+0.3×覆盖+0.3×语义)` 合成；`score` 仅作一致性校验，
///   若传入且与合成值不符则拒绝（不静默改分）。
/// - 返回写入并回读校验后的台账行 JSON（含 `id/score/band/…/createdAt/inserted/deduplicated`）。
#[tauri::command]
pub fn reverse_requirement_score_upsert(
    project_id: String,
    entity_id: String,
    run_id: String,
    node_run_id: String,
    document_hash: String,
    status: String,
    evidence_score: Option<i64>,
    coverage_score: Option<i64>,
    semantics_score: Option<i64>,
    scorer_provider: Option<String>,
    scorer_model: Option<String>,
    prompt_version: Option<String>,
    failure_category: Option<String>,
    score: Option<i64>,
) -> Result<Value, String> {
    let input = ScoreInput {
        project_id,
        entity_id,
        run_id,
        node_run_id,
        document_hash,
        status,
        score,
        evidence_score,
        coverage_score,
        semantics_score,
        scorer_provider,
        scorer_model,
        prompt_version,
        failure_category,
    };
    with_conn(|conn| upsert_score(conn, &input))
}

/// 需求树评分标记唯一只读查询（FEAT-003 前端消费；无任何写入口）。
///
/// 返回 JSON（`reverse_requirement_scores_list(projectId)`）：
/// ```json
/// {
///   "projectId": "p1",
///   "hashScanState": "ok",              // ok | project_unavailable | scan_failed
///   "items": [                          // Epic／Feature／Story（EPIC-/FEAT-/STORY-），有来源或评分记录者；按 entityId 升序
///     {
///       "entityId": "FEAT-005",
///       "origin": {                     // 无来源台账时为 null（如仅评分记录或人工创建）
///         "origin": "ai-reverse",
///         "firstRunId": "flowrun-…", "firstWrittenAt": "2026-12-28T…Z",
///         "lastRunId": "flowrun-…", "lastWrittenAt": "2026-12-28T…Z",
///         "lastWriteAction": "create", // create | update
///         "docHashAtWrite": "sha256:…",
///         "createdAt": "2026-12-28T…Z"
///       },
///       "latest": {                     // 最新一条 status='scored'；从未评分时为 null
///         "id": 12, "status": "scored",
///         "score": 86, "band": "high",  // band: high(80–100) | mid(60–79) | low(0–59)
///         "evidenceScore": 90, "coverageScore": 80, "semanticsScore": 85,
///         "current": true,              // 该行 documentHash 是否等于当前 Feature 文档哈希
///         "currentReason": "matched",   // matched | hash_mismatch | source_missing | project_unavailable | scan_failed
///         "documentHash": "sha256:…",   // 评分时文档哈希；current=false 时前端展示「评分已过期」
///         "runId": "flowrun-…", "nodeRunId": "…",
///         "scorerProvider": "MiMo", "scorerModel": "mimo-v2.5-pro", "promptVersion": "reverse-score-v1",
///         "createdAt": "2026-12-28T…Z", "scoredAt": "2026-12-28T…Z"  // scoredAt 与 createdAt 同值
///       },
///       "latestFailed": { … } | null,   // 最近一条 status='failed' 审计行（仅 runId/nodeRunId/documentHash/failureCategory/createdAt 等）
///       "history": [                    // 最近 20 条台账行（scored 与 failed 均含），createdAt DESC, id DESC
///         { "id": 12, "status": "scored", "score": 86, "band": "high",
///           "evidenceScore": 90, "coverageScore": 80, "semanticsScore": 85,
///           "scorerProvider": "…", "scorerModel": "…", "promptVersion": "…",
///           "failureCategory": null, "documentHash": "sha256:…",
///           "runId": "…", "nodeRunId": "…", "createdAt": "2026-12-28T…Z",
///           "current": true }           // current 仅对 scored 且哈希与当前一致者为 true
///       ]
///     }
///   ]
/// }
/// ```
/// 无任何评分/来源记录的 Feature 不出现在 `items` 中（前端显示「未评分」或不显示标记）。
#[tauri::command]
pub async fn reverse_requirement_scores_list(project_id: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_for_project(&project_id))
        .await
        .map_err(|error| format!("REVERSE_SCORE_LIST_WORKER_FAILED: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();
        conn
    }

    fn scored_input(run_id: &str, evidence: i64, coverage: i64, semantics: i64) -> ScoreInput {
        ScoreInput {
            project_id: "p1".into(),
            entity_id: "FEAT-001".into(),
            run_id: run_id.into(),
            node_run_id: "score-1".into(),
            document_hash: "sha256:doc1".into(),
            status: "scored".into(),
            score: None,
            evidence_score: Some(evidence),
            coverage_score: Some(coverage),
            semantics_score: Some(semantics),
            scorer_provider: Some("MiMo".into()),
            scorer_model: Some("mimo-v2.5-pro".into()),
            prompt_version: Some("reverse-score-v1".into()),
            failure_category: None,
        }
    }

    fn count_scores(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn cr208_compose_total_rounds_half_up_and_validates_range() {
        assert_eq!(compose_total(90, 80, 85).unwrap(), 86);
        assert_eq!(compose_total(100, 100, 100).unwrap(), 100);
        assert_eq!(compose_total(0, 0, 0).unwrap(), 0);
        assert_eq!(compose_total(89, 89, 89).unwrap(), 89);
        assert_eq!(compose_total(99, 99, 98).unwrap(), 99);
        assert_eq!(compose_total(1, 1, 1).unwrap(), 1); // 0.4+0.3+0.3=1
        assert_eq!(score_band(80), "high");
        assert_eq!(score_band(60), "mid");
        assert_eq!(score_band(59), "low");
        assert!(compose_total(101, 0, 0).is_err());
        assert!(compose_total(0, -1, 0).is_err());
    }

    #[test]
    fn cr208_upsert_scored_dedupes_per_run_and_entity_keeping_history() {
        let conn = memory_conn();
        let first = upsert_score(&conn, &scored_input("r1", 90, 80, 85)).unwrap();
        assert_eq!(first["score"], 86);
        assert_eq!(first["band"], "high");
        assert_eq!(first["status"], "scored");
        assert_eq!(first["inserted"], true);
        let first_id = first["id"].as_i64().unwrap();

        // 同一 (runId, entityId) 重试：就地更新同一行，不产生第二条 scored。
        let mut retry = scored_input("r1", 100, 100, 100);
        retry.node_run_id = "score-2".into();
        let second = upsert_score(&conn, &retry).unwrap();
        assert_eq!(second["score"], 100);
        assert_eq!(second["id"].as_i64().unwrap(), first_id);
        assert_eq!(second["inserted"], false);
        assert_eq!(second["deduplicated"], true);
        assert_eq!(second["nodeRunId"], "score-2");
        assert_eq!(
            count_scores(
                &conn,
                "SELECT COUNT(*) FROM requirement_reverse_score WHERE projectId='p1' AND runId='r1' AND entityId='FEAT-001' AND status='scored'"
            ),
            1
        );

        // 新运行产生新行，历史保留。
        let mut other = scored_input("r2", 70, 60, 65);
        other.document_hash = "sha256:doc2".into();
        let third = upsert_score(&conn, &other).unwrap();
        assert_ne!(third["id"].as_i64().unwrap(), first_id);
        assert_eq!(third["score"], 66);
        assert_eq!(
            count_scores(&conn, "SELECT COUNT(*) FROM requirement_reverse_score"),
            2
        );
    }

    #[test]
    fn cr208_upsert_rejects_invalid_payloads_without_writing() {
        let conn = memory_conn();
        // 调用方传 score 与服务端合成不符 → 拒绝。
        let mut mismatch = scored_input("r1", 90, 80, 85);
        mismatch.score = Some(99);
        assert!(upsert_score(&conn, &mismatch)
            .unwrap_err()
            .contains("不一致"));
        // scored 缺分项。
        let mut missing = scored_input("r1", 90, 80, 85);
        missing.semantics_score = None;
        assert!(upsert_score(&conn, &missing).is_err());
        // 分项越界。
        let mut range = scored_input("r1", 101, 80, 85);
        range.evidence_score = Some(101);
        assert!(upsert_score(&conn, &range).is_err());
        // 非法状态。
        let mut bad_status = scored_input("r1", 90, 80, 85);
        bad_status.status = "ok".into();
        assert!(upsert_score(&conn, &bad_status).is_err());
        // failed 带分数。
        let mut failed_with_score = scored_input("r1", 90, 80, 85);
        failed_with_score.status = "failed".into();
        failed_with_score.failure_category = Some("timeout".into());
        assert!(upsert_score(&conn, &failed_with_score).is_err());
        // 非法 failureCategory。
        let failed = ScoreInput {
            status: "failed".into(),
            failure_category: Some("cancelled".into()),
            ..scored_input("r1", 0, 0, 0)
        };
        let mut failed = failed;
        failed.evidence_score = None;
        failed.coverage_score = None;
        failed.semantics_score = None;
        assert!(upsert_score(&conn, &failed).is_err());
        // 非史诗／特性／用户故事前缀。
        let mut bug = scored_input("r1", 90, 80, 85);
        bug.entity_id = "BUG-001".into();
        assert!(upsert_score(&conn, &bug).is_err());
        // scored 带 failureCategory。
        let mut scored_failure = scored_input("r1", 90, 80, 85);
        scored_failure.failure_category = Some("timeout".into());
        assert!(upsert_score(&conn, &scored_failure).is_err());
        // 非法输出全部不入表。
        assert_eq!(
            count_scores(&conn, "SELECT COUNT(*) FROM requirement_reverse_score"),
            0
        );
    }

    #[test]
    fn cr208_failed_row_is_audit_only_and_does_not_shadow_scored() {
        let conn = memory_conn();
        let failed = ScoreInput {
            status: "failed".into(),
            failure_category: Some("model_error".into()),
            ..scored_input("r1", 0, 0, 0)
        };
        let mut failed = failed;
        failed.evidence_score = None;
        failed.coverage_score = None;
        failed.semantics_score = None;
        let row = upsert_score(&conn, &failed).unwrap();
        assert_eq!(row["status"], "failed");
        assert!(row["score"].is_null());
        assert_eq!(row["failureCategory"], "model_error");
        assert_eq!(row["band"], Value::Null);

        let scored = upsert_score(&conn, &scored_input("r1", 90, 80, 85)).unwrap();
        assert_eq!(scored["score"], 86);
        assert_eq!(
            count_scores(
                &conn,
                "SELECT COUNT(*) FROM requirement_reverse_score WHERE status='failed'"
            ),
            1
        );
        let list = list_scores_with_hashes(&conn, "p1", &BTreeMap::new(), "ok").unwrap();
        let item = &list["items"][0];
        assert_eq!(item["latest"]["score"], 86);
        assert_eq!(item["latestFailed"]["failureCategory"], "model_error");
    }

    #[test]
    fn cr208_origin_upsert_tracks_first_and_last_idempotently() {
        let conn = memory_conn();
        record_reverse_origin(&conn, "p1", "FEAT-001", "r1", "create", "sha256:a").unwrap();
        let first: (String, String, String, String, String) = conn
            .query_row(
                "SELECT origin, firstRunId, lastRunId, lastWriteAction, docHashAtWrite FROM requirement_reverse_origin WHERE projectId='p1' AND entityId='FEAT-001'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .unwrap();
        assert_eq!(
            first,
            (
                "ai-reverse".into(),
                "r1".into(),
                "r1".into(),
                "create".into(),
                "sha256:a".into()
            )
        );
        let created_at: String = conn
            .query_row(
                "SELECT createdAt FROM requirement_reverse_origin WHERE projectId='p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let first_written_at: String = conn
            .query_row(
                "SELECT firstWrittenAt FROM requirement_reverse_origin WHERE projectId='p1'",
                [],
                |row| row.get(0),
            )
            .unwrap();

        // 后续自动更新：保留 first*，更新 last*。
        record_reverse_origin(&conn, "p1", "FEAT-001", "r2", "update", "sha256:b").unwrap();
        record_reverse_origin(&conn, "p1", "FEAT-001", "r2", "update", "sha256:b").unwrap();
        let after: (String, String, String, String, String, String, String) = conn
            .query_row(
                "SELECT origin, firstRunId, firstWrittenAt, lastRunId, lastWriteAction, docHashAtWrite, createdAt FROM requirement_reverse_origin WHERE projectId='p1' AND entityId='FEAT-001'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)),
            )
            .unwrap();
        assert_eq!(after.0, "ai-reverse");
        assert_eq!(after.1, "r1");
        assert_eq!(after.2, first_written_at);
        assert_eq!(after.3, "r2");
        assert_eq!(after.4, "update");
        assert_eq!(after.5, "sha256:b");
        assert_eq!(after.6, created_at);
        assert_eq!(
            count_scores(
                &conn,
                "SELECT COUNT(*) FROM requirement_reverse_origin WHERE projectId='p1'"
            ),
            1
        );

        // 同编号重建的新实体（action=create）不继承旧行 first*。
        record_reverse_origin(&conn, "p1", "FEAT-001", "r3", "create", "sha256:c").unwrap();
        let recreated: (String, String, String) = conn
            .query_row(
                "SELECT firstRunId, lastRunId, lastWriteAction FROM requirement_reverse_origin WHERE projectId='p1' AND entityId='FEAT-001'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(recreated, ("r3".into(), "r3".into(), "create".into()));

        // 非法前缀或非法动作被拒绝。
        assert!(record_reverse_origin(&conn, "p1", "BUG-001", "r3", "create", "sha256:c").is_err());
        assert!(
            record_reverse_origin(&conn, "p1", "FEAT-001", "r3", "delete", "sha256:c").is_err()
        );
        assert!(record_reverse_origin(&conn, "p1", "FEAT-001", "r3", "update", "").is_err());
    }

    #[test]
    fn origin_records_from_receipt_three_layers_created_or_updated() {
        let receipt = json!({
            "requirements": [
                {"key":"E1","entityId":"EPIC-001","kind":"epic","mode":"created","documentHash":"sha256:e"},
                {"key":"F1","entityId":"FEAT-001","kind":"feature","mode":"created","documentHash":"sha256:f1"},
                {"key":"F2","entityId":"FEAT-002","kind":"feature","mode":"updated","documentHash":"sha256:f2"},
                {"key":"F3","entityId":"FEAT-003","kind":"feature","mode":"reused","documentHash":"sha256:f3"},
                {"key":"F4","entityId":"FEAT-004","kind":"feature","mode":"reconciled","documentHash":"sha256:f4"},
                {"key":"F5","entityId":"FEAT-005","kind":"feature","mode":"needs_review"},
                {"key":"S1","entityId":"STORY-001","kind":"story","mode":"created","documentHash":"sha256:s"}
            ]
        });
        let records = origin_records_from_receipt(&receipt);
        assert_eq!(
            records,
            vec![
                ("EPIC-001".to_string(), "create", "sha256:e".to_string()),
                ("FEAT-001".to_string(), "create", "sha256:f1".to_string()),
                ("FEAT-002".to_string(), "update", "sha256:f2".to_string()),
                ("FEAT-004".to_string(), "create", "sha256:f4".to_string()),
                ("STORY-001".to_string(), "create", "sha256:s".to_string()),
            ]
        );
    }

    #[test]
    fn cr208_list_origins_for_run_returns_only_features_last_written_by_the_run() {
        let conn = memory_conn();
        record_reverse_origin(&conn, "p1", "FEAT-001", "r1", "create", "sha256:f1").unwrap();
        record_reverse_origin(&conn, "p1", "FEAT-002", "r2", "create", "sha256:f2").unwrap();
        record_reverse_origin(&conn, "p1", "FEAT-003", "r1", "create", "sha256:f3").unwrap();
        record_reverse_origin(&conn, "p1", "FEAT-003", "r2", "update", "sha256:f3b").unwrap();
        record_reverse_origin(&conn, "p2", "FEAT-004", "r1", "create", "sha256:f4").unwrap();
        assert_eq!(
            list_origins_for_run(&conn, "p1", "r1").unwrap(),
            vec![("FEAT-001".to_string(), "sha256:f1".to_string())]
        );
        assert_eq!(
            list_origins_for_run(&conn, "p1", "r2").unwrap(),
            vec![
                ("FEAT-002".to_string(), "sha256:f2".to_string()),
                ("FEAT-003".to_string(), "sha256:f3b".to_string()),
            ]
        );
    }

    #[test]
    fn cr208_list_reports_origin_latest_current_and_history_limit() {
        let conn = memory_conn();
        record_reverse_origin(&conn, "p1", "FEAT-001", "r1", "create", "sha256:doc-a").unwrap();
        upsert_score(&conn, &scored_input("r1", 90, 80, 85)).unwrap(); // FEAT-001 hash doc1 = 86
                                                                       // FEAT-002：只有评分没有来源；hash 不一致 → 过期。
        let mut f2 = scored_input("r1", 60, 60, 60);
        f2.entity_id = "FEAT-002".into();
        f2.document_hash = "sha256:old".into();
        upsert_score(&conn, &f2).unwrap();
        // FEAT-003：20 条上限外的历史。
        for index in 0..25 {
            let mut row = scored_input(&format!("r{index:02}"), 100, 100, 100);
            row.entity_id = "FEAT-003".into();
            row.document_hash = format!("sha256:doc-{index:02}");
            upsert_score(&conn, &row).unwrap();
        }

        let mut hashes = BTreeMap::new();
        hashes.insert("FEAT-001".to_string(), "sha256:doc1".to_string());
        hashes.insert("FEAT-002".to_string(), "sha256:new".to_string());
        let list = list_scores_with_hashes(&conn, "p1", &hashes, "ok").unwrap();
        assert_eq!(list["hashScanState"], "ok");
        let items = list["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);

        let f1 = items
            .iter()
            .find(|item| item["entityId"] == "FEAT-001")
            .unwrap();
        assert_eq!(f1["origin"]["origin"], "ai-reverse");
        assert_eq!(f1["origin"]["docHashAtWrite"], "sha256:doc-a");
        assert_eq!(f1["latest"]["score"], 86);
        assert_eq!(f1["latest"]["current"], true);
        assert_eq!(f1["latest"]["currentReason"], "matched");
        assert_eq!(f1["latest"]["documentHash"], "sha256:doc1");
        assert_eq!(f1["latest"]["scorerModel"], "mimo-v2.5-pro");
        assert_eq!(f1["latest"]["promptVersion"], "reverse-score-v1");
        assert_eq!(f1["latest"]["runId"], "r1");
        assert!(f1["latest"]["scoredAt"].as_str().is_some());

        let f2 = items
            .iter()
            .find(|item| item["entityId"] == "FEAT-002")
            .unwrap();
        assert!(f2["origin"].is_null());
        assert_eq!(f2["latest"]["current"], false);
        assert_eq!(f2["latest"]["currentReason"], "hash_mismatch");

        let f3 = items
            .iter()
            .find(|item| item["entityId"] == "FEAT-003")
            .unwrap();
        assert_eq!(f3["history"].as_array().unwrap().len(), 20);
        // 缺失当前哈希：current=false 且如实记录原因。
        let list_missing = list_scores_with_hashes(&conn, "p1", &BTreeMap::new(), "ok").unwrap();
        let f1_missing = list_missing["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["entityId"] == "FEAT-001")
            .unwrap();
        assert_eq!(f1_missing["latest"]["current"], false);
        assert_eq!(f1_missing["latest"]["currentReason"], "source_missing");
        let list_unavailable =
            list_scores_with_hashes(&conn, "p1", &BTreeMap::new(), "project_unavailable").unwrap();
        let f1_unavailable = list_unavailable["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["entityId"] == "FEAT-001")
            .unwrap();
        assert_eq!(
            f1_unavailable["latest"]["currentReason"],
            "project_unavailable"
        );
    }

    #[test]
    fn cr208_schema_check_constraints_reject_dirty_rows() {
        let conn = memory_conn();
        assert!(conn
            .execute(
                "INSERT INTO requirement_reverse_origin (projectId,entityId,origin,firstRunId,firstWrittenAt,lastRunId,lastWrittenAt,lastWriteAction,docHashAtWrite,createdAt) VALUES ('p','FEAT-001','manual','r','t','r','t','create','h','t')",
                [],
            )
            .is_err());
        assert!(conn
            .execute(
                "INSERT INTO requirement_reverse_score (projectId,entityId,runId,nodeRunId,documentHash,status,score,createdAt) VALUES ('p','FEAT-001','r','n','h','scored',101,'t')",
                [],
            )
            .is_err());
        assert!(conn
            .execute(
                "INSERT INTO requirement_reverse_score (projectId,entityId,runId,nodeRunId,documentHash,status,createdAt) VALUES ('p','FEAT-001','r','n','h','pending','t')",
                [],
            )
            .is_err());
    }
}
