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

fn graph(source: bool, cron: Option<&str>) -> FlowDefinition {
    let config = cron
        .map(|expression| json!({"trigger":"cron","cron":expression,"timezone":"UTC"}))
        .unwrap_or_else(|| json!({"trigger":"manual"}));
    let mut nodes = vec![
        node("start", "start", config),
        node("end", "end", json!({})),
    ];
    let edges = if source {
        nodes.push(node(
            "source",
            "system",
            json!({"action":"source_manifest"}),
        ));
        [("one", "start", "source"), ("two", "source", "end")].to_vec()
    } else {
        [("one", "start", "end")].to_vec()
    };
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes,
        edges: edges
            .into_iter()
            .map(|(id, from, to)| FlowEdge {
                id: id.into(),
                from: from.into(),
                to: to.into(),
                condition: None,
                kind: None,
            })
            .collect(),
    }
}

struct Fixture {
    conn: Connection,
    root: std::path::PathBuf,
    draft: FlowDetail,
}

impl Fixture {
    fn new(definition: FlowDefinition) -> Self {
        let root = std::env::temp_dir().join(format!("cr143-actions-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        let conn = store::test_db();
        conn.execute(
            "UPDATE project SET rootUri=?1 WHERE id='p'",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        let draft = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: None,
                name: "隔离动作夹具".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        Self { conn, root, draft }
    }

    fn intent<'a>(&'a self, action: &'static str, request: &'a str) -> Intent<'a> {
        Intent {
            project_id: "p",
            flow_id: &self.draft.summary.id,
            revision: self.draft.summary.revision,
            request_id: request,
            action,
        }
    }

    fn count(&self, table: &str) -> i64 {
        self.conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    fn launch(&self, intent: &Intent<'_>) -> Result<(RunDetail, bool), String> {
        let root = self.root.to_string_lossy();
        let canonical = files::root(&root).unwrap().to_string_lossy().into_owned();
        commit_start(&self.conn, intent, &root, &canonical, json!({}))
    }

    fn launch_again(
        &self,
        intent: &Intent<'_>,
        original: &str,
    ) -> Result<(RunDetail, bool), String> {
        let root = self.root.to_string_lossy();
        let canonical = files::root(&root).unwrap().to_string_lossy().into_owned();
        commit_start_with_origin(
            &self.conn,
            intent,
            &root,
            &canonical,
            json!({}),
            Some(original),
        )
    }

    fn failed_run(&self) -> String {
        let frozen = flow::publish(
            &self.conn,
            "p",
            &self.draft.summary.id,
            self.draft.summary.revision,
        )
        .unwrap();
        let id = run::create_inner(
            &self.conn,
            "p",
            &frozen.summary.id,
            "manual",
            None,
            json!({}),
        )
        .unwrap();
        run::set_status(&self.conn, "p", &id, "failed", Some("隔离夹具：执行失败")).unwrap();
        id
    }

    fn plan_state(&self) -> (Option<String>, bool, Option<i64>) {
        self.conn.query_row(
            "SELECT publishedVersionId,enabled,nextPlannedAt FROM orchestration_flow WHERE projectId='p' AND id=?1",
            [&self.draft.summary.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn one_action_freezes_once_replays_and_rejects_changed_intent() {
    let fixture = Fixture::new(graph(false, None));
    let intent = fixture.intent("start", "test-action");
    let (first, created) = fixture.launch(&intent).unwrap();
    assert!(created);
    let (replayed, created) = fixture.launch(&intent).unwrap();
    assert!(!created);
    assert_eq!(first.summary.id, replayed.summary.id);
    assert_eq!(fixture.count("orchestration_run"), 1);
    assert_eq!(fixture.count("orchestration_flow_version"), 1);
    assert_eq!(fixture.count("orchestration_action_request"), 1);
    for changed in [
        Intent {
            revision: intent.revision + 1,
            ..intent
        },
        Intent {
            action: "schedule_enable",
            ..intent
        },
        Intent {
            flow_id: "another-flow",
            ..intent
        },
    ] {
        assert!(changed
            .replay(&fixture.conn)
            .unwrap_err()
            .starts_with("IDEMPOTENCY_CONFLICT"));
    }
    assert!(
        legacy_run_receipt(&fixture.conn, "p", &fixture.draft.summary.id, "test-action")
            .unwrap_err()
            .starts_with("IDEMPOTENCY_CONFLICT")
    );
}

#[test]
fn legacy_request_is_preserved_and_new_action_rejects_its_request_id() {
    let fixture = Fixture::new(graph(false, None));
    let frozen = flow::publish(
        &fixture.conn,
        "p",
        &fixture.draft.summary.id,
        fixture.draft.summary.revision,
    )
    .unwrap();
    let run_id = run::create_inner(
        &fixture.conn,
        "p",
        &frozen.summary.id,
        "manual",
        None,
        json!({}),
    )
    .unwrap();
    fixture.conn.execute("INSERT INTO orchestration_request(projectId,requestId,flowId,runId,createdAt) VALUES('p','legacy',?1,?2,0)",
        params![fixture.draft.summary.id, run_id]).unwrap();
    assert_eq!(
        legacy_run_receipt(&fixture.conn, "p", &fixture.draft.summary.id, "legacy").unwrap(),
        Some(run_id)
    );
    assert!(
        legacy_run_receipt(&fixture.conn, "p", "wrong-flow", "legacy")
            .unwrap_err()
            .starts_with("IDEMPOTENCY_CONFLICT")
    );
    let intent = Intent {
        project_id: "p",
        flow_id: &fixture.draft.summary.id,
        revision: fixture.draft.summary.revision,
        request_id: "legacy",
        action: "start",
    };
    assert!(intent
        .replay(&fixture.conn)
        .unwrap_err()
        .starts_with("IDEMPOTENCY_CONFLICT"));
}

#[test]
fn failure_after_freeze_rolls_back_version_run_nodes_and_receipt() {
    let fixture = Fixture::new(graph(false, None));
    fixture.conn.execute_batch("CREATE TRIGGER fail_receipt BEFORE INSERT ON orchestration_action_request BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END;").unwrap();
    let intent = fixture.intent("start", "test-action");
    assert!(fixture
        .launch(&intent)
        .unwrap_err()
        .contains("injected receipt failure"));
    for table in [
        "orchestration_flow_version",
        "orchestration_version_access",
        "orchestration_run",
        "orchestration_node_run",
        "orchestration_action_request",
    ] {
        assert_eq!(fixture.count(table), 0, "{table} must roll back");
    }
    assert!(flow::get(&fixture.conn, "p", &fixture.draft.summary.id)
        .unwrap()
        .summary
        .published_version_id
        .is_none());
}

#[test]
fn stale_revision_or_project_root_cannot_commit_a_captured_run() {
    let fixture = Fixture::new(graph(false, None));
    let intent = Intent {
        revision: fixture.draft.summary.revision - 1,
        ..fixture.intent("start", "test-action")
    };
    assert!(fixture
        .launch(&intent)
        .unwrap_err()
        .starts_with("REVISION_CONFLICT"));
    let intent = fixture.intent("start", "test-action");
    let old_root = fixture.root.to_string_lossy();
    let canonical = files::root(&old_root)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    fixture
        .conn
        .execute(
            "UPDATE project SET rootUri='different-root' WHERE id='p'",
            [],
        )
        .unwrap();
    assert!(
        commit_start(&fixture.conn, &intent, &old_root, &canonical, json!({}))
            .unwrap_err()
            .starts_with("REVISION_CONFLICT")
    );
    assert_eq!(fixture.count("orchestration_run"), 0);
    assert_eq!(fixture.count("orchestration_flow_version"), 0);
}

#[test]
fn unchanged_source_scope_with_binary_extension_enables_and_captures_consistently() {
    let fixture = Fixture::new(graph(true, Some("* * * * *")));
    std::fs::write(fixture.root.join("src/fixture.json"), b"{\0}").unwrap();
    let root = fixture.root.to_string_lossy();
    let canonical = files::root(&root).unwrap().to_string_lossy().into_owned();
    let enabled_scope = scope::inventory(&root, "reverse", true).unwrap();
    assert_eq!(enabled_scope.paths, vec!["src/main.rs"]);
    let intent = fixture.intent("schedule_enable", "test-action");
    let enabled = commit_schedule(
        &fixture.conn,
        &intent,
        Some((&root, &canonical, Some(&enabled_scope))),
    )
    .unwrap();
    assert!(enabled.summary.enabled);
    let (_, current_scope, _frozen) = capture_inputs(&root, &enabled.definition).unwrap();
    store::verify_source_paths(
        &fixture.conn,
        "p",
        enabled.summary.published_version_id.as_deref().unwrap(),
        current_scope.as_ref(),
    )
    .unwrap();
    assert_eq!(
        fixture.count("orchestration_run"),
        0,
        "enabling must not launch immediately"
    );
}

#[test]
fn impossible_schedule_rolls_back_frozen_version_and_action_receipt() {
    let fixture = Fixture::new(graph(false, Some("0 9 31 2 *")));
    let root = fixture.root.to_string_lossy();
    let canonical = files::root(&root).unwrap().to_string_lossy().into_owned();
    let intent = fixture.intent("schedule_enable", "test-action");
    assert!(
        commit_schedule(&fixture.conn, &intent, Some((&root, &canonical, None)))
            .unwrap_err()
            .starts_with("SCHEDULE_NO_OCCURRENCE")
    );
    assert_eq!(fixture.count("orchestration_flow_version"), 0);
    assert_eq!(fixture.count("orchestration_action_request"), 0);
    assert!(
        !flow::get(&fixture.conn, "p", &fixture.draft.summary.id)
            .unwrap()
            .summary
            .enabled
    );
}

#[test]
fn source_manifest_is_explicit_configuration_for_every_template_source() {
    let mut definition = graph(true, None);
    for direction in ["forward", "reverse"] {
        definition.direction = direction.into();
        assert!(definition.uses_project_source());
        assert!(flow::validate(&definition).is_empty());
    }
}

#[test]
fn failed_cron_can_run_once_without_changing_the_existing_schedule_or_definition() {
    for enabled in [true, false] {
        let fixture = Fixture::new(graph(false, Some("0 9 * * *")));
        let original = fixture.failed_run();
        fixture
            .conn
            .execute(
                "UPDATE orchestration_flow SET enabled=?1,nextPlannedAt=?2 WHERE id=?3",
                params![
                    enabled,
                    if enabled {
                        Some(1_900_000_000_000i64)
                    } else {
                        None
                    },
                    fixture.draft.summary.id
                ],
            )
            .unwrap();
        let plan = fixture.plan_state();
        let intent = fixture.intent("start", "failed-cron-once");
        assert!(draft_for_action(&fixture.conn, &intent, "manual")
            .unwrap_err()
            .contains("定时流程"));
        draft_for_action_with_origin(&fixture.conn, &intent, "manual", Some(&original)).unwrap();
        let (started, created) = fixture.launch_again(&intent, &original).unwrap();
        assert!(created);
        assert_eq!(started.summary.trigger, "manual");
        assert_ne!(Some(started.summary.version_id.clone()), plan.0);
        assert_eq!(fixture.plan_state(), plan);
        let current = flow::get(&fixture.conn, "p", &fixture.draft.summary.id).unwrap();
        assert_eq!(
            cfg_str(&start_config(&current.definition), "trigger", ""),
            "cron"
        );
        assert_eq!(
            cfg_str(&start_config(&started.definition), "cron", ""),
            "0 9 * * *"
        );
        assert_eq!(
            started
                .events
                .iter()
                .find(|event| event["type"] == "current_draft_started")
                .unwrap()["payload"]["rerunOf"],
            original
        );
        let (replayed, created) = fixture.launch_again(&intent, &original).unwrap();
        assert!(!created);
        assert_eq!(started.summary.id, replayed.summary.id);
        assert_eq!(fixture.plan_state(), plan);
    }
}

#[test]
fn rerun_request_binds_the_failed_origin_and_rejects_ordinary_start_reuse() {
    let fixture = Fixture::new(graph(false, None));
    let original = fixture.failed_run();
    let another = fixture.failed_run();
    let intent = fixture.intent("start", "rerun-bound");
    let (started, _) = fixture.launch_again(&intent, &original).unwrap();
    for rerun_of in [None, Some(another.as_str())] {
        assert!(commit_start_with_origin(
            &fixture.conn,
            &intent,
            fixture.root.to_string_lossy().as_ref(),
            files::root(fixture.root.to_string_lossy().as_ref())
                .unwrap()
                .to_string_lossy()
                .as_ref(),
            json!({}),
            rerun_of,
        )
        .unwrap_err()
        .starts_with("IDEMPOTENCY_CONFLICT"));
    }
    assert_eq!(fixture.count("orchestration_run"), 3);
    run::set_status(
        &fixture.conn,
        "p",
        &started.summary.id,
        "failed",
        Some("test"),
    )
    .unwrap();
    let ordinary = fixture.intent("start", "ordinary-bound");
    fixture.launch(&ordinary).unwrap();
    assert!(fixture
        .launch_again(&ordinary, &original)
        .unwrap_err()
        .starts_with("IDEMPOTENCY_CONFLICT"));
}

#[test]
fn rerun_source_must_be_failed_and_belong_to_the_current_project_and_flow() {
    let fixture = Fixture::new(graph(false, None));
    let original = fixture.failed_run();
    let intent = fixture.intent("start", "source-check");
    run::set_status(&fixture.conn, "p", &original, "running", None).unwrap();
    assert!(fixture
        .launch_again(&intent, &original)
        .unwrap_err()
        .starts_with("RERUN_SOURCE_INVALID"));
    run::set_status(&fixture.conn, "p", &original, "failed", Some("fixture")).unwrap();
    let wrong_flow = Intent {
        flow_id: "not-the-source-flow",
        ..intent
    };
    assert!(
        verify_rerun_source(&fixture.conn, &wrong_flow, Some(&original))
            .unwrap_err()
            .starts_with("RERUN_SOURCE_INVALID")
    );
    let wrong_project = Intent {
        project_id: "q",
        ..intent
    };
    assert!(verify_rerun_source(&fixture.conn, &wrong_project, Some(&original)).is_err());
    assert!(verify_rerun_source(&fixture.conn, &intent, Some(""))
        .unwrap_err()
        .starts_with("RERUN_SOURCE_INVALID"));
    assert_eq!(fixture.count("orchestration_action_request"), 0);
}

#[test]
fn rerun_rechecks_source_state_revision_capability_and_old_version_access_before_commit() {
    let fixture = Fixture::new(graph(false, Some("0 9 * * *")));
    let original = fixture.failed_run();
    let intent = fixture.intent("start", "capture-then-check");
    draft_for_action_with_origin(&fixture.conn, &intent, "manual", Some(&original)).unwrap();
    let before = (
        fixture.count("orchestration_run"),
        fixture.count("orchestration_flow_version"),
        fixture.plan_state(),
    );
    run::set_status(&fixture.conn, "p", &original, "succeeded", None).unwrap();
    assert!(fixture
        .launch_again(&intent, &original)
        .unwrap_err()
        .starts_with("RERUN_SOURCE_INVALID"));
    run::set_status(&fixture.conn, "p", &original, "failed", Some("fixture")).unwrap();
    let stale = Intent {
        revision: intent.revision - 1,
        ..intent
    };
    assert!(fixture
        .launch_again(&stale, &original)
        .unwrap_err()
        .starts_with("REVISION_CONFLICT"));
    let root = fixture.root.to_string_lossy();
    fixture
        .conn
        .execute(
            "INSERT INTO orchestration_authorization VALUES('p',0,'fixture','revoked',0,0,?1)",
            [root.as_ref()],
        )
        .unwrap();
    assert!(fixture
        .launch_again(&intent, &original)
        .unwrap_err()
        .starts_with("permission_denied"));
    fixture
        .conn
        .execute(
            "DELETE FROM orchestration_authorization WHERE projectId='p'",
            [],
        )
        .unwrap();
    let mut changed = fixture.draft.definition.clone();
    changed.nodes[0].config["nativeExport"] = json!(true);
    fixture
        .conn
        .execute(
            "UPDATE orchestration_flow SET draftJson=?1 WHERE id=?2",
            params![changed_json(&changed), fixture.draft.summary.id],
        )
        .unwrap();
    assert!(fixture
        .launch_again(&intent, &original)
        .unwrap_err()
        .contains("not_connected"));
    assert_eq!(
        (
            fixture.count("orchestration_run"),
            fixture.count("orchestration_flow_version"),
            fixture.plan_state()
        ),
        before
    );
    assert_eq!(fixture.count("orchestration_action_request"), 0);
}

fn changed_json(definition: &FlowDefinition) -> String {
    serde_json::to_string(definition).unwrap()
}

#[test]
fn rerun_restore_and_origin_event_failures_roll_back_the_entire_operation() {
    for trigger in [
        "CREATE TRIGGER fail_restore BEFORE UPDATE OF publishedVersionId ON orchestration_flow WHEN NEW.enabled=1 BEGIN SELECT RAISE(ABORT,'injected plan restore failure'); END;",
        "CREATE TRIGGER fail_origin BEFORE INSERT ON orchestration_event WHEN NEW.eventType='current_draft_started' BEGIN SELECT RAISE(ABORT,'injected origin event failure'); END;",
    ] {
        let fixture = Fixture::new(graph(false, Some("0 9 * * *")));
        let original = fixture.failed_run();
        fixture.conn.execute("UPDATE orchestration_flow SET enabled=1,nextPlannedAt=1900000000000 WHERE id=?1", [&fixture.draft.summary.id]).unwrap();
        let before = (fixture.count("orchestration_run"), fixture.count("orchestration_flow_version"), fixture.count("orchestration_version_access"), fixture.count("orchestration_node_run"), fixture.plan_state());
        fixture.conn.execute_batch(trigger).unwrap();
        let intent = fixture.intent("start", "rollback-rerun");
        assert!(fixture.launch_again(&intent, &original).unwrap_err().contains("injected"));
        assert_eq!((fixture.count("orchestration_run"), fixture.count("orchestration_flow_version"), fixture.count("orchestration_version_access"), fixture.count("orchestration_node_run"), fixture.plan_state()), before);
        assert_eq!(fixture.count("orchestration_action_request"), 0);
    }
}

#[test]
fn committed_rerun_replays_after_original_run_is_explicitly_retried() {
    let fixture = Fixture::new(graph(false, None));
    let original = fixture.failed_run();
    let intent = fixture.intent("start", "committed-rerun");
    let (first, _) = fixture.launch_again(&intent, &original).unwrap();
    run::set_status(
        &fixture.conn,
        "p",
        &original,
        "running",
        Some("显式节点重试"),
    )
    .unwrap();
    let (replayed, created) = fixture.launch_again(&intent, &original).unwrap();
    assert!(!created);
    assert_eq!(replayed.summary.id, first.summary.id);
    let another_request = fixture.intent("start", "new-rerun-after-source-retry");
    assert!(fixture
        .launch_again(&another_request, &original)
        .unwrap_err()
        .starts_with("RERUN_SOURCE_INVALID"));
    assert_eq!(fixture.count("orchestration_run"), 2);
}

#[test]
fn captured_rerun_keeps_a_plan_paused_or_advanced_after_preparation() {
    for enabled in [false, true] {
        let fixture = Fixture::new(graph(false, Some("0 9 * * *")));
        let original = fixture.failed_run();
        let intent = fixture.intent("start", "latest-plan-state");
        draft_for_action_with_origin(&fixture.conn, &intent, "manual", Some(&original)).unwrap();
        fixture
            .conn
            .execute(
                "UPDATE orchestration_flow SET enabled=?1,nextPlannedAt=?2 WHERE id=?3",
                params![
                    enabled,
                    if enabled {
                        Some(1_900_123_456_000i64)
                    } else {
                        None
                    },
                    fixture.draft.summary.id
                ],
            )
            .unwrap();
        let plan = fixture.plan_state();
        fixture.launch_again(&intent, &original).unwrap();
        assert_eq!(fixture.plan_state(), plan);
    }
}

#[test]
fn changed_capture_root_is_rejected_before_writing_an_overlap_drop() {
    let fixture = Fixture::new(graph(false, None));
    let original = fixture.failed_run();
    let intent = fixture.intent("start", "moved-source-overlap");
    let root = fixture.root.to_string_lossy();
    let canonical = files::root(&root).unwrap().to_string_lossy().into_owned();
    draft_for_action_with_origin(&fixture.conn, &intent, "manual", Some(&original)).unwrap();
    run::create_inner(
        &fixture.conn,
        "p",
        &fixture.draft.summary.id,
        "manual",
        None,
        json!({}),
    )
    .unwrap();
    let before = fixture.count("orchestration_event");
    fixture
        .conn
        .execute(
            "UPDATE project SET rootUri=?1 WHERE id='p'",
            [fixture.root.join("src").to_string_lossy().as_ref()],
        )
        .unwrap();
    assert!(commit_start_with_origin(
        &fixture.conn,
        &intent,
        &root,
        &canonical,
        json!({}),
        Some(&original)
    )
    .unwrap_err()
    .starts_with("REVISION_CONFLICT"));
    assert_eq!(fixture.count("orchestration_event"), before);
    assert_eq!(fixture.count("orchestration_action_request"), 0);
}

#[test]
fn ordinary_start_replays_legacy_payload_without_a_rerun_binding() {
    for with_event in [false, true] {
        let fixture = Fixture::new(graph(false, None));
        let original = fixture.failed_run();
        let intent = fixture.intent("start", "old-current-receipt");
        let detail = run::get(&fixture.conn, "p", &original).unwrap();
        intent
            .save_receipt(
                &fixture.conn,
                Some(&detail.summary.version_id),
                Some(&original),
            )
            .unwrap();
        if with_event {
            store::event(
                &fixture.conn,
                "p",
                Some(&fixture.draft.summary.id),
                Some(&original),
                None,
                "current_draft_started",
                json!({"revision":intent.revision,"requestId":intent.request_id}),
            )
            .unwrap();
        }
        let (replayed, created) = fixture.launch(&intent).unwrap();
        assert!(!created);
        assert_eq!(replayed.summary.id, original);
        assert!(fixture
            .launch_again(&intent, &original)
            .unwrap_err()
            .starts_with("IDEMPOTENCY_CONFLICT"));
        assert_eq!(fixture.count("orchestration_run"), 1);
    }
}

#[test]
fn rerun_preserves_captured_current_inputs_and_rejects_outside_project_paths() {
    let mut definition = graph(false, Some("0 9 * * *"));
    definition.nodes[0].config["inputFiles"] = json!(["input.md"]);
    let fixture = Fixture::new(definition);
    std::fs::write(fixture.root.join("input.md"), "捕获时的输入资料").unwrap();
    let original = fixture.failed_run();
    let intent = fixture.intent("start", "rerun-captured-input");
    let (root, draft) =
        draft_for_action_with_origin(&fixture.conn, &intent, "manual", Some(&original)).unwrap();
    let (snapshots, _, frozen) = capture_inputs(&root, &draft.definition).unwrap();
    assert!(frozen.is_none());
    std::fs::write(fixture.root.join("input.md"), "捕获之后的新内容").unwrap();
    let canonical = files::root(&root).unwrap().to_string_lossy().into_owned();
    let (started, _) = commit_start_with_origin(
        &fixture.conn,
        &intent,
        &root,
        &canonical,
        snapshots,
        Some(&original),
    )
    .unwrap();
    let persisted: String = fixture
        .conn
        .query_row(
            "SELECT inputSnapshotsJson FROM orchestration_run WHERE id=?1",
            [&started.summary.id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(persisted.contains("捕获时的输入资料"));
    assert!(!persisted.contains("捕获之后的新内容"));
    let mut unsafe_definition = draft.definition.clone();
    unsafe_definition.nodes[0].config["inputFiles"] = json!(["../outside.md"]);
    let before = (
        fixture.count("orchestration_run"),
        fixture.count("orchestration_flow_version"),
        fixture.count("orchestration_action_request"),
    );
    assert!(capture_inputs(&root, &unsafe_definition)
        .err()
        .unwrap()
        .starts_with("permission_denied"));
    assert_eq!(
        (
            fixture.count("orchestration_run"),
            fixture.count("orchestration_flow_version"),
            fixture.count("orchestration_action_request")
        ),
        before
    );
}
