use super::*;

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "nestcraft-cr143-requirements-{}",
            uuid::Uuid::new_v4()
        ));
        for directory in [
            "docs/Plan/Epic",
            "docs/Plan/Feature",
            "docs/Plan/Story",
            "docs/LLD",
        ] {
            std::fs::create_dir_all(root.join(directory)).unwrap();
        }
        std::fs::write(root.join("AGENTS.md"), "# 隔离执行规则\n").unwrap();
        std::fs::write(
            root.join("docs/LLD/fixture.md"),
            "# 可执行设计\n输入受限；输出保留证据。\n",
        )
        .unwrap();
        std::fs::write(
            root.join("docs/Plan/Epic/EPIC-001.md"),
            "---\nid: EPIC-001\ntype: epic\n---\n# 当前史诗\n",
        )
        .unwrap();
        std::fs::write(
            root.join("docs/Plan/Feature/FEAT-001.md"),
            "---\nid: FEAT-001\ntype: feature\nparent: EPIC-001\n---\n# 当前特性\n",
        )
        .unwrap();
        std::fs::write(
            root.join("docs/Plan/Feature/FEAT-002.md"),
            "---\nid: FEAT-002\ntype: feature\nparent: EPIC-001\n---\n# 其它特性\n",
        )
        .unwrap();
        let result = Self {
            root: std::fs::canonicalize(root).unwrap(),
        };
        result.story("STORY-001", "FEAT-001", "已就绪", json!([]));
        result.story("STORY-002", "FEAT-001", "已就绪", json!([]));
        result.story("STORY-003", "FEAT-002", "已就绪", json!([]));
        std::fs::write(result.root.join(".gitignore"), "*.sqlite\n*.sqlite-*\n").unwrap();
        git_bytes(&result.root, &["init", "--quiet"]).unwrap();
        git_bytes(&result.root, &["add", "--", "."]).unwrap();
        git_bytes(
            &result.root,
            &[
                "-c",
                "user.name=CR143 fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "--quiet",
                "-m",
                "isolated fixture",
            ],
        )
        .unwrap();
        result
    }

    fn story(&self, id: &str, parent: &str, status: &str, dependencies: Value) {
        let criterion = format!("AC-{id}-01");
        let scenario = json!({
            "id":format!("SC-{id}-01"),"title":"正常场景","kind":"normal","given":"项目有效","when":"生成流程","then":"保存可编辑稿",
            "acceptanceCriteria":[criterion],
            "design":{"ui":{"refs":[],"notApplicable":"后台能力"},"lld":{"refs":["docs/LLD/fixture.md"],"notApplicable":null},"db":{"refs":[],"notApplicable":"复用现有表"}},
            "artifactDependencies":dependencies,"artifactOutputs":[{"artifactKey":"result","relativeUri":"result.md","allowEmpty":false}],
            "implementationRefs":[],"verification":{"method":"隔离单测","status":"not-run","evidenceRefs":[]},"provenance":"explicit"
        });
        std::fs::write(self.root.join(format!("docs/Plan/Story/{id}.md")), format!("---\nid: {id}\ntype: story\nparent: {parent}\nstatus: {status}\n---\n# {id}\n\n{criterion}: 可观察行为\n\n```requirement-scenarios\n[{scenario}]\n```\n")).unwrap();
    }

    fn scope(&self, kind: &str, id: &str) -> ScopeSnapshot {
        build_snapshot(
            &self.root,
            &RequirementScope {
                kind: kind.into(),
                id: id.into(),
                version: None,
            },
            code_baseline(&self.root).unwrap(),
        )
        .unwrap()
    }

    fn input(&self, snapshot: &ScopeSnapshot, request: &str) -> GenerateInput {
        GenerateInput {
            project_id: "p".into(),
            scope: RequirementScope {
                kind: "feature".into(),
                id: "FEAT-001".into(),
                version: None,
            },
            name: "隔离需求编排".into(),
            request_id: request.into(),
            expected_scope_hash: snapshot.preview.scope_hash.clone(),
        }
    }

    fn conn(&self) -> Connection {
        let conn = orchestration::store::test_db();
        conn.execute(
            "UPDATE project SET rootUri=?1 WHERE id='p'",
            [self.root.to_str().unwrap()],
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        conn
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let parent = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        if self.root.starts_with(&parent)
            && self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("nestcraft-cr143-requirements-")
        {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}

fn definition() -> FlowDefinition {
    serde_json::from_value(json!({"schemaVersion":1,"direction":"forward","origin":"ai","nodes":[{"id":"start","type":"start","title":"开始","x":0,"y":0,"config":{}},{"id":"end","type":"end","title":"结束","x":0,"y":100,"config":{}}],"edges":[{"id":"edge","from":"start","to":"end"}]})).unwrap()
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn set_story_title(fixture: &Fixture, id: &str, title: &str) {
    let path = fixture.root.join(format!("docs/Plan/Story/{id}.md"));
    let content = std::fs::read_to_string(&path).unwrap();
    let current_heading = content
        .lines()
        .find(|line| line.starts_with("# "))
        .expect("需求夹具必须包含一级标题");
    std::fs::write(
        path,
        content.replacen(current_heading, &format!("# {title}"), 1),
    )
    .unwrap();
}

fn without_display_fields(mut receipt: Value) -> Value {
    receipt.as_object_mut().unwrap().remove("title");
    receipt
        .as_object_mut()
        .unwrap()
        .remove("planningStoryTitles");
    for field in ["excluded", "executionBlockers"] {
        if let Some(stories) = receipt.get_mut(field).and_then(Value::as_array_mut) {
            for story in stories {
                story.as_object_mut().unwrap().remove("title");
            }
        }
    }
    receipt
}

#[test]
fn source_display_titles_use_server_selected_entity_and_frozen_members() {
    let fixture = Fixture::new();
    set_story_title(&fixture, "STORY-001", "取消预约与名额回补");
    for (kind, id, title) in [
        ("story", "STORY-001", "取消预约与名额回补"),
        ("feature", "FEAT-001", "当前特性"),
        ("epic", "EPIC-001", "当前史诗"),
    ] {
        let snapshot = fixture.scope(kind, id);
        let receipt = snapshot.receipt();
        assert_eq!(receipt["title"], title);
        assert_eq!(receipt["scope"]["id"], id);
        assert!(receipt["scope"].get("title").is_none());
        assert!(receipt["planningStoryTitles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|member| {
                member["storyId"] == "STORY-001" && member["title"] == "取消预约与名额回补"
            }));
        let parsed = parse_receipt(&receipt.to_string(), &snapshot.preview.scope_hash).unwrap();
        assert_eq!(parsed.story_ids, snapshot.preview.selected_story_ids);
        assert_eq!(parsed.scope.id, id);
    }
}

#[test]
fn blocked_and_excluded_display_names_do_not_change_typed_scope_or_hash_domain() {
    let fixture = Fixture::new();
    fixture.story("STORY-001", "FEAT-001", "待确认", json!([]));
    fixture.story("STORY-002", "FEAT-001", "已完成", json!([]));
    set_story_title(&fixture, "STORY-001", "等待确认的取消预约");
    set_story_title(&fixture, "STORY-002", "已完成的预约创建");
    let snapshot = fixture.scope("feature", "FEAT-001");
    let receipt = snapshot.receipt();
    assert_eq!(
        receipt["executionBlockers"][0]["title"],
        "等待确认的取消预约"
    );
    assert_eq!(receipt["excluded"][0]["title"], "已完成的预约创建");
    assert_eq!(receipt["planningStoryTitles"].as_array().unwrap().len(), 1);
    let parsed = parse_receipt(&receipt.to_string(), &snapshot.preview.scope_hash).unwrap();
    assert_eq!(
        parsed.execution_blockers,
        snapshot.preview.execution_blockers
    );
    assert_eq!(parsed.excluded, snapshot.preview.excluded);
    let facts = snapshot.frozen_sources.as_array().unwrap();
    let old_domain = serde_json::to_string(&(
        snapshot.schema_version,
        "feature",
        "FEAT-001",
        &snapshot.preview.scope_version,
        &snapshot.preview.selected_story_ids,
        &snapshot.preview.planning_story_ids,
        &snapshot.preview.eligible_story_ids,
        &snapshot.preview.excluded,
        &snapshot.preview.execution_blockers,
        facts,
        &snapshot.baseline,
    ))
    .unwrap();
    assert_eq!(
        projects::document_hash(&old_domain),
        snapshot.preview.scope_hash
    );
}

#[test]
fn saved_display_names_do_not_drift_when_source_title_changes() {
    let fixture = Fixture::new();
    set_story_title(&fixture, "STORY-001", "原始预约取消名称");
    let snapshot = fixture.scope("story", "STORY-001");
    let mut input = fixture.input(&snapshot, "frozen-display");
    input.scope = RequirementScope {
        kind: "story".into(),
        id: "STORY-001".into(),
        version: None,
    };
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    let saved = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
    let prior: String = conn.query_row(
        "SELECT snapshotJson FROM requirement_flow_request WHERE projectId='p' AND requestId='frozen-display'",
        [], |row| row.get(0),
    ).unwrap();
    set_story_title(&fixture, "STORY-001", "后来修改的预约取消名称");
    assert_eq!(snapshot.receipt()["title"], "原始预约取消名称");
    assert_eq!(
        snapshot.receipt()["planningStoryTitles"][0]["title"],
        "原始预约取消名称"
    );
    let current = fixture.scope("story", "STORY-001");
    assert_eq!(current.receipt()["title"], "后来修改的预约取消名称");
    assert_eq!(
        current.receipt()["planningStoryTitles"][0]["title"],
        "后来修改的预约取消名称"
    );
    assert_ne!(current.preview.scope_hash, snapshot.preview.scope_hash);
    let definition = orchestration::flow::get(&conn, "p", &saved.flow_id)
        .unwrap()
        .definition;
    assert!(
        verify_definition_scope(&conn, "p", &saved.flow_id, &definition)
            .unwrap_err()
            .contains("BASELINE_CHANGED")
    );
    let after: String = conn.query_row(
        "SELECT snapshotJson FROM requirement_flow_request WHERE projectId='p' AND requestId='frozen-display'",
        [], |row| row.get(0),
    ).unwrap();
    assert_eq!(after, prior);
    assert_eq!(
        prior_request(&conn, &input).unwrap().unwrap().flow_id,
        saved.flow_id
    );
}

#[test]
fn legacy_receipts_and_client_display_field_rejection_remain_compatible() {
    let fixture = Fixture::new();
    let scope = RequirementScope {
        kind: "feature".into(),
        id: "FEAT-001".into(),
        version: None,
    };
    for schema in [1, 2] {
        let snapshot = build_snapshot_version(
            &fixture.root,
            &scope,
            code_baseline(&fixture.root).unwrap(),
            schema,
        )
        .unwrap();
        let old_receipt = without_display_fields(snapshot.receipt());
        let parsed = parse_receipt(&old_receipt.to_string(), &snapshot.preview.scope_hash).unwrap();
        assert_eq!(parsed.schema_version, schema);
        assert_eq!(
            &parsed.story_ids,
            if schema == 1 {
                &snapshot.preview.eligible_story_ids
            } else {
                &snapshot.preview.selected_story_ids
            }
        );
        let input = fixture.input(&snapshot, &format!("old-persisted-schema-{schema}"));
        let mut conn = fixture.conn();
        prepare_request(&mut conn, &input, &snapshot).unwrap();
        let saved = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
        let old_json = old_receipt.to_string();
        conn.execute("UPDATE requirement_flow_request SET snapshotJson=?1 WHERE projectId='p' AND requestId=?2", params![old_json, input.request_id]).unwrap();
        let mut projected = orchestration::flow::get(&conn, "p", &saved.flow_id)
            .unwrap()
            .definition;
        projected.nodes[0].config["requirementSource"] =
            without_display_fields(projected.nodes[0].config["requirementSource"].clone());
        conn.execute(
            "UPDATE orchestration_flow SET draftJson=?1 WHERE projectId='p' AND id=?2",
            params![serde_json::to_string(&projected).unwrap(), saved.flow_id],
        )
        .unwrap();
        assert_eq!(
            prior_request(&conn, &input).unwrap().unwrap().flow_id,
            saved.flow_id
        );
        assert!(verify_definition_scope(&conn, "p", &saved.flow_id, &projected).is_ok());
        let unchanged: String = conn.query_row("SELECT snapshotJson FROM requirement_flow_request WHERE projectId='p' AND requestId=?1", [&input.request_id], |row| row.get(0)).unwrap();
        assert_eq!(unchanged, old_json);
    }
    assert!(serde_json::from_value::<RequirementScope>(
        json!({"kind":"feature","id":"FEAT-001","title":"客户端伪造名称"})
    )
    .is_err());
    assert!(serde_json::from_value::<GenerateInput>(json!({"projectId":"p","scope":{"kind":"feature","id":"FEAT-001"},"name":"流程","requestId":"client-title","expectedScopeHash":"hash","title":"客户端伪造名称"})).is_err());
    fixture.story("STORY-001", "FEAT-001", "待确认", json!([]));
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "display-is-not-authority");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    let saved = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
    let mut projected = orchestration::flow::get(&conn, "p", &saved.flow_id)
        .unwrap()
        .definition;
    projected.nodes[0].config["requirementSource"] = json!({"title":"客户端宣称可以执行","scope":{"kind":"feature","id":"FEAT-001"},"executionBlockers":[]});
    assert!(
        verify_definition_scope(&conn, "p", &saved.flow_id, &projected)
            .unwrap_err()
            .contains("EXECUTION_NOT_READY")
    );
    let old_blocked_json = without_display_fields(snapshot.receipt()).to_string();
    conn.execute(
        "UPDATE requirement_flow_request SET snapshotJson=?1 WHERE projectId='p' AND requestId=?2",
        params![old_blocked_json, input.request_id],
    )
    .unwrap();
    assert_eq!(
        prior_request(&conn, &input).unwrap().unwrap().flow_id,
        saved.flow_id
    );
    assert!(
        verify_definition_scope(&conn, "p", &saved.flow_id, &projected)
            .unwrap_err()
            .contains("EXECUTION_NOT_READY")
    );
    assert_eq!(count(&conn, "orchestration_run"), 0);
}

#[test]
fn selected_story_does_not_send_siblings_or_ancestor_bodies() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("story", "STORY-001");
    assert_eq!(snapshot.preview.eligible_story_ids, ["STORY-001"]);
    assert_eq!(snapshot.context["stories"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot.context["stories"][0]["id"], "STORY-001");
    assert!(snapshot.context["ancestors"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| item.get("content").is_none()));
    assert!(!snapshot.context.to_string().contains("STORY-003"));
}

#[test]
fn feature_and_epic_expand_only_their_selected_leaves() {
    let fixture = Fixture::new();
    assert_eq!(
        fixture
            .scope("feature", "FEAT-001")
            .preview
            .eligible_story_ids,
        ["STORY-001", "STORY-002"]
    );
    assert_eq!(
        fixture.scope("epic", "EPIC-001").preview.eligible_story_ids,
        ["STORY-001", "STORY-002", "STORY-003"]
    );
}

#[test]
fn unready_story_remains_plannable_but_blocks_execution_without_adding_external_scope() {
    let fixture = Fixture::new();
    fixture.story("STORY-001", "FEAT-001", "待确认", json!([]));
    fixture.story(
        "STORY-002",
        "FEAT-001",
        "已就绪",
        json!([{"predecessorStoryId":"STORY-001","artifactKey":"result"}]),
    );
    let snapshot = fixture.scope("feature", "FEAT-001");
    assert!(snapshot.preview.eligible_story_ids.is_empty());
    assert!(snapshot.preview.excluded.is_empty());
    assert_eq!(snapshot.preview.execution_blockers.len(), 2);
    assert_eq!(
        snapshot.preview.planning_story_ids,
        ["STORY-001", "STORY-002"]
    );
    fixture.story(
        "STORY-001",
        "FEAT-001",
        "已就绪",
        json!([{"predecessorStoryId":"STORY-003","artifactKey":"result"}]),
    );
    let external_path = fixture.root.join("docs/Plan/Story/STORY-003.md");
    let mut external_content = std::fs::read_to_string(&external_path).unwrap();
    external_content.push_str("\nEXTERNAL_BODY_MUST_NOT_BE_SENT_TO_PLANNER\n");
    std::fs::write(&external_path, external_content).unwrap();
    let snapshot = fixture.scope("story", "STORY-001");
    assert!(snapshot.preview.eligible_story_ids.is_empty());
    assert!(snapshot.preview.execution_blockers[0]
        .reasons
        .iter()
        .any(|reason| reason.contains("外部依赖")));
    assert_eq!(snapshot.context["stories"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot.context["stories"][0]["id"], "STORY-001");
    assert!(snapshot.context["stories"]
        .as_array()
        .unwrap()
        .iter()
        .all(|story| story["id"] != "STORY-003"));
    assert!(!snapshot
        .context
        .to_string()
        .contains("EXTERNAL_BODY_MUST_NOT_BE_SENT_TO_PLANNER"));
}

#[test]
fn invalid_parent_duplicate_id_and_dependency_cycle_are_rejected() {
    let fixture = Fixture::new();
    fixture.story("STORY-001", "FEAT-missing", "已就绪", json!([]));
    let scope = RequirementScope {
        kind: "story".into(),
        id: "STORY-001".into(),
        version: None,
    };
    assert!(build_snapshot(&fixture.root, &scope, "baseline".into()).is_err());
    fixture.story(
        "STORY-001",
        "FEAT-001",
        "已就绪",
        json!([{"predecessorStoryId":"STORY-002","artifactKey":"result"}]),
    );
    fixture.story(
        "STORY-002",
        "FEAT-001",
        "已就绪",
        json!([{"predecessorStoryId":"STORY-001","artifactKey":"result"}]),
    );
    let scope = RequirementScope {
        kind: "feature".into(),
        id: "FEAT-001".into(),
        version: None,
    };
    assert!(build_snapshot(&fixture.root, &scope, "baseline".into())
        .unwrap_err()
        .contains("CYCLE"));
    std::fs::copy(
        fixture.root.join("docs/Plan/Story/STORY-001.md"),
        fixture.root.join("docs/Plan/Story/STORY-001-duplicate.md"),
    )
    .unwrap();
    assert!(build_snapshot(&fixture.root, &scope, "baseline".into()).is_err());
}

#[test]
fn source_design_and_code_versions_change_scope_hash() {
    let fixture = Fixture::new();
    let original = fixture.scope("story", "STORY-001");
    std::fs::write(fixture.root.join("docs/LLD/fixture.md"), "# 已变更设计\n").unwrap();
    let changed = fixture.scope("story", "STORY-001");
    assert_ne!(original.preview.scope_hash, changed.preview.scope_hash);
    let scope = RequirementScope {
        kind: "story".into(),
        id: "STORY-001".into(),
        version: Some("stale".into()),
    };
    assert!(build_snapshot(&fixture.root, &scope, "baseline".into())
        .unwrap_err()
        .contains("BASELINE_CHANGED"));
    let scope = RequirementScope {
        kind: "story".into(),
        id: "STORY-001".into(),
        version: None,
    };
    assert_ne!(
        build_snapshot(&fixture.root, &scope, "new-code".into())
            .unwrap()
            .preview
            .scope_hash,
        changed.preview.scope_hash
    );
}

#[test]
fn draft_and_receipt_are_atomic_and_replay_survives_editing_source_projection() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "request-one");
    let mut conn = fixture.conn();
    ensure_schema(&conn).unwrap();
    assert!(prepare_request(&mut conn, &input, &snapshot)
        .unwrap()
        .is_none());
    let saved = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
    assert!(!saved.existing);
    assert_eq!(count(&conn, "orchestration_flow"), 1);
    assert_eq!(count(&conn, "orchestration_flow_version"), 0);
    assert_eq!(count(&conn, "orchestration_run"), 0);
    assert_eq!(count(&conn, "execution_task"), 0);
    let mut flow = orchestration::flow::get(&conn, "p", &saved.flow_id).unwrap();
    assert!(!flow.summary.enabled);
    assert_eq!(
        flow.definition.nodes[0].config["requirementSource"]["storyIds"],
        json!(["STORY-001", "STORY-002"])
    );
    flow.definition.nodes[0].config = json!({"trigger":"manual"});
    orchestration::flow::save(
        &conn,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: Some(saved.flow_id.clone()),
            name: input.name.clone(),
            description: String::new(),
            revision: flow.summary.revision,
            definition: flow.definition,
        },
    )
    .unwrap();
    assert_eq!(
        prior_request(&conn, &input).unwrap().unwrap().flow_id,
        saved.flow_id
    );
    let mut mismatched = input.clone();
    mismatched.name = "不同内容".into();
    assert!(prior_request(&conn, &mismatched)
        .unwrap_err()
        .contains("IDEMPOTENCY_MISMATCH"));
}

