use super::*;
use super::template::{self, ConfirmTemplatePreviewInput, CreateFlowFromTemplateInput, SaveTemplateInput, TemplateDetail};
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
            FlowEdge { id: "e1".into(), from: "start".into(), to: "work".into(), condition: None, kind: None },
            FlowEdge { id: "e2".into(), from: "work".into(), to: "end".into(), condition: None, kind: None },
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
        },
    );
    assert!(scope_change.unwrap_err().contains("不可更改"));
}

#[test]
fn template_save_sanitizes_runtime_secrets_and_schedule() {
    let conn = store::test_db();
    let saved = template(&conn, "p", "global", "脱敏模板");
    let start = saved.definition.nodes.iter().find(|item| item.id == "start").unwrap();
    assert_eq!(start.config["trigger"], "manual");
    assert!(start.config.get("cron").is_none());
    let work = saved.definition.nodes.iter().find(|item| item.id == "work").unwrap();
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
        created.definition.nodes.iter().find(|item| item.id == "start").unwrap().config["trigger"],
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
    conn.execute("UPDATE orchestration_flow SET enabled=1 WHERE id=?1", [&created.summary.id]).unwrap();
    let blocked = template::delete(&conn, "p", &tpl.summary.id).unwrap_err();
    assert!(blocked.contains("正在运行或已启用定时"));
    conn.execute("UPDATE orchestration_flow SET enabled=0 WHERE id=?1", [&created.summary.id]).unwrap();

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
    conn.execute("UPDATE orchestration_run SET status='succeeded',endedAt=2 WHERE id='run-1'", []).unwrap();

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
    conn.execute("UPDATE orchestration_flow SET enabled=1 WHERE id=?1", [&source.summary.id]).unwrap();
    let duplicated = flow::duplicate(&conn, "p", &source.summary.id).unwrap();
    assert_ne!(duplicated.summary.id, source.summary.id);
    assert_eq!(duplicated.summary.name, "源任务 副本");
    assert!(!duplicated.summary.enabled);
    let dup_start = duplicated.definition.nodes.iter().find(|item| item.id == "start").unwrap();
    assert_eq!(dup_start.config["trigger"], "manual");
    assert!(dup_start.config.get("cron").is_none());
    let dup_work = duplicated.definition.nodes.iter().find(|item| item.id == "work").unwrap();
    assert_eq!(dup_work.config["inputFiles"], json!([]));
    assert!(dup_work.config.get("apiKey").is_none());
    // 源任务保持启用与原始配置不变。
    let source_after = flow::get(&conn, "p", &source.summary.id).unwrap();
    assert!(source_after.summary.enabled);
    assert_eq!(
        source_after.definition.nodes.iter().find(|item| item.id == "start").unwrap().config["trigger"],
        "cron"
    );

    // 启用定时时拒绝删除；暂停后软删除并从列表隐藏，但历史行仍保留。
    assert!(flow::delete(&conn, "p", &source.summary.id).unwrap_err().contains("暂停定时"));
    conn.execute("UPDATE orchestration_flow SET enabled=0 WHERE id=?1", [&source.summary.id]).unwrap();
    flow::delete(&conn, "p", &source.summary.id).unwrap();
    assert!(!flow::list(&conn, "p", "code").unwrap().iter().any(|item| item.id == source.summary.id));
    assert!(flow::get(&conn, "p", &source.summary.id).is_err());
    let deleted_at: Option<i64> = conn
        .query_row("SELECT deletedAt FROM orchestration_flow WHERE id=?1", [&source.summary.id], |row| row.get(0))
        .unwrap();
    assert!(deleted_at.is_some());
    let event_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM orchestration_event WHERE flowId=?1 AND eventType='flow_deleted'", [&source.summary.id], |row| row.get(0))
        .unwrap();
    assert_eq!(event_count, 1);
}

#[test]
fn ai_preview_is_read_only_and_confirmation_hash_rejects_changes() {
    let conn = store::test_db();
    let before: i64 = conn.query_row("SELECT COUNT(*) FROM orchestration_template", [], |row| row.get(0)).unwrap();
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
    let after: i64 = conn.query_row("SELECT COUNT(*) FROM orchestration_template", [], |row| row.get(0)).unwrap();
    assert_eq!(before, after);
    let definition: FlowDefinition = serde_json::from_value(preview["definition"].clone()).unwrap();
    assert_eq!(definition.nodes.len(), 5);
    assert!(definition.nodes.iter().any(|item| item.kind == "review"));
    let payload = template::TemplatePreviewPayload {
        name: preview["name"].as_str().unwrap().into(),
        scope: preview["scope"].as_str().unwrap().into(),
        description: preview["description"].as_str().unwrap().into(),
        steps: preview["steps"].as_array().unwrap().iter().map(|item| item.as_str().unwrap().into()).collect(),
        definition,
    };
    let hash = preview["previewHash"].as_str().unwrap().to_string();

    // 篡改范围后旧确认失效。
    let mut changed = payload.clone();
    changed.scope = "global".into();
    let rejected = template::confirm_preview(
        &conn,
        &template::ConfirmTemplatePreviewInput { project_id: Some("p".into()), payload: changed, preview_hash: hash.clone() },
    )
    .unwrap_err();
    assert!(rejected.contains("预览内容已变化"));
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM orchestration_template", [], |row| row.get::<_, i64>(0)).unwrap(), before);

    let saved = template::confirm_preview(
        &conn,
        &template::ConfirmTemplatePreviewInput { project_id: Some("p".into()), payload, preview_hash: hash },
    )
    .unwrap();
    assert_eq!(saved.summary.name, "AI 交付模板");
    assert_eq!(saved.summary.scope, "project");
    assert_eq!(saved.summary.node_count, 5);

    // 项目范围缺少项目上下文时拒绝；全局范围可无项目上下文预览。
    assert!(template::draft_preview(&conn, None, "缺少项目", "project", "", &["步骤".into()]).is_err());
    let global = template::draft_preview(&conn, None, "全局草稿", "global", "", &["步骤".into()]).unwrap();
    assert_eq!(global["scope"], "global");
    assert!(global["scopeNotice"].as_str().unwrap().contains("其他项目"));
}
