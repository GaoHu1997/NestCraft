//! CR-202：从失败节点续跑的最小契约回归。使用独立内存数据库，不启动真实 CLI。
use agent_workbench_lib::commands::orchestration::{flow, run, store, types::*};
use rusqlite::Connection;
use serde_json::{json, Value};

fn node(id: &str, kind: &str, config: Value) -> FlowNode {
    FlowNode {
        id: id.into(),
        kind: kind.into(),
        title: id.into(),
        x: 0.,
        y: 0.,
        config,
    }
}
fn edge(id: &str, from: &str, to: &str) -> FlowEdge {
    FlowEdge {
        id: id.into(),
        from: from.into(),
        to: to.into(),
        condition: None,
        kind: None,
    }
}
fn exec(id: &str) -> FlowNode {
    node(
        id,
        "exec",
        json!({"cli":"claude","providerId":"provider","model":"test-model","prompt":"汇总输入","permission":"plan"}),
    )
}
fn chain() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            exec("a"),
            exec("b"),
            node("end", "end", json!({})),
        ],
        edges: vec![
            edge("sa", "start", "a"),
            edge("ab", "a", "b"),
            edge("be", "b", "end"),
        ],
    }
}
fn setup() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT NOT NULL,rootUri TEXT NOT NULL); INSERT INTO project VALUES('p','code','.');").unwrap();
    agent_workbench_lib::commands::execution::ensure_schema(&c).unwrap();
    store::ensure_schema(&c).unwrap();
    c.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','隔离测试','.',0,0)",[]).unwrap();
    c
}
fn publish(c: &Connection) -> FlowDetail {
    let saved = flow::save(
        c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: "从失败节点续跑".into(),
            description: String::new(),
            revision: 0,
            definition: chain(),
        },
    )
    .unwrap();
    flow::publish(c, "p", &saved.summary.id, saved.summary.revision).unwrap()
}
fn finish(c: &Connection, rid: &str, id: &str, status: &str, output: &str) {
    let r = run::get(c, "p", rid).unwrap();
    let n = r.nodes.iter().find(|n| n.node_id == id).unwrap();
    run::update_node(c, "p", rid, &n.id, status, None, None, Some(output)).unwrap();
}

#[test]
fn continue_from_failure_reuses_succeeded_nodes_and_reruns_only_failed_and_blocked() {
    let c = setup();
    let f = publish(&c);
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "a", "failed", "第一次失败");
    let failed = run::advance(&c, "p", &id).unwrap();
    assert_eq!(failed.summary.status, "failed");
    let before_start = failed
        .nodes
        .iter()
        .find(|n| n.node_id == "start")
        .unwrap()
        .id
        .clone();
    let before_b = failed.nodes.iter().find(|n| n.node_id == "b").unwrap();
    assert_eq!(before_b.status, "blocked");
    assert_eq!(before_b.attempt, 1);

    let resumed = run::continue_run(&c, "p", &id, &[])
        .map(|_| run::get(&c, "p", &id).unwrap())
        .unwrap();
    assert_eq!(resumed.summary.status, "running");
    let start = resumed.nodes.iter().find(|n| n.node_id == "start").unwrap();
    assert_eq!(start.id, before_start);
    assert_eq!((start.status.as_str(), start.attempt), ("succeeded", 1));
    for node_id in ["a", "b", "end"] {
        let node = resumed.nodes.iter().find(|n| n.node_id == node_id).unwrap();
        assert_eq!(
            (node.status.as_str(), node.attempt),
            ("pending", 2),
            "node {node_id}"
        );
    }
    assert!(resumed
        .history
        .iter()
        .any(|n| n.node_id == "a" && n.status == "failed" && n.attempt == 1));

    let next = run::advance(&c, "p", &id).unwrap();
    assert_eq!(
        next.nodes.iter().find(|n| n.node_id == "a").unwrap().status,
        "ready"
    );
    assert_eq!(
        next.nodes.iter().find(|n| n.node_id == "b").unwrap().status,
        "pending"
    );
    finish(&c, &id, "a", "succeeded", "第二次成功");
    let next = run::advance(&c, "p", &id).unwrap();
    assert_eq!(
        next.nodes.iter().find(|n| n.node_id == "b").unwrap().status,
        "ready"
    );
    finish(&c, &id, "b", "succeeded", "下游成功");
    let done = run::advance(&c, "p", &id).unwrap();
    assert_eq!(done.summary.status, "succeeded");
    assert_eq!(
        done.nodes
            .iter()
            .find(|n| n.node_id == "start")
            .unwrap()
            .attempt,
        1
    );
    assert_eq!(
        done.nodes
            .iter()
            .find(|n| n.node_id == "a")
            .unwrap()
            .attempt,
        2
    );
    assert_eq!(
        done.nodes
            .iter()
            .find(|n| n.node_id == "b")
            .unwrap()
            .attempt,
        2
    );
}

#[test]
fn continue_from_failure_rejects_runs_without_failed_nodes_or_active_runs() {
    let c = setup();
    let f = publish(&c);
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    assert!(run::continue_run(&c, "p", &id, &[])
        .unwrap_err()
        .contains("请等运行停止后"));
    finish(&c, &id, "a", "succeeded", "成功");
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "b", "succeeded", "成功");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "succeeded");
    assert!(run::continue_run(&c, "p", &id, &[])
        .unwrap_err()
        .contains("只有失败或取消的运行"));
}
