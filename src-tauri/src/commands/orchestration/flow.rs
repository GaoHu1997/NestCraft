use super::{cron::Cron, store, types::*};
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub fn validate(def: &FlowDefinition) -> Vec<ValidationIssue> {
    let mut out = vec![];
    let mut add = |code: &str, message: String, focus: Option<String>| {
        out.push(ValidationIssue {
            code: code.into(),
            message,
            focus,
        })
    };
    if def.schema_version != 1 {
        add("SCHEMA", "流程版本格式不受支持".into(), None);
    }
    if !matches!(def.direction.as_str(), "forward" | "reverse") {
        add("DIRECTION", "编排方向必须是正向或逆向".into(), None);
    }
    if !matches!(def.origin.as_str(), "manual" | "ai") {
        add("ORIGIN", "编排来源必须是手动或 AI 草稿".into(), None);
    }
    if def.nodes.is_empty() || def.nodes.len() > 200 || def.edges.len() > 800 {
        add("SIZE", "节点需1～200个，连线最多800条".into(), None);
    }
    let mut nodes = BTreeMap::new();
    for n in &def.nodes {
        if n.id.trim().is_empty() || nodes.insert(n.id.clone(), n).is_some() {
            add("NODE_ID", "节点编号为空或重复".into(), Some(n.id.clone()));
        }
        if !n.x.is_finite() || !n.y.is_finite() || n.title.trim().is_empty() {
            add(
                "NODE_FIELD",
                "节点标题或坐标无效".into(),
                Some(n.id.clone()),
            );
        }
        if n.uses_execution_cli() {
            for key in ["cli", "providerId", "model", "prompt"] {
                if cfg_str(&n.config, key, "").trim().is_empty() {
                    add("REQUIRED", format!("节点缺少{key}"), Some(n.id.clone()));
                }
            }
            if let Err(error) = crate::commands::chat::validate_permission(
                cfg_str(&n.config, "cli", ""),
                Some(cfg_str(&n.config, "permission", "plan")),
            ) {
                add("PERMISSION", error, Some(n.id.clone()));
            }
            if cfg_u64(&n.config, "retries", 0) > 3
                || !(1..=86400).contains(&cfg_u64(&n.config, "timeoutSec", 1800))
            {
                add("LIMIT", "重试0～3次，节点超时1～86400秒".into(), Some(n.id.clone()));
            }
        }
        match n.kind.as_str() {
            "start" => {
                let trigger = cfg_str(&n.config, "trigger", "manual");
                if !matches!(trigger, "manual" | "cron") {
                    add("TRIGGER", "触发方式无效".into(), Some(n.id.clone()));
                }
                if def.is_reverse() && trigger == "cron" {
                    add(
                        "REVERSE_CRON",
                        "逆向编排需要逐次确认源码发送，不能启用定时触发".into(),
                        Some(n.id.clone()),
                    );
                }
                if trigger == "cron" {
                    if let Err(e) = Cron::parse(cfg_str(&n.config, "cron", "")) {
                        add("CRON", e, Some(n.id.clone()));
                    }
                }
                if !matches!(cfg_str(&n.config, "catchUp", "skip"), "skip" | "once")
                    || !matches!(cfg_str(&n.config, "overlap", "skip"), "skip" | "queue")
                {
                    add("SCHEDULE", "补偿或重叠策略无效".into(), Some(n.id.clone()));
                }
                if !(1..=1440).contains(&cfg_u64(&n.config, "maxRunMinutes", 120))
                    || !(1..=100).contains(&cfg_u64(&n.config, "queueLimit", 1))
                    || !(1..=8).contains(&cfg_u64(&n.config, "parallelism", 2))
                {
                    add(
                        "LIMIT",
                        "总时长1～1440分钟、队列1～100、项目并发1～8".into(),
                        Some(n.id.clone()),
                    );
                }
            }
            "exec" | "human" => {}
            "review" => {
                for e in super::review::validate(&n.config) {
                    add("REVIEW", e, Some(n.id.clone()));
                }
            }
            "branch" => {
                if !matches!(cfg_str(&n.config, "mode", "conditional"), "conditional" | "parallel") {
                    add("BRANCH_MODE", "分流方式无效".into(), Some(n.id.clone()));
                }
                if !n.is_parallel_branch() && parse_expression(cfg_str(&n.config, "expression", "")).is_err() {
                    add(
                        "EXPRESSION",
                        "条件只支持字段 == 或 != JSON常量，例如 verdict == \"pass\"".into(),
                        Some(n.id.clone()),
                    );
                }
                if !n.is_parallel_branch() && cfg_str(&n.config, "source", "").is_empty() {
                    add("SOURCE", "请选择条件来源节点".into(), Some(n.id.clone()));
                }
            }
            "join" => {
                if !matches!(cfg_str(&n.config, "mode", "local"), "local" | "model") {
                    add("JOIN_MODE", "汇聚方式无效".into(), Some(n.id.clone()));
                }
            }
            "system" => {
                let action = cfg_str(&n.config, "action", "checkpoint");
                if !matches!(action, "checkpoint" | "source_manifest" | "input_snapshot" | "require_input"
                    | "reverse_profile" | "reverse_validate_requirements" | "reverse_validate_bundle") {
                    add("SYSTEM_ACTION", "本地动作无效".into(), Some(n.id.clone()));
                }
                if action == "source_manifest" && !def.is_reverse() {
                    add("SYSTEM_SOURCE_SCOPE", "只有逆向流程会冻结源码清单".into(), Some(n.id.clone()));
                }
            }
            "end" => {
                if !matches!(
                    cfg_str(&n.config, "status", "succeeded"),
                    "succeeded" | "failed" | "waiting_human"
                ) {
                    add("END", "结束状态无效".into(), Some(n.id.clone()));
                }
            }
            _ => add("NODE_TYPE", "不支持的节点类型".into(), Some(n.id.clone())),
        }
    }
    let starts: Vec<_> = def.nodes.iter().filter(|n| n.kind == "start").collect();
    if starts.len() != 1 {
        add("START", "需要且只能有一个开始节点".into(), None);
    }
    let mut adj: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut reverse: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut edge_ids = BTreeSet::new();
    let mut pairs = BTreeSet::new();
    for e in &def.edges {
        if !edge_ids.insert(&e.id) || e.id.is_empty() || !pairs.insert((&e.from, &e.to)) {
            add("EDGE_DUP", "连线编号或端点重复".into(), Some(e.id.clone()));
        }
        if !nodes.contains_key(&e.from) || !nodes.contains_key(&e.to) || e.from == e.to {
            add(
                "EDGE_ENDPOINT",
                "连线端点不存在或连接自身".into(),
                Some(e.id.clone()),
            );
            continue;
        }
        adj.entry(e.from.clone()).or_default().push(e.to.clone());
        reverse
            .entry(e.to.clone())
            .or_default()
            .push(e.from.clone());
    }
    let mut indegree: BTreeMap<String, usize> = nodes
        .keys()
        .map(|k| (k.clone(), reverse.get(k).map_or(0, Vec::len)))
        .collect();
    let mut queue: VecDeque<String> = indegree
        .iter()
        .filter(|(_, d)| **d == 0)
        .map(|(k, _)| k.clone())
        .collect();
    let mut sorted = vec![];
    while let Some(k) = queue.pop_front() {
        sorted.push(k.clone());
        for next in adj.get(&k).into_iter().flatten() {
            let d = indegree.get_mut(next).unwrap();
            *d -= 1;
            if *d == 0 {
                queue.push_back(next.clone());
            }
        }
    }
    if sorted.len() != nodes.len() {
        for (k, d) in &indegree {
            if *d > 0 {
                add("CYCLE", "流程有环，不能保存".into(), Some(k.clone()));
            }
        }
    }
    let reachable = |seed: Vec<String>, links: &BTreeMap<String, Vec<String>>| {
        let mut seen = BTreeSet::new();
        let mut todo = seed;
        while let Some(k) = todo.pop() {
            if seen.insert(k.clone()) {
                todo.extend(links.get(&k).into_iter().flatten().cloned());
            }
        }
        seen
    };
    let from_start = reachable(starts.iter().map(|n| n.id.clone()).collect(), &adj);
    let to_end = reachable(
        def.nodes
            .iter()
            .filter(|n| n.kind == "end")
            .map(|n| n.id.clone())
            .collect(),
        &reverse,
    );
    for n in &def.nodes {
        if !from_start.contains(&n.id) || !to_end.contains(&n.id) {
            add(
                "UNREACHABLE",
                "节点必须从开始可达并能到达结束".into(),
                Some(n.id.clone()),
            );
        }
        let incoming = reverse.get(&n.id).map_or(0, Vec::len);
        let outgoing = adj.get(&n.id).map_or(0, Vec::len);
        if n.kind == "start" && incoming != 0 {
            add(
                "START_EDGE",
                "开始节点不能有入边".into(),
                Some(n.id.clone()),
            );
        }
        if n.kind == "end" && outgoing != 0 {
            add("END_EDGE", "结束节点不能有出边".into(), Some(n.id.clone()));
        }
        if n.kind == "join" && incoming < 2 {
            add("JOIN", "汇聚至少需要两个上游".into(), Some(n.id.clone()));
        }
        if n.kind == "branch" {
            let conditions: Vec<_> = def
                .edges
                .iter()
                .filter(|e| e.from == n.id)
                .map(|e| e.condition.as_deref().unwrap_or(""))
                .collect();
            if n.is_parallel_branch() {
                if !(2..=6).contains(&outgoing) || conditions.iter().any(|condition| !condition.is_empty()) {
                    add("PARALLEL_BRANCH", "并行分支需要2～6条无布尔条件的出边".into(), Some(n.id.clone()));
                }
                continue;
            }
            if outgoing != 2 || !conditions.contains(&"true") || !conditions.contains(&"false") {
                add(
                    "BRANCH",
                    "分支必须各有一条true和false出边".into(),
                    Some(n.id.clone()),
                );
            }
            let source = cfg_str(&n.config, "source", "");
            if !reachable(vec![n.id.clone()], &reverse).contains(source) || source == n.id {
                add(
                    "SOURCE",
                    "条件来源必须是本分支的上游节点".into(),
                    Some(n.id.clone()),
                );
            }
        }
    }
    out.extend(super::reverse_default::validate_definition(def));
    out
}
pub fn parse_expression(text: &str) -> Result<(String, bool, Value), String> {
    let (field, eq, value) = if let Some((a, b)) = text.split_once("==") {
        (a, true, b)
    } else if let Some((a, b)) = text.split_once("!=") {
        (a, false, b)
    } else {
        return Err("表达式需==或!=".into());
    };
    let field = field.trim();
    if field.is_empty()
        || !field
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
        || field.split('.').any(|s| s.is_empty())
    {
        return Err("字段路径无效".into());
    }
    let value: Value = serde_json::from_str(value.trim()).map_err(|_| "比较值必须是JSON常量")?;
    if value.is_array() || value.is_object() {
        return Err("只支持字符串、数字、布尔或null常量".into());
    }
    Ok((field.to_string(), eq, value))
}
pub fn evaluate(text: &str, output: &Value) -> Result<bool, String> {
    let (field, eq, wanted) = parse_expression(text)?;
    let mut actual = output;
    for key in field.split('.') {
        actual = actual
            .get(key)
            .ok_or_else(|| format!("条件来源缺少字段{field}"))?;
    }
    Ok((actual == &wanted) == eq)
}
pub fn save(conn: &Connection, input: &SaveFlowInput) -> Result<FlowDetail, String> {
    store::project(conn, &input.project_id, Some(&input.scope))?;
    if input.name.trim().is_empty() || input.name.chars().count() > 100 {
        return Err("名称需1～100字".into());
    }
    let issues = validate(&input.definition);
    if !issues.is_empty() {
        return Err(serde_json::to_string(&issues).unwrap());
    }
    let definition = serde_json::to_string(&input.definition).map_err(|e| e.to_string())?;
    let now = now_ms();
    let id = if let Some(id) = &input.id {
        let changed=conn.execute("UPDATE orchestration_flow SET name=?1,description=?2,draftJson=?3,draftRevision=draftRevision+1,updatedAt=?4 WHERE id=?5 AND projectId=?6 AND scope=?7 AND draftRevision=?8",params![input.name.trim(),input.description,definition,now,id,input.project_id,input.scope,input.revision]).map_err(|e|e.to_string())?;
        if changed != 1 {
            return Err("REVISION_CONFLICT：草稿已更新或不属于本项目，请重新载入".into());
        }
        id.clone()
    } else {
        if input.revision != 0 {
            return Err("新建流程revision必须为0".into());
        }
        let id = new_id("flow");
        conn.execute("INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,1,?6,?7,?7)",params![id,input.project_id,input.scope,input.name.trim(),input.description,definition,now]).map_err(|e|e.to_string())?;
        id
    };
    get(conn, &input.project_id, &id)
}
pub fn get(conn: &Connection, pid: &str, id: &str) -> Result<FlowDetail, String> {
    store::project(conn, pid, None)?;
    let mut detail=conn.query_row("SELECT f.id,f.projectId,f.scope,f.name,f.description,f.draftRevision,f.enabled,f.publishedVersionId,v.versionNo,f.updatedAt,f.draftJson,v.definitionJson FROM orchestration_flow f LEFT JOIN orchestration_flow_version v ON v.id=f.publishedVersionId AND v.projectId=f.projectId WHERE f.id=?1 AND f.projectId=?2",params![id,pid],|r|{
        let draft:String=r.get(10)?;let published:Option<String>=r.get(11)?;
        Ok((FlowSummary{id:r.get(0)?,project_id:r.get(1)?,scope:r.get(2)?,name:r.get(3)?,description:r.get(4)?,revision:r.get(5)?,enabled:r.get(6)?,published_version_id:r.get(7)?,version_no:r.get(8)?,updated_at:r.get(9)?,trigger:String::new(),cron:None,next_runs:vec![],last_status:None,last_started_at:None,direction:String::new()},draft,published))
    }).map_err(|_|"流程不存在或不属于本项目".to_string()).and_then(|(mut summary,draft,published)|{
        let draft_plan_hash=store::hash(&draft);
        let published_plan_hash=published.as_ref().map(|v|store::hash(v));
        let definition:FlowDefinition=serde_json::from_str(&draft).map_err(|e|format!("草稿损坏：{e}"))?;
        let published_definition=published.map(|v|serde_json::from_str(&v)).transpose().map_err(|e|e.to_string())?;
        summary.direction=published_definition.as_ref().unwrap_or(&definition).direction().to_string();
        Ok(FlowDetail{summary,definition,published_definition,draft_plan_hash,published_plan_hash})
    })?;
    let config = start_config(
        detail
            .published_definition
            .as_ref()
            .unwrap_or(&detail.definition),
    );
    detail.summary.trigger = cfg_str(&config, "trigger", "manual").into();
    if detail.summary.trigger == "cron" {
        let text = cfg_str(&config, "cron", "");
        detail.summary.cron = Some(text.into());
        detail.summary.next_runs = Cron::parse(text)?.next(now_ms(), 5)?;
    }
    let last:Option<(String,Option<i64>)>=conn.query_row("SELECT status,startedAt FROM orchestration_run WHERE projectId=?1 AND flowId=?2 ORDER BY createdAt DESC LIMIT 1",params![pid,id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((s, t)) = last {
        detail.summary.last_status = Some(s);
        detail.summary.last_started_at = t;
    }
    Ok(detail)
}
pub fn list(conn: &Connection, pid: &str, scope: &str) -> Result<Vec<FlowSummary>, String> {
    store::project(conn, pid, Some(scope))?;
    let mut q=conn.prepare("SELECT id FROM orchestration_flow WHERE projectId=?1 AND scope=?2 ORDER BY updatedAt DESC,id").map_err(|e|e.to_string())?;
    let ids = q
        .query_map(params![pid, scope], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    ids.iter()
        .map(|id| get(conn, pid, id).map(|d| d.summary))
        .collect()
}
pub fn publish(
    conn: &Connection,
    pid: &str,
    id: &str,
    revision: i64,
) -> Result<FlowDetail, String> {
    let draft = get(conn, pid, id)?;
    if revision != draft.summary.revision {
        return Err("REVISION_CONFLICT：发布的草稿已变化".into());
    }
    let issues = validate(&draft.definition);
    if !issues.is_empty() {
        return Err(serde_json::to_string(&issues).unwrap());
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let version = new_id("flowver");
    let now = now_ms();
    let data = serde_json::to_string(&draft.definition).map_err(|e| e.to_string())?;
    let next: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(versionNo),0)+1 FROM orchestration_flow_version WHERE flowId=?1",
            [id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO orchestration_flow_version(id,projectId,flowId,versionNo,definitionJson,definitionHash,publishedAt,publishedBy) VALUES(?1,?2,?3,?4,?5,?6,?7,'local-user')",params![version,pid,id,next,data,store::hash(&data),now]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE orchestration_flow SET publishedVersionId=?1,enabled=0,nextPlannedAt=NULL,updatedAt=?2 WHERE id=?3 AND projectId=?4 AND draftRevision=?5",params![version,now,id,pid,revision]).map_err(|e|e.to_string())?;
    store::event(
        &tx,
        pid,
        Some(id),
        None,
        None,
        "flow_published",
        json!({"versionId":version,"revision":revision,"versionNo":next}),
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    get(conn, pid, id)
}
