//! 编排到现行 execution_* 的桥接。领取、fence、终态由现行账本负责。
use super::{store, types::*};
use crate::commands::execution as ex;
use crate::models::now_ms;
use rusqlite::{params, Connection};
use serde_json::json;

#[derive(Clone)]
pub struct Claim {
    pub task: ex::TaskView,
    pub attempt_id: String,
    pub collaboration: Option<ex::collaboration::Registration>,
}
pub fn begin(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node: &NodeRun,
    call_key: &str,
    config: &serde_json::Value,
    prompt: &str,
) -> Result<Claim, String> {
    store::run_access(conn, pid, run_id)?;
    let version_hash:String=conn.query_row("SELECT v.definitionHash FROM orchestration_run r JOIN orchestration_flow_version v ON v.id=r.versionId AND v.projectId=r.projectId WHERE r.id=?1 AND r.projectId=?2",params![run_id,pid],|r|r.get(0)).map_err(|e|e.to_string())?;
    let key = format!("flow:{run_id}:{}:{call_key}", node.id);
    let digest = store::hash(format!("{version_hash}:{}:{prompt}", config));
    let batch = ex::create_batch(
        conn,
        &ex::CreateBatchInput {
            project_id: pid.into(),
            scope_kind: "story".into(),
            story_ids: vec![key.clone()],
            feature_id: None,
            baseline_hash: version_hash.clone(),
            idempotency_key: key.clone(),
            request_digest: digest.clone(),
            dependencies: vec![],
        },
    )?;
    let task = batch.tasks.first().ok_or("执行账本未创建任务")?;
    if task.status != "queued" {
        return Err("DUPLICATE_CALL：同一节点调用已经领取，不重复产生副作用".into());
    }
    let plan = ex::create_plan(
        conn,
        &ex::CreatePlanInput {
            project_id: pid.into(),
            task_id: task.id.clone(),
            phase: "implement".into(),
            plan_hash: store::hash(format!("{key}:{digest}")),
            hash_rule_version: "orchestration-v1".into(),
            requirement_hash: version_hash.clone(),
            design_hash: version_hash.clone(),
            ac_hash: version_hash,
            authorization_ref: Some(format!("orchestration-project:{pid}")),
            selected_cli: cfg_str(config, "cli", "").into(),
            model_ref: cfg_str(config, "model", "").into(),
            effort: config
                .get("effort")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string),
            permission_policy_hash: store::hash(cfg_str(config, "permission", "plan")),
            capability_manifest_hash: store::hash(config.to_string()),
        },
    )?;
    ex::authorize_plan(
        conn,
        &ex::AuthorizePlanInput {
            project_id: pid.into(),
            plan_id: plan.id.clone(),
            actor_ref: "local-user".into(),
            source: format!("orchestration_authorization:{pid}"),
            scope: format!("run:{run_id};node:{};call:{call_key}", node.node_id),
            expires_at: None,
        },
    )?;
    let checked = ex::check_plan(conn, pid, &plan.id, now_ms())?;
    if !checked.ready {
        return Err(format!("执行计划阻塞：{}", checked.blockers.join("、")));
    }
    ex::ensure_approvals_cleared(conn, pid, &plan.plan_hash, now_ms())?;
    // CR-222：节点执行不设时长上限，执行账本租约给足（约 10 年），不按 timeoutSec 到期。
    let lease = 10 * 365 * 24 * 3600 * 1000_i64;
    let claim = ex::claim_task(
        conn,
        pid,
        &task.id,
        "orchestration-m1",
        task.revision,
        lease,
        "app-process",
    )?;
    let running = ex::transition_task(
        conn,
        pid,
        &task.id,
        claim.task.revision,
        claim.task_fence,
        "running",
        None,
    )?;
    conn.execute("UPDATE orchestration_node_run SET executionTaskId=?1,executionAttemptId=?2 WHERE id=?3 AND projectId=?4",params![task.id,claim.attempt_id,node.id,pid]).map_err(|e|e.to_string())?;
    let collaboration = match super::collaboration::before_call(
        conn,
        pid,
        run_id,
        node,
        call_key,
        config,
        prompt,
        &running,
        &claim.attempt_id,
    ) {
        Ok(value) => value,
        Err(error) => {
            ex::transition_task(
                conn,
                pid,
                &running.id,
                running.revision,
                running.fencing_token,
                "failed",
                Some(&error),
            )?;
            return Err(error);
        }
    };
    store::event(
        conn,
        pid,
        None,
        Some(run_id),
        Some(&node.id),
        "execution_claimed",
        json!({"taskId":task.id,"attemptId":claim.attempt_id,"fence":claim.task_fence,"callKey":call_key,"planRevision":collaboration.as_ref().map(|r|r.binding.plan_revision)}),
    )?;
    Ok(Claim {
        task: running,
        attempt_id: claim.attempt_id,
        collaboration,
    })
}
pub fn finish(
    conn: &Connection,
    pid: &str,
    claim: &Claim,
    status: &str,
    reason: Option<&str>,
) -> Result<(), String> {
    let transaction = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let conn = &transaction;
    if let Some(registration) = &claim.collaboration {
        super::collaboration::finish_call(conn, pid, registration, status)?;
    }
    let task = if status == "succeeded" {
        ex::transition_task(
            conn,
            pid,
            &claim.task.id,
            claim.task.revision,
            claim.task.fencing_token,
            "verifying",
            None,
        )?
    } else {
        claim.task.clone()
    };
    ex::transition_task(
        conn,
        pid,
        &task.id,
        task.revision,
        task.fencing_token,
        status,
        reason,
    )?;
    transaction.commit().map_err(|e| e.to_string())
}
pub fn usage(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node_id: &str,
    call_key: &str,
    config: &serde_json::Value,
    usage: &Usage,
) -> Result<(), String> {
    conn.execute("INSERT INTO orchestration_usage(id,projectId,runId,nodeRunId,callKey,cliId,modelId,providerId,inputTokens,outputTokens,cacheTokens,cost,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13) ON CONFLICT(nodeRunId,callKey) DO NOTHING",params![crate::models::new_id("flowusage"),pid,run_id,node_id,call_key,cfg_str(config,"cli",""),cfg_str(config,"model",""),cfg_str(config,"providerId",""),usage.input_tokens.and_then(|v|i64::try_from(v).ok()),usage.output_tokens.and_then(|v|i64::try_from(v).ok()),usage.cache_tokens.and_then(|v|i64::try_from(v).ok()),usage.cost,now_ms()]).map_err(|e|e.to_string())?;
    Ok(())
}
