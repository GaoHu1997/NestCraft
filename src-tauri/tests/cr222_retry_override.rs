//! CR-222：失败重试/续跑改配 CLI、模型与思考等级（运行级覆盖）。
//! 覆盖只影响该运行中该节点自新尝试起生效：不改发布版本、不改历史尝试配置；
//! 旧模型不可用不阻断重试（只校验本次要重新执行的节点）；非法改配被拒绝且不产生新尝试。
use agent_workbench_lib::commands::orchestration::{flow, run, runtime, store, types::*};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn exec(id: &str) -> FlowNode {
    FlowNode {
        id: id.into(),
        kind: "exec".into(),
        title: id.into(),
        x: 0.,
        y: 0.,
        config: json!({
            "cli":"claude","providerId":"old-provider","model":"retired-model",
            "prompt":"生成资料","permission":"plan","timeoutSec":1800
        }),
    }
}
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
fn chain() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({"maxRunMinutes":120})),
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
    c.execute_batch(
        r#"
        PRAGMA foreign_keys=ON;
        CREATE TABLE project(id TEXT PRIMARY KEY, type TEXT NOT NULL, rootUri TEXT NOT NULL);
        INSERT INTO project VALUES('p','code','.');
        CREATE TABLE cli_sdk(id TEXT PRIMARY KEY, enabled INTEGER, installState TEXT);
        INSERT INTO cli_sdk VALUES('grok',1,'installed');
        CREATE TABLE setting_default(scope TEXT, key TEXT, value TEXT, updatedAt INTEGER, PRIMARY KEY(scope,key));
        CREATE TABLE provider(id TEXT PRIMARY KEY, name TEXT, protocol TEXT, disabled INTEGER, headersJson TEXT, fingerprintJson TEXT, apiMode TEXT, sortOrder INTEGER, createdAt INTEGER);
        CREATE TABLE provider_key(id TEXT PRIMARY KEY, providerId TEXT, alias TEXT, secretRef TEXT, masked TEXT, enabled INTEGER, protocol TEXT, modelsJson TEXT, scopeSource TEXT, probedAt INTEGER, createdAt INTEGER);
        CREATE TABLE provider_endpoint(id TEXT PRIMARY KEY, providerId TEXT, protocol TEXT, baseUrl TEXT, enabled INTEGER, createdAt INTEGER);
        CREATE TABLE model(id TEXT PRIMARY KEY, providerId TEXT, modelId TEXT, displayName TEXT, text INTEGER, vision INTEGER, imageGen INTEGER, effortsJson TEXT, defaultEffort TEXT, contextWindow INTEGER, maxTokens INTEGER, sortOrder INTEGER, createdAt INTEGER);
        INSERT INTO provider VALUES('p','Fixture','openai',0,NULL,NULL,'Chat',0,0);
        INSERT INTO provider_key VALUES('k','p','Fixture',NULL,'fixture',1,'',NULL,NULL,NULL,0);
        INSERT INTO provider_endpoint VALUES('ep','p','openai','https://example.invalid/v1',1,0);
        INSERT INTO model VALUES('row-m','p','fixture-model','Fixture model',1,0,0,'{"low":"low","high":"high"}','low',32768,4096,0,0);
        "#,
    )
    .unwrap();
    agent_workbench_lib::commands::execution::ensure_schema(&c).unwrap();
    store::ensure_schema(&c).unwrap();
    c.execute(
        "INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','隔离测试','.',0,0)",
        [],
    )
    .unwrap();
    c
}
fn publish(c: &Connection) -> FlowDetail {
    let saved = flow::save(
        c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: "CR-222 重试改配".into(),
            description: String::new(),
            revision: 0,
            definition: chain(),
        },
    )
    .unwrap();
    flow::publish(c, "p", &saved.summary.id, saved.summary.revision).unwrap()
}
fn new_run(c: &Connection) -> String {
    let f = publish(c);
    let id = run::create(c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(c, "p", &id).unwrap();
    id
}
fn node_row<'a>(detail: &'a RunDetail, node_id: &str) -> &'a NodeRun {
    detail.nodes.iter().find(|n| n.node_id == node_id).unwrap()
}
fn override_for(node_id: &str) -> NodeExecutorOverride {
    NodeExecutorOverride {
        node_id: node_id.into(),
        cli: "grok".into(),
        provider_id: "p".into(),
        model: "fixture-model".into(),
        effort: "high".into(),
        permission: Some("default".into()),
    }
}
fn fail_a(c: &Connection, id: &str) {
    let detail = run::get(c, "p", id).unwrap();
    let a = node_row(&detail, "a");
    run::update_node(
        c,
        "p",
        id,
        &a.id,
        "failed",
        Some("exec_failed：模拟失败"),
        None,
        None,
    )
    .unwrap();
    let detail = run::advance(c, "p", id).unwrap();
    assert_eq!(detail.summary.status, "failed");
}
fn succeed_a_fail_b(c: &Connection, id: &str) {
    let detail = run::get(c, "p", id).unwrap();
    let a = node_row(&detail, "a");
    run::update_node(c, "p", id, &a.id, "succeeded", None, None, Some("{}")).unwrap();
    let detail = run::advance(c, "p", id).unwrap();
    let b = node_row(&detail, "b");
    assert_eq!(b.status, "running");
    run::update_node(
        c,
        "p",
        id,
        &b.id,
        "failed",
        Some("exec_failed：模拟失败"),
        None,
        None,
    )
    .unwrap();
    let detail = run::advance(c, "p", id).unwrap();
    assert_eq!(detail.summary.status, "failed");
}

