use super::*;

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

fn exec(id: &str) -> FlowNode {
    node(
        id,
        "exec",
        json!({
            "cli":"claude","providerId":"fixture-provider","model":"fixture-model",
            "prompt":"使用本次冻结资料执行","permission":"plan"
        }),
    )
}

fn review(id: &str) -> FlowNode {
    node(
        id,
        "review",
        json!({
            "members":[
                {"id":"a","cli":"claude","providerId":"fixture-provider","model":"fixture-model","role":"核对结果"},
                {"id":"b","cli":"codex","providerId":"fixture-provider","model":"fixture-model","role":"核对证据"}
            ],"rounds":1,"rule":"all_pass"
        }),
    )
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

fn return_edge(to: &str) -> FlowEdge {
    let mut edge = edge("return", "decision", to, Some("false"));
    edge.kind = Some("return".into());
    edge
}

fn choose_graph(max_returns: u64) -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node("start", "start", json!({})),
            exec("seed"),
            node(
                "choose",
                "branch",
                json!({"source":"seed","expression":"route == \"a\""}),
            ),
            exec("a"),
            exec("b"),
            node("merge", "join", json!({})),
            review("review"),
            node(
                "decision",
                "branch",
                json!({"source":"review","expression":"verdict == \"pass\"","maxReturns":max_returns}),
            ),
            node("end", "end", json!({})),
        ],
        edges: vec![
            edge("start-seed", "start", "seed", None),
            edge("seed-choose", "seed", "choose", None),
            edge("choose-a", "choose", "a", Some("true")),
            edge("choose-b", "choose", "b", Some("false")),
            edge("a-merge", "a", "merge", None),
            edge("b-merge", "b", "merge", None),
            edge("merge-review", "merge", "review", None),
            edge("review-decision", "review", "decision", None),
            edge("pass", "decision", "end", Some("true")),
            return_edge("b"),
        ],
    }
}

fn publish(conn: &Connection, definition: FlowDefinition) -> FlowDetail {
    let issues = flow::validate(&definition);
    assert!(issues.is_empty(), "{issues:?}");
    let draft = flow::save(
        conn,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: "CR143 返工隔离夹具".into(),
            description: String::new(),
            revision: 0,
            definition,
        },
    )
    .unwrap();
    flow::publish(conn, "p", &draft.summary.id, draft.summary.revision).unwrap()
}

fn begin(conn: &Connection, definition: FlowDefinition) -> String {
    let flow = publish(conn, definition);
    create(conn, "p", &flow.summary.id, "manual", None, json!({})).unwrap()
}

fn current(conn: &Connection, run_id: &str, node_id: &str) -> NodeRun {
    get(conn, "p", run_id)
        .unwrap()
        .nodes
        .into_iter()
        .find(|node| node.node_id == node_id)
        .unwrap()
}

fn finish(conn: &Connection, run_id: &str, node_id: &str, output: &str) {
    let node = current(conn, run_id, node_id);
    assert!(update_node(
        conn,
        "p",
        run_id,
        &node.id,
        "succeeded",
        None,
        None,
        Some(output)
    )
    .unwrap());
}

fn initial_review(conn: &Connection, run_id: &str) {
    advance(conn, "p", run_id).unwrap();
    finish(conn, run_id, "seed", r#"{"route":"a"}"#);
    advance(conn, "p", run_id).unwrap();
    assert_eq!(current(conn, run_id, "b").status, "skipped");
    finish(conn, run_id, "a", "first branch result");
    advance(conn, "p", run_id).unwrap();
    assert_eq!(current(conn, run_id, "review").status, "ready");
}

#[test]
fn reverse_registration_actions_are_connected_and_unknown_action_still_blocks() {
    let conn = store::test_db();
    let mut definition = choose_graph(2);
    let cases = [
        ("seed", "register-requirements"),
        ("a", "write-design-documents"),
    ];
    for (id, action) in cases {
        definition
            .nodes
            .iter_mut()
            .find(|node| node.id == id)
            .unwrap()
            .config["resultAction"] = json!(action);
    }
    definition
        .nodes
        .iter_mut()
        .find(|node| node.id == "b")
        .unwrap()
        .config["resultAction"] = json!("unknown-action");
    let saved = flow::save(
        &conn,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: "已接通登记的逆向草稿".into(),
            description: String::new(),
            revision: 0,
            definition,
        },
    )
    .unwrap();
    assert!(saved.summary.published_version_id.is_none());
    for (_, action) in cases {
        assert!(flow::result_action_blocker(&json!({"resultAction":action})).is_none());
    }
    let issues = flow::validate(&saved.definition);
    assert_eq!(issues.len(), 1, "{issues:?}");
    assert!(issues
        .iter()
        .any(|issue| issue.code == "RESULT_NOT_CONNECTED"
            && issue.focus.as_deref() == Some("b")
            && issue.message.contains("不支持")));
    assert!(result_action_for_plain_output_is_unaffected());
}

