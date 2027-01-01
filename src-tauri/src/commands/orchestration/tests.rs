use super::*;
use serde_json::json;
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
fn edge(id: &str, from: &str, to: &str, condition: Option<&str>) -> FlowEdge {
    FlowEdge {
        id: id.into(),
        from: from.into(),
        to: to.into(),
        condition: condition.map(str::to_string),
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
fn simple() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            node("end", "end", json!({})),
        ],
        edges: vec![edge("se", "start", "end", None)],
    }
}
fn setup() -> Connection {
    let c = store::test_db();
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
fn finish(c: &Connection, rid: &str, id: &str, status: &str, output: &str) {
    let r = run::get(c, "p", rid).unwrap();
    let n = r.nodes.iter().find(|n| n.node_id == id).unwrap();
    run::update_node(c, "p", rid, &n.id, status, None, None, Some(output)).unwrap();
}

#[test]
fn executable_input_uses_final_artifact_references_not_inline_context() {
    let workspace = std::env::temp_dir().join(format!("cr136-handoff-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&workspace).unwrap();
    let root = files::root(workspace.to_str().unwrap()).unwrap();
    let conn = setup();
    let mut definition = simple();
    let mut consumer = exec("consumer");
    consumer.config["inputFiles"] = json!(["fixture.md"]);
    definition.nodes.splice(1..1, [exec("upstream"), consumer]);
    definition.edges = vec![
        edge("start-up", "start", "upstream", None),
        edge("up-down", "upstream", "consumer", None),
        edge("down-end", "consumer", "end", None),
    ];
    let flow = publish(&conn, definition.clone(), "CLI 引用交接");
    let original_file = "固定内容，不应进入提示词";
    std::fs::write(root.join("fixture.md"), original_file).unwrap();
    let snapshots = files::snapshots(root.to_str().unwrap(), &definition).unwrap();
    std::fs::write(root.join("fixture.md"), "文件后续变化").unwrap();
    let run_id = run::create(&conn, "p", &flow.summary.id, "manual", None, snapshots).unwrap();
    run::advance(&conn, "p", &run_id).unwrap();
    let large = "上游正文".repeat(52_000);
    assert!(large.len() > 512 * 1024);
    finish(&conn, &run_id, "upstream", "succeeded", &large);
    let mut detail = run::advance(&conn, "p", &run_id).unwrap();
    let next = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "consumer")
        .unwrap();
    let (text, consumed) = run::referenced_input(
        &root,
        &run_id,
        run::node_sources(&conn, &detail, next).unwrap(),
    )
    .unwrap();
    assert!(text.len() < 2048 && !text.contains("上游正文") && !text.contains(original_file));
    for (index, expected) in [large.as_str(), original_file].into_iter().enumerate() {
        let path = consumed[index]["handoff"]["path"].as_str().unwrap();
        assert!(text.contains(path));
        assert_eq!(std::fs::read_to_string(root.join(path)).unwrap(), expected);
        assert!(consumed[index].get("content").is_none());
    }
    let reference = consumed[0]["handoff"].clone();
    let upstream = detail
        .nodes
        .iter_mut()
        .find(|node| node.node_id == "upstream")
        .unwrap();
    upstream.artifact = Some(json!({"handoff":reference}));
    let next = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "consumer")
        .unwrap();
    let (_, reused) = run::referenced_input(
        &root,
        &run_id,
        run::node_sources(&conn, &detail, next).unwrap(),
    )
    .unwrap();
    assert_eq!(reused[0]["handoff"], reference);
    let path = reference["path"].as_str().unwrap();
    std::fs::write(root.join(path), "被修改").unwrap();
    assert!(run::referenced_input(
        &root,
        &run_id,
        run::node_sources(&conn, &detail, next).unwrap()
    )
    .unwrap_err()
    .contains("不一致"));
    assert!(files::verify_handoff(
        &root,
        "another-run",
        &serde_json::from_value(reference).unwrap(),
        &large
    )
    .unwrap_err()
    .contains("不属于本次运行"));
    std::fs::remove_dir_all(workspace).unwrap();
}

fn parallel_v2() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            node("split", "branch", json!({"mode":"parallel"})),
            exec("left"),
            exec("right"),
            node("merge", "join", json!({"mode":"local"})),
            node("gate", "human", json!({"passRule":"人工核对"})),
            node("end", "end", json!({})),
        ],
        edges: vec![
            edge("s-b", "start", "split", None),
            edge("b-l", "split", "left", None),
            edge("b-r", "split", "right", None),
            edge("l-m", "left", "merge", None),
            edge("r-m", "right", "merge", None),
            edge("m-g", "merge", "gate", None),
            edge("g-e", "gate", "end", None),
        ],
    }
}

#[test]
fn v2_parallel_join_waits_for_both_and_human_decision_releases_successor() {
    let conn = setup();
    let definition = parallel_v2();
    assert!(flow::validate(&definition).is_empty());
    let flow = publish(&conn, definition, "v2 并行与人工门");
    let id = run::create(&conn, "p", &flow.summary.id, "manual", None, json!({})).unwrap();
    let started = run::advance(&conn, "p", &id).unwrap();
    for branch in ["left", "right"] {
        assert_eq!(
            started
                .nodes
                .iter()
                .find(|node| node.node_id == branch)
                .unwrap()
                .status,
            "ready"
        );
    }
    finish(&conn, &id, "left", "succeeded", "left evidence");
    let waiting = run::advance(&conn, "p", &id).unwrap();
    assert_eq!(
        waiting
            .nodes
            .iter()
            .find(|node| node.node_id == "merge")
            .unwrap()
            .status,
        "pending"
    );
    finish(&conn, &id, "right", "succeeded", "right evidence");
    let gated = run::advance(&conn, "p", &id).unwrap();
    let gate = gated
        .nodes
        .iter()
        .find(|node| node.node_id == "gate")
        .unwrap();
    assert_eq!(gate.status, "waiting_human");
    assert_eq!(
        gated
            .nodes
            .iter()
            .find(|node| node.node_id == "end")
            .unwrap()
            .status,
        "pending"
    );
    let decided =
        run::decide_end(&conn, "p", &id, &gate.id, "succeeded", "已核对两路证据").unwrap();
    assert_eq!(decided.summary.status, "succeeded");
    assert!(decided
        .events
        .iter()
        .any(|event| event["type"] == "human_gate_decided"));
    assert!(run::decide_end(&conn, "p", &id, &gate.id, "failed", "迟到决定").is_err());
}

#[test]
fn v2_parallel_branch_failure_blocks_join_and_gate() {
    let conn = setup();
    let flow = publish(&conn, parallel_v2(), "v2 并行失败");
    let id = run::create(&conn, "p", &flow.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&conn, "p", &id).unwrap();
    finish(&conn, &id, "left", "failed", "failed evidence");
    finish(&conn, &id, "right", "succeeded", "right evidence");
    let failed = run::advance(&conn, "p", &id).unwrap();
    assert_eq!(failed.summary.status, "failed");
    assert_eq!(
        failed
            .nodes
            .iter()
            .find(|node| node.node_id == "gate")
            .unwrap()
            .status,
        "blocked"
    );
}