#[test]
fn retry_with_override_applies_from_new_attempt_without_touching_version_or_history() {
    let c = setup();
    let id = new_run(&c);
    fail_a(&c, &id);
    let before = run::get(&c, "p", &id).unwrap();
    let reset: BTreeSet<String> = ["a".to_string()].into_iter().collect();
    let overrides = vec![override_for("a")];
    // 旧模型已不可用：不改配时校验失败；本次改配后可执行。
    assert!(runtime::preflight_retry(&c, "p", &before, &reset, &[]).is_err());
    runtime::preflight_retry(&c, "p", &before, &reset, &overrides).unwrap();

    run::retry(&c, "p", &id, "a", "retry", &overrides).unwrap();
    let after = run::get(&c, "p", &id).unwrap();
    assert_eq!(after.summary.status, "running");
    let latest = node_row(&after, "a");
    assert_eq!(latest.attempt, 2);
    assert_eq!(latest.status, "pending");
    assert_eq!(latest.config["cli"], "grok");
    assert_eq!(latest.config["providerId"], "p");
    assert_eq!(latest.config["model"], "fixture-model");
    assert_eq!(latest.config["effort"], "high");
    assert_eq!(latest.config["permission"], "default");
    assert_eq!(latest.config["prompt"], "生成资料");
    // 历史尝试与发布版本定义保持原配置。
    let first = after
        .history
        .iter()
        .find(|n| n.node_id == "a" && n.attempt == 1)
        .unwrap();
    assert_eq!(first.config["cli"], "claude");
    assert_eq!(first.config["model"], "retired-model");
    assert_eq!(first.config["permission"], "plan");
    let spec = after.definition.nodes.iter().find(|n| n.id == "a").unwrap();
    assert_eq!(spec.config["cli"], "claude");
    assert_eq!(spec.config["model"], "retired-model");
    // b 未被重跑，仍为 blocked 原配置。
    assert_eq!(node_row(&after, "b").config["model"], "retired-model");
    let rows: i64 = c
        .query_row("SELECT COUNT(*) FROM orchestration_run_node_executor WHERE projectId='p' AND runId=?1 AND nodeId='a' AND fromAttempt=2", [&id], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1);
}

#[test]
fn retry_rejects_unavailable_and_non_target_overrides_without_creating_attempt() {
    let c = setup();
    let id = new_run(&c);
    fail_a(&c, &id);
    let mut bad_cli = override_for("a");
    bad_cli.cli = "unknown-cli".into();
    let error = run::retry(&c, "p", &id, "a", "retry", &[bad_cli]).unwrap_err();
    assert!(error.contains("unknownExecutor"), "{error}");
    let mut bad_effort = override_for("a");
    bad_effort.effort = "turbo".into();
    let error = run::retry(&c, "p", &id, "a", "retry", &[bad_effort]).unwrap_err();
    assert!(error.contains("思考档位"), "{error}");
    // 覆盖不在本次重跑集合内的节点（b 未失败、end 非执行节点）均被拒绝。
    let error = run::retry(&c, "p", &id, "a", "retry", &[override_for("b")]).unwrap_err();
    assert!(error.contains("只能为本次将重新执行的节点"), "{error}");
    let error = run::retry(&c, "p", &id, "a", "retry", &[override_for("end")]).unwrap_err();
    assert!(error.contains("只能为本次将重新执行的节点"), "{error}");
    let detail = run::get(&c, "p", &id).unwrap();
    assert_eq!(detail.summary.status, "failed");
    assert_eq!(node_row(&detail, "a").attempt, 1);
    assert_eq!(node_row(&detail, "a").config["model"], "retired-model");
    let count: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM orchestration_run_node_executor WHERE projectId='p' AND runId=?1",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0, "失败改配不留下任何覆盖行");
}

#[test]
fn continue_with_override_ignores_stale_model_of_already_succeeded_nodes() {
    let c = setup();
    let id = new_run(&c);
    succeed_a_fail_b(&c, &id);
    let before = run::get(&c, "p", &id).unwrap();
    assert_eq!(node_row(&before, "a").status, "succeeded");
    assert_eq!(node_row(&before, "b").status, "failed");
    let overrides = vec![override_for("b")];
    // 全量 preflight 会被已成功节点 a 的旧模型阻断；重试校验只看本次续跑节点 b（已改配）。
    assert!(runtime::preflight_current(&c, "p", &before.definition).is_err());
    let reset: BTreeSet<String> = ["b".to_string()].into_iter().collect();
    runtime::preflight_retry(&c, "p", &before, &reset, &overrides).unwrap();

    run::continue_run(&c, "p", &id, &overrides).unwrap();
    let after = run::get(&c, "p", &id).unwrap();
    assert_eq!(after.summary.status, "running");
    let b = node_row(&after, "b");
    assert_eq!(b.attempt, 2);
    assert_eq!(b.config["cli"], "grok");
    assert_eq!(b.config["model"], "fixture-model");
    let a = node_row(&after, "a");
    assert_eq!(a.attempt, 1);
    assert_eq!(a.status, "succeeded");
    assert_eq!(a.config["cli"], "claude");
    assert_eq!(a.config["model"], "retired-model");
    assert_eq!(
        after
            .definition
            .nodes
            .iter()
            .find(|n| n.id == "b")
            .unwrap()
            .config["model"],
        "retired-model"
    );
}
