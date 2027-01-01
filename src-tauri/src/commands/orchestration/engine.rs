//! DAG 投影：边的选择确定后再放行；不以节点级跳过误伤共享后继。
use super::{flow, types::*};
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// CR-136 v3：验收节点只有报告 complete 且 status=passed 时才允许其后继放行。
/// 模板缺少 acceptance 出口（v1/v2）时不触发该门禁。
fn acceptance_gate(node: &NodeRun) -> Option<bool> {
    let acceptance = node.node_id == "r11_accept"
        && cfg_str(&node.config, "reverseOutput", "") == "acceptance_report:v1";
    if !acceptance {
        return None;
    }
    Some(
        node.artifact
            .as_ref()
            .and_then(|artifact| artifact.get("acceptance"))
            .is_some_and(|receipt| {
                receipt["status"] == "passed" && receipt["complete"].as_bool() == Some(true)
            }),
    )
}

pub fn edge_states(def: &FlowDefinition, nodes: &[NodeRun]) -> BTreeMap<String, String> {
    let by: BTreeMap<_, _> = nodes.iter().map(|n| (n.node_id.as_str(), n)).collect();
    let parallel: std::collections::BTreeSet<_> = def
        .nodes
        .iter()
        .filter(|node| node.is_parallel_branch())
        .map(|node| node.id.as_str())
        .collect();
    def.edges
        .iter()
        .map(|edge| {
            let state = match by.get(edge.from.as_str()) {
                Some(n) if n.status == "skipped" => "skipped",
                Some(n) if matches!(n.status.as_str(), "failed" | "cancelled" | "blocked") => {
                    "blocked"
                }
                Some(n) if n.status == "succeeded" => {
                    if acceptance_gate(n) == Some(false) {
                        // 保留 pending，既不把后继结成终态，也不放行下游。
                        "pending"
                    } else if n.kind == "branch" && !parallel.contains(edge.from.as_str()) {
                        let selected = n
                            .output
                            .as_deref()
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                            .and_then(|v| v["selectedEdgeId"].as_str().map(str::to_string));
                        if selected.as_deref() == Some(&edge.id) {
                            "active"
                        } else if selected.is_some() {
                            "skipped"
                        } else {
                            "blocked"
                        }
                    } else {
                        "active"
                    }
                }
                _ => "pending",
            };
            (edge.id.clone(), state.to_string())
        })
        .collect()
}
#[derive(Debug)]
pub struct Move {
    pub node_id: String,
    pub status: String,
    pub reason: Option<String>,
    pub output: Option<String>,
}

/// 只有宿主为这次尝试写入的退回任务才能激活被指定的入口。
/// 正常依赖的未选中边仍保持 skipped，不能把整个普通 DAG 环放行。
pub(super) fn is_return_entry(def: &FlowDefinition, node: &NodeRun) -> bool {
    let Some(assignment) = node.artifact.as_ref() else {
        return false;
    };
    node.attempt > 1
        && assignment["kind"] == "flow_return_assignment"
        && def.edges.iter().any(|edge| {
            if !edge.is_return()
                || assignment["edgeId"].as_str() != Some(edge.id.as_str())
                || assignment["fromNodeId"].as_str() != Some(edge.from.as_str())
            {
                return false;
            }
            if edge.to == node.node_id {
                return true;
            }
            let Some(branch) = def.nodes.iter().find(|spec| spec.id == edge.from) else {
                return false;
            };
            assignment["targetNodeId"].as_str() == Some(node.node_id.as_str())
                && assignment["targetNodeIds"]
                    .as_array()
                    .is_some_and(|targets| {
                        targets
                            .iter()
                            .any(|target| target.as_str() == Some(node.node_id.as_str()))
                    })
                && branch.config["reworkTargets"]
                    .as_array()
                    .is_some_and(|targets| {
                        targets
                            .iter()
                            .any(|target| target.as_str() == Some(node.node_id.as_str()))
                    })
                && flow::return_target_allowed(def, branch, edge, &node.node_id)
        })
}

pub fn advance(def: &FlowDefinition, nodes: &[NodeRun], snapshots: &Value) -> Vec<Move> {
    advance_at(std::path::Path::new("."), def, nodes, snapshots)
}