#[test]
fn v2_model_join_uses_cli_validation_and_forwards_only_its_result() {
    let conn = setup();
    let mut definition = parallel_v2();
    definition
        .nodes
        .iter_mut()
        .find(|node| node.id == "merge")
        .unwrap()
        .config = json!({"mode":"model"});
    assert!(flow::validate(&definition)
        .iter()
        .any(|issue| issue.focus.as_deref() == Some("merge") && issue.code == "REQUIRED"));
    let config = exec("model").config;
    definition
        .nodes
        .iter_mut()
        .find(|node| node.id == "merge")
        .unwrap()
        .config = config;
    definition
        .nodes
        .iter_mut()
        .find(|node| node.id == "merge")
        .unwrap()
        .config["mode"] = json!("model");
    definition.nodes.insert(6, exec("consumer"));
    definition
        .edges
        .iter_mut()
        .find(|item| item.id == "g-e")
        .unwrap()
        .to = "consumer".into();
    definition.edges.push(edge("c-e", "consumer", "end", None));
    assert_eq!(plan_executors(&definition).len(), 4);
    let flow = publish(&conn, definition, "v2 模型汇总输入");
    let id = run::create(&conn, "p", &flow.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&conn, "p", &id).unwrap();
    finish(&conn, &id, "left", "succeeded", "raw left");
    finish(&conn, &id, "right", "succeeded", "raw right");
    let merging = run::advance(&conn, "p", &id).unwrap();
    let merge = merging
        .nodes
        .iter()
        .find(|node| node.node_id == "merge")
        .unwrap();
    assert_eq!(merge.status, "ready");
    let input = run::node_input(&conn, &merging, merge).unwrap().0;
    assert!(input.contains("raw left") && input.contains("raw right"));
    finish(&conn, &id, "merge", "succeeded", "merged evidence");
    let gated = run::advance(&conn, "p", &id).unwrap();
    let gate = gated
        .nodes
        .iter()
        .find(|node| node.node_id == "gate")
        .unwrap();
    let after = run::decide_end(&conn, "p", &id, &gate.id, "succeeded", "ok").unwrap();
    let consumer = after
        .nodes
        .iter()
        .find(|node| node.node_id == "consumer")
        .unwrap();
    let input = run::node_input(&conn, &after, consumer).unwrap().0;
    assert!(input.contains("merged evidence"));
    assert!(!input.contains("raw left"));
}

#[test]
fn explicit_source_action_works_for_all_template_sources_and_requires_frozen_input() {
    // CR-143以显式用途决定源码输入，替代旧SYSTEM_SOURCE_SCOPE方向限制。
    // 源码捕获缺失仍必须失败，不能因模板通用而绕过受检输入。
    for direction in ["forward", "reverse"] {
        let conn = setup();
        let mut definition = simple();
        definition.direction = direction.into();
        definition.nodes.insert(
            1,
            node("freeze", "system", json!({"action":"source_manifest"})),
        );
        definition.edges = vec![
            edge("s-f", "start", "freeze", None),
            edge("f-e", "freeze", "end", None),
        ];
        assert!(definition.uses_project_source());
        assert!(flow::validate(&definition).is_empty());
        let flow = publish(&conn, definition, "本次显式源码清单");
        let id = run::create(&conn, "p", &flow.summary.id, "manual", None, json!({})).unwrap();
        let failed = run::advance(&conn, "p", &id).unwrap();
        assert_eq!(failed.summary.status, "failed");
        let snapshots = json!({"__sourceScope":{"manifestHash":"frozen-hash","fileCount":2,"excludedDirs":["docs"]}});
        let id = run::create(&conn, "p", &flow.summary.id, "manual", None, snapshots).unwrap();
        let finished = run::advance(&conn, "p", &id).unwrap();
        assert_eq!(finished.summary.status, "succeeded");
        let local = finished
            .nodes
            .iter()
            .find(|node| node.node_id == "freeze")
            .unwrap();
        assert!(local.output.as_deref().unwrap().contains("frozen-hash"));
        assert!(finished
            .nodes
            .iter()
            .all(|node| node.execution_task_id.is_none()));
    }
}

#[test]
fn v2_parallel_validation_rejects_boolean_edges_and_excessive_routes() {
    let mut definition = parallel_v2();
    definition.edges[1].condition = Some("true".into());
    assert!(flow::validate(&definition)
        .iter()
        .any(|issue| issue.code == "PARALLEL_BRANCH"));
    definition.edges[1].condition = None;
    definition.nodes[1].config =
        json!({"mode":"conditional","source":"start","expression":"ok == true"});
    assert!(flow::validate(&definition)
        .iter()
        .any(|issue| issue.code == "BRANCH"));
}

fn waiting_end(c: &Connection, name: &str) -> RunDetail {
    let mut def = simple();
    def.nodes[1].config = json!({"status":"waiting_human"});
    let f = publish(c, def, name);
    let id = run::create(c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let detail = run::advance(c, "p", &id).unwrap();
    assert_eq!(detail.summary.status, "waiting_human");
    detail
}

#[test]
fn end_human_decision_is_atomic_audited_and_first_decision_wins() {
    let c = setup();
    let detail = waiting_end(&c, "结束人工确认");
    let rid = &detail.summary.id;
    let nid = &detail.nodes[1].id;
    let result = run::decide_end(&c, "p", rid, nid, "succeeded", " 已核对成果 ").unwrap();
    assert_eq!(result.summary.status, "succeeded");
    assert!(result.summary.ended_at.is_some());
    assert_eq!(result.nodes[1].status, "succeeded");
    let output: Value = serde_json::from_str(result.nodes[1].output.as_ref().unwrap()).unwrap();
    assert_eq!(output["humanDecision"]["status"], "succeeded");
    assert_eq!(output["humanDecision"]["reason"], "已核对成果");
    assert_eq!(output["humanDecision"]["decidedBy"], "local-user");
    assert!(output["humanDecision"]["decidedAt"].as_i64().unwrap() > 0);
    assert_eq!(
        result
            .events
            .iter()
            .filter(|e| e["type"] == "end_human_decided")
            .count(),
        1
    );
    assert!(result
        .events
        .iter()
        .any(|e| e["type"] == "notification_available" && e["payload"]["read"] == false));
    assert!(run::decide_end(&c, "p", rid, nid, "failed", "改写首次决定").is_err());
    let again = run::get(&c, "p", rid).unwrap();
    assert_eq!(again.nodes[1].output, result.nodes[1].output);
    assert_eq!(again.events.len(), result.events.len());
}

#[test]
fn end_human_decisions_wait_for_other_ends_and_preserve_failure() {
    let c = setup();
    let def = FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            node("one", "end", json!({"status":"waiting_human"})),
            node("two", "end", json!({"status":"waiting_human"})),
        ],
        edges: vec![
            edge("s1", "start", "one", None),
            edge("s2", "start", "two", None),
        ],
    };
    let f = publish(&c, def, "双结束人工确认");
    let rid = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let detail = run::advance(&c, "p", &rid).unwrap();
    let first = run::decide_end(
        &c,
        "p",
        &rid,
        &detail.nodes[1].id,
        "succeeded",
        "第一项通过",
    )
    .unwrap();
    assert_eq!(first.summary.status, "waiting_human");
    assert!(first.summary.ended_at.is_none());
    assert!(run::decide_end(&c, "p", &rid, &detail.nodes[1].id, "failed", "重复决定").is_err());
    let second =
        run::decide_end(&c, "p", &rid, &detail.nodes[2].id, "failed", "第二项未通过").unwrap();
    assert_eq!(second.summary.status, "failed");
    assert_eq!(second.nodes[1].status, "succeeded");
    assert_eq!(second.nodes[2].status, "failed");
    assert_eq!(
        second
            .events
            .iter()
            .filter(|e| e["type"] == "end_human_decided")
            .count(),
        2
    );
}

