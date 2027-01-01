//! CR-231：运行级局部计划提案。模型只给提案；宿主验证并以revision CAS发布。
use super::{collaboration, flow, run, store, types::*};
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanPatchV1 {
    pub schema_version: u32,
    pub base_plan_revision: u64,
    pub feature_id: String,
    pub request_id: String,
    pub objective: String,
    pub reason: String,
    pub reserve_calls: u64,
    pub operations: Vec<Operation>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    Add {
        edge_id: String,
        node_id: String,
        prototype_id: String,
        title: String,
        prompt: String,
    },
    Replace {
        node_id: String,
        title: String,
        prompt: String,
    },
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS orchestration_node_spec(projectId TEXT NOT NULL,runId TEXT NOT NULL,nodeRunId TEXT NOT NULL,revision INTEGER NOT NULL,specJson TEXT NOT NULL CHECK(json_valid(specJson)),PRIMARY KEY(projectId,nodeRunId),FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT);
    CREATE TRIGGER IF NOT EXISTS orchestration_node_spec_immutable BEFORE UPDATE ON orchestration_node_spec BEGIN SELECT RAISE(ABORT,'尝试配置不可修改'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_node_spec_keep BEFORE DELETE ON orchestration_node_spec BEGIN SELECT RAISE(ABORT,'尝试配置历史不可删除'); END;
    CREATE TABLE IF NOT EXISTS orchestration_plan_revision(projectId TEXT NOT NULL,runId TEXT NOT NULL,revision INTEGER NOT NULL,definitionJson TEXT NOT NULL CHECK(json_valid(definitionJson)),proposalId TEXT NOT NULL,createdAt INTEGER NOT NULL,PRIMARY KEY(projectId,runId,revision),FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT);
    CREATE TABLE IF NOT EXISTS orchestration_plan_proposal(id TEXT PRIMARY KEY,projectId TEXT NOT NULL,runId TEXT NOT NULL,nodeRunId TEXT NOT NULL,requestId TEXT NOT NULL,digest TEXT NOT NULL,baseRevision INTEGER NOT NULL,patchJson TEXT NOT NULL CHECK(json_valid(patchJson)),status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired')),reasonCode TEXT,createdAt INTEGER NOT NULL,decidedAt INTEGER,UNIQUE(projectId,runId,requestId),FOREIGN KEY(runId,projectId) REFERENCES orchestration_run(id,projectId) ON DELETE RESTRICT,FOREIGN KEY(nodeRunId,projectId) REFERENCES orchestration_node_run(id,projectId) ON DELETE RESTRICT);
    CREATE TRIGGER IF NOT EXISTS orchestration_plan_revision_immutable BEFORE UPDATE ON orchestration_plan_revision BEGIN SELECT RAISE(ABORT,'计划版本不可修改'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_plan_revision_keep BEFORE DELETE ON orchestration_plan_revision BEGIN SELECT RAISE(ABORT,'计划历史不可删除'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_plan_proposal_immutable BEFORE UPDATE ON orchestration_plan_proposal WHEN OLD.id IS NOT NEW.id OR OLD.projectId IS NOT NEW.projectId OR OLD.runId IS NOT NEW.runId OR OLD.nodeRunId IS NOT NEW.nodeRunId OR OLD.requestId IS NOT NEW.requestId OR OLD.digest IS NOT NEW.digest OR OLD.patchJson IS NOT NEW.patchJson OR OLD.baseRevision IS NOT NEW.baseRevision OR OLD.createdAt IS NOT NEW.createdAt OR OLD.status!='pending' OR NEW.status='pending' BEGIN SELECT RAISE(ABORT,'提案身份及终态不可修改'); END;
    CREATE TRIGGER IF NOT EXISTS orchestration_plan_proposal_keep BEFORE DELETE ON orchestration_plan_proposal BEGIN SELECT RAISE(ABORT,'提案历史不可删除'); END;").map_err(|e|e.to_string())
}
pub fn revision(conn: &Connection, pid: &str, rid: &str) -> Result<u64, String> {
    conn.query_row("SELECT COALESCE(MAX(revision),1) FROM orchestration_plan_revision WHERE projectId=?1 AND runId=?2",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())
}
pub fn freeze_spec(
    conn: &Connection,
    pid: &str,
    rid: &str,
    node_run_id: &str,
    spec: &FlowNode,
) -> Result<(), String> {
    conn.execute("INSERT INTO orchestration_node_spec(projectId,runId,nodeRunId,revision,specJson) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(projectId,nodeRunId) DO NOTHING",params![pid,rid,node_run_id,revision(conn,pid,rid)?,serde_json::to_string(spec).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn frozen_specs(
    conn: &Connection,
    pid: &str,
    rid: &str,
) -> Result<std::collections::BTreeMap<String, FlowNode>, String> {
    let mut q=conn.prepare("SELECT nodeRunId,specJson FROM orchestration_node_spec WHERE projectId=?1 AND runId=?2").map_err(|e|e.to_string())?;
    let rows = q
        .query_map(params![pid, rid], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    rows.into_iter()
        .map(|(id, body)| {
            serde_json::from_str(&body)
                .map(|spec| (id, spec))
                .map_err(|e| e.to_string())
        })
        .collect()
}
pub fn project_snapshots(
    conn: &Connection,
    pid: &str,
    rid: &str,
    snapshots: &mut Value,
) -> Result<(), String> {
    let mut q=conn.prepare("SELECT patchJson FROM orchestration_plan_proposal WHERE projectId=?1 AND runId=?2 AND status='approved' ORDER BY baseRevision,createdAt").map_err(|e|e.to_string())?;
    let rows = q
        .query_map(params![pid, rid], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for body in rows {
        let patch: PlanPatchV1 = serde_json::from_str(&body).map_err(|e| e.to_string())?;
        for op in patch.operations {
            if let Operation::Add {
                node_id,
                prototype_id,
                ..
            } = op
            {
                if let Some(original) = snapshots.get(&prototype_id).cloned() {
                    snapshots[&node_id] = original;
                }
            }
        }
    }
    Ok(())
}
pub fn definition(
    conn: &Connection,
    pid: &str,
    rid: &str,
    original: FlowDefinition,
) -> Result<FlowDefinition, String> {
    let body:Option<String>=conn.query_row("SELECT definitionJson FROM orchestration_plan_revision WHERE projectId=?1 AND runId=?2 ORDER BY revision DESC LIMIT 1",params![pid,rid],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    match body {
        Some(s) => serde_json::from_str(&s).map_err(|e| e.to_string()),
        None => Ok(original),
    }
}

/// 只在已有normal边上串接exec，或修改尚未启动exec的任务文本；保留人工门及原拓扑顺序。
pub fn validate_patch(
    detail: &RunDetail,
    patch: &PlanPatchV1,
    current: u64,
) -> Result<FlowDefinition, String> {
    fn reaches(def: &FlowDefinition, from: &str, to: &str) -> bool {
        let mut seen = BTreeSet::new();
        let mut queue = vec![from.to_string()];
        while let Some(id) = queue.pop() {
            if id == to {
                return true;
            }
            if seen.insert(id.clone()) {
                queue.extend(
                    def.edges
                        .iter()
                        .filter(|e| !e.is_return() && e.from == id)
                        .map(|e| e.to.clone()),
                );
            }
        }
        false
    }
    let contract =
        collaboration::contract(&detail.definition)?.ok_or("PLAN_PATCH_CONTRACT_REQUIRED")?;
    if !contract.dynamic || patch.schema_version != 1 || patch.feature_id != contract.feature_id {
        return Err("PLAN_PATCH_SCOPE_DENIED".into());
    }
    if patch.base_plan_revision != current {
        return Err("PLAN_PATCH_REVISION_CONFLICT".into());
    }
    if patch.request_id.is_empty()
        || patch.request_id.len() > 128
        || patch.objective.trim().is_empty()
        || patch.reason.trim().is_empty()
        || patch.operations.is_empty()
        || patch.operations.len() > 32
        || patch.reserve_calls == 0
    {
        return Err("PLAN_PATCH_INVALID".into());
    }
    let mut result = detail.definition.clone();
    let mut affected = BTreeSet::new();
    let mut added = 0u64;
    for operation in &patch.operations {
        let (title, prompt) = match operation {
            Operation::Add { title, prompt, .. } | Operation::Replace { title, prompt, .. } => {
                (title, prompt)
            }
        };
        if title.trim().is_empty()
            || title.len() > 100
            || prompt.trim().is_empty()
            || prompt.len() > 64 * 1024
        {
            return Err("PLAN_PATCH_INVALID_TEXT".into());
        }
        match operation {
            Operation::Replace {
                node_id,
                title,
                prompt,
            } => {
                if !affected.insert(node_id.clone()) {
                    return Err("PLAN_PATCH_DUPLICATE_TARGET".into());
                }
                let status = detail
                    .nodes
                    .iter()
                    .find(|n| n.node_id == *node_id)
                    .ok_or("PLAN_PATCH_NODE_MISSING")?;
                if status.status != "pending" || status.started_at.is_some() {
                    return Err("PLAN_PATCH_ALREADY_STARTED".into());
                }
                let node = result
                    .nodes
                    .iter_mut()
                    .find(|n| n.id == *node_id && n.kind == "exec")
                    .ok_or("PLAN_PATCH_EXEC_REQUIRED")?;
                if node.config["coordinationRole"] == "planner" {
                    return Err("PLAN_PATCH_COORDINATOR_DENIED".into());
                }
                node.title = title.clone();
                node.config["prompt"] = json!(prompt);
            }
            Operation::Add {
                edge_id,
                node_id,
                prototype_id,
                title,
                prompt,
            } => {
                if !node_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
                    || node_id.is_empty()
                    || node_id.len() > 80
                    || result.nodes.iter().any(|n| n.id == *node_id)
                    || !affected.insert(node_id.clone())
                {
                    return Err("PLAN_PATCH_NODE_ID_INVALID".into());
                }
                let edge = result
                    .edges
                    .iter()
                    .find(|e| {
                        e.id == *edge_id
                            && !e.is_return()
                            && e.condition.as_deref().unwrap_or("").is_empty()
                    })
                    .cloned()
                    .ok_or("PLAN_PATCH_EDGE_NOT_SPLICEABLE")?;
                let target = detail
                    .nodes
                    .iter()
                    .find(|n| n.node_id == edge.to)
                    .ok_or("PLAN_PATCH_TARGET_MISSING")?;
                if target.status != "pending" || target.started_at.is_some() {
                    return Err("PLAN_PATCH_ALREADY_STARTED".into());
                }
                let mut prototype = detail
                    .definition
                    .nodes
                    .iter()
                    .find(|n| {
                        n.id == *prototype_id
                            && n.kind == "exec"
                            && cfg_str(&n.config, "coordinationRole", "") != "planner"
                    })
                    .cloned()
                    .ok_or("PLAN_PATCH_PROTOTYPE_DENIED")?;
                for gate in detail.definition.nodes.iter().filter(|n| n.kind == "human") {
                    if (reaches(&detail.definition, &gate.id, &prototype.id)
                        || reaches(&detail.definition, &gate.id, &edge.to))
                        && !reaches(&result, &gate.id, &edge.from)
                    {
                        return Err("PLAN_PATCH_HUMAN_GATE_BYPASS".into());
                    }
                }
                // 复用已授权CLI/模型/权限及scope，提案无法传入替代配置或工具权限。
                prototype.id = node_id.clone();
                prototype.title = title.clone();
                prototype.x += 180.0;
                prototype.config["prompt"] = json!(prompt);
                prototype.config["inputMode"] = json!("upstream");
                result.nodes.push(prototype);
                result.edges.retain(|e| e.id != *edge_id);
                let first = format!("{node_id}-in");
                let second = format!("{node_id}-out");
                if result.edges.iter().any(|e| e.id == first || e.id == second) {
                    return Err("PLAN_PATCH_EDGE_ID_CONFLICT".into());
                }
                result.edges.push(FlowEdge {
                    id: first,
                    from: edge.from,
                    to: node_id.clone(),
                    condition: None,
                    kind: None,
                });
                result.edges.push(FlowEdge {
                    id: second,
                    from: node_id.clone(),
                    to: edge.to,
                    condition: None,
                    kind: None,
                });
                added += 1;
            }
        }
    }
    if patch.reserve_calls < added {
        return Err("PLAN_PATCH_RESERVATION_INSUFFICIENT".into());
    }
    let issues = flow::validate(&result);
    if !issues.is_empty() {
        return Err(format!(
            "PLAN_PATCH_GRAPH_INVALID：{}",
            issues
                .iter()
                .map(|i| i.message.as_str())
                .collect::<Vec<_>>()
                .join("；")
        ));
    }
    Ok(result)
}

fn budget(conn: &Connection, detail: &RunDetail, patch: &PlanPatchV1) -> Result<(), String> {
    let config = start_config(&detail.definition);
    let contract =
        collaboration::contract(&detail.definition)?.ok_or("PLAN_PATCH_CONTRACT_REQUIRED")?;
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let calls:u64=conn.query_row("SELECT COUNT(*) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='execution_claimed'",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())?;
    let (reserved,added):(u64,u64)=conn.query_row("SELECT COALESCE(SUM(MAX(json_extract(p.patchJson,'$.reserveCalls')-(SELECT COUNT(*) FROM orchestration_event e WHERE e.projectId=p.projectId AND e.runId=p.runId AND e.eventType='execution_claimed' AND json_extract(e.payloadJson,'$.planRevision')=p.baseRevision+1),0)),0),COALESCE(SUM((SELECT COUNT(*) FROM json_each(p.patchJson,'$.operations') WHERE json_extract(value,'$.op')='add')),0) FROM orchestration_plan_proposal p WHERE p.projectId=?1 AND p.runId=?2 AND p.status='approved'",params![pid,rid],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
    let new_nodes = patch
        .operations
        .iter()
        .filter(|o| matches!(o, Operation::Add { .. }))
        .count() as u64;
    if calls
        .saturating_add(reserved)
        .saturating_add(patch.reserve_calls)
        > contract.max_calls
        || added.saturating_add(new_nodes)
            > cfg_u64(&config, "collaborationMaxAddedNodes", 32).min(128)
    {
        return Err("PLAN_PATCH_BUDGET_EXCEEDED".into());
    }
    let reworks:u64=conn.query_row("SELECT COUNT(*) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='return_applied'",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())?;
    if reworks > cfg_u64(&config, "collaborationMaxReworks", 3).min(32) {
        return Err("PLAN_PATCH_REWORK_LIMIT".into());
    }
    // 没有完整可观测usage时不能承诺硬费用上限，不能将缺失费用当零。
    if config
        .get("collaborationMaxCost")
        .is_some_and(|v| !v.is_null())
    {
        let (known,unknown):(f64,u64)=conn.query_row("SELECT COALESCE(SUM(cost),0),COUNT(*)-COUNT(cost) FROM orchestration_usage WHERE projectId=?1 AND runId=?2",params![pid,rid],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
        let max = config["collaborationMaxCost"]
            .as_f64()
            .ok_or("PLAN_PATCH_COST_INVALID")?;
        if unknown > 0 || !max.is_finite() || known >= max {
            return Err("PLAN_PATCH_COST_APPROVAL_REQUIRED".into());
        }
        // 提案未给出由宿主可证明的后续费用上界，硬费用策略下继续等待批准范围调整。
        return Err("PLAN_PATCH_COST_APPROVAL_REQUIRED".into());
    }
    Ok(())
}

pub fn propose(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
    output: &str,
) -> Result<String, String> {
    store::authorized(conn, &detail.summary.project_id)?;
    if node.kind != "exec" || node.config["coordinationRole"] != "planner" {
        return Err("PLAN_PATCH_COORDINATOR_REQUIRED".into());
    }
    let patch: PlanPatchV1 = serde_json::from_str(output).map_err(|_| "PLAN_PATCH_JSON_INVALID")?;
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let digest = store::hash(output);
    let prior:Option<(String,String)>=conn.query_row("SELECT id,digest FROM orchestration_plan_proposal WHERE projectId=?1 AND runId=?2 AND requestId=?3",params![pid,rid,patch.request_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((id, old)) = prior {
        return if old == digest {
            Ok(id)
        } else {
            Err("PLAN_PATCH_IDEMPOTENCY_CONFLICT".into())
        };
    }
    validate_patch(detail, &patch, revision(conn, pid, rid)?)?;
    // 越出预算也只保存待批准提案，不执行、不重置根计数。
    let reason = budget(conn, detail, &patch).err();
    let id = new_id("planpatch");
    conn.execute("INSERT INTO orchestration_plan_proposal(id,projectId,runId,nodeRunId,requestId,digest,baseRevision,patchJson,status,reasonCode,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'pending',?9,?10)",params![id,pid,rid,node.id,patch.request_id,digest,patch.base_plan_revision,serde_json::to_string(&patch).map_err(|e|e.to_string())?,reason,now_ms()]).map_err(|e|e.to_string())?;
    store::event(
        conn,
        pid,
        None,
        Some(rid),
        Some(&node.id),
        "plan_patch_proposed",
        json!({"proposalId":id,"baseRevision":patch.base_plan_revision,"reasonCode":reason}),
    )?;
    Ok(id)
}

pub fn decide(
    conn: &Connection,
    pid: &str,
    rid: &str,
    id: &str,
    expected: u64,
    approve: bool,
) -> Result<Value, String> {
    store::authorized(conn, pid)?;
    store::run_access(conn, pid, rid)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let (body,status,node_id):(String,String,String)=tx.query_row("SELECT patchJson,status,nodeRunId FROM orchestration_plan_proposal WHERE projectId=?1 AND runId=?2 AND id=?3",params![pid,rid,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"PLAN_PATCH_NOT_FOUND")?;
    if status != "pending" {
        return if status == if approve { "approved" } else { "rejected" } {
            Ok(json!({"status":status,"revision":revision(&tx,pid,rid)?}))
        } else {
            Err("PLAN_PATCH_DECISION_CONFLICT".into())
        };
    }
    let current = revision(&tx, pid, rid)?;
    let patch: PlanPatchV1 = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    if expected != current || patch.base_plan_revision != current {
        return Err("PLAN_PATCH_REVISION_CONFLICT".into());
    }
    let detail = run::get(&tx, pid, rid)?;
    if !matches!(detail.summary.status.as_str(), "running" | "waiting_human") {
        return Err("PLAN_PATCH_RUN_NOT_ACTIVE".into());
    }
    let coordinator = detail
        .nodes
        .iter()
        .find(|n| n.id == node_id && n.status == "waiting_human")
        .ok_or("PLAN_PATCH_COORDINATOR_STALE")?;
    let next = if approve {
        budget(&tx, &detail, &patch)?;
        Some(validate_patch(&detail, &patch, current)?)
    } else {
        None
    };
    if let Some(next) = next {
        tx.execute("INSERT INTO orchestration_plan_revision(projectId,runId,revision,definitionJson,proposalId,createdAt) VALUES(?1,?2,?3,?4,?5,?6)",params![pid,rid,current+1,serde_json::to_string(&next).map_err(|e|e.to_string())?,id,now_ms()]).map_err(|e|e.to_string())?;
        for spec in &next.nodes {
            if !detail.definition.nodes.iter().any(|n| n.id == spec.id) {
                run::insert_node(&tx, pid, rid, spec, 1)?;
            }
        }
    }
    tx.execute("UPDATE orchestration_plan_proposal SET status=?1,decidedAt=?2 WHERE projectId=?3 AND runId=?4 AND id=?5 AND status='pending'",params![if approve{"approved"}else{"rejected"},now_ms(),pid,rid,id]).map_err(|e|e.to_string())?;
    // 提案的JSON已封存；不重进propose，且不修改任何旧尝试/发布版本。
    tx.execute("UPDATE orchestration_node_run SET status='succeeded',endedAt=?1,updatedAt=?1,reason=?2 WHERE projectId=?3 AND runId=?4 AND id=?5 AND status='waiting_human'",params![now_ms(),if approve{"计划已批准并应用"}else{"计划已拒绝，保留原计划"},pid,rid,coordinator.id]).map_err(|e|e.to_string())?;
    store::event(
        &tx,
        pid,
        None,
        Some(rid),
        Some(&coordinator.id),
        "plan_patch_decided",
        json!({"proposalId":id,"approved":approve,"revision":if approve{current+1}else{current}}),
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    run::advance(conn, pid, rid)?;
    Ok(
        json!({"status":if approve{"approved"}else{"rejected"},"revision":if approve{current+1}else{current}}),
    )
}

pub fn view(conn: &Connection, pid: &str, rid: &str) -> Result<Value, String> {
    store::authorized(conn, pid)?;
    store::run_access(conn, pid, rid)?;
    let detail = run::get(conn, pid, rid)?;
    if collaboration::contract(&detail.definition)?.is_none() {
        return Ok(json!({"legacy":true,"revision":1,"nodes":[],"proposals":[]}));
    }
    let mut query=conn.prepare("SELECT id,nodeRunId,patchJson,status,reasonCode,baseRevision FROM orchestration_plan_proposal WHERE projectId=?1 AND runId=?2 ORDER BY createdAt DESC LIMIT 100").map_err(|e|e.to_string())?;
    let proposals = query
        .query_map(params![pid, rid], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, u64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let rev = revision(conn, pid, rid)?;
    let mut query=conn.prepare("SELECT n.nodeRunId,n.bindingId,n.handoffId,b.bindingJson FROM orchestration_collaboration_node n JOIN collaboration_binding b ON b.id=n.bindingId AND b.projectId=n.projectId WHERE n.projectId=?1 AND n.runId=?2").map_err(|e|e.to_string())?;
    let nodes = query
        .query_map(params![pid, rid], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut projected = vec![];
    for (node, binding, handoff, body) in nodes {
        let manifest = handoff
            .as_ref()
            .map(|id| crate::commands::execution::collaboration::get_handoff(conn, pid, id))
            .transpose()?;
        let root = super::files::root(&store::project(conn, pid, None)?)?;
        let original_verified = handoff.as_ref().is_some_and(|id| {
            crate::commands::execution::collaboration::verify_handoff_files(conn, pid, &root, id)
                .is_ok()
        });
        let stage: Option<String> = if let Some(id) = &handoff {
            conn.query_row("SELECT stage FROM collaboration_consumption WHERE projectId=?1 AND handoffId=?2 ORDER BY CASE stage WHEN 'validated' THEN 4 WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 ELSE 1 END DESC LIMIT 1",params![pid,id],|r|r.get(0)).optional().map_err(|e|e.to_string())?
        } else {
            None
        };
        projected.push(json!({"nodeRunId":node,"bindingId":binding,"handoffId":handoff,"originalVerified":original_verified,"deliveryStage":stage,"binding":serde_json::from_str::<Value>(&body).unwrap_or(Value::Null),"schema":manifest.as_ref().map(|h|format!("{}:v{}",h.manifest.schema_id,h.manifest.schema_version)),"producerRevision":manifest.as_ref().map(|h|h.manifest.producer_revision),"unresolvedCount":manifest.as_ref().map(|h|h.manifest.unresolved_issues.len())}));
    }
    let (known_cost,rows,unknown):(Option<f64>,u64,u64)=conn.query_row("SELECT SUM(cost),COUNT(*),COUNT(*)-COUNT(cost) FROM orchestration_usage WHERE projectId=?1 AND runId=?2",params![pid,rid],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
    let calls:u64=conn.query_row("SELECT COUNT(*) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='execution_claimed'",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())?;
    Ok(
        json!({"legacy":false,"revision":rev,"knownCost":known_cost,"unknownUsage":unknown+calls.saturating_sub(rows),"nodes":projected,"proposals":proposals.into_iter().map(|(id,node,body,status,reason,base)|json!({"id":id,"nodeRunId":node,"patch":serde_json::from_str::<Value>(&body).unwrap_or(Value::Null),"status":if status=="pending"&&base!=rev{"expired"}else{&status},"reasonCode":reason,"baseRevision":base})).collect::<Vec<_>>()}),
    )
}
