//! CR-205：UI 资料节点失败时按无 UI 跳过，不阻塞资料汇总。独立内存数据库，不启动真实 CLI。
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
        json!({"cli":"claude","providerId":"provider","model":"test-model","prompt":"生成资料","permission":"plan"}),
    )
}
fn definition(ui_document_kind: Option<&str>) -> FlowDefinition {
    let mut ui = exec("ui");
    if let Some(kind) = ui_document_kind {
        ui.config["documentKind"] = json!(kind);
    }
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            exec("prd"),
            ui,
            node("merge", "join", json!({})),
            node("end", "end", json!({})),
        ],
        edges: vec![
            edge("sp", "start", "prd"),
            edge("su", "start", "ui"),
            edge("pm", "prd", "merge"),
            edge("um", "ui", "merge"),
            edge("me", "merge", "end"),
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
fn publish(c: &Connection, def: FlowDefinition, name: &str) -> FlowDetail {
    let saved = flow::save(
        c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: name.into(),
            description: String::new(),
            revision: 0,
            definition: def,
        },
    )
    .unwrap();
    flow::publish(c, "p", &saved.summary.id, saved.summary.revision).unwrap()
}
fn finish(c: &Connection, rid: &str, node_id: &str, status: &str, output: &str) {
    let r = run::get(c, "p", rid).unwrap();
    let n = r.nodes.iter().find(|n| n.node_id == node_id).unwrap();
    run::update_node(c, "p", rid, &n.id, status, None, None, Some(output)).unwrap();
}

#[test]
fn ui_failure_is_skipped_and_merge_continues_to_success() {
    let c = setup();
    let f = publish(&c, definition(Some("ui")), "UI失败跳过");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "prd", "succeeded", "prd ok");
    finish(&c, &id, "ui", "failed", "");
    let r = run::advance(&c, "p", &id).unwrap();
    let ui = r.nodes.iter().find(|n| n.node_id == "ui").unwrap();
    assert_eq!(ui.status, "skipped");
    assert_eq!(ui.attempt, 2);
    assert!(ui.reason.as_deref().unwrap_or("").contains("跳过"));
    assert!(r
        .history
        .iter()
        .any(|n| n.node_id == "ui" && n.status == "failed" && n.attempt == 1));
    let merge = r.nodes.iter().find(|n| n.node_id == "merge").unwrap();
    assert_eq!(merge.status, "succeeded");
    assert_eq!(r.summary.status, "succeeded");
}

#[test]
fn non_ui_failure_still_blocks_merge_and_fails_run() {
    let c = setup();
    let f = publish(&c, definition(None), "普通失败仍阻塞");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "prd", "succeeded", "prd ok");
    finish(&c, &id, "ui", "failed", "");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(
        r.nodes.iter().find(|n| n.node_id == "ui").unwrap().status,
        "failed"
    );
    assert_eq!(
        r.nodes
            .iter()
            .find(|n| n.node_id == "merge")
            .unwrap()
            .status,
        "blocked"
    );
    assert_eq!(r.summary.status, "failed");
}