#[test]
fn end_human_decision_rejects_invalid_authority_cancel_and_stale_attempt() {
    let c = setup();
    let detail = waiting_end(&c, "结束确认边界");
    let rid = &detail.summary.id;
    let nid = &detail.nodes[1].id;
    for (status, reason) in [
        ("pass", "理由"),
        ("succeeded", " "),
        ("failed", &"字".repeat(6000)),
    ] {
        assert!(run::decide_end(&c, "p", rid, nid, status, reason).is_err());
    }
    assert!(run::decide_end(&c, "p", rid, &detail.nodes[0].id, "succeeded", "错误节点").is_err());
    c.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('q',1,'local-user','隔离测试','.',0,0)", []).unwrap();
    assert!(run::decide_end(&c, "q", rid, nid, "succeeded", "跨项目").is_err());
    c.execute(
        "UPDATE orchestration_authorization SET enabled=0 WHERE projectId='p'",
        [],
    )
    .unwrap();
    assert!(run::decide_end(&c, "p", rid, nid, "succeeded", "撤销授权")
        .unwrap_err()
        .contains("permission_denied"));
    c.execute(
        "UPDATE orchestration_authorization SET enabled=1 WHERE projectId='p'",
        [],
    )
    .unwrap();
    let before = run::get(&c, "p", rid).unwrap();
    assert_eq!(before.nodes[1].status, "waiting_human");
    assert!(!before
        .events
        .iter()
        .any(|e| e["type"] == "end_human_decided"));
    run::cancel(&c, "p", rid).unwrap();
    assert!(run::decide_end(&c, "p", rid, nid, "succeeded", "取消后迟到").is_err());
    run::retry(&c, "p", rid, "end", "retry", &[]).unwrap();
    let retried = run::advance(&c, "p", rid).unwrap();
    assert_eq!(retried.summary.status, "waiting_human");
    assert_eq!(retried.nodes[1].attempt, 2);
    assert!(run::decide_end(&c, "p", rid, nid, "succeeded", "旧尝试迟到").is_err());
    let done =
        run::decide_end(&c, "p", rid, &retried.nodes[1].id, "failed", "本次确认失败").unwrap();
    assert_eq!(done.summary.status, "failed");
    assert_eq!(done.history[0].status, "cancelled");
}

#[test]
fn end_human_decision_rolls_back_if_audit_cannot_be_saved() {
    let c = setup();
    let detail = waiting_end(&c, "结束事务回滚");
    c.execute_batch("CREATE TRIGGER test_end_event_failure BEFORE INSERT ON orchestration_event WHEN NEW.eventType='end_human_decided' BEGIN SELECT RAISE(ABORT,'合成审计写入失败'); END;").unwrap();
    assert!(run::decide_end(
        &c,
        "p",
        &detail.summary.id,
        &detail.nodes[1].id,
        "succeeded",
        "核对完成"
    )
    .is_err());
    let after = run::get(&c, "p", &detail.summary.id).unwrap();
    assert_eq!(after.summary.status, "waiting_human");
    assert_eq!(after.nodes[1].status, "waiting_human");
    assert_eq!(after.nodes[1].output, detail.nodes[1].output);
    assert_eq!(after.events.len(), detail.events.len());
}

fn waiting_review(c: &Connection, end_status: &str) -> RunDetail {
    let config = json!({"members":[
        {"id":"a","cli":"claude","providerId":"p","model":"m","role":"正确性"},
        {"id":"b","cli":"codex","providerId":"p","model":"m","role":"安全"}
    ],"rounds":1,"rule":"human"});
    let def = FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("s", "start", json!({})),
            node("r", "review", config.clone()),
            node("e", "end", json!({"status":end_status})),
        ],
        edges: vec![edge("sr", "s", "r", None), edge("re", "r", "e", None)],
    };
    let flow = publish(c, def, "人工评审通知");
    let id = run::create(c, "p", &flow.summary.id, "manual", None, json!({})).unwrap();
    let detail = run::advance(c, "p", &id).unwrap();
    let node_id = &detail.nodes[1].id;
    for round in 0..2 {
        let review::ReviewAction::Calls { calls, .. } =
            review::advance(c, "p", &id, node_id, &config, "冻结评审输入", 100 + round).unwrap()
        else {
            panic!("预期冻结的成员请求")
        };
        for call in calls {
            review::submit_reply(
                c,
                "p",
                &call.session_id,
                review::ReviewReply {
                    request_id: call.request_id,
                    text: json!({"verdict":"pass","reasons":["合成评审通过"],"issues":[],"stance":"agree"}).to_string(),
                    tokens: Some(10),
                    cost: Some(0.001),
                    failure_class: None,
                    reason: None,
                    execution_task_id: None,
                    execution_attempt_id: None,
                },
                110 + round,
            )
            .unwrap();
        }
    }
    assert!(matches!(
        review::advance(c, "p", &id, node_id, &config, "冻结评审输入", 120).unwrap(),
        review::ReviewAction::WaitingHuman { .. }
    ));
    run::update_node(c, "p", &id, node_id, "waiting_human", None, None, None).unwrap();
    run::set_status(c, "p", &id, "waiting_human", Some("等待人工终裁")).unwrap();
    run::notification_available(c, "p", &id, "waiting_human").unwrap();
    run::get(c, "p", &id).unwrap()
}

#[test]
fn review_human_decision_and_terminal_notification_are_atomic_and_not_repeated() {
    for status in ["succeeded", "failed"] {
        let c = setup();
        let before = waiting_review(&c, status);
        let id = &before.summary.id;
        let node_id = &before.nodes[1].id;
        let decided = decide_review(&c, "p", id, node_id, "pass", "核对后确认").unwrap();
        assert_eq!(decided.summary.status, status);
        let session = review::get(&c, "p", node_id).unwrap().unwrap();
        assert_eq!(
            session.human_decision.as_ref().unwrap().reason,
            "核对后确认"
        );
        assert_eq!(session.messages.len(), 4);
        assert!(session
            .conclusion
            .unwrap()
            .votes
            .iter()
            .all(|v| v.verdict == "pass"));
        let notifications: Vec<_> = decided
            .events
            .iter()
            .filter(|e| e["type"] == "notification_available")
            .collect();
        assert_eq!(notifications.len(), 2);
        assert_eq!(
            notifications.last().unwrap()["payload"],
            json!({"status":status,"read":false})
        );
        assert!(!run::notification_available(&c, "p", id, status).unwrap());
        assert!(decide_review(&c, "p", id, node_id, "fail", "覆盖首次决定").is_err());
        assert_eq!(
            run::get(&c, "p", id).unwrap().events.len(),
            decided.events.len()
        );
    }
}