pub fn advance_at(
    root: &std::path::Path,
    def: &FlowDefinition,
    nodes: &[NodeRun],
    snapshots: &Value,
) -> Vec<Move> {
    let edges = edge_states(def, nodes);
    let mut moves = vec![];
    for node in nodes
        .iter()
        .filter(|n| matches!(n.status.as_str(), "pending" | "ready"))
    {
        let Some(spec) = def.nodes.iter().find(|n| n.id == node.node_id) else {
            continue;
        };
        let incoming: Vec<_> = def
            .edges
            .iter()
            .filter(|e| e.to == node.node_id && !e.is_return())
            .collect();
        if spec.kind == "start" {
            moves.push(Move {
                node_id: node.id.clone(),
                status: "succeeded".into(),
                reason: None,
                output: Some("{}".into()),
            });
            continue;
        }
        let return_entry = is_return_entry(def, node);
        let missing: Vec<_> = incoming
            .iter()
            .filter(|e| edges[&e.id] == "blocked")
            .map(|e| e.from.clone())
            .collect();
        if !missing.is_empty() {
            moves.push(Move {
                node_id: node.id.clone(),
                status: "blocked".into(),
                reason: Some(format!("等待上游：{}（失败或取消）", missing.join("、"))),
                output: None,
            });
            continue;
        }
        if incoming.iter().any(|e| edges[&e.id] == "pending") {
            continue;
        }
        if !return_entry && incoming.is_empty() {
            continue;
        }
        if !return_entry && incoming.iter().all(|e| edges[&e.id] == "skipped") {
            moves.push(Move {
                node_id: node.id.clone(),
                status: "skipped".into(),
                reason: Some("分支未选中".into()),
                output: None,
            });
            continue;
        }
        let facet = cfg_str(&spec.config, "reverseRequiredFacet", "");
        if !facet.is_empty() && super::reverse_default::is_default(def) {
            let profile = runs_profile(nodes);
            if profile["facets"][facet] == "absent" {
                moves.push(Move {
                    node_id: node.id.clone(),
                    status: "skipped".into(),
                    reason: Some(profile["reasons"][facet].as_str().unwrap_or("冻结源码确认此分片不适用").to_string()),
                    output: Some(json!({"status":"not_applicable","facet":facet,"specializationHash":profile["specializationHash"]}).to_string()),
                });
                continue;
            }
        }
        let (status, reason, output) = match spec.kind.as_str() {
            "join" if !spec.uses_execution_cli() => ("succeeded".into(), None, Some("{}".into())),
            "human" => (
                "waiting_human".into(),
                Some("等待本机用户确认".into()),
                None,
            ),
            "end" => (
                cfg_str(&spec.config, "status", "succeeded").into(),
                None,
                Some("{}".into()),
            ),
            "branch" if spec.is_parallel_branch() => ("succeeded".into(), None, Some("{}".into())),
            "branch" if flow::uses_edge_conditions(def, spec) => {
                match flow::select_edge_condition_at(root, def, spec, nodes) {
                    Ok(edge_id) => (
                        "succeeded".into(),
                        None,
                        Some(json!({"selectedEdgeId":edge_id,"conditionMode":"edges"}).to_string()),
                    ),
                    Err(error) => ("failed".into(), Some(error), None),
                }
            }
            "branch" => {
                let source = cfg_str(&spec.config, "source", "");
                let value = nodes
                    .iter()
                    .find(|n| n.node_id == source)
                    .and_then(|n| n.output.as_deref())
                    .and_then(|s| serde_json::from_str::<Value>(s).ok());
                match value
                    .ok_or_else(|| "条件来源没有结构化输出".to_string())
                    .and_then(|v| flow::evaluate(cfg_str(&spec.config, "expression", ""), &v))
                {
                    Ok(result) => {
                        let selected = def.edges.iter().find(|e| {
                            e.from == spec.id
                                && e.condition.as_deref()
                                    == Some(if result { "true" } else { "false" })
                        });
                        match selected {
                            Some(e) => (
                                "succeeded".into(),
                                None,
                                Some(json!({"selectedEdgeId":e.id,"result":result}).to_string()),
                            ),
                            None => ("failed".into(), Some("未找到条件出边".into()), None),
                        }
                    }
                    Err(e) => ("failed".into(), Some(e), None),
                }
            }
            "system" => match system_output(spec, snapshots, def, nodes, &edges) {
                Ok(output) => ("succeeded".into(), None, Some(output.to_string())),
                Err(error) => ("failed".into(), Some(error), None),
            },
            _ => ("ready".into(), Some("等待项目并发槽".into()), None),
        };
        if status != node.status {
            moves.push(Move {
                node_id: node.id.clone(),
                status,
                reason,
                output,
            });
        }
    }
    moves
}