fn result_action_for_plain_output_is_unaffected() -> bool {
    flow::result_action_blocker(&json!({})).is_none()
}

#[test]
fn return_activates_previously_skipped_target_and_repeats_review_with_history() {
    let conn = store::test_db();
    let run_id = begin(&conn, choose_graph(3));
    initial_review(&conn, &run_id);
    let old_review = current(&conn, &run_id, "review");
    append_messages(
        &conn,
        "p",
        &run_id,
        &old_review.id,
        &[(
            "assistant".into(),
            "合成评审：需要修正B".into(),
            json!({"fixture":true}),
        )],
    )
    .unwrap();
    finish(
        &conn,
        &run_id,
        "review",
        r#"{"verdict":"fail","issues":["repair B"]}"#,
    );
    let returned = advance(&conn, "p", &run_id).unwrap();
    let b = returned
        .nodes
        .iter()
        .find(|node| node.node_id == "b")
        .unwrap();
    assert_eq!((b.attempt, b.status.as_str()), (2, "ready"));
    assert_eq!(returned.edges["choose-b"], "skipped");
    assert_eq!(current(&conn, &run_id, "review").attempt, 2);
    assert_eq!(current(&conn, &run_id, "review").status, "pending");
    assert!(returned.history.iter().any(
        |node| node.id == old_review.id && node.output.as_deref().unwrap().contains("repair B")
    ));
    let retained: String = conn
        .query_row(
            "SELECT content FROM orchestration_node_message WHERE nodeRunId=?1",
            [&old_review.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(retained, "合成评审：需要修正B");
    let sources = node_sources(&conn, &returned, b).unwrap();
    assert!(sources.iter().any(
        |input| input.text.contains("repair B") && input.record["nodeId"] == "host-flow-return"
    ));
    assert!(sources
        .iter()
        .any(|input| input.record["nodeId"] == "seed" && input.text == r#"{"route":"a"}"#));

    finish(&conn, &run_id, "b", "repaired B result");
    advance(&conn, "p", &run_id).unwrap();
    assert_eq!(current(&conn, &run_id, "review").status, "ready");
    finish(&conn, &run_id, "review", r#"{"verdict":"pass"}"#);
    let completed = advance(&conn, "p", &run_id).unwrap();
    assert_eq!(completed.summary.status, "succeeded");
    assert_eq!(return_count(&conn, "p", &run_id, "return").unwrap(), 1);
}

#[test]
fn activation_requires_host_assignment_bound_to_a_real_return_edge() {
    let conn = store::test_db();
    let run_id = begin(&conn, choose_graph(3));
    initial_review(&conn, &run_id);
    finish(&conn, &run_id, "review", r#"{"verdict":"fail"}"#);
    let mut returned = advance(&conn, "p", &run_id).unwrap();
    let b = returned
        .nodes
        .iter_mut()
        .find(|node| node.node_id == "b")
        .unwrap();
    b.status = "pending".into();
    b.artifact.as_mut().unwrap()["edgeId"] = json!("not-a-return-edge");
    let b_id = b.id.clone();
    let moves = engine::advance(&returned.definition, &returned.nodes, &Value::Null);
    assert_eq!(
        moves
            .iter()
            .find(|movement| movement.node_id == b_id)
            .unwrap()
            .status,
        "skipped"
    );
}

#[test]
fn explicit_return_entry_preserves_unresolved_and_failed_dependency_guards() {
    let conn = store::test_db();
    let run_id = begin(&conn, choose_graph(3));
    initial_review(&conn, &run_id);
    finish(&conn, &run_id, "review", r#"{"verdict":"fail"}"#);
    let returned = advance(&conn, "p", &run_id).unwrap();
    let b_id = returned
        .nodes
        .iter()
        .find(|node| node.node_id == "b")
        .unwrap()
        .id
        .clone();
    for (upstream, wanted) in [("pending", None), ("failed", Some("blocked"))] {
        let mut projection = returned.clone();
        projection
            .nodes
            .iter_mut()
            .find(|node| node.node_id == "b")
            .unwrap()
            .status = "pending".into();
        projection
            .nodes
            .iter_mut()
            .find(|node| node.node_id == "choose")
            .unwrap()
            .status = upstream.into();
        let moves = engine::advance(&projection.definition, &projection.nodes, &Value::Null);
        let result = moves
            .iter()
            .find(|movement| movement.node_id == b_id)
            .map(|movement| movement.status.as_str());
        assert_eq!(result, wanted);
    }
}

#[test]
fn return_rejects_sibling_target_that_would_reuse_old_review_and_normal_cycles() {
    let mut graph = choose_graph(3);
    graph
        .edges
        .retain(|edge| !matches!(edge.id.as_str(), "b-merge" | "choose-b"));
    graph
        .edges
        .push(edge("choose-b", "choose", "b", Some("false")));
    graph.edges.push(edge("b-decision", "b", "decision", None));
    graph.nodes.retain(|node| node.id != "merge");
    graph
        .edges
        .retain(|edge| edge.from != "merge" && edge.to != "merge");
    graph.edges.push(edge("a-review", "a", "review", None));
    assert!(flow::validate(&graph)
        .iter()
        .any(|issue| issue.code == "RETURN_REVIEW_SCOPE"));
    let mut cycle = choose_graph(3);
    cycle
        .edges
        .iter_mut()
        .find(|edge| edge.id == "return")
        .unwrap()
        .kind = None;
    assert!(flow::validate(&cycle)
        .iter()
        .any(|issue| issue.code == "CYCLE"));
}

fn parallel_stop_graph() -> FlowDefinition {
    let mut graph = choose_graph(0);
    graph.nodes.extend([
        exec("parallel"),
        exec("tail"),
        node("human", "human", json!({})),
    ]);
    graph.edges.extend([
        edge("start-parallel", "start", "parallel", None),
        edge("parallel-tail", "parallel", "tail", None),
        edge("tail-end", "tail", "end", None),
        edge("start-human", "start", "human", None),
        edge("human-end", "human", "end", None),
    ]);
    graph
}

#[test]
fn exhausted_return_stops_pending_running_and_human_waiting_siblings() {
    let conn = store::test_db();
    let run_id = begin(&conn, parallel_stop_graph());
    initial_review(&conn, &run_id);
    let parallel = current(&conn, &run_id, "parallel");
    update_node(
        &conn,
        "p",
        &run_id,
        &parallel.id,
        "running",
        None,
        None,
        None,
    )
    .unwrap();
    assert_eq!(current(&conn, &run_id, "human").status, "waiting_human");
    finish(&conn, &run_id, "review", r#"{"verdict":"fail"}"#);
    let stopped = advance(&conn, "p", &run_id).unwrap();
    // 此夹具没有真实进程，运行投影为 running 的节点可立即完成回收结算。
    assert_eq!(stopped.summary.status, "failed");
    assert!(stopped
        .summary
        .reason
        .as_deref()
        .unwrap()
        .starts_with("RETURN_LIMIT_REACHED"));
    assert!(stopped.nodes.iter().all(|node| terminal(&node.status)));
    for id in ["parallel", "tail", "human", "end"] {
        assert_eq!(current(&conn, &run_id, id).status, "cancelled");
    }
    assert_eq!(current(&conn, &run_id, "decision").status, "failed");
    assert_eq!(return_count(&conn, "p", &run_id, "return").unwrap(), 0);
    assert_eq!(
        stopped
            .events
            .iter()
            .filter(|event| event["type"] == "return_limit_reached")
            .count(),
        1
    );
    let after = advance(&conn, "p", &run_id).unwrap();
    assert_eq!(after.summary.status, "failed");
    assert!(after.nodes.iter().all(|node| terminal(&node.status)));
}

#[test]
fn configured_limit_permits_one_rework_then_stops_without_a_third_attempt() {
    let conn = store::test_db();
    let run_id = begin(&conn, choose_graph(1));
    initial_review(&conn, &run_id);
    finish(&conn, &run_id, "review", r#"{"verdict":"fail"}"#);
    advance(&conn, "p", &run_id).unwrap();
    finish(&conn, &run_id, "b", "repaired but still unacceptable");
    advance(&conn, "p", &run_id).unwrap();
    finish(&conn, &run_id, "review", r#"{"verdict":"fail"}"#);
    let stopped = advance(&conn, "p", &run_id).unwrap();
    assert_eq!(stopped.summary.status, "failed");
    assert_eq!(current(&conn, &run_id, "b").attempt, 2);
    assert_eq!(return_count(&conn, "p", &run_id, "return").unwrap(), 1);
    assert!(stopped
        .history
        .iter()
        .any(|node| node.node_id == "review" && node.attempt == 1));
}

#[test]
fn return_stop_failure_rolls_back_all_stop_projection_and_can_retry() {
    let conn = store::test_db();
    let run_id = begin(&conn, parallel_stop_graph());
    initial_review(&conn, &run_id);
    finish(&conn, &run_id, "review", r#"{"verdict":"fail"}"#);
    conn.execute_batch(
        "CREATE TRIGGER reject_return_stop BEFORE INSERT ON orchestration_event
         WHEN NEW.eventType='return_limit_reached'
         BEGIN SELECT RAISE(ABORT,'synthetic stop event failure'); END;",
    )
    .unwrap();
    assert!(advance(&conn, "p", &run_id)
        .unwrap_err()
        .contains("synthetic stop event failure"));
    let rolled_back = get(&conn, "p", &run_id).unwrap();
    assert_eq!(rolled_back.summary.status, "waiting_human");
    assert_eq!(current(&conn, &run_id, "decision").status, "pending");
    assert_eq!(current(&conn, &run_id, "parallel").status, "ready");
    assert_eq!(current(&conn, &run_id, "human").status, "waiting_human");
    assert!(!rolled_back
        .events
        .iter()
        .any(|event| event["type"] == "return_limit_reached"));
    conn.execute_batch("DROP TRIGGER reject_return_stop")
        .unwrap();
    assert_eq!(
        advance(&conn, "p", &run_id).unwrap().summary.status,
        "failed"
    );
}

#[test]
fn common_stopping_settlement_preserves_timeout_failure_and_user_cancel_semantics() {
    for (reason, expected, node_status) in [
        ("timeout：运行总时长超限", "failed", "failed"),
        ("正在停止运行中的进程", "cancelled", "cancelled"),
    ] {
        let conn = store::test_db();
        let run_id = begin(&conn, choose_graph(1));
        advance(&conn, "p", &run_id).unwrap();
        set_status(&conn, "p", &run_id, "stopping", Some(reason)).unwrap();
        let stopped = settle_stopping(&conn, "p", &run_id).unwrap();
        assert_eq!(stopped.summary.status, expected);
        assert_eq!(
            stopped.summary.reason.as_deref(),
            if expected == "failed" {
                Some(reason)
            } else {
                None
            },
        );
        assert!(stopped.summary.ended_at.is_some());
        assert_eq!(current(&conn, &run_id, "seed").status, node_status);
        assert!(stopped.nodes.iter().all(|node| terminal(&node.status)));
    }
}

#[test]
fn cancelled_settlement_preserves_real_stop_reasons_and_ignores_late_node_results() {
    for reason in [
        None,
        Some("用户取消：本次不再执行"),
        Some("exec_failed：宿主停止故障进程"),
    ] {
        let conn = store::test_db();
        let run_id = begin(&conn, choose_graph(1));
        advance(&conn, "p", &run_id).unwrap();
        let seed = current(&conn, &run_id, "seed");
        assert!(update_node(&conn, "p", &run_id, &seed.id, "running", None, None, None).unwrap());
        set_status(&conn, "p", &run_id, "stopping", reason).unwrap();
        let stopped = settle_stopping(&conn, "p", &run_id).unwrap();
        assert_eq!(stopped.summary.status, "cancelled");
        assert_eq!(stopped.summary.reason.as_deref(), reason);
        assert!(stopped.summary.ended_at.is_some());
        assert!(stopped.nodes.iter().all(|node| terminal(&node.status)));
        let ended_at = stopped.summary.ended_at;
        let seed = current(&conn, &run_id, "seed");
        assert_eq!(seed.status, "cancelled");
        assert_eq!(seed.failure_class, None);
        assert!(!update_node(
            &conn,
            "p",
            &run_id,
            &seed.id,
            "succeeded",
            None,
            None,
            Some("迟到成功输出")
        )
        .unwrap());
        let retained = settle_stopping(&conn, "p", &run_id).unwrap();
        assert_eq!(retained.summary.status, "cancelled");
        assert_eq!(retained.summary.reason.as_deref(), reason);
        assert_eq!(retained.summary.ended_at, ended_at);
        let seed = current(&conn, &run_id, "seed");
        assert_eq!(seed.status, "cancelled");
        assert_eq!(seed.failure_class, None);
        assert!(seed.output.is_none());
        assert!(retained
            .events
            .iter()
            .any(|event| event["type"] == "late_result_ignored"));
    }
}

#[test]
fn cancel_during_return_stop_keeps_failure_reason() {
    let conn = store::test_db();
    let run_id = begin(&conn, choose_graph(0));
    advance(&conn, "p", &run_id).unwrap();
    set_status(&conn, "p", &run_id, "stopping", Some(RETURN_LIMIT_REASON)).unwrap();
    let stopped = cancel(&conn, "p", &run_id).unwrap();
    assert_eq!(stopped.summary.status, "failed");
    assert!(stopped
        .summary
        .reason
        .as_deref()
        .unwrap()
        .starts_with("RETURN_LIMIT_REACHED"));
    assert!(stopped.nodes.iter().all(|node| terminal(&node.status)));
}

#[test]
fn repeated_cancel_preserves_timeout_and_other_real_reasons_after_process_ack() {
    for (reason, status) in [
        ("timeout：运行总时长超限", "failed"),
        ("exec_failed：宿主停止故障进程", "cancelled"),
    ] {
        let conn = store::test_db();
        let run_id = begin(&conn, choose_graph(1));
        advance(&conn, "p", &run_id).unwrap();
        for node in get(&conn, "p", &run_id).unwrap().nodes {
            if !terminal(&node.status) {
                assert!(update_node(
                    &conn,
                    "p",
                    &run_id,
                    &node.id,
                    "cancelled",
                    Some("进程已停止"),
                    None,
                    None
                )
                .unwrap());
            }
        }
        set_status(&conn, "p", &run_id, "stopping", Some(reason)).unwrap();
        let stopped = cancel(&conn, "p", &run_id).unwrap();
        assert_eq!(stopped.summary.status, status);
        assert_eq!(stopped.summary.reason.as_deref(), Some(reason));
        assert!(stopped.summary.ended_at.is_some());
        assert!(stopped.nodes.iter().all(|node| terminal(&node.status)));
    }
}

fn six_step_graph() -> FlowDefinition {
    let mut nodes = vec![
        node("start", "start", json!({})),
        exec("profile"),
        exec("requirements"),
        review("req-review"),
        node(
            "req-decision",
            "branch",
            json!({"source":"req-review",
            "expression":"verdict == \"pass\"","maxReturns":2,"onReturnLimit":"continue"}),
        ),
        exec("docs-entry"),
        exec("prd"),
        exec("lld"),
        exec("db"),
        node("docs-join", "join", json!({})),
        review("docs-review"),
        node(
            "docs-decision",
            "branch",
            json!({"source":"docs-review","expression":"verdict == \"pass\"",
            "maxReturns":2,"onReturnLimit":"continue","reworkTargets":["prd","lld","db"]}),
        ),
        exec("summarize"),
        node("end", "end", json!({})),
    ];
    for spec in &mut nodes {
        if matches!(spec.kind.as_str(), "exec" | "review") {
            spec.config["inputMode"] = json!("ancestors");
        }
    }
    let mut edges: Vec<_> = [
        ("start", "profile"),
        ("profile", "requirements"),
        ("requirements", "req-review"),
        ("req-review", "req-decision"),
        ("docs-entry", "prd"),
        ("docs-entry", "lld"),
        ("docs-entry", "db"),
        ("prd", "docs-join"),
        ("lld", "docs-join"),
        ("db", "docs-join"),
        ("docs-join", "docs-review"),
        ("docs-review", "docs-decision"),
        ("summarize", "end"),
    ]
    .iter()
    .map(|(from, to)| edge(&format!("{from}-{to}"), from, to, None))
    .collect();
    for (stage, next, target) in [
        ("req", "docs-entry", "requirements"),
        ("docs", "summarize", "docs-entry"),
    ] {
        edges.push(edge(
            &format!("{stage}-pass"),
            &format!("{stage}-decision"),
            next,
            Some("true"),
        ));
        let mut ret = edge(
            &format!("{stage}-return"),
            &format!("{stage}-decision"),
            target,
            Some("false"),
        );
        ret.kind = Some("return".into());
        edges.push(ret);
    }
    FlowDefinition {
        schema_version: 1,
        direction: "reverse".into(),
        origin: "manual".into(),
        nodes,
        edges,
    }
}

fn ready_requirements_review(conn: &Connection, id: &str) {
    advance(conn, "p", id).unwrap();
    finish(conn, id, "profile", "profile-index-evidence");
    advance(conn, "p", id).unwrap();
    finish(conn, id, "requirements", "requirements-tree-and-mapping");
    advance(conn, "p", id).unwrap();
    assert_eq!(current(conn, id, "req-review").status, "ready");
}

fn ready_docs_review(conn: &Connection, id: &str) {
    ready_requirements_review(conn, id);
    finish(conn, id, "req-review", r#"{"verdict":"pass","issues":[]}"#);
    advance(conn, "p", id).unwrap();
    finish(conn, id, "docs-entry", "all-stage-evidence");
    advance(conn, "p", id).unwrap();
    for target in ["prd", "lld", "db"] {
        finish(conn, id, target, &format!("{target}-original"));
    }
    advance(conn, "p", id).unwrap();
    assert_eq!(current(conn, id, "docs-review").status, "ready");
}

#[test]
fn six_step_first_pass_and_full_ancestors_preserve_default_inputs() {
    let conn = store::test_db();
    let id = begin(&conn, six_step_graph());
    ready_docs_review(&conn, &id);
    let detail = get(&conn, "p", &id).unwrap();
    let review = current(&conn, &id, "docs-review");
    let sources = node_sources(&conn, &detail, &review).unwrap();
    for upstream in [
        "profile",
        "requirements",
        "req-review",
        "req-decision",
        "docs-entry",
        "prd",
        "lld",
        "db",
    ] {
        assert_eq!(
            sources
                .iter()
                .filter(|input| input.record["nodeId"] == upstream)
                .count(),
            1,
            "{upstream}"
        );
    }
    let mut legacy = review.clone();
    legacy.config.as_object_mut().unwrap().remove("inputMode");
    let legacy_sources = node_sources(&conn, &detail, &legacy).unwrap();
    assert!(!legacy_sources
        .iter()
        .any(|input| input.record["nodeId"] == "profile"));
    finish(
        &conn,
        &id,
        "docs-review",
        r#"{"verdict":"pass","issues":[]}"#,
    );
    advance(&conn, "p", &id).unwrap();
    finish(&conn, &id, "summarize", "final-result");
    let done = advance(&conn, "p", &id).unwrap();
    assert_eq!(done.summary.status, "succeeded");
    assert!(done.history.is_empty());
    assert_eq!(return_count(&conn, "p", &id, "req-return").unwrap(), 0);
    assert_eq!(return_count(&conn, "p", &id, "docs-return").unwrap(), 0);
}

#[test]
fn six_step_three_rejections_continue_without_changing_verdict_or_sibling_results() {
    let conn = store::test_db();
    let id = begin(&conn, six_step_graph());
    ready_docs_review(&conn, &id);
    let db = current(&conn, &id, "db");
    let rejection = r#"{"verdict":"fail","issues":["evidence: targetNodeId=prd missing coverage","targetNodeId=lld missing interface"],"summary":"unresolved"}"#;
    for turn in 1..=3 {
        let old_review = current(&conn, &id, "docs-review");
        append_messages(
            &conn,
            "p",
            &id,
            &old_review.id,
            &[("assistant".into(), format!("review-{turn}"), json!({}))],
        )
        .unwrap();
        finish(&conn, &id, "docs-review", rejection);
        let detail = advance(&conn, "p", &id).unwrap();
        assert_eq!(current(&conn, &id, "db").id, db.id);
        assert_eq!(current(&conn, &id, "db").output, db.output);
        if turn < 3 {
            assert_eq!(current(&conn, &id, "docs-entry").attempt, 1);
            for target in ["prd", "lld"] {
                let current = current(&conn, &id, target);
                assert_eq!(
                    (current.attempt, current.status.as_str()),
                    (turn + 1, "ready")
                );
                let sources = node_sources(&conn, &detail, &current).unwrap();
                assert!(sources
                    .iter()
                    .any(|input| input.record["previousAttempt"] == true
                        && input.text.contains(target)));
                assert!(sources
                    .iter()
                    .any(|input| input.record["nodeId"] == "host-flow-return"
                        && input.text.contains("missing coverage")));
                finish(&conn, &id, target, &format!("{target}-repaired-{turn}"));
            }
            advance(&conn, "p", &id).unwrap();
            assert_eq!(current(&conn, &id, "docs-review").status, "ready");
        } else {
            assert_eq!(current(&conn, &id, "summarize").status, "ready");
            let decision: Value = serde_json::from_str(
                current(&conn, &id, "docs-decision")
                    .output
                    .as_deref()
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(decision["result"], false);
            assert_eq!(decision["verdict"], "fail");
            assert_eq!(
                decision["reviewOutput"],
                serde_json::from_str::<Value>(rejection).unwrap()
            );
            assert_eq!(decision["selectedEdgeId"], "docs-pass");
            assert_eq!(decision["limitReached"], true);
            assert_eq!(decision["continued"], true);
            assert_eq!(
                detail
                    .events
                    .iter()
                    .filter(|event| event["type"] == "return_limit_continued")
                    .count(),
                1
            );
        }
    }
    assert_eq!(return_count(&conn, "p", &id, "docs-return").unwrap(), 2);
    let detail = get(&conn, "p", &id).unwrap();
    let review_history: Vec<_> = detail
        .history
        .iter()
        .filter(|node| node.node_id == "docs-review")
        .collect();
    assert_eq!(review_history.len(), 2);
    for previous in review_history {
        let messages: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM orchestration_node_message WHERE nodeRunId=?1",
                [&previous.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(messages, 1);
    }
    finish(&conn, &id, "summarize", "completed with unresolved issues");
    assert_eq!(
        advance(&conn, "p", &id).unwrap().summary.status,
        "succeeded"
    );
}

#[test]
fn six_step_stages_have_independent_budgets_and_both_exhausted_decisions_reach_summary() {
    let conn = store::test_db();
    let id = begin(&conn, six_step_graph());
    ready_requirements_review(&conn, &id);
    for turn in 1..=3 {
        finish(
            &conn,
            &id,
            "req-review",
            r#"{"verdict":"fail","issues":["requirement gap"]}"#,
        );
        advance(&conn, "p", &id).unwrap();
        if turn < 3 {
            finish(&conn, &id, "requirements", &format!("requirements-v{turn}"));
            advance(&conn, "p", &id).unwrap();
        }
    }
    assert_eq!(return_count(&conn, "p", &id, "req-return").unwrap(), 2);
    assert_eq!(return_count(&conn, "p", &id, "docs-return").unwrap(), 0);
    finish(&conn, &id, "docs-entry", "docs-stage-input");
    advance(&conn, "p", &id).unwrap();
    for target in ["prd", "lld", "db"] {
        finish(&conn, &id, target, target);
    }
    advance(&conn, "p", &id).unwrap();
    for turn in 1..=3 {
        finish(
            &conn,
            &id,
            "docs-review",
            r#"{"verdict":"fail","issues":["targetNodeId=db schema gap"]}"#,
        );
        advance(&conn, "p", &id).unwrap();
        if turn < 3 {
            finish(&conn, &id, "db", &format!("db-v{turn}"));
            advance(&conn, "p", &id).unwrap();
        }
    }
    assert_eq!(return_count(&conn, "p", &id, "docs-return").unwrap(), 2);
    let detail = get(&conn, "p", &id).unwrap();
    let sources = node_sources(&conn, &detail, &current(&conn, &id, "summarize")).unwrap();
    for decision in ["req-decision", "docs-decision"] {
        let input = sources
            .iter()
            .find(|input| input.record["nodeId"] == decision)
            .unwrap();
        let value: Value = serde_json::from_str(&input.text).unwrap();
        assert_eq!(value["result"], false);
        assert_eq!(value["continued"], true);
        assert!(!value["issues"].as_array().unwrap().is_empty());
    }
    assert_eq!(
        sources
            .iter()
            .filter(|input| input.record["nodeId"] == "db")
            .count(),
        1
    );
    // 首阶段两次返工已使未放行资料节点增加两次尝试，本阶段再返工两次。
    assert!(sources.iter().any(|input| input.record["nodeId"] == "db"
        && input.record["attempt"] == 5
        && input.text == "db-v2"));
}

#[test]
fn six_step_invalid_or_partly_unassigned_issues_fall_back_as_a_whole() {
    for issues in [
        json!(["unassigned issue"]),
        json!(["targetNodeId=prd repair", "unassigned"]),
        json!(["targetNodeId=prd targetNodeId=profile forbidden"]),
        json!(["targetNodeId=unknown"]),
        json!(["targetNodeId="]),
        json!(["mytargetNodeId=prd"]),
        json!([{"evidence":"targetNodeId=prd"}]),
        json!([]),
    ] {
        let conn = store::test_db();
        let id = begin(&conn, six_step_graph());
        ready_docs_review(&conn, &id);
        finish(
            &conn,
            &id,
            "docs-review",
            &json!({"verdict":"fail","issues":issues}).to_string(),
        );
        let detail = advance(&conn, "p", &id).unwrap();
        let fallback = current(&conn, &id, "docs-entry");
        assert_eq!(
            (fallback.attempt, fallback.status.as_str()),
            (2, "ready"),
            "{issues}"
        );
        assert_eq!(
            fallback.artifact.as_ref().unwrap()["reviewOutput"]
                .as_str()
                .unwrap(),
            json!({"verdict":"fail","issues":issues}).to_string()
        );
        for target in ["prd", "lld", "db"] {
            assert_eq!(current(&conn, &id, target).attempt, 2);
        }
        assert_eq!(
            detail
                .events
                .iter()
                .filter(|event| event["type"] == "return_applied")
                .count(),
            1
        );
    }
}

#[test]
fn six_step_rejects_invalid_config_whitelists_and_limit_policy() {
    for config in [
        json!(["profile"]),
        json!(["docs-review"]),
        json!(["missing"]),
        json!(["prd", "prd"]),
        json!("prd"),
        json!([5]),
    ] {
        let mut graph = six_step_graph();
        graph
            .nodes
            .iter_mut()
            .find(|node| node.id == "docs-decision")
            .unwrap()
            .config["reworkTargets"] = config;
        assert!(flow::validate(&graph)
            .iter()
            .any(|issue| issue.code == "RETURN_TARGETS"));
    }
    let mut graph = six_step_graph();
    graph
        .nodes
        .iter_mut()
        .find(|node| node.id == "docs-decision")
        .unwrap()
        .config["onReturnLimit"] = json!("pass");
    assert!(flow::validate(&graph)
        .iter()
        .any(|issue| issue.code == "RETURN_POLICY"));
}

#[test]
fn six_step_continue_event_failure_is_atomic_and_retryable() {
    let conn = store::test_db();
    let mut graph = six_step_graph();
    graph
        .nodes
        .iter_mut()
        .find(|node| node.id == "docs-decision")
        .unwrap()
        .config["maxReturns"] = json!(0);
    let id = begin(&conn, graph);
    ready_docs_review(&conn, &id);
    finish(
        &conn,
        &id,
        "docs-review",
        r#"{"verdict":"fail","issues":["targetNodeId=prd unresolved"]}"#,
    );
    conn.execute_batch("CREATE TRIGGER reject_continue BEFORE INSERT ON orchestration_event WHEN NEW.eventType='return_limit_continued' BEGIN SELECT RAISE(ABORT,'synthetic continue failure'); END;").unwrap();
    assert!(advance(&conn, "p", &id)
        .unwrap_err()
        .contains("synthetic continue failure"));
    assert_eq!(current(&conn, &id, "docs-decision").status, "pending");
    assert_eq!(current(&conn, &id, "summarize").status, "pending");
    assert!(!get(&conn, "p", &id)
        .unwrap()
        .events
        .iter()
        .any(|event| event["type"] == "return_limit_continued"));
    conn.execute_batch("DROP TRIGGER reject_continue").unwrap();
    let continued = advance(&conn, "p", &id).unwrap();
    assert_eq!(current(&conn, &id, "summarize").status, "ready");
    advance(&conn, "p", &id).unwrap();
    assert_eq!(
        continued
            .events
            .iter()
            .filter(|event| event["type"] == "return_limit_continued")
            .count(),
        1
    );
}

#[test]
fn six_step_directed_assignment_cannot_activate_unlisted_or_forged_targets() {
    let conn = store::test_db();
    let id = begin(&conn, six_step_graph());
    ready_docs_review(&conn, &id);
    finish(
        &conn,
        &id,
        "docs-review",
        r#"{"verdict":"fail","issues":["targetNodeId=prd targetNodeId=lld repair"]}"#,
    );
    let returned = advance(&conn, "p", &id).unwrap();
    let target = current(&conn, &id, "prd");
    assert!(engine::is_return_entry(&returned.definition, &target));
    for field in ["edgeId", "fromNodeId", "targetNodeId"] {
        let mut forged = target.clone();
        forged.artifact.as_mut().unwrap()[field] = json!("forged");
        assert!(!engine::is_return_entry(&returned.definition, &forged));
    }
    let mut forged = target.clone();
    forged.artifact.as_mut().unwrap()["targetNodeIds"] = json!(["lld"]);
    assert!(!engine::is_return_entry(&returned.definition, &forged));
    let mut without_permission = returned.definition.clone();
    without_permission
        .nodes
        .iter_mut()
        .find(|spec| spec.id == "docs-decision")
        .unwrap()
        .config["reworkTargets"] = json!(["lld"]);
    assert!(!engine::is_return_entry(&without_permission, &target));
    let mut bad_hash = target;
    bad_hash.artifact.as_mut().unwrap()["previousResult"]["hash"] = json!("changed");
    assert!(node_sources(&conn, &returned, &bad_hash)
        .err()
        .unwrap()
        .contains("摘要无效"));
}

#[test]
fn six_step_directed_return_event_failure_preserves_all_previous_attempts() {
    let conn = store::test_db();
    let id = begin(&conn, six_step_graph());
    ready_docs_review(&conn, &id);
    finish(
        &conn,
        &id,
        "docs-review",
        r#"{"verdict":"fail","issues":["targetNodeId=prd targetNodeId=lld repair"]}"#,
    );
    let before = get(&conn, "p", &id).unwrap();
    conn.execute_batch("CREATE TRIGGER reject_rework BEFORE INSERT ON orchestration_event WHEN NEW.eventType='return_applied' BEGIN SELECT RAISE(ABORT,'synthetic rework failure'); END;").unwrap();
    assert!(advance(&conn, "p", &id)
        .unwrap_err()
        .contains("synthetic rework failure"));
    let after = get(&conn, "p", &id).unwrap();
    assert_eq!(after.history.len(), before.history.len());
    for target in ["prd", "lld", "db", "docs-join", "docs-review", "summarize"] {
        let old = before
            .nodes
            .iter()
            .find(|node| node.node_id == target)
            .unwrap();
        assert_eq!(current(&conn, &id, target).id, old.id);
    }
    assert_eq!(return_count(&conn, "p", &id, "docs-return").unwrap(), 0);
    conn.execute_batch("DROP TRIGGER reject_rework").unwrap();
    advance(&conn, "p", &id).unwrap();
    assert_eq!(return_count(&conn, "p", &id, "docs-return").unwrap(), 1);
    assert_eq!(current(&conn, &id, "prd").attempt, 2);
    assert_eq!(current(&conn, &id, "lld").attempt, 2);
    assert_eq!(current(&conn, &id, "db").attempt, 1);
}

#[test]
fn six_step_rework_review_uses_current_siblings_new_target_and_separate_last_rejection() {
    let conn = store::test_db();
    let id = begin(&conn, six_step_graph());
    ready_docs_review(&conn, &id);
    let old = current(&conn, &id, "prd");
    finish(
        &conn,
        &id,
        "docs-review",
        r#"{"verdict":"fail","issues":["targetNodeId=prd gap"]}"#,
    );
    let returned = advance(&conn, "p", &id).unwrap();
    let review = current(&conn, &id, "docs-review");
    let inputs = node_sources(&conn, &returned, &review).unwrap();
    assert!(!inputs
        .iter()
        .any(|input| input.record["nodeRunId"] == old.id));
    assert!(inputs
        .iter()
        .any(|input| input.record["nodeId"] == "host-flow-return"
            && input.text.contains("targetNodeId=prd gap")));
    finish(&conn, &id, "prd", "new-prd-evidence");
    advance(&conn, "p", &id).unwrap();
    let detail = get(&conn, "p", &id).unwrap();
    let inputs = node_sources(&conn, &detail, &current(&conn, &id, "docs-review")).unwrap();
    assert!(inputs.iter().any(|input| input.record["nodeId"] == "prd"
        && input.record["attempt"] == 2
        && input.text == "new-prd-evidence"));
    assert!(inputs
        .iter()
        .any(|input| input.record["nodeId"] == "lld" && input.record["attempt"] == 1));
    assert!(!inputs
        .iter()
        .any(|input| input.record["nodeRunId"] == old.id));
    let (text, _) = review_input(&inputs).unwrap();
    assert!(text.contains("profile-index-evidence") && text.contains("new-prd-evidence"));
    let mut oversized = inputs;
    oversized[0].text = "x".repeat(512 * 1024 + 1);
    assert!(review_input(&oversized).unwrap_err().contains("512KiB"));
}
