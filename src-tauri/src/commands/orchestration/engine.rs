//! DAG 投影：边的选择确定后再放行；不以节点级跳过误伤共享后继。
use super::{flow, types::*};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub fn edge_states(def: &FlowDefinition, nodes: &[NodeRun]) -> BTreeMap<String, String> {
    let by: BTreeMap<_, _> = nodes.iter().map(|n| (n.node_id.as_str(), n)).collect();
    def.edges
        .iter()
        .map(|edge| {
            let state = match by.get(edge.from.as_str()) {
                Some(n) if n.status == "skipped" => "skipped",
                Some(n) if matches!(n.status.as_str(), "failed" | "cancelled" | "blocked") => {
                    "blocked"
                }
                Some(n) if n.status == "succeeded" => {
                    if n.kind == "branch" {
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
pub fn advance(def: &FlowDefinition, nodes: &[NodeRun]) -> Vec<Move> {
    let edges = edge_states(def, nodes);
    let mut moves = vec![];
    for node in nodes
        .iter()
        .filter(|n| matches!(n.status.as_str(), "pending" | "ready"))
    {
        let Some(spec) = def.nodes.iter().find(|n| n.id == node.node_id) else {
            continue;
        };
        let incoming: Vec<_> = def.edges.iter().filter(|e| e.to == node.node_id).collect();
        if spec.kind == "start" {
            moves.push(Move {
                node_id: node.id.clone(),
                status: "succeeded".into(),
                reason: None,
                output: Some("{}".into()),
            });
            continue;
        }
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
        if incoming.is_empty() {
            continue;
        }
        if incoming.iter().all(|e| edges[&e.id] == "skipped") {
            moves.push(Move {
                node_id: node.id.clone(),
                status: "skipped".into(),
                reason: Some("分支未选中".into()),
                output: None,
            });
            continue;
        }
        let (status, reason, output) = match spec.kind.as_str() {
            "join" => ("succeeded".into(), None, Some("{}".into())),
            "end" => (
                cfg_str(&spec.config, "status", "succeeded").into(),
                None,
                Some("{}".into()),
            ),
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
    if nodes
        .iter()
        .any(|n| n.kind == "end" && n.status == "succeeded")
    {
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
        assert!(advance(&g, &ns).is_empty());
        ns[1].status = "failed".into();
        let mv = advance(&g, &ns);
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
        assert_eq!(advance(&g, &ns)[0].status, "succeeded");
    }
    #[test]
    fn all_unselected_skips_but_unresolved_never_skips() {
        let mut ns = vec![
            node("a", "exec", "skipped"),
            node("b", "exec", "pending"),
            node("j", "join", "pending"),
        ];
        let g = graph(&[("a", "j"), ("b", "j")], &ns);
        assert!(advance(&g, &ns).is_empty());
        ns[1].status = "skipped".into();
        assert_eq!(advance(&g, &ns)[0].status, "skipped");
    }
}
