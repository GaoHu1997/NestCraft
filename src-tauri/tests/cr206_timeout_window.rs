//! CR-222：运行与节点执行不设时长上限。
//! 旧流程即使 startedAt 已超过原 maxRunMinutes（120 分钟）、节点带 timeoutSec，
//! 显式续跑仍正常创建新尝试，不再出现「续跑/重试后立刻超时」。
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
        json!({"cli":"claude","providerId":"provider","model":"test-model","prompt":"生成资料","permission":"plan","timeoutSec":1800}),
    )
}
fn chain() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({"maxRunMinutes":120})),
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
            name: "无时长上限续跑".into(),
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
fn continue_run_is_not_blocked_by_old_run_duration_window() {
    let c = setup();
    let f = publish(&c);
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    let r = run::get(&c, "p", &id).unwrap();
    let a = r.nodes.iter().find(|n| n.node_id == "a").unwrap();
    run::update_node(&c, "p", &id, &a.id, "failed", None, None, None).unwrap();
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "failed");

    // 10 小时前开始：远超旧 maxRunMinutes=120 分钟与节点 timeoutSec=1800 秒。
    let old_start = now_ms() - 10 * 60 * 60 * 1000;
    c.execute(
        "UPDATE orchestration_run SET startedAt=?1 WHERE projectId='p' AND id=?2",
        rusqlite::params![old_start, &id],
    )
    .unwrap();

    // 旧定义字段保留但不生效：保存/发布/续跑均不报校验错误，续跑创建新尝试且不携带任何截止时间。
    let detail = run::get(&c, "p", &id).unwrap();
    assert_eq!(detail.definition.nodes[0].config["maxRunMinutes"], 120);
    assert_eq!(
        detail
            .nodes
            .iter()
            .find(|n| n.node_id == "a")
            .unwrap()
            .config["timeoutSec"],
        1800
    );

    run::continue_run(&c, "p", &id, &[]).unwrap();
    let detail = run::get(&c, "p", &id).unwrap();
    assert_eq!(detail.summary.status, "running");
    let next = detail.nodes.iter().find(|n| n.node_id == "a").unwrap();
    assert_eq!(next.attempt, 2);
    assert_eq!(next.status, "pending");
    assert!(next.ended_at.is_none());
    assert!(detail
        .history
        .iter()
        .any(|n| n.node_id == "a" && n.attempt == 1 && n.status == "failed"));
}