#[test]
fn review_human_decision_rolls_back_protocol_and_run_if_notification_fails() {
    let c = setup();
    let before = waiting_review(&c, "succeeded");
    let id = &before.summary.id;
    let node_id = &before.nodes[1].id;
    let session_before = review::get(&c, "p", node_id).unwrap().unwrap();
    c.execute_batch("CREATE TRIGGER test_notification_failure BEFORE INSERT ON orchestration_event WHEN NEW.eventType='notification_available' BEGIN SELECT RAISE(ABORT,'合成通知写入失败'); END;").unwrap();
    let error = decide_review(&c, "p", id, node_id, "pass", "核对通过").unwrap_err();
    assert!(error.contains("合成通知写入失败"));
    let after = run::get(&c, "p", id).unwrap();
    assert_eq!(after.summary.status, "waiting_human");
    assert_eq!(after.nodes[1].status, "waiting_human");
    assert_eq!(after.nodes[2].status, "pending");
    assert_eq!(after.events.len(), before.events.len());
    let session_after = review::get(&c, "p", node_id).unwrap().unwrap();
    assert_eq!(session_after.phase, "waiting_human");
    assert!(session_after.human_decision.is_none());
    assert_eq!(session_after.revision, session_before.revision);
    let decision_events: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM orchestration_review_event WHERE eventType='human_decided'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(decision_events, 0);
}

#[test]
fn project_parallelism_uses_lowest_active_version_and_releases_finished_limits() {
    let c = setup();
    let mut small = simple();
    small.nodes[0].config = json!({"parallelism":2,"overlap":"queue","queueLimit":2});
    let mut large = simple();
    large.nodes[0].config = json!({"parallelism":8});
    let a = publish(&c, small, "两个槽");
    let b = publish(&c, large, "八个槽");
    let ar = run::create(&c, "p", &a.summary.id, "manual", None, json!({})).unwrap();
    let br = run::create(&c, "p", &b.summary.id, "manual", None, json!({})).unwrap();
    assert_eq!(runtime::project_parallelism(&c, "p", 8).unwrap(), 2);
    run::set_status(&c, "p", &ar, "waiting_human", None).unwrap();
    assert_eq!(runtime::project_parallelism(&c, "p", 8).unwrap(), 2);
    run::set_status(&c, "p", &ar, "stopping", None).unwrap();
    assert_eq!(runtime::project_parallelism(&c, "p", 8).unwrap(), 2);
    // 排队项仍固定低限制，但在真正激活前不限制当前正在执行的其它流程。
    let queued = run::create(&c, "p", &a.summary.id, "manual", None, json!({})).unwrap();
    assert_eq!(run::get(&c, "p", &queued).unwrap().summary.status, "queued");
    run::set_status(&c, "p", &ar, "cancelled", None).unwrap();
    assert_eq!(runtime::project_parallelism(&c, "p", 2).unwrap(), 8);
    run::set_status(&c, "p", &queued, "running", None).unwrap();
    assert_eq!(runtime::project_parallelism(&c, "p", 8).unwrap(), 2);
    run::set_status(&c, "p", &queued, "succeeded", None).unwrap();
    run::set_status(&c, "p", &br, "succeeded", None).unwrap();
    assert_eq!(runtime::project_parallelism(&c, "p", 3).unwrap(), 3);
}

#[test]
fn restart_closes_unstarted_review_calls_even_when_another_end_waits_for_human() {
    let c = setup();
    let def = FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("s", "start", json!({})),
            node(
                "r",
                "review",
                json!({"members":[{"id":"a","cli":"claude","providerId":"p","model":"m","role":"a"},{"id":"b","cli":"codex","providerId":"p","model":"m","role":"b"}],"rounds":1,"rule":"all_pass"}),
            ),
            node("e", "end", json!({})),
            node("h", "end", json!({"status":"waiting_human"})),
        ],
        edges: vec![
            edge("sr", "s", "r", None),
            edge("re", "r", "e", None),
            edge("sh", "s", "h", None),
        ],
    };
    let f = publish(&c, def, "评审等槽中断");
    let rid = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let detail = run::advance(&c, "p", &rid).unwrap();
    assert_eq!(detail.summary.status, "waiting_human");
    let review_node = &detail.nodes[1];
    let action = review::advance(
        &c,
        "p",
        &rid,
        &review_node.id,
        &review_node.config,
        "冻结输入",
        crate::models::now_ms(),
    )
    .unwrap();
    assert!(matches!(action, review::ReviewAction::Calls { .. }));
    assert_eq!(review_node.status, "ready");
    assert!(review_node.started_at.is_none());
    scheduler::recover(&c).unwrap();
    let recovered = run::get(&c, "p", &rid).unwrap();
    assert_eq!(recovered.nodes[1].status, "failed");
    assert_eq!(recovered.nodes[2].status, "blocked");
    assert_eq!(recovered.nodes[3].status, "waiting_human");
    let protocol = review::get(&c, "p", &review_node.id).unwrap().unwrap();
    assert!(protocol.pending_calls.is_empty());
    assert_eq!(protocol.messages.len(), 0);
    assert!(recovered.nodes[1].execution_task_id.is_none());
    let decided = run::decide_end(
        &c,
        "p",
        &rid,
        &detail.nodes[3].id,
        "succeeded",
        "已核对独立分支",
    )
    .unwrap();
    assert_eq!(decided.summary.status, "failed");
}

#[test]
fn topology_checks_cycle_orphan_missing_edge_and_duplicate_start() {
    let mut def = simple();
    assert!(flow::validate(&def).is_empty());
    def.edges.push(edge("cycle", "end", "start", None));
    assert!(flow::validate(&def).iter().any(|i| i.code == "CYCLE"));
    let mut def = simple();
    def.nodes.push(node("lost", "join", json!({})));
    assert!(flow::validate(&def)
        .iter()
        .any(|i| i.code == "UNREACHABLE" && i.focus.as_deref() == Some("lost")));
    let mut def = simple();
    def.edges[0].to = "missing".into();
    assert!(flow::validate(&def)
        .iter()
        .any(|i| i.code == "EDGE_ENDPOINT"));
    let mut def = simple();
    def.nodes.push(node("another", "start", json!({})));
    assert!(flow::validate(&def).iter().any(|i| i.code == "START"));
}

#[test]
fn migration_versions_project_and_snapshot_constraints() {
    let c = setup();
    store::ensure_schema(&c).unwrap();
    let a = publish(&c, simple(), "A");
    let b = publish(&c, simple(), "B");
    let version = a.summary.published_version_id.unwrap();
    assert!(c
        .execute(
            "UPDATE orchestration_flow_version SET definitionHash='x' WHERE id=?1",
            [&version]
        )
        .is_err());
    assert!(c
        .execute(
            "UPDATE orchestration_flow SET publishedVersionId=?1 WHERE id=?2",
            params![version, b.summary.id]
        )
        .is_err());
    assert!(flow::get(&c, "q", &a.summary.id).is_err());
    let id = run::create(&c, "p", &a.summary.id, "manual", None, json!({"start":[]})).unwrap();
    assert!(c
        .execute(
            "UPDATE orchestration_run SET inputSnapshotsJson='{}' WHERE id=?1",
            [&id]
        )
        .is_err());
    assert!(c
        .execute(
            "UPDATE orchestration_run SET projectId='q' WHERE id=?1",
            [&id]
        )
        .is_err());
    let result = run::advance(&c, "p", &id).unwrap();
    assert_eq!(result.summary.status, "succeeded");
    assert!(c
        .execute(
            "UPDATE orchestration_node_run SET outputText='replaced' WHERE id=?1",
            [&result.nodes[0].id]
        )
        .is_err());
    assert!(c
        .execute("UPDATE orchestration_event SET eventType='replaced'", [])
        .is_err());
}

