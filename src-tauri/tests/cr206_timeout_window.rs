//! CR-206：续跑（run_retried）后运行总时长窗口从续跑时刻重新计时，不再从首次启动算。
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
fn chain() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            exec("a"),
            node("end", "end", json!({})),
        ],
        edges: vec![edge("sa", "start", "a"), edge("ae", "a", "end")],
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
            name: "续跑时长窗口".into(),
            description: String::new(),
            revision: 0,
            definition: chain(),
        },
    )
    .unwrap();
    flow::publish(c, "p", &saved.summary.id, saved.summary.revision).unwrap()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[test]
fn continue_run_resets_time_window_start_for_non_default_flows() {
    let c = setup();
    let f = publish(&c);
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    let r = run::get(&c, "p", &id).unwrap();
    let a = r.nodes.iter().find(|n| n.node_id == "a").unwrap();
    run::update_node(&c, "p", &id, &a.id, "failed", None, None, None).unwrap();
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "failed");

    let old_start = now_ms() - 121 * 60_000;
    c.execute(
        "UPDATE orchestration_run SET startedAt=?1 WHERE projectId='p' AND id=?2",
        rusqlite::params![old_start, &id],
    )
    .unwrap();
    let detail = run::get(&c, "p", &id).unwrap();
    assert_eq!(
        run::run_window_start(&c, "p", &id, detail.summary.started_at).unwrap(),
        Some(old_start),
        "没有显式重跑时窗口从首次启动算"
    );

    run::continue_run(&c, "p", &id).unwrap();
    let detail = run::get(&c, "p", &id).unwrap();
    let window = run::run_window_start(&c, "p", &id, detail.summary.started_at).unwrap().unwrap();
    assert!(window >= now_ms() - 10_000, "续跑后窗口从续跑时刻重新计时");
    assert!(now_ms() - window < 120 * 60_000);
}
