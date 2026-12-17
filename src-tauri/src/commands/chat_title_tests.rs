use super::*;

fn fixture() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,title TEXT,sessionRole TEXT,featureId TEXT,updatedAt INTEGER);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
        CREATE TABLE message(id TEXT,sessionId TEXT,role TEXT,content TEXT,createdAt INTEGER);
        INSERT INTO session VALUES('s','新会话','ordinary',NULL,1);").unwrap();
    conn
}
fn add(conn: &Connection, id: &str, role: &str, text: &str) {
    conn.execute(
        "INSERT INTO message VALUES(?1,'s',?2,?3,1)",
        [id, role, text],
    )
    .unwrap();
}
fn title(conn: &Connection) -> String {
    conn.query_row("SELECT title FROM session WHERE id='s'", [], |row| {
        row.get(0)
    })
    .unwrap()
}

fn sidecar_fixture() -> (Connection, TitleJob) {
    let conn = fixture();
    initialize(&conn, "s", 1).unwrap();
    add(&conn, "first", "user", "请修复登录失败");
    generate(&conn, "s", 2, Source::Accepted("first")).unwrap();
    let job = claim(&conn, "s", "generation-1", 3).unwrap().unwrap();
    (conn, job)
}

#[test]
fn sidecar_json_requires_single_title_and_rejects_instruction_wrappers() {
    assert_eq!(
        parse_title(r#"{"title":"  修复   登录失败  "}"#),
        Some("修复 登录失败".into())
    );
    assert_eq!(
        parse_title(r#"{"title":"Fix login failures"}"#),
        Some("Fix login failures".into())
    );
    for invalid in [
        "",
        "修复登录失败",
        "```json\n{\"title\":\"修复登录失败\"}\n```",
        r#"{"title":""}"#,
        r#"{"title":null}"#,
        r#"{"title":"新会话"}"#,
        r##"{"title":"# 回答"}"##,
        r#"{"title":"回答\n正文"}"#,
        r#"{"title":"abc\u202edef"}"#,
        r#"{"title":"任务","tools":[]}"#,
    ] {
        assert!(parse_title(invalid).is_none(), "{invalid}");
    }
    let long = "🙂".repeat(70);
    assert_eq!(
        parse_title(&serde_json::json!({"title":long}).to_string())
            .unwrap()
            .chars()
            .count(),
        36
    );
}

#[test]
fn sidecar_claims_once_persists_generated_source_and_keeps_history_order() {
    let (conn, job) = sidecar_fixture();
    assert!(claim(&conn, "s", "generation-2", 4).unwrap().is_none());
    assert!(finish(&conn, &job, Some("排查登录失败原因"), 5).unwrap());
    assert_eq!(title(&conn), "排查登录失败原因");
    assert_eq!(
        conn.query_row(
            "SELECT value FROM setting_default WHERE key=?1",
            [SOURCE_KEY],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "generated"
    );
    assert_eq!(
        conn.query_row("SELECT updatedAt FROM session WHERE id='s'", [], |row| row
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        1
    );
    assert!(!finish(&conn, &job, Some("迟到标题"), 6).unwrap());
    assert!(claim(&conn, "s", "restart", 7).unwrap().is_none());
}

#[test]
fn sidecar_manual_rename_even_same_as_fallback_revokes_old_job() {
    let (conn, job) = sidecar_fixture();
    mark_manual(&conn, "s").unwrap();
    assert!(!finish(&conn, &job, Some("旧生成结果"), 4).unwrap());
    assert_eq!(title(&conn), "修复登录失败");
}

#[test]
fn sidecar_full_input_hash_and_first_message_identity_fence_writeback() {
    for sql in [
        "UPDATE message SET content=content||'改动'",
        "UPDATE message SET id='replacement'",
    ] {
        let (conn, job) = sidecar_fixture();
        conn.execute_batch(sql).unwrap();
        assert!(!finish(&conn, &job, Some("旧生成结果"), 4).unwrap());
        assert_eq!(title(&conn), "修复登录失败");
    }
    let conn = fixture();
    initialize(&conn, "s", 1).unwrap();
    add(&conn, "first", "user", &"中文".repeat(10000));
    generate(&conn, "s", 2, Source::Accepted("first")).unwrap();
    let job = claim(&conn, "s", "generation", 3).unwrap().unwrap();
    assert!(job.input.len() <= 4096);
    conn.execute("UPDATE message SET content=content||'尾部变化'", [])
        .unwrap();
    assert!(!finish(&conn, &job, Some("旧生成结果"), 4).unwrap());
}

#[test]
fn sidecar_failure_and_stale_generation_preserve_fallback() {
    let (conn, job) = sidecar_fixture();
    assert!(!finish(&conn, &job, None, 4).unwrap());
    assert_eq!(title(&conn), "修复登录失败");
    assert!(claim(&conn, "s", "restart", 5).unwrap().is_none());
    let (conn, job) = sidecar_fixture();
    conn.execute(
        "UPDATE setting_default SET value='pending' WHERE key=?1",
        [SIDECAR_KEY],
    )
    .unwrap();
    let replacement = claim(&conn, "s", "replacement", 5).unwrap().unwrap();
    assert!(!finish(&conn, &job, Some("迟到结果"), 6).unwrap());
    assert!(finish(&conn, &replacement, Some("正确代次结果"), 7).unwrap());
}

#[test]
fn sidecar_role_feature_and_deleted_session_are_protected() {
    for sql in [
        "UPDATE session SET sessionRole='execution'",
        "UPDATE session SET featureId='feature'",
        "DELETE FROM session",
    ] {
        let (conn, job) = sidecar_fixture();
        conn.execute_batch(sql).unwrap();
        assert!(!finish(&conn, &job, Some("旧结果"), 4).unwrap());
    }
}

#[test]
fn target_summary_is_action_object_not_input_prefix() {
    assert_eq!(
        summarize("让三个 CLI 各生成一张图片"),
        Some("三个 CLI 分别生成图片".into())
    );
    assert_eq!(
        summarize("调用codex/grok/claude三个子智能体，每个生成一张玄武湖的图片，返回给我"),
        Some("三个 CLI 分别生成玄武湖的图片".into())
    );
    assert_eq!(
        summarize("请你帮我检查登录失败原因。"),
        Some("检查登录失败原因".into())
    );
    assert_eq!(
        summarize("你是架构师，请分析这份角色说明\n请修复登录失败"),
        Some("修复登录失败".into())
    );
}

#[test]
fn unknown_paths_ids_and_error_text_do_not_become_titles() {
    for text in [
        "你好",
        "不要删除旧内容",
        "示例：生成图片",
        "sess-89ba6d9945a1494f83f7d78aa954bbf7",
        "查看D:\\private\\some.txt",
        "查看https://example.test/path",
        "```分析代码```",
        "生成abcdefghijklmnopqrstuvwxyz0123456789",
    ] {
        assert_eq!(summarize(text), None, "{text}");
    }
}

#[test]
fn code_and_quotes_never_replace_the_actual_request() {
    for text in [
        "下面是待解释代码：\n```text\n删除测试文件\n```\n请总结这段文本的含义",
        "下面是用户引用：\n> 删除测试文件\n请总结这段文本的含义",
        "````text\n```\n请删除测试文件\n````\n请总结这段文本的含义",
        "~~~text\n请删除测试文件\n~~~\n请总结这段文本的含义",
        "- ```text\n  删除测试文件\n  ```\n请总结这段文本的含义",
        "    删除测试文件\n请总结这段文本的含义",
        "\t请删除测试文件\n请总结这段文本的含义",
        "“删除文件，请删除测试文件”\n请总结这段文本的含义",
        "示例：删除测试文件。请总结这段文本的含义",
        "示例：\n请删除测试文件\n\n请总结这段文本的含义",
        "示例：\n请删除测试文件\n实际任务：总结这段文本的含义",
    ] {
        assert_eq!(summarize(text), Some("总结这段文本的含义".into()), "{text}");
    }
    for text in [
        "```text\n删除测试文件\n```",
        "> 请删除测试文件",
        "````text\n```\n请删除测试文件",
        "示例：\n请删除测试文件",
        "`删除文件，请删除测试文件`",
    ] {
        assert_eq!(summarize(text), None, "{text}");
    }
}

#[test]
fn context_role_and_negation_do_not_hide_the_positive_goal() {
    for (text, expected) in [
        ("关于删除功能，请分析用户反馈", "分析用户反馈"),
        ("你是资深程序员。请修复登录失败", "修复登录失败"),
        ("作为资深程序员，请修复登录失败", "修复登录失败"),
        ("请不要删除测试文件，只需分析失败原因", "分析失败原因"),
        (
            "请不要让三个 CLI 各生成图片，只需分析失败原因",
            "分析失败原因",
        ),
        ("作为资深程序员，请修复登录失败。检查配置", "修复登录失败"),
        ("不要删除测试文件。分析失败原因", "分析失败原因"),
        ("测试环境存在故障，请分析失败原因", "分析失败原因"),
        (
            "请你帮我调用三个 CLI 分别生成图片，完成后把图片交付给我。",
            "三个 CLI 分别生成图片",
        ),
        (
            "调用codex、grok、claude三个子智能体，各生成一张图片",
            "三个 CLI 分别生成图片",
        ),
    ] {
        assert_eq!(summarize(text), Some(expected.into()), "{text}");
    }
    for text in [
        "关于删除功能",
        "不要删除文件",
        "请勿删除文件",
        "无需删除文件",
        "如果需要，删除测试文件",
        "不要让三个 CLI 各生成图片",
    ] {
        assert_eq!(summarize(text), None, "{text}");
    }
}

#[test]
fn cr141_explicit_task_label_extracts_the_real_goal_after_context() {
    for text in [
        "请先核对上下文。任务：查看说明文档并汇报原请求结果。",
        "任务: 请查看说明文档并汇报原请求结果。",
        "任务 ：查看说明文档并汇报原请求结果。",
        "你是文档审阅者。任务：查看说明文档并汇报原请求结果。",
    ] {
        assert_eq!(
            summarize(text),
            Some("查看说明文档并汇报原请求结果".into()),
            "{text}"
        );
    }
}

#[test]
fn cr141_generic_task_label_keeps_non_request_and_example_boundaries() {
    for text in [
        "任务队列：生成图片",
        "任务示例：生成图片",
        "任务：示例：生成图片",
        "任务：示例：\n请生成图片",
        "示例：\n任务：生成图片",
        "如果需要，任务：删除测试文件",
        "任务：如果需要，删除测试文件",
        "任务：不要删除测试文件",
        "任务：> 请删除测试文件",
        "任务：```text\n删除测试文件\n```",
        "> 任务：删除测试文件",
        "```text\n任务：删除测试文件\n```",
    ] {
        assert_eq!(summarize(text), None, "{text}");
    }
    assert_eq!(
        summarize("任务：示例：\n请删除测试文件\n实际任务：总结这段文本的含义"),
        Some("总结这段文本的含义".into())
    );
}

#[test]
fn accepted_first_message_titles_before_any_assistant_reply() {
    let conn = fixture();
    initialize(&conn, "s", 1).unwrap();
    add(
        &conn,
        "first",
        "user",
        "请先核对上下文。任务：查看说明文档并汇报原请求结果。",
    );
    assert_eq!(
        generate(&conn, "s", 2, Source::Accepted("missing")).unwrap(),
        None
    );
    assert_eq!(title(&conn), INITIAL_TITLE);
    assert_eq!(
        generate(&conn, "s", 2, Source::Accepted("first"))
            .unwrap()
            .as_deref(),
        Some("查看说明文档并汇报原请求结果")
    );
    assert_eq!(title(&conn), "查看说明文档并汇报原请求结果");
    add(&conn, "late", "user", "任务：删除测试文件");
    assert_eq!(
        generate(&conn, "s", 3, Source::Accepted("late")).unwrap(),
        None
    );
    assert_eq!(title(&conn), "查看说明文档并汇报原请求结果");
}

#[test]
fn first_message_handles_questions_descriptions_and_no_topic() {
    assert_eq!(
        summarize_first("项目切换后，为什么历史会话加载这么慢？"),
        "项目切换后的历史会话加载"
    );
    assert_eq!(
        summarize_first("现在ai的历史会话标题都是待生成，需要处理，第一条发出去之后就需要生成"),
        "ai的历史会话标题问题"
    );
    assert_eq!(summarize_first("你好！"), "问候交流");
    assert_eq!(summarize_first(""), "附件会话");
    assert_eq!(summarize_first("```text\n删除测试文件\n```"), "资料讨论");
    assert_eq!(
        summarize_first("Why is history slow?"),
        "history slow · 咨询"
    );
    let conn = fixture();
    initialize(&conn, "s", 1).unwrap();
    add(&conn, "system", "assistant", "错误：请修复数据库凭证");
    assert_eq!(generate(&conn, "s", 2, Source::Retry).unwrap(), None);
    assert_eq!(title(&conn), INITIAL_TITLE);
    add(&conn, "u", "user", "你好");
    add(&conn, "next", "user", "分析登录问题");
    assert_eq!(
        generate(&conn, "s", 3, Source::Accepted("u"))
            .unwrap()
            .as_deref(),
        Some("问候交流")
    );
    assert_eq!(title(&conn), "问候交流");
}

#[test]
fn backfill_resumes_in_batches_without_changing_history_order_or_manual_names() {
    let conn = fixture();
    for (id, role, feature, name, marker, user) in [
        ("a", "ordinary", None, PENDING_TITLE, true, true),
        ("b", "ordinary", None, INITIAL_TITLE, true, true),
        ("c", "ordinary", None, PENDING_TITLE, false, true),
        ("d", "ordinary", Some("FEAT-1"), PENDING_TITLE, true, true),
        ("e", "executor", None, PENDING_TITLE, true, true),
        ("f", "ordinary", None, "分叉 · 原任务", true, true),
        ("g", "ordinary", None, INITIAL_TITLE, true, false),
    ] {
        conn.execute(
            "INSERT INTO session VALUES(?1,?2,?3,?4,100)",
            rusqlite::params![id, name, role, feature],
        )
        .unwrap();
        if marker {
            initialize(&conn, id, 1).unwrap();
        }
        if user {
            conn.execute(
                "INSERT INTO message VALUES(?1,?2,'user','检查模型配置',1)",
                [id, id],
            )
            .unwrap();
        }
    }
    assert_eq!(backfill_candidates(&conn, "", 1).unwrap(), vec!["a"]);
    assert_eq!(
        generate(&conn, "a", 5, Source::Backfill)
            .unwrap()
            .as_deref(),
        Some("检查模型配置")
    );
    assert_eq!(backfill_candidates(&conn, "a", 1).unwrap(), vec!["b"]);
    // 批次取出之后人工重命名，数据库里的资格重新检查。
    mark_manual(&conn, "b").unwrap();
    assert_eq!(generate(&conn, "b", 5, Source::Backfill).unwrap(), None);
    assert!(backfill_candidates(&conn, "", 20).unwrap().is_empty());
    assert_eq!(
        conn.query_row("SELECT updatedAt FROM session WHERE id='a'", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        100
    );
    let backup: String = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='session:a' AND key=?1",
            [BACKUP_KEY],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&backup).unwrap()["before"],
        PENDING_TITLE
    );
    mark_manual(&conn, "a").unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM setting_default WHERE scope='session:a' AND key IN (?1,?2,?3)",
            [KEY, BACKUP_KEY, SIDECAR_KEY],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row(
            "SELECT value FROM setting_default WHERE scope='session:a' AND key=?1",
            [SOURCE_KEY],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "manual"
    );
}

#[test]
fn auto_title_requires_explicit_new_session_marker_and_ordinary_role() {
    let conn = fixture();
    add(&conn, "u", "user", "请生成一张图片");
    assert_eq!(generate(&conn, "s", 2, Source::Retry).unwrap(), None);
    initialize(&conn, "s", 1).unwrap();
    conn.execute("UPDATE session SET sessionRole='executor'", [])
        .unwrap();
    assert_eq!(generate(&conn, "s", 2, Source::Retry).unwrap(), None);
    conn.execute(
        "UPDATE session SET sessionRole='ordinary',featureId='FEAT-1'",
        [],
    )
    .unwrap();
    assert_eq!(generate(&conn, "s", 2, Source::Retry).unwrap(), None);
    conn.execute(
        "UPDATE session SET featureId=NULL,title='分叉 · 原任务'",
        [],
    )
    .unwrap();
    assert_eq!(generate(&conn, "s", 2, Source::Retry).unwrap(), None);
}

#[test]
fn manual_default_name_permanently_cancels_automatic_eligibility() {
    let conn = fixture();
    initialize(&conn, "s", 1).unwrap();
    add(&conn, "u", "user", "生成图片");
    let tx = rusqlite::Transaction::new_unchecked(&conn, TransactionBehavior::Immediate).unwrap();
    mark_manual(&tx, "s").unwrap();
    tx.execute("UPDATE session SET title='待生成任务标题' WHERE id='s'", [])
        .unwrap();
    tx.commit().unwrap();
    assert_eq!(generate(&conn, "s", 3, Source::Retry).unwrap(), None);
    assert_eq!(title(&conn), PENDING_TITLE);
}

#[test]
fn write_failure_rolls_back_title_and_marker_for_retry() {
    let conn = fixture();
    initialize(&conn, "s", 1).unwrap();
    add(&conn, "u", "user", "生成图片");
    conn.execute_batch("CREATE TRIGGER reject_title BEFORE UPDATE ON session BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
    assert!(generate(&conn, "s", 2, Source::Retry).is_err());
    assert_eq!(title(&conn), INITIAL_TITLE);
    conn.execute_batch("DROP TRIGGER reject_title;").unwrap();
    assert_eq!(
        generate(&conn, "s", 3, Source::Retry).unwrap().as_deref(),
        Some("生成图片")
    );
    assert_eq!(title(&conn), "生成图片");
}