#[test]
fn launch_looks_up_immutable_origin_even_after_the_editable_marker_is_removed() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "request-origin");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    let saved = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
    let saved_definition = orchestration::flow::get(&conn, "p", &saved.flow_id)
        .unwrap()
        .definition;
    assert!(verify_definition_scope(&conn, "p", &saved.flow_id, &saved_definition).is_ok());
    assert!(
        verify_definition_scope(&conn, "q", &saved.flow_id, &saved_definition)
            .unwrap_err()
            .contains("RECEIPT_MISSING")
    );
    let mut changed = saved_definition;
    changed.nodes[0].config = json!({"trigger":"manual"});
    assert!(verify_definition_scope(&conn, "p", &saved.flow_id, &changed).is_ok());
    assert!(verify_definition_scope(&conn, "p", "manual-flow", &changed).is_ok());
    fixture.story("STORY-004", "FEAT-001", "已就绪", json!([]));
    assert!(
        verify_definition_scope(&conn, "p", &saved.flow_id, &changed)
            .unwrap_err()
            .contains("BASELINE_CHANGED")
    );
}

#[test]
fn failed_save_creates_no_partial_flow_and_request_can_be_retried() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "request-failure");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    conn.execute_batch("CREATE TRIGGER reject_requirement_receipt BEFORE UPDATE OF state ON requirement_flow_request WHEN NEW.state='saved' BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END;").unwrap();
    assert!(save_result(&mut conn, &input, &snapshot, definition()).is_err());
    assert_eq!(count(&conn, "orchestration_flow"), 0);
    assert!(prior_request(&conn, &input).unwrap().is_none());
    conn.execute_batch("DROP TRIGGER reject_requirement_receipt")
        .unwrap();
    assert!(save_result(&mut conn, &input, &snapshot, definition()).is_ok());
}

