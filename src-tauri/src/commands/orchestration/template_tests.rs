use super::template::{
    self, ConfirmTemplatePreviewInput, CreateFlowFromTemplateInput, DefaultTemplateInput,
    SaveTemplateInput, TemplateDetail,
};
use super::*;
use rusqlite::params;
use serde_json::json;

fn node(id: &str, kind: &str, config: Value) -> FlowNode {
    FlowNode {
        id: id.into(),
        kind: kind.into(),
        title: id.into(),
        x: 10.0,
        y: 10.0,
        config,
    }
}

fn definition() -> FlowDefinition {
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes: vec![
            node(
                "start",
                "start",
                json!({"trigger":"cron","cron":"0 9 * * *","timezone":"Asia/Shanghai"}),
            ),
            node(
                "work",
                "exec",
                json!({
                    "prompt":"读取 C:\\Users\\alice\\secret.txt 使用 Bearer sk-live-secret",
                    "inputFiles":[{"path":"C:\\Users\\alice\\secret.txt"}],
                    "requirementSource":{"id":"STORY-1"},
                    "apiKey":"sk-live-secret",
                    "nested":{"token":"abc","keep":"ok"},
                    "cli":"codex"
                }),
            ),
            node("end", "end", json!({"status":"succeeded"})),
        ],
        edges: vec![
            FlowEdge {
                id: "e1".into(),
                from: "start".into(),
                to: "work".into(),
                condition: None,
                kind: None,
            },
            FlowEdge {
                id: "e2".into(),
                from: "work".into(),
                to: "end".into(),
                condition: None,
                kind: None,
            },
        ],
    }
}

fn flow(conn: &Connection, project: &str, name: &str) -> FlowDetail {
    flow::save(
        conn,
        &SaveFlowInput {
            project_id: project.into(),
            scope: "code".into(),
            id: None,
            name: name.into(),
            description: "说明".into(),
            revision: 0,
            definition: definition(),
        },
    )
    .unwrap()
}

fn template(conn: &Connection, project: &str, scope: &str, name: &str) -> TemplateDetail {
    template::save(
        conn,
        &SaveTemplateInput {
            project_id: Some(project.into()),
            scope: scope.into(),
            id: None,
            name: name.into(),
            description: "模板说明".into(),
            definition: Some(definition()),
            expected_updated_at: None,
        },
    )
    .unwrap()
}

#[test]
fn project_templates_are_isolated_and_global_templates_are_shared() {
    let conn = store::test_db();
    let project_tpl = template(&conn, "p", "project", "项目专属");
    let global_tpl = template(&conn, "p", "global", "全局共享");
    assert_eq!(project_tpl.summary.project_id.as_deref(), Some("p"));
    assert_eq!(global_tpl.summary.project_id, None);

    let p_list = template::list(&conn, "p").unwrap();
    assert!(p_list.iter().any(|item| item.id == project_tpl.summary.id));
    assert!(p_list.iter().any(|item| item.id == global_tpl.summary.id));

    let q_list = template::list(&conn, "q").unwrap();
    assert!(!q_list.iter().any(|item| item.id == project_tpl.summary.id));
    assert!(q_list.iter().any(|item| item.id == global_tpl.summary.id));
    assert!(template::get(&conn, "q", &project_tpl.summary.id).is_err());

    // 在另一项目编辑全局模板，原项目读到同一份更新；范围不能修改。
    let updated = template::save(
        &conn,
        &SaveTemplateInput {
            project_id: Some("q".into()),
            scope: "global".into(),
            id: Some(global_tpl.summary.id.clone()),
            name: "全局共享（已更新）".into(),
            description: "由 q 编辑".into(),
            definition: None,
            expected_updated_at: None,
        },
    )
    .unwrap();
    assert_eq!(updated.summary.name, "全局共享（已更新）");
    let from_p = template::get(&conn, "p", &global_tpl.summary.id).unwrap();
    assert_eq!(from_p.summary.name, "全局共享（已更新）");
    let scope_change = template::save(
        &conn,
        &SaveTemplateInput {
            project_id: Some("p".into()),
            scope: "project".into(),
            id: Some(global_tpl.summary.id.clone()),
            name: "试图改范围".into(),
            description: String::new(),
            definition: None,
            expected_updated_at: None,
        },
    );
    assert!(scope_change.unwrap_err().contains("不可更改"));
}

