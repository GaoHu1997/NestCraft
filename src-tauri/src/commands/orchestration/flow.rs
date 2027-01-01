use super::{cron::Cron, store, types::*};
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
#[path = "designer_routes.rs"]
mod designer_routes;
pub(crate) use designer_routes::{
    select_edge_condition, select_edge_condition_at, uses_edge_conditions, validate_edge_conditions,
};

pub(super) fn result_action_blocker(config: &Value) -> Option<&'static str> {
    match config.get("resultAction").and_then(Value::as_str) {
        // CR-136 默认逆向已接入宿主登记（需求与四类资料均由宿主写入并回读）。
        None | Some("register-requirements" | "write-design-documents") => None,
        Some(_) => Some("不支持此结果登记动作。"),
    }
}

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
    if let Err(error) = super::collaboration::contract(def) {
        add(
            "COLLABORATION_CONFIG",
            error,
            def.nodes
                .iter()
                .find(|n| n.kind == "start")
                .map(|n| n.id.clone()),
        );
    }
    if def.reverse_template_version() == Some(9)
        && (!def.uses_reverse_quality_contract()
            || start_config(def)["reverseTransport"] != "frozen-facts-v1")
    {
        add(
            "REVERSE_QUALITY_CONTRACT",
            "reverse@9必须使用动作质量合同及冻结事实传输".into(),
            Some("start".into()),
        );
    }
    if !matches!(def.direction.as_str(), "forward" | "reverse") {
        add("DIRECTION", "编排方向必须是正向或逆向".into(), None);
    }
    if !matches!(def.origin.as_str(), "manual" | "ai") {
        add("ORIGIN", "编排来源必须是手动或 AI 草稿".into(), None);
    }
    if def.nodes.is_empty() {
        add("SIZE", "流程至少需要开始与结束节点".into(), None);
    }
    let mut nodes = BTreeMap::new();
    let read_only_assessment = def
        .nodes
        .iter()
        .find(|node| node.kind == "start")
        .is_some_and(|node| cfg_str(&node.config, "templateRef", "") == "refactor-assessment");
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
        if let Some(reason) = result_action_blocker(&n.config) {
            add("RESULT_NOT_CONNECTED", reason.into(), Some(n.id.clone()));
        }
        if n.uses_execution_cli() {
            for key in ["cli", "providerId", "model", "prompt"] {
                if cfg_str(&n.config, key, "").trim().is_empty() {
                    add("REQUIRED", format!("节点缺少{key}"), Some(n.id.clone()));
                }
            }
            if let Err(error) = crate::commands::chat::validate_permission(
                cfg_str(&n.config, "cli", ""),
                super::executors::permission(&n.config),
            ) {
                add("PERMISSION", error, Some(n.id.clone()));
            }
            if cfg_u64(&n.config, "retries", 0) > 3
                || !(1..=86400).contains(&cfg_u64(&n.config, "timeoutSec", 1800))
            {
                add(
                    "LIMIT",
                    "重试0～3次，节点超时1～86400秒".into(),
                    Some(n.id.clone()),
                );
            }
        }
        if read_only_assessment && matches!(n.kind.as_str(), "exec" | "review") {
            let mut block = |reason: String| add("REFACTOR_READ_ONLY", reason, Some(n.id.clone()));
            if cfg_str(&n.config, "sourceScope", "") != "project-source" {
                block("重构前分析必须在冻结源码范围内执行".into());
            }
            if n.config.get("outputDraft").and_then(Value::as_bool) == Some(true) {
                block("重构前分析不得写入项目草稿".into());
            }
            let terminal_configured = n
                .config
                .get("selectedInstallationId")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.trim().is_empty())
                || n.config
                    .get("trustedPrograms")
                    .and_then(Value::as_array)
                    .is_some_and(|items| !items.is_empty());
            if terminal_configured {
                block("重构前分析不得配置终端或构建程序".into());
            }
            if n.kind == "exec" && cfg_str(&n.config, "permission", "") != "plan" {
                block("重构前分析的执行节点只能使用规划模式（只读）".into());
            }
            if n.kind == "review" {
                let members = n
                    .config
                    .get("members")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for member in members {
                    if member.get("permission").and_then(Value::as_str) != Some("plan") {
                        block("重构前分析的评审成员只能使用规划模式（只读）".into());
                        break;
                    }
                }
            }
        }
        match n.kind.as_str() {
            "start" => {
                let trigger = cfg_str(&n.config, "trigger", "manual");
                if !matches!(trigger, "manual" | "cron") {
                    add("TRIGGER", "触发方式无效".into(), Some(n.id.clone()));
                }
                if trigger == "cron" {
                    if let Err(e) = Cron::parse(cfg_str(&n.config, "cron", "")) {
                        add("CRON", e, Some(n.id.clone()));
                    }
                    if let Err(e) =
                        super::cron::validate_timezone(cfg_str(&n.config, "timezone", ""))
                    {
                        add("TIMEZONE", e, Some(n.id.clone()));
                    }
                }
                if !matches!(cfg_str(&n.config, "catchUp", "skip"), "skip" | "once")
                    || !matches!(cfg_str(&n.config, "overlap", "skip"), "skip" | "queue")
                {
                    add("SCHEDULE", "补偿或重叠策略无效".into(), Some(n.id.clone()));
                }
                // CR-222：运行与节点均不设时长上限；旧定义里的 maxRunMinutes 保留但不再校验、不再生效。
                if !(1..=100).contains(&cfg_u64(&n.config, "queueLimit", 1))
                    || !(1..=8).contains(&cfg_u64(&n.config, "parallelism", 2))
                {
                    add(
                        "LIMIT",
                        "队列1～100、项目并发1～8".into(),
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
                if !matches!(
                    cfg_str(&n.config, "mode", "conditional"),
                    "conditional" | "parallel"
                ) {
                    add("BRANCH_MODE", "分流方式无效".into(), Some(n.id.clone()));
                }
                if !n.is_parallel_branch()
                    && !uses_edge_conditions(def, n)
                    && parse_expression(cfg_str(&n.config, "expression", "")).is_err()
                {
                    add(
                        "EXPRESSION",
                        "条件只支持字段 == 或 != JSON常量，例如 verdict == \"pass\"".into(),
                        Some(n.id.clone()),
                    );
                }
                if let Some(policy) = n.config.get("onReturnLimit") {
                    if !matches!(policy.as_str(), Some("stop" | "continue")) {
                        add(
                            "RETURN_POLICY",
                            "次数耗尽策略只支持stop或continue".into(),
                            Some(n.id.clone()),
                        );
                    }
                }
                if let Some(targets) = n.config.get("reworkTargets") {
                    let valid = targets.as_array().is_some_and(|targets| {
                        let mut seen = BTreeSet::new();
                        targets.iter().all(|target| {
                            target.as_str().is_some_and(|target| {
                                seen.insert(target)
                                    && def.edges.iter().any(|edge| {
                                        edge.from == n.id
                                            && edge.is_return()
                                            && return_target_allowed(def, n, edge, target)
                                    })
                            })
                        })
                    });
                    if !valid {
                        add("RETURN_TARGETS", "责任节点白名单必须是本阶段退回入口之后、评审之前的上游执行节点，且不能重复".into(), Some(n.id.clone()));
                    }
                }
                if !n.is_parallel_branch()
                    && !uses_edge_conditions(def, n)
                    && cfg_str(&n.config, "source", "").is_empty()
                {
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
                if !matches!(
                    action,
                    "checkpoint"
                        | "source_manifest"
                        | "input_snapshot"
                        | "require_input"
                        | "reverse_profile"
                        | "reverse_validate_requirements"
                        | "reverse_validate_bundle"
                ) {
                    add("SYSTEM_ACTION", "本地动作无效".into(), Some(n.id.clone()));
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
        if e.is_return() {
            let source = nodes[&e.from];
            let typed = e
                .condition
                .as_deref()
                .is_some_and(|text| text.trim_start().starts_with('{'))
                && uses_edge_conditions(def, source);
            if source.kind != "branch"
                || source.is_parallel_branch()
                || (e.condition.as_deref() != Some("false") && !typed)
            {
                add(
                    "RETURN_SOURCE",
                    "退回线必须来自判断节点的不通过出口".into(),
                    Some(e.id.clone()),
                );
            }
            if matches!(nodes[&e.to].kind.as_str(), "start" | "end" | "human") {
                add(
                    "RETURN_TARGET",
                    "退回目标必须是上游执行、评审或汇聚节点".into(),
                    Some(e.id.clone()),
                );
            }
            continue;
        }
        if !matches!(e.kind.as_deref(), None | Some("normal")) {
            add("EDGE_KIND", "未知连线类型".into(), Some(e.id.clone()));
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
                if !(2..=6).contains(&outgoing)
                    || conditions.iter().any(|condition| !condition.is_empty())
                {
                    add(
                        "PARALLEL_BRANCH",
                        "并行分支需要2～6条无布尔条件的出边".into(),
                        Some(n.id.clone()),
                    );
                }
                continue;
            }
            if uses_edge_conditions(def, n) {
                for (focus, message) in validate_edge_conditions(def, n) {
                    add("EDGE_CONDITION", message, Some(focus));
                }
                let source = cfg_str(&n.config, "source", "");
                for edge in def
                    .edges
                    .iter()
                    .filter(|edge| edge.from == n.id && edge.is_return())
                {
                    if !reachable(vec![n.id.clone()], &reverse).contains(&edge.to) {
                        add(
                            "RETURN_TARGET",
                            "退回目标必须在当前判断的上游".into(),
                            Some(edge.id.clone()),
                        );
                    }
                    if nodes.get(source).is_none_or(|source| {
                        source.kind != "review"
                            && !super::refactor_report::supplement_branch(def, n, source, edge)
                    }) {
                        add(
                            "RETURN_REVIEW",
                            "退回判断必须使用上游评审或宿主评分结论".into(),
                            Some(n.id.clone()),
                        );
                    } else if !reachable(vec![edge.to.clone()], &adj).contains(source) {
                        add(
                            "RETURN_REVIEW_SCOPE",
                            "退回目标必须能够重新执行本次判断所用的判断来源".into(),
                            Some(edge.id.clone()),
                        );
                    }
                    if n.config
                        .get("maxReturns")
                        .is_some_and(|value| value.as_u64().is_none())
                    {
                        add(
                            "RETURN_LIMIT",
                            "返工次数必须为非负整数".into(),
                            Some(n.id.clone()),
                        );
                    }
                }
                continue;
            }
            if conditions.len() != 2
                || !conditions.contains(&"true")
                || !conditions.contains(&"false")
            {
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
            for edge in def
                .edges
                .iter()
                .filter(|edge| edge.from == n.id && edge.is_return())
            {
                if !reachable(vec![n.id.clone()], &reverse).contains(&edge.to) {
                    add(
                        "RETURN_TARGET",
                        "退回目标必须在当前判断的上游".into(),
                        Some(edge.id.clone()),
                    );
                }
                if nodes.get(source).is_none_or(|source| {
                    source.kind != "review"
                        && !super::refactor_report::supplement_branch(def, n, source, edge)
                }) {
                    add(
                        "RETURN_REVIEW",
                        "退回判断必须使用上游评审结论".into(),
                        Some(n.id.clone()),
                    );
                } else if !reachable(vec![edge.to.clone()], &adj).contains(source) {
                    add(
                        "RETURN_REVIEW_SCOPE",
                        "退回目标必须能够重新执行本次判断所用的评审，不能复用上一轮结论".into(),
                        Some(edge.id.clone()),
                    );
                }
                if n.config
                    .get("maxReturns")
                    .is_some_and(|value| value.as_u64().is_none())
                {
                    add(
                        "RETURN_LIMIT",
                        "返工次数必须为非负整数".into(),
                        Some(n.id.clone()),
                    );
                }
            }
        }
    }
    out.extend(super::reverse_default::validate_definition(def));
    out.extend(super::designer_io::validate(def));
    out
}
/// 责任节点必须位于同一返回入口与本次评审之间；配置白名单不能授予跨阶段入口。
pub(super) fn return_target_allowed(
    def: &FlowDefinition,
    branch: &FlowNode,
    edge: &FlowEdge,
    target: &str,
) -> bool {
    let source = cfg_str(&branch.config, "source", "");
    edge.is_return()
        && edge.from == branch.id
        && def
            .nodes
            .iter()
            .any(|node| node.id == target && node.kind == "exec")
        && def
            .nodes
            .iter()
            .any(|node| node.id == source && node.kind == "review")
        && normal_reachable(def, &edge.to, target)
        && normal_reachable(def, target, source)
}

pub(super) fn normal_reachable(def: &FlowDefinition, from: &str, to: &str) -> bool {
    let mut seen = BTreeSet::new();
    let mut pending = vec![from.to_string()];
    while let Some(id) = pending.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        if id == to {
            return true;
        }
        pending.extend(
            def.edges
                .iter()
                .filter(|edge| !edge.is_return() && edge.from == id)
                .map(|edge| edge.to.clone()),
        );
    }
    false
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
/// BUG-079：活动任务名称唯一索引冲突（SQLite 原文含 UNIQUE / 索引名）统一映射为中文提示。
fn is_duplicate_name(error: &rusqlite::Error) -> bool {
    let text = error.to_string();
    text.contains("UNIQUE") || text.contains("orchestration_flow_active_name")
}

pub fn save(conn: &Connection, input: &SaveFlowInput) -> Result<FlowDetail, String> {
    store::project(conn, &input.project_id, Some(&input.scope))?;
    if input.name.trim().is_empty() || input.name.chars().count() > 100 {
        return Err("名称需1～100字".into());
    }
    // 草稿可暂未配置完整；执行/启用定时才应用全部运行准入条件。
    let issues: Vec<_> = validate(&input.definition)
        .into_iter()
        .filter(|issue| {
            matches!(
                issue.code.as_str(),
                "SCHEMA"
                    | "NODE_ID"
                    | "NODE_FIELD"
                    | "NODE_TYPE"
                    | "EDGE_DUP"
                    | "EDGE_ENDPOINT"
                    | "EDGE_KIND"
            )
        })
        .collect();
    if !issues.is_empty() {
        return Err(serde_json::to_string(&issues).unwrap());
    }
    let definition = serde_json::to_string(&input.definition).map_err(|e| e.to_string())?;
    let now = now_ms();
    let id = if let Some(id) = &input.id {
        let changed=conn.execute("UPDATE orchestration_flow SET name=?1,description=?2,draftJson=?3,draftRevision=draftRevision+1,enabled=0,nextPlannedAt=NULL,updatedAt=?4 WHERE id=?5 AND projectId=?6 AND scope=?7 AND draftRevision=?8 AND deletedAt IS NULL",params![input.name.trim(),input.description,definition,now,id,input.project_id,input.scope,input.revision]).map_err(|e| if is_duplicate_name(&e) { "已有同名任务，请更换任务名称。".to_string() } else { e.to_string() })?;
        if changed != 1 {
            return Err("REVISION_CONFLICT：草稿已更新或不属于本项目，请重新载入".into());
        }
        id.clone()
    } else {
        if input.revision != 0 {
            return Err("新建流程revision必须为0".into());
        }
        let id = new_id("flow");
        conn.execute("INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,1,?6,?7,?7)",params![id,input.project_id,input.scope,input.name.trim(),input.description,definition,now]).map_err(|e| if is_duplicate_name(&e) { "已有同名任务，请更换任务名称。".to_string() } else { e.to_string() })?;
        id
    };
    get(conn, &input.project_id, &id)
}

/// CR-232：编辑器的唯一生效入口。校验、CAS、保存和版本冻结共用一个事务。
/// 保存本身不授权运行；启用定时的流程必须由用户显式确认暂停影响。
pub fn save_and_activate(
    conn: &Connection,
    input: &SaveFlowInput,
    confirm_pause: bool,
) -> Result<FlowDetail, String> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    store::project(&tx, &input.project_id, Some(&input.scope))?;
    if let Some(id) = &input.id {
        let current = get(&tx, &input.project_id, id)?;
        if current.summary.scope != input.scope || current.summary.revision != input.revision {
            return Err("REVISION_CONFLICT：草稿已更新或不属于本项目，请重新载入".into());
        }
        let same_definition = serde_json::to_value(&current.definition)
            .map_err(|error| error.to_string())?
            == serde_json::to_value(&input.definition).map_err(|error| error.to_string())?;
        let published_matches = current
            .published_definition
            .as_ref()
            .is_some_and(|published| {
                serde_json::to_value(published).ok() == serde_json::to_value(&input.definition).ok()
            });
        if same_definition
            && published_matches
            && current.summary.name == input.name.trim()
            && current.summary.description == input.description
        {
            let issues = validate(&input.definition);
            if !issues.is_empty() {
                return Err(serde_json::to_string(&issues).map_err(|error| error.to_string())?);
            }
            tx.commit().map_err(|error| error.to_string())?;
            return Ok(current);
        }
        if current.summary.enabled && !confirm_pause {
            return Err(
                "SCHEDULE_PAUSE_CONFIRM_REQUIRED：保存新版本会暂停定时执行，请先确认".into(),
            );
        }
    }
    let issues = validate(&input.definition);
    if !issues.is_empty() {
        return Err(serde_json::to_string(&issues).map_err(|error| error.to_string())?);
    }
    let saved = save(&tx, input)?;
    let mut active = freeze_current(
        &tx,
        &input.project_id,
        &saved.summary.id,
        saved.summary.revision,
    )?;
    active.summary.next_runs.clear();
    tx.commit().map_err(|error| error.to_string())?;
    Ok(active)
}
pub fn get(conn: &Connection, pid: &str, id: &str) -> Result<FlowDetail, String> {
    store::project(conn, pid, None)?;
    let mut detail=conn.query_row("SELECT f.id,f.projectId,f.scope,f.name,f.description,f.draftRevision,f.enabled,f.publishedVersionId,v.versionNo,f.updatedAt,f.draftJson,v.definitionJson FROM orchestration_flow f LEFT JOIN orchestration_flow_version v ON v.id=f.publishedVersionId AND v.projectId=f.projectId WHERE f.id=?1 AND f.projectId=?2 AND f.deletedAt IS NULL",params![id,pid],|r|{
        let draft:String=r.get(10)?;let published:Option<String>=r.get(11)?;
        Ok((FlowSummary{id:r.get(0)?,project_id:r.get(1)?,scope:r.get(2)?,name:r.get(3)?,description:r.get(4)?,revision:r.get(5)?,enabled:r.get(6)?,published_version_id:r.get(7)?,version_no:r.get(8)?,updated_at:r.get(9)?,trigger:String::new(),cron:None,next_runs:vec![],last_status:None,last_started_at:None,direction:String::new()},draft,published))
    }).map_err(|_|"流程不存在或不属于本项目".to_string()).and_then(|(mut summary,draft,published)|{
        let draft_plan_hash=store::hash(&draft);
        let published_plan_hash=published.as_ref().map(|v|store::hash(v));
        let definition:FlowDefinition=serde_json::from_str(&draft).map_err(|e|format!("草稿损坏：{e}"))?;
        let published_definition=published.map(|v|serde_json::from_str(&v)).transpose().map_err(|e|e.to_string())?;
        summary.direction=definition.direction().to_string();
        Ok(FlowDetail{summary,definition,published_definition,draft_plan_hash,published_plan_hash})
    })?;
    let config = start_config(&detail.definition);
    detail.summary.trigger = cfg_str(&config, "trigger", "manual").into();
    if detail.summary.trigger == "cron" {
        let text = cfg_str(&config, "cron", "");
        detail.summary.cron = Some(text.into());
        detail.summary.next_runs =
            super::cron::next_for_config(&config, now_ms(), 5).unwrap_or_default();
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
    let mut q=conn.prepare("SELECT id FROM orchestration_flow WHERE projectId=?1 AND scope=?2 AND deletedAt IS NULL ORDER BY updatedAt DESC,id").map_err(|e|e.to_string())?;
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
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let result = freeze_current(&tx, pid, id, revision)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
/// 调用者控制事务，使版本冻结与运行／定时启用能够原子提交。
pub(crate) fn freeze_current(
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
    let tx = conn;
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
    get(conn, pid, id)
}

/// CR-213：删除任务采用软删除，保留不可变版本、运行与事件用于追溯。
pub fn delete(conn: &Connection, pid: &str, id: &str) -> Result<(), String> {
    let detail = get(conn, pid, id)?;
    if detail.summary.enabled {
        return Err("任务已启用定时，请先暂停定时后再删除。".into());
    }
    let active: Option<String> = conn
        .query_row(
            "SELECT status FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND status IN ('queued','running','stopping','waiting_human') LIMIT 1",
            params![pid, id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some(status) = active {
        return Err(format!("任务正在运行（{status}），请先停止后再删除。"));
    }
    let now = now_ms();
    let changed = conn
        .execute(
            "UPDATE orchestration_flow SET deletedAt=?1,enabled=0,nextPlannedAt=NULL,updatedAt=?1 WHERE id=?2 AND projectId=?3 AND deletedAt IS NULL",
            params![now, id, pid],
        )
        .map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err("任务不存在或已被删除。".into());
    }
    store::event(
        conn,
        pid,
        Some(id),
        None,
        None,
        "flow_deleted",
        json!({"deletedAt":now}),
    )?;
    Ok(())
}

/// CR-213：复制为独立任务；只复用安全配置，不带运行记录、已发布版本或已启用的定时。
pub fn duplicate(conn: &Connection, pid: &str, id: &str) -> Result<FlowDetail, String> {
    let source = get(conn, pid, id)?;
    let definition = super::template::sanitize_definition(&source.definition);
    let name = unique_flow_name(
        conn,
        pid,
        &source.summary.scope,
        &format!("{} 副本", source.summary.name),
    )?;
    let data = serde_json::to_string(&definition).map_err(|error| error.to_string())?;
    let new_flow_id = new_id("flow");
    let now = now_ms();
    conn.execute(
        "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,1,?6,?7,?7)",
        params![new_flow_id, pid, source.summary.scope, name, source.summary.description, data, now],
    )
    .map_err(|error| error.to_string())?;
    store::event(
        conn,
        pid,
        Some(&new_flow_id),
        None,
        None,
        "flow_created",
        json!({"copiedFrom": id}),
    )?;
    get(conn, pid, &new_flow_id)
}

pub(super) fn unique_flow_name(
    conn: &Connection,
    pid: &str,
    scope: &str,
    base: &str,
) -> Result<String, String> {
    for index in 0..1000u32 {
        let suffix = if index == 0 {
            String::new()
        } else {
            format!(" {}", index + 1)
        };
        let max_base = 100usize.saturating_sub(suffix.chars().count());
        let trimmed: String = base.chars().take(max_base).collect();
        let candidate = format!("{}{}", trimmed.trim_end(), suffix);
        let exists: bool = conn
            .query_row(
                // BUG-079：已软删除任务不占用名称，复制命名只避开未删除任务。
                "SELECT EXISTS(SELECT 1 FROM orchestration_flow WHERE projectId=?1 AND scope=?2 AND name=?3 AND deletedAt IS NULL)",
                params![pid, scope, candidate],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !exists {
            return Ok(candidate);
        }
    }
    Err("无法生成唯一任务名称，请重命名后重试。".into())
}

#[cfg(test)]
mod refactor_assessment_tests {
    use super::*;

    fn node(id: &str, kind: &str, config: serde_json::Value) -> FlowNode {
        FlowNode {
            id: id.into(),
            kind: kind.into(),
            title: id.into(),
            x: 0.0,
            y: 0.0,
            config,
        }
    }

    fn assessment() -> FlowDefinition {
        FlowDefinition {
            schema_version: 1,
            direction: "forward".into(),
            origin: "manual".into(),
            nodes: vec![
                node(
                    "start",
                    "start",
                    json!({"templateRef":"refactor-assessment","trigger":"manual"}),
                ),
                node(
                    "baseline",
                    "exec",
                    json!({
                        "cli":"claude","providerId":"p","model":"m","prompt":"read only","permission":"agent",
                        "outputDraft":true,"trustedPrograms":["node.exe"]
                    }),
                ),
                node(
                    "review",
                    "review",
                    json!({
                        "members":[{"id":"r","cli":"claude","providerId":"p","model":"m","role":"verify","permission":"agent"}]
                    }),
                ),
                node("end", "end", json!({"status":"succeeded"})),
            ],
            edges: vec![
                FlowEdge {
                    id: "a".into(),
                    from: "start".into(),
                    to: "baseline".into(),
                    condition: None,
                    kind: None,
                },
                FlowEdge {
                    id: "b".into(),
                    from: "baseline".into(),
                    to: "review".into(),
                    condition: None,
                    kind: None,
                },
                FlowEdge {
                    id: "c".into(),
                    from: "review".into(),
                    to: "end".into(),
                    condition: None,
                    kind: None,
                },
            ],
        }
    }

    fn read_only_issues(def: &FlowDefinition) -> Vec<ValidationIssue> {
        validate(def)
            .into_iter()
            .filter(|issue| issue.code == "REFACTOR_READ_ONLY")
            .collect()
    }

    #[test]
    fn writable_or_unfrozen_assessment_nodes_are_rejected() {
        let issues = read_only_issues(&assessment());
        assert!(issues
            .iter()
            .any(|issue| issue.message.contains("规划模式")));
        assert!(issues
            .iter()
            .any(|issue| issue.message.contains("冻结源码")));
        assert!(issues
            .iter()
            .any(|issue| issue.message.contains("项目草稿")));
        assert!(issues.iter().any(|issue| issue.message.contains("终端")));
    }

    #[test]
    fn plan_mode_and_frozen_sources_pass_the_read_only_gate() {
        let mut def = assessment();
        let baseline = def
            .nodes
            .iter_mut()
            .find(|node| node.id == "baseline")
            .unwrap();
        baseline.config["permission"] = json!("plan");
        baseline.config["sourceScope"] = json!("project-source");
        baseline.config["outputDraft"] = json!(false);
        baseline.config["trustedPrograms"] = json!([]);
        let review = def
            .nodes
            .iter_mut()
            .find(|node| node.id == "review")
            .unwrap();
        review.config["members"][0]["permission"] = json!("plan");
        review.config["sourceScope"] = json!("project-source");
        assert!(read_only_issues(&def).is_empty());
    }

    #[test]
    fn the_same_nodes_are_not_restricted_outside_the_assessment_template() {
        let mut def = assessment();
        def.nodes
            .iter_mut()
            .find(|node| node.id == "start")
            .unwrap()
            .config["templateRef"] = json!("forward");
        assert!(read_only_issues(&def).is_empty());
    }

    #[test]
    fn versioned_assessment_template_passes_full_validation() {
        // CR-214 开始节点带 templateId=refactor-assessment@1；完整运行前校验不得把它
        // 误判为默认逆向模板（REVERSE_TEMPLATE_CONTRACT）。
        let mut def = assessment();
        let start = def
            .nodes
            .iter_mut()
            .find(|node| node.id == "start")
            .unwrap();
        start.config["templateRef"] = json!("refactor-assessment");
        start.config["templateId"] = json!("refactor-assessment@1");
        start.config["templateVersion"] = json!(1);
        let baseline = def
            .nodes
            .iter_mut()
            .find(|node| node.id == "baseline")
            .unwrap();
        baseline.config["permission"] = json!("plan");
        baseline.config["sourceScope"] = json!("project-source");
        baseline.config["outputDraft"] = json!(false);
        baseline.config["trustedPrograms"] = json!([]);
        let review = def
            .nodes
            .iter_mut()
            .find(|node| node.id == "review")
            .unwrap();
        review.config["members"] = json!([
            {"id":"r1","cli":"claude","providerId":"p","model":"m","role":"独立复核设计边界","permission":"plan"},
            {"id":"r2","cli":"claude","providerId":"p","model":"m","role":"独立复核缺陷证据","permission":"plan"}
        ]);
        review.config["sourceScope"] = json!("project-source");
        review.config["outputDraft"] = json!(false);
        review.config["trustedPrograms"] = json!([]);
        let issues = validate(&def);
        assert!(
            !issues
                .iter()
                .any(|issue| issue.code == "REVERSE_TEMPLATE_CONTRACT"),
            "{issues:?}"
        );
        assert!(issues.is_empty(), "{issues:?}");
    }
}