#[test]
fn source_drift_and_project_mismatch_block_save_without_flow() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "request-drift");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    std::fs::write(fixture.root.join("docs/LLD/fixture.md"), "已变化").unwrap();
    assert!(save_result(&mut conn, &input, &snapshot, definition())
        .unwrap_err()
        .contains("BASELINE_CHANGED"));
    assert_eq!(count(&conn, "orchestration_flow"), 0);
    conn.execute("UPDATE project SET type='work' WHERE id='p'", [])
        .unwrap();
    assert!(save_result(&mut conn, &input, &snapshot, definition()).is_err());
}

#[test]
fn same_scope_different_requests_reuse_a_single_draft_under_transaction_serialization() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let first = fixture.input(&snapshot, "request-a");
    let second = fixture.input(&snapshot, "request-b");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &first, &snapshot).unwrap();
    prepare_request(&mut conn, &second, &snapshot).unwrap();
    let saved = save_result(&mut conn, &first, &snapshot, definition()).unwrap();
    let reused = save_result(&mut conn, &second, &snapshot, definition()).unwrap();
    assert!(reused.existing);
    assert_eq!(saved.flow_id, reused.flow_id);
    assert_eq!(count(&conn, "orchestration_flow"), 1);
    assert_eq!(count(&conn, "requirement_flow_request"), 2);
}

