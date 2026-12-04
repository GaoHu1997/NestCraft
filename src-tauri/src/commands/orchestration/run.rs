use super::{engine, files, flow, store, types::*};
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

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
pub(crate) fn create_inner(
    conn: &Connection,
    pid: &str,
    flow_id: &str,
    trigger: &str,
    planned: Option<i64>,
    snapshots: Value,
) -> Result<String, String> {
    store::authorized(conn, pid)?;
    let flow = flow::get(conn, pid, flow_id)?;
    let version = flow
        .summary
        .published_version_id
        .as_ref()
        .ok_or("请先发布流程再运行")?;
    let def = flow.published_definition.as_ref().ok_or("已发布版本缺失")?;
    if !matches!(trigger, "manual" | "cron" | "catchup") {
        return Err("触发来源无效".into());
    }
    if def.is_reverse() && trigger != "manual" {
        return Err("REVERSE_MANUAL_ONLY：逆向编排需要逐次确认源码发送，不能由定时或补跑创建".into());
    }
    if let Some(t) = planned {
        if let Some(id)=conn.query_row("SELECT id FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND plannedAt=?3",params![pid,flow_id,t],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())? {return Ok(id);}
    }
    let config = start_config(def);
    let now = now_ms();
    let active:i64=conn.query_row("SELECT COUNT(*) FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND status IN ('running','waiting_human','stopping')",params![pid,flow_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    let queued:i64=conn.query_row("SELECT COUNT(*) FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND status='queued'",params![pid,flow_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if active > 0 || queued > 0 {
        if cfg_str(&config, "overlap", "skip") == "skip"
            || queued >= cfg_u64(&config, "queueLimit", 1) as i64
        {
            store::event(
                conn,
                pid,
                Some(flow_id),
                None,
                None,
                "run_dropped",
                json!({"trigger":trigger,"plannedAt":planned,"reason":if cfg_str(&config,"overlap","skip")=="skip"{"运行中跳过本次"}else{"排队上限已满"}}),
            )?;
            return Err("RUN_DROPPED：运行中或队列已满，本次已丢弃并留痕".into());
        }
    }
    let id = new_id("flowrun");
    let status = if active > 0 || queued > 0 {
        "queued"
    } else {
        "running"
    };
    let edge_states: serde_json::Map<_, _> = def
        .edges
        .iter()
        .map(|e| (e.id.clone(), json!("pending")))
        .collect();
    conn.execute("INSERT INTO orchestration_run(id,projectId,flowId,versionId,trigger,plannedAt,startedAt,status,edgesJson,inputSnapshotsJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11)",params![id,pid,flow_id,version,trigger,planned,if status=="running"{Some(now)}else{None},status,Value::Object(edge_states).to_string(),snapshots.to_string(),now]).map_err(|e|e.to_string())?;
    for n in &def.nodes {
        insert_node(conn, pid, &id, n, 1)?;
    }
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
pub(crate) fn insert_node(
    conn: &Connection,
    pid: &str,
    run_id: &str,
    node: &FlowNode,
    attempt: i64,
) -> Result<(), String> {
    let now = now_ms();
    conn.execute("INSERT INTO orchestration_node_run(id,projectId,runId,nodeId,type,status,attempt,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,'pending',?6,?7,?7)",params![new_id("flownode"),pid,run_id,node.id,node.kind,attempt,now]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn get(conn: &Connection, pid: &str, id: &str) -> Result<RunDetail, String> {
    store::project(conn, pid, None)?;
    let (summary,definition,edges):(RunSummary,String,String)=conn.query_row("SELECT r.id,r.projectId,r.flowId,f.name,r.versionId,v.versionNo,r.trigger,r.status,r.plannedAt,r.startedAt,r.endedAt,r.createdAt,r.reason,v.definitionJson,r.edgesJson FROM orchestration_run r JOIN orchestration_flow f ON f.id=r.flowId AND f.projectId=r.projectId JOIN orchestration_flow_version v ON v.id=r.versionId AND v.projectId=r.projectId WHERE r.projectId=?1 AND r.id=?2",params![pid,id],|r|Ok((RunSummary{id:r.get(0)?,project_id:r.get(1)?,flow_id:r.get(2)?,name:r.get(3)?,version_id:r.get(4)?,version_no:r.get(5)?,trigger:r.get(6)?,status:r.get(7)?,planned_at:r.get(8)?,started_at:r.get(9)?,ended_at:r.get(10)?,created_at:r.get(11)?,reason:r.get(12)?,completed:0,total:0,tokens:None,cost:None},r.get(13)?,r.get(14)?))).map_err(|_|"运行不存在或不属于本项目".to_string())?;
    let definition: FlowDefinition =
        serde_json::from_str(&definition).map_err(|e| e.to_string())?;
    let mut q=conn.prepare("SELECT id,nodeId,type,status,attempt,reason,failureClass,startedAt,endedAt,executionTaskId,executionAttemptId,outputText,inputText,consumedJson,usageJson,artifactJson FROM orchestration_node_run WHERE projectId=?1 AND runId=?2 ORDER BY attempt,nodeId").map_err(|e|e.to_string())?;
    let rows = q
        .query_map(params![pid, id], |r| {
            let nid: String = r.get(1)?;
            let spec = definition.nodes.iter().find(|n| n.id == nid);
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
    let mut latest = std::collections::BTreeMap::new();
    for n in &rows {
        latest.insert(n.node_id.clone(), n.id.clone());
    }
    let mut nodes = vec![];
    let mut history = vec![];
    for mut n in rows {
        if n.kind == "review" {
            n.review = super::review::get(conn, pid, &n.id)?
                .map(|r| serde_json::to_value(r).unwrap_or(Value::Null));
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
    let mut events_q=conn.prepare("SELECT seq,eventType,payloadJson,createdAt FROM orchestration_event WHERE projectId=?1 AND runId=?2 ORDER BY seq DESC LIMIT 300").map_err(|e|e.to_string())?;
    let mut events=events_q.query_map(params![pid,id],|r|{let p:String=r.get(2)?;Ok(json!({"seq":r.get::<_,i64>(0)?,"type":r.get::<_,String>(1)?,"payload":serde_json::from_str::<Value>(&p).unwrap_or(Value::Null),"createdAt":r.get::<_,i64>(3)?}))}).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    events.reverse();
    Ok(RunDetail {
        summary,
        definition,
        nodes,
        history,
        events,
        edges: serde_json::from_str(&edges).map_err(|e| e.to_string())?,
    })
}
pub fn list(
    conn: &Connection,
    pid: &str,
    flow_id: Option<&str>,
    status: Option<&str>,
    limit: usize,
) -> Result<Vec<RunSummary>, String> {
    store::project(conn, pid, None)?;
    let mut q=conn.prepare("SELECT id FROM orchestration_run WHERE projectId=?1 AND (?2 IS NULL OR flowId=?2) AND (?3 IS NULL OR status=?3) ORDER BY createdAt DESC LIMIT ?4").map_err(|e|e.to_string())?;
    let ids = q
        .query_map(params![pid, flow_id, status, limit.min(100) as i64], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    ids.iter()
        .map(|id| get(conn, pid, id).map(|r| r.summary))
        .collect()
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
    let snapshots = if detail.definition.nodes.iter().any(|node| node.kind == "system") {
        input_snapshots(conn, &detail)?
    } else {
        Value::Null
    };
    for _ in 0..=detail.definition.nodes.len() {
        let moves = engine::advance(&detail.definition, &detail.nodes, &snapshots);
        if moves.is_empty() {
            break;
        }
        for m in moves {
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
    }
    let edges = serde_json::to_string(&engine::edge_states(&detail.definition, &detail.nodes))
        .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE orchestration_run SET edgesJson=?1,updatedAt=?2 WHERE id=?3 AND projectId=?4",
        params![edges, now_ms(), id, pid],
    )
    .map_err(|e| e.to_string())?;
    if let Some(status) = engine::outcome(&detail.nodes) {
        set_status(conn, pid, id, status, None)?;
    }
    get(conn, pid, id)
}
pub fn set_status(
    conn: &Connection,
    pid: &str,
    id: &str,
    status: &str,
    reason: Option<&str>,
) -> Result<(), String> {
    let prev: String = conn
        .query_row(
            "SELECT status FROM orchestration_run WHERE projectId=?1 AND id=?2",
            params![pid, id],
            |r| r.get(0),
        )
        .map_err(|_| "运行不存在")?;
    if prev == status {
        return Ok(());
    }
    let end = matches!(status, "succeeded" | "failed" | "cancelled");
    conn.execute("UPDATE orchestration_run SET status=?1,reason=?2,startedAt=CASE WHEN ?1='running' THEN COALESCE(startedAt,?3) ELSE startedAt END,endedAt=?4,updatedAt=?3 WHERE projectId=?5 AND id=?6",params![status,reason,now_ms(),if end{Some(now_ms())}else{None},pid,id]).map_err(|e|e.to_string())?;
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
        "succeeded" | "failed" | "cancelled" | "waiting_human"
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
        "succeeded" | "failed" | "cancelled"
    ) {
        return Ok(detail);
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
    store::authorized(&tx, pid)?;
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
        if node.kind == "end" { "end_human_decided" } else { "human_gate_decided" },
        decision,
    )?;
    set_status(&tx, pid, run_id, "running", Some("人工结束确认已记录"))?;
    let result = advance(&tx, pid, run_id)?;
    // IPC可直接完成运行，下一次tick不会再查询终态运行；此处保存待提示事实。
    if matches!(result.summary.status.as_str(), "succeeded" | "failed") {
        notification_available(&tx, pid, run_id, &result.summary.status)?;
    }
    let result = get(&tx, pid, run_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
pub fn retry(
    conn: &Connection,
    pid: &str,
    id: &str,
    node_id: &str,
    mode: &str,
) -> Result<String, String> {
    store::authorized(conn, pid)?;
    let detail = get(conn, pid, id)?;
    if matches!(
        detail.summary.status.as_str(),
        "running" | "stopping" | "queued"
    ) {
        return Err("请等运行停止后再重跑".into());
    }
    if mode == "rerun" {
        return Err("整体重跑必须在锁外重新固定当前发布版本的全部文件，请使用运行重跑命令".into());
    }
    if !matches!(mode, "retry" | "resume") {
        return Err("重跑模式无效".into());
    }
    let target = detail
        .nodes
        .iter()
        .find(|n| n.node_id == node_id)
        .ok_or("节点不存在")?;
    if !matches!(target.status.as_str(), "failed" | "blocked" | "cancelled")
        && !(mode == "resume" && target.status == "succeeded")
    {
        return Err("只能重跑失败、阻塞或取消节点；已成功节点可从此继续".into());
    }
    let mut reset = std::collections::BTreeSet::from([node_id.to_string()]);
    let mut todo = vec![node_id.to_string()];
    if mode == "resume" || matches!(target.kind.as_str(), "branch" | "join") {
        while let Some(n) = todo.pop() {
            for e in detail.definition.edges.iter().filter(|e| e.from == n) {
                if reset.insert(e.to.clone()) {
                    todo.push(e.to.clone());
                }
            }
        }
    }
    if mode == "resume" && target.status == "succeeded" {
        reset.remove(node_id);
    }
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
    tx.execute("UPDATE orchestration_run SET status='running',reason=NULL,endedAt=NULL,updatedAt=?1 WHERE projectId=?2 AND id=?3",params![now_ms(),pid,id]).map_err(|e|e.to_string())?;
    store::event(
        &tx,
        pid,
        None,
        Some(id),
        None,
        "run_retried",
        json!({"nodeId":node_id,"mode":mode,"invalidatedDescendants":reset}),
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id.into())
}
fn input_snapshots(conn: &Connection, detail: &RunDetail) -> Result<Value, String> {
    let snapshots: String = conn.query_row(
        "SELECT inputSnapshotsJson FROM orchestration_run WHERE projectId=?1 AND id=?2",
        params![detail.summary.project_id, detail.summary.id],
        |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    serde_json::from_str(&snapshots).map_err(|error| error.to_string())
}

pub struct NodeInput {
    label: String,
    text: String,
    record: Value,
    handoff: Option<Value>,
}

pub fn node_sources(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
) -> Result<Vec<NodeInput>, String> {
    let mut inputs = vec![];
    let edges = engine::edge_states(&detail.definition, &detail.nodes);
    let mut pending = vec![node.node_id.clone()];
    let mut seen = std::collections::BTreeSet::new();
    while let Some(target) = pending.pop() {
        for edge in detail
            .definition
            .edges
            .iter()
            .filter(|e| e.to == target && edges.get(&e.id).is_some_and(|s| s == "active"))
        {
            if !seen.insert(edge.from.clone()) {
                continue;
            }
            if let Some(n) = detail.nodes.iter().find(|n| n.node_id == edge.from) {
                let model_join = n.kind == "join" && cfg_str(&n.config, "mode", "local") == "model";
                if !model_join && matches!(n.kind.as_str(), "join" | "branch" | "start" | "human" | "system") {
                    pending.push(n.node_id.clone());
                }
                if model_join || matches!(n.kind.as_str(), "exec" | "review" | "human" | "system") {
                    if let Some(output) = &n.output {
                        inputs.push(NodeInput {
                            label: format!("上游 {}（尝试{}）", n.title, n.attempt),
                            text: output.clone(),
                            record: json!({"nodeId":n.node_id,"nodeRunId":n.id,"attempt":n.attempt,"hash":store::hash(output)}),
                            handoff: n.artifact.as_ref().and_then(|item| item.get("handoff")).cloned(),
                        });
                    }
                }
            }
        }
    }
    let mut snapshots = input_snapshots(conn, detail)?;
    if let Some(list) = snapshots.get_mut(&node.node_id).and_then(Value::as_array_mut) {
        for item in list {
            let record = item.as_object_mut().ok_or("config_missing：固定输入快照无效")?;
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
    Ok(inputs)
}

pub fn review_input(inputs: &[NodeInput]) -> Result<(String, Value), String> {
    let text = inputs.iter().map(|input| format!("{}：\n{}", input.label, input.text)).collect::<Vec<_>>().join("\n\n");
    if text.len() > 512 * 1024 {
        return Err("隔离评审的固定输入超出512KiB，请缩小评审范围".into());
    }
    Ok((text, json!(inputs.iter().map(|input| &input.record).collect::<Vec<_>>())))
}

pub fn referenced_input(
    root: &std::path::Path,
    run_id: &str,
    inputs: Vec<NodeInput>,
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
        references.push(json!({"label":input.label,"path":handoff.path}));
        input.record["handoff"] = json!(handoff);
        consumed.push(input.record);
    }
    let text = if references.is_empty() { String::new() } else { serde_json::to_string_pretty(&references).map_err(|error| error.to_string())? };
    Ok((text, json!(consumed)))
}

#[cfg(test)]
pub fn node_input(conn: &Connection, detail: &RunDetail, node: &NodeRun) -> Result<(String, Value), String> {
    review_input(&node_sources(conn, detail, node)?)
}
