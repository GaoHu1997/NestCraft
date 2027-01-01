use super::{engine, files, flow, store, types::*};
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// CR-136 v3 验收出口与阶段值。阶段值只写入 orchestration_acceptance_round，
/// 不写入受约束的 orchestration_run.status。
pub(super) const ACCEPTANCE_PORT: &str = "acceptance_report:v1";
pub(super) const REVIEW_PARTITION_NODE_PREFIX: &str = "__r11_partition_";
const DEFAULT_MAX_ACCEPTANCE_ROUNDS: u64 = 3;

pub fn create(
    conn: &Connection,
    pid: &str,
    flow_id: &str,
    trigger: &str,
    planned: Option<i64>,
    snapshots: Value,
) -> Result<String, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let id = match create_inner(&tx, pid, flow_id, trigger, planned, snapshots) {
        Ok(id) => id,
        Err(error) => {
            if error.starts_with("RUN_DROPPED") {
                tx.commit().map_err(|e| e.to_string())?;
            }
            return Err(error);
        }
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

/// 节点尝试的只读会话消息。消息只追加，重试写新的 nodeRunId，不覆盖历史。
pub fn append_messages(
    conn: &Connection,
    pid: &str,
    rid: &str,
    node_run_id: &str,
    messages: &[(String, String, Value)],
) -> Result<(), String> {
    if messages.is_empty() {
        return Ok(());
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_node_run WHERE id=?1 AND projectId=?2 AND runId=?3)",
            params![node_run_id, pid, rid],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !exists {
        return Err("节点尝试不存在或不属于当前运行".into());
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    // 同一节点尝试内的产物修正会产生多次 CLI 调用；消息只能追加在既有序号之后，
    // 不能从 1 重来，否则 INSERT OR IGNORE 会静默丢掉修正过程。
    let next_seq: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(seq),0) FROM orchestration_node_message WHERE projectId=?1 AND runId=?2 AND nodeRunId=?3",
            params![pid, rid, node_run_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    for (index, (role, content, meta)) in messages.iter().enumerate() {
        tx.execute(
            "INSERT OR IGNORE INTO orchestration_node_message(id,projectId,runId,nodeRunId,seq,role,content,metaJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                new_id("flownode_message"),
                pid,
                rid,
                node_run_id,
                next_seq + (index as i64) + 1,
                role,
                content,
                meta.to_string(),
                now_ms()
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())
}

pub fn messages(
    conn: &Connection,
    pid: &str,
    rid: &str,
    node_run_id: &str,
) -> Result<Vec<NodeMessage>, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_node_run WHERE id=?1 AND projectId=?2 AND runId=?3)",
            params![node_run_id, pid, rid],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !exists {
        return Err("节点尝试不存在或不属于当前运行".into());
    }
    let mut query = conn
        .prepare("SELECT id,runId,nodeRunId,seq,role,content,COALESCE(metaJson,'{}'),createdAt FROM orchestration_node_message WHERE projectId=?1 AND runId=?2 AND nodeRunId=?3 ORDER BY seq")
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map(params![pid, rid, node_run_id], |row| {
            let meta: String = row.get(6)?;
            Ok(NodeMessage {
                id: row.get(0)?,
                run_id: row.get(1)?,
                node_run_id: row.get(2)?,
                seq: row.get(3)?,
                role: row.get(4)?,
                content: row.get(5)?,
                meta: serde_json::from_str(&meta).unwrap_or_else(|_| json!({})),
                created_at: row.get(7)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}
pub(crate) fn create_inner(
    conn: &Connection,
    pid: &str,
    flow_id: &str,
    trigger: &str,
    planned: Option<i64>,
    snapshots: Value,
) -> Result<String, String> {
    let flow = flow::get(conn, pid, flow_id)?;
    let version = flow
        .summary
        .published_version_id
        .as_ref()
        .ok_or("请先发布流程再运行")?;
    store::version_access(conn, pid, version)?;
    let def = flow.published_definition.as_ref().ok_or("已发布版本缺失")?;
    if !matches!(trigger, "manual" | "cron" | "catchup") {
        return Err("触发来源无效".into());
    }
    if let Some(t) = planned {
        if let Some(id)=conn.query_row("SELECT id FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND plannedAt=?3",params![pid,flow_id,t],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())? {return Ok(id);}
    }
    let config = start_config(def);
    let status = initial_status(conn, pid, flow_id, trigger, planned, &config)?;
    let now = now_ms();
    let id = new_id("flowrun");
    let edge_states: serde_json::Map<_, _> = def
        .edges
        .iter()
        .map(|e| (e.id.clone(), json!("pending")))
        .collect();
    conn.execute("INSERT INTO orchestration_run(id,projectId,flowId,versionId,trigger,plannedAt,startedAt,status,edgesJson,inputSnapshotsJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11)",params![id,pid,flow_id,version,trigger,planned,if status=="running"{Some(now)}else{None},status,Value::Object(edge_states).to_string(),snapshots.to_string(),now]).map_err(|e|e.to_string())?;
    for n in &def.nodes {
        insert_node(conn, pid, &id, n, 1)?;
    }
    super::collaboration::freeze_baseline(conn, pid, &id, def)?;
    store::event(
        conn,
        pid,
        Some(flow_id),
        Some(&id),
        None,
        "run_created",
        json!({"trigger":trigger,"plannedAt":planned,"status":status,"versionId":version}),
    )?;
    Ok(id)
}
pub(crate) fn initial_status(
    conn: &Connection,
    pid: &str,
    flow_id: &str,
    trigger: &str,
    planned: Option<i64>,
    config: &Value,
) -> Result<&'static str, String> {
    let (active, queued): (i64, i64) = conn.query_row(
        "SELECT COUNT(CASE WHEN status<>'queued' THEN 1 END),COUNT(CASE WHEN status='queued' THEN 1 END) FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND status IN ('running','waiting_human','stopping','queued')",
        params![pid, flow_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).map_err(|error| error.to_string())?;
    if active == 0 && queued == 0 {
        return Ok("running");
    }
    let skip = cfg_str(config, "overlap", "skip") == "skip";
    if !skip && queued < cfg_u64(config, "queueLimit", 1) as i64 {
        return Ok("queued");
    }
    store::event(
        conn,
        pid,
        Some(flow_id),
        None,
        None,
        "run_dropped",
        json!({
            "trigger":trigger, "plannedAt":planned, "reason":if skip {"运行中跳过本次"} else {"排队上限已满"}
        }),
    )?;
    Err("RUN_DROPPED：运行中或队列已满，本次已丢弃并留痕".into())
}
pub(crate) fn insert_node(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node: &FlowNode,
    attempt: i64,
) -> Result<String, String> {
    let now = now_ms();
    let id = new_id("flownode");
    conn.execute("INSERT INTO orchestration_node_run(id,projectId,runId,nodeId,type,status,attempt,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,'pending',?6,?7,?7)",params![id,pid,run_id,node.id,node.kind,attempt,now]).map_err(|e|e.to_string())?;
    Ok(id)
}

pub(super) fn next_model_retry_at(
    failed_attempt: i64,
    now: i64,
    deadline: i64,
    error: &str,
) -> Option<i64> {
    crate::commands::cli_retry::next_retry_at(failed_attempt, now, deadline, error)
}

pub(super) fn retry_after_delay_ms(error: &str, now: i64) -> Option<i64> {
    crate::commands::cli_retry::retry_after_delay_ms(error, now)
}

pub(super) fn insert_retry_node(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node: &FlowNode,
    attempt: i64,
    retry_at: i64,
    failure_class: &str,
) -> Result<String, String> {
    if retry_at <= now_ms() || failure_class.trim().is_empty() {
        return Err("model_retry_invalid：重试时间或失败类别无效".into());
    }
    let id = insert_node(conn, pid, run_id, node, attempt)?;
    let artifact = json!({
        "kind":"automatic_model_retry",
        "retryAt":retry_at,
        "failureClass":failure_class,
        "policy":"bounded-exponential-backoff-v1"
    });
    let changed = conn
        .execute(
            "UPDATE orchestration_node_run SET artifactJson=?1,reason=?2,updatedAt=?3
         WHERE id=?4 AND projectId=?5 AND runId=?6 AND attempt=?7 AND status='pending'",
            params![
                artifact.to_string(),
                format!("暂态模型错误，计划于 {retry_at} 自动重试"),
                now_ms(),
                id,
                pid,
                run_id,
                attempt
            ],
        )
        .map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err("model_retry_invalid：无法保存重试计划".into());
    }
    Ok(id)
}

fn retry_is_due(artifact: Option<&Value>, now: i64) -> bool {
    if artifact.is_some_and(|value| value["kind"] == "automatic_model_retry") {
        if let Some(retry_at) = artifact.and_then(|value| value["retryAt"].as_i64()) {
            return now >= retry_at;
        }
    }
    true
}

const AUTOMATIC_RECONCILE_STARTED: &str = "reverse_automatic_reconcile_started";
const AUTOMATIC_RECONCILE_COMPLETED: &str = "reverse_automatic_reconcile_completed";

fn automatic_reconcile_binding(node: &NodeRun) -> Option<String> {
    if node.node_id != "extract"
        || node.status != "succeeded"
        || node.config["candidateMode"] != "auto-register"
        || node.config["resultAction"] != "register-requirements"
    {
        return None;
    }
    let artifact = node.artifact.as_ref()?;
    if !artifact["validationError"].is_null() {
        return None;
    }
    if artifact["kind"] == "reverse_no_facts" {
        let no_facts = &artifact["noFacts"];
        let expected = artifact["noFactsHandoff"]["hash"].as_str()?;
        let body = node.output.as_deref()?.parse::<Value>().ok()?;
        if no_facts["kind"] != "reverse_no_facts"
            || no_facts["schemaVersion"].as_u64() != Some(1)
            || artifact["registrationState"] != "not_applicable"
            || body != *no_facts
            || expected != store::hash(no_facts.to_string())
        {
            return None;
        }
        return Some(expected.to_owned());
    }
    queried_candidate(&node.node_id, node.output.as_deref(), artifact)?;
    candidate_artifact_hash(artifact)
}

fn project_automatic_reconcile(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node: &mut NodeRun,
) -> Result<(), String> {
    let Some(candidate_hash) = automatic_reconcile_binding(node) else {
        return Ok(());
    };
    let receipt: Option<String> = conn
        .query_row(
            "SELECT payloadJson FROM orchestration_event
             WHERE projectId=?1 AND runId=?2 AND nodeRunId=?3 AND eventType=?4
             AND json_extract(payloadJson,'$.attempt')=?5
             AND json_extract(payloadJson,'$.candidateHash')=?6
             ORDER BY seq DESC LIMIT 1",
            params![
                pid,
                run_id,
                node.id,
                AUTOMATIC_RECONCILE_COMPLETED,
                node.attempt,
                candidate_hash
            ],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some(receipt) = receipt {
        let receipt: Value = serde_json::from_str(&receipt).map_err(|error| error.to_string())?;
        if matches!(
            receipt["receipt"]["state"].as_str(),
            Some("succeeded" | "partial")
        ) {
            if let Some(artifact) = node.artifact.as_mut().and_then(Value::as_object_mut) {
                artifact.insert("automaticReconcile".into(), receipt["receipt"].clone());
            }
        }
    }
    Ok(())
}

fn reconcile_automatic_candidate(conn: &Connection, detail: &RunDetail) -> Result<bool, String> {
    if !detail.definition.uses_reverse_v6_contract() {
        return Ok(false);
    }
    let Some((node, candidate_hash)) = detail.nodes.iter().find_map(|node| {
        automatic_reconcile_binding(node).map(|candidate_hash| (node, candidate_hash))
    }) else {
        return Ok(false);
    };
    if node.artifact.as_ref().is_some_and(|artifact| {
        matches!(
            artifact["automaticReconcile"]["state"].as_str(),
            Some("succeeded" | "partial")
        )
    }) {
        return Ok(false);
    }
    let pid = &detail.summary.project_id;
    let run_id = &detail.summary.id;
    let started: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_event
             WHERE projectId=?1 AND runId=?2 AND nodeRunId=?3 AND eventType=?4
             AND json_extract(payloadJson,'$.attempt')=?5
             AND json_extract(payloadJson,'$.candidateHash')=?6)",
            params![
                pid,
                run_id,
                node.id,
                AUTOMATIC_RECONCILE_STARTED,
                node.attempt,
                candidate_hash
            ],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !started {
        store::event(
            conn,
            pid,
            Some(&detail.summary.flow_id),
            Some(run_id),
            Some(&node.id),
            AUTOMATIC_RECONCILE_STARTED,
            json!({"attempt":node.attempt,"candidateHash":candidate_hash}),
        )?;
    }
    let artifact = node.artifact.as_ref().ok_or("逆向结果工件缺失")?;
    let mut receipt = if artifact["kind"] == "reverse_no_facts" {
        let summary = &artifact["noFacts"];
        json!({
            "projectId":pid,
            "runId":run_id,
            "state":"partial",
            "reason":summary["reason"],
            "noVerifiedFacts":true,
            "coverage":summary["coverage"],
            "registration":summary["registration"],
            "actionCoverage":summary["actionCoverage"],
            "plans":[],
            "targets":[],
            "automatic":{"created":0,"updated":0,"reused":0,"needsReview":[],
                "readBack":false,"batchCount":0,"partial":true}
        })
    } else {
        match super::reverse_reconcile_store::automatic_reconcile(conn, pid, run_id) {
            Ok(receipt) => receipt,
            Err(error) => json!({
                "projectId":pid,
                "runId":run_id,
                "state":"partial",
                "error":error,
                "plans":[],
                "targets":[],
                "automatic":{"created":0,"updated":0,"reused":0,"needsReview":[{"reason":error}],
                    "readBack":false,"batchCount":0,"partial":true}
            }),
        }
    };
    if let Some(candidate) = queried_candidate(&node.node_id, node.output.as_deref(), artifact) {
        let validation = &candidate["validation"];
        let gaps = validation["gaps"].as_array().cloned().unwrap_or_default();
        let status = validation["status"].as_str().unwrap_or("partial");
        receipt["coverage"] = json!({
            "status":status,
            "gaps":gaps,
            "metrics":validation["metrics"]
        });
        if detail.definition.uses_reverse_quality_contract() {
            receipt["actionCoverage"] = candidate["actionCoverage"].clone();
            receipt["aggregation"] = candidate["aggregation"].clone();
        }
        if status != "valid" || !gaps.is_empty() {
            receipt["state"] = json!("partial");
            receipt["automatic"]["partial"] = json!(true);
        }
    }
    if detail.definition.uses_reverse_quality_contract() {
        let persisted = persist_requirement_summary(
            &files::root(&store::project(conn, pid, None)?)?,
            run_id,
            node.attempt,
            &receipt,
        );
        match persisted {
            Ok(Some(reference)) => receipt["requirementSummaryArtifact"] = reference,
            Ok(None) => {}
            Err(error) => {
                receipt["state"] = json!("partial");
                receipt["automatic"]["partial"] = json!(true);
                receipt["requirementSummaryError"] = json!(error);
            }
        }
    }
    store::event(
        conn,
        pid,
        Some(&detail.summary.flow_id),
        Some(run_id),
        Some(&node.id),
        AUTOMATIC_RECONCILE_COMPLETED,
        json!({"attempt":node.attempt,"candidateHash":candidate_hash,"receipt":receipt}),
    )?;
    Ok(true)
}

fn persist_requirement_summary(
    root: &std::path::Path,
    run_id: &str,
    attempt: i64,
    receipt: &Value,
) -> Result<Option<Value>, String> {
    let Some(summary) = receipt["requirementSummary"].as_str() else {
        return Ok(None);
    };
    let relative = std::path::PathBuf::from(".nestcraft/orchestration-runs")
        .join(run_id)
        .join("summaries");
    files::ensure_directory(root, &relative)?;
    let path = relative.join(format!("requirements-{attempt}.md"));
    let path_text = path
        .to_str()
        .ok_or("逆向汇总路径不是UTF-8")?
        .replace('\\', "/");
    let target = files::checked_path(root, &path_text)?;
    super::run_memory::write_atomic(&target, summary)?;
    let read_back = std::fs::read_to_string(&target).map_err(|error| error.to_string())?;
    if read_back != summary {
        return Err("逆向汇总落盘回读不一致".into());
    }
    Ok(Some(
        json!({"kind":"requirement_summary","path":path_text,"hash":store::hash(read_back),"readBack":true}),
    ))
}

/// CR-227：运行详情的读取视图。`Full` 保持既有完整返回；`Light` 只返回状态、配置与摘要，
/// 节点输出正文、输入正文、产物与评审会话按节点尝试由 `node_get` 按需读取，事件列表不随首屏返回。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunView {
    Full,
    Light,
}

impl RunView {
    pub fn parse(value: Option<&str>) -> Self {
        match value.map(str::trim) {
            Some("light") => RunView::Light,
            _ => RunView::Full,
        }
    }
    fn light(self) -> bool {
        self == RunView::Light
    }
}

pub fn get(conn: &Connection, pid: &str, id: &str) -> Result<RunDetail, String> {
    get_view(conn, pid, id, RunView::Full)
}

/// CR-227：轻量运行详情（首屏）；与完整详情结构一致，节点大字段为 null、events 为空。
pub fn get_light(conn: &Connection, pid: &str, id: &str) -> Result<RunDetail, String> {
    get_view(conn, pid, id, RunView::Light)
}

fn run_executor_overrides(
    conn: &Connection,
    pid: &str,
    id: &str,
) -> Result<Vec<(String, i64, NodeExecutorOverride)>, String> {
    let mut query = conn
        .prepare("SELECT nodeId,fromAttempt,cli,providerId,model,effort,permission FROM orchestration_run_node_executor WHERE projectId=?1 AND runId=?2 ORDER BY fromAttempt")
        .map_err(|e| e.to_string())?;
    let items = query
        .query_map(params![pid, id], |r| {
            let node_id: String = r.get(0)?;
            Ok((
                node_id.clone(),
                r.get::<_, i64>(1)?,
                NodeExecutorOverride {
                    node_id,
                    cli: r.get(2)?,
                    provider_id: r.get(3)?,
                    model: r.get(4)?,
                    effort: r.get(5)?,
                    permission: r.get(6)?,
                },
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(items)
}

/// CR-222：合并运行级执行器覆盖；只作用于 attempt >= fromAttempt 的尝试，历史尝试保持原配置，
/// 发布版本 definitionJson 不变。
fn apply_run_executor_overrides(
    node: &mut NodeRun,
    executor_overrides: &[(String, i64, NodeExecutorOverride)],
) {
    if let Some((_, _, entry)) = executor_overrides
        .iter()
        .filter(|(node_id, from_attempt, _)| {
            node_id == &node.node_id && *from_attempt <= node.attempt
        })
        .max_by_key(|(_, from_attempt, _)| *from_attempt)
    {
        apply_executor_override(&mut node.config, entry);
    }
}

pub fn get_view(
    conn: &Connection,
    pid: &str,
    id: &str,
    view: RunView,
) -> Result<RunDetail, String> {
    store::project(conn, pid, None)?;
    let light = view.light();
    let (summary, definition, edges): (RunSummary, String, String) = conn
        .query_row(
            "SELECT r.id,r.projectId,r.flowId,f.name,r.versionId,v.versionNo,r.trigger,r.status,r.completionLevel,r.plannedAt,r.startedAt,r.endedAt,r.createdAt,r.reason,v.definitionJson,r.edgesJson FROM orchestration_run r JOIN orchestration_flow f ON f.id=r.flowId AND f.projectId=r.projectId JOIN orchestration_flow_version v ON v.id=r.versionId AND v.projectId=r.projectId WHERE r.projectId=?1 AND r.id=?2",
            params![pid, id],
            |row| {
                let stored_status: String = row.get(7)?;
                let completion_level: String = row.get(8)?;
                let status = if stored_status == "succeeded" && completion_level == "partial" {
                    "partial".to_owned()
                } else {
                    stored_status
                };
                Ok((
                    RunSummary {
                        id: row.get(0)?,
                        project_id: row.get(1)?,
                        flow_id: row.get(2)?,
                        name: row.get(3)?,
                        version_id: row.get(4)?,
                        version_no: row.get(5)?,
                        trigger: row.get(6)?,
                        status,
                        completion_level,
                        planned_at: row.get(9)?,
                        started_at: row.get(10)?,
                        ended_at: row.get(11)?,
                        created_at: row.get(12)?,
                        reason: row.get(13)?,
                        completed: 0,
                        total: 0,
                        tokens: None,
                        cost: None,
                    },
                    row.get(14)?,
                    row.get(15)?,
                ))
            },
        )
        .map_err(|_| "运行不存在或不属于本项目".to_string())?;
    let definition: FlowDefinition =
        serde_json::from_str(&definition).map_err(|e| e.to_string())?;
    let definition = super::plan_patch::definition(conn, pid, id, definition)?;
    let frozen_specs = super::plan_patch::frozen_specs(conn, pid, id)?;
    // CR-227：轻量视图不在首屏读取 outputText／inputText／artifactJson 三个大字段。
    let sql = if light {
        "SELECT id,nodeId,type,status,attempt,reason,failureClass,startedAt,endedAt,executionTaskId,executionAttemptId,NULL,NULL,consumedJson,usageJson,NULL FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 ORDER BY attempt,nodeId"
    } else {
        "SELECT id,nodeId,type,status,attempt,reason,failureClass,startedAt,endedAt,executionTaskId,executionAttemptId,outputText,inputText,consumedJson,usageJson,artifactJson FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 ORDER BY attempt,nodeId"
    };
    let mut q = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = q
        .query_map(params![pid, id], |r| {
            let nid: String = r.get(1)?;
            let row_id: String = r.get(0)?;
            let spec = frozen_specs
                .get(&row_id)
                .or_else(|| definition.nodes.iter().find(|n| n.id == nid));
            let consumed: String = r.get(13)?;
            let usage: String = r.get(14)?;
            let artifact: Option<String> = r.get(15)?;
            Ok(NodeRun {
                id: r.get(0)?,
                node_id: nid.clone(),
                title: spec.map(|n| n.title.clone()).unwrap_or(nid),
                kind: r.get(2)?,
                status: r.get(3)?,
                attempt: r.get(4)?,
                reason: r.get(5)?,
                failure_class: r.get(6)?,
                started_at: r.get(7)?,
                ended_at: r.get(8)?,
                execution_task_id: r.get(9)?,
                execution_attempt_id: r.get(10)?,
                output: r.get(11)?,
                input: r.get(12)?,
                consumed: serde_json::from_str(&consumed).unwrap_or(json!([])),
                usage: serde_json::from_str(&usage).unwrap_or_default(),
                config: spec.map(|n| n.config.clone()).unwrap_or(json!({})),
                artifact: artifact.and_then(|s| serde_json::from_str(&s).ok()),
                review: None,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(q);
    // v3 分区评审的内部尝试不进入运行投影，避免被调度器当作独立节点或污染节点历史。
    let mut rows: Vec<NodeRun> = rows
        .into_iter()
        .filter(|node| !node.node_id.starts_with(REVIEW_PARTITION_NODE_PREFIX))
        .collect();
    let executor_overrides = run_executor_overrides(conn, pid, id)?;
    if !executor_overrides.is_empty() {
        for node in &mut rows {
            apply_run_executor_overrides(node, &executor_overrides);
        }
    }
    let mut latest = std::collections::BTreeMap::new();
    for n in &rows {
        latest.insert(n.node_id.clone(), n.id.clone());
    }
    let mut nodes = vec![];
    let mut history = vec![];
    for mut n in rows {
        if !light {
            project_automatic_reconcile(conn, pid, id, &mut n)?;
            if n.kind == "review" {
                n.review = super::review::get(conn, pid, &n.id)?
                    .map(|r| serde_json::to_value(r).unwrap_or(Value::Null));
            }
        }
        if latest.get(&n.node_id) == Some(&n.id) {
            nodes.push(n);
        } else {
            history.push(n);
        }
    }
    nodes.sort_by_key(|n| {
        definition
            .nodes
            .iter()
            .position(|s| s.id == n.node_id)
            .unwrap_or(usize::MAX)
    });
    let mut summary = summary;
    summary.total = nodes.len() as i64;
    summary.completed = nodes.iter().filter(|n| terminal(&n.status)).count() as i64;
    let (tokens,unknown,cost,cost_unknown):(Option<i64>,i64,Option<f64>,i64)=conn.query_row("SELECT SUM(inputTokens+outputTokens),SUM(CASE WHEN inputTokens IS NULL OR outputTokens IS NULL THEN 1 ELSE 0 END),SUM(cost),SUM(CASE WHEN cost IS NULL THEN 1 ELSE 0 END) FROM orchestration_usage WHERE projectId=?1 AND runId=?2",params![pid,id],|r|Ok((r.get(0)?,r.get::<_,Option<i64>>(1)?.unwrap_or(0),r.get(2)?,r.get::<_,Option<i64>>(3)?.unwrap_or(0)))).map_err(|e|e.to_string())?;
    summary.tokens = if unknown > 0 {
        None
    } else {
        tokens.and_then(|n| u64::try_from(n).ok())
    };
    summary.cost = if cost_unknown > 0 { None } else { cost };
    let mut events = Vec::new();
    if !light {
        let mut events_q=conn.prepare("SELECT seq,eventType,payloadJson,createdAt FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType<>'reverse_fact_group_checkpoint' AND (nodeRunId IS NULL OR nodeRunId NOT LIKE '__r11_partition_%') ORDER BY seq DESC LIMIT 300").map_err(|e|e.to_string())?;
        events=events_q.query_map(params![pid,id],|r|{let p:String=r.get(2)?;Ok(json!({"seq":r.get::<_,i64>(0)?,"type":r.get::<_,String>(1)?,"payload":serde_json::from_str::<Value>(&p).unwrap_or(Value::Null),"createdAt":r.get::<_,i64>(3)?}))}).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        events.reverse();
    }
    let acceptance = acceptance_state(conn, pid, id)?;
    Ok(RunDetail {
        summary,
        definition,
        nodes,
        history,
        events,
        edges: serde_json::from_str(&edges).map_err(|e| e.to_string())?,
        acceptance,
    })
}

/// CR-227：按节点尝试读取完整详情（输出正文、输入正文、产物与评审会话），供节点浮层与会话按需加载。
/// 归属校验失败返回明确错误；标题与配置来自该运行版本定义并合并运行级执行器覆盖，与 `get_view` 一致。
pub fn node_get(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node_run_id: &str,
) -> Result<NodeRun, String> {
    store::project(conn, pid, None)?;
    let definition_json: String = conn
        .query_row(
            "SELECT v.definitionJson FROM orchestration_run r JOIN orchestration_flow_version v ON v.id=r.versionId AND v.projectId=r.projectId WHERE r.projectId=?1 AND r.id=?2",
            params![pid, run_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("节点尝试不存在或不属于当前运行")?;
    let definition: FlowDefinition =
        serde_json::from_str(&definition_json).map_err(|e| e.to_string())?;
    let definition = super::plan_patch::definition(conn, pid, run_id, definition)?;
    let frozen_specs = super::plan_patch::frozen_specs(conn, pid, run_id)?;
    let mut node = conn
        .query_row(
            "SELECT id,nodeId,type,status,attempt,reason,failureClass,startedAt,endedAt,executionTaskId,executionAttemptId,outputText,inputText,consumedJson,usageJson,artifactJson FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 AND id=?3",
            params![pid, run_id, node_run_id],
            |r| {
                let nid: String = r.get(1)?;
                let spec = frozen_specs.get(node_run_id).or_else(||definition.nodes.iter().find(|n| n.id == nid));
                let consumed: String = r.get(13)?;
                let usage: String = r.get(14)?;
                let artifact: Option<String> = r.get(15)?;
                Ok(NodeRun {
                    id: r.get(0)?,
                    node_id: nid.clone(),
                    title: spec.map(|n| n.title.clone()).unwrap_or(nid),
                    kind: r.get(2)?,
                    status: r.get(3)?,
                    attempt: r.get(4)?,
                    reason: r.get(5)?,
                    failure_class: r.get(6)?,
                    started_at: r.get(7)?,
                    ended_at: r.get(8)?,
                    execution_task_id: r.get(9)?,
                    execution_attempt_id: r.get(10)?,
                    output: r.get(11)?,
                    input: r.get(12)?,
                    consumed: serde_json::from_str(&consumed).unwrap_or(json!([])),
                    usage: serde_json::from_str(&usage).unwrap_or_default(),
                    config: spec.map(|n| n.config.clone()).unwrap_or(json!({})),
                    artifact: artifact.and_then(|s| serde_json::from_str(&s).ok()),
                    review: None,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .filter(|node: &NodeRun| !node.node_id.starts_with(REVIEW_PARTITION_NODE_PREFIX))
        .ok_or("节点尝试不存在或不属于当前运行")?;
    let executor_overrides = run_executor_overrides(conn, pid, run_id)?;
    if !executor_overrides.is_empty() {
        apply_run_executor_overrides(&mut node, &executor_overrides);
    }
    project_automatic_reconcile(conn, pid, run_id, &mut node)?;
    if node.kind == "review" {
        node.review = super::review::get(conn, pid, &node.id)?
            .map(|r| serde_json::to_value(r).unwrap_or(Value::Null));
    }
    Ok(node)
}

/// CR-227：把完整运行详情裁剪为轻量首屏结构（节点输出/输入/产物/评审为 null、事件为空），
/// 供命令层在保持内部完整计算的前提下返回轻量结果。
pub fn lighten(mut detail: RunDetail) -> RunDetail {
    for node in detail.nodes.iter_mut().chain(detail.history.iter_mut()) {
        node.output = None;
        node.input = None;
        node.artifact = None;
        node.review = None;
    }
    detail.events = Vec::new();
    detail
}

pub fn list(
    conn: &Connection,
    pid: &str,
    flow_id: Option<&str>,
    status: Option<&str>,
    limit: usize,
) -> Result<Vec<RunSummary>, String> {
    store::project(conn, pid, None)?;
    let sql = "
        SELECT
            r.id,
            r.projectId,
            r.flowId,
            f.name,
            r.versionId,
            v.versionNo,
            r.trigger,
            r.status,
            r.completionLevel,
            r.plannedAt,
            r.startedAt,
            r.endedAt,
            r.createdAt,
            r.reason,
            (
                SELECT COUNT(*)
                FROM orchestration_node_run n
                WHERE n.projectId = r.projectId
                  AND n.runId = r.id
                  AND substr(n.nodeId, 1, 16) <> '__r11_partition_'
                  AND NOT EXISTS (
                      SELECT 1 FROM orchestration_node_run n2
                      WHERE n2.projectId = n.projectId
                        AND n2.runId = n.runId
                        AND n2.nodeId = n.nodeId
                        AND (n2.attempt > n.attempt OR (n2.attempt = n.attempt AND n2.rowid > n.rowid))
                  )
            ) AS total_nodes,
            (
                SELECT COUNT(*)
                FROM orchestration_node_run n
                WHERE n.projectId = r.projectId
                  AND n.runId = r.id
                  AND substr(n.nodeId, 1, 16) <> '__r11_partition_'
                  AND n.status IN ('succeeded', 'failed', 'cancelled', 'skipped', 'blocked')
                  AND NOT EXISTS (
                      SELECT 1 FROM orchestration_node_run n2
                      WHERE n2.projectId = n.projectId
                        AND n2.runId = n.runId
                        AND n2.nodeId = n.nodeId
                        AND (n2.attempt > n.attempt OR (n2.attempt = n.attempt AND n2.rowid > n.rowid))
                  )
            ) AS completed_nodes,
            (SELECT SUM(u.inputTokens + u.outputTokens) FROM orchestration_usage u WHERE u.projectId = r.projectId AND u.runId = r.id) AS total_tokens,
            (SELECT COALESCE(SUM(CASE WHEN u.inputTokens IS NULL OR u.outputTokens IS NULL THEN 1 ELSE 0 END), 0) FROM orchestration_usage u WHERE u.projectId = r.projectId AND u.runId = r.id) AS unknown_tokens,
            (SELECT SUM(u.cost) FROM orchestration_usage u WHERE u.projectId = r.projectId AND u.runId = r.id) AS total_cost,
            (SELECT COALESCE(SUM(CASE WHEN u.cost IS NULL THEN 1 ELSE 0 END), 0) FROM orchestration_usage u WHERE u.projectId = r.projectId AND u.runId = r.id) AS unknown_cost
        FROM orchestration_run r
        JOIN orchestration_flow f ON f.id = r.flowId AND f.projectId = r.projectId
        JOIN orchestration_flow_version v ON v.id = r.versionId AND v.projectId = r.projectId
        WHERE r.projectId = ?1
          AND (?2 IS NULL OR r.flowId = ?2)
          AND (
              ?3 IS NULL
              OR (r.status = ?3 AND (?3 <> 'succeeded' OR r.completionLevel = 'complete'))
              OR (?3 = 'partial' AND r.status = 'succeeded' AND r.completionLevel = 'partial')
          )
        ORDER BY r.createdAt DESC
        LIMIT ?4";
    let mut q = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = q
        .query_map(
            params![pid, flow_id, status, limit.min(100) as i64],
            |row| {
                let stored_status: String = row.get(7)?;
                let completion_level: String = row.get(8)?;
                let display_status =
                    if stored_status == "succeeded" && completion_level == "partial" {
                        "partial".to_owned()
                    } else {
                        stored_status
                    };
                let tokens: Option<i64> = row.get(16)?;
                let unknown_tokens: i64 = row.get(17)?;
                let cost: Option<f64> = row.get(18)?;
                let unknown_cost: i64 = row.get(19)?;
                Ok(RunSummary {
                    id: row.get(0)?,
                    project_id: row.get(1)?,
                    flow_id: row.get(2)?,
                    name: row.get(3)?,
                    version_id: row.get(4)?,
                    version_no: row.get(5)?,
                    trigger: row.get(6)?,
                    status: display_status,
                    completion_level,
                    planned_at: row.get(9)?,
                    started_at: row.get(10)?,
                    ended_at: row.get(11)?,
                    created_at: row.get(12)?,
                    reason: row.get(13)?,
                    total: row.get(14)?,
                    completed: row.get(15)?,
                    tokens: if unknown_tokens > 0 {
                        None
                    } else {
                        tokens.and_then(|n| u64::try_from(n).ok())
                    },
                    cost: if unknown_cost > 0 { None } else { cost },
                })
            },
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}
pub fn update_node(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node_id: &str,
    status: &str,
    reason: Option<&str>,
    failure: Option<&str>,
    output: Option<&str>,
) -> Result<bool, String> {
    let current:(String,String,i64)=conn.query_row("SELECT nodeId,status,attempt FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 AND id=?3",params![pid,run_id,node_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"节点尝试不存在")?;
    let latest:i64=conn.query_row("SELECT MAX(attempt) FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 AND nodeId=?3",params![pid,run_id,current.0],|r|r.get(0)).map_err(|e|e.to_string())?;
    if latest != current.2 || terminal(&current.1) {
        store::event(
            conn,
            pid,
            None,
            Some(run_id),
            Some(node_id),
            "late_result_ignored",
            json!({"status":status,"reason":reason}),
        )?;
        return Ok(false);
    }
    let now = now_ms();
    if status == "running" || terminal(status) {
        let detail = get(conn, pid, run_id)?;
        if super::collaboration::contract(&detail.definition)?.is_some() {
            if let Some(spec) = detail.definition.nodes.iter().find(|n| n.id == current.0) {
                super::plan_patch::freeze_spec(conn, pid, run_id, node_id, spec)?;
            }
        }
    }
    if status == "succeeded" {
        if let Some(text) = output {
            super::collaboration::publish_output(conn, pid, run_id, node_id, text)?;
        }
    }
    if status == "succeeded" {
        let detail = get(conn, pid, run_id)?;
        if let Some(node) = detail
            .nodes
            .iter()
            .find(|n| n.id == node_id && n.config["coordinationRole"] == "planner")
        {
            if super::collaboration::contract(&detail.definition)?.is_some() {
                let proposal = super::plan_patch::propose(
                    conn,
                    &detail,
                    node,
                    output.ok_or("PLAN_PATCH_OUTPUT_REQUIRED")?,
                )?;
                conn.execute("UPDATE orchestration_node_run SET status='waiting_human',reason='后续计划提案待批准',outputText=?1,updatedAt=?2 WHERE projectId=?3 AND id=?4",params![output,now,pid,node_id]).map_err(|e|e.to_string())?;
                store::event(
                    conn,
                    pid,
                    None,
                    Some(run_id),
                    Some(node_id),
                    "node_changed",
                    json!({"status":"waiting_human","proposalId":proposal}),
                )?;
                return Ok(true);
            }
        }
    }
    conn.execute("UPDATE orchestration_node_run SET status=?1,reason=?2,failureClass=?3,outputText=COALESCE(?4,outputText),startedAt=CASE WHEN ?1='running' THEN COALESCE(startedAt,?5) ELSE startedAt END,endedAt=?6,updatedAt=?5 WHERE projectId=?7 AND runId=?8 AND id=?9",params![status,reason,failure,output,now,if terminal(status){Some(now)}else{None},pid,run_id,node_id]).map_err(|e|e.to_string())?;
    store::event(
        conn,
        pid,
        None,
        Some(run_id),
        Some(node_id),
        "node_changed",
        json!({"from":current.1,"status":status,"reason":reason,"failureClass":failure,"attempt":current.2}),
    )?;
    Ok(true)
}
pub fn advance(conn: &Connection, pid: &str, id: &str) -> Result<RunDetail, String> {
    let mut detail = get(conn, pid, id)?;
    if !matches!(detail.summary.status.as_str(), "running" | "waiting_human") {
        return Ok(detail);
    }
    let snapshots = if detail
        .definition
        .nodes
        .iter()
        .any(|node| node.kind == "system")
    {
        input_snapshots(conn, &detail)?
    } else {
        Value::Null
    };
    for _ in 0..=detail.definition.nodes.len() {
        if reconcile_automatic_candidate(conn, &detail)? {
            detail = get(conn, pid, id)?;
        }
        let ui_skips = engine::ui_failure_skips(&detail.definition, &detail.nodes);
        if !ui_skips.is_empty() {
            for skip in ui_skips {
                let Some(target) = detail
                    .nodes
                    .iter()
                    .find(|node| node.id == skip.node_id)
                    .cloned()
                else {
                    continue;
                };
                let Some(spec) = detail
                    .definition
                    .nodes
                    .iter()
                    .find(|spec| spec.id == target.node_id)
                else {
                    continue;
                };
                let new_attempt = insert_node(conn, pid, id, spec, target.attempt + 1)?;
                update_node(
                    conn,
                    pid,
                    id,
                    &new_attempt,
                    "skipped",
                    skip.reason.as_deref(),
                    None,
                    None,
                )?;
            }
            detail = get(conn, pid, id)?;
        }
        let blocked = engine::blocked_without_blocking_upstream(&detail.definition, &detail.nodes);
        if !blocked.is_empty() {
            for node_id in blocked {
                let Some(previous) = detail
                    .nodes
                    .iter()
                    .find(|node| node.node_id == node_id)
                    .cloned()
                else {
                    continue;
                };
                let Some(spec) = detail
                    .definition
                    .nodes
                    .iter()
                    .find(|spec| spec.id == node_id)
                else {
                    continue;
                };
                insert_node(conn, pid, id, spec, previous.attempt + 1)?;
            }
            detail = get(conn, pid, id)?;
        }
        let now = now_ms();
        let project_root = store::project(conn, pid, None)?;
        let moves = engine::advance_at(
            std::path::Path::new(&project_root),
            &detail.definition,
            &detail.nodes,
            &snapshots,
        )
        .into_iter()
        .filter(|movement| {
            let node = detail.nodes.iter().find(|node| node.id == movement.node_id);
            retry_is_due(node.and_then(|node| node.artifact.as_ref()), now)
        })
        .collect::<Vec<_>>();
        if moves.is_empty() {
            if apply_returns(conn, &detail)? {
                detail = get(conn, pid, id)?;
                continue;
            }
            break;
        }
        for m in moves {
            let exhausted = selected_return(&detail.definition, m.output.as_deref())
                .map(|edge| {
                    let source = detail
                        .definition
                        .nodes
                        .iter()
                        .find(|node| node.id == edge.from)
                        .ok_or("退回判断节点不存在")?;
                    let count = return_count(conn, pid, id, &edge.id)?;
                    Ok::<bool, String>(count >= cfg_u64(&source.config, "maxReturns", 3))
                })
                .transpose()?
                .unwrap_or(false);
            if exhausted {
                let edge = selected_return(&detail.definition, m.output.as_deref())
                    .ok_or("退回线不存在")?;
                let source = detail
                    .definition
                    .nodes
                    .iter()
                    .find(|node| node.id == edge.from)
                    .ok_or("退回判断节点不存在")?;
                if cfg_str(&source.config, "onReturnLimit", "stop") == "continue" {
                    continue_after_return_limit(conn, &detail, &m.node_id, m.output.as_deref())?;
                    continue;
                }
                return stop_after_return_limit(conn, &detail, &m.node_id, m.output.as_deref());
            }
            update_node(
                conn,
                pid,
                id,
                &m.node_id,
                &m.status,
                m.reason.as_deref(),
                if m.status == "failed" {
                    Some("config_missing")
                } else {
                    None
                },
                m.output.as_deref(),
            )?;
        }
        detail = get(conn, pid, id)?;
        if apply_returns(conn, &detail)? {
            detail = get(conn, pid, id)?;
        }
    }
    let edges = serde_json::to_string(&engine::edge_states(&detail.definition, &detail.nodes))
        .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE orchestration_run SET edgesJson=?1,updatedAt=?2 WHERE id=?3 AND projectId=?4",
        params![edges, now_ms(), id, pid],
    )
    .map_err(|e| e.to_string())?;
    if let Some(status) = engine::outcome(&detail.nodes) {
        let reason = detail
            .nodes
            .iter()
            .filter_map(|node| node.reason.as_deref())
            .find(|reason| reason.starts_with("RETURN_LIMIT_REACHED"));
        let report_incomplete = super::refactor_report::applies(&detail.definition)
            && detail.nodes.iter().any(|node| {
                super::refactor_report::stage(node, "report")
                    && node
                        .artifact
                        .as_ref()
                        .is_none_or(|artifact| artifact["report"]["coverage"] != "complete")
            });
        set_status(
            conn,
            pid,
            id,
            if status == "succeeded" && report_incomplete {
                "partial"
            } else {
                status
            },
            reason,
        )?;
        if super::refactor_report::applies(&detail.definition) {
            super::refactor_report::schedule_settlement(pid, id);
        }
    }
    get(conn, pid, id)
}
fn selected_return<'a>(
    definition: &'a FlowDefinition,
    output: Option<&str>,
) -> Option<&'a FlowEdge> {
    let output: Value = serde_json::from_str(output?).ok()?;
    let selected = output["selectedEdgeId"].as_str()?;
    definition
        .edges
        .iter()
        .find(|edge| edge.id == selected && edge.is_return())
}
fn return_count(conn: &Connection, pid: &str, run_id: &str, edge_id: &str) -> Result<u64, String> {
    conn.query_row(
        "SELECT COUNT(*) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='return_applied' AND json_extract(payloadJson,'$.edgeId')=?3",
        params![pid, run_id, edge_id],
        |row| row.get(0),
    ).map_err(|error| error.to_string())
}

fn continue_after_return_limit(
    conn: &Connection,
    detail: &RunDetail,
    branch_id: &str,
    output: Option<&str>,
) -> Result<(), String> {
    let edge = selected_return(&detail.definition, output).ok_or("退回线不存在")?;
    let spec = detail
        .definition
        .nodes
        .iter()
        .find(|node| node.id == edge.from)
        .ok_or("退回判断节点不存在")?;
    let next = detail
        .definition
        .edges
        .iter()
        .find(|next| {
            if next.from != edge.from || next.is_return() {
                return false;
            }
            match next.condition.as_deref() {
                Some("true") => true,
                Some(text) if text.trim_start().starts_with('{') => {
                    serde_json::from_str::<Value>(text)
                        .ok()
                        .is_some_and(|condition| {
                            condition["version"] == 1
                                && condition["fallback"] == false
                                && condition["source"].is_object()
                                && condition["expectedType"] == "boolean"
                                && condition["op"] == "eq"
                                && condition["value"] == "true"
                        })
                }
                _ => false,
            }
        })
        .or_else(|| {
            detail.definition.edges.iter().find(|next| {
                next.from == edge.from
                    && !next.is_return()
                    && next.condition.as_deref().is_some_and(|text| {
                        serde_json::from_str::<Value>(text)
                            .ok()
                            .is_some_and(|condition| condition["fallback"] == true)
                    })
            })
        })
        .ok_or("config_missing：次数耗尽继续需要判断的正常后继")?;
    let review = detail
        .nodes
        .iter()
        .find(|node| node.node_id == cfg_str(&spec.config, "source", ""))
        .and_then(|node| node.output.as_deref())
        .ok_or("config_missing：缺少当前评审结论")?;
    let review: Value = serde_json::from_str(review).map_err(|error| error.to_string())?;
    let mut value: Value =
        serde_json::from_str(output.ok_or("缺少判断输出")?).map_err(|error| error.to_string())?;
    value["selectedEdgeId"] = json!(next.id);
    value["limitReached"] = json!(true);
    value["continued"] = json!(true);
    value["returnEdgeId"] = json!(edge.id);
    value["returnCount"] = json!(return_count(
        conn,
        &detail.summary.project_id,
        &detail.summary.id,
        &edge.id
    )?);
    value["reviewOutput"] = review.clone();
    value["verdict"] = review["verdict"].clone();
    value["issues"] = review["issues"].clone();
    let pid = &detail.summary.project_id;
    let run_id = &detail.summary.id;
    conn.execute_batch("SAVEPOINT orchestration_return_continue")
        .map_err(|error| error.to_string())?;
    let result = (|| {
        update_node(
            conn,
            pid,
            run_id,
            branch_id,
            "succeeded",
            Some(if super::refactor_report::applies(&detail.definition) {
                "定向补充次数已耗尽，保留完整报告与待核事项结束"
            } else {
                "评审未通过，返工次数已耗尽，携带未解决问题继续"
            }),
            None,
            Some(&value.to_string()),
        )?;
        store::event(
            conn,
            pid,
            Some(&detail.summary.flow_id),
            Some(run_id),
            Some(branch_id),
            "return_limit_continued",
            value,
        )?;
        Ok::<(), String>(())
    })();
    if let Err(error) = result {
        let _ = conn.execute_batch(
            "ROLLBACK TO orchestration_return_continue; RELEASE orchestration_return_continue",
        );
        return Err(error);
    }
    conn.execute_batch("RELEASE orchestration_return_continue")
        .map_err(|error| error.to_string())
}

const RETURN_LIMIT_REASON: &str =
    "RETURN_LIMIT_REACHED：评审退回次数已耗尽，已停止本次运行，请检查结论后再处理";

fn stop_after_return_limit(
    conn: &Connection,
    detail: &RunDetail,
    branch_id: &str,
    output: Option<&str>,
) -> Result<RunDetail, String> {
    let pid = &detail.summary.project_id;
    let run_id = &detail.summary.id;
    let edge = selected_return(&detail.definition, output).ok_or("退回线不存在")?;
    conn.execute_batch("SAVEPOINT orchestration_return_stop")
        .map_err(|error| error.to_string())?;
    let result = (|| {
        update_node(
            conn,
            pid,
            run_id,
            branch_id,
            "failed",
            Some(RETURN_LIMIT_REASON),
            Some("review_rejected"),
            output,
        )?;
        set_status(conn, pid, run_id, "stopping", Some(RETURN_LIMIT_REASON))?;
        // 先清除尚未派发的节点和人工等待，调度器不会在本轮继续启动并行支路。
        let stopping = get(conn, pid, run_id)?;
        for node in &stopping.nodes {
            if node.kind == "review" {
                super::review::cancel(conn, pid, &node.id, now_ms())?;
            }
            if node.id != branch_id && node.status != "running" && !terminal(&node.status) {
                update_node(
                    conn,
                    pid,
                    run_id,
                    &node.id,
                    "cancelled",
                    Some(RETURN_LIMIT_REASON),
                    Some("review_rejected"),
                    None,
                )?;
            }
        }
        store::event(
            conn,
            pid,
            Some(&detail.summary.flow_id),
            Some(run_id),
            Some(branch_id),
            "return_limit_reached",
            json!({"edgeId":edge.id,"targetNodeId":edge.to,"returnCount":return_count(conn,pid,run_id,&edge.id)?,"reason":RETURN_LIMIT_REASON}),
        )?;
        Ok::<(), String>(())
    })();
    if let Err(error) = result {
        let _ = conn.execute_batch(
            "ROLLBACK TO orchestration_return_stop; RELEASE orchestration_return_stop",
        );
        return Err(error);
    }
    conn.execute_batch("RELEASE orchestration_return_stop")
        .map_err(|error| error.to_string())?;
    super::runtime::stop(pid, Some(run_id));
    settle_stopping(conn, pid, run_id)
}

/// 调用方可以在每轮停止轮询中使用同一结算逻辑；仍有活动进程时保留 stopping。
/// 评审退回耗尽属于失败，不得被通用取消路径改写成用户取消。
pub fn settle_stopping(conn: &Connection, pid: &str, id: &str) -> Result<RunDetail, String> {
    let detail = get(conn, pid, id)?;
    if detail.summary.status != "stopping" {
        return Ok(detail);
    }
    super::runtime::stop(pid, Some(id));
    if detail
        .nodes
        .iter()
        .any(|node| super::runtime::active(&node.id))
    {
        return Ok(detail);
    }
    let reason = detail.summary.reason.as_deref();
    let timeout = reason.is_some_and(|reason| reason.starts_with("timeout"));
    let return_limit = reason.is_some_and(|reason| reason.starts_with("RETURN_LIMIT_REACHED"));
    let node_reason = if return_limit {
        RETURN_LIMIT_REASON
    } else if timeout {
        "运行总时长超限"
    } else {
        "已停止"
    };
    for node in &detail.nodes {
        if !terminal(&node.status) {
            update_node(
                conn,
                pid,
                id,
                &node.id,
                if timeout { "failed" } else { "cancelled" },
                Some(node_reason),
                if timeout {
                    Some("timeout")
                } else if return_limit {
                    Some("review_rejected")
                } else {
                    None
                },
                None,
            )?;
        }
    }
    let stopped = get(conn, pid, id)?;
    let edges = serde_json::to_string(&engine::edge_states(&stopped.definition, &stopped.nodes))
        .map_err(|error| error.to_string())?;
    conn.execute(
        "UPDATE orchestration_run SET edgesJson=?1,updatedAt=?2 WHERE id=?3 AND projectId=?4",
        params![edges, now_ms(), id, pid],
    )
    .map_err(|error| error.to_string())?;
    // 结束后不沿用普通用户取消的进行时文案；特殊停止原因继续保留。
    let final_reason = reason.filter(|reason| *reason != "正在停止运行中的进程");
    set_status(
        conn,
        pid,
        id,
        if timeout || return_limit {
            "failed"
        } else {
            "cancelled"
        },
        final_reason,
    )?;
    if super::refactor_report::applies(&detail.definition) {
        super::refactor_report::schedule_settlement(pid, id);
    }
    get(conn, pid, id)
}

/// 每条问题的每个显式标记都要合法；任一漏标/越界即整批回统一入口。
fn return_targets(detail: &RunDetail, branch: &NodeRun, edge: &FlowEdge) -> BTreeSet<String> {
    let fallback = || BTreeSet::from([edge.to.clone()]);
    let Some(spec) = detail
        .definition
        .nodes
        .iter()
        .find(|spec| spec.id == branch.node_id)
    else {
        return fallback();
    };
    let Some(allowed) = branch.config.get("reworkTargets").and_then(Value::as_array) else {
        return fallback();
    };
    let Some(review) = detail
        .nodes
        .iter()
        .find(|node| node.node_id == cfg_str(&branch.config, "source", ""))
        .and_then(|node| node.output.as_deref())
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
    else {
        return fallback();
    };
    let Some(issues) = review["issues"]
        .as_array()
        .filter(|issues| !issues.is_empty())
    else {
        return fallback();
    };
    let mut targets = BTreeSet::new();
    for issue in issues {
        let Some(issue) = issue.as_str() else {
            return fallback();
        };
        let mut marked = false;
        for (offset, _) in issue.match_indices("targetNodeId=") {
            // 只接受独立的固定标记，不从mytargetNodeId之类的普通文本提权。
            if issue[..offset]
                .chars()
                .next_back()
                .is_some_and(|ch| ch.is_alphanumeric() || ch == '_')
            {
                return fallback();
            }
            let tail = &issue[offset + "targetNodeId=".len()..];
            let target = tail
                .split(|ch: char| {
                    ch.is_whitespace()
                        || matches!(ch, ',' | ';' | '，' | '；' | ')' | ']' | '}' | '"' | '\'')
                })
                .next()
                .unwrap_or("");
            if target.is_empty()
                || !allowed
                    .iter()
                    .any(|allowed| allowed.as_str() == Some(target))
                || !flow::return_target_allowed(&detail.definition, spec, edge, target)
            {
                return fallback();
            }
            marked = true;
            targets.insert(target.to_string());
        }
        if !marked {
            return fallback();
        }
    }
    if targets.is_empty() {
        fallback()
    } else {
        targets
    }
}

fn apply_returns(conn: &Connection, detail: &RunDetail) -> Result<bool, String> {
    for branch in detail
        .nodes
        .iter()
        .filter(|node| node.kind == "branch" && node.status == "succeeded")
    {
        let Some(edge) = selected_return(&detail.definition, branch.output.as_deref()) else {
            continue;
        };
        let applied: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND nodeRunId=?3 AND eventType='return_applied')",
            params![detail.summary.project_id, detail.summary.id, branch.id],
            |row| row.get(0),
        ).map_err(|error| error.to_string())?;
        if applied {
            continue;
        }
        let targets = return_targets(detail, branch, edge);
        super::collaboration::rework_allowed(conn, detail)?;
        let mut reset = targets.clone();
        let mut pending: Vec<_> = targets.iter().cloned().collect();
        while let Some(node_id) = pending.pop() {
            for next in detail
                .definition
                .edges
                .iter()
                .filter(|next| next.from == node_id && !next.is_return())
            {
                if reset.insert(next.to.clone()) {
                    pending.push(next.to.clone());
                }
            }
        }
        let review_source = cfg_str(&branch.config, "source", "");
        if super::collaboration::contract(&detail.definition)?.is_some() {
            reset = super::collaboration::consumed_successors(detail, &targets);
        }
        if !reset.contains(review_source)
            || !detail
                .definition
                .nodes
                .iter()
                .any(|node| node.id == review_source && node.kind == "review")
        {
            return Err(
                "config_missing：退回路径不能重新执行判断所用的评审，请修改退回目标".into(),
            );
        }
        if detail.nodes.iter().any(|node| {
            reset.contains(&node.node_id)
                && matches!(node.status.as_str(), "running" | "waiting_human")
        }) {
            continue;
        }
        let pid = &detail.summary.project_id;
        let run_id = &detail.summary.id;
        conn.execute_batch("SAVEPOINT orchestration_return")
            .map_err(|error| error.to_string())?;
        let result = (|| {
            let turn = return_count(conn, pid, run_id, &edge.id)? + 1;
            let review_output = detail
                .nodes
                .iter()
                .find(|node| node.node_id == cfg_str(&branch.config, "source", ""))
                .and_then(|node| node.output.clone());
            let assignment = json!({"kind":"flow_return_assignment","edgeId":edge.id,"fromNodeId":edge.from,
                "targetNodeIds":targets,"sourceNodeId":review_source,"reviewOutput":review_output,"returnNo":turn});
            for spec in detail
                .definition
                .nodes
                .iter()
                .filter(|spec| reset.contains(&spec.id))
            {
                let previous = detail
                    .nodes
                    .iter()
                    .find(|node| node.node_id == spec.id)
                    .ok_or("返工节点缺少当前尝试")?;
                if !terminal(&previous.status) {
                    update_node(
                        conn,
                        pid,
                        run_id,
                        &previous.id,
                        "cancelled",
                        Some("评审退回，后继使用新尝试"),
                        None,
                        None,
                    )?;
                }
                let fresh_id = insert_node(conn, pid, run_id, spec, previous.attempt + 1)?;
                if targets.contains(&spec.id) {
                    let mut context = assignment.clone();
                    context["targetNodeId"] = json!(spec.id);
                    // 只把宿主明确绑定的自身上一产物作为返工资料，不把历史尝试伪装成有效祖先。
                    if previous.status == "succeeded" {
                        if let Some(output) = &previous.output {
                            context["previousResult"] = json!({"nodeId":previous.node_id,"nodeRunId":previous.id,
                                "attempt":previous.attempt,"output":output,"hash":store::hash(output),
                                "handoff":previous.artifact.as_ref().and_then(|artifact| artifact.get("handoff"))});
                        }
                    }
                    conn.execute("UPDATE orchestration_node_run SET artifactJson=?1 WHERE id=?2 AND projectId=?3", params![context.to_string(), fresh_id, pid])
                        .map_err(|error| error.to_string())?;
                }
            }
            store::event(
                conn,
                pid,
                Some(&detail.summary.flow_id),
                Some(run_id),
                Some(&branch.id),
                "return_applied",
                json!({"edgeId":edge.id,"targetNodeId":edge.to,"targetNodeIds":targets,"returnNo":turn,"maxReturns":cfg_u64(&branch.config,"maxReturns",3),"invalidatedNodeIds":reset,"assignment":assignment}),
            )?;
            Ok::<(), String>(())
        })();
        if let Err(error) = result {
            let _ = conn
                .execute_batch("ROLLBACK TO orchestration_return; RELEASE orchestration_return");
            return Err(error);
        }
        conn.execute_batch("RELEASE orchestration_return")
            .map_err(|error| error.to_string())?;
        return Ok(true);
    }
    Ok(false)
}
pub fn set_status(
    conn: &Connection,
    pid: &str,
    id: &str,
    status: &str,
    reason: Option<&str>,
) -> Result<(), String> {
    let (stored_previous, previous_level): (String, String) = conn
        .query_row(
            "SELECT status,completionLevel FROM orchestration_run WHERE projectId=?1 AND id=?2",
            params![pid, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "运行不存在")?;
    let prev = if stored_previous == "succeeded" && previous_level == "partial" {
        "partial".to_owned()
    } else {
        stored_previous
    };
    if prev == status {
        return Ok(());
    }
    let end = matches!(status, "succeeded" | "partial" | "failed" | "cancelled");
    let stored_status = if status == "partial" {
        "succeeded"
    } else {
        status
    };
    let completion_level = if status == "partial" {
        "partial"
    } else {
        "complete"
    };
    conn.execute("UPDATE orchestration_run SET status=?1,completionLevel=?2,reason=?3,startedAt=CASE WHEN ?1='running' THEN COALESCE(startedAt,?4) ELSE startedAt END,endedAt=?5,updatedAt=?4 WHERE projectId=?6 AND id=?7",params![stored_status,completion_level,reason,now_ms(),if end{Some(now_ms())}else{None},pid,id]).map_err(|e|e.to_string())?;
    store::event(
        conn,
        pid,
        None,
        Some(id),
        None,
        "run_changed",
        json!({"from":prev,"status":status,"reason":reason}),
    )
}
/// IPC与调度共用通知去重；read=false只表示提示可用，不伪造用户已读。
pub(crate) fn notification_available(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    status: &str,
) -> Result<bool, String> {
    if !matches!(
        status,
        "succeeded" | "partial" | "failed" | "cancelled" | "waiting_human"
    ) {
        return Ok(false);
    }
    let last: Option<(i64, String)> = conn.query_row("SELECT seq,json_extract(payloadJson,'$.status') FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='notification_available' ORDER BY seq DESC LIMIT 1",params![pid,run_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((seq, previous)) = last {
        if previous == status {
            // 相同状态的轮询去重，但显式重试/再次进入人工等待是新的提示时机。
            let changed: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND seq>?3 AND eventType IN ('run_changed','run_retried'))",params![pid,run_id,seq],|r|r.get(0)).map_err(|e|e.to_string())?;
            if !changed {
                return Ok(false);
            }
        }
    }
    store::event(
        conn,
        pid,
        None,
        Some(run_id),
        None,
        "notification_available",
        json!({"status":status,"read":false}),
    )?;
    Ok(true)
}
pub fn cancel(conn: &Connection, pid: &str, id: &str) -> Result<RunDetail, String> {
    let detail = get(conn, pid, id)?;
    if matches!(
        detail.summary.status.as_str(),
        "succeeded" | "partial" | "failed" | "cancelled"
    ) {
        return Ok(detail);
    }
    if detail.summary.status == "stopping" {
        return settle_stopping(conn, pid, id);
    }
    set_status(conn, pid, id, "stopping", Some("正在停止运行中的进程"))?;
    for n in &detail.nodes {
        if n.kind == "review" {
            super::review::cancel(conn, pid, &n.id, now_ms())?;
        }
        if n.status != "running" && !terminal(&n.status) {
            update_node(
                conn,
                pid,
                id,
                &n.id,
                "cancelled",
                Some("用户取消"),
                None,
                None,
            )?;
        }
    }
    if !detail.nodes.iter().any(|n| n.status == "running") {
        set_status(conn, pid, id, "cancelled", Some("已停止"))?;
    }
    if super::refactor_report::applies(&detail.definition) {
        super::refactor_report::schedule_settlement(pid, id);
    }
    get(conn, pid, id)
}
/// 结束节点的人工确认与评审终裁分开，首个决定、投影和审计在同一事务落库。
pub fn decide_end(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node_run_id: &str,
    status: &str,
    reason: &str,
) -> Result<RunDetail, String> {
    if !matches!(status, "succeeded" | "failed") {
        return Err("结束确认只能选择成功或失败".into());
    }
    let reason = reason.trim();
    if reason.is_empty() || reason.len() > 16 * 1024 {
        return Err("请填写确认理由，且不得超过16KiB".into());
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    store::run_access(&tx, pid, run_id)?;
    let detail = get(&tx, pid, run_id)?;
    if detail.summary.status != "waiting_human" {
        return Err("该运行当前不在等待人工确认，可能已停止或已有决定".into());
    }
    // get只将各nodeId最新attempt放入nodes，历史尝试不能被再次决定。
    let node = detail
        .nodes
        .iter()
        .find(|n| n.id == node_run_id)
        .ok_or("该节点尝试不属于当前运行或已被新尝试替代")?;
    let confirmable = node.kind == "human"
        || (node.kind == "end" && cfg_str(&node.config, "status", "succeeded") == "waiting_human");
    if !confirmable || node.status != "waiting_human" {
        return Err("该节点当前不在等待人工结束确认，不能覆盖已有决定".into());
    }
    let decision = json!({
        "nodeRunId":node_run_id,
        "status":status,
        "reason":reason,
        "decidedBy":"local-user",
        "decidedAt":now_ms(),
    });
    let output = json!({"humanDecision":decision}).to_string();
    let message = format!(
        "人工确认{}：{}",
        if status == "succeeded" {
            "成功"
        } else {
            "失败"
        },
        reason
    );
    if !update_node(
        &tx,
        pid,
        run_id,
        node_run_id,
        status,
        Some(&message),
        None,
        Some(&output),
    )? {
        return Err("该节点已有更新，请刷新后查看首次决定".into());
    }
    store::event(
        &tx,
        pid,
        Some(&detail.summary.flow_id),
        Some(run_id),
        Some(node_run_id),
        if node.kind == "end" {
            "end_human_decided"
        } else {
            "human_gate_decided"
        },
        decision,
    )?;
    set_status(&tx, pid, run_id, "running", Some("人工结束确认已记录"))?;
    let result = advance(&tx, pid, run_id)?;
    // IPC可直接完成运行，下一次tick不会再查询终态运行；此处保存待提示事实。
    if matches!(
        result.summary.status.as_str(),
        "succeeded" | "partial" | "failed"
    ) {
        notification_available(&tx, pid, run_id, &result.summary.status)?;
    }
    let result = get(&tx, pid, run_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
/// CR-222：把重试/续跑请求中的执行器覆盖写入节点生效配置；未提供权限时移除旧权限键，
/// 让运行期按新 CLI 的原生默认权限执行，避免沿用另一执行器的旧权限值。
pub(super) fn apply_executor_override(config: &mut Value, entry: &NodeExecutorOverride) {
    let Some(map) = config.as_object_mut() else {
        *config = json!({});
        return apply_executor_override(config, entry);
    };
    map.insert("cli".into(), json!(entry.cli));
    map.insert("providerId".into(), json!(entry.provider_id));
    map.insert("model".into(), json!(entry.model));
    map.insert("effort".into(), json!(entry.effort));
    match &entry.permission {
        Some(permission) => {
            map.insert("permission".into(), json!(permission));
        }
        None => {
            map.remove("permission");
        }
    }
}

fn write_executor_override(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    entry: &NodeExecutorOverride,
    from_attempt: i64,
) -> Result<(), String> {
    if from_attempt <= 0 {
        return Err("覆盖尝试号无效".into());
    }
    conn.execute(
        "INSERT INTO orchestration_run_node_executor(projectId,runId,nodeId,fromAttempt,cli,providerId,model,effort,permission,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10) ON CONFLICT(projectId,runId,nodeId,fromAttempt) DO UPDATE SET cli=excluded.cli,providerId=excluded.providerId,model=excluded.model,effort=excluded.effort,permission=excluded.permission,updatedAt=excluded.updatedAt",
        params![
            pid,
            run_id,
            entry.node_id,
            from_attempt,
            entry.cli,
            entry.provider_id,
            entry.model,
            entry.effort,
            entry.permission,
            now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// CR-222：校验本次重试/续跑的逐节点执行器覆盖——只能覆盖本次将重新执行的执行型节点，
/// 且改配后的 CLI、模型、思考等级、权限必须通过现行执行器资格校验；重复节点直接拒绝。
pub(crate) fn validate_retry_overrides(
    conn: &Connection,
    detail: &RunDetail,
    reset: &std::collections::BTreeSet<String>,
    overrides: &[NodeExecutorOverride],
) -> Result<(), String> {
    let mut seen = std::collections::BTreeSet::new();
    for entry in overrides {
        if !seen.insert(entry.node_id.as_str()) {
            return Err(format!("节点 {} 的执行配置覆盖重复", entry.node_id));
        }
        if !reset.contains(&entry.node_id) {
            return Err("只能为本次将重新执行的节点修改 CLI 与模型".into());
        }
        let spec = detail
            .definition
            .nodes
            .iter()
            .find(|n| n.id == entry.node_id)
            .ok_or("覆盖的节点不在流程定义中")?;
        if !spec.uses_execution_cli() {
            return Err(format!(
                "节点「{}」不使用执行 CLI，不能改配模型",
                spec.title
            ));
        }
        let previous = detail
            .nodes
            .iter()
            .find(|n| n.node_id == entry.node_id)
            .ok_or("覆盖节点缺少上次尝试记录")?;
        let mut candidate = previous.config.clone();
        if !candidate.is_object() {
            candidate = spec.config.clone();
        }
        apply_executor_override(&mut candidate, entry);
        super::executors::validate_selection(conn, &candidate)
            .map_err(|error| format!("节点「{}」：{error}", spec.title))?;
    }
    Ok(())
}

/// CR-222：计算重跑/继续/返工要重置为新尝试的节点集合；只读、不写库。
pub(crate) fn retry_plan(
    conn: &Connection,
    pid: &str,
    id: &str,
    detail: &RunDetail,
    node_id: &str,
    mode: &str,
) -> Result<std::collections::BTreeSet<String>, String> {
    if mode == "rerun" {
        return Err("整体重跑必须在锁外重新固定当前发布版本的全部文件，请使用运行重跑命令".into());
    }
    if !matches!(mode, "retry" | "resume" | "rework") {
        return Err("重跑模式无效".into());
    }
    let target = detail
        .nodes
        .iter()
        .find(|n| n.node_id == node_id)
        .ok_or("节点不存在")?;
    if mode == "rework" {
        super::collaboration::rework_allowed(conn, detail)?;
        if target.node_id == "r11_accept" {
            return Err(
                "验收节点不能使用 rework；自动验收只能走受限 record_acceptance 流程".into(),
            );
        }
        if target.status != "succeeded" {
            return Err("rework 只用于已成功节点；失败、阻塞或取消节点请使用 retry".into());
        }
        if matches!(target.kind.as_str(), "human" | "end" | "start") {
            return Err("rework 只能用于可重新执行的生产或系统节点".into());
        }
        if acceptance_started(conn, pid, id)? {
            return Err(
                "ACCEPTANCE_CYCLE_ACTIVE：该运行已开始验收，显式 rework 会使原验收 launch/候选绑定过期，且不能重置 maxAcceptanceRounds；请新建运行周期"
                    .into(),
            );
        }
    } else if !matches!(target.status.as_str(), "failed" | "blocked" | "cancelled")
        && !(mode == "resume" && target.status == "succeeded")
    {
        return Err("只能重跑失败、阻塞或取消节点；已成功节点可从此继续".into());
    }
    let mut reset = std::collections::BTreeSet::from([node_id.to_string()]);
    let mut todo = vec![node_id.to_string()];
    if mode == "resume"
        || mode == "rework"
        || target.node_id == "r11_accept"
        || matches!(target.kind.as_str(), "branch" | "join")
    {
        while let Some(n) = todo.pop() {
            for e in detail
                .definition
                .edges
                .iter()
                .filter(|e| e.from == n && !e.is_return())
            {
                if reset.insert(e.to.clone()) {
                    todo.push(e.to.clone());
                }
            }
        }
    }
    if mode == "resume" && target.status == "succeeded" {
        reset.remove(node_id);
    }
    if super::collaboration::contract(&detail.definition)?.is_some()
        && matches!(mode, "resume" | "rework")
    {
        reset = super::collaboration::consumed_successors(
            detail,
            &std::collections::BTreeSet::from([node_id.to_string()]),
        );
        if mode == "resume" && target.status == "succeeded" {
            reset.remove(node_id);
        }
    }
    Ok(reset)
}

pub fn retry(
    conn: &Connection,
    pid: &str,
    id: &str,
    node_id: &str,
    mode: &str,
    overrides: &[NodeExecutorOverride],
) -> Result<String, String> {
    store::run_access(conn, pid, id)?;
    let detail = get(conn, pid, id)?;
    if matches!(
        detail.summary.status.as_str(),
        "running" | "stopping" | "queued"
    ) {
        return Err("请等运行停止后再重跑".into());
    }
    let reset = retry_plan(conn, pid, id, &detail, node_id, mode)?;
    if super::collaboration::contract(&detail.definition)?.is_some()
        && detail
            .nodes
            .iter()
            .any(|n| reset.contains(&n.node_id) && n.status == "running")
    {
        return Err("COLLABORATION_WRITER_STOP_REQUIRED：受影响后继仍在运行，请先停止并核对其外部效果，不能直接取得新写入权".into());
    }
    validate_retry_overrides(conn, &detail, &reset, overrides)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for n in detail
        .definition
        .nodes
        .iter()
        .filter(|n| reset.contains(&n.id))
    {
        let previous = detail.nodes.iter().find(|r| r.node_id == n.id).unwrap();
        insert_node(&tx, pid, id, n, previous.attempt + 1)?;
    }
    // CR-222：覆盖与新尝试同事务写入，自新尝试起生效。
    for entry in overrides {
        let previous = detail
            .nodes
            .iter()
            .find(|r| r.node_id == entry.node_id)
            .ok_or("覆盖节点缺少上次尝试记录")?;
        write_executor_override(&tx, pid, id, entry, previous.attempt + 1)?;
    }
    tx.execute("UPDATE orchestration_run SET status='running',completionLevel='complete',reason=NULL,endedAt=NULL,updatedAt=?1 WHERE projectId=?2 AND id=?3",params![now_ms(),pid,id]).map_err(|e|e.to_string())?;
    store::event(
        &tx,
        pid,
        None,
        Some(id),
        None,
        // 验收技术重试不重置运行总时限；显式手动 retry/resume/rework 沿用 run_retried。
        if node_id == "r11_accept" {
            "acceptance_retry_requested"
        } else {
            "run_retried"
        },
        json!({"nodeId":node_id,"mode":mode,"invalidatedDescendants":reset,"executorOverrides":overrides.iter().map(|entry|entry.node_id.clone()).collect::<Vec<_>>()}),
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id.into())
}

/// CR-222：续跑要重置的节点集合（失败、阻塞、取消的最新尝试）；只读、不写库。
pub(crate) fn continue_reset_set(
    detail: &RunDetail,
) -> Result<std::collections::BTreeSet<String>, String> {
    if matches!(
        detail.summary.status.as_str(),
        "running" | "stopping" | "queued"
    ) {
        return Err("请等运行停止后再续跑".into());
    }
    if !matches!(detail.summary.status.as_str(), "failed" | "cancelled") {
        return Err("只有失败或取消的运行可以从失败节点续跑".into());
    }
    let reset: std::collections::BTreeSet<String> = detail
        .nodes
        .iter()
        .filter(|n| matches!(n.status.as_str(), "failed" | "blocked" | "cancelled"))
        .map(|n| n.node_id.clone())
        .collect();
    if reset.is_empty() {
        return Err("当前运行没有可续跑的失败或阻塞节点".into());
    }
    Ok(reset)
}

/// 从失败节点续跑：只重置失败、阻塞和取消的节点，保留成功与跳过的节点及其产物。
/// 与 retry 的单节点重跑和 resume 的目标及下游重置不同，一次操作即可让整条运行继续。
/// CR-222：可同时为本次续跑的节点写入执行器覆盖（CLI、模型、思考等级）。
pub fn continue_run(
    conn: &Connection,
    pid: &str,
    id: &str,
    overrides: &[NodeExecutorOverride],
) -> Result<String, String> {
    store::run_access(conn, pid, id)?;
    let detail = get(conn, pid, id)?;
    let reset = continue_reset_set(&detail)?;
    validate_retry_overrides(conn, &detail, &reset, overrides)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for n in detail
        .definition
        .nodes
        .iter()
        .filter(|n| reset.contains(&n.id))
    {
        let previous = detail
            .nodes
            .iter()
            .find(|r| r.node_id == n.id)
            .ok_or("续跑节点缺少上次尝试记录")?;
        insert_node(&tx, pid, id, n, previous.attempt + 1)?;
    }
    // CR-222：覆盖与新尝试同事务写入，自新尝试起生效。
    for entry in overrides {
        let previous = detail
            .nodes
            .iter()
            .find(|r| r.node_id == entry.node_id)
            .ok_or("覆盖节点缺少上次尝试记录")?;
        write_executor_override(&tx, pid, id, entry, previous.attempt + 1)?;
    }
    tx.execute("UPDATE orchestration_run SET status='running',completionLevel='complete',reason=NULL,endedAt=NULL,updatedAt=?1 WHERE projectId=?2 AND id=?3",params![now_ms(),pid,id]).map_err(|e|e.to_string())?;
    store::event(
        &tx,
        pid,
        None,
        Some(id),
        None,
        "run_retried",
        json!({"nodeId":null,"mode":"continue","invalidatedDescendants":reset,"executorOverrides":overrides.iter().map(|entry|entry.node_id.clone()).collect::<Vec<_>>()}),
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id.into())
}

fn acceptance_started(conn: &Connection, pid: &str, run_id: &str) -> Result<bool, String> {
    let launch: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_acceptance_launch WHERE projectId=?1 AND runId=?2)",
            params![pid, run_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if launch {
        return Ok(true);
    }
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM orchestration_acceptance_round WHERE projectId=?1 AND runId=?2)",
        params![pid, run_id],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}
#[derive(Debug, Clone)]
pub(super) struct AcceptanceRecord {
    pub round_no: i64,
    pub status: String,
    pub complete: bool,
    pub audit_complete: bool,
    pub node_status: String,
    pub rework_plan_id: Option<String>,
    pub duplicate: bool,
}

/// 候选查询不再固定 LIMIT 20。无 run 过滤时也返回完整集合；需要显式分页时
/// 使用 reverse_candidates_page，由 IPC 提供 offset/limit 与 total/hasMore。
pub(super) fn reverse_candidates(
    conn: &Connection,
    project_id: &str,
    run_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let page = reverse_candidates_page(conn, project_id, run_id, 0, None)?;
    Ok(page["items"].as_array().cloned().unwrap_or_default())
}

pub(super) fn reverse_candidates_page(
    conn: &Connection,
    project_id: &str,
    run_id: Option<&str>,
    offset: usize,
    limit: Option<usize>,
) -> Result<Value, String> {
    store::project(conn, project_id, Some("code"))?;
    // Filter validity before pagination: invalid/non-candidate rows must not
    // inflate total or create empty pages while hasMore remains true.
    let limit_value = limit.map(|value| value.min(500)).unwrap_or(usize::MAX);
    let mut query = conn
        .prepare(
            "SELECT n.runId,n.id,n.attempt,n.status,n.outputText,n.artifactJson,n.nodeId
         FROM orchestration_node_run n WHERE n.projectId=?1 AND (?2 IS NULL OR n.runId=?2)
         AND n.nodeId IN ('r07','extract') AND n.artifactJson IS NOT NULL
         ORDER BY n.updatedAt DESC,n.id DESC",
        )
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map(params![project_id, run_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        let (run, node_run, attempt, status, body, artifact, node_id) =
            row.map_err(|error| error.to_string())?;
        let artifact: Value = serde_json::from_str(&artifact).map_err(|error| error.to_string())?;
        let Some(candidate) = queried_candidate(&node_id, body.as_deref(), &artifact) else {
            continue;
        };
        let hash = candidate_artifact_hash(&artifact);
        let mut item = json!({"runId":run,"nodeRunId":node_run,"attempt":attempt,"status":status,
            "validationError":artifact["validationError"],"requirements":candidate});
        if node_id == "extract" {
            item["candidateHash"] = json!(hash);
            item["candidateHandoff"] = artifact["candidateHandoff"].clone();
            if let Some(receipt) = body
                .as_deref()
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
            {
                item["registrationReceipt"] = receipt["receipt"].clone();
            }
        }
        if let Some(hash) = hash {
            let rounds = acceptance_rounds_for_run(conn, project_id, &run)?;
            let matching: Vec<&Value> = rounds
                .iter()
                .filter(|round| round["candidateHash"].as_str() == Some(hash.as_str()))
                .collect();
            if let Some(latest) = matching
                .iter()
                .max_by_key(|round| round["roundNo"].as_i64())
            {
                let mut report = (*latest).clone();
                report["acceptanceRoundCount"] = json!(matching.len());
                item["acceptanceReport"] = report;
            }
        }
        result.push(item);
    }
    let total = result.len();
    let items: Vec<_> = result.into_iter().skip(offset).take(limit_value).collect();
    let has_more = offset.saturating_add(items.len()) < total;
    Ok(json!({"items":items,"offset":offset,"limit":limit,"total":total,"hasMore":has_more}))
}

fn queried_candidate(node_id: &str, body: Option<&str>, artifact: &Value) -> Option<Value> {
    if !matches!(node_id, "r07" | "extract") {
        return None;
    }
    let output = body.and_then(|text| serde_json::from_str::<Value>(text).ok());
    let candidate = if node_id == "extract" {
        if artifact["port"] != "requirements_candidate:v1"
            && artifact["kind"] != "requirements_candidate"
        {
            return None;
        }
        let value = if artifact["candidate"]["kind"] == "requirements_candidate" {
            artifact["candidate"].clone()
        } else {
            output.as_ref()?.get("candidate")?.clone()
        };
        let expected = artifact["candidateHandoff"]["hash"].as_str()?;
        if expected != store::hash(value.to_string()) {
            return None;
        }
        value
    } else {
        if !artifact["originals"].is_array() {
            return None;
        }
        output.unwrap_or_else(|| artifact["candidate"].clone())
    };
    (candidate["kind"] == "requirements_candidate" && candidate["schemaVersion"] == 1)
        .then_some(candidate)
}

fn candidate_artifact_hash(artifact: &Value) -> Option<String> {
    artifact
        .get("candidateHandoff")
        .and_then(|handoff| handoff["hash"].as_str())
        .or_else(|| {
            artifact
                .get("handoff")
                .and_then(|handoff| handoff["hash"].as_str())
        })
        .or_else(|| artifact.get("candidateHash").and_then(Value::as_str))
        .map(str::to_string)
}

fn acceptance_rounds_for_run(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<Vec<Value>, String> {
    let mut query = conn
        .prepare(
            "SELECT roundNo,roundId,maxRounds,snapshotId,candidateNodeRunId,candidateAttempt,candidateHash,
                    status,complete,reportHash,reportJson,receiptJson,createdAt,updatedAt
             FROM orchestration_acceptance_round WHERE projectId=?1 AND runId=?2 ORDER BY roundNo",
        )
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map(params![project_id, run_id], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, bool>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, i64>(12)?,
                row.get::<_, i64>(13)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut rounds = Vec::new();
    for row in rows {
        let (
            round_no,
            round_id,
            max_rounds,
            snapshot_id,
            candidate_node,
            candidate_attempt,
            candidate_hash,
            status,
            complete,
            report_hash,
            report_json,
            receipt_json,
            created_at,
            updated_at,
        ) = row.map_err(|error| error.to_string())?;
        let report: Value =
            serde_json::from_str(&report_json).map_err(|error| error.to_string())?;
        let receipt: Value =
            serde_json::from_str(&receipt_json).map_err(|error| error.to_string())?;
        let plan: Option<String> = conn
            .query_row(
                "SELECT planJson FROM orchestration_rework_plan WHERE projectId=?1 AND runId=?2 AND roundNo=?3",
                params![project_id, run_id, round_no],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        rounds.push(json!({
            "roundNo":round_no,
            "roundId":round_id,
            "maxAcceptanceRounds":max_rounds,
            "snapshotId":snapshot_id,
            "candidateNodeRunId":candidate_node,
            "candidateRevision":candidate_attempt,
            "candidateHash":candidate_hash,
            "status":status,
            "complete":complete,
            "reportHash":report_hash,
            "report":report,
            "receipt":receipt,
            "plan":plan.as_deref().and_then(|text| serde_json::from_str::<Value>(text).ok()),
            "createdAt":created_at,
            "updatedAt":updated_at
        }));
    }
    Ok(rounds)
}

#[derive(Debug, Clone)]
pub(super) struct AcceptanceLaunch {
    pub id: String,
    pub round_no: i64,
    pub round_id: String,
    pub max_rounds: u64,
    pub snapshot_id: String,
    pub candidate_node_run_id: String,
    pub candidate_attempt: i64,
    pub candidate_hash: String,
    pub node_run_id: String,
    pub attempt_count: i64,
    pub status: String,
}

fn launch_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AcceptanceLaunch> {
    Ok(AcceptanceLaunch {
        id: row.get(0)?,
        round_no: row.get(1)?,
        round_id: row.get(2)?,
        max_rounds: row.get(3)?,
        snapshot_id: row.get(4)?,
        candidate_node_run_id: row.get(5)?,
        candidate_attempt: row.get(6)?,
        candidate_hash: row.get(7)?,
        node_run_id: row.get(8)?,
        attempt_count: row.get(9)?,
        status: row.get(10)?,
    })
}

const LAUNCH_COLUMNS: &str = "id,roundNo,roundId,maxRounds,snapshotId,candidateNodeRunId,candidateAttempt,candidateHash,nodeRunId,attemptCount,status";

fn acceptance_launch_by_node(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    node_run_id: &str,
) -> Result<Option<AcceptanceLaunch>, String> {
    conn.query_row(
        &format!("SELECT {LAUNCH_COLUMNS} FROM orchestration_acceptance_launch WHERE projectId=?1 AND runId=?2 AND nodeRunId=?3"),
        params![project_id, run_id, node_run_id],
        launch_row,
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn acceptance_launch_by_round(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    round_no: i64,
) -> Result<Option<AcceptanceLaunch>, String> {
    conn.query_row(
        &format!("SELECT {LAUNCH_COLUMNS} FROM orchestration_acceptance_launch WHERE projectId=?1 AND runId=?2 AND roundNo=?3"),
        params![project_id, run_id, round_no],
        launch_row,
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn acceptance_launches_for_run(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<Vec<Value>, String> {
    let mut query = conn
        .prepare(&format!(
            "SELECT {LAUNCH_COLUMNS} FROM orchestration_acceptance_launch WHERE projectId=?1 AND runId=?2 ORDER BY roundNo,attemptCount"
        ))
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map(params![project_id, run_id], launch_row)
        .map_err(|error| error.to_string())?;
    rows.map(|row| {
        row.map(|launch| {
            json!({
                "roundNo":launch.round_no,
                "roundId":launch.round_id,
                "maxAcceptanceRounds":launch.max_rounds,
                "snapshotId":launch.snapshot_id,
                "candidateNodeRunId":launch.candidate_node_run_id,
                "candidateRevision":launch.candidate_attempt,
                "candidateHash":launch.candidate_hash,
                "nodeRunId":launch.node_run_id,
                "attemptCount":launch.attempt_count,
                "status":launch.status
            })
        })
        .map_err(|error| error.to_string())
    })
    .collect()
}

pub(super) fn acceptance_state(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<Option<Value>, String> {
    let rounds = acceptance_rounds_for_run(conn, project_id, run_id)?;
    let launches = acceptance_launches_for_run(conn, project_id, run_id)?;
    if rounds.is_empty() && launches.is_empty() {
        return Ok(None);
    }
    let latest = rounds.last().cloned();
    let current = launches
        .iter()
        .rev()
        .find(|launch| launch["status"] != "completed")
        .cloned();
    let next_round = match &latest {
        Some(latest) if latest["status"] == "rework_ready" => {
            latest["roundNo"].as_i64().unwrap_or(0) + 1
        }
        Some(latest) => latest["roundNo"].as_i64().unwrap_or(0),
        None => current
            .as_ref()
            .and_then(|launch| launch["roundNo"].as_i64())
            .unwrap_or(1),
    };
    Ok(Some(json!({
        "runId":run_id,
        "rounds":rounds,
        "launches":launches,
        "latest":latest,
        "currentLaunch":current,
        "nextRoundNo":next_round,
        "maxAcceptanceRounds":rounds.last().map(|round| round["maxAcceptanceRounds"].clone())
            .or_else(|| launches.last().map(|launch| launch["maxAcceptanceRounds"].clone()))
            .unwrap_or(json!(DEFAULT_MAX_ACCEPTANCE_ROUNDS)),
        "limitReached":rounds.last().is_some_and(|round| round["status"] == "limit_reached")
    })))
}

/// 验收状态/报告回执查询。v1/v2 没有验收节点时返回空轮次，而不是伪造通过。
pub fn acceptance_report(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<Value, String> {
    store::project(conn, project_id, None)?;
    Ok(acceptance_state(conn, project_id, run_id)?.unwrap_or_else(|| {
        json!({"runId":run_id,"rounds":[],"launches":[],"latest":null,"currentLaunch":null,"nextRoundNo":1,"maxAcceptanceRounds":DEFAULT_MAX_ACCEPTANCE_ROUNDS,"limitReached":false})
    }))
}

fn max_acceptance_rounds(detail: &RunDetail) -> u64 {
    let start = cfg_u64(&start_config(&detail.definition), "maxAcceptanceRounds", 0);
    let node = detail
        .definition
        .acceptance_node()
        .map(|node| cfg_u64(&node.config, "maxAcceptanceRounds", 0))
        .unwrap_or(0);
    let configured = if start > 0 {
        start
    } else if node > 0 {
        node
    } else {
        DEFAULT_MAX_ACCEPTANCE_ROUNDS
    };
    configured.clamp(1, 20)
}

pub(super) fn next_round_no(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<i64, String> {
    conn.query_row(
        "SELECT COALESCE(MAX(roundNo),0)+1 FROM orchestration_acceptance_round WHERE projectId=?1 AND runId=?2",
        params![project_id, run_id],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn desired_acceptance_round(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<i64, String> {
    let latest: Option<(i64, String)> = conn
        .query_row(
            "SELECT roundNo,status FROM orchestration_acceptance_round WHERE projectId=?1 AND runId=?2 ORDER BY roundNo DESC LIMIT 1",
            params![project_id, run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match latest {
        None => Ok(1),
        Some((round_no, status)) if status == "rework_ready" => Ok(round_no + 1),
        Some((_, status)) => Err(format!(
            "acceptance_closed：最近轮次状态为 {status}，不再自动开启新的验收轮次"
        )),
    }
}

fn finalize_launch_incomplete(
    conn: &Connection,
    project_id: &str,
    launch: &AcceptanceLaunch,
    reason: &str,
) -> Result<(), String> {
    let run_id: String = conn
        .query_row(
            "SELECT runId FROM orchestration_acceptance_launch WHERE id=?1",
            [&launch.id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_acceptance_round WHERE projectId=?1 AND runId=?2 AND roundNo=?3)",
            params![project_id, run_id, launch.round_no],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !exists {
        let report = json!({
            "kind":"acceptance_report","schemaVersion":1,
            "roundId":launch.round_id,"roundNo":launch.round_no,
            "maxAcceptanceRounds":launch.max_rounds,"snapshotId":launch.snapshot_id,
            "candidateRevision":launch.candidate_attempt.to_string(),
            "candidateHash":launch.candidate_hash,"complete":false,"status":"incomplete",
            "bidirectional":{
                "requirementToSource":{"complete":false,"checkedEntityIds":[]},
                "sourceToRequirement":{"complete":false,"scannedPaths":[]}
            },
            "checkedPaths":[],"issues":[],"previousIssueDispositions":[],
            "unverifiedRanges":[],"crossPartitionFindings":[],"evidenceRefs":[],
            "unknowns":[],"omissions":[],"technicalFailure":reason
        });
        let receipt = json!({
            "kind":"acceptance_launch_failure","artifactStatus":"sealed","reason":reason,
            "launch":{
                "roundNo":launch.round_no,"roundId":launch.round_id,
                "attemptCount":launch.attempt_count,"candidateHash":launch.candidate_hash,
                "snapshotId":launch.snapshot_id
            }
        });
        conn.execute(
            "INSERT OR IGNORE INTO orchestration_acceptance_round(id,projectId,runId,roundNo,roundId,maxRounds,snapshotId,candidateNodeRunId,candidateAttempt,candidateHash,status,complete,reportHash,reportJson,receiptJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'incomplete',0,?11,?12,?13,?14,?14)",
            params![
                new_id("acceptround"),
                project_id,
                run_id,
                launch.round_no,
                launch.round_id,
                launch.max_rounds as i64,
                launch.snapshot_id,
                launch.candidate_node_run_id,
                launch.candidate_attempt,
                launch.candidate_hash,
                store::hash(report.to_string()),
                report.to_string(),
                receipt.to_string(),
                now_ms()
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    conn.execute(
        "UPDATE orchestration_acceptance_launch SET status='exhausted',updatedAt=?1 WHERE projectId=?2 AND id=?3",
        params![now_ms(), project_id, launch.id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// 验收任务开始即绑定 roundNo/roundId、快照和候选哈希；技术失败重试复用同一轮，
/// 最多两次启动（首次 + 一次技术重试），超过后落一条 incomplete 轮次并停止。
pub(super) fn ensure_acceptance_launch(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    node: &NodeRun,
) -> Result<AcceptanceLaunch, String> {
    let detail = get(conn, project_id, run_id)?;
    if detail.definition.acceptance_node().is_none() {
        return Err("acceptance_missing_node：当前模板没有验收节点".into());
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let desired = desired_acceptance_round(&tx, project_id, run_id)?;
    let max_rounds = max_acceptance_rounds(&detail);
    if desired > max_rounds as i64 {
        return Err("acceptance_limit_reached：已达到验收轮次上限，不能开启新轮次".into());
    }
    if let Some(mut launch) = acceptance_launch_by_round(&tx, project_id, run_id, desired)? {
        if launch.node_run_id == node.id {
            tx.commit().map_err(|error| error.to_string())?;
            return Ok(launch);
        }
        if launch.attempt_count >= 2 {
            finalize_launch_incomplete(
                &tx,
                project_id,
                &launch,
                "acceptance_retry_exhausted：验收技术失败已达到一次重试上限",
            )?;
            tx.commit().map_err(|error| error.to_string())?;
            return Err(
                "acceptance_retry_exhausted：验收技术失败已达到一次重试上限，本轮已记不完整".into(),
            );
        }
        launch.attempt_count += 1;
        launch.node_run_id = node.id.clone();
        launch.status = "running".into();
        tx.execute(
            "UPDATE orchestration_acceptance_launch SET nodeRunId=?1,attemptCount=?2,status='running',updatedAt=?3 WHERE projectId=?4 AND id=?5",
            params![launch.node_run_id, launch.attempt_count, now_ms(), project_id, launch.id],
        )
        .map_err(|error| error.to_string())?;
        tx.commit().map_err(|error| error.to_string())?;
        return Ok(launch);
    }
    let snapshots = input_snapshots(&tx, &detail)?;
    let snapshot_id = snapshots["__sourceScope"]["snapshotId"]
        .as_str()
        .ok_or("acceptance_missing_snapshot：缺少冻结源码代")?
        .to_string();
    let candidate = acceptance_candidate(&tx, project_id, run_id)?;
    let launch = AcceptanceLaunch {
        id: new_id("acceptlaunch"),
        round_no: desired,
        round_id: format!("{run_id}:{desired}"),
        max_rounds,
        snapshot_id,
        candidate_node_run_id: candidate.node_run_id,
        candidate_attempt: candidate.attempt,
        candidate_hash: candidate.hash,
        node_run_id: node.id.clone(),
        attempt_count: 1,
        status: "running".into(),
    };
    tx.execute(
        "INSERT INTO orchestration_acceptance_launch(id,projectId,runId,roundNo,roundId,maxRounds,snapshotId,candidateNodeRunId,candidateAttempt,candidateHash,nodeRunId,attemptCount,status,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,1,'running',?12,?12)",
        params![
            launch.id,
            project_id,
            run_id,
            launch.round_no,
            launch.round_id,
            launch.max_rounds as i64,
            launch.snapshot_id,
            launch.candidate_node_run_id,
            launch.candidate_attempt,
            launch.candidate_hash,
            launch.node_run_id,
            now_ms()
        ],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(launch)
}

pub(super) fn mark_acceptance_attempt_failed(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    node_run_id: &str,
    reason: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE orchestration_acceptance_launch SET status='failed',updatedAt=?1 WHERE projectId=?2 AND runId=?3 AND nodeRunId=?4 AND status='running'",
        params![now_ms(), project_id, run_id, node_run_id],
    )
    .map_err(|error| error.to_string())?;
    store::event(
        conn,
        project_id,
        None,
        Some(run_id),
        Some(node_run_id),
        "acceptance_attempt_failed",
        json!({"reason":reason}),
    )?;
    Ok(())
}

/// 验收技术失败结算。第二次同轮技术失败（attemptCount>=2）或产物修正耗尽时
/// 立即写当前轮 incomplete 并把 launch 置 exhausted，不再要求第三次人工 retry。
/// 取消只标记失败，不把用户取消伪装成技术失败次数。
pub(super) fn settle_acceptance_failure(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    node_run_id: &str,
    reason: &str,
    force_exhausted: bool,
    cancelled: bool,
) -> Result<(), String> {
    let Some(launch) = acceptance_launch_by_node(conn, project_id, run_id, node_run_id)? else {
        return Ok(());
    };
    if matches!(launch.status.as_str(), "completed" | "exhausted") {
        return Ok(());
    }
    let exhausted = !cancelled && (force_exhausted || launch.attempt_count >= 2);
    if exhausted {
        finalize_launch_incomplete(conn, project_id, &launch, reason)?;
        store::event(
            conn,
            project_id,
            None,
            Some(run_id),
            Some(node_run_id),
            "acceptance_round_incomplete",
            json!({
                "roundNo":launch.round_no,
                "roundId":launch.round_id,
                "attemptCount":launch.attempt_count,
                "reason":reason,
                "forceExhausted":force_exhausted
            }),
        )?;
    } else {
        mark_acceptance_attempt_failed(conn, project_id, run_id, node_run_id, reason)?;
    }
    Ok(())
}

struct AcceptanceCandidate {
    node_run_id: String,
    attempt: i64,
    hash: String,
}

fn acceptance_candidate(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
) -> Result<AcceptanceCandidate, String> {
    let candidate: Option<(String, i64, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT id,attempt,artifactJson,outputText FROM orchestration_node_run
             WHERE projectId=?1 AND runId=?2 AND nodeId='r07' AND status='succeeded' AND artifactJson IS NOT NULL
             ORDER BY attempt DESC LIMIT 1",
            params![project_id, run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let (node_run_id, attempt, artifact, output) =
        candidate.ok_or("acceptance_missing_candidate：没有可绑定的 r07 候选")?;
    let artifact: Value = artifact
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok())
        .ok_or("acceptance_missing_candidate：r07 产物引用无效")?;
    let hash = candidate_artifact_hash(&artifact)
        .or_else(|| output.as_deref().map(store::hash))
        .ok_or("acceptance_missing_candidate：r07 候选缺少哈希")?;
    Ok(AcceptanceCandidate {
        node_run_id,
        attempt,
        hash,
    })
}

fn launch_value(launch: &AcceptanceLaunch) -> Value {
    json!({
        "roundNo":launch.round_no,
        "roundId":launch.round_id,
        "maxAcceptanceRounds":launch.max_rounds,
        "snapshotId":launch.snapshot_id,
        "candidateNodeRunId":launch.candidate_node_run_id,
        "candidateRevision":launch.candidate_attempt.to_string(),
        "candidateHash":launch.candidate_hash,
        "attemptCount":launch.attempt_count,
        "status":launch.status
    })
}

fn producer_receipts(detail: &RunDetail, previous_report: &Value) -> Vec<Value> {
    let mut result = Vec::new();
    for issue in previous_report["issues"].as_array().into_iter().flatten() {
        let issue_id = issue["issueId"].as_str().unwrap_or("");
        let producer = issue["producerNodeId"].as_str().unwrap_or("");
        let node = detail
            .nodes
            .iter()
            .find(|node| node.node_id == producer && node.status == "succeeded");
        let Some(node) = node else {
            result.push(json!({
                "issueId":issue_id,"producerNodeId":producer,"status":"missing_receipt",
                "reason":"生产节点当前没有成功尝试"
            }));
            continue;
        };
        let output = node.output.as_deref().unwrap_or("");
        let parsed = serde_json::from_str::<Value>(output).unwrap_or(Value::Null);
        let entries = parsed["issueReceipts"]
            .as_array()
            .or_else(|| parsed["reworkReceipts"].as_array());
        let matched = entries.and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry["issueId"].as_str() == Some(issue_id))
                .cloned()
        });
        result.push(json!({
            "issueId":issue_id,
            "producerNodeId":producer,
            "nodeRunId":node.id,
            "attempt":node.attempt,
            "outputHash":store::hash(output),
            "status":matched.as_ref().and_then(|entry| entry["status"].as_str()).unwrap_or("missing_receipt"),
            "receipt":matched
        }));
    }
    result
}

fn previous_acceptance_value(
    conn: &Connection,
    detail: &RunDetail,
) -> Result<Option<Value>, String> {
    let rounds = acceptance_rounds_for_run(conn, &detail.summary.project_id, &detail.summary.id)?;
    let Some(round) = rounds.last() else {
        return Ok(None);
    };
    let report = &round["report"];
    Ok(Some(json!({
        "roundNo":round["roundNo"],
        "roundId":round["roundId"],
        "status":round["status"],
        "complete":round["complete"],
        "reportHash":round["reportHash"],
        "reportPath":round["receipt"]["handoff"]["path"],
        "candidateHash":round["candidateHash"],
        "issues":report["issues"],
        "previousIssueDispositions":report["previousIssueDispositions"],
        "unverifiedRanges":report["unverifiedRanges"],
        "plan":round["plan"],
        "producerReceipts":producer_receipts(detail, report)
    })))
}

fn acceptance_context(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
) -> Result<Value, String> {
    let snapshots = input_snapshots(conn, detail)?;
    let launch = acceptance_launch_by_node(
        conn,
        &detail.summary.project_id,
        &detail.summary.id,
        &node.id,
    )?;
    let (
        round_id,
        round_no,
        max_rounds,
        snapshot_id,
        candidate_node,
        candidate_attempt,
        candidate_hash,
        attempt_count,
    ) = if let Some(launch) = &launch {
        (
            launch.round_id.clone(),
            launch.round_no,
            launch.max_rounds,
            launch.snapshot_id.clone(),
            launch.candidate_node_run_id.clone(),
            launch.candidate_attempt,
            launch.candidate_hash.clone(),
            launch.attempt_count,
        )
    } else {
        let snapshot_id = snapshots["__sourceScope"]["snapshotId"]
            .as_str()
            .ok_or("acceptance_missing_snapshot：缺少冻结源码代")?
            .to_string();
        let candidate = acceptance_candidate(conn, &detail.summary.project_id, &detail.summary.id)?;
        let round_no = next_round_no(conn, &detail.summary.project_id, &detail.summary.id)?;
        (
            format!("{}:{}", detail.summary.id, round_no),
            round_no,
            max_acceptance_rounds(detail),
            snapshot_id,
            candidate.node_run_id,
            candidate.attempt,
            candidate.hash,
            1,
        )
    };
    Ok(json!({
        "kind":"acceptance_round_context",
        "schemaVersion":1,
        "runId":detail.summary.id,
        "roundId":round_id,
        "roundNo":round_no,
        "maxAcceptanceRounds":max_rounds,
        "snapshotId":snapshot_id,
        "candidateNodeRunId":candidate_node,
        "candidateRevision":candidate_attempt.to_string(),
        "candidateHash":candidate_hash,
        "launchAttemptCount":attempt_count,
        "sourcePathCount":manifest_paths(&snapshots).len(),
        "previousRound":previous_acceptance_value(conn, detail)?
    }))
}

fn array<'a>(value: &'a Value, field: &str) -> Result<&'a Vec<Value>, String> {
    value[field]
        .as_array()
        .ok_or_else(|| format!("acceptance_report_invalid：{field} 缺少数组"))
}

fn non_empty_text<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value[field]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .ok_or_else(|| format!("acceptance_report_invalid：{field} 缺少正文"))
}

fn manifest_paths(snapshots: &Value) -> Vec<String> {
    if let Some(paths) = snapshots["__sourceScope"]["paths"].as_array() {
        return paths
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
    }
    snapshots["__reverseSources"]
        .as_object()
        .map(|files| files.keys().cloned().collect())
        .unwrap_or_default()
}

fn merge_acceptance_pages(files: &[(String, String)]) -> Result<Value, String> {
    if let [(name, text)] = files {
        if name == "result.json" {
            return serde_json::from_str(text)
                .map_err(|_| "acceptance_report_invalid：result.json 不是合法 JSON".to_string());
        }
    }
    if files.is_empty() {
        return Err("acceptance_report_missing：未写入验收报告".into());
    }
    let mut pages = Vec::with_capacity(files.len());
    for (index, (name, text)) in files.iter().enumerate() {
        let expected = format!("acceptance-{:03}.json", index + 1);
        if name != &expected {
            return Err(format!(
                "acceptance_report_invalid：验收分页必须从 acceptance-001.json 连续编号，期望 {expected}"
            ));
        }
        pages.push(
            serde_json::from_str::<Value>(text)
                .map_err(|_| format!("acceptance_report_invalid：{name} 不是合法 JSON"))?,
        );
    }
    let mut merged = pages[0].clone();
    let scalar_fields = [
        "roundId",
        "roundNo",
        "maxAcceptanceRounds",
        "snapshotId",
        "candidateRevision",
        "candidateHash",
    ];
    for page in pages.iter().skip(1) {
        for field in scalar_fields {
            if page.get(field) != merged.get(field) {
                return Err(format!(
                    "acceptance_report_invalid：各验收分页的 {field} 必须一致"
                ));
            }
        }
        // complete、status、bidirectional 以最后写入页面为准。
        for field in ["complete", "status", "bidirectional"] {
            if page.get(field).is_some() {
                merged[field] = page[field].clone();
            }
        }
        for field in [
            "checkedPaths",
            "issues",
            "previousIssueDispositions",
            "unverifiedRanges",
            "crossPartitionFindings",
            "evidenceRefs",
            "unknowns",
            "omissions",
        ] {
            let rows = page[field].as_array().cloned().unwrap_or_default();
            if merged[field].is_null() {
                merged[field] = json!([]);
            }
            let target = merged[field]
                .as_array_mut()
                .ok_or_else(|| format!("acceptance_report_invalid：{field} 不是数组"))?;
            target.extend(rows);
        }
    }
    Ok(merged)
}

fn open_issues(report: &Value) -> Result<(Vec<Value>, Vec<String>), String> {
    let mut closed = BTreeSet::new();
    for disposition in array(report, "previousIssueDispositions")? {
        let status = non_empty_text(disposition, "status")?;
        if matches!(status, "resolved" | "closed") {
            closed.insert(non_empty_text(disposition, "issueId")?.to_string());
        }
    }
    let mut current = BTreeSet::new();
    let mut open = Vec::new();
    for issue in array(report, "issues")? {
        let id = non_empty_text(issue, "issueId")?.to_string();
        current.insert(id.clone());
        if !closed.contains(&id) {
            open.push(issue.clone());
        }
    }
    let mut unresolved_prior = Vec::new();
    for disposition in array(report, "previousIssueDispositions")? {
        let status = non_empty_text(disposition, "status")?;
        let id = non_empty_text(disposition, "issueId")?.to_string();
        if !matches!(status, "resolved" | "closed") && !current.contains(&id) {
            unresolved_prior.push(id);
        }
    }
    Ok((open, unresolved_prior))
}

fn checked_path_map(report: &Value) -> Result<BTreeMap<String, String>, String> {
    let mut map = BTreeMap::new();
    for row in array(report, "checkedPaths")? {
        let path = non_empty_text(row, "path")?.to_string();
        let status = non_empty_text(row, "status")?.to_string();
        if let Some(previous) = map.insert(path.clone(), status.clone()) {
            if previous != status {
                return Err(format!(
                    "acceptance_report_invalid：路径 {path} 出现互相矛盾的状态"
                ));
            }
        }
    }
    Ok(map)
}

/// 整轮审计是否完整。`complete` 是质量通过信号，不能替代本判定；
/// 只有双向核对、全路径处置、全清单巡检完成且无未验范围时，才允许派发返工。
fn audit_complete(report: &Value, snapshots: &Value) -> bool {
    let manifest = manifest_paths(snapshots);
    if manifest.is_empty() {
        return false;
    }
    let bidirectional_complete =
        ["requirementToSource", "sourceToRequirement"]
            .iter()
            .all(|side| {
                report["bidirectional"][side]["complete"]
                    .as_bool()
                    .unwrap_or(false)
            });
    if !bidirectional_complete {
        return false;
    }
    let checked = match checked_path_map(report) {
        Ok(checked) => checked,
        Err(_) => return false,
    };
    if !manifest.iter().all(|path| checked.contains_key(path)) {
        return false;
    }
    if checked.values().any(|status| status == "unresolved") {
        return false;
    }
    if !array(report, "unverifiedRanges").is_ok_and(|rows| rows.is_empty()) {
        return false;
    }
    let scanned: BTreeSet<String> = report["bidirectional"]["sourceToRequirement"]["scannedPaths"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    if !manifest.iter().all(|path| scanned.contains(path)) {
        return false;
    }
    if report["auditComplete"].as_bool() == Some(false) {
        return false;
    }
    if let Some(partitions) = report["partitions"].as_array() {
        if partitions.iter().any(|partition| {
            matches!(
                partition["status"].as_str(),
                Some("failed" | "incomplete" | "unresolved" | "blocked")
            )
        }) {
            return false;
        }
    }
    true
}

fn revision_matches(revision: &Value, attempt: i64, node_run_id: &str) -> bool {
    revision.as_i64() == Some(attempt)
        || revision.as_u64() == u64::try_from(attempt).ok()
        || revision.as_str() == Some(attempt.to_string().as_str())
        || revision.as_str() == Some(node_run_id)
}

fn rework_reset_nodes(definition: &FlowDefinition, producers: &BTreeSet<String>) -> Vec<String> {
    let mut affected = BTreeSet::new();
    let mut stack: Vec<String> = producers.iter().cloned().collect();
    while let Some(id) = stack.pop() {
        let Some(spec) = definition.nodes.iter().find(|node| node.id == id) else {
            continue;
        };
        if id == "start" || spec.kind == "end" {
            continue;
        }
        if !affected.insert(id.clone()) {
            continue;
        }
        for edge in definition.edges.iter().filter(|edge| edge.from == id) {
            stack.push(edge.to.clone());
        }
    }
    affected.into_iter().collect()
}

/// 在单一事务内封存验收回执并推进有限返工。通过条件只认 complete+passed；
/// 有未关闭问题时整轮汇总一次创建幂等返工计划；达到上限记录 limit_reached，
/// 不伪造通过，也不调用要求终态的人工 retry。
pub(super) fn record_acceptance(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    node_run_id: &str,
    report: &Value,
    mut artifact: Value,
    usage: &Usage,
) -> Result<AcceptanceRecord, String> {
    let detail = get(conn, project_id, run_id)?;
    let snapshots = input_snapshots(conn, &detail)?;
    // 验收正文的结构、覆盖与同代证据绑定由 FEAT-005 专属模块校验；
    // 共享层只追加轮次、候选哈希、快照与运行状态绑定。
    let mut normalized_report = report.clone();
    if let Some(revision) = normalized_report
        .get("candidateRevision")
        .and_then(Value::as_i64)
    {
        normalized_report["candidateRevision"] = json!(revision.to_string());
    }
    let bound_report = super::reverse_default::validate_acceptance_report(
        &normalized_report.to_string(),
        &snapshots,
    )?;
    let report = &bound_report;
    let report_hash =
        store::hash(serde_json::to_string(report).map_err(|error| error.to_string())?);
    let round_no = report["roundNo"].as_u64().unwrap_or(0) as i64;
    let round_id = report["roundId"].as_str().unwrap_or("").to_string();
    let candidate_hash = report["candidateHash"].as_str().unwrap_or("").to_string();
    let complete = report["complete"].as_bool().unwrap_or(false);
    artifact["report"] = report.clone();

    // 重复回执：同一 run/round 的同一候选与报告哈希直接返回既有结果，不再派发。
    let existing: Option<(String, String, String, i64, bool, bool)> = conn
        .query_row(
            "SELECT reportHash,candidateHash,status,roundNo,complete,
                    COALESCE(json_extract(receiptJson,'$.acceptance.fullAuditComplete'),0)
             FROM orchestration_acceptance_round
             WHERE projectId=?1 AND runId=?2 AND roundNo=?3",
            params![project_id, run_id, round_no],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some((
        stored_hash,
        stored_candidate,
        status,
        stored_round,
        stored_complete,
        stored_audit,
    )) = existing
    {
        if stored_hash == report_hash && stored_candidate == candidate_hash {
            let plan_id: Option<String> = conn
                .query_row(
                    "SELECT id FROM orchestration_rework_plan WHERE projectId=?1 AND runId=?2 AND roundNo=?3",
                    params![project_id, run_id, stored_round],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            return Ok(AcceptanceRecord {
                round_no: stored_round,
                status,
                complete: stored_complete,
                audit_complete: stored_audit,
                node_status: "unchanged".into(),
                rework_plan_id: plan_id,
                duplicate: true,
            });
        }
        return Err("acceptance_round_conflict：同一验收轮次已存在不同回执".into());
    }

    let current_snapshot_id = snapshots["__sourceScope"]["snapshotId"]
        .as_str()
        .ok_or("acceptance_missing_snapshot：缺少冻结源码代")?
        .to_string();
    let candidate = acceptance_candidate(conn, project_id, run_id)?;
    let existing_launch = acceptance_launch_by_round(conn, project_id, run_id, round_no)?;
    let (
        round_id,
        max_rounds,
        snapshot_id,
        candidate_node,
        candidate_attempt,
        candidate_hash,
        launch,
        launch_is_new,
    ) = if let Some(launch) = existing_launch {
        if launch.status == "exhausted" {
            return Err("acceptance_retry_exhausted：本轮验收已因技术失败停止".into());
        }
        if report["roundId"].as_str() != Some(launch.round_id.as_str()) {
            return Err("acceptance_round_binding_mismatch：报告 roundId 与启动绑定不一致".into());
        }
        if report["snapshotId"].as_str() != Some(launch.snapshot_id.as_str()) {
            return Err("acceptance_snapshot_mismatch：报告快照与启动绑定不一致".into());
        }
        if report["maxAcceptanceRounds"].as_u64() != Some(launch.max_rounds) {
            return Err("acceptance_round_limit_mismatch：报告验收上限与启动绑定不一致".into());
        }
        if candidate_hash != launch.candidate_hash {
            return Err("acceptance_candidate_mismatch：报告候选哈希与启动绑定不一致".into());
        }
        if !revision_matches(
            &report["candidateRevision"],
            launch.candidate_attempt,
            &launch.candidate_node_run_id,
        ) {
            return Err("acceptance_candidate_mismatch：报告候选修订与启动绑定不一致".into());
        }
        if candidate.hash != launch.candidate_hash
            || candidate.node_run_id != launch.candidate_node_run_id
            || candidate.attempt != launch.candidate_attempt
        {
            return Err("acceptance_candidate_changed：验收启动后候选已变化".into());
        }
        (
            launch.round_id.clone(),
            launch.max_rounds,
            launch.snapshot_id.clone(),
            launch.candidate_node_run_id.clone(),
            launch.candidate_attempt,
            launch.candidate_hash.clone(),
            launch,
            false,
        )
    } else {
        // 直接回执（测试或旧调用）没有 launch 行时，按下一轮绑定当前候选。
        if report["snapshotId"].as_str() != Some(current_snapshot_id.as_str()) {
            return Err("acceptance_snapshot_mismatch：报告快照与当前冻结源码代不一致".into());
        }
        if candidate_hash != candidate.hash {
            return Err("acceptance_candidate_mismatch：报告候选哈希与当前候选不一致".into());
        }
        if !revision_matches(
            &report["candidateRevision"],
            candidate.attempt,
            &candidate.node_run_id,
        ) {
            return Err("acceptance_candidate_mismatch：报告候选修订与当前候选不一致".into());
        }
        let max_rounds = max_acceptance_rounds(&detail);
        if report["maxAcceptanceRounds"].as_u64() != Some(max_rounds) {
            return Err("acceptance_round_limit_mismatch：报告验收上限与固定计划不一致".into());
        }
        let expected = next_round_no(conn, project_id, run_id)?;
        if round_no != expected {
            return Err(format!(
                "acceptance_round_stale：报告轮次 {round_no} 与宿主期望轮次 {expected} 不一致"
            ));
        }
        if round_no > max_rounds as i64 {
            return Err("acceptance_limit_reached：不得在达到验收上限后自行开启新轮次".into());
        }
        let launch = AcceptanceLaunch {
            id: new_id("acceptlaunch"),
            round_no,
            round_id: round_id.clone(),
            max_rounds,
            snapshot_id: current_snapshot_id.clone(),
            candidate_node_run_id: candidate.node_run_id.clone(),
            candidate_attempt: candidate.attempt,
            candidate_hash: candidate.hash.clone(),
            node_run_id: node_run_id.to_string(),
            attempt_count: 1,
            status: "running".into(),
        };
        (
            round_id.clone(),
            max_rounds,
            current_snapshot_id.clone(),
            candidate.node_run_id.clone(),
            candidate.attempt,
            candidate.hash.clone(),
            launch,
            true,
        )
    };

    let declared_status = report["status"].as_str().unwrap_or("").to_string();
    let (issues, unresolved_prior) = open_issues(report)?;
    let audit_complete = audit_complete(report, &snapshots);
    let at_limit = round_no >= max_rounds as i64;
    let passed = declared_status == "passed"
        && complete
        && issues.is_empty()
        && unresolved_prior.is_empty()
        && audit_complete;
    let mut status = if passed {
        "passed"
    } else if !issues.is_empty()
        && unresolved_prior.is_empty()
        && audit_complete
        && matches!(declared_status.as_str(), "passed" | "rework_ready")
    {
        if at_limit {
            "limit_reached"
        } else {
            "rework_ready"
        }
    } else if declared_status == "limit_reached" && at_limit && !issues.is_empty() && audit_complete
    {
        "limit_reached"
    } else {
        // incomplete／checking／collecting、审计未完成或无法组成可派发问题时停止；
        // 不能因为出现 issues 就在未验完整轮前提前返工。
        "incomplete"
    };
    let effective_complete = status == "passed" && complete;
    let node_status = if matches!(status, "passed" | "rework_ready") {
        "succeeded"
    } else {
        "failed"
    };

    let producers: BTreeSet<String> = issues
        .iter()
        .filter_map(|issue| issue["producerNodeId"].as_str())
        .map(str::to_string)
        .collect();
    let mut reset_nodes = if status == "rework_ready" {
        rework_reset_nodes(&detail.definition, &producers)
    } else {
        vec![]
    };
    if status == "rework_ready" && !reset_nodes.iter().any(|id| id == "r11_accept") {
        // 没有可重跑的验收路径时不能假装已经派发返工。
        status = "incomplete";
        reset_nodes.clear();
    }

    artifact["acceptance"] = json!({
        "status":status,
        "reportStatus":declared_status,
        "complete":effective_complete,
        "fullAuditComplete":audit_complete,
        "roundNo":round_no,
        "roundId":round_id,
        "maxAcceptanceRounds":max_rounds,
        "snapshotId":snapshot_id,
        "candidateNodeRunId":candidate_node,
        "candidateRevision":candidate_attempt,
        "candidateHash":candidate_hash,
        "reportHash":report_hash,
        "launchId":launch.id,
        "launchAttemptCount":launch.attempt_count,
        "openIssueCount":issues.len(),
        "issueCount":report["issues"].as_array().map_or(0, Vec::len),
        "reportPath":artifact["handoff"]["path"],
    });

    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    if launch_is_new {
        tx.execute(
            "INSERT INTO orchestration_acceptance_launch(id,projectId,runId,roundNo,roundId,maxRounds,snapshotId,candidateNodeRunId,candidateAttempt,candidateHash,nodeRunId,attemptCount,status,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'running',?13,?13)",
            params![
                launch.id,
                project_id,
                run_id,
                launch.round_no,
                launch.round_id,
                launch.max_rounds as i64,
                launch.snapshot_id,
                launch.candidate_node_run_id,
                launch.candidate_attempt,
                launch.candidate_hash,
                launch.node_run_id,
                launch.attempt_count,
                now_ms()
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.execute(
        "INSERT INTO orchestration_acceptance_round(id,projectId,runId,roundNo,roundId,maxRounds,snapshotId,candidateNodeRunId,candidateAttempt,candidateHash,status,complete,reportHash,reportJson,receiptJson,createdAt,updatedAt)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?16)",
        params![
            new_id("acceptround"),
            project_id,
            run_id,
            round_no,
            round_id,
            max_rounds as i64,
            snapshot_id,
            candidate_node,
            candidate_attempt,
            candidate_hash,
            status,
            effective_complete,
            report_hash,
            report.to_string(),
            artifact.to_string(),
            now_ms()
        ],
    )
    .map_err(|error| error.to_string())?;

    let mut plan_id = None;
    let mut plan_value = None;
    if status == "rework_ready" {
        let mut batches: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for issue in &issues {
            let producer = issue["producerNodeId"].as_str().unwrap_or("").to_string();
            let issue_id = issue["issueId"].as_str().unwrap_or("").to_string();
            batches.entry(producer).or_default().push(issue_id);
        }
        let mut sorted_issue_ids: Vec<String> = issues
            .iter()
            .filter_map(|issue| issue["issueId"].as_str().map(str::to_string))
            .collect();
        sorted_issue_ids.sort();
        let idempotency_key = store::hash(
            serde_json::to_string(&json!([
                run_id,
                round_id,
                round_no,
                candidate_hash,
                sorted_issue_ids
            ]))
            .map_err(|error| error.to_string())?,
        );
        let plan = json!({
            "kind":"acceptance_rework_plan",
            "schemaVersion":1,
            "runId":run_id,
            "roundId":round_id,
            "roundNo":round_no,
            "reportHash":report_hash,
            "fullAuditComplete":audit_complete,
            "candidateHash":candidate_hash,
            "snapshotId":snapshot_id,
            "maxAcceptanceRounds":max_rounds,
            "issues":issues,
            "batches":batches.iter().map(|(producer,ids)| json!({"producerNodeId":producer,"issueIds":ids})).collect::<Vec<_>>(),
            "resetNodeIds":reset_nodes,
            "createdAt":now_ms()
        });
        let existing_plan: Option<String> = tx
            .query_row(
                "SELECT id FROM orchestration_rework_plan WHERE projectId=?1 AND runId=?2 AND roundNo=?3",
                params![project_id, run_id, round_no],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        if existing_plan.is_none() {
            let id = new_id("reworkplan");
            tx.execute(
                "INSERT INTO orchestration_rework_plan(id,projectId,runId,roundNo,idempotencyKey,planJson,appliedAt,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?7)",
                params![
                    id,
                    project_id,
                    run_id,
                    round_no,
                    idempotency_key,
                    plan.to_string(),
                    now_ms()
                ],
            )
            .map_err(|error| error.to_string())?;
            plan_id = Some(id);
            plan_value = Some(plan);
        } else {
            plan_id = existing_plan;
            plan_value = tx
                .query_row(
                    "SELECT planJson FROM orchestration_rework_plan WHERE projectId=?1 AND runId=?2 AND roundNo=?3",
                    params![project_id, run_id, round_no],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(|error| error.to_string())?
                .and_then(|text| serde_json::from_str::<Value>(&text).ok());
        }
    }

    tx.execute(
        "UPDATE orchestration_node_run SET usageJson=?1,artifactJson=?2 WHERE id=?3 AND projectId=?4 AND status='running'",
        params![
            serde_json::to_string(usage).map_err(|error| error.to_string())?,
            artifact.to_string(),
            node_run_id,
            project_id
        ],
    )
    .map_err(|error| error.to_string())?;

    let report_text = report.to_string();
    let reason = match status {
        "passed" => None,
        "rework_ready" => Some("验收发现问题，已汇总并创建整轮返工计划"),
        "limit_reached" => Some("已达到验收轮次上限，保留候选与未解决问题，未通过"),
        _ => Some("验收未完成或不完整，保留已发现问题和未验范围"),
    };
    let failure = match status {
        "limit_reached" => Some("acceptance_limit_reached"),
        "incomplete" => Some("acceptance_incomplete"),
        _ => None,
    };
    if !update_node(
        &tx,
        project_id,
        run_id,
        node_run_id,
        node_status,
        reason,
        failure,
        Some(&report_text),
    )? {
        return Err("acceptance_stale_receipt：验收尝试已被新尝试替代".into());
    }

    if status == "rework_ready" {
        let assignment = json!({
            "kind":"acceptance_rework_assignment",
            "artifactStatus":"sealed",
            "planId":plan_id,
            "roundNo":round_no,
            "roundId":round_id,
            "reportHash":report_hash,
            "fullAuditComplete":audit_complete,
            "candidateHash":candidate_hash,
            "snapshotId":snapshot_id,
            "plan":plan_value
        });
        for id in &reset_nodes {
            let spec = detail
                .definition
                .nodes
                .iter()
                .find(|node| &node.id == id)
                .ok_or_else(|| format!("返工节点 {id} 不在已发布定义中"))?;
            let previous = detail
                .nodes
                .iter()
                .find(|node| &node.node_id == id)
                .ok_or_else(|| format!("返工节点 {id} 没有当前尝试"))?;
            let new_attempt = insert_node(&tx, project_id, run_id, spec, previous.attempt + 1)?;
            if spec.kind == "exec" {
                // 把含全部 issues 的返工计划绑定到该尝试，node_sources 会作为受检原件注入。
                tx.execute(
                    "UPDATE orchestration_node_run SET artifactJson=?1 WHERE id=?2 AND projectId=?3 AND status='pending'",
                    params![assignment.to_string(), new_attempt, project_id],
                )
                .map_err(|error| error.to_string())?;
            }
        }
        tx.execute(
            "UPDATE orchestration_run SET status='running',reason=?1,endedAt=NULL,updatedAt=?2 WHERE projectId=?3 AND id=?4",
            params![
                format!("验收返工第 {} 轮已派发", round_no),
                now_ms(),
                project_id,
                run_id
            ],
        )
        .map_err(|error| error.to_string())?;
        store::event(
            &tx,
            project_id,
            Some(&detail.summary.flow_id),
            Some(run_id),
            Some(node_run_id),
            "acceptance_rework_planned",
            json!({"roundNo":round_no,"roundId":round_id,"planId":plan_id,"issues":issues,"resetNodeIds":reset_nodes}),
        )?;
    }

    tx.execute(
        "UPDATE orchestration_acceptance_launch SET status='completed',nodeRunId=?1,updatedAt=?2 WHERE projectId=?3 AND id=?4",
        params![node_run_id, now_ms(), project_id, launch.id],
    )
    .map_err(|error| error.to_string())?;
    store::event(
        &tx,
        project_id,
        Some(&detail.summary.flow_id),
        Some(run_id),
        Some(node_run_id),
        if status == "passed" {
            "acceptance_passed"
        } else if status == "rework_ready" {
            "acceptance_rework_ready"
        } else {
            "acceptance_stopped"
        },
        json!({"roundNo":round_no,"roundId":round_id,"status":status,"complete":effective_complete,"fullAuditComplete":audit_complete,"issueCount":issues.len(),"reportHash":report_hash,"candidateHash":candidate_hash,"launchId":launch.id,"launchAttemptCount":launch.attempt_count}),
    )?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(AcceptanceRecord {
        round_no,
        status: status.to_string(),
        complete: effective_complete,
        audit_complete,
        node_status: node_status.to_string(),
        rework_plan_id: plan_id,
        duplicate: false,
    })
}

pub(super) fn acceptance_output(
    node: &NodeRun,
    files: &[(String, String)],
    snapshots: &Value,
    _detail: &RunDetail,
) -> Result<(String, Value), String> {
    if cfg_str(&node.config, "reverseOutput", "") != ACCEPTANCE_PORT {
        return Err("acceptance_report_invalid：节点不是验收出口".into());
    }
    let report = merge_acceptance_pages(files)?;
    let bound = super::reverse_default::validate_acceptance_report(&report.to_string(), snapshots)
        .map_err(|error| {
            if error.starts_with("acceptance_report_invalid") {
                error
            } else {
                format!("acceptance_report_invalid：{error}")
            }
        })?;
    Ok((bound.to_string(), bound))
}

pub(super) fn acceptance_output_text(
    node: &NodeRun,
    raw: &str,
    snapshots: &Value,
) -> Result<(String, Value), String> {
    if cfg_str(&node.config, "reverseOutput", "") != ACCEPTANCE_PORT {
        return Err("acceptance_report_invalid：节点不是验收出口".into());
    }
    let report: Value = serde_json::from_str(raw).map_err(|error| {
        format!(
            "acceptance_report_invalid：验收正文不是结构化 JSON（第 {} 行第 {} 列）",
            error.line(),
            error.column()
        )
    })?;
    let bound = super::reverse_default::validate_acceptance_report(&report.to_string(), snapshots)
        .map_err(|error| {
            if error.starts_with("acceptance_report_invalid") {
                error
            } else {
                format!("acceptance_report_invalid：{error}")
            }
        })?;
    Ok((bound.to_string(), bound))
}

pub(super) fn input_snapshots(conn: &Connection, detail: &RunDetail) -> Result<Value, String> {
    let snapshots: String = conn
        .query_row(
            "SELECT inputSnapshotsJson FROM orchestration_run WHERE projectId=?1 AND id=?2",
            params![detail.summary.project_id, detail.summary.id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let mut snapshots: Value =
        serde_json::from_str(&snapshots).map_err(|error| error.to_string())?;
    super::plan_patch::project_snapshots(
        conn,
        &detail.summary.project_id,
        &detail.summary.id,
        &mut snapshots,
    )?;
    Ok(snapshots)
}

pub struct NodeInput {
    pub(super) label: String,
    pub(super) text: String,
    pub(super) record: Value,
    pub(super) handoff: Option<Value>,
}

pub fn node_sources(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
) -> Result<Vec<NodeInput>, String> {
    let mut inputs = vec![];
    let edges = engine::edge_states(&detail.definition, &detail.nodes);
    let return_entry = engine::is_return_entry(&detail.definition, node);
    let ancestors = cfg_str(&node.config, "inputMode", "") == "ancestors";
    let mut pending = vec![node.node_id.clone()];
    let mut seen = std::collections::BTreeSet::new();
    while let Some(target) = pending.pop() {
        for edge in detail.definition.edges.iter().filter(|edge| {
            !edge.is_return()
                && edge.to == target
                && (edges.get(&edge.id).is_some_and(|state| state == "active")
                    || (target == node.node_id
                        && return_entry
                        && detail.nodes.iter().any(|upstream| {
                            upstream.node_id == edge.from && upstream.status == "succeeded"
                        })))
        }) {
            if !seen.insert(edge.from.clone()) {
                continue;
            }
            if let Some(n) = detail.nodes.iter().find(|n| n.node_id == edge.from) {
                if ancestors && n.status != "succeeded" {
                    continue;
                }
                let model_join = n.kind == "join" && cfg_str(&n.config, "mode", "local") == "model";
                if ancestors
                    || (!model_join
                        && matches!(
                            n.kind.as_str(),
                            "join" | "branch" | "start" | "human" | "system"
                        ))
                {
                    pending.push(n.node_id.clone());
                }
                if ancestors
                    || model_join
                    || matches!(n.kind.as_str(), "exec" | "review" | "human" | "system")
                {
                    if let Some(output) = &n.output {
                        inputs.push(NodeInput {
                            label: format!("上游 {}（尝试{}）", n.title, n.attempt),
                            text: output.clone(),
                            record: json!({"nodeId":n.node_id,"nodeType": &n.kind,"nodeRunId":n.id,"attempt":n.attempt,"hash":store::hash(output)}),
                            handoff: n.artifact.as_ref().and_then(|item| item.get("handoff")).cloned(),
                        });
                    }
                }
            }
        }
    }
    let mut snapshots = input_snapshots(conn, detail)?;
    if let Some(list) = snapshots
        .get_mut(&node.node_id)
        .and_then(Value::as_array_mut)
    {
        for item in list {
            let record = item
                .as_object_mut()
                .ok_or("config_missing：固定输入快照无效")?;
            let text = match record.remove("content") {
                Some(Value::String(text)) => text,
                _ => return Err("config_missing：固定输入快照缺少正文".into()),
            };
            if record.get("hash").and_then(Value::as_str) != Some(store::hash(&text).as_str()) {
                return Err("config_missing：固定输入快照与历史摘要不一致".into());
            }
            inputs.push(NodeInput {
                label: format!("固定文件快照 {}", item["path"].as_str().unwrap_or("")),
                text,
                record: item.take(),
                handoff: None,
            });
        }
    }
    if node
        .artifact
        .as_ref()
        .is_some_and(|artifact| artifact["kind"] == "acceptance_rework_assignment")
    {
        let text = serde_json::to_string_pretty(node.artifact.as_ref().unwrap())
            .map_err(|error| error.to_string())?;
        inputs.push(NodeInput {
            label: "整轮验收返工计划（全部问题、责任批次与预期修改）".into(),
            text: text.clone(),
            record: json!({"nodeId":"host-rework-plan","hash":store::hash(&text),"roundNo":node.artifact.as_ref().unwrap()["roundNo"]}),
            handoff: None,
        });
    }
    if node
        .artifact
        .as_ref()
        .is_some_and(|artifact| artifact["kind"] == "flow_return_assignment")
    {
        let assignment = node.artifact.as_ref().unwrap();
        let text = serde_json::to_string_pretty(assignment).map_err(|error| error.to_string())?;
        inputs.push(NodeInput {
            label: "评审退回意见与指定修正目标".into(),
            text: text.clone(),
            record: json!({"nodeId":"host-flow-return","hash":store::hash(&text)}),
            handoff: None,
        });
        if let Some(previous) = assignment.get("previousResult") {
            let output = previous["output"]
                .as_str()
                .ok_or("config_missing：返工上一产物缺少正文")?;
            if previous["nodeId"].as_str() != Some(node.node_id.as_str())
                || previous["hash"].as_str() != Some(store::hash(output).as_str())
            {
                return Err("config_missing：返工上一产物绑定或摘要无效".into());
            }
            inputs.push(NodeInput {
                label: "本节点上一产物（仅供修正，不作为当前结果）".into(),
                text: output.to_string(),
                record: json!({"nodeId":node.node_id,"nodeRunId":previous["nodeRunId"],
                    "attempt":previous["attempt"],"hash":previous["hash"],"previousAttempt":true}),
                handoff: previous
                    .get("handoff")
                    .filter(|handoff| !handoff.is_null())
                    .cloned(),
            });
        }
    } else if ancestors {
        // 当前评审已被新尝试替换时，单独交付最近否决任务；不复活旧attempt作为当前祖先。
        let mut query = conn.prepare("SELECT payloadJson FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='return_applied' ORDER BY seq DESC")
            .map_err(|error| error.to_string())?;
        let rows = query
            .query_map(
                params![detail.summary.project_id, detail.summary.id],
                |row| row.get::<_, String>(0),
            )
            .map_err(|error| error.to_string())?;
        for row in rows {
            let event: Value = serde_json::from_str(&row.map_err(|error| error.to_string())?)
                .map_err(|error| error.to_string())?;
            let assignment = &event["assignment"];
            let relevant = assignment["targetNodeIds"]
                .as_array()
                .is_some_and(|targets| {
                    targets.iter().any(|target| {
                        target.as_str().is_some_and(|target| {
                            flow::normal_reachable(&detail.definition, target, &node.node_id)
                        })
                    })
                });
            if !relevant {
                continue;
            }
            let text =
                serde_json::to_string_pretty(assignment).map_err(|error| error.to_string())?;
            inputs.push(NodeInput {
                label: "最近评审否决与返工任务（历史意见，非当前评审结论）".into(),
                text: text.clone(),
                record: json!({"nodeId":"host-flow-return","hash":store::hash(&text),"returnNo":assignment["returnNo"]}),
                handoff: None,
            });
            break;
        }
    }
    if node.node_id == "r11_accept" && detail.definition.acceptance_node().is_some() {
        let context = acceptance_context(conn, detail, node)?;
        let text = serde_json::to_string_pretty(&context).map_err(|error| error.to_string())?;
        inputs.push(NodeInput {
            label: "宿主冻结的验收轮次与候选绑定".into(),
            text: text.clone(),
            record: json!({"nodeId":"host-acceptance-context","hash":store::hash(&text),"roundNo":context["roundNo"]}),
            handoff: None,
        });
    }
    super::collaboration::validate_inputs(conn, detail, node, &mut inputs)?;
    Ok(inputs)
}

pub fn review_input(inputs: &[NodeInput]) -> Result<(String, Value), String> {
    let text = inputs
        .iter()
        .map(|input| format!("{}：\n{}", input.label, input.text))
        .collect::<Vec<_>>()
        .join("\n\n");
    if text.len() > 512 * 1024 {
        return Err("隔离评审的固定输入超出512KiB，请缩小评审范围".into());
    }
    Ok((
        text,
        json!(inputs.iter().map(|input| &input.record).collect::<Vec<_>>()),
    ))
}

/// 评审输入只交出运行记忆路径，正文由评审 CLI 自行读取。
pub(super) fn review_input_paths(
    root: &std::path::Path,
    run_id: &str,
    node: &NodeRun,
    inputs: &[NodeInput],
) -> Result<(String, Value), String> {
    let mut references = Vec::with_capacity(inputs.len());
    let mut consumed = Vec::with_capacity(inputs.len());
    for (index, input) in inputs.iter().enumerate() {
        let name = format!("input-{index:02}");
        let path = super::run_memory::write_review_input(root, run_id, node, &name, &input.text)?;
        references.push(json!({"label":input.label,"path":path,"hash":store::hash(&input.text)}));
        consumed.push(input.record.clone());
    }
    let text = format!(
        "本节点评审材料已写入运行记忆，请按路径自行读取；不要要求宿主内联正文。\n{}",
        serde_json::to_string_pretty(&references).map_err(|error| error.to_string())?
    );
    Ok((text, json!(consumed)))
}

pub(super) fn reverse_review_input(
    root: &std::path::Path,
    run_id: &str,
    detail: &RunDetail,
    snapshots: &Value,
    node: &NodeRun,
) -> Result<(String, Value), String> {
    const LIMIT: usize = 512 * 1024;
    let bundle_node = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "r10" && node.status == "succeeded")
        .ok_or("review_rejected：整包校验未完成")?;
    let body = bundle_node
        .output
        .as_deref()
        .ok_or("review_rejected：缺少整包正文")?;
    let bundle: Value =
        serde_json::from_str(body).map_err(|_| "review_rejected：整包正文不是结构化产物")?;
    let file_produced = detail
        .definition
        .nodes
        .iter()
        .any(|node| node.id == "r07" && super::reverse_default::writes_artifacts(&node.config));
    let eligible =
        bundle["status"] == "ready_for_review" || (file_produced && bundle["status"] == "partial");
    if bundle["kind"] != "candidate_bundle" || !eligible {
        return Err("review_rejected：候选整包的覆盖尚不完整".into());
    }
    let mut consumed = Vec::new();
    for id in ["r07", "r09"] {
        let producer = detail
            .nodes
            .iter()
            .find(|node| node.node_id == id && node.status == "succeeded")
            .ok_or_else(|| format!("review_rejected：产物生产节点 {id} 未完成"))?;
        let reference = producer
            .artifact
            .as_ref()
            .and_then(|a| a.get("handoff"))
            .cloned()
            .ok_or_else(|| format!("review_rejected：{id} 缺少受管产物引用"))?;
        let handoff: files::Handoff =
            serde_json::from_value(reference).map_err(|_| "review_rejected：受管引用格式错误")?;
        let output = producer
            .output
            .as_deref()
            .ok_or("review_rejected：缺少受管产物正文")?;
        files::verify_handoff(root, run_id, &handoff, output)?;
        consumed.push(json!({"nodeId":id,"nodeRunId":producer.id,"attempt":producer.attempt,"handoff":handoff}));
    }
    let snapshot_id = snapshots["__sourceScope"]["snapshotId"]
        .as_str()
        .ok_or("review_rejected：缺少冻结源码代")?;
    let mut frozen = format!("以下为同一源码快照的逆向候选、需求和设计正文及实证摘录。核对业务边界、父链、关键行为、遗漏和编造的内容，只提交评审结果。\n\n{body}\n\n证据摘录：\n");
    let mut cache = std::collections::BTreeMap::<&str, String>::new();
    let mut seen = std::collections::BTreeSet::new();
    for section in ["requirements", "designs"] {
        let evidence = bundle[section]["evidenceRefs"]
            .as_array()
            .ok_or("review_rejected：整包缺少证据表")?;
        for record in evidence {
            let path = record["path"]
                .as_str()
                .ok_or("review_rejected：证据路径缺失")?;
            let first = record["startLine"]
                .as_u64()
                .ok_or("review_rejected：证据起始行缺失")?;
            let last = record["endLine"]
                .as_u64()
                .ok_or("review_rejected：证据结束行缺失")?;
            if first == 0 || last < first {
                return Err("review_rejected：证据行范围无效".into());
            }
            if !seen.insert((path, first, last)) {
                continue;
            }
            if !cache.contains_key(path) {
                let bytes = super::scope::read_frozen_source(
                    snapshot_id,
                    path,
                    &snapshots["__reverseSources"][path],
                )?;
                cache.insert(path, String::from_utf8_lossy(&bytes).into_owned());
            }
            let lines = cache[path]
                .lines()
                .skip((first - 1) as usize)
                .take((last - first + 1) as usize)
                .collect::<Vec<_>>();
            if lines.len() as u64 != last - first + 1 {
                return Err("review_rejected：冻结源码行范围已失效".into());
            }
            frozen.push_str(
                &serde_json::to_string(
                    &json!({"path":path,"startLine":first,"endLine":last,"lines":lines}),
                )
                .map_err(|error| error.to_string())?,
            );
            frozen.push('\n');
        }
    }
    consumed.push(json!({"nodeId":"r10","nodeRunId":bundle_node.id,"attempt":bundle_node.attempt,"bundleHash":store::hash(body),"snapshotId":snapshot_id,"excerptCount":seen.len()}));
    // Legacy no-tools review must retain its original inline contract. The new
    // restricted mode uses a separate frozen manifest and never falls back here.
    if frozen.len() > LIMIT {
        return Err("隔离评审的固定输入超出512KiB，请缩小评审范围".into());
    }
    let _ = node;
    Ok((frozen, json!(consumed)))
}

pub fn referenced_input(
    root: &std::path::Path,
    run_id: &str,
    inputs: Vec<NodeInput>,
) -> Result<(String, Value), String> {
    referenced_input_in(root, None, run_id, inputs)
}

pub(super) fn referenced_input_in(
    root: &std::path::Path,
    destination: Option<&std::path::Path>,
    run_id: &str,
    inputs: Vec<NodeInput>,
) -> Result<(String, Value), String> {
    referenced_input_with_options(root, destination, run_id, inputs, false)
}

pub(super) fn referenced_input_enriched(
    root: &std::path::Path,
    destination: Option<&std::path::Path>,
    run_id: &str,
    inputs: Vec<NodeInput>,
) -> Result<(String, Value), String> {
    referenced_input_with_options(root, destination, run_id, inputs, true)
}

fn compact_preview(text: &str) -> String {
    let collapsed = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(3)
        .collect::<Vec<_>>()
        .join(" ");
    let mut out = String::new();
    for ch in collapsed.chars().take(140) {
        out.push(ch);
    }
    if collapsed.chars().count() > 140 {
        out.push('…');
    }
    out
}

fn referenced_input_with_options(
    root: &std::path::Path,
    destination: Option<&std::path::Path>,
    run_id: &str,
    inputs: Vec<NodeInput>,
    include_metadata: bool,
) -> Result<(String, Value), String> {
    let mut references = Vec::with_capacity(inputs.len());
    let mut consumed = Vec::with_capacity(inputs.len());
    for mut input in inputs {
        let handoff = match input.handoff {
            Some(reference) => {
                let handoff: files::Handoff = serde_json::from_value(reference)
                    .map_err(|_| "config_missing：上游产物引用无效")?;
                files::verify_handoff(root, run_id, &handoff, &input.text)?;
                handoff
            }
            None => files::handoff(root, run_id, &input.text)?,
        };
        if let Some(destination) = destination {
            files::project_handoff(root, destination, run_id, &handoff, &input.text)?;
        }
        let mut row = json!({"label":input.label,"path":handoff.path});
        if include_metadata {
            row["bytes"] = json!(input.text.len());
            row["lines"] = json!(input.text.lines().count());
            let preview = compact_preview(&input.text);
            if !preview.is_empty() {
                row["preview"] = json!(preview);
            }
        }
        references.push(row);
        input.record["handoff"] = json!(handoff);
        consumed.push(input.record);
    }
    let text = if references.is_empty() {
        String::new()
    } else {
        serde_json::to_string_pretty(&references).map_err(|error| error.to_string())?
    };
    Ok((text, json!(consumed)))
}

/// Only reverse v3 execution callers opt in. The DB text, seal and original
/// handoff stay byte-exact; this envelope contains metadata, never input bodies.
pub(super) fn referenced_readable_input_in(
    root: &std::path::Path,
    destination: &std::path::Path,
    run_id: &str,
    inputs: Vec<NodeInput>,
) -> Result<(String, Value), String> {
    let root = std::fs::canonicalize(root).map_err(|_| "json_read_view_root_invalid")?;
    let destination =
        std::fs::canonicalize(destination).map_err(|_| "json_read_view_destination_invalid")?;
    let mut references = Vec::with_capacity(inputs.len());
    let mut consumed = Vec::with_capacity(inputs.len());
    // Reuse only verified copies. Unlike project_handoff's new-file contract,
    // repeated input references in a node may legitimately share a view hash.
    let project = |handoff: &files::Handoff, text: &str| -> Result<(), String> {
        files::verify_handoff(&root, run_id, handoff, text)?;
        match std::fs::symlink_metadata(destination.join(&handoff.path)) {
            Ok(_) => files::verify_handoff(&destination, run_id, handoff, text),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                files::project_handoff(&root, &destination, run_id, handoff, text)
            }
            Err(_) => Err("json_read_view_projection_invalid".into()),
        }
    };
    for mut input in inputs {
        if input.text.len() > 8 * 1024 * 1024 {
            return Err("json_read_view_source_limit：原始输入超过8MiB，不截断正文".into());
        }
        if input
            .record
            .get("hash")
            .is_some_and(|hash| hash.as_str() != Some(store::hash(&input.text).as_str()))
        {
            return Err("json_read_view_source_hash_mismatch".into());
        }
        let handoff = match input.handoff {
            Some(reference) => {
                let handoff: files::Handoff = serde_json::from_value(reference)
                    .map_err(|_| "config_missing：上游产物引用无效")?;
                files::verify_handoff(&root, run_id, &handoff, &input.text)?;
                handoff
            }
            None => files::handoff(&root, run_id, &input.text)?,
        };
        let view =
            super::run_memory::verified_json_read_view(&root, run_id, &handoff, &input.text)?;
        project(&handoff, &input.text)?;
        let original = json!({"path":handoff.path,"hash":handoff.hash,"bytes":input.text.len()});
        if let Some((derived, text)) = view {
            project(&derived, &text)?;
            let metadata = json!({"path":derived.path,"hash":derived.hash,"bytes":text.len(),
                "lineCount":text.lines().count(),"formatVersion":"json-readable-v1"});
            references.push(json!({"label":input.label,"path":derived.path,"original":original,"derived":metadata}));
            input.record["original"] = original;
            input.record["derived"] = metadata;
        } else {
            references.push(json!({"label":input.label,"path":handoff.path}));
        }
        files::verify_handoff(&root, run_id, &handoff, &input.text)?;
        input.record["handoff"] = json!(handoff);
        consumed.push(input.record);
    }
    let text = if references.is_empty() {
        String::new()
    } else {
        serde_json::to_string_pretty(&references).map_err(|error| error.to_string())?
    };
    Ok((text, json!(consumed)))
}

#[cfg(test)]
mod json_read_view_tests {
    use super::*;
    use std::path::{Path, PathBuf};
    struct Root(PathBuf);
    impl Root {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("json-read-view-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&path).unwrap();
            Self(std::fs::canonicalize(path).unwrap())
        }
    }
    impl Drop for Root {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn input(root: &Path, text: &str) -> NodeInput {
        NodeInput {
            label: "upstream".into(),
            text: text.into(),
            record: json!({"nodeId":"scan","nodeRunId":"nr-scan","attempt":2,"hash":store::hash(text)}),
            handoff: Some(json!(files::handoff(root, "readable-test", text).unwrap())),
        }
    }
    #[test]
    fn json_read_view_large_complete_semantic_body_and_seal_preserved() {
        let root = Root::new();
        let destination = Root::new();
        let value = json!({"entries":(0..3000).map(|n| json!({"id":n,"name":"完整中文🙂","values":[null,true,-12,18446744073709551615u64,0.125,1.5e30]})).collect::<Vec<_>>(),
            "zz_tail":"TAIL_MARKER_NOT_INLINE"});
        let compact = value.to_string();
        assert!(compact.len() > 100_000);
        assert_eq!(compact.lines().count(), 1);
        let item = input(&root.0, &compact);
        let source: files::Handoff = serde_json::from_value(item.handoff.clone().unwrap()).unwrap();
        let (prompt, consumed) =
            referenced_readable_input_in(&root.0, &destination.0, "readable-test", vec![item])
                .unwrap();
        let refs: Value = serde_json::from_str(&prompt).unwrap();
        let derived: files::Handoff = serde_json::from_value(refs[0]["derived"].clone()).unwrap();
        let pretty = std::fs::read_to_string(destination.0.join(&derived.path)).unwrap();
        assert!(pretty.contains("TAIL_MARKER_NOT_INLINE"));
        assert!(!prompt.contains("TAIL_MARKER_NOT_INLINE"));
        assert_eq!(serde_json::from_str::<Value>(&pretty).unwrap(), value);
        assert_eq!(refs[0]["derived"]["lineCount"], pretty.lines().count());
        assert_eq!(refs[0]["derived"]["bytes"], pretty.len());
        assert_eq!(refs[0]["original"]["bytes"], compact.len());
        assert_eq!(refs[0]["derived"]["formatVersion"], "json-readable-v1");
        assert_ne!(derived.hash, source.hash);
        assert_eq!(
            std::fs::read(root.0.join(&source.path)).unwrap(),
            compact.as_bytes()
        );
        files::verify_handoff(&root.0, "readable-test", &source, &compact).unwrap();
        assert_eq!(
            std::fs::read(destination.0.join(&source.path)).unwrap(),
            compact.as_bytes()
        );
        assert_eq!(consumed[0]["hash"], source.hash);
        assert_eq!(consumed[0]["attempt"], 2);
        assert_eq!(consumed[0]["handoff"], json!(source));
        assert_eq!(consumed[0]["derived"]["hash"], derived.hash);
    }
    #[test]
    fn json_read_view_is_idempotent_and_rejects_changed_source_or_view() {
        let root = Root::new();
        let destination = Root::new();
        let text = "{\"array\":[1,2,3]}";
        let item = input(&root.0, text);
        let source: files::Handoff = serde_json::from_value(item.handoff.clone().unwrap()).unwrap();
        let make_input = || NodeInput {
            label: "upstream".into(),
            text: text.into(),
            record: json!({"hash":store::hash(text)}),
            handoff: Some(json!(source)),
        };
        let first =
            referenced_readable_input_in(&root.0, &destination.0, "readable-test", vec![item])
                .unwrap();
        let second = referenced_readable_input_in(
            &root.0,
            &destination.0,
            "readable-test",
            vec![make_input()],
        )
        .unwrap();
        assert_eq!(first.0, second.0);
        let derived: files::Handoff =
            serde_json::from_value(first.1[0]["derived"].clone()).unwrap();
        std::fs::write(root.0.join(&derived.path), "{}").unwrap();
        assert!(referenced_readable_input_in(
            &root.0,
            &destination.0,
            "readable-test",
            vec![make_input()]
        )
        .is_err());
        std::fs::write(root.0.join(&source.path), "{\"array\":[1,2,4]}").unwrap();
        assert!(super::super::run_memory::verified_json_read_view(
            &root.0,
            "readable-test",
            &source,
            text
        )
        .is_err());
    }
    #[test]
    fn json_read_view_rejects_changed_projection_and_preserves_source() {
        let root = Root::new();
        let destination = Root::new();
        let text = "{\"nested\":[\"完整\",42]}";
        let item = input(&root.0, text);
        let source: files::Handoff = serde_json::from_value(item.handoff.clone().unwrap()).unwrap();
        let (_, consumed) =
            referenced_readable_input_in(&root.0, &destination.0, "readable-test", vec![item])
                .unwrap();
        let projected = destination
            .0
            .join(consumed[0]["derived"]["path"].as_str().unwrap());
        std::fs::write(&projected, "tampered view").unwrap();
        let item = NodeInput {
            label: "upstream".into(),
            text: text.into(),
            record: json!({"hash":store::hash(text)}),
            handoff: Some(json!(source)),
        };
        assert!(
            referenced_readable_input_in(&root.0, &destination.0, "readable-test", vec![item])
                .is_err()
        );
        assert_eq!(
            std::fs::read_to_string(&projected).unwrap(),
            "tampered view"
        );
        files::verify_handoff(&root.0, "readable-test", &source, text).unwrap();
    }
    #[test]
    fn json_read_view_plain_text_keeps_original_path_and_legacy_stays_byte_exact() {
        let root = Root::new();
        let destination = Root::new();
        for text in ["# Markdown\n正文\n", "{\"x\":[1,2]}"] {
            let item = input(&root.0, text);
            let source = item.handoff.clone().unwrap();
            let (legacy, consumed) =
                referenced_input_in(&root.0, None, "readable-test", vec![item]).unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&legacy).unwrap()[0],
                json!({"label":"upstream","path":source["path"]})
            );
            assert!(consumed[0].get("derived").is_none());
            assert_eq!(
                std::fs::read_to_string(root.0.join(source["path"].as_str().unwrap())).unwrap(),
                text
            );
            if text.starts_with('#') {
                let item = NodeInput {
                    label: "upstream".into(),
                    text: text.into(),
                    record: json!({"hash":store::hash(text)}),
                    handoff: Some(source.clone()),
                };
                let (readable, consumed) = referenced_readable_input_in(
                    &root.0,
                    &destination.0,
                    "readable-test",
                    vec![item],
                )
                .unwrap();
                assert_eq!(readable, legacy);
                assert!(consumed[0].get("derived").is_none());
            }
        }
    }
    #[test]
    fn json_read_view_rejects_source_record_hash_and_outside_run_paths() {
        let root = Root::new();
        let destination = Root::new();
        let text = "{\"ok\":true}";
        let mut item = input(&root.0, text);
        item.record["hash"] = json!("changed");
        assert!(
            referenced_readable_input_in(&root.0, &destination.0, "readable-test", vec![item])
                .unwrap_err()
                .contains("source_hash_mismatch")
        );
        for path in [
            "../outside.json",
            ".nestcraft/orchestration-runs/other/input.json",
        ] {
            let source = files::Handoff {
                path: path.into(),
                hash: store::hash(text),
            };
            assert!(super::super::run_memory::verified_json_read_view(
                &root.0,
                "readable-test",
                &source,
                text
            )
            .is_err());
        }
    }
    #[test]
    fn json_read_view_budgets_fail_without_truncation_or_partial_view() {
        let root = Root::new();
        let destination = Root::new();
        let text = format!("\"{}\"", "x".repeat(8 * 1024 * 1024));
        let item = input(&root.0, &text);
        let source = item.handoff.clone().unwrap();
        assert!(
            referenced_readable_input_in(&root.0, &destination.0, "readable-test", vec![item])
                .unwrap_err()
                .contains("source_limit")
        );
        assert_eq!(
            std::fs::read_to_string(root.0.join(source["path"].as_str().unwrap())).unwrap(),
            text
        );
        let nested = format!(
            "{}{}{}",
            "[".repeat(100),
            vec!["0"; 100_000].join(","),
            "]".repeat(100)
        );
        let item = input(&root.0, &nested);
        let source: files::Handoff = serde_json::from_value(item.handoff.unwrap()).unwrap();
        let error = super::super::run_memory::verified_json_read_view(
            &root.0,
            "readable-test",
            &source,
            &nested,
        )
        .unwrap_err();
        assert!(error.contains("json_read_view_limit"), "{error}");
        files::verify_handoff(&root.0, "readable-test", &source, &nested).unwrap();
        assert!(
            !std::fs::read_dir(root.0.join(".nestcraft/orchestration-runs/readable-test"))
                .unwrap()
                .any(|e| e
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .contains("json-readable"))
        );
    }
    #[cfg(any(unix, windows))]
    #[test]
    fn json_read_view_rejects_source_symlink() {
        let root = Root::new();
        let target = root.0.join("target.json");
        std::fs::write(&target, "{}").unwrap();
        let item = input(&root.0, "{}");
        let source: files::Handoff = serde_json::from_value(item.handoff.unwrap()).unwrap();
        let path = root.0.join(&source.path);
        std::fs::remove_file(&path).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &path).unwrap();
        #[cfg(windows)]
        {
            // File hardlinks are not symlinks; do not silently substitute them.
            std::os::windows::fs::symlink_file(&target, &path)
                .expect("symlink regression requires developer mode or symlink privilege");
        }
        assert!(super::super::run_memory::verified_json_read_view(
            &root.0,
            "readable-test",
            &source,
            "{}"
        )
        .unwrap_err()
        .contains("permission_denied"));
    }
}

#[cfg(test)]
pub fn node_input(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
) -> Result<(String, Value), String> {
    review_input(&node_sources(conn, detail, node)?)
}

// ---------------------------------------------------------------------------
// v3 原 r11 分区语义评审
// ---------------------------------------------------------------------------

const REVIEW_TEXT_LIMIT: usize = 512 * 1024;

#[derive(Debug, Clone)]
pub(super) struct ReviewPartition {
    pub partition_id: String,
    pub kind: String,
    pub text: String,
    pub input_hash: String,
    pub meta: Value,
}

struct ReviewBundleData {
    requirements: Value,
    designs: Value,
    design_documents: Vec<Value>,
    evidence: BTreeMap<String, Value>,
    snapshot_id: String,
    consumed: Value,
}

fn load_review_bundle(detail: &RunDetail, snapshots: &Value) -> Result<ReviewBundleData, String> {
    let bundle_node = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "r10" && node.status == "succeeded")
        .ok_or("review_rejected：整包校验未完成")?;
    let body = bundle_node
        .output
        .as_deref()
        .ok_or("review_rejected：缺少整包正文")?;
    let bundle: Value =
        serde_json::from_str(body).map_err(|_| "review_rejected：整包正文不是结构化产物")?;
    let file_produced = detail
        .definition
        .nodes
        .iter()
        .any(|node| node.id == "r07" && super::reverse_default::writes_artifacts(&node.config));
    let eligible =
        bundle["status"] == "ready_for_review" || (file_produced && bundle["status"] == "partial");
    if bundle["kind"] != "candidate_bundle" || !eligible {
        return Err("review_rejected：候选整包的覆盖尚不完整".into());
    }
    let snapshot_id = snapshots["__sourceScope"]["snapshotId"]
        .as_str()
        .ok_or("review_rejected：缺少冻结源码代")?
        .to_string();
    for section in ["requirements", "designs"] {
        if let Some(value) = bundle[section]["snapshotId"].as_str() {
            if value != snapshot_id {
                return Err("review_rejected：整包引用了其他源码快照".into());
            }
        }
    }
    let requirements = bundle["requirements"].clone();
    let designs = bundle["designs"].clone();
    let design_documents = all_design_documents(&designs);
    let mut evidence = BTreeMap::new();
    for section in [&requirements, &designs] {
        for row in section["evidenceRefs"].as_array().into_iter().flatten() {
            if let Some(id) = row["id"].as_str() {
                evidence
                    .entry(id.to_string())
                    .or_insert_with(|| row.clone());
            }
        }
    }
    let mut consumed = Vec::new();
    for id in ["r07", "r09", "r10"] {
        let Some(node) = detail
            .nodes
            .iter()
            .find(|node| node.node_id == id && node.status == "succeeded")
        else {
            return Err(format!("review_rejected：产物生产节点 {id} 未完成"));
        };
        let hash = node
            .artifact
            .as_ref()
            .and_then(|artifact| artifact["handoff"]["hash"].as_str())
            .map(str::to_string)
            .or_else(|| node.output.as_deref().map(store::hash))
            .unwrap_or_default();
        consumed.push(json!({
            "nodeId":id,"nodeRunId":node.id,"attempt":node.attempt,
            "outputHash":hash
        }));
    }
    Ok(ReviewBundleData {
        requirements,
        designs,
        design_documents,
        evidence,
        snapshot_id,
        consumed: json!(consumed),
    })
}

fn all_design_documents(designs: &Value) -> Vec<Value> {
    let mut documents = Vec::new();
    for category in ["PRD", "LLD", "UI", "DB"] {
        for document in designs["categories"][category]["documents"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if document["id"].as_str().is_some() {
                documents.push(document.clone());
            }
        }
    }
    documents
}

struct FrozenExcerpts<'a> {
    snapshot_id: &'a str,
    snapshots: &'a Value,
    cache: BTreeMap<String, String>,
}

impl<'a> FrozenExcerpts<'a> {
    fn new(snapshot_id: &'a str, snapshots: &'a Value) -> Self {
        Self {
            snapshot_id,
            snapshots,
            cache: BTreeMap::new(),
        }
    }

    fn read(&mut self, rows: &[Value]) -> Result<Vec<Value>, String> {
        let mut seen = BTreeSet::new();
        let mut excerpts = Vec::new();
        for row in rows {
            let path = row["path"]
                .as_str()
                .ok_or("review_rejected：证据路径缺失")?;
            let first = row["startLine"]
                .as_u64()
                .ok_or("review_rejected：证据起始行缺失")?;
            let last = row["endLine"]
                .as_u64()
                .ok_or("review_rejected：证据结束行缺失")?;
            if first == 0 || last < first {
                return Err("review_rejected：证据行范围无效".into());
            }
            if !seen.insert((path.to_string(), first, last)) {
                continue;
            }
            if !self.cache.contains_key(path) {
                let bytes = super::scope::read_frozen_source(
                    self.snapshot_id,
                    path,
                    &self.snapshots["__reverseSources"][path],
                )?;
                self.cache.insert(
                    path.to_string(),
                    String::from_utf8_lossy(&bytes).into_owned(),
                );
            }
            let text = &self.cache[path];
            let lines: Vec<&str> = text
                .lines()
                .skip((first - 1) as usize)
                .take((last - first + 1) as usize)
                .collect();
            if lines.len() as u64 != last - first + 1 {
                return Err("review_rejected：冻结源码行范围已失效".into());
            }
            excerpts.push(json!({
                "path":path,"startLine":first,"endLine":last,"lines":lines
            }));
        }
        Ok(excerpts)
    }
}

fn collect_evidence_refs(value: &Value, output: &mut BTreeSet<String>) {
    if let Some(rows) = value["evidenceRefs"].as_array() {
        for row in rows {
            if let Some(id) = row.as_str() {
                if !id.trim().is_empty() {
                    output.insert(id.to_string());
                }
            }
        }
    }
}

fn evidence_rows<'a>(evidence: &'a BTreeMap<String, Value>, ids: &BTreeSet<String>) -> Vec<Value> {
    ids.iter()
        .filter_map(|id| evidence.get(id).cloned())
        .collect()
}

fn empty_partition_part() -> Value {
    json!({"stories":[],"acceptanceCriteria":[],"designs":[],"coverage":[],"evidenceExcerpts":[],"notes":[]})
}

fn merge_partition_part(target: &mut Value, source: &Value) {
    for field in [
        "stories",
        "acceptanceCriteria",
        "designs",
        "coverage",
        "evidenceExcerpts",
        "notes",
    ] {
        let rows = source[field].as_array().cloned().unwrap_or_default();
        let slot = target[field].as_array_mut().expect("分区片段数组已初始化");
        slot.extend(rows);
    }
}

fn partition_json(base: &Value, part: &Value) -> Value {
    let mut value = base.clone();
    value["part"] = part.clone();
    value
}

fn partition_size(base: &Value, part: &Value) -> usize {
    serde_json::to_string(&partition_json(base, part))
        .map(|text| text.len())
        .unwrap_or(usize::MAX)
}

fn split_utf8_content(text: &str, budget: usize) -> Vec<String> {
    if budget == 0 || text.is_empty() {
        return vec![text.to_string()];
    }
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < text.len() {
        let mut end = (start + budget).min(text.len());
        while end > start && !text.is_char_boundary(end) {
            end -= 1;
        }
        if end == start {
            end = text[start..]
                .char_indices()
                .nth(1)
                .map(|(index, _)| start + index)
                .unwrap_or(text.len());
        }
        chunks.push(text[start..end].to_string());
        start = end;
    }
    chunks
}

fn split_excerpt(excerpt: &Value, budget: usize) -> Result<Vec<Value>, String> {
    let size = serde_json::to_string(excerpt)
        .map(|text| text.len())
        .unwrap_or(usize::MAX);
    if size <= budget {
        return Ok(vec![excerpt.clone()]);
    }
    let lines = excerpt["lines"]
        .as_array()
        .ok_or("review_partition_invalid：证据摘录缺少 lines")?;
    let mut parts = Vec::new();
    if lines.len() > 1 {
        let mut current = Vec::new();
        for line in lines {
            let mut trial = current.clone();
            trial.push(line.clone());
            let mut probe = excerpt.clone();
            probe["lines"] = json!(trial);
            if serde_json::to_string(&probe)
                .map(|t| t.len())
                .unwrap_or(usize::MAX)
                <= budget
                || current.is_empty()
            {
                current = trial;
            } else {
                let mut done = excerpt.clone();
                done["lines"] = json!(current);
                parts.push(done);
                current = vec![line.clone()];
            }
        }
        if !current.is_empty() {
            let mut done = excerpt.clone();
            done["lines"] = json!(current);
            parts.push(done);
        }
        return Ok(parts);
    }
    let line = lines.first().and_then(Value::as_str).unwrap_or("");
    let overhead = size.saturating_sub(line.len());
    let budget = budget.saturating_sub(overhead + 64).max(256);
    let chunks = split_utf8_content(line, budget);
    let count = chunks.len();
    for (index, chunk) in chunks.into_iter().enumerate() {
        let mut part = excerpt.clone();
        part["lines"] = json!([chunk]);
        part["lineChunk"] = json!({"index":index,"count":count});
        parts.push(part);
    }
    if parts.is_empty() {
        return Err("review_partition_oversize：证据摘录无法在 512 KiB 内切分".into());
    }
    Ok(parts)
}

fn pack_excerpts(excerpts: &[Value], budget: usize) -> Result<Vec<Vec<Value>>, String> {
    let mut groups: Vec<Vec<Value>> = Vec::new();
    let mut current: Vec<Value> = Vec::new();
    for excerpt in excerpts {
        for part in split_excerpt(excerpt, budget)? {
            let mut trial = current.clone();
            trial.push(part.clone());
            if serde_json::to_string(&trial)
                .map(|t| t.len())
                .unwrap_or(usize::MAX)
                <= budget
                || current.is_empty()
            {
                current = trial;
            } else {
                groups.push(std::mem::take(&mut current));
                current = vec![part];
            }
            if current.len() == 1
                && serde_json::to_string(&current)
                    .map(|t| t.len())
                    .unwrap_or(usize::MAX)
                    > budget
            {
                return Err(
                    "review_partition_oversize：单条证据摘录超过 512 KiB 且无法再切分".into(),
                );
            }
        }
    }
    if !current.is_empty() {
        groups.push(current);
    }
    Ok(groups)
}

fn split_oversize_unit(base: &Value, unit: &Value, limit: usize) -> Result<Vec<Value>, String> {
    if partition_size(base, unit) <= limit {
        return Ok(vec![unit.clone()]);
    }
    let base_size = serde_json::to_string(base)
        .map(|t| t.len())
        .unwrap_or(usize::MAX);
    if let Some(designs) = unit["designs"].as_array() {
        if designs.len() == 1 {
            if let Some(content) = designs[0]["content"].as_str() {
                let mut head = unit.clone();
                let mut document = head["designs"][0].clone();
                document["content"] = json!("");
                head["designs"] = json!([document]);
                if partition_size(base, &head) > limit {
                    return Err("review_partition_oversize：设计资料元数据超过 512 KiB".into());
                }
                let head_size = partition_size(base, &head);
                let content_budget = limit.saturating_sub(head_size + 512).max(256);
                let chunks = split_utf8_content(content, content_budget);
                let count = chunks.len();
                return chunks
                    .into_iter()
                    .enumerate()
                    .map(|(index, chunk)| {
                        let mut part = head.clone();
                        part["designs"][0]["content"] = json!(chunk);
                        part["designs"][0]["contentChunk"] = json!({"index":index,"count":count});
                        if partition_size(base, &part) > limit {
                            Err("review_partition_oversize：设计文档分块后仍超过 512 KiB".into())
                        } else {
                            Ok(part)
                        }
                    })
                    .collect();
            }
        }
    }
    if unit["evidenceExcerpts"]
        .as_array()
        .is_some_and(|rows| !rows.is_empty())
    {
        let mut head = unit.clone();
        head["evidenceExcerpts"] = json!([]);
        if partition_size(base, &head) > limit {
            return Err("review_partition_oversize：分区结构正文超过 512 KiB".into());
        }
        let head_size = partition_size(base, &head);
        let excerpt_budget = limit.saturating_sub(head_size + 1024).max(256);
        let groups = pack_excerpts(unit["evidenceExcerpts"].as_array().unwrap(), excerpt_budget)?;
        let count = groups.len();
        return groups
            .into_iter()
            .enumerate()
            .map(|(index, group)| {
                let mut part = head.clone();
                part["evidenceExcerpts"] = json!(group);
                part["evidenceChunk"] = json!({"index":index,"count":count});
                if partition_size(base, &part) > limit {
                    Err("review_partition_oversize：证据分块后仍超过 512 KiB".into())
                } else {
                    Ok(part)
                }
            })
            .collect();
    }
    let _ = base_size;
    Err("review_partition_oversize：单个分区实体超过 512 KiB 且无法安全切分".into())
}

fn pack_review_units(base: &Value, units: Vec<Value>, limit: usize) -> Result<Vec<Value>, String> {
    let mut expanded = Vec::new();
    for unit in units {
        expanded.extend(split_oversize_unit(base, &unit, limit)?);
    }
    let mut chunks = Vec::new();
    let mut current = empty_partition_part();
    let mut current_empty = true;
    for unit in expanded {
        let mut trial = current.clone();
        merge_partition_part(&mut trial, &unit);
        if current_empty || partition_size(base, &trial) <= limit {
            current = trial;
            current_empty = false;
        } else {
            chunks.push(current);
            current = empty_partition_part();
            merge_partition_part(&mut current, &unit);
            current_empty = false;
            if partition_size(base, &current) > limit {
                return Err("review_partition_oversize：分区超过 512 KiB 且无法切分".into());
            }
        }
    }
    if !current_empty {
        chunks.push(current);
    }
    if chunks.is_empty() {
        return Err("review_partition_missing：没有可交付的评审分区".into());
    }
    Ok(chunks)
}

fn string_ids(value: &Value, field: &str) -> BTreeSet<String> {
    value[field]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
}

fn intersects(left: &BTreeSet<String>, right: &BTreeSet<String>) -> bool {
    left.iter().any(|value| right.contains(value))
}

fn partition_meta(
    feature_ids: BTreeSet<String>,
    story_ids: BTreeSet<String>,
    ac_ids: BTreeSet<String>,
    design_ids: BTreeSet<String>,
    surfaces: BTreeSet<String>,
    chunk: usize,
    count: usize,
) -> Value {
    json!({
        "featureIds":feature_ids,
        "storyIds":story_ids,
        "acceptanceCriteriaIds":ac_ids,
        "designDocumentIds":design_ids,
        "coverageSurfaceIds":surfaces,
        "chunkIndex":chunk,
        "chunkCount":count
    })
}

pub(super) fn build_review_partitions(
    detail: &RunDetail,
    snapshots: &Value,
) -> Result<Vec<ReviewPartition>, String> {
    let data = load_review_bundle(detail, snapshots)?;
    let features = data.requirements["features"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let stories = data.requirements["stories"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let criteria = data.requirements["acceptanceCriteria"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let epics = data.requirements["epics"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let coverage = data.requirements["coverage"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut reader = FrozenExcerpts::new(&data.snapshot_id, snapshots);
    let limit = REVIEW_TEXT_LIMIT.saturating_sub(8192);
    let mut partitions = Vec::new();
    let mut assigned_features = BTreeSet::new();
    let mut assigned_stories = BTreeSet::new();
    let mut assigned_acs = BTreeSet::new();
    let mut assigned_designs = BTreeSet::new();
    let mut assigned_coverage = BTreeSet::new();

    for feature in &features {
        let feature_id = feature["id"].as_str().unwrap_or("").to_string();
        let feature_stories: Vec<Value> = stories
            .iter()
            .filter(|story| story["parentId"].as_str() == Some(feature_id.as_str()))
            .cloned()
            .collect();
        let story_ids: BTreeSet<String> = feature_stories
            .iter()
            .filter_map(|story| story["id"].as_str().map(str::to_string))
            .collect();
        let feature_acs: Vec<Value> = criteria
            .iter()
            .filter(|criterion| {
                criterion["storyId"]
                    .as_str()
                    .is_some_and(|id| story_ids.contains(id))
            })
            .cloned()
            .collect();
        let ac_ids: BTreeSet<String> = feature_acs
            .iter()
            .filter_map(|criterion| criterion["id"].as_str().map(str::to_string))
            .collect();
        let feature_docs: Vec<Value> = data
            .design_documents
            .iter()
            .filter(|document| {
                intersects(&string_ids(document, "storyIds"), &story_ids)
                    || intersects(&string_ids(document, "acIds"), &ac_ids)
            })
            .cloned()
            .collect();
        let design_ids: BTreeSet<String> = feature_docs
            .iter()
            .filter_map(|document| document["id"].as_str().map(str::to_string))
            .collect();
        let mut surfaces = BTreeSet::new();
        for story in &feature_stories {
            surfaces.extend(string_ids(story, "surfaceIds"));
        }
        let epic = epics
            .iter()
            .find(|epic| epic["id"].as_str() == feature["parentId"].as_str())
            .cloned()
            .unwrap_or(Value::Null);
        let base = json!({
            "kind":"semantic_review_partition","schemaVersion":1,"scope":"feature",
            "snapshotId":data.snapshot_id,"manifestHash":data.requirements["manifestHash"],
            "epic":epic,"feature":feature,
            "allStoryIds":story_ids,"allAcceptanceCriteriaIds":ac_ids,
            "allDesignDocumentIds":design_ids,"consumed":data.consumed
        });
        let mut units = Vec::new();
        for story in &feature_stories {
            let story_id = story["id"].as_str().unwrap_or("").to_string();
            let story_acs: Vec<Value> = feature_acs
                .iter()
                .filter(|criterion| criterion["storyId"].as_str() == Some(story_id.as_str()))
                .cloned()
                .collect();
            let story_surfaces = string_ids(story, "surfaceIds");
            let mut story_coverage = Vec::new();
            for (index, row) in coverage.iter().enumerate() {
                let entities = string_ids(row, "entityIds");
                if entities.contains(&story_id)
                    || row["surfaceId"]
                        .as_str()
                        .is_some_and(|surface| story_surfaces.contains(surface))
                {
                    story_coverage.push(row.clone());
                    assigned_coverage.insert(index);
                }
            }
            let mut refs = BTreeSet::new();
            collect_evidence_refs(story, &mut refs);
            for criterion in &story_acs {
                collect_evidence_refs(criterion, &mut refs);
            }
            for row in &story_coverage {
                collect_evidence_refs(row, &mut refs);
            }
            let excerpts = reader.read(&evidence_rows(&data.evidence, &refs))?;
            units.push(json!({
                "stories":[story],"acceptanceCriteria":story_acs,
                "coverage":story_coverage,"evidenceExcerpts":excerpts,"notes":[]
            }));
            assigned_stories.insert(story_id);
            for criterion in &story_acs {
                if let Some(id) = criterion["id"].as_str() {
                    assigned_acs.insert(id.to_string());
                }
            }
        }
        let mut feature_refs = BTreeSet::new();
        collect_evidence_refs(feature, &mut feature_refs);
        collect_evidence_refs(&epic, &mut feature_refs);
        let mut feature_coverage = Vec::new();
        for (index, row) in coverage.iter().enumerate() {
            let entities = string_ids(row, "entityIds");
            if entities.contains(&feature_id)
                || feature["parentId"]
                    .as_str()
                    .is_some_and(|epic_id| entities.contains(epic_id))
            {
                feature_coverage.push(row.clone());
                assigned_coverage.insert(index);
                collect_evidence_refs(row, &mut feature_refs);
            }
        }
        if !feature_coverage.is_empty() || !feature_refs.is_empty() {
            let excerpts = reader.read(&evidence_rows(&data.evidence, &feature_refs))?;
            units.push(json!({
                "coverage":feature_coverage,"evidenceExcerpts":excerpts,"notes":[]
            }));
        }
        for document in &feature_docs {
            let mut refs = BTreeSet::new();
            collect_evidence_refs(document, &mut refs);
            let excerpts = reader.read(&evidence_rows(&data.evidence, &refs))?;
            units.push(json!({
                "designs":[document],"evidenceExcerpts":excerpts,"notes":[]
            }));
            if let Some(id) = document["id"].as_str() {
                assigned_designs.insert(id.to_string());
            }
        }
        if units.is_empty() {
            units.push(json!({
                "notes":["本 Feature 没有 Story/AC/设计文档，仅审阅 Feature 与父 Epic 元数据"]
            }));
        }
        let chunks = pack_review_units(&base, units, limit)?;
        let count = chunks.len();
        for (index, chunk) in chunks.into_iter().enumerate() {
            let partition_id = if count == 1 {
                format!("feature:{feature_id}")
            } else {
                format!("feature:{feature_id}:part-{:02}-of-{:02}", index + 1, count)
            };
            let mut value = chunk;
            value["partitionId"] = json!(partition_id);
            value["chunkIndex"] = json!(index);
            value["chunkCount"] = json!(count);
            let text = serde_json::to_string(&value).map_err(|error| error.to_string())?;
            if text.len() > REVIEW_TEXT_LIMIT {
                return Err("review_partition_oversize：分区正文仍超过 512 KiB".into());
            }
            partitions.push(ReviewPartition {
                partition_id: partition_id.clone(),
                kind: "feature".into(),
                input_hash: store::hash(&text),
                text,
                meta: partition_meta(
                    BTreeSet::from([feature_id.clone()]),
                    story_ids.clone(),
                    ac_ids.clone(),
                    design_ids.clone(),
                    surfaces.clone(),
                    index,
                    count,
                ),
            });
        }
        assigned_features.insert(feature_id);
    }

    let leftover_stories: Vec<Value> = stories
        .iter()
        .filter(|story| {
            story["id"]
                .as_str()
                .is_some_and(|id| !assigned_stories.contains(id))
        })
        .cloned()
        .collect();
    let leftover_docs: Vec<Value> = data
        .design_documents
        .iter()
        .filter(|document| {
            document["id"]
                .as_str()
                .is_some_and(|id| !assigned_designs.contains(id))
        })
        .cloned()
        .collect();
    let leftover_coverage: Vec<(usize, Value)> = coverage
        .iter()
        .enumerate()
        .filter(|(index, _)| !assigned_coverage.contains(index))
        .map(|(index, row)| (index, row.clone()))
        .collect();
    if !leftover_stories.is_empty() || !leftover_docs.is_empty() || !leftover_coverage.is_empty() {
        let base = json!({
            "kind":"semantic_review_partition","schemaVersion":1,"scope":"unassigned",
            "snapshotId":data.snapshot_id,"manifestHash":data.requirements["manifestHash"],
            "consumed":data.consumed
        });
        let mut units = Vec::new();
        let mut unit_stories = BTreeSet::new();
        let mut unit_acs = BTreeSet::new();
        let mut unit_designs = BTreeSet::new();
        let mut unit_surfaces = BTreeSet::new();
        for story in &leftover_stories {
            let story_id = story["id"].as_str().unwrap_or("").to_string();
            let story_acs: Vec<Value> = criteria
                .iter()
                .filter(|criterion| criterion["storyId"].as_str() == Some(story_id.as_str()))
                .cloned()
                .collect();
            let story_surfaces = string_ids(story, "surfaceIds");
            unit_surfaces.extend(story_surfaces.clone());
            let mut story_coverage = Vec::new();
            for (_, row) in coverage.iter().enumerate() {
                let entities = string_ids(row, "entityIds");
                if entities.contains(&story_id)
                    || row["surfaceId"]
                        .as_str()
                        .is_some_and(|surface| story_surfaces.contains(surface))
                {
                    story_coverage.push(row.clone());
                }
            }
            let mut refs = BTreeSet::new();
            collect_evidence_refs(story, &mut refs);
            for criterion in &story_acs {
                collect_evidence_refs(criterion, &mut refs);
            }
            for row in &story_coverage {
                collect_evidence_refs(row, &mut refs);
            }
            let excerpts = reader.read(&evidence_rows(&data.evidence, &refs))?;
            units.push(json!({
                "stories":[story],"acceptanceCriteria":story_acs,
                "coverage":story_coverage,"evidenceExcerpts":excerpts,"notes":[]
            }));
            unit_stories.insert(story_id);
            for criterion in &story_acs {
                if let Some(id) = criterion["id"].as_str() {
                    unit_acs.insert(id.to_string());
                }
            }
        }
        let mut rest_coverage = Vec::new();
        for (_, row) in leftover_coverage {
            let mut refs = BTreeSet::new();
            collect_evidence_refs(&row, &mut refs);
            let excerpts = reader.read(&evidence_rows(&data.evidence, &refs))?;
            rest_coverage.push(row);
            if !excerpts.is_empty() {
                units.push(json!({"coverage":[],"evidenceExcerpts":excerpts,"notes":[]}));
            }
        }
        if !rest_coverage.is_empty() {
            units.push(json!({"coverage":rest_coverage,"evidenceExcerpts":[],"notes":[]}));
        }
        for document in &leftover_docs {
            let mut refs = BTreeSet::new();
            collect_evidence_refs(document, &mut refs);
            let excerpts = reader.read(&evidence_rows(&data.evidence, &refs))?;
            units.push(json!({"designs":[document],"evidenceExcerpts":excerpts,"notes":[]}));
            if let Some(id) = document["id"].as_str() {
                unit_designs.insert(id.to_string());
            }
        }
        if !units.is_empty() {
            let chunks = pack_review_units(&base, units, limit)?;
            let count = chunks.len();
            for (index, chunk) in chunks.into_iter().enumerate() {
                let partition_id = if count == 1 {
                    "unassigned".to_string()
                } else {
                    format!("unassigned:part-{:02}-of-{:02}", index + 1, count)
                };
                let mut value = chunk;
                value["partitionId"] = json!(partition_id);
                value["chunkIndex"] = json!(index);
                value["chunkCount"] = json!(count);
                let text = serde_json::to_string(&value).map_err(|error| error.to_string())?;
                if text.len() > REVIEW_TEXT_LIMIT {
                    return Err("review_partition_oversize：未分配分区超过 512 KiB".into());
                }
                partitions.push(ReviewPartition {
                    partition_id: partition_id.clone(),
                    kind: "unassigned".into(),
                    input_hash: store::hash(&text),
                    text,
                    meta: partition_meta(
                        BTreeSet::new(),
                        unit_stories.clone(),
                        unit_acs.clone(),
                        unit_designs.clone(),
                        unit_surfaces.clone(),
                        index,
                        count,
                    ),
                });
            }
        }
    }

    let all_features: BTreeSet<String> = features
        .iter()
        .filter_map(|feature| feature["id"].as_str().map(str::to_string))
        .collect();
    let all_stories: BTreeSet<String> = stories
        .iter()
        .filter_map(|story| story["id"].as_str().map(str::to_string))
        .collect();
    let all_acs: BTreeSet<String> = criteria
        .iter()
        .filter_map(|criterion| criterion["id"].as_str().map(str::to_string))
        .collect();
    let all_designs: BTreeSet<String> = data
        .design_documents
        .iter()
        .filter_map(|document| document["id"].as_str().map(str::to_string))
        .collect();
    let mut covered_features = BTreeSet::new();
    let mut covered_stories = BTreeSet::new();
    let mut covered_acs = BTreeSet::new();
    let mut covered_designs = BTreeSet::new();
    for partition in &partitions {
        covered_features.extend(string_ids(&partition.meta, "featureIds"));
        covered_stories.extend(string_ids(&partition.meta, "storyIds"));
        covered_acs.extend(string_ids(&partition.meta, "acceptanceCriteriaIds"));
        covered_designs.extend(string_ids(&partition.meta, "designDocumentIds"));
    }
    for (name, all, covered) in [
        ("feature", &all_features, &covered_features),
        ("story", &all_stories, &covered_stories),
        ("acceptanceCriteria", &all_acs, &covered_acs),
        ("design", &all_designs, &covered_designs),
    ] {
        let missing: Vec<String> = all.difference(covered).cloned().collect();
        if !missing.is_empty() {
            return Err(format!(
                "review_partition_coverage_missing：{name} 未进入任何评审分区：{}",
                missing.join("、")
            ));
        }
    }
    if partitions.is_empty() {
        return Err("review_partition_missing：候选整包没有可审阅实体".into());
    }
    Ok(partitions)
}

fn id_list(value: &Value, field: &str) -> Vec<String> {
    value[field]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
}

pub(super) fn build_global_cross_check(
    detail: &RunDetail,
    snapshots: &Value,
    partition_results: &[Value],
) -> Result<ReviewPartition, String> {
    let data = load_review_bundle(detail, snapshots)?;
    let features = data.requirements["features"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let stories = data.requirements["stories"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let criteria = data.requirements["acceptanceCriteria"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let coverage = data.requirements["coverage"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let feature_ids: BTreeSet<String> = features
        .iter()
        .filter_map(|feature| feature["id"].as_str().map(str::to_string))
        .collect();
    let story_ids: BTreeSet<String> = stories
        .iter()
        .filter_map(|story| story["id"].as_str().map(str::to_string))
        .collect();
    let ac_ids: BTreeSet<String> = criteria
        .iter()
        .filter_map(|criterion| criterion["id"].as_str().map(str::to_string))
        .collect();
    let mut duplicate_story_ids = Vec::new();
    let mut seen_stories = BTreeSet::new();
    for story in &stories {
        if let Some(id) = story["id"].as_str() {
            if !seen_stories.insert(id.to_string()) {
                duplicate_story_ids.push(id.to_string());
            }
        }
    }
    let mut duplicate_ac_ids = Vec::new();
    let mut seen_acs = BTreeSet::new();
    for criterion in &criteria {
        if let Some(id) = criterion["id"].as_str() {
            if !seen_acs.insert(id.to_string()) {
                duplicate_ac_ids.push(id.to_string());
            }
        }
    }
    let stories_without_feature: Vec<Value> = stories
        .iter()
        .filter(|story| {
            story["parentId"]
                .as_str()
                .is_none_or(|id| !feature_ids.contains(id))
        })
        .map(|story| json!({"storyId":story["id"],"parentId":story["parentId"]}))
        .collect();
    let criteria_without_story: Vec<Value> = criteria
        .iter()
        .filter(|criterion| {
            criterion["storyId"]
                .as_str()
                .is_none_or(|id| !story_ids.contains(id))
        })
        .map(|criterion| json!({"acId":criterion["id"],"storyId":criterion["storyId"]}))
        .collect();
    let story_feature: BTreeMap<String, String> = stories
        .iter()
        .filter_map(|story| {
            Some((
                story["id"].as_str()?.to_string(),
                story["parentId"].as_str()?.to_string(),
            ))
        })
        .collect();
    let cross_feature_documents: Vec<Value> = data
        .design_documents
        .iter()
        .filter_map(|document| {
            let parents: BTreeSet<String> = id_list(document, "storyIds")
                .into_iter()
                .filter_map(|id| story_feature.get(&id).cloned())
                .collect();
            (parents.len() > 1).then(|| {
                json!({
                    "documentId":document["id"],
                    "featureIds":parents,
                    "storyIds":id_list(document,"storyIds")
                })
            })
        })
        .collect();
    let coverage_gaps: Vec<Value> = coverage
        .iter()
        .filter(|row| row["status"] != "covered")
        .map(|row| json!({"surfaceId":row["surfaceId"],"status":row["status"],"reason":row["reason"]}))
        .collect();
    let mut covered_features = BTreeSet::new();
    let mut covered_stories = BTreeSet::new();
    let mut covered_acs = BTreeSet::new();
    let mut covered_designs = BTreeSet::new();
    for result in partition_results {
        for id in result["meta"]["featureIds"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = id.as_str() {
                covered_features.insert(id.to_string());
            }
        }
        for id in result["meta"]["storyIds"].as_array().into_iter().flatten() {
            if let Some(id) = id.as_str() {
                covered_stories.insert(id.to_string());
            }
        }
        for id in result["meta"]["acceptanceCriteriaIds"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = id.as_str() {
                covered_acs.insert(id.to_string());
            }
        }
        for id in result["meta"]["designDocumentIds"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = id.as_str() {
                covered_designs.insert(id.to_string());
            }
        }
    }
    let design_ids: BTreeSet<String> = data
        .design_documents
        .iter()
        .filter_map(|document| document["id"].as_str().map(str::to_string))
        .collect();
    let missing_features: Vec<String> =
        feature_ids.difference(&covered_features).cloned().collect();
    let missing_stories: Vec<String> = story_ids.difference(&covered_stories).cloned().collect();
    let missing_acs: Vec<String> = ac_ids.difference(&covered_acs).cloned().collect();
    let missing_designs: Vec<String> = design_ids.difference(&covered_designs).cloned().collect();
    let cross_checks = json!({
        "duplicateStoryIds":duplicate_story_ids,
        "duplicateAcceptanceCriteriaIds":duplicate_ac_ids,
        "storiesWithoutFeature":stories_without_feature,
        "acceptanceCriteriaWithoutStory":criteria_without_story,
        "crossFeatureDesignDocuments":cross_feature_documents,
        "coverageGaps":coverage_gaps,
        "missingFeatures":missing_features,
        "missingStories":missing_stories,
        "missingAcceptanceCriteria":missing_acs,
        "missingDesignDocuments":missing_designs
    });
    let global = json!({
        "kind":"semantic_review_global_cross_check","schemaVersion":1,
        "snapshotId":data.snapshot_id,"manifestHash":data.requirements["manifestHash"],
        "partitions":partition_results,
        "features":features.iter().map(|feature| json!({
            "id":feature["id"],"parentId":feature["parentId"],"title":feature["title"],
            "value":feature["value"],"scope":feature["scope"]
        })).collect::<Vec<_>>(),
        "stories":stories.iter().map(|story| json!({
            "id":story["id"],"parentId":story["parentId"],"title":story["title"],
            "behavior":story["behavior"],"rules":story["rules"]
        })).collect::<Vec<_>>(),
        "acceptanceCriteria":criteria.iter().map(|criterion| json!({
            "id":criterion["id"],"storyId":criterion["storyId"],
            "given":criterion["given"],"when":criterion["when"],"then":criterion["then"]
        })).collect::<Vec<_>>(),
        "designDocuments":data.design_documents.iter().map(|document| json!({
            "id":document["id"],"title":document["title"],
            "storyIds":document["storyIds"],"acIds":document["acIds"]
        })).collect::<Vec<_>>(),
        "crossChecks":cross_checks,
        "consumed":data.consumed
    });
    let text = serde_json::to_string(&global).map_err(|error| error.to_string())?;
    if text.len() > REVIEW_TEXT_LIMIT {
        return Err("review_partition_oversize：全局交叉检查超过 512 KiB，需按文档再分区".into());
    }
    Ok(ReviewPartition {
        partition_id: "global:cross-check".into(),
        kind: "global_cross_check".into(),
        input_hash: store::hash(&text),
        text,
        meta: json!({
            "featureIds":feature_ids,
            "storyIds":story_ids,
            "acceptanceCriteriaIds":ac_ids,
            "designDocumentIds":design_ids
        }),
    })
}

pub(super) fn partitioned_review_verdict(
    partitions: &[Value],
    global: Option<&Value>,
) -> (String, String) {
    let incomplete = partitions
        .iter()
        .any(|partition| partition["status"] == "incomplete");
    let failed = partitions
        .iter()
        .any(|partition| partition["status"] == "failed");
    let all_passed = !partitions.is_empty()
        && partitions
            .iter()
            .all(|partition| partition["status"] == "passed" && partition["verdict"] == "pass");
    let global_passed = global
        .is_some_and(|partition| partition["status"] == "passed" && partition["verdict"] == "pass");
    if all_passed && global_passed {
        (
            "pass".into(),
            format!("{} 个分区和全局交叉检查均通过", partitions.len()),
        )
    } else if incomplete || global.is_none_or(|partition| partition["status"] == "incomplete") {
        (
            "incomplete".into(),
            "分区评审未完成或预算/取消中断，保留各区原件".into(),
        )
    } else {
        (
            "fail".into(),
            format!(
                "分区评审未全部通过；失败区 {}，全局 {}",
                partitions
                    .iter()
                    .filter(|partition| partition["status"] != "passed")
                    .count(),
                if failed {
                    "未通过"
                } else {
                    "缺失或未通过"
                }
            ),
        )
    }
}

pub(super) fn begin_review_partition(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review_node_run_id: &str,
    partition: &ReviewPartition,
    handoff: &files::Handoff,
    node_run_id: &str,
    attempt: i64,
) -> Result<String, String> {
    let id = new_id("reviewpart");
    let artifact = json!({
        "kind":"review_partition","artifactStatus":"running",
        "partitionId":partition.partition_id,"kindName":partition.kind,
        "inputHash":partition.input_hash,"byteLength":partition.text.len(),
        "input":handoff,"meta":partition.meta
    });
    conn.execute(
        "INSERT INTO orchestration_review_partition(id,projectId,runId,reviewNodeRunId,partitionId,kind,status,inputHash,byteLength,nodeRunId,attempt,issuesJson,artifactJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,'running',?7,?8,?9,?10,'[]',?11,?12,?12)",
        params![
            id,
            project_id,
            run_id,
            review_node_run_id,
            partition.partition_id,
            partition.kind,
            partition.input_hash,
            partition.text.len() as i64,
            node_run_id,
            attempt,
            artifact.to_string(),
            now_ms()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(id)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finish_review_partition(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    partition_row_id: &str,
    status: &str,
    verdict: Option<&str>,
    summary: Option<&str>,
    issues: &[String],
    conclusion: Option<&Value>,
    session_id: Option<&str>,
    node_run_id: &str,
    attempt: i64,
    artifact: Value,
) -> Result<(), String> {
    conn.execute(
        "UPDATE orchestration_review_partition SET status=?1,verdict=?2,summary=?3,issuesJson=?4,conclusionJson=?5,sessionId=?6,nodeRunId=?7,attempt=?8,artifactJson=?9,updatedAt=?10 WHERE projectId=?11 AND runId=?12 AND id=?13",
        params![
            status,
            verdict,
            summary,
            json!(issues).to_string(),
            conclusion.map(|value| value.to_string()),
            session_id,
            node_run_id,
            attempt,
            artifact.to_string(),
            now_ms(),
            project_id,
            run_id,
            partition_row_id
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn review_partitions(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review_node_run_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    store::project(conn, project_id, None)?;
    let mut query = conn
        .prepare(
            "SELECT partitionId,kind,status,inputHash,byteLength,nodeRunId,attempt,sessionId,verdict,summary,issuesJson,conclusionJson,artifactJson,createdAt,updatedAt
             FROM orchestration_review_partition WHERE projectId=?1 AND runId=?2 AND (?3 IS NULL OR reviewNodeRunId=?3) ORDER BY createdAt,partitionId",
        )
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map(params![project_id, run_id, review_node_run_id], |row| {
            let issues: String = row.get(10)?;
            let conclusion: Option<String> = row.get(11)?;
            let artifact: String = row.get(12)?;
            Ok(json!({
                "partitionId":row.get::<_,String>(0)?,
                "kind":row.get::<_,String>(1)?,
                "status":row.get::<_,String>(2)?,
                "inputHash":row.get::<_,String>(3)?,
                "byteLength":row.get::<_,i64>(4)?,
                "nodeRunId":row.get::<_,Option<String>>(5)?,
                "attempt":row.get::<_,Option<i64>>(6)?,
                "sessionId":row.get::<_,Option<String>>(7)?,
                "verdict":row.get::<_,Option<String>>(8)?,
                "summary":row.get::<_,Option<String>>(9)?,
                "issues":serde_json::from_str::<Value>(&issues).unwrap_or(json!([])),
                "conclusion":conclusion.as_deref().and_then(|text| serde_json::from_str::<Value>(text).ok()),
                "artifact":serde_json::from_str::<Value>(&artifact).unwrap_or(json!({})),
                "createdAt":row.get::<_,i64>(13)?,
                "updatedAt":row.get::<_,i64>(14)?
            }))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

pub(super) fn interrupt_review_partitions(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review_node_run_id: &str,
) -> Result<(), String> {
    let mut query = conn
        .prepare(
            "SELECT id,nodeRunId,sessionId FROM orchestration_review_partition
             WHERE projectId=?1 AND runId=?2 AND reviewNodeRunId=?3 AND status IN ('pending','running')",
        )
        .map_err(|error| error.to_string())?;
    let rows = query
        .query_map(params![project_id, run_id, review_node_run_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    drop(query);
    for (partition_row, node_run_id, session_id) in rows {
        if let Some(node_run_id) = node_run_id {
            let session_id = match session_id {
                Some(id) => Some(id),
                None => super::review::get(conn, project_id, &node_run_id)
                    .ok()
                    .flatten()
                    .map(|session| session.id),
            };
            if let Some(session_id) = session_id {
                let _ = super::review::cancel(conn, project_id, &session_id, now_ms());
            }
            let _ = update_node(
                conn,
                project_id,
                run_id,
                &node_run_id,
                "failed",
                Some("运行中断，分区评审停止"),
                Some("exec_failed"),
                None,
            );
        }
        conn.execute(
            "UPDATE orchestration_review_partition SET status='incomplete',summary='运行中断，分区评审未完成',updatedAt=?1 WHERE projectId=?2 AND runId=?3 AND id=?4",
            params![now_ms(), project_id, run_id, partition_row],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) fn record_unrun_review_partition(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    review_node_run_id: &str,
    partition_id: &str,
    kind: &str,
    input_hash: &str,
    byte_length: usize,
    reason: &str,
    input_handoff: Option<&files::Handoff>,
) -> Result<String, String> {
    let id = new_id("reviewpart");
    let artifact = json!({
        "kind":"review_partition","artifactStatus":"incomplete",
        "partitionId":partition_id,"kindName":kind,"inputHash":input_hash,
        "byteLength":byte_length,"input":input_handoff,"reason":reason
    });
    conn.execute(
        "INSERT INTO orchestration_review_partition(id,projectId,runId,reviewNodeRunId,partitionId,kind,status,inputHash,byteLength,issuesJson,artifactJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,'incomplete',?7,?8,'[]',?9,?10,?10)",
        params![
            id,
            project_id,
            run_id,
            review_node_run_id,
            partition_id,
            kind,
            input_hash,
            byte_length as i64,
            artifact.to_string(),
            now_ms()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(id)
}

#[cfg(test)]
mod restricted_candidate_tests {
    use super::*;

    fn automatic_run_fixture() -> (Connection, String, String) {
        let conn = store::test_db();
        conn.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','自动登记投影隔离测试','.',0,0)", []).unwrap();
        let make_node = |id: &str, kind: &str, config: Value| FlowNode {
            id: id.into(),
            kind: kind.into(),
            title: id.into(),
            x: 0.0,
            y: 0.0,
            config,
        };
        let definition = FlowDefinition {
            schema_version: 1,
            direction: "reverse".into(),
            origin: "manual".into(),
            nodes: vec![
                make_node(
                    "start",
                    "start",
                    json!({"templateRef":"reverse","templateVersion":6,"reverseMode":"source-only"}),
                ),
                make_node(
                    "extract",
                    "exec",
                    json!({"cli":"claude","providerId":"test-provider","model":"test-model","prompt":"test","permission":"plan","candidateMode":"auto-register","resultAction":"register-requirements"}),
                ),
                make_node("end", "end", json!({})),
            ],
            edges: vec![
                FlowEdge {
                    id: "start-extract".into(),
                    from: "start".into(),
                    to: "extract".into(),
                    condition: None,
                    kind: None,
                },
                FlowEdge {
                    id: "extract-end".into(),
                    from: "extract".into(),
                    to: "end".into(),
                    condition: None,
                    kind: None,
                },
            ],
        };
        let saved = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: None,
                name: "自动登记投影".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        flow::publish(&conn, "p", &saved.summary.id, saved.summary.revision).unwrap();
        let run_id = create(&conn, "p", &saved.summary.id, "manual", None, json!({})).unwrap();
        let detail = get(&conn, "p", &run_id).unwrap();
        let node_id = detail
            .nodes
            .iter()
            .find(|node| node.node_id == "extract")
            .unwrap()
            .id
            .clone();
        let candidate = json!({"kind":"requirements_candidate","schemaVersion":1,"stories":[]});
        let artifact = json!({"kind":"requirements_candidate","port":"requirements_candidate:v1", "candidate":candidate,"candidateHandoff":{"hash":store::hash(candidate.to_string())}});
        conn.execute(
            "UPDATE orchestration_node_run SET artifactJson=?1 WHERE id=?2 AND projectId='p'",
            params![artifact.to_string(), node_id],
        )
        .unwrap();
        update_node(
            &conn,
            "p",
            &run_id,
            &node_id,
            "succeeded",
            None,
            None,
            Some(&candidate.to_string()),
        )
        .unwrap();
        (conn, run_id, node_id)
    }

    fn reconciliation_event(
        conn: &Connection,
        run_id: &str,
        node_id: &str,
        kind: &str,
        attempt: i64,
        hash: &str,
        state: &str,
    ) {
        store::event(conn, "p", None, Some(run_id), Some(node_id), kind,
            json!({"attempt":attempt,"candidateHash":hash,"receipt":{"state":state,"automatic":{"readBack":true}}})).unwrap();
    }

    #[test]
    fn automatic_receipt_projects_without_mutating_terminal_candidate_or_reusing_other_attempt() {
        let (conn, run_id, node_id) = automatic_run_fixture();
        let detail = get(&conn, "p", &run_id).unwrap();
        let node = detail.nodes.iter().find(|node| node.id == node_id).unwrap();
        let hash = automatic_reconcile_binding(node).unwrap();
        reconciliation_event(
            &conn,
            &run_id,
            &node_id,
            AUTOMATIC_RECONCILE_COMPLETED,
            2,
            &hash,
            "partial",
        );
        reconciliation_event(
            &conn,
            &run_id,
            &node_id,
            AUTOMATIC_RECONCILE_COMPLETED,
            1,
            "wrong-hash",
            "partial",
        );
        let unrelated = get(&conn, "p", &run_id).unwrap();
        assert!(unrelated
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .unwrap()
            .artifact
            .as_ref()
            .unwrap()["automaticReconcile"]
            .is_null());
        reconciliation_event(
            &conn,
            &run_id,
            &node_id,
            AUTOMATIC_RECONCILE_COMPLETED,
            1,
            &hash,
            "partial",
        );
        for _ in 0..301 {
            store::event(
                &conn,
                "p",
                None,
                Some(&run_id),
                None,
                "later_event",
                json!({}),
            )
            .unwrap();
        }
        let projected = get(&conn, "p", &run_id).unwrap();
        assert_eq!(
            projected
                .nodes
                .iter()
                .find(|node| node.id == node_id)
                .unwrap()
                .artifact
                .as_ref()
                .unwrap()["automaticReconcile"]["state"],
            "partial"
        );
        let raw: String = conn
            .query_row(
                "SELECT artifactJson FROM orchestration_node_run WHERE id=?1",
                [&node_id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(serde_json::from_str::<Value>(&raw).unwrap()["automaticReconcile"].is_null());
        let spec = projected
            .definition
            .nodes
            .iter()
            .find(|node| node.id == "extract")
            .unwrap();
        let fresh_id = insert_node(&conn, "p", &run_id, spec, 2).unwrap();
        conn.execute(
            "UPDATE orchestration_node_run SET artifactJson=?1 WHERE id=?2",
            params![raw, fresh_id],
        )
        .unwrap();
        update_node(
            &conn,
            "p",
            &run_id,
            &fresh_id,
            "succeeded",
            None,
            None,
            node.output.as_deref(),
        )
        .unwrap();
        let fresh = get(&conn, "p", &run_id).unwrap();
        assert!(fresh
            .nodes
            .iter()
            .find(|node| node.id == fresh_id)
            .unwrap()
            .artifact
            .as_ref()
            .unwrap()["automaticReconcile"]
            .is_null());
        assert_eq!(
            fresh
                .history
                .iter()
                .find(|node| node.id == node_id)
                .unwrap()
                .artifact
                .as_ref()
                .unwrap()["automaticReconcile"]["state"],
            "partial"
        );
    }

    #[test]
    fn automatic_registration_recovers_started_event_and_finishes_partial_once_on_failure() {
        let (conn, run_id, node_id) = automatic_run_fixture();
        let detail = get(&conn, "p", &run_id).unwrap();
        let hash = automatic_reconcile_binding(
            detail.nodes.iter().find(|node| node.id == node_id).unwrap(),
        )
        .unwrap();
        reconciliation_event(
            &conn,
            &run_id,
            &node_id,
            AUTOMATIC_RECONCILE_STARTED,
            1,
            &hash,
            "running",
        );
        let result = advance(&conn, "p", &run_id).unwrap();
        assert_eq!(result.summary.status, "partial");
        assert_eq!(result.summary.completion_level, "partial");
        assert!(result.summary.ended_at.is_some());
        assert!(result.nodes.iter().all(|node| node.status == "succeeded"));
        let receipt = &result
            .nodes
            .iter()
            .find(|node| node.id == node_id)
            .unwrap()
            .artifact
            .as_ref()
            .unwrap()["automaticReconcile"];
        assert_eq!(receipt["state"], "partial");
        assert_eq!(
            receipt["error"],
            "REVERSE_RECONCILE_SOURCE_BASELINE_MISSING"
        );
        assert_eq!(
            advance(&conn, "p", &run_id).unwrap().summary.status,
            "partial"
        );
        assert_eq!(
            cancel(&conn, "p", &run_id).unwrap().summary.status,
            "partial"
        );
        let counts: (i64, i64) = conn.query_row(
            "SELECT SUM(eventType=?1),SUM(eventType=?2) FROM orchestration_event WHERE projectId='p' AND runId=?3",
            params![AUTOMATIC_RECONCILE_STARTED,AUTOMATIC_RECONCILE_COMPLETED,run_id], |row| Ok((row.get(0)?,row.get(1)?))).unwrap();
        assert_eq!(counts, (1, 1));
    }

    #[test]
    fn partial_status_persists_with_compatible_storage_filtering_and_notification_deduplication() {
        let (conn, run_id, _) = automatic_run_fixture();
        set_status(
            &conn,
            "p",
            &run_id,
            "partial",
            Some("已登记确定项，保留未解决范围"),
        )
        .unwrap();
        let stored: (String, String) = conn
            .query_row(
                "SELECT status,completionLevel FROM orchestration_run WHERE id=?1",
                [&run_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(stored, ("succeeded".into(), "partial".into()));
        assert_eq!(get(&conn, "p", &run_id).unwrap().summary.status, "partial");
        assert_eq!(
            list(&conn, "p", None, Some("partial"), 10).unwrap().len(),
            1
        );
        assert!(list(&conn, "p", None, Some("succeeded"), 10)
            .unwrap()
            .is_empty());
        assert!(notification_available(&conn, "p", &run_id, "partial").unwrap());
        assert!(!notification_available(&conn, "p", &run_id, "partial").unwrap());
        set_status(&conn, "p", &run_id, "partial", None).unwrap();
        assert!(!notification_available(&conn, "p", &run_id, "partial").unwrap());
        set_status(&conn, "p", &run_id, "running", None).unwrap();
        assert_eq!(
            get(&conn, "p", &run_id).unwrap().summary.completion_level,
            "complete"
        );
        set_status(&conn, "p", &run_id, "succeeded", None).unwrap();
        assert!(list(&conn, "p", None, Some("partial"), 10)
            .unwrap()
            .is_empty());
        assert_eq!(
            list(&conn, "p", None, Some("succeeded"), 10).unwrap().len(),
            1
        );
    }

    #[test]
    fn automatic_model_retry_uses_bounded_backoff_retry_after_and_run_deadline() {
        assert_eq!(
            next_model_retry_at(1, 10_000, 200_000, "HTTP 429"),
            Some(10_750)
        );
        assert_eq!(
            next_model_retry_at(2, 10_000, 200_000, "HTTP 503"),
            Some(11_500)
        );
        assert_eq!(
            next_model_retry_at(1, 10_000, 200_000, "HTTP 429\nRetry-After: 8"),
            Some(18_000)
        );
        assert_eq!(
            next_model_retry_at(
                1,
                10_000,
                200_000,
                "rate_limited；retry-after-ms: 8000；cli_exit_code=1"
            ),
            Some(18_000)
        );
        assert_eq!(
            retry_after_delay_ms("rate_limited；retry-after-ms: 8000 cli_exit_code=1", 10_000),
            Some(8_000)
        );
        assert_eq!(
            retry_after_delay_ms("HTTP 429\nRetry-After: 8 secret-token", 10_000),
            Some(8_000)
        );
        assert_eq!(
            next_model_retry_at(
                1,
                0,
                20_000,
                "HTTP 429\nRetry-After: Thu, 01 Jan 1970 00:00:10 GMT"
            ),
            Some(10_000)
        );
        assert_eq!(next_model_retry_at(1, 10_000, 10_750, "HTTP 429"), None);
        assert_eq!(
            next_model_retry_at(1, 10_000, 200_000, "Retry-After: 301"),
            None
        );
    }

    #[test]
    fn scheduled_model_retry_waits_without_blocking_other_work() {
        let future = json!({"kind":"automatic_model_retry","retryAt":20_000});
        let due = json!({"kind":"automatic_model_retry","retryAt":10_000});
        let malformed = json!({"kind":"automatic_model_retry"});
        assert!(!retry_is_due(Some(&future), 19_999));
        assert!(retry_is_due(Some(&future), 20_000));
        assert!(retry_is_due(Some(&due), 20_000));
        assert!(retry_is_due(Some(&malformed), 20_000));
        assert!(retry_is_due(None, 20_000));
    }

    #[test]
    fn candidate_query_mixes_legacy_and_registered_extract_with_valid_page_totals() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT,type TEXT,rootUri TEXT);INSERT INTO project VALUES('p','code','unused');
            CREATE TABLE orchestration_node_run(id TEXT,projectId TEXT,runId TEXT,nodeId TEXT,attempt INTEGER,status TEXT,outputText TEXT,artifactJson TEXT,updatedAt INTEGER);
            CREATE TABLE orchestration_acceptance_round(roundNo INTEGER,roundId TEXT,maxRounds INTEGER,snapshotId TEXT,candidateNodeRunId TEXT,candidateAttempt INTEGER,candidateHash TEXT,status TEXT,complete INTEGER,reportHash TEXT,reportJson TEXT,receiptJson TEXT,createdAt INTEGER,updatedAt INTEGER,projectId TEXT,runId TEXT);").unwrap();
        let candidate = json!({"kind":"requirements_candidate","schemaVersion":1,"stories":[{"id":"s","behavior":"full body"}]});
        let hash = store::hash(candidate.to_string());
        let artifact = json!({"port":"requirements_candidate:v1","candidate":candidate,"candidateHandoff":{"hash":hash},"handoff":{"hash":"receipt-hash"}});
        let receipt = json!({"resultAction":"register-requirements","candidate":candidate,"receipt":{"visible":true}});
        let legacy = json!({"kind":"reverse_node_files","originals":[],"candidate":candidate,"handoff":{"hash":"legacy-hash"}});
        for (id, run, node, body, value, time) in [
            (
                "new",
                "run",
                "extract",
                Some(receipt.to_string()),
                artifact.clone(),
                5,
            ),
            ("legacy", "run", "r07", None, legacy, 4),
            (
                "fake",
                "run",
                "extract",
                Some("{}".into()),
                json!({"candidate":candidate,"originals":[]}),
                9,
            ),
            (
                "other",
                "other-run",
                "extract",
                Some(receipt.to_string()),
                artifact.clone(),
                10,
            ),
        ] {
            conn.execute(
                "INSERT INTO orchestration_node_run VALUES(?1,'p',?2,?3,1,'succeeded',?4,?5,?6)",
                params![id, run, node, body, value.to_string(), time],
            )
            .unwrap();
        }
        let page = reverse_candidates_page(&conn, "p", Some("run"), 0, Some(1)).unwrap();
        assert_eq!(page["total"], 2);
        assert_eq!(page["hasMore"], true);
        assert_eq!(page["items"][0]["nodeRunId"], "new");
        assert_eq!(page["items"][0]["requirements"], candidate);
        let page = reverse_candidates_page(&conn, "p", Some("run"), 1, Some(1)).unwrap();
        assert_eq!(page["items"][0]["nodeRunId"], "legacy");
        assert_eq!(page["hasMore"], false);
        let page = reverse_candidates_page(&conn, "p", Some("run"), 2, Some(1)).unwrap();
        assert_eq!(page["total"], 2);
        assert_eq!(page["items"], json!([]));
        assert_eq!(page["hasMore"], false);
        assert_eq!(candidate_artifact_hash(&artifact), Some(hash));
        let mut wrong = artifact.clone();
        wrong["candidateHandoff"]["hash"] = json!("wrong");
        assert!(queried_candidate("extract", Some(&receipt.to_string()), &wrong).is_none());
    }
}
#[cfg(test)]
#[path = "return_cr143_tests.rs"]
mod return_cr143_tests;

#[cfg(test)]
mod cr229_summary_tests {
    use super::*;

    #[test]
    fn cr229_summary_is_persisted_with_readback_and_rejects_escape() {
        let root = std::env::temp_dir().join(format!("cr229-summary-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let receipt = json!({"requirementSummary":"# 1 史诗 EPIC-001：订单履约\n"});
        let reference = persist_requirement_summary(&root, "fixture-run", 1, &receipt)
            .unwrap()
            .unwrap();
        assert_eq!(
            reference["path"],
            ".nestcraft/orchestration-runs/fixture-run/summaries/requirements-1.md"
        );
        assert_eq!(reference["readBack"], true);
        assert_eq!(
            std::fs::read_to_string(root.join(reference["path"].as_str().unwrap())).unwrap(),
            receipt["requirementSummary"].as_str().unwrap()
        );
        assert!(persist_requirement_summary(&root, "../../escape", 1, &receipt).is_err());
        assert!(
            persist_requirement_summary(&root, "fixture-run", 1, &json!({}))
                .unwrap()
                .is_none()
        );
        std::fs::remove_dir_all(&root).unwrap();
    }
}