fn runs_profile(runs: &[NodeRun]) -> Value {
    runs.iter()
        .find(|node| node.node_id == "r02" && node.status == "succeeded")
        .and_then(|node| node.output.as_deref())
        .and_then(|output| serde_json::from_str(output).ok())
        .unwrap_or_default()
}

fn system_output(
    node: &FlowNode,
    snapshots: &Value,
    definition: &FlowDefinition,
    runs: &[NodeRun],
    edges: &BTreeMap<String, String>,
) -> Result<Value, String> {
    let action = cfg_str(&node.config, "action", "checkpoint");
    let files = snapshots.get(&node.id).and_then(Value::as_array);
    let file_count = files.map_or(0, Vec::len);
    let output = cfg_str(&node.config, "outputLabel", "");
    match action {
        "checkpoint" => Ok(json!({"action":action,"output":output})),
        "source_manifest" => {
            let scope = snapshots
                .get("__sourceScope")
                .filter(|scope| scope["manifestHash"].as_str().is_some())
                .ok_or("缺少已确认的源码清单")?;
            let mut manifest = json!({"action":action,"output":output,"manifestHash":scope["manifestHash"],"fileCount":scope["fileCount"],"excludedDirs":scope["excludedDirs"]});
            if super::reverse_default::is_default(definition) {
                if scope["snapshotId"].as_str().is_none() {
                    return Err("config_missing：缺少冻结源码代".into());
                }
                manifest["snapshotId"] = scope["snapshotId"].clone();
                manifest["paths"] = scope["paths"].clone();
                manifest["totalBytes"] = scope["totalBytes"].clone();
            }
            Ok(manifest)
        }
        "reverse_profile" | "reverse_validate_requirements" | "reverse_validate_bundle" => {
            super::reverse_default::system_output(node, snapshots, runs)
        }
        "input_snapshot" => {
            let frozen: Vec<_> = files
                .into_iter()
                .flatten()
                .map(|file| json!({"path":file["path"],"hash":file["hash"]}))
                .collect();
            Ok(json!({"action":action,"output":output,"files":frozen}))
        }
        "require_input" => {
            let by_id: BTreeMap<_, _> =
                runs.iter().map(|run| (run.node_id.as_str(), run)).collect();
            let mut visited = std::collections::BTreeSet::new();
            let mut pending = vec![node.id.as_str()];
            while let Some(target) = pending.pop() {
                for edge in definition
                    .edges
                    .iter()
                    .filter(|edge| edge.to == target && edges[&edge.id] == "active")
                {
                    if !visited.insert(edge.from.as_str()) {
                        continue;
                    }
                    if by_id.get(edge.from.as_str()).is_some_and(|run| {
                        matches!(
                            run.kind.as_str(),
                            "exec" | "review" | "human" | "system" | "join"
                        ) && run
                            .output
                            .as_deref()
                            .is_some_and(|text| !matches!(text.trim(), "" | "{}"))
                    }) {
                        return Ok(json!({"action":action,"output":output,"fileCount":file_count}));
                    }
                    pending.push(edge.from.as_str());
                }
            }
            if file_count == 0 {
                return Err("没有可用的上游输入或固定文件".into());
            }
            Ok(json!({"action":action,"output":output,"fileCount":file_count}))
        }
        _ => Err("本地动作无效".into()),
    }
}
/// UI 资料节点（documentKind=ui）执行失败时，不阻塞资料汇总：宿主为其新建尝试并标为跳过。
/// 原失败尝试保留在历史中，后续可从历史查看失败原因。
pub fn ui_failure_skips(def: &FlowDefinition, nodes: &[NodeRun]) -> Vec<Move> {
    let mut moves = vec![];
    for node in nodes.iter().filter(|n| n.status == "failed") {
        let Some(spec) = def.nodes.iter().find(|spec| spec.id == node.node_id) else {
            continue;
        };
        if cfg_str(&spec.config, "documentKind", "") != "ui" {
            continue;
        }
        moves.push(Move {
            node_id: node.id.clone(),
            status: "skipped".into(),
            reason: Some(format!(
                "UI 资料节点执行失败，按无 UI 跳过，不阻塞资料汇总：{}",
                node.reason.as_deref().unwrap_or("未记录原因")
            )),
            output: None,
        });
    }
    moves
}