#[test]
fn full_parallel_join_review_reject_routes_rework_and_shared_join() {
    let c = setup();
    let review_config = json!({"members":[{"id":"a","cli":"claude","providerId":"provider","model":"m","role":"正确性"},{"id":"b","cli":"claude","providerId":"provider","model":"m","role":"安全"}],"rounds":1,"rule":"all_pass"});
    let def = FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            exec("a"),
            exec("b"),
            node("join", "join", json!({})),
            node("review", "review", review_config),
            node(
                "route",
                "branch",
                json!({"source":"review","expression":"verdict == \"pass\""}),
            ),
            exec("accepted"),
            exec("rework"),
            node("merge", "join", json!({})),
            node("end", "end", json!({})),
        ],
        edges: vec![
            edge("sa", "start", "a", None),
            edge("sb", "start", "b", None),
            edge("aj", "a", "join", None),
            edge("bj", "b", "join", None),
            edge("jr", "join", "review", None),
            edge("rb", "review", "route", None),
            edge("yes", "route", "accepted", Some("true")),
            edge("no", "route", "rework", Some("false")),
            edge("am", "accepted", "merge", None),
            edge("rm", "rework", "merge", None),
            edge("me", "merge", "end", None),
        ],
    };
    let f = publish(&c, def, "并行评审返工");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.nodes.iter().filter(|n| n.status == "ready").count(), 2);
    finish(&c, &id, "a", "succeeded", "资料A");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(
        r.nodes.iter().find(|n| n.node_id == "join").unwrap().status,
        "pending"
    );
    finish(&c, &id, "b", "succeeded", "资料B");
    let r = run::advance(&c, "p", &id).unwrap();
    let rn = r.nodes.iter().find(|n| n.node_id == "review").unwrap();
    assert_eq!(rn.status, "ready");
    let (input, consumed) = run::node_input(&c, &r, rn).unwrap();
    assert!(input.contains("资料A") && input.contains("资料B"));
    assert_eq!(consumed.as_array().unwrap().len(), 2);
    finish(&c, &id, "review", "succeeded", r#"{"verdict":"fail"}"#);
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(
        r.nodes
            .iter()
            .find(|n| n.node_id == "accepted")
            .unwrap()
            .status,
        "skipped"
    );
    assert_eq!(
        r.nodes
            .iter()
            .find(|n| n.node_id == "rework")
            .unwrap()
            .status,
        "ready"
    );
    assert_eq!(
        r.nodes
            .iter()
            .find(|n| n.node_id == "merge")
            .unwrap()
            .status,
        "pending"
    );
    finish(&c, &id, "rework", "succeeded", "已返工");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "succeeded");
    assert_eq!(
        r.nodes
            .iter()
            .find(|n| n.node_id == "merge")
            .unwrap()
            .status,
        "succeeded"
    );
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
            edge("sa", "start", "a", None),
            edge("ab", "a", "b", None),
            edge("be", "b", "end", None),
        ],
    }
}
#[test]
fn fail_cancel_retry_history_and_late_result() {
    let c = setup();
    let f = publish(&c, chain(), "失败重跑");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "a", "failed", "失败旧输出");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "failed");
    let old = r
        .nodes
        .iter()
        .find(|n| n.node_id == "a")
        .unwrap()
        .id
        .clone();
    assert_eq!(
        r.nodes.iter().find(|n| n.node_id == "b").unwrap().status,
        "blocked"
    );
    run::retry(&c, "p", &id, "a", "retry", &[]).unwrap();
    finish(&c, &id, "a", "succeeded", "新输出");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "failed");
    assert_eq!(r.history.len(), 1);
    assert!(!run::update_node(&c, "p", &id, &old, "succeeded", None, None, Some("迟到")).unwrap());
    run::retry(&c, "p", &id, "a", "resume", &[]).unwrap();
    let r = run::advance(&c, "p", &id).unwrap();
    let b = r.nodes.iter().find(|n| n.node_id == "b").unwrap();
    assert_eq!(b.status, "ready");
    let (input, consumed) = run::node_input(&c, &r, b).unwrap();
    assert!(input.contains("新输出"));
    assert_eq!(consumed[0]["attempt"], 2);
    let r = run::cancel(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "cancelled");
    assert!(!r
        .nodes
        .iter()
        .any(|n| n.node_id == "end" && n.status == "succeeded"));
}

#[test]
fn retry_to_same_terminal_status_gets_one_new_notification() {
    let c = setup();
    let f = publish(&c, chain(), "同状态重试通知");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "a", "failed", "第一次失败");
    assert_eq!(run::advance(&c, "p", &id).unwrap().summary.status, "failed");
    assert!(run::notification_available(&c, "p", &id, "failed").unwrap());
    assert!(!run::notification_available(&c, "p", &id, "failed").unwrap());
    run::retry(&c, "p", &id, "a", "resume", &[]).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "a", "failed", "第二次失败");
    assert_eq!(run::advance(&c, "p", &id).unwrap().summary.status, "failed");
    assert!(run::notification_available(&c, "p", &id, "failed").unwrap());
    assert!(!run::notification_available(&c, "p", &id, "failed").unwrap());
    let detail = run::get(&c, "p", &id).unwrap();
    let notifications: Vec<_> = detail
        .events
        .iter()
        .filter(|e| e["type"] == "notification_available")
        .collect();
    assert_eq!(notifications.len(), 2);
    assert!(notifications
        .iter()
        .all(|e| e["payload"]["status"] == "failed" && e["payload"]["read"] == false));
}

#[test]
fn running_cancel_remains_stopping_until_process_ack() {
    let c = setup();
    let f = publish(&c, chain(), "取消");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "a", "running", "");
    let r = run::cancel(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "stopping");
    assert_eq!(
        r.nodes.iter().find(|n| n.node_id == "a").unwrap().status,
        "running"
    );
    assert_eq!(
        r.nodes.iter().find(|n| n.node_id == "b").unwrap().status,
        "cancelled"
    );
}