#[test]
fn project_generation_permit_is_released_and_input_validation_requires_revision() {
    let permit = generation_permit("isolated-permit").unwrap();
    assert!(generation_permit("isolated-permit").is_err());
    assert!(generation_permit("isolated-other").is_ok());
    drop(permit);
    assert!(generation_permit("isolated-permit").is_ok());
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let mut input = fixture.input(&snapshot, "request");
    input.expected_scope_hash.clear();
    assert!(validate_input(&input).is_err());
}

#[test]
fn active_task_identity_uses_active_key_instead_of_guessing_from_status() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE execution_task(id TEXT,projectId TEXT,storyId TEXT,status TEXT,activeKeyHeld INTEGER); INSERT INTO execution_task VALUES('old-failed','p','STORY-001','failed',1),('other-project','q','STORY-001','running',1),('historical','p','STORY-002','running',0);").unwrap();
    assert_eq!(
        active_tasks(&conn, "p", &["STORY-001".into()]).unwrap_err(),
        "REQUIREMENT_ACTIVE_TASK:old-failed"
    );
    assert!(active_tasks(&conn, "p", &["STORY-002".into()]).is_ok());
}

#[test]
fn two_database_connections_commit_only_one_flow_for_same_scope() {
    let fixture = Fixture::new();
    let database = fixture.root.join("isolated.sqlite");
    let first_conn = Connection::open(&database).unwrap();
    first_conn.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT NOT NULL,rootUri TEXT NOT NULL);").unwrap();
    first_conn
        .execute(
            "INSERT INTO project VALUES('p','code',?1)",
            [fixture.root.to_str().unwrap()],
        )
        .unwrap();
    execution::ensure_schema(&first_conn).unwrap();
    orchestration::store::ensure_schema(&first_conn).unwrap();
    ensure_schema(&first_conn).unwrap();
    drop(first_conn);
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let handles = ["concurrent-one", "concurrent-two"]
        .into_iter()
        .map(|request_id| {
            let root = fixture.root.clone();
            let database = database.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let scope = RequirementScope {
                    kind: "feature".into(),
                    id: "FEAT-001".into(),
                    version: None,
                };
                let snapshot =
                    build_snapshot(&root, &scope, code_baseline(&root).unwrap()).unwrap();
                let input = GenerateInput {
                    project_id: "p".into(),
                    scope,
                    name: "并发测试".into(),
                    request_id: request_id.into(),
                    expected_scope_hash: snapshot.preview.scope_hash.clone(),
                };
                let mut conn = Connection::open(database).unwrap();
                conn.busy_timeout(Duration::from_secs(5)).unwrap();
                conn.execute_batch("PRAGMA foreign_keys=ON").unwrap();
                prepare_request(&mut conn, &input, &snapshot).unwrap();
                barrier.wait();
                save_result(&mut conn, &input, &snapshot, definition())
                    .unwrap()
                    .flow_id
            })
        })
        .collect::<Vec<_>>();
    let results = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results[0], results[1]);
    let conn = Connection::open(&database).unwrap();
    assert_eq!(count(&conn, "orchestration_flow"), 1);
    assert_eq!(count(&conn, "requirement_flow_request"), 2);
}