#[test]
fn template_save_rejects_stale_updated_at_and_keeps_the_other_window_version() {
    let conn = store::test_db();
    let saved = template(&conn, "p", "global", "并发编辑模板");
    let stale = saved.summary.updated_at;
    conn.execute(
        "UPDATE orchestration_template SET name='另一窗口版本', updatedAt=?1 WHERE id=?2",
        params![stale + 10, saved.summary.id],
    )
    .unwrap();

    let rejected = template::save(
        &conn,
        &SaveTemplateInput {
            project_id: Some("p".into()),
            scope: "global".into(),
            id: Some(saved.summary.id.clone()),
            name: "旧窗口覆盖".into(),
            description: "不应写入".into(),
            definition: None,
            expected_updated_at: Some(stale),
        },
    )
    .unwrap_err();
    assert!(rejected.contains("模板已被其他窗口更新"));
    let after_reject = template::get(&conn, "p", &saved.summary.id).unwrap();
    assert_eq!(after_reject.summary.name, "另一窗口版本");
    assert_eq!(after_reject.summary.updated_at, stale + 10);

    let accepted = template::save(
        &conn,
        &SaveTemplateInput {
            project_id: Some("p".into()),
            scope: "global".into(),
            id: Some(saved.summary.id.clone()),
            name: "已核对新版本".into(),
            description: "显式基于新版本保存".into(),
            definition: None,
            expected_updated_at: Some(after_reject.summary.updated_at),
        },
    )
    .unwrap();
    assert_eq!(accepted.summary.name, "已核对新版本");
}

#[test]
fn template_save_sanitizes_runtime_secrets_and_schedule() {
    let conn = store::test_db();
    let saved = template(&conn, "p", "global", "脱敏模板");
    let start = saved
        .definition
        .nodes
        .iter()
        .find(|item| item.id == "start")
        .unwrap();
    assert_eq!(start.config["trigger"], "manual");
    assert!(start.config.get("cron").is_none());
    let work = saved
        .definition
        .nodes
        .iter()
        .find(|item| item.id == "work")
        .unwrap();
    assert_eq!(work.config["inputFiles"], json!([]));
    assert!(work.config.get("requirementSource").is_none());
    assert!(work.config.get("apiKey").is_none());
    assert!(work.config["nested"].get("token").is_none());
    assert_eq!(work.config["nested"]["keep"], "ok");
    let prompt = work.config["prompt"].as_str().unwrap();
    assert!(!prompt.contains("sk-live-secret"));
    assert!(!prompt.contains("C:\\Users\\alice"));
    assert!(prompt.contains("已脱敏"));
}