#[test]
fn queue_freezes_version_limit_and_drop_evidence() {
    let c = setup();
    let mut def = chain();
    def.nodes[0].config = json!({"overlap":"queue","queueLimit":1});
    let f = publish(&c, def.clone(), "队列");
    let id = run::create(
        &c,
        "p",
        &f.summary.id,
        "manual",
        None,
        json!({"a":[{"content":"冻结"}]}),
    )
    .unwrap();
    let queued = run::create(&c, "p", &f.summary.id, "cron", Some(1000), json!({})).unwrap();
    assert_eq!(run::get(&c, "p", &queued).unwrap().summary.status, "queued");
    assert_eq!(
        run::create(&c, "p", &f.summary.id, "cron", Some(1000), json!({})).unwrap(),
        queued
    );
    assert!(
        run::create(&c, "p", &f.summary.id, "cron", Some(2000), json!({}))
            .unwrap_err()
            .starts_with("RUN_DROPPED")
    );
    let events: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM orchestration_event WHERE eventType='run_dropped'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(events, 1);
    def.nodes[1].title = "草稿更改".into();
    let saved = flow::save(
        &c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: Some(f.summary.id.clone()),
            name: "队列".into(),
            description: String::new(),
            revision: f.summary.revision,
            definition: def,
        },
    )
    .unwrap();
    flow::publish(&c, "p", &f.summary.id, saved.summary.revision).unwrap();
    assert_eq!(run::get(&c, "p", &queued).unwrap().summary.version_no, 1);
    assert_eq!(run::get(&c, "p", &id).unwrap().nodes[1].title, "a");
}

#[test]
fn schedule_resume_pause_restart_skip_once_and_cursor_dedup() {
    let c = setup();
    let mut def = simple();
    def.nodes[0].config = json!({"trigger":"cron","cron":"* * * * *","catchUp":"once"});
    let f = publish(&c, def, "补跑");
    let f = scheduler::set_enabled(&c, "p", &f.summary.id, true).unwrap();
    let now = crate::models::now_ms();
    let planned = now - 180_000;
    c.execute(
        "UPDATE orchestration_flow SET nextPlannedAt=?1 WHERE id=?2",
        params![planned, f.summary.id],
    )
    .unwrap();
    let version = f.summary.published_version_id.unwrap();
    let id = scheduler::scheduled(
        &c,
        "p",
        &f.summary.id,
        &version,
        planned,
        now,
        true,
        Ok(json!({})),
    )
    .unwrap()
    .unwrap();
    assert_eq!(run::get(&c, "p", &id).unwrap().summary.trigger, "catchup");
    assert!(scheduler::scheduled(
        &c,
        "p",
        &f.summary.id,
        &version,
        planned,
        now,
        true,
        Ok(json!({}))
    )
    .unwrap()
    .is_none());
    let paused = scheduler::set_enabled(&c, "p", &f.summary.id, false).unwrap();
    assert!(!paused.summary.enabled);
    assert!(!paused.summary.next_runs.is_empty());
    let mut def = simple();
    def.nodes[0].config = json!({"trigger":"cron","cron":"* * * * *","catchUp":"skip"});
    let skip = publish(&c, def, "跳过");
    scheduler::set_enabled(&c, "p", &skip.summary.id, true).unwrap();
    c.execute(
        "UPDATE orchestration_flow SET nextPlannedAt=?1 WHERE id=?2",
        params![planned, skip.summary.id],
    )
    .unwrap();
    assert!(scheduler::scheduled(
        &c,
        "p",
        &skip.summary.id,
        skip.summary.published_version_id.as_ref().unwrap(),
        planned,
        now,
        true,
        Ok(json!({}))
    )
    .unwrap()
    .is_none());
    assert!(run::list(&c, "p", Some(&skip.summary.id), None, 10)
        .unwrap()
        .is_empty());
    let n: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM orchestration_event WHERE eventType='schedule_missed'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 1);
}