/// 被上游失败阻塞、但当前已不存在阻塞入边的节点应重新评估（例如 UI 节点按不适用跳过后）。
/// 仅返回节点 id，由调用方创建新的待执行尝试。
pub fn blocked_without_blocking_upstream(def: &FlowDefinition, nodes: &[NodeRun]) -> Vec<String> {
    let edges = edge_states(def, nodes);
    let mut reachable: std::collections::BTreeSet<String> = nodes
        .iter()
        .filter(|node| node.status == "skipped")
        .filter(|node| {
            def.nodes.iter().any(|spec| {
                spec.id == node.node_id && cfg_str(&spec.config, "documentKind", "") == "ui"
            })
        })
        .map(|node| node.node_id.clone())
        .collect();
    loop {
        let before = reachable.len();
        for edge in def.edges.iter().filter(|edge| !edge.is_return()) {
            if reachable.contains(&edge.from) {
                reachable.insert(edge.to.clone());
            }
        }
        if reachable.len() == before {
            break;
        }
    }
    nodes
        .iter()
        .filter(|node| node.status == "blocked" && reachable.contains(&node.node_id))
        .filter(|node| {
            let incoming: Vec<_> = def
                .edges
                .iter()
                .filter(|edge| edge.to == node.node_id && !edge.is_return())
                .collect();
            !incoming.is_empty()
                && incoming
                    .iter()
                    .all(|edge| edges.get(&edge.id).map(String::as_str) != Some("blocked"))
        })
        .map(|node| node.node_id.clone())
        .collect()
}