#[test]
fn missing_execution_design_can_be_planned_but_cannot_launch_after_marker_removal() {
    let fixture = Fixture::new();
    std::fs::write(fixture.root.join("docs/Plan/Story/STORY-001.md"), "---\nid: STORY-001\ntype: story\nparent: FEAT-001\nstatus: 待确认\n---\n# 保留未确认目标\n\n用户希望先规划。\n").unwrap();
    let snapshot = fixture.scope("feature", "FEAT-001");
    assert_eq!(
        snapshot.preview.selected_story_ids,
        ["STORY-001", "STORY-002"]
    );
    assert_eq!(
        snapshot.preview.planning_story_ids,
        ["STORY-001", "STORY-002"]
    );
    assert_eq!(snapshot.preview.eligible_story_ids, ["STORY-002"]);
    assert!(snapshot.preview.excluded.is_empty());
    assert_eq!(snapshot.preview.execution_blockers.len(), 1);
    assert!(snapshot.context["stories"][0]["content"]
        .as_str()
        .unwrap()
        .contains("用户希望先规划"));
    let input = fixture.input(&snapshot, "planning-only");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    let result = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
    assert_eq!(
        result.execution_blockers,
        snapshot.preview.execution_blockers
    );
    assert_eq!(
        prior_request(&conn, &input)
            .unwrap()
            .unwrap()
            .execution_blockers,
        result.execution_blockers
    );
    assert_eq!(count(&conn, "orchestration_run"), 0);
    let mut saved = orchestration::flow::get(&conn, "p", &result.flow_id)
        .unwrap()
        .definition;
    saved.nodes[0].config = json!({"trigger":"manual"});
    assert!(verify_definition_scope(&conn, "p", &result.flow_id, &saved)
        .unwrap_err()
        .contains("EXECUTION_NOT_READY"));
}