#[test]
fn ledger_claim_fence_attempt_owner_and_project_root_grant() {
    let c = setup();
    let f = publish(&c, chain(), "账本");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let r = run::advance(&c, "p", &id).unwrap();
    let a = r.nodes.iter().find(|n| n.node_id == "a").unwrap();
    let claim = ledger::begin(&c, "p", &id, a, "one", &a.config, "提示").unwrap();
    assert!(claim.task.fencing_token > 0);
    assert!(c
        .execute(
            "UPDATE orchestration_node_run SET executionAttemptId='missing' WHERE id=?1",
            [&a.id]
        )
        .is_err());
    assert!(ledger::begin(&c, "p", &id, a, "one", &a.config, "提示").is_err());
    ledger::finish(&c, "p", &claim, "succeeded", None).unwrap();
    let status: String = c
        .query_row(
            "SELECT status FROM execution_task WHERE id=?1",
            [claim.task.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(status, "succeeded");
    c.execute("UPDATE project SET rootUri='changed' WHERE id='p'", [])
        .unwrap();
    assert!(store::authorized(&c, "p").is_err());
}

#[test]
fn project_orchestration_authorization_defaults_to_granted_until_revoked() {
    let c = store::test_db();
    assert!(store::authorized(&c, "q").is_ok());
    c.execute("UPDATE project SET rootUri='changed' WHERE id='q'", [])
        .unwrap();
    assert!(store::authorized(&c, "q").is_ok());
    c.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('q',0,'local-user','撤销测试','changed',0,0)", []).unwrap();
    assert!(store::authorized(&c, "q").is_err());
    c.execute(
        "UPDATE orchestration_authorization SET enabled=1,reason='恢复测试' WHERE projectId='q'",
        [],
    )
    .unwrap();
    assert!(store::authorized(&c, "q").is_ok());
    c.execute("UPDATE project SET rootUri='again' WHERE id='q'", [])
        .unwrap();
    assert!(store::authorized(&c, "q").is_err());
}

#[test]
fn legacy_authorization_migration_returns_to_default_grant() {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch(
        "PRAGMA foreign_keys=ON;
         CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT NOT NULL,rootUri TEXT NOT NULL);
         INSERT INTO project VALUES('p','code','.');
         CREATE TABLE orchestration_authorization (
           projectId TEXT PRIMARY KEY REFERENCES project(id) ON DELETE RESTRICT,
           enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
           actor TEXT NOT NULL, reason TEXT NOT NULL,
           createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
         );
         INSERT INTO orchestration_authorization VALUES('p',0,'local-user','历史未授权',0,0);",
    )
    .unwrap();
    store::ensure_schema(&c).unwrap();
    assert!(store::authorized(&c, "p").is_ok());
    let count: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM orchestration_authorization",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn stale_migration_disable_does_not_override_explicit_revoke() {
    let c = store::test_db();
    c.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('q',0,'local-user','历史迁移','',0,0)", []).unwrap();
    assert!(store::authorized(&c, "q").is_err());
    store::ensure_schema(&c).unwrap();
    assert!(store::authorized(&c, "q").is_ok());
    c.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('q',0,'local-user','显式撤销','.',0,0) ON CONFLICT(projectId) DO UPDATE SET enabled=0,reason='显式撤销',rootUri='.'", []).unwrap();
    store::ensure_schema(&c).unwrap();
    assert!(store::authorized(&c, "q").is_err());
}

#[test]
fn branch_expression_is_data_only() {
    for bad in [
        "verdict = pass",
        "f() == true",
        "a..b == 1",
        "verdict == {\"x\":1}",
        "x == [1]",
    ] {
        assert!(flow::parse_expression(bad).is_err());
    }
    assert!(flow::evaluate(
        "result.verdict != \"pass\"",
        &json!({"result":{"verdict":"fail"}})
    )
    .unwrap());
    assert!(flow::evaluate("missing == null", &json!({})).is_err());
}

#[test]
fn interrupted_run_closes_attempt_and_does_not_reissue_call() {
    let c = setup();
    let f = publish(&c, chain(), "中断恢复");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let r = run::advance(&c, "p", &id).unwrap();
    let a = r.nodes.iter().find(|n| n.node_id == "a").unwrap();
    let claim = ledger::begin(&c, "p", &id, a, "execute", &a.config, "固定提示").unwrap();
    run::update_node(&c, "p", &id, &a.id, "running", None, None, None).unwrap();
    scheduler::recover(&c).unwrap();
    let r = run::get(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "failed");
    assert_eq!(
        r.nodes.iter().find(|n| n.node_id == "b").unwrap().status,
        "blocked"
    );
    let state: String = c
        .query_row(
            "SELECT status FROM execution_task WHERE id=?1",
            [&claim.task.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "failed");
    assert!(ledger::begin(&c, "p", &id, a, "execute", &a.config, "固定提示").is_err());
    scheduler::recover(&c).unwrap();
    let count: i64 = c
        .query_row("SELECT COUNT(*) FROM execution_attempt", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn schedule_bad_snapshot_records_rejection_and_next_flow_can_run() {
    let c = setup();
    let mut def = simple();
    def.nodes[0].config = json!({"trigger":"cron","cron":"* * * * *","catchUp":"once"});
    let bad = publish(&c, def.clone(), "坏输入");
    let good = publish(&c, def, "正常输入");
    let now = crate::models::now_ms();
    let planned = now - 2000;
    for f in [&bad, &good] {
        scheduler::set_enabled(&c, "p", &f.summary.id, true).unwrap();
        c.execute(
            "UPDATE orchestration_flow SET nextPlannedAt=?1 WHERE id=?2",
            params![planned, f.summary.id],
        )
        .unwrap();
    }
    assert!(scheduler::scheduled(
        &c,
        "p",
        &bad.summary.id,
        bad.summary.published_version_id.as_ref().unwrap(),
        planned,
        now,
        false,
        Err("permission_denied：目录失效".into())
    )
    .unwrap()
    .is_none());
    assert!(scheduler::scheduled(
        &c,
        "p",
        &good.summary.id,
        good.summary.published_version_id.as_ref().unwrap(),
        planned,
        now,
        false,
        Ok(json!({}))
    )
    .unwrap()
    .is_some());
    let count: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM orchestration_event WHERE eventType='schedule_rejected'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

fn reverse_simple() -> FlowDefinition {
    let mut def = simple();
    def.direction = "reverse".into();
    def.origin = "ai".into();
    def
}

#[test]
fn legacy_definition_without_direction_or_origin_reads_as_forward_manual() {
    let mut legacy = serde_json::to_value(simple()).unwrap();
    legacy.as_object_mut().unwrap().remove("direction");
    legacy.as_object_mut().unwrap().remove("origin");
    let def: FlowDefinition = serde_json::from_value(legacy).unwrap();
    assert_eq!(def.direction(), "forward");
    assert_eq!(def.origin, "manual");
    assert!(!def.is_reverse());
}

#[test]
fn every_template_source_can_use_valid_cron_but_invalid_or_manual_config_is_rejected() {
    let mut def = reverse_simple();
    def.nodes[0].config = json!({"trigger":"cron","cron":"0 0 9 * * *"});
    let issues = flow::validate(&def);
    assert!(
        issues.iter().any(|item| item.code == "CRON"),
        "六字段表达式仍非法"
    );

    let c = setup();
    def.nodes[0].config = json!({"trigger":"cron","cron":"0 9 * * *","timezone":"UTC"});
    assert!(flow::validate(&def).is_empty());
    let published = publish(&c, def, "通用模板定时");
    let enabled = scheduler::set_enabled(&c, "p", &published.summary.id, true).unwrap();
    assert!(enabled.summary.enabled);
    assert_eq!(enabled.summary.next_runs.len(), 5);
    let run_id = run::create(
        &c,
        "p",
        &published.summary.id,
        "cron",
        Some(1234),
        json!({}),
    )
    .unwrap();
    let running = run::get(&c, "p", &run_id).unwrap();
    assert_eq!(running.summary.trigger, "cron");
    assert_eq!(running.summary.planned_at, Some(1234));
    assert_eq!(
        run::advance(&c, "p", &run_id).unwrap().summary.status,
        "succeeded"
    );

    let manual = publish(&c, reverse_simple(), "手动模板没有定时规则");
    let error = scheduler::set_enabled(&c, "p", &manual.summary.id, true).unwrap_err();
    assert!(error.starts_with("config_missing"));
}

#[test]
fn reverse_start_requires_plan_consent_and_unchanged_content_scope() {
    let c = setup();
    let detail = publish(&c, reverse_simple(), "逆向启动确认");
    let plan_hash = detail.published_plan_hash.clone().unwrap();
    let dir = std::env::temp_dir().join(format!("cr136-start-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("src/main.rs"), "fn main() {}").unwrap();
    let root = dir.to_str().unwrap();
    let scope = scope::inventory(root, "reverse", true).unwrap();

    let error = verify_start_consent(
        &detail,
        root,
        Some("sha256:stale"),
        Some(&scope.manifest_hash),
        true,
    )
    .unwrap_err();
    assert!(error.starts_with("PLAN_NOT_CONFIRMED"));

    let error = verify_start_consent(
        &detail,
        root,
        Some(&plan_hash),
        Some(&scope.manifest_hash),
        false,
    )
    .unwrap_err();
    assert!(error.starts_with("SOURCE_CONSENT_REQUIRED"));

    let error = verify_start_consent(&detail, root, Some(&plan_hash), None, true).unwrap_err();
    assert!(error.starts_with("SOURCE_SCOPE_REQUIRED"));

    let error = verify_start_consent(&detail, root, Some(&plan_hash), Some("sha256:stale"), true)
        .unwrap_err();
    assert!(error.starts_with("SOURCE_SCOPE_CHANGED"));

    let confirmed = verify_start_consent(
        &detail,
        root,
        Some(&plan_hash),
        Some(&scope.manifest_hash),
        true,
    )
    .unwrap()
    .unwrap();
    assert_eq!(confirmed.manifest_hash, scope.manifest_hash);

    std::fs::write(
        dir.join("src/main.rs"),
        "fn main() { println!(\"changed\"); }",
    )
    .unwrap();
    let error = verify_start_consent(
        &detail,
        root,
        Some(&plan_hash),
        Some(&scope.manifest_hash),
        true,
    )
    .unwrap_err();
    assert!(error.starts_with("SOURCE_SCOPE_CHANGED"));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn forward_start_does_not_require_source_consent() {
    let c = setup();
    let detail = publish(&c, simple(), "正向无需源码同意");
    let plan_hash = detail.published_plan_hash.clone().unwrap();
    let confirmed = verify_start_consent(&detail, ".", Some(&plan_hash), None, false).unwrap();
    assert!(confirmed.is_none());
}

#[test]
fn reverse_whole_rerun_requires_reconfirmation() {
    let c = setup();
    let reverse = publish(&c, reverse_simple(), "逆向重跑");
    let rid = run::create(&c, "p", &reverse.summary.id, "manual", None, json!({})).unwrap();
    let detail = run::get(&c, "p", &rid).unwrap();
    let error = verify_rerun_allowed(&detail).unwrap_err();
    assert!(error.starts_with("RECONFIRM_REQUIRED"));

    let forward = publish(&c, simple(), "正向可整体重跑");
    let rid = run::create(&c, "p", &forward.summary.id, "manual", None, json!({})).unwrap();
    let detail = run::get(&c, "p", &rid).unwrap();
    verify_rerun_allowed(&detail).unwrap();
}

#[test]
fn continue_from_failure_reuses_succeeded_nodes_and_reruns_only_failed_and_blocked() {
    let c = setup();
    let f = publish(&c, chain(), "从失败节点续跑");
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
    let f = publish(&c, chain(), "无可续跑节点");
    let id = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::advance(&c, "p", &id).unwrap();
    assert!(run::continue_run(&c, "p", &id, &[])
        .unwrap_err()
        .contains("请等运行停止后"));
    finish(&c, &id, "a", "succeeded", "成功");
    let r = run::advance(&c, "p", &id).unwrap();
    finish(&c, &id, "b", "succeeded", "成功");
    let r = run::advance(&c, "p", &id).unwrap();
    assert_eq!(r.summary.status, "succeeded");
    assert!(run::continue_run(&c, "p", &id, &[])
        .unwrap_err()
        .contains("只有失败或取消的运行"));
}

/* ---------- CR-227 / BUG-079：运行轻量详情、节点按需读取与任务名称复用 ---------- */

fn save_named(c: &Connection, name: &str) -> Result<FlowDetail, String> {
    flow::save(
        c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: name.into(),
            description: String::new(),
            revision: 0,
            definition: simple(),
        },
    )
}

#[test]
fn bug079_deleted_flow_frees_name_and_active_duplicates_stay_rejected() {
    let c = setup();
    let a = save_named(&c, "缺陷").unwrap();
    assert!(save_named(&c, "缺陷").unwrap_err().contains("已有同名任务"));

    flow::delete(&c, "p", &a.summary.id).unwrap();
    let b = save_named(&c, "缺陷").unwrap();
    assert_ne!(b.summary.id, a.summary.id);
    assert_eq!(b.summary.name, "缺陷");
    assert!(save_named(&c, "缺陷").unwrap_err().contains("已有同名任务"));

    // 改名为活动任务名称仍拒绝；改名为仅被已删除任务占用的名称允许。
    let other = save_named(&c, "另一个").unwrap();
    let conflict = flow::save(
        &c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: Some(other.summary.id.clone()),
            name: "缺陷".into(),
            description: String::new(),
            revision: other.summary.revision,
            definition: other.definition.clone(),
        },
    );
    assert!(conflict.unwrap_err().contains("已有同名任务"));
    let old = save_named(&c, "旧名称").unwrap();
    flow::delete(&c, "p", &old.summary.id).unwrap();
    let renamed = flow::save(
        &c,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: Some(other.summary.id.clone()),
            name: "旧名称".into(),
            description: String::new(),
            revision: other.summary.revision,
            definition: other.definition.clone(),
        },
    )
    .unwrap();
    assert_eq!(renamed.summary.name, "旧名称");

    // 复制命名只避开未删除任务：仅被已删除任务占用的「副本」名称可直接复用。
    let copy_name_holder = save_named(&c, "重名任务 副本").unwrap();
    flow::delete(&c, "p", &copy_name_holder.summary.id).unwrap();
    let holder = save_named(&c, "重名任务").unwrap();
    let copied = flow::duplicate(&c, "p", &holder.summary.id).unwrap();
    assert_eq!(copied.summary.name, "重名任务 副本");
}

#[test]
fn bug079_deleted_flow_keeps_history_run_name() {
    let c = setup();
    let f = publish(&c, simple(), "历史任务");
    let rid = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    run::set_status(&c, "p", &rid, "failed", Some("隔离夹具")).unwrap();
    flow::delete(&c, "p", &f.summary.id).unwrap();
    let detail = run::get(&c, "p", &rid).unwrap();
    assert_eq!(detail.summary.name, "历史任务");
    assert!(run::get(&c, "p", &rid).is_ok());
}

#[test]
fn cr227_light_run_detail_omits_heavy_fields_and_node_get_reads_one_attempt() {
    let c = setup();
    let mut definition = simple();
    definition.nodes.insert(1, exec("work"));
    definition.edges = vec![
        edge("start-work", "start", "work", None),
        edge("work-end", "work", "end", None),
    ];
    let f = publish(&c, definition, "轻量运行");
    let rid = run::create(&c, "p", &f.summary.id, "manual", None, json!({})).unwrap();
    let work = run::get(&c, "p", &rid)
        .unwrap()
        .nodes
        .into_iter()
        .find(|node| node.node_id == "work")
        .unwrap();
    run::update_node(
        &c,
        "p",
        &rid,
        &work.id,
        "succeeded",
        None,
        None,
        Some("完整输出正文"),
    )
    .unwrap();
    c.execute(
        "UPDATE orchestration_node_run SET inputText=?1, artifactJson=?2 WHERE id=?3",
        rusqlite::params![
            "输入正文",
            json!({"kind":"draft","name":"结果.md","path":"results/结果.md"}).to_string(),
            work.id
        ],
    )
    .unwrap();
    store::event(
        &c,
        "p",
        None,
        Some(&rid),
        None,
        "fixture_event",
        json!({"kind":"test"}),
    )
    .unwrap();

    let full = run::get(&c, "p", &rid).unwrap();
    let full_work = full
        .nodes
        .iter()
        .find(|node| node.node_id == "work")
        .unwrap();
    assert_eq!(full_work.output.as_deref(), Some("完整输出正文"));
    assert_eq!(full_work.input.as_deref(), Some("输入正文"));
    assert!(full_work.artifact.is_some());
    assert!(!full.events.is_empty());

    let light = run::get_light(&c, "p", &rid).unwrap();
    let light_work = light
        .nodes
        .iter()
        .find(|node| node.node_id == "work")
        .unwrap();
    assert!(light_work.output.is_none());
    assert!(light_work.input.is_none());
    assert!(light_work.artifact.is_none());
    assert!(light_work.review.is_none());
    assert!(light.events.is_empty());
    assert_eq!(light.nodes.len(), full.nodes.len());
    assert_eq!(light.summary.status, full.summary.status);
    assert_eq!(light.definition.nodes.len(), full.definition.nodes.len());
    assert_eq!(light_work.config, full_work.config);

    let only = run::node_get(&c, "p", &rid, &work.id).unwrap();
    assert_eq!(only.output.as_deref(), Some("完整输出正文"));
    assert_eq!(only.input.as_deref(), Some("输入正文"));
    assert!(only.artifact.is_some());
    assert!(run::node_get(&c, "p", "missing-run", &work.id).is_err());
    assert!(run::node_get(&c, "p", &rid, "missing-node").is_err());

    // 轻量投影函数与轻量读取字段一致。
    let trimmed = run::lighten(full.clone());
    assert!(trimmed
        .nodes
        .iter()
        .all(|node| node.output.is_none() && node.artifact.is_none() && node.review.is_none()));
    assert!(trimmed.events.is_empty());
    assert_eq!(trimmed.summary.id, full.summary.id);
}
