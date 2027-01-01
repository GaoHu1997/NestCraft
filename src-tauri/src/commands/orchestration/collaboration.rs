//! CR-231 / FEAT-031：显式新合同的编排适配，执行权威仍为 execution_*。
use super::{files, run, store, types::*};
use crate::commands::execution::collaboration as shared;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contract {
    pub version: u32,
    pub feature_id: String,
    pub max_calls: u64,
    #[serde(default)]
    pub auto_recovery: bool,
    #[serde(default)]
    pub dynamic: bool,
}

pub fn contract(def: &FlowDefinition) -> Result<Option<Contract>, String> {
    let config = start_config(def);
    let Some(value) = config.get("collaboration").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let value: Contract =
        serde_json::from_value(value.clone()).map_err(|_| "COLLABORATION_CONFIG_INVALID")?;
    let suffix = value.feature_id.strip_prefix("FEAT-").unwrap_or("");
    if value.version != 1
        || suffix.len() < 3
        || !suffix.bytes().all(|b| b.is_ascii_digit())
        || !(1..=4096).contains(&value.max_calls)
    {
        return Err("COLLABORATION_CONFIG_INVALID：特性编号、合同版本或累计调用上限无效".into());
    }
    Ok(Some(value))
}

fn plan_revision(conn: &Connection, pid: &str, rid: &str) -> Result<u64, String> {
    super::plan_patch::revision(conn, pid, rid)
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS orchestration_collaboration_run(projectId TEXT NOT NULL,runId TEXT NOT NULL,baselineRevision TEXT,PRIMARY KEY(projectId,runId),FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT);
    CREATE TRIGGER IF NOT EXISTS orchestration_collaboration_baseline_immutable BEFORE UPDATE ON orchestration_collaboration_run BEGIN SELECT RAISE(ABORT,'运行基线不可修改'); END;
    CREATE TABLE IF NOT EXISTS orchestration_collaboration_node(
      projectId TEXT NOT NULL,runId TEXT NOT NULL,nodeRunId TEXT NOT NULL,bindingId TEXT NOT NULL,
      inputHash TEXT NOT NULL,handoffId TEXT,PRIMARY KEY(projectId,nodeRunId),
      FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,
      FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT,
      FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_collaboration_binding ON orchestration_collaboration_node(projectId,bindingId);
    CREATE TRIGGER IF NOT EXISTS orchestration_collaboration_identity BEFORE UPDATE OF projectId,runId,nodeRunId,bindingId,inputHash ON orchestration_collaboration_node BEGIN SELECT RAISE(ABORT,'协作身份不可修改'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_collaboration_handoff BEFORE UPDATE OF handoffId ON orchestration_collaboration_node WHEN OLD.handoffId IS NOT NULL AND NEW.handoffId IS NOT OLD.handoffId BEGIN SELECT RAISE(ABORT,'交接发布不可覆盖'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_collaboration_keep BEFORE DELETE ON orchestration_collaboration_node BEGIN SELECT RAISE(ABORT,'协作历史不可删除'); END;")
        .map_err(|e| e.to_string())
}

pub fn freeze_baseline(
    conn: &Connection,
    pid: &str,
    rid: &str,
    def: &FlowDefinition,
) -> Result<(), String> {
    if contract(def)?.is_none() {
        return Ok(());
    }
    let root = store::project(conn, pid, None)?;
    let output = std::process::Command::new("git")
        .args(["-C", &root, "rev-parse", "HEAD"])
        .output();
    let baseline = output
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| [40, 64].contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit()));
    conn.execute("INSERT INTO orchestration_collaboration_run(projectId,runId,baselineRevision) VALUES(?1,?2,?3)",params![pid,rid,baseline]).map_err(|e|e.to_string())?;
    Ok(())
}

pub fn call_root(
    conn: &Connection,
    pid: &str,
    registration: &shared::Registration,
) -> Result<Option<String>, String> {
    let id: Option<String> = conn
        .query_row(
            "SELECT id FROM collaboration_workspace WHERE projectId=?1 AND bindingId=?2",
            params![pid, registration.binding.id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    id.map(|id| shared::workspace::get(conn, pid, &id).map(|w| w.path))
        .transpose()
}

pub fn project_call_inputs(
    root: &std::path::Path,
    rid: &str,
    destination: &std::path::Path,
    consumed: &Value,
    prompt: &str,
) -> Result<String, String> {
    // Windows canonicalize可能带扩展路径前缀，源和目标统一后再执行原有目录边界校验。
    let root = std::fs::canonicalize(root).map_err(|_| "COLLABORATION_PROJECT_ROOT_UNAVAILABLE")?;
    let destination =
        std::fs::canonicalize(destination).map_err(|_| "COLLABORATION_WORKSPACE_UNAVAILABLE")?;
    let root = root.as_path();
    let destination = destination.as_path();
    fn project_refs(
        root: &std::path::Path,
        rid: &str,
        destination: &std::path::Path,
        value: &Value,
    ) -> Result<(), String> {
        match value {
            Value::Object(map) => {
                for (key, item) in map {
                    if matches!(key.as_str(), "handoff" | "derived")
                        && item.get("path").is_some()
                        && item.get("hash").is_some()
                    {
                        let reference: files::Handoff = serde_json::from_value(item.clone())
                            .map_err(|_| "COLLABORATION_INPUT_REFERENCE_INVALID")?;
                        let text =
                            std::fs::read_to_string(files::checked_path(root, &reference.path)?)
                                .map_err(|_| "COLLABORATION_INPUT_UNREADABLE")?;
                        files::verify_handoff(root, rid, &reference, &text)?;
                        if destination.join(&reference.path).exists() {
                            files::verify_handoff(destination, rid, &reference, &text)?;
                        } else {
                            files::project_handoff(root, destination, rid, &reference, &text)?;
                        }
                    } else {
                        project_refs(root, rid, destination, item)?;
                    }
                }
            }
            Value::Array(items) => {
                for item in items {
                    project_refs(root, rid, destination, item)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    project_refs(root, rid, destination, consumed)?;
    super::run_memory::project_into(root, rid, destination, consumed)?;
    let old_index = format!(".nestcraft/orchestration-runs/{rid}/memory/index.json");
    let mut prompt = prompt.replace(&old_index, "memory/index.json");
    let map = format!(".nestcraft/orchestration-runs/{rid}/repo-map.md");
    // 符号导图是宿主派生资料，不将主目录的其他运行记忆复制到writer。
    if prompt.contains(&map) {
        let source = files::checked_path(root, &map)?;
        let text =
            std::fs::read_to_string(source).map_err(|_| "COLLABORATION_REPOMAP_UNREADABLE")?;
        let sealed = files::handoff(root, rid, &text)?;
        files::project_handoff(root, destination, rid, &sealed, &text)?;
        prompt = prompt.replace(&map, &sealed.path);
    }
    Ok(prompt)
}

pub fn rework_allowed(conn: &Connection, detail: &RunDetail) -> Result<(), String> {
    if contract(&detail.definition)?.is_none() {
        return Ok(());
    }
    let used:u64=conn.query_row("SELECT COUNT(*) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND (eventType='return_applied' OR (eventType='run_retried' AND json_extract(payloadJson,'$.mode')='rework'))",params![detail.summary.project_id,detail.summary.id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if used
        >= cfg_u64(
            &start_config(&detail.definition),
            "collaborationMaxReworks",
            3,
        )
        .min(32)
    {
        return Err("COLLABORATION_ROOT_REWORK_LIMIT".into());
    }
    Ok(())
}

fn access(conn: &Connection, pid: &str, rid: &str) -> Result<(), String> {
    // version_access保护冻结根；仍须实时复检项目撤权，二者不能互相替代。
    store::authorized(conn, pid)?;
    store::run_access(conn, pid, rid)
}

pub fn binding(
    conn: &Connection,
    pid: &str,
    node: &str,
) -> Result<Option<shared::Binding>, String> {
    let id: Option<String> = conn.query_row("SELECT bindingId FROM orchestration_collaboration_node WHERE projectId=?1 AND nodeRunId=?2",params![pid,node],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    id.map(|id| shared::get_binding(conn, pid, &id)).transpose()
}

pub fn ensure_node(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
    manifest: &Value,
) -> Result<Option<shared::Binding>, String> {
    let Some(contract) = contract(&detail.definition)? else {
        return Ok(None);
    };
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    access(conn, pid, rid)?;
    let input_hash = store::hash(
        json!({"versionId":detail.summary.version_id,"nodeConfig":node.config,"inputs":manifest})
            .to_string(),
    );
    if let Some(bound) = binding(conn, pid, &node.id)? {
        if bound.input_manifest_hash != input_hash {
            return Err("COLLABORATION_INPUT_CHANGED：同一节点尝试的输入已改变".into());
        }
        let current = shared::current_source(
            conn,
            pid,
            &shared::SourceKind::WorkflowNode,
            &bound.source_id,
        )?;
        if current.as_ref().map(|b| &b.id) != Some(&bound.id) {
            return Err("COLLABORATION_STALE_ATTEMPT".into());
        }
        return Ok(Some(bound));
    }
    let latest:i64=conn.query_row("SELECT MAX(attempt) FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 AND nodeId=?3",params![pid,rid,node.node_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if latest != node.attempt {
        return Err("COLLABORATION_STALE_ATTEMPT".into());
    }
    let source = format!("flow:{rid}:node:{}", node.node_id);
    let previous = shared::current_source(conn, pid, &shared::SourceKind::WorkflowNode, &source)?;
    let registration = shared::register(
        conn,
        &shared::RegisterInput {
            project_id: pid.clone(),
            source_kind: shared::SourceKind::WorkflowNode,
            source_id: source,
            source_attempt: node.attempt.to_string(),
            trace_id: Some(format!("flow:{rid}")),
            parent_binding_id: None,
            feature_id: Some(contract.feature_id),
            work_package_ref: Some(format!("flow:{rid}:{}", node.node_id)),
            execution: None,
            authorization_ref: format!("orchestration-project:{pid}"),
            input_manifest_hash: input_hash.clone(),
            plan_revision: plan_revision(conn, pid, rid)?,
            retention: shared::RetentionMode::AuthorizedArtifacts,
            expected_previous_binding_id: previous.map(|b| b.id),
            idempotency_key: format!("node:{}", node.id),
            request_digest: input_hash.clone(),
        },
    )?;
    conn.execute("INSERT INTO orchestration_collaboration_node(projectId,runId,nodeRunId,bindingId,inputHash) VALUES(?1,?2,?3,?4,?5)",params![pid,rid,node.id,registration.binding.id,input_hash]).map_err(|e|e.to_string())?;
    Ok(Some(registration.binding))
}

/// 所有有效上游先验证封存原件；仅记录offered，不能把宿主读文件冒充CLI阅读。
pub fn validate_inputs(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
    inputs: &mut [run::NodeInput],
) -> Result<(), String> {
    if contract(&detail.definition)?.is_none() {
        return Ok(());
    }
    let manifest = json!(inputs.iter().map(|i| &i.record).collect::<Vec<_>>());
    let consumer =
        ensure_node(conn, detail, node, &manifest)?.ok_or("COLLABORATION_BINDING_MISSING")?;
    let pid = &detail.summary.project_id;
    let root = files::root(&store::project(conn, pid, None)?)?;
    for input in inputs {
        // 历史返工意见与固定输入保留原冻结hash；不能使旧生产尝试重新成为当前版本。
        if input.record["previousAttempt"] == true {
            continue;
        }
        let Some(producer) = input.record["nodeRunId"].as_str() else {
            continue;
        };
        let handoff_id:Option<String>=conn.query_row("SELECT handoffId FROM orchestration_collaboration_node WHERE projectId=?1 AND nodeRunId=?2",params![pid,producer],|r|r.get(0)).optional().map_err(|e|e.to_string())?.flatten();
        let handoff_id = handoff_id.ok_or("COLLABORATION_REQUIRED_HANDOFF_MISSING")?;
        let handoff = shared::verify_handoff_files(conn, pid, &root, &handoff_id)?;
        let schema = format!(
            "{}:v{}",
            handoff.manifest.schema_id, handoff.manifest.schema_version
        );
        if !matches!(schema.as_str(), "text/plain:v1" | "application/json:v1") {
            return Err("COLLABORATION_SCHEMA_UNSUPPORTED".into());
        }
        if let Some(expected) = input.record["nodeId"]
            .as_str()
            .and_then(|source| {
                node.config
                    .get("inputSchemas")
                    .and_then(|schemas| schemas.get(source))
            })
            .and_then(Value::as_str)
        {
            if expected != schema {
                return Err("COLLABORATION_SCHEMA_MISMATCH".into());
            }
        }
        if handoff.manifest.completeness != shared::Completeness::Complete {
            return Err("COLLABORATION_HANDOFF_INCOMPLETE".into());
        }
        if handoff.manifest.artifacts.len() != 1 {
            return Err("COLLABORATION_HANDOFF_INVALID".into());
        }
        let original = &handoff.manifest.artifacts[0];
        let text = std::fs::read_to_string(files::checked_path(&root, &original.path)?)
            .map_err(|_| "COLLABORATION_ORIGINAL_UNREADABLE")?;
        if store::hash(&text) != input.record["hash"].as_str().unwrap_or("") || text != input.text {
            return Err("COLLABORATION_PROJECTION_MISMATCH".into());
        }
        shared::record_consumption(
            conn,
            pid,
            &shared::ConsumptionInput {
                consumer_binding_id: consumer.id.clone(),
                handoff_id: handoff_id.clone(),
                expected_manifest_hash: handoff.manifest_hash.clone(),
                stage: shared::ConsumptionStage::Offered,
                read_ranges: vec![],
            },
        )?;
        input.record["collaboration"] = json!({"handoffId":handoff_id,"manifestHash":handoff.manifest_hash,"bindingId":handoff.manifest.binding_id,"schema":schema,"stage":"offered"});
    }
    Ok(())
}

/// run::update_node已先检查当前尝试与终态；文件sync完成后才在同一DB事务发布引用。
pub fn publish_output(
    conn: &Connection,
    pid: &str,
    rid: &str,
    node_run_id: &str,
    output: &str,
) -> Result<(), String> {
    let detail = run::get(conn, pid, rid)?;
    if contract(&detail.definition)?.is_none() {
        return Ok(());
    }
    access(conn, pid, rid)?;
    let node = detail
        .nodes
        .iter()
        .find(|n| n.id == node_run_id)
        .ok_or("COLLABORATION_STALE_ATTEMPT")?;
    let bound = match binding(conn, pid, node_run_id)? {
        Some(b) => b,
        None => {
            ensure_node(conn, &detail, node, &json!([]))?.ok_or("COLLABORATION_BINDING_MISSING")?
        }
    };
    let root = files::root(&store::project(conn, pid, None)?)?;
    let schema = cfg_str(&node.config, "handoffSchema", "text/plain:v1");
    let schema_id = match schema {
        "text/plain:v1" => "text/plain",
        "application/json:v1" => {
            serde_json::from_str::<Value>(output).map_err(|_| "COLLABORATION_SCHEMA_INVALID")?;
            "application/json"
        }
        _ => return Err("COLLABORATION_SCHEMA_UNSUPPORTED".into()),
    };
    let existing:Option<String>=conn.query_row("SELECT handoffId FROM orchestration_collaboration_node WHERE projectId=?1 AND nodeRunId=?2",params![pid,node_run_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if let Some(id) = existing {
        let h = shared::verify_handoff_files(conn, pid, &root, &id)?;
        return if h
            .manifest
            .artifacts
            .first()
            .is_some_and(|a| a.sha256 == store::hash(output))
        {
            Ok(())
        } else {
            Err("COLLABORATION_PUBLICATION_CONFLICT".into())
        };
    }
    let file = files::handoff(&root, rid, output)?;
    let handoff = shared::publish_handoff(
        conn,
        pid,
        &root,
        &shared::HandoffInput {
            binding_id: bound.id.clone(),
            port_id: "output".into(),
            schema_id: schema_id.into(),
            schema_version: 1,
            producer_revision: node.attempt as u64,
            artifacts: vec![shared::ArtifactRef {
                id: format!("{}-output", node.id),
                path: file.path,
                sha256: file.hash,
                byte_length: output.len() as u64,
                media_type: schema_id.into(),
                authorization_ref: bound.authorization_ref.clone(),
            }],
            evidence_refs: vec![],
            unresolved_issues: vec![],
            completeness: shared::Completeness::Complete,
        },
    )?;
    conn.execute("UPDATE orchestration_collaboration_node SET handoffId=?1 WHERE projectId=?2 AND nodeRunId=?3 AND handoffId IS NULL",params![handoff.id,pid,node_run_id]).map_err(|e|e.to_string())?;
    let mut artifact = node.artifact.clone().unwrap_or_else(|| json!({}));
    artifact["collaboration"] = json!({"bindingId":bound.id,"traceId":bound.trace_id,"handoffId":handoff.id,"manifestHash":handoff.manifest_hash,"schema":schema,"producerAttempt":node.attempt});
    conn.execute(
        "UPDATE orchestration_node_run SET artifactJson=?1 WHERE projectId=?2 AND id=?3",
        params![artifact.to_string(), pid, node_run_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn before_call(
    conn: &Connection,
    pid: &str,
    rid: &str,
    node: &NodeRun,
    key: &str,
    config: &Value,
    prompt: &str,
    task: &crate::commands::execution::TaskView,
    attempt: &str,
) -> Result<Option<shared::Registration>, String> {
    let detail = run::get(conn, pid, rid)?;
    let Some(contract) = contract(&detail.definition)? else {
        return Ok(None);
    };
    access(conn, pid, rid)?;
    let calls:u64=conn.query_row("SELECT COUNT(*) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='execution_claimed'",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())?;
    if calls >= contract.max_calls {
        return Err("COLLABORATION_CALL_BUDGET_EXHAUSTED".into());
    }
    let parent = match binding(conn, pid, &node.id)? {
        Some(b) => b,
        None => {
            ensure_node(conn, &detail, node, &json!([]))?.ok_or("COLLABORATION_BINDING_MISSING")?
        }
    };
    let input_hash = store::hash(prompt);
    let registration = shared::register(
        conn,
        &shared::RegisterInput {
            project_id: pid.into(),
            source_kind: shared::SourceKind::WorkflowNode,
            source_id: format!("flow:{rid}:call:{}:{key}", node.id),
            source_attempt: node.attempt.to_string(),
            trace_id: Some(parent.trace_id),
            parent_binding_id: Some(parent.id),
            feature_id: Some(contract.feature_id),
            work_package_ref: Some(format!("flow:{rid}:{}", node.node_id)),
            execution: Some(shared::ExecutionRef {
                task_id: task.id.clone(),
                attempt_id: attempt.into(),
                fence: task.fencing_token,
            }),
            authorization_ref: format!("orchestration-project:{pid}"),
            input_manifest_hash: input_hash.clone(),
            plan_revision: plan_revision(conn, pid, rid)?,
            retention: shared::RetentionMode::MetadataOnly,
            expected_previous_binding_id: None,
            idempotency_key: format!("call:{}:{key}", node.id),
            request_digest: store::hash(format!("{input_hash}:{config}")),
        },
    )?;
    if cfg_str(config, "permission", "plan") != "plan" {
        let baseline:Option<String>=conn.query_row("SELECT baselineRevision FROM orchestration_collaboration_run WHERE projectId=?1 AND runId=?2",params![pid,rid],|r|r.get(0)).optional().map_err(|e|e.to_string())?.flatten();
        let baseline = baseline.ok_or("COLLABORATION_WRITER_BASELINE_REQUIRED")?;
        let repo = files::root(&store::project(conn, pid, None)?)?;
        let external = crate::storage_layout::root()?.join("collaboration-worktrees");
        crate::commands::execution::prepare_collaboration_worktree(
            conn,
            pid,
            &repo,
            &external,
            &registration.binding.id,
            &baseline,
        )?;
    }
    if !shared::try_start(conn, pid, &registration.request_id)? {
        return Err("COLLABORATION_DUPLICATE_CALL".into());
    }
    // launching是启动权已领取，非进程已启动；实际进程状态仍由现行执行器持有。
    Ok(Some(registration))
}

pub fn finish_call(
    conn: &Connection,
    pid: &str,
    registration: &shared::Registration,
    status: &str,
) -> Result<(), String> {
    let (outcome, kind) = match status {
        "succeeded" => (shared::Outcome::Succeeded, shared::EventKind::Succeeded),
        "cancelled" => (shared::Outcome::Cancelled, shared::EventKind::Cancelled),
        _ => (shared::Outcome::Failed, shared::EventKind::Failed),
    };
    // 成功回执证明CLI已启动；失败发生在spawn前时不可伪记started。
    if status == "succeeded" {
        shared::mark_started(conn, pid, &registration.request_id)?;
    }
    shared::finish_request(conn, pid, &registration.request_id, outcome)?;
    shared::record_event(
        conn,
        pid,
        &registration.binding.id,
        "terminal",
        &shared::EventData {
            kind,
            reason_code: None,
            input_tokens: None,
            output_tokens: None,
            artifact_available: None,
        },
    )?;
    Ok(())
}

/// 仅沿真实消费的精确尝试失效结果。未启动/结构节点的状态可重算，独立成功分支保留。
pub fn consumed_successors(
    detail: &RunDetail,
    seeds: &std::collections::BTreeSet<String>,
) -> std::collections::BTreeSet<String> {
    fn contains(value: &Value, ids: &std::collections::BTreeSet<String>) -> bool {
        match value {
            Value::Object(map) => {
                map.get("nodeRunId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| ids.contains(id))
                    || map.values().any(|v| contains(v, ids))
            }
            Value::Array(list) => list.iter().any(|v| contains(v, ids)),
            _ => false,
        }
    }
    let mut result = seeds.clone();
    loop {
        let source_attempts = detail
            .nodes
            .iter()
            .filter(|n| result.contains(&n.node_id))
            .map(|n| n.id.clone())
            .collect();
        let mut changed = false;
        for node in &detail.nodes {
            let consumed = contains(&node.consumed, &source_attempts);
            let structural =
                matches!(node.kind.as_str(), "branch" | "join" | "end")
                    && detail.definition.edges.iter().any(|e| {
                        !e.is_return() && e.to == node.node_id && result.contains(&e.from)
                    });
            let not_started = matches!(
                node.status.as_str(),
                "pending" | "ready" | "blocked" | "skipped"
            ) && detail
                .definition
                .edges
                .iter()
                .any(|e| !e.is_return() && e.to == node.node_id && result.contains(&e.from));
            if (consumed || structural || not_started) && result.insert(node.node_id.clone()) {
                changed = true
            }
        }
        if !changed {
            break;
        }
    }
    result
}

/// 恢复不能推断旧CLI已停或外部效果安全。缺真实观察时只登记保守阻塞，不重发。
pub fn recover_node(conn: &Connection, detail: &RunDetail, node: &NodeRun) -> Result<bool, String> {
    let Some(contract) = contract(&detail.definition)? else {
        return Ok(false);
    };
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let Some(bound) = binding(conn, pid, &node.id)? else {
        return Ok(false);
    };
    let root = files::root(&store::project(conn, pid, None)?)?;
    let handoff_id:Option<String>=conn.query_row("SELECT handoffId FROM orchestration_collaboration_node WHERE projectId=?1 AND nodeRunId=?2",params![pid,node.id],|r|r.get(0)).optional().map_err(|e|e.to_string())?.flatten();
    // CLI完整返回且执行账本已成功结算，才是可信停止证据；注册表为空不能证明停止。
    let (calls,succeeded):(u64,u64)=conn.query_row("SELECT COUNT(*),COALESCE(SUM(CASE WHEN t.status='succeeded' AND t.stopPending=0 AND t.finalBlocked=0 THEN 1 ELSE 0 END),0) FROM collaboration_binding b JOIN execution_task t ON t.id=b.taskId AND t.projectId=b.projectId WHERE b.projectId=?1 AND b.parentBindingId=?2",params![pid,bound.id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
    let stopped = calls > 0 && calls == succeeded;
    let verified = if stopped {
        handoff_id
            .as_ref()
            .and_then(|id| shared::verify_handoff_files(conn, pid, &root, id).ok())
    } else {
        None
    };
    if verified.is_none()
        && contract.auto_recovery
        && detail.summary.status != "stopping"
        && access(conn, pid, rid).is_ok()
    {
        // 只有所有调用仍prepared时可证明尚未派发。IMMEDIATE事务先撤销原领取，旧宿主后续try_start必拒绝。
        let tx =
            rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?;
        let pending: Vec<(String, String, i64, i64, String)> = {
            let mut q=tx.prepare("SELECT r.id,t.id,t.revision,t.fencingToken,r.phase FROM collaboration_binding b JOIN collaboration_request r ON r.bindingId=b.id AND r.projectId=b.projectId JOIN execution_task t ON t.id=b.taskId AND t.projectId=b.projectId WHERE b.projectId=?1 AND b.parentBindingId=?2").map_err(|e|e.to_string())?;
            let rows = q
                .query_map(params![pid, bound.id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            rows
        };
        if !pending.is_empty() && pending.iter().all(|p| p.4 == "prepared") {
            for (request, task, revision, fence, _) in &pending {
                shared::finish_request(&tx, pid, request, shared::Outcome::Cancelled)?;
                crate::commands::execution::transition_task(
                    &tx,
                    pid,
                    task,
                    *revision,
                    *fence,
                    "failed",
                    Some("恢复核对：调用未派发，原领取已撤销"),
                )?;
            }
            let decision = shared::inspect_recovery(
                &tx,
                pid,
                &root,
                &shared::RecoveryInput {
                    binding_id: bound.id.clone(),
                    recovery_key: format!("restart:{}:not-started", node.id),
                    expected_input_manifest_hash: bound.input_manifest_hash.clone(),
                    expected_plan_revision: bound.plan_revision,
                    authorization_valid: true,
                    owner_stopped: true,
                    stop_evidence_ref: Some(format!("prepared-claims-revoked:{}", node.id)),
                    auto_recovery_allowed: true,
                    cancelled: false,
                    effect: shared::EffectObservation::NotStarted,
                    effect_evidence_ref: Some(format!("all-requests-prepared:{}", node.id)),
                    checkpoint_id: None,
                    result_handoff_id: None,
                },
            )?;
            if decision.decision != shared::RecoveryAction::SafeRetry {
                return Err("COLLABORATION_SAFE_RETRY_DENIED".into());
            }
            run::update_node(
                &tx,
                pid,
                rid,
                &node.id,
                "failed",
                Some("调用未派发，原领取已撤销；受许可创建新尝试"),
                Some("not_started"),
                None,
            )?;
            let spec = detail
                .definition
                .nodes
                .iter()
                .find(|n| n.id == node.node_id)
                .ok_or("COLLABORATION_NODE_MISSING")?;
            run::insert_node(&tx, pid, rid, spec, node.attempt + 1)?;
            store::event(
                &tx,
                pid,
                None,
                Some(rid),
                Some(&node.id),
                "collaboration_recovery",
                json!({"decision":decision.decision,"reasonCode":decision.reason_code,"decisionId":decision.id}),
            )?;
            tx.commit().map_err(|e| e.to_string())?;
            return Ok(true);
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    let decision = shared::inspect_recovery(
        conn,
        pid,
        &root,
        &shared::RecoveryInput {
            binding_id: bound.id.clone(),
            recovery_key: format!(
                "restart:{}:{}",
                node.id,
                if verified.is_some() {
                    "known"
                } else {
                    "unknown"
                }
            ),
            expected_input_manifest_hash: bound.input_manifest_hash,
            expected_plan_revision: bound.plan_revision,
            authorization_valid: access(conn, pid, rid).is_ok(),
            owner_stopped: stopped,
            stop_evidence_ref: stopped.then(|| format!("execution-terminal:{}", node.id)),
            auto_recovery_allowed: contract.auto_recovery,
            cancelled: detail.summary.status == "stopping",
            effect: if verified.is_some() {
                shared::EffectObservation::WriteConfirmed
            } else {
                shared::EffectObservation::Unknown
            },
            effect_evidence_ref: verified.as_ref().map(|h| format!("handoff:{}", h.id)),
            checkpoint_id: None,
            result_handoff_id: verified.as_ref().map(|h| h.id.clone()),
        },
    )?;
    store::event(
        conn,
        pid,
        None,
        Some(rid),
        Some(&node.id),
        "collaboration_recovery",
        json!({"decision":decision.decision,"reasonCode":decision.reason_code,"decisionId":decision.id}),
    )?;
    if decision.decision == shared::RecoveryAction::ProjectExistingResult {
        let handoff = verified.ok_or("COLLABORATION_RESULT_MISSING")?;
        let original = handoff
            .manifest
            .artifacts
            .first()
            .ok_or("COLLABORATION_RESULT_MISSING")?;
        let text = std::fs::read_to_string(files::checked_path(&root, &original.path)?)
            .map_err(|_| "COLLABORATION_ORIGINAL_UNREADABLE")?;
        run::update_node(
            conn,
            pid,
            rid,
            &node.id,
            "succeeded",
            Some("已核对原执行终态和封存原件，修复运行投影"),
            None,
            Some(&text),
        )?;
    } else {
        run::update_node(
            conn,
            pid,
            rid,
            &node.id,
            "blocked",
            Some("恢复阻塞：旧进程停止状态或外部效果未知，请先核对"),
            Some("recovery_unknown"),
            None,
        )?;
    }
    Ok(true)
}