#[test]
fn invalid_scenario_is_a_planning_blocker_and_terminals_keep_their_exclusion_identity() {
    let fixture = Fixture::new();
    std::fs::write(fixture.root.join("docs/Plan/Story/STORY-001.md"), "---\nid: STORY-001\ntype: story\nparent: FEAT-001\nstatus: 已就绪\n---\n# 场景待修订\n\nAC-STORY-001-01: 保留目标\n\n```requirement-scenarios\n[{invalid}]\n```\n").unwrap();
    fixture.story("STORY-002", "FEAT-001", "已完成", json!([]));
    let snapshot = fixture.scope("feature", "FEAT-001");
    assert_eq!(
        snapshot.preview.selected_story_ids,
        ["STORY-001", "STORY-002"]
    );
    assert_eq!(snapshot.preview.planning_story_ids, ["STORY-001"]);
    assert!(snapshot.preview.eligible_story_ids.is_empty());
    assert_eq!(snapshot.preview.excluded[0].story_id, "STORY-002");
    assert!(snapshot.preview.execution_blockers[0]
        .reasons
        .iter()
        .any(|reason| reason.contains("SCENARIO_INVALID")));
    assert!(!snapshot.context["stories"]
        .to_string()
        .contains("STORY-002"));
    let receipt = parse_receipt(
        &snapshot.receipt().to_string(),
        &snapshot.preview.scope_hash,
    )
    .unwrap();
    assert_eq!(receipt.story_ids, snapshot.preview.selected_story_ids);
    assert_eq!(receipt.excluded, snapshot.preview.excluded);
}

