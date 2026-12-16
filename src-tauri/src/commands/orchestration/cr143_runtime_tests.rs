use super::*;

#[test]
fn cancelled_completion_has_no_failure_class_while_faults_keep_their_class() {
    for error in [
        "cancelled：已停止节点进程",
        "exec_failed：进程结束",
        "timeout：节点截止时间已到",
        "permission_denied：权限不足",
        "review_rejected：评审未通过",
    ] {
        assert_eq!(terminal_error(true, error), ("cancelled", None));
    }
    for (error, class) in [
        ("CLI 进程异常退出", "exec_failed"),
        ("timeout：节点截止时间已到", "timeout"),
        ("permission_denied：权限不足", "permission_denied"),
        ("429 quota exceeded", "quota_or_model"),
        (
            "reverse_artifact_missing：CLI未写产物；exec_failed：未返回完成帧，请检查模型配置",
            "exec_failed",
        ),
        (
            "reverse_artifact_missing：quota_or_model：额度不足",
            "quota_or_model",
        ),
        ("config_missing：CLI 未安装", "config_missing"),
        ("review_rejected：评审未通过", "review_rejected"),
    ] {
        assert_eq!(terminal_error(false, error), ("failed", Some(class)));
    }
}

fn node(config: Value) -> NodeRun {
    NodeRun {
        id: "test-node-run".into(),
        node_id: "execute".into(),
        title: "隔离执行".into(),
        kind: "exec".into(),
        status: "ready".into(),
        attempt: 1,
        reason: None,
        failure_class: None,
        started_at: None,
        ended_at: None,
        execution_task_id: None,
        execution_attempt_id: None,
        output: None,
        input: None,
        consumed: json!([]),
        usage: Usage::default(),
        config,
        artifact: None,
        review: None,
    }
}

#[test]
fn frozen_source_is_the_execution_directory_for_every_permission_setting() {
    let original = Scratch::new("cr143-source-origin").unwrap();
    std::fs::create_dir_all(original.0.join("src")).unwrap();
    std::fs::write(
        original.0.join("src/main.rs"),
        "fn main() { /* captured */ }\n",
    )
    .unwrap();
    std::fs::write(original.0.join(".env"), "FIXTURE_SECRET=excluded").unwrap();
    let captured =
        scope::inventory(original.0.to_string_lossy().as_ref(), "reverse", true).unwrap();
    let frozen = scope::freeze(original.0.to_string_lossy().as_ref(), &captured).unwrap();
    let snapshots = json!({
        "__sourceScope":{"snapshotId":frozen.id,"fileCount":captured.file_count},
        "__reverseSources":frozen.evidence_files,
    });
    std::fs::write(
        original.0.join("src/main.rs"),
        "fn main() { /* live change */ }\n",
    )
    .unwrap();
    std::fs::write(original.0.join("src/added.rs"), "// outside captured range").unwrap();
    for permission in ["default", "plan", "agent", "auto", "full"] {
        let projected = source_execution_root(&node(json!({"permission":permission})), &snapshots)
            .unwrap()
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(projected.0.join("src/main.rs")).unwrap(),
            "fn main() { /* captured */ }\n"
        );
        assert!(!projected.0.join(".env").exists());
        assert!(!projected.0.join("src/added.rs").exists());
        std::fs::write(projected.0.join("src/main.rs"), "changed by this attempt").unwrap();
        let next = source_execution_root(&node(json!({"permission":permission})), &snapshots)
            .unwrap()
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(next.0.join("src/main.rs")).unwrap(),
            "fn main() { /* captured */ }\n"
        );
    }
    let mut review_node = node(json!({}));
    review_node.kind = "review".into();
    assert!(
        source_execution_root(&review_node, &snapshots)
            .unwrap()
            .is_none(),
        "no-tools review receives frozen input rather than file access"
    );
    assert!(source_execution_root(&node(json!({})), &json!({}))
        .unwrap()
        .is_none());
}

#[test]
fn source_projection_rejects_a_frozen_generation_changed_after_capture() {
    let original = Scratch::new("cr143-source-tamper").unwrap();
    std::fs::create_dir_all(original.0.join("src")).unwrap();
    std::fs::write(original.0.join("src/main.rs"), "fn main() {}\n").unwrap();
    let captured =
        scope::inventory(original.0.to_string_lossy().as_ref(), "reverse", true).unwrap();
    let frozen = scope::freeze(original.0.to_string_lossy().as_ref(), &captured).unwrap();
    let snapshots = json!({"__sourceScope":{"snapshotId":frozen.id,"fileCount":captured.file_count},"__reverseSources":frozen.evidence_files});
    let frozen_file = crate::storage_layout::root()
        .unwrap()
        .join("reverse-run-sources")
        .join(&frozen.id)
        .join("src/main.rs");
    std::fs::write(frozen_file, "fn main() { /* tampered */ }").unwrap();
    let error = source_execution_root(&node(json!({"permission":"agent"})), &snapshots)
        .err()
        .unwrap();
    assert!(error.starts_with("SOURCE_SCOPE_CHANGED"));
}

#[test]
fn configured_input_reference_and_output_are_taken_from_the_frozen_attempt() {
    let mut attempt =
        node(json!({"input":"使用本次账目","reference":"按财务规则","outputLabel":"核验清单"}));
    let text = configured_node_input(&attempt, "受管产物引用：input-1.md").unwrap();
    for expected in [
        "输入资料说明：\n使用本次账目",
        "参考信息：\n按财务规则",
        "预期输出结果：\n核验清单",
        "受管产物引用：input-1.md",
    ] {
        assert!(text.contains(expected));
    }
    attempt.config["input"] = json!({"unexpected":"object"});
    assert!(configured_node_input(&attempt, "")
        .unwrap_err()
        .starts_with("config_missing"));
    attempt.config = json!({"input":"x".repeat(512 * 1024)});
    assert!(configured_node_input(&attempt, "file-ref")
        .unwrap_err()
        .contains("512KiB"));
}

#[test]
fn review_effort_is_validated_against_the_selected_cli_before_execution() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE cli_sdk(id TEXT PRIMARY KEY,enabled INTEGER,installState TEXT); INSERT INTO cli_sdk VALUES('claude',1,'installed');").unwrap();
    let error = validate_executor(
        &conn,
        &[],
        &json!({"cli":"claude","providerId":"unused","model":"unused","effort":"ultra"}),
        true,
    )
    .unwrap_err();
    assert!(error.contains("思考等级"));
    let error =
        validate_executor(&conn, &[], &json!({"cli":"claude","effort":123}), true).unwrap_err();
    assert!(error.contains("思考等级"));
}