#[test]
fn create_flow_from_template_tracks_source_and_blocks_delete_when_enabled_or_running() {
    let conn = store::test_db();
    let tpl = template(&conn, "p", "project", "可套用模板");
    let created = template::create_flow(
        &conn,
        &CreateFlowFromTemplateInput {
            project_id: "p".into(),
            scope: "code".into(),
            template_id: tpl.summary.id.clone(),
            name: "来自模板的任务".into(),
        },
    )
    .unwrap();
    assert_eq!(created.definition.nodes.len(), 3);
    assert_eq!(
        created
            .definition
            .nodes
            .iter()
            .find(|item| item.id == "start")
            .unwrap()
            .config["trigger"],
        "manual"
    );
    let template_id: Option<String> = conn
        .query_row(
            "SELECT templateId FROM orchestration_flow WHERE id=?1 AND projectId='p'",
            [&created.summary.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(template_id.as_deref(), Some(tpl.summary.id.as_str()));

    // 启用定时时阻止删除模板。
    conn.execute(
        "UPDATE orchestration_flow SET enabled=1 WHERE id=?1",
        [&created.summary.id],
    )
    .unwrap();
    let blocked = template::delete(&conn, "p", &tpl.summary.id).unwrap_err();
    assert!(blocked.contains("正在运行或已启用定时"));
    conn.execute(
        "UPDATE orchestration_flow SET enabled=0 WHERE id=?1",
        [&created.summary.id],
    )
    .unwrap();

    // 存在活动运行时也阻止删除模板。
    let published_definition = serde_json::to_string(&definition()).unwrap();
    conn.execute(
        "INSERT INTO orchestration_flow_version(id,projectId,flowId,versionNo,definitionJson,definitionHash,publishedAt,publishedBy) VALUES('ver-1','p',?1,1,?2,'h',1,'test')",
        params![created.summary.id, published_definition],
    )
    .unwrap();
    conn.execute(
        "UPDATE orchestration_flow SET publishedVersionId='ver-1' WHERE id=?1",
        [&created.summary.id],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO orchestration_run(id,projectId,flowId,versionId,trigger,startedAt,status,edgesJson,createdAt,updatedAt) VALUES('run-1','p',?1,'ver-1','manual',1,'running','[]',1,1)",
        [&created.summary.id],
    )
    .unwrap();
    let blocked = template::delete(&conn, "p", &tpl.summary.id).unwrap_err();
    assert!(blocked.contains("正在运行或已启用定时"));
    conn.execute(
        "UPDATE orchestration_run SET status='succeeded',endedAt=2 WHERE id='run-1'",
        [],
    )
    .unwrap();

    template::delete(&conn, "p", &tpl.summary.id).unwrap();
    // 模板删除后任务保留独立定义并可读取。
    let still_there = flow::get(&conn, "p", &created.summary.id).unwrap();
    assert_eq!(still_there.definition.nodes.len(), 3);
    assert!(template::get(&conn, "p", &tpl.summary.id).is_err());
}

#[test]
fn duplicate_and_delete_flow_keep_source_and_history_rules() {
    let conn = store::test_db();
    let source = flow(&conn, "p", "源任务");
    conn.execute(
        "UPDATE orchestration_flow SET enabled=1 WHERE id=?1",
        [&source.summary.id],
    )
    .unwrap();
    let duplicated = flow::duplicate(&conn, "p", &source.summary.id).unwrap();
    assert_ne!(duplicated.summary.id, source.summary.id);
    assert_eq!(duplicated.summary.name, "源任务 副本");
    assert!(!duplicated.summary.enabled);
    let dup_start = duplicated
        .definition
        .nodes
        .iter()
        .find(|item| item.id == "start")
        .unwrap();
    assert_eq!(dup_start.config["trigger"], "manual");
    assert!(dup_start.config.get("cron").is_none());
    let dup_work = duplicated
        .definition
        .nodes
        .iter()
        .find(|item| item.id == "work")
        .unwrap();
    assert_eq!(dup_work.config["inputFiles"], json!([]));
    assert!(dup_work.config.get("apiKey").is_none());
    // 源任务保持启用与原始配置不变。
    let source_after = flow::get(&conn, "p", &source.summary.id).unwrap();
    assert!(source_after.summary.enabled);
    assert_eq!(
        source_after
            .definition
            .nodes
            .iter()
            .find(|item| item.id == "start")
            .unwrap()
            .config["trigger"],
        "cron"
    );

    // 启用定时时拒绝删除；暂停后软删除并从列表隐藏，但历史行仍保留。
    assert!(flow::delete(&conn, "p", &source.summary.id)
        .unwrap_err()
        .contains("暂停定时"));
    conn.execute(
        "UPDATE orchestration_flow SET enabled=0 WHERE id=?1",
        [&source.summary.id],
    )
    .unwrap();
    flow::delete(&conn, "p", &source.summary.id).unwrap();
    assert!(!flow::list(&conn, "p", "code")
        .unwrap()
        .iter()
        .any(|item| item.id == source.summary.id));
    assert!(flow::get(&conn, "p", &source.summary.id).is_err());
    let deleted_at: Option<i64> = conn
        .query_row(
            "SELECT deletedAt FROM orchestration_flow WHERE id=?1",
            [&source.summary.id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(deleted_at.is_some());
    let event_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_event WHERE flowId=?1 AND eventType='flow_deleted'",
            [&source.summary.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(event_count, 1);
}

#[test]
fn ai_preview_is_read_only_and_confirmation_hash_rejects_changes() {
    let conn = store::test_db();
    let before: i64 = conn
        .query_row("SELECT COUNT(*) FROM orchestration_template", [], |row| {
            row.get(0)
        })
        .unwrap();
    let preview = template::draft_preview(
        &conn,
        Some("p"),
        "AI 交付模板",
        "project",
        "由 AI 起草",
        &["收集输入".into(), "实现任务".into(), "评审结果".into()],
    )
    .unwrap();
    assert_eq!(preview["kind"], "orchestration_template_preview");
    assert_eq!(preview["scope"], "project");
    assert_eq!(preview["steps"].as_array().unwrap().len(), 3);
    let after: i64 = conn
        .query_row("SELECT COUNT(*) FROM orchestration_template", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(before, after);
    let definition: FlowDefinition = serde_json::from_value(preview["definition"].clone()).unwrap();
    assert_eq!(definition.nodes.len(), 5);
    assert!(definition.nodes.iter().any(|item| item.kind == "review"));
    let payload = template::TemplatePreviewPayload {
        name: preview["name"].as_str().unwrap().into(),
        scope: preview["scope"].as_str().unwrap().into(),
        description: preview["description"].as_str().unwrap().into(),
        steps: preview["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item.as_str().unwrap().into())
            .collect(),
        definition,
    };
    let hash = preview["previewHash"].as_str().unwrap().to_string();

    // 篡改范围后旧确认失效。
    let mut changed = payload.clone();
    changed.scope = "global".into();
    let rejected = template::confirm_preview(
        &conn,
        &template::ConfirmTemplatePreviewInput {
            project_id: Some("p".into()),
            payload: changed,
            preview_hash: hash.clone(),
        },
    )
    .unwrap_err();
    assert!(rejected.contains("预览内容已变化"));
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM orchestration_template", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        before
    );

    let saved = template::confirm_preview(
        &conn,
        &template::ConfirmTemplatePreviewInput {
            project_id: Some("p".into()),
            payload,
            preview_hash: hash,
        },
    )
    .unwrap();
    assert_eq!(saved.summary.name, "AI 交付模板");
    assert_eq!(saved.summary.scope, "project");
    assert_eq!(saved.summary.node_count, 5);

    // 项目范围缺少项目上下文时拒绝；全局范围可无项目上下文预览。
    assert!(
        template::draft_preview(&conn, None, "缺少项目", "project", "", &["步骤".into()]).is_err()
    );
    let global =
        template::draft_preview(&conn, None, "全局草稿", "global", "", &["步骤".into()]).unwrap();
    assert_eq!(global["scope"], "global");
    assert!(global["scopeNotice"].as_str().unwrap().contains("其他项目"));
}

#[test]
fn seed_defaults_initializes_global_templates_once_and_allows_delete() {
    let conn = store::test_db();
    let defaults = vec![
        DefaultTemplateInput {
            key: "forward".into(),
            name: "正向开发".into(),
            description: "从目标到结果".into(),
            definition: definition(),
        },
        DefaultTemplateInput {
            key: "reverse".into(),
            name: "逆向整理".into(),
            description: "从源码梳理需求".into(),
            definition: definition(),
        },
    ];
    assert!(template::seed_defaults(&conn, &defaults).unwrap());
    let list = template::list(&conn, "p").unwrap();
    let forward = list
        .iter()
        .find(|item| item.id == "forward")
        .expect("forward 应为全局模板");
    assert_eq!(forward.scope, "global");
    assert_eq!(forward.project_id, None);
    // 全局模板对其它项目同样可见，且可作为普通全局模板编辑。
    assert!(template::list(&conn, "q")
        .unwrap()
        .iter()
        .any(|item| item.id == "reverse"));
    let edited = template::save(
        &conn,
        &SaveTemplateInput {
            project_id: Some("q".into()),
            scope: "global".into(),
            id: Some("forward".into()),
            name: "正向开发（已更新）".into(),
            description: "全局模板统一管理".into(),
            definition: None,
            expected_updated_at: None,
        },
    )
    .unwrap();
    assert_eq!(edited.summary.name, "正向开发（已更新）");
    assert_eq!(edited.summary.scope, "global");
    // 删除后不会因再次初始化而恢复。
    template::delete(&conn, "p", "forward").unwrap();
    assert!(!template::seed_defaults(&conn, &defaults).unwrap());
    assert!(!template::list(&conn, "p")
        .unwrap()
        .iter()
        .any(|item| item.id == "forward"));
    assert!(template::list(&conn, "p")
        .unwrap()
        .iter()
        .any(|item| item.id == "reverse"));
}

#[test]
fn seed_defaults_does_not_overwrite_existing_same_name_global_template() {
    let conn = store::test_db();
    let existing = template(&conn, "p", "global", "正向开发");
    let defaults = vec![DefaultTemplateInput {
        key: "forward".into(),
        name: "正向开发".into(),
        description: "默认说明".into(),
        definition: definition(),
    }];
    assert!(template::seed_defaults(&conn, &defaults).unwrap());
    let list = template::list(&conn, "p").unwrap();
    assert!(!list.iter().any(|item| item.id == "forward"));
    let kept = list
        .iter()
        .find(|item| item.id == existing.summary.id)
        .expect("既有同名全局模板应保留");
    assert_eq!(kept.description, "模板说明");
}

fn cr228_input(definition: FlowDefinition) -> SaveTemplateInput {
    SaveTemplateInput {
        project_id: Some("p".into()),
        scope: "project".into(),
        id: None,
        name: "完整流程".into(),
        description: "流程草稿".into(),
        definition: Some(definition),
        expected_updated_at: None,
    }
}

fn cr228_declaration() -> Value {
    json!({"name":"分析报告","type":"Markdown","storage":"file",
        "location":"docs/reports/analysis.md","purpose":"final","required":true})
}

#[test]
fn cr228_full_definition_edit_round_trip_keeps_graph_and_safe_nested_configuration() {
    let conn = store::test_db();
    let saved = template(&conn, "p", "project", "原模板");
    let created = template::create_flow(
        &conn,
        &CreateFlowFromTemplateInput {
            project_id: "p".into(),
            scope: "code".into(),
            template_id: saved.summary.id.clone(),
            name: "既有任务".into(),
        },
    )
    .unwrap();
    let mut edited = saved.definition.clone();
    edited.nodes[1].title = "编辑后的执行".into();
    edited.nodes[1].x = 320.0;
    edited.nodes[1].config = json!({"prompt":"修改后的完整提示词", "cli":"", "model":"",
        "nested":{"keep":{"inputs":["first","second"]},"password":"secret","runId":"old-run"},
        "deliverables":[cr228_declaration()],"artifact":{"path":"old.md"}});
    edited.nodes.insert(
        2,
        node(
            "inspect",
            "exec",
            json!({"prompt":"可编辑但尚未配置执行器"}),
        ),
    );
    edited.edges[1].to = "inspect".into();
    edited.edges.push(FlowEdge {
        id: "e3".into(),
        from: "inspect".into(),
        to: "end".into(),
        condition: None,
        kind: None,
    });
    let mut input = cr228_input(edited.clone());
    input.id = Some(saved.summary.id.clone());
    let result = template::save(&conn, &input).unwrap();
    let expected = serde_json::to_value(template::sanitize_definition(&edited)).unwrap();
    assert_eq!(serde_json::to_value(&result.definition).unwrap(), expected);
    let read = template::get(&conn, "p", &saved.summary.id).unwrap();
    assert_eq!(serde_json::to_value(read.definition).unwrap(), expected);
    assert_eq!(
        result.definition.nodes[1].config["deliverables"][0],
        cr228_declaration()
    );
    assert!(result.definition.nodes[1].config["nested"]
        .get("password")
        .is_none());
    assert!(result.definition.nodes[1].config["nested"]
        .get("runId")
        .is_none());
    assert!(result.definition.nodes[1].config.get("artifact").is_none());
    let task = flow::get(&conn, "p", &created.summary.id).unwrap();
    assert_eq!(
        serde_json::to_value(task.definition).unwrap(),
        serde_json::to_value(created.definition).unwrap()
    );
}

#[test]
fn cr228_copy_full_definition_is_independent_and_still_enforces_scope() {
    let conn = store::test_db();
    let source = template(&conn, "p", "global", "共享源模板");
    let mut draft = source.definition.clone();
    draft.nodes[1].config["deliverables"] = json!([cr228_declaration()]);
    draft.nodes[1].config["nested"]["keep"] = json!("副本内容");
    let copy = template::save(&conn, &cr228_input(draft)).unwrap();
    assert_ne!(copy.summary.id, source.summary.id);
    assert_eq!(copy.summary.scope, "project");
    assert_eq!(
        copy.definition.nodes[1].config["nested"]["keep"],
        "副本内容"
    );
    let original = template::get(&conn, "q", &source.summary.id).unwrap();
    assert_eq!(
        serde_json::to_value(original.definition).unwrap(),
        serde_json::to_value(&source.definition).unwrap()
    );
    assert!(template::get(&conn, "q", &copy.summary.id).is_err());
    let mut cross_project = cr228_input(copy.definition.clone());
    cross_project.project_id = Some("q".into());
    cross_project.id = Some(copy.summary.id.clone());
    assert!(template::save(&conn, &cross_project)
        .unwrap_err()
        .contains("不属于当前项目"));
    cross_project.project_id = Some("p".into());
    cross_project.scope = "global".into();
    assert!(template::save(&conn, &cross_project)
        .unwrap_err()
        .contains("不可更改"));
}

#[test]
fn cr228_deliverable_validation_rejects_raw_unsafe_locations_and_invalid_fields() {
    let conn = store::test_db();
    let source = template(&conn, "p", "project", "校验原件");
    let mut invalid = vec![
        Value::Null,
        json!({}),
        json!([1]),
        json!(vec![cr228_declaration(); 101]),
    ];
    for (key, value) in [
        ("name", json!(" ")),
        ("type", json!("")),
        ("location", json!("\t")),
        ("name", json!("字".repeat(101))),
        ("type", json!("t".repeat(101))),
        ("location", json!("a".repeat(2001))),
        ("required", json!("true")),
        ("storage", json!("disk")),
        ("purpose", json!("external")),
    ] {
        let mut item = cr228_declaration();
        item[key] = value;
        invalid.push(json!([item]));
    }
    for storage in ["file", "managed", "session", "database"] {
        for location in [
            " C:\\Users\\alice\\secret.md ",
            "D:/private.md",
            "/tmp/private",
            "\\\\host\\share\\secret",
            "file:///tmp/private",
            "本机 C:\\Users\\alice\\secret.md",
        ] {
            let mut item = cr228_declaration();
            item["storage"] = json!(storage);
            item["location"] = json!(location);
            invalid.push(json!([item]));
        }
    }
    for storage in ["file", "managed"] {
        for location in [
            "../report.md",
            "docs/../report.md",
            "docs\\..\\report.md",
            "https://example.invalid/report",
            "docs/rep\u{0}ort.md",
        ] {
            let mut item = cr228_declaration();
            item["storage"] = json!(storage);
            item["location"] = json!(location);
            invalid.push(json!([item]));
        }
    }
    for value in invalid {
        let mut def = source.definition.clone();
        def.nodes[1].config["deliverables"] = value.clone();
        let mut input = cr228_input(def);
        input.id = Some(source.summary.id.clone());
        assert!(template::save(&conn, &input).is_err(), "accepted {value}");
    }
    let after = template::get(&conn, "p", &source.summary.id).unwrap();
    assert_eq!(
        serde_json::to_value(after.definition).unwrap(),
        serde_json::to_value(source.definition).unwrap()
    );
}

#[test]
fn cr228_structure_rejects_disconnected_and_cyclic_graphs_but_allows_unconfigured_blank() {
    let conn = store::test_db();
    let mut blank = definition();
    blank.nodes.remove(1);
    blank.edges.truncate(1);
    blank.edges[0].to = "end".into();
    assert!(template::save(&conn, &cr228_input(blank)).is_ok());
    let mut disconnected = definition();
    disconnected.edges.pop();
    assert!(template::save(&conn, &cr228_input(disconnected))
        .unwrap_err()
        .contains("UNREACHABLE"));
    let mut cycle = definition();
    cycle.edges.push(FlowEdge {
        id: "cycle".into(),
        from: "end".into(),
        to: "work".into(),
        condition: None,
        kind: None,
    });
    assert!(template::save(&conn, &cr228_input(cycle))
        .unwrap_err()
        .contains("CYCLE"));
    let mut dangling = definition();
    dangling.edges[0].to = "missing".into();
    assert!(template::save(&conn, &cr228_input(dangling)).is_err());
    let mut no_end = definition();
    no_end.nodes.pop();
    no_end.edges.pop();
    assert!(template::save(&conn, &cr228_input(no_end)).is_err());
    let mut two_starts = definition();
    two_starts
        .nodes
        .push(node("extra-start", "start", json!({})));
    assert!(template::save(&conn, &cr228_input(two_starts))
        .unwrap_err()
        .contains("START"));
}

#[test]
fn cr228_optional_declarations_keep_old_templates_and_logical_locations_compatible() {
    let conn = store::test_db();
    let old = template(&conn, "p", "project", "旧模板");
    let mut legacy = old.definition.clone();
    legacy.edges.clear();
    conn.execute(
        "UPDATE orchestration_template SET definitionJson=?1 WHERE id=?2",
        params![serde_json::to_string(&legacy).unwrap(), old.summary.id],
    )
    .unwrap();
    let mut metadata = cr228_input(legacy.clone());
    metadata.id = Some(old.summary.id.clone());
    metadata.definition = None;
    assert!(template::save(&conn, &metadata).is_ok());
    let mut def = definition();
    def.nodes[1].config["deliverables"] = json!([
        {"storage":"session", "location":"本次运行 → 会话输出", "name":"报告", "type":"文本", "purpose":"final", "required":false},
        {"storage":"database", "location":"应用模型库 → 当前项目 → 订单（orders）", "name":"订单", "type":"设计模型", "purpose":"final", "required":true},
        {"storage":"managed", "location":" .nestcraft\\reports\\result.json ", "name":"中间结果", "type":"JSON", "purpose":"internal", "required":false}
    ]);
    let mut input = cr228_input(def);
    input.name = "位置声明兼容".into();
    assert!(template::save(&conn, &input).is_ok());
}

#[test]
fn cr228_deliverable_locations_reject_embedded_sensitive_paths() {
    let conn = store::test_db();
    for storage in ["session", "database"] {
        for location in [
            "位置：C:\\Users\\alice\\secret.md",
            "位置“D:/private.md”",
            "位置'\\\\host\\share\\secret.md'",
            "位置：FILE:///Users/alice/secret.md",
            "位置“/Users/alice/secret.md”",
            "位置：/srv/private.md",
            "前缀C:\\Users\\alice\\secret.md后缀",
            "前缀\\\\host\\share\\secret.md后缀",
            "前缀file:///tmp/private.md后缀",
            "前缀：/tmp/private.md后缀",
            "位置：/Users/alice/secret.md",
        ] {
            let mut item = cr228_declaration();
            item["storage"] = json!(storage);
            item["location"] = json!(location);
            let mut def = definition();
            def.nodes[1].config["deliverables"] = json!([item]);
            let error = template::save(&conn, &cr228_input(def)).unwrap_err();
            assert!(
                error.contains("绝对路径"),
                "accepted or misclassified {storage}: {location}: {error}"
            );
        }
    }
}

#[test]
fn cr228_deliverable_locations_allow_unicode_relative_directories() {
    let conn = store::test_db();
    for (storage, location) in [
        ("file", "文档/report.md"),
        ("managed", "docs/报告/result.md"),
        ("file", "cafe\u{0301}/report.md"),
        ("managed", "docs/cafe\u{0301}/result.md"),
    ] {
        let mut item = cr228_declaration();
        item["storage"] = json!(storage);
        item["location"] = json!(location);
        let mut def = definition();
        def.nodes[1].config["deliverables"] = json!([item]);
        let mut input = cr228_input(def);
        input.name = format!("Unicode目录-{storage}-{location}");
        let saved = template::save(&conn, &input).unwrap();
        assert_eq!(
            saved.definition.nodes[1].config["deliverables"][0]["location"],
            location
        );
    }
}

#[test]
fn cr228_deliverable_locations_are_unique_per_storage_except_session() {
    let conn = store::test_db();
    for storage in ["file", "managed", "database"] {
        let mut first = cr228_declaration();
        first["storage"] = json!(storage);
        let mut second = first.clone();
        second["name"] = json!("另一份报告");
        second["location"] = json!(" docs\\reports\\analysis.md ");
        let mut def = definition();
        def.nodes[1].config["deliverables"] = json!([first, second]);
        assert!(template::save(&conn, &cr228_input(def))
            .unwrap_err()
            .contains("位置不能重复"));
    }
    let mut def = definition();
    let mut items = Vec::new();
    for storage in ["session", "session", "file", "managed", "database"] {
        let mut item = cr228_declaration();
        item["storage"] = json!(storage);
        items.push(item);
    }
    def.nodes[1].config["deliverables"] = json!(items);
    def.nodes[0].config["deliverables"] = json!([cr228_declaration()]);
    assert!(template::save(&conn, &cr228_input(def)).is_ok());
}

fn cr228_return_definition() -> FlowDefinition {
    let mut def = definition();
    def.nodes[1].config = json!({});
    def.nodes
        .insert(2, node("review", "review", json!({"members":[]})));
    def.nodes.insert(
        3,
        node(
            "gate",
            "branch",
            json!({
                "source":"review", "expression":"verdict == \"pass\"", "maxReturns":2,
            }),
        ),
    );
    def.edges[1].to = "review".into();
    def.edges.extend([
        FlowEdge {
            id: "review-gate".into(),
            from: "review".into(),
            to: "gate".into(),
            condition: None,
            kind: None,
        },
        FlowEdge {
            id: "pass".into(),
            from: "gate".into(),
            to: "end".into(),
            condition: Some("true".into()),
            kind: None,
        },
        FlowEdge {
            id: "return".into(),
            from: "gate".into(),
            to: "work".into(),
            condition: Some("false".into()),
            kind: Some("return".into()),
        },
    ]);
    def
}

#[test]
fn cr228_return_structure_errors_block_explicit_drafts_without_requiring_cli() {
    let conn = store::test_db();
    let valid = cr228_return_definition();
    assert!(template::save(&conn, &cr228_input(valid.clone())).is_ok());
    let mut cases = Vec::new();
    let mut source = valid.clone();
    source.edges.last_mut().unwrap().from = "review".into();
    cases.push(("RETURN_SOURCE", source));
    let mut target = valid.clone();
    target.edges.last_mut().unwrap().to = "start".into();
    cases.push(("RETURN_TARGET", target));
    let mut downstream = valid.clone();
    downstream.nodes.insert(4, node("tail1", "exec", json!({})));
    downstream.nodes.insert(5, node("tail2", "exec", json!({})));
    downstream
        .edges
        .iter_mut()
        .find(|edge| edge.id == "pass")
        .unwrap()
        .to = "tail1".into();
    downstream.edges.extend([
        FlowEdge {
            id: "tail1-tail2".into(),
            from: "tail1".into(),
            to: "tail2".into(),
            condition: None,
            kind: None,
        },
        FlowEdge {
            id: "tail2-end".into(),
            from: "tail2".into(),
            to: "end".into(),
            condition: None,
            kind: None,
        },
    ]);
    downstream
        .edges
        .iter_mut()
        .find(|edge| edge.id == "return")
        .unwrap()
        .to = "tail2".into();
    cases.push(("RETURN_TARGET", downstream));
    for (code, key, value) in [
        ("RETURN_REVIEW", "source", json!("work")),
        ("SOURCE", "source", json!("end")),
        ("RETURN_LIMIT", "maxReturns", json!(-1)),
        ("RETURN_POLICY", "onReturnLimit", json!("ignore")),
        ("RETURN_TARGETS", "reworkTargets", json!(["missing"])),
    ] {
        let mut def = valid.clone();
        def.nodes
            .iter_mut()
            .find(|node| node.id == "gate")
            .unwrap()
            .config[key] = value;
        cases.push((code, def));
    }
    let mut scope = valid.clone();
    scope
        .nodes
        .insert(3, node("after-review", "exec", json!({})));
    scope
        .edges
        .iter_mut()
        .find(|edge| edge.id == "review-gate")
        .unwrap()
        .to = "after-review".into();
    scope.edges.push(FlowEdge {
        id: "after-gate".into(),
        from: "after-review".into(),
        to: "gate".into(),
        condition: None,
        kind: None,
    });
    scope
        .edges
        .iter_mut()
        .find(|edge| edge.id == "return")
        .unwrap()
        .to = "after-review".into();
    cases.push(("RETURN_REVIEW_SCOPE", scope));
    for (code, def) in cases {
        let error = template::save(&conn, &cr228_input(def)).unwrap_err();
        assert!(error.contains(code), "missing {code}: {error}");
    }
    let mut legacy = valid;
    legacy
        .nodes
        .iter_mut()
        .find(|node| node.id == "gate")
        .unwrap()
        .config["source"] = json!("work");
    assert!(template::seed_defaults(
        &conn,
        &[DefaultTemplateInput {
            key: "legacy-return".into(),
            name: "旧初始化模板".into(),
            description: String::new(),
            definition: legacy,
        }]
    )
    .is_ok());
}