#[test]
fn bug_scope_uses_its_real_identity_and_does_not_forge_story_execution_evidence() {
    let fixture = Fixture::new();
    std::fs::write(fixture.root.join("docs/Plan/Story/BUG-001.md"), "---\nid: BUG-001\ntype: bug\nparent: FEAT-001\nstatus: 已就绪\n---\n# 修复明确缺陷\n\nAC-BUG-001-01: 复现路径应满足目标\n").unwrap();
    let snapshot = fixture.scope("story", "BUG-001");
    assert_eq!(snapshot.preview.planning_story_ids, ["BUG-001"]);
    assert_eq!(snapshot.context["stories"][0]["kind"], "bug");
    assert_eq!(snapshot.context["stories"][0]["id"], "BUG-001");
    assert!(snapshot.preview.eligible_story_ids.is_empty());
    assert!(snapshot.preview.execution_blockers[0]
        .reasons
        .iter()
        .any(|reason| reason.contains("设计场景")));
}

#[test]
fn auxiliary_plan_documents_do_not_become_requirement_members_or_block_selected_planning() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.root.join("docs/Plan/ROADMAP-001.md"),
        "# 本地排期\n\n辅助导航不作为可执行成员。\n",
    )
    .unwrap();
    let snapshot = fixture.scope("story", "STORY-001");
    assert_eq!(snapshot.preview.planning_story_ids, ["STORY-001"]);
    assert!(!snapshot.context["stories"].to_string().contains("ROADMAP"));
}

#[test]
fn adding_a_member_between_planning_and_transaction_save_rejects_the_old_full_scope() {
    let fixture = Fixture::new();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "new-member");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    fixture.story("STORY-004", "FEAT-001", "已就绪", json!([]));
    assert!(save_result(&mut conn, &input, &snapshot, definition())
        .unwrap_err()
        .contains("BASELINE_CHANGED"));
    assert_eq!(count(&conn, "orchestration_flow"), 0);
    assert_eq!(count(&conn, "orchestration_run"), 0);
}