pub fn outcome(nodes: &[NodeRun]) -> Option<&'static str> {
    if nodes.iter().any(|n| n.status == "waiting_human") {
        return Some("waiting_human");
    }
    if nodes.iter().any(|n| !terminal(&n.status)) {
        return None;
    }
    if nodes
        .iter()
        .any(|n| matches!(n.status.as_str(), "failed" | "blocked"))
    {
        return Some("failed");
    }
    if nodes.iter().any(|n| n.status == "cancelled") {
        return Some("cancelled");
    }
    let automatic_reverse_partial = nodes.iter().any(|node| {
        node.node_id == "extract"
            && node.config["candidateMode"] == "auto-register"
            && node.config["resultAction"] == "register-requirements"
            && node.artifact.as_ref().is_some_and(|artifact| {
                artifact["automaticReconcile"]["state"] == "partial"
                    || artifact["registrationState"] == "not_applicable"
            })
    });
    let end_succeeded = nodes
        .iter()
        .any(|node| node.kind == "end" && node.status == "succeeded");
    if automatic_reverse_partial && end_succeeded {
        Some("partial")
    } else if end_succeeded {
        Some("succeeded")
    } else {
        Some("failed")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn node(id: &str, kind: &str, status: &str) -> NodeRun {
        NodeRun {
            id: id.into(),
            node_id: id.into(),
            title: id.into(),
            kind: kind.into(),
            status: status.into(),
            attempt: 1,
            reason: None,
            failure_class: None,
            started_at: None,
            ended_at: None,
            execution_task_id: None,
            execution_attempt_id: None,
            output: None,
            input: None,
            consumed: json!([]),
            usage: Usage::default(),
            config: json!({}),
            artifact: None,
            review: None,
        }
    }
    fn graph(edges: &[(&str, &str)], nodes: &[NodeRun]) -> FlowDefinition {
        FlowDefinition {
            schema_version: 1,
            direction: "forward".into(),
            origin: "manual".into(),
            nodes: nodes
                .iter()
                .map(|n| FlowNode {
                    id: n.node_id.clone(),
                    kind: n.kind.clone(),
                    title: n.title.clone(),
                    x: 0.,
                    y: 0.,
                    config: n.config.clone(),
                })
                .collect(),
            edges: edges
                .iter()
                .enumerate()
                .map(|(i, (a, b))| FlowEdge {
                    id: i.to_string(),
                    from: (*a).into(),
                    to: (*b).into(),
                    condition: None,
                    kind: None,
                })
                .collect(),
        }
    }
    #[test]
    fn join_waits_for_pending_and_failure_blocks() {
        let mut ns = vec![
            node("b", "exec", "succeeded"),
            node("c", "exec", "running"),
            node("d", "join", "pending"),
        ];
        let g = graph(&[("b", "d"), ("c", "d")], &ns);
        assert!(advance(&g, &ns, &Value::Null).is_empty());
        ns[1].status = "failed".into();
        let mv = advance(&g, &ns, &Value::Null);
        assert_eq!(mv[0].status, "blocked");
        assert!(mv[0].reason.as_ref().unwrap().contains('c'));
    }
    #[test]
    fn shared_successor_survives_unselected_edge() {
        let ns = vec![
            node("a", "exec", "skipped"),
            node("b", "exec", "succeeded"),
            node("join", "join", "pending"),
        ];
        let g = graph(&[("a", "join"), ("b", "join")], &ns);
        assert_eq!(advance(&g, &ns, &Value::Null)[0].status, "succeeded");
    }
    #[test]
    fn all_unselected_skips_but_unresolved_never_skips() {
        let mut ns = vec![
            node("a", "exec", "skipped"),
            node("b", "exec", "pending"),
            node("j", "join", "pending"),
        ];
        let g = graph(&[("a", "j"), ("b", "j")], &ns);
        assert!(advance(&g, &ns, &Value::Null).is_empty());
        ns[1].status = "skipped".into();
        assert_eq!(advance(&g, &ns, &Value::Null)[0].status, "skipped");
    }

    #[test]
    fn acceptance_gate_only_releases_complete_passed_report() {
        let mut acceptance = node("r11_accept", "exec", "succeeded");
        acceptance.config = json!({"reverseOutput":"acceptance_report:v1"});
        acceptance.artifact =
            Some(json!({"acceptance":{"status":"rework_ready","complete":false}}));
        let next = node("r11", "review", "pending");
        let g = graph(
            &[("r11_accept", "r11")],
            &[acceptance.clone(), next.clone()],
        );
        assert_eq!(
            edge_states(&g, &[acceptance.clone(), next.clone()])["0"],
            "pending"
        );
        acceptance.artifact = Some(json!({"acceptance":{"status":"passed","complete":true}}));
        assert_eq!(edge_states(&g, &[acceptance, next])["0"], "active");
    }

    #[test]
    fn automatic_reverse_partial_requires_v6_receipt_and_completed_end() {
        let mut extract = node("extract", "exec", "succeeded");
        extract.config = json!({
            "candidateMode":"auto-register",
            "resultAction":"register-requirements"
        });
        extract.artifact = Some(json!({"automaticReconcile":{"state":"partial"}}));
        let end = node("end", "end", "succeeded");
        assert_eq!(outcome(&[extract.clone(), end.clone()]), Some("partial"));

        extract.config["candidateMode"] = json!("review-before-acceptance");
        assert_eq!(outcome(&[extract.clone(), end.clone()]), Some("succeeded"));

        extract.config["candidateMode"] = json!("auto-register");
        let unfinished = node("end", "end", "skipped");
        assert_eq!(outcome(&[extract, unfinished]), Some("failed"));
    }

    #[test]
    fn legacy_review_without_acceptance_node_releases_directly() {
        let legacy = node("r10", "exec", "succeeded");
        let review = node("r11", "review", "pending");
        let g = graph(&[("r10", "r11")], &[legacy.clone(), review.clone()]);
        assert_eq!(edge_states(&g, &[legacy, review])["0"], "active");
    }
}