#[test]
fn source_code_change_in_transaction_window_is_rejected_in_a_real_git_fixture() {
    let fixture = Fixture::new();
    std::fs::write(fixture.root.join("source.txt"), "first source\n").unwrap();
    let snapshot = fixture.scope("feature", "FEAT-001");
    let input = fixture.input(&snapshot, "code-drift");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    std::fs::write(fixture.root.join("source.txt"), "changed source\n").unwrap();
    assert_ne!(code_baseline(&fixture.root).unwrap(), snapshot.baseline);
    assert!(save_result(&mut conn, &input, &snapshot, definition())
        .unwrap_err()
        .contains("BASELINE_CHANGED"));
    assert_eq!(count(&conn, "orchestration_flow"), 0);
}

#[test]
fn legacy_receipt_preserves_its_hash_and_launch_validation_without_becoming_schema_two() {
    let fixture = Fixture::new();
    let scope = RequirementScope {
        kind: "feature".into(),
        id: "FEAT-001".into(),
        version: None,
    };
    let snapshot = build_snapshot_version(
        &fixture.root,
        &scope,
        code_baseline(&fixture.root).unwrap(),
        1,
    )
    .unwrap();
    let input = fixture.input(&snapshot, "legacy-receipt");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    let result = save_result(&mut conn, &input, &snapshot, definition()).unwrap();
    let receipt: String = conn.query_row("SELECT snapshotJson FROM requirement_flow_request WHERE projectId='p' AND requestId='legacy-receipt'", [], |row| row.get(0)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&receipt).unwrap()["schemaVersion"],
        1
    );
    assert_eq!(
        prior_request(&conn, &input)
            .unwrap()
            .unwrap()
            .planning_story_ids,
        ["STORY-001", "STORY-002"]
    );
    let saved = orchestration::flow::get(&conn, "p", &result.flow_id).unwrap();
    assert!(verify_definition_scope(&conn, "p", &result.flow_id, &saved.definition).is_ok());
    assert_ne!(
        fixture.scope("feature", "FEAT-001").preview.scope_hash,
        snapshot.preview.scope_hash
    );
}

#[test]
fn unreadable_entity_metadata_is_not_silently_treated_as_a_roadmap() {
    let fixture = Fixture::new();
    std::fs::write(
        fixture.root.join("docs/Plan/Story/STORY-004.md"),
        "---\nid: STORY-004\ntype: unsupported\nparent: FEAT-001\n---\n# 不可省略的正式需求\n",
    )
    .unwrap();
    let scope = RequirementScope {
        kind: "feature".into(),
        id: "FEAT-001".into(),
        version: None,
    };
    assert!(
        build_snapshot(&fixture.root, &scope, code_baseline(&fixture.root).unwrap())
            .unwrap_err()
            .contains("SOURCE_INCOMPLETE")
    );
}

#[test]
fn unfinished_legacy_request_keeps_its_original_schema_and_hash_when_retried() {
    let fixture = Fixture::new();
    let scope = RequirementScope {
        kind: "feature".into(),
        id: "FEAT-001".into(),
        version: None,
    };
    let snapshot = build_snapshot_version(
        &fixture.root,
        &scope,
        code_baseline(&fixture.root).unwrap(),
        1,
    )
    .unwrap();
    let input = fixture.input(&snapshot, "legacy-interrupted");
    let mut conn = fixture.conn();
    prepare_request(&mut conn, &input, &snapshot).unwrap();
    let old_json = without_display_fields(snapshot.receipt()).to_string();
    conn.execute(
        "UPDATE requirement_flow_request SET snapshotJson=?1 WHERE requestId='legacy-interrupted'",
        [&old_json],
    )
    .unwrap();
    for state in ["planning", "failed"] {
        conn.execute(
            "UPDATE requirement_flow_request SET state=?1 WHERE requestId='legacy-interrupted'",
            [state],
        )
        .unwrap();
        assert!(prior_request(&conn, &input).unwrap().is_none());
        let version = request_snapshot_version(&conn, &input).unwrap();
        assert_eq!(version, 1);
        let retry = build_snapshot_version(
            &fixture.root,
            &input.scope,
            code_baseline(&fixture.root).unwrap(),
            version,
        )
        .unwrap();
        assert_eq!(retry.preview.scope_hash, input.expected_scope_hash);
    }
    assert!(save_result(&mut conn, &input, &snapshot, definition()).is_ok());
    assert_eq!(count(&conn, "orchestration_flow"), 1);
    let unchanged: String = conn.query_row("SELECT snapshotJson FROM requirement_flow_request WHERE requestId='legacy-interrupted'", [], |row| row.get(0)).unwrap();
    assert_eq!(unchanged, old_json);
}
