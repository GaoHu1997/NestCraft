use super::*;

const RESULT: &str = r#"{"receiptId":"fixture-1","status":"succeeded","detail":"精确原始回执"}"#;

fn assert_interrupted_wire(prepared: &context_runtime::Prepared, old_user: &str) -> Vec<ChatMsg> {
    let wire = prepared.messages();
    memory::validate_pairs(&wire).unwrap();
    assert!(
        matches!(wire.get(1), Some(ChatMsg::User(text)) if text.contains("此前一轮已中断") && text.contains("不得继续或重放"))
    );
    assert!(!serde_json::to_string(&wire).unwrap().contains(old_user));
    let original = &prepared.history[0].user_id;
    assert!(memory::read_context(&prepared.history, &prepared.blocks, original, 0, 256).is_err());
    assert_eq!(
        memory::search_context(&prepared.history, &prepared.blocks, old_user).unwrap()["hits"],
        json!([])
    );
    wire
}

fn fixture_calls() -> (ToolCall, Value, String) {
    let call = ToolCall {
        id: "fixture-call".into(),
        name: "fixture_write".into(),
        arguments: "{\"a\":1}".into(),
    };
    let args = json!({"a":1});
    let hash = policy::operation_hash(&call.name, &args);
    (call, args, hash)
}

fn build_prepared(
    conn: &Connection,
    session: crate::models::SessionMeta,
    pending: bool,
) -> (context_runtime::Prepared, Vec<ChatMsg>) {
    let input = payload();
    let mut prepared =
        context_runtime::Prepared::load(conn, session, input.content.clone()).unwrap();
    let (_tx, abort) = tokio::sync::watch::channel(false);
    prepared.accept(conn, &input, &abort).unwrap();
    let mut messages = prepared.messages();
    prepared.base_len = messages.len();
    let mut calls = vec![fixture_calls().0];
    if pending {
        calls.push(ToolCall {
            id: "pending-call".into(),
            name: "pending_tool".into(),
            arguments: "{}".into(),
        });
    }
    messages.push(ChatMsg::Assistant {
        text: "执行已授权工具".into(),
        tool_calls: calls,
        raw_blocks: vec![
            json!({"type":"thinking","thinking":"fixture-only","signature":"original-signature"}),
        ],
    });
    (prepared, messages)
}

fn finish_fixture(
    db: &Arc<Mutex<Connection>>,
    prepared: &context_runtime::Prepared,
    messages: &[ChatMsg],
) -> ToolOutcome {
    let (call, args, hash) = fixture_calls();
    policy::begin(
        &db.lock().unwrap(),
        "s",
        &prepared.user_id,
        &call.name,
        &hash,
    )
    .unwrap();
    finalize_journaled_result(
        Some(db),
        "s",
        &prepared.user_id,
        &call.name,
        &hash,
        ToolOutcome::delivered(RESULT.into(), false),
        Some(receipt::Input {
            session: "s",
            turn: &prepared.user_id,
            scope_hash: prepared.scope.value.clone(),
            base_len: prepared.base_len,
            messages,
            call: &call,
            args: &args,
            outcome: &StreamOutcome::default(),
        }),
        None,
    )
    .0
}

#[test]
fn cr141_failed_terminal_save_retains_reason_and_recovers_receipts_without_reexecution() {
    let (conn, session) = fixture(0, 32768);
    let (prepared, messages) = build_prepared(&conn, session.clone(), false);
    let db = Arc::new(Mutex::new(conn));
    assert!(!finish_fixture(&db, &prepared, &messages).is_error);
    let conn = db.lock().unwrap();
    conn.execute_batch(
        "CREATE TABLE fixture_effect(n INTEGER);INSERT INTO fixture_effect VALUES(1);
        CREATE TRIGGER fixture_terminal_fault BEFORE INSERT ON message WHEN NEW.role='assistant'
        BEGIN SELECT RAISE(ABORT,'fixture terminal write failed'); END;",
    )
    .unwrap();
    // A durable host observation after the checkpoint must not invalidate its
    // original input. No business tool is called anywhere in recovery.
    conn.execute("UPDATE message SET metaJson=?1 WHERE id=?2", params![json!({"turnId":prepared.user_id,"workDurationMs":2345,"workDurationSource":"host_monotonic"}).to_string(), prepared.user_id]).unwrap();
    let mut outcome = StreamOutcome::default();
    outcome.push_text("最终答复");
    outcome.set_work_timing(&prepared.user_id, &prepared.user_id, 3456);
    let error = prepared
        .persist_terminal(&conn, &outcome, &messages, None)
        .unwrap_err();
    assert!(error.contains("fixture terminal write failed"));
    assert!(!error.contains("失败记录亦未保存"));
    let (state, reason): (String, String) = conn
        .query_row(
            "SELECT state,reason FROM platform_turn_lifecycle WHERE turnId=?1",
            [&prepared.user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (state.as_str(), reason.as_str()),
        ("interrupted", "terminal-persist-failed")
    );
    let saved: String = conn
        .query_row(
            "SELECT content FROM message WHERE id=?1",
            [format!("msg-{}-failure", prepared.user_id)],
            |row| row.get(0),
        )
        .unwrap();
    assert!(saved.starts_with("回复保存失败：") && saved.contains("fixture terminal write failed"));
    assert_eq!(
        conn.query_row("SELECT count(*) FROM platform_turn_checkpoint", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM session_context_turn", [], |row| row
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
    conn.execute_batch("DROP TRIGGER fixture_terminal_fault;")
        .unwrap();
    receipt::recover(&conn, &session, false).unwrap();
    receipt::recover(&conn, &session, false).unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM message WHERE role='tool_result' AND content=?1",
            [RESULT],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row("SELECT n FROM fixture_effect", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        conn.query_row(
            "SELECT reason FROM platform_turn_lifecycle WHERE turnId=?1",
            [&prepared.user_id],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "terminal-persist-failed"
    );
}

#[test]
fn receipt_window_recovers_across_process_exit() {
    if let Ok(stage) = std::env::var("NC25_RECEIPT_STAGE") {
        let conn = Connection::open(std::env::var_os("NC25_RECEIPT_DB").unwrap()).unwrap();
        if stage == "write" {
            let (conn, session) = fixture_on(conn, 0, 32768);
            conn.execute_batch("CREATE TABLE fixture_effect(n INTEGER);INSERT INTO fixture_effect VALUES(0);UPDATE fixture_effect SET n=n+1;").unwrap();
            let (prepared, messages) = build_prepared(&conn, session, false);
            let db = Arc::new(Mutex::new(conn));
            assert!(!finish_fixture(&db, &prepared, &messages).is_error);
            std::process::exit(73);
        }
        assert!(stage == "recover" || stage == "continue");
        let session=serde_json::from_value(json!({"id":"s","projectId":null,"serverId":null,"title":"t","cliId":null,"providerId":"p","modelId":"m","effort":null,"draft":"draft","unread":null,"createdAt":1,"updatedAt":1,"messageCount":1,"runner":"platform"})).unwrap();
        let (call, _, hash) = fixture_calls();
        let original: String = conn
            .query_row("SELECT id FROM message WHERE role='user'", [], |r| r.get(0))
            .unwrap();
        receipt::recover(&conn, &session, false).unwrap();
        receipt::recover(&conn, &session, false).unwrap();
        let prepared =
            context_runtime::Prepared::load(&conn, session.clone(), "新的测试请求".into()).unwrap();
        let history = &prepared.history[0];
        assert_eq!(history.user_id, original);
        assert!(history.messages.iter().any(|m|matches!(m,ChatMsg::Assistant{raw_blocks,..} if raw_blocks[0]["signature"]=="original-signature")));
        assert_eq!(history.messages.iter().filter(|m|matches!(m,ChatMsg::Tool{call_id,content,is_error:false} if call_id==&call.id&&content==RESULT)).count(),1);
        let wire = assert_interrupted_wire(&prepared, &payload().content);
        assert!(wire.iter().any(|m|matches!(m,ChatMsg::Assistant{raw_blocks,..} if raw_blocks.first().is_some_and(|block|block["signature"]=="original-signature"))));
        assert_eq!(wire.iter().filter(|m|matches!(m,ChatMsg::Tool{call_id,content,is_error:false} if call_id==&call.id&&content==RESULT)).count(),1);
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM message WHERE role='tool_result' AND content=?1",
                [RESULT],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert!(policy::begin(&conn, "s", &original, &call.name, &hash)
            .unwrap_err()
            .contains("OPERATION_DUPLICATE"));
        let (_tx, abort) = tokio::sync::watch::channel(false);
        let mut next = context_runtime::Prepared::load(&conn, session, payload().content).unwrap();
        next.accept(&conn, &payload(), &abort).unwrap();
        assert_ne!(next.user_id, original);
        policy::begin(&conn, "s", &next.user_id, &call.name, &hash).unwrap();
        assert_eq!(
            conn.query_row("SELECT n FROM fixture_effect", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        return;
    }
    let root = std::env::temp_dir().join(format!("nc25-receipt-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&root).unwrap();
    let dir = TurnFixtureDir(root);
    let db = dir.0.join("t.db");
    let name="commands::platform_agent::context_tests::receipt_tests::receipt_window_recovers_across_process_exit";
    let exe = std::env::current_exe().unwrap();
    let run = |stage| {
        std::process::Command::new(&exe)
            .args(["--exact", name, "--nocapture"])
            .env("NC25_RECEIPT_STAGE", stage)
            .env("NC25_RECEIPT_DB", &db)
            .output()
            .unwrap()
    };
    let first = run("write");
    assert_eq!(
        first.status.code(),
        Some(73),
        "{} {}",
        String::from_utf8_lossy(&first.stdout),
        String::from_utf8_lossy(&first.stderr)
    );
    let next = run("recover");
    assert!(
        next.status.success(),
        "{} {}",
        String::from_utf8_lossy(&next.stdout),
        String::from_utf8_lossy(&next.stderr)
    );
    eprintln!(
        "exitAfterFinish=73; freshProcesses=2; fixture={}",
        db.display()
    );
}

#[test]
fn receipt_write_failure_rolls_back_terminal_and_preserves_unknown() {
    let (conn, session) = fixture(0, 32768);
    let (prepared, messages) = build_prepared(&conn, session.clone(), false);
    receipt::migrate(&conn).unwrap();
    conn.execute_batch("CREATE TRIGGER fixture_fail BEFORE INSERT ON platform_turn_checkpoint BEGIN SELECT RAISE(ABORT,'fixture failure');END;").unwrap();
    let db = Arc::new(Mutex::new(conn));
    let result = finish_fixture(&db, &prepared, &messages);
    assert!(result.unknown_side_effects);
    let conn = db.lock().unwrap();
    assert_eq!(
        conn.query_row("SELECT state FROM platform_operation", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "started"
    );
    assert_eq!(
        conn.query_row("SELECT count(*) FROM platform_turn_checkpoint", [], |r| r
            .get::<_, i64>(
            0
        ))
        .unwrap(),
        0
    );
    assert!(
        policy::begin(&conn, "s", "new-intent", "fixture_write", "different")
            .unwrap_err()
            .contains("OPERATION_UNKNOWN")
    );
}

#[test]
fn receipt_recovery_rejects_identity_drift_and_marks_pending_unknown() {
    let (conn, session) = fixture(0, 32768);
    let (prepared, messages) = build_prepared(&conn, session.clone(), true);
    let db = Arc::new(Mutex::new(conn));
    assert!(!finish_fixture(&db, &prepared, &messages).is_error);
    let conn = db.lock().unwrap();
    let pending_hash = policy::operation_hash("pending_tool", &json!({}));
    policy::begin(&conn, "s", &prepared.user_id, "pending_tool", &pending_hash).unwrap();
    conn.execute(
        "UPDATE message SET content='tampered' WHERE id=?1",
        [&prepared.user_id],
    )
    .unwrap();
    assert!(receipt::recover(&conn, &session, false)
        .unwrap_err()
        .contains("OPERATION_RECEIPT_INVALID"));
    conn.execute(
        "UPDATE message SET content=?2 WHERE id=?1",
        params![prepared.user_id, payload().content],
    )
    .unwrap();
    receipt::recover(&conn, &session, false).unwrap();
    let restored = context_runtime::Prepared::load(&conn, session, "new intent".into()).unwrap();
    assert!(restored.history[0].messages.iter().any(|m|matches!(m,ChatMsg::Tool{call_id,content,is_error:true} if call_id=="pending-call"&&content.contains("OPERATION_UNKNOWN"))));
    assert!(
        policy::begin(&conn, "s", "new-turn", "other-write", "different-hash")
            .unwrap_err()
            .contains("OPERATION_UNKNOWN")
    );
}

#[test]
fn receipt_migration_preserves_legacy_rows_and_blocks_unrecoverable_terminal() {
    let (conn, session) = fixture(0, 32768);
    conn.execute_batch("CREATE TABLE platform_operation(sessionId TEXT NOT NULL,turnId TEXT NOT NULL,operationHash TEXT NOT NULL,tool TEXT NOT NULL,state TEXT NOT NULL,startedAt INTEGER NOT NULL,finishedAt INTEGER,PRIMARY KEY(sessionId,turnId,operationHash));INSERT INTO platform_operation VALUES('s','legacy-user','legacy-hash','fixture_write','succeeded',1,2);").unwrap();
    conn.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES('legacy-user','s','user','legacy input',1)",[]).unwrap();
    receipt::migrate(&conn).unwrap();
    receipt::migrate(&conn).unwrap();
    assert_eq!(
        conn.query_row(
            "SELECT state FROM platform_operation WHERE turnId='legacy-user'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "succeeded"
    );
    assert!(receipt::recover(&conn, &session, false)
        .unwrap_err()
        .contains("OPERATION_RESULT_PENDING"));
}

#[test]
fn source_audit_same_scope_requires_unchanged_prior_history_for_old_receipt() {
    for tampered in [false, true] {
        let (conn, session, args) = knowledge_write_fixture();
        let result = successful_knowledge_receipt();
        persist_knowledge_receipt(&conn, &args, &result);
        let (mut prepared, mut messages) = build_prepared(&conn, session, false);
        let call = management_call("knowledge-existing", "knowledge_create", args.clone());
        let fence = prepared.begin_source_write(&conn, &call, &args).unwrap();
        *messages.last_mut().unwrap() = ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call.clone()],
            raw_blocks: vec![],
        };
        if tampered {
            conn.execute(
                "UPDATE message SET content='changed while tool was running' WHERE id='u0'",
                [],
            )
            .unwrap();
        }
        let start_scope = prepared.scope.value.clone();
        let hash = policy::operation_hash(&call.name, &args);
        receipt::migrate(&conn).unwrap();
        policy::begin(&conn, "s", &prepared.user_id, &call.name, &hash).unwrap();
        let database = Arc::new(Mutex::new(conn));
        let (outcome, advance) = finalize_journaled_result(
            Some(&database),
            "s",
            &prepared.user_id,
            &call.name,
            &hash,
            ToolOutcome::delivered(result.to_string(), false),
            Some(receipt::Input {
                session: "s",
                turn: &prepared.user_id,
                scope_hash: start_scope.clone(),
                base_len: prepared.base_len,
                messages: &messages,
                call: &call,
                args: &args,
                outcome: &StreamOutcome::default(),
            }),
            Some((&prepared, &fence)),
        );
        let conn = database.lock().unwrap();
        let (state,checkpoints):(String,i64)=conn.query_row("SELECT state,(SELECT count(*) FROM platform_turn_checkpoint) FROM platform_operation",[],
            |row|Ok((row.get(0)?,row.get(1)?))).unwrap();
        assert!(advance.is_none());
        assert_eq!(prepared.scope.value, start_scope);
        assert_eq!(business_transition_count(&conn), 0);
        if tampered {
            assert!(
                outcome.unknown_side_effects && outcome.content.contains("历史原文已变化"),
                "{}",
                outcome.content
            );
            assert_eq!((state.as_str(), checkpoints), ("started", 0));
        } else {
            assert!(!outcome.is_error, "{}", outcome.content);
            assert_eq!((state.as_str(), checkpoints), ("succeeded", 1));
        }
    }
}

#[test]
fn source_audit_fresh_knowledge_or_management_commit_is_recoverable_under_new_scope() {
    for (knowledge, fail_checkpoint) in [(true, false), (false, false), (true, true), (false, true)]
    {
        let (conn, mut prepared) = management_context();
        let (name, args) = if knowledge {
            (
                "knowledge_create",
                json!({"libraryId":"k","name":"doc.md","content":"fixture","requestId":"request-1"}),
            )
        } else {
            (
                "set_kb_grant",
                json!({"projectId":"p","libraryId":"k","readAllowed":false}),
            )
        };
        let call = management_call("scope-write", name, args.clone());
        let fence = prepared.begin_source_write(&conn, &call, &args).unwrap();
        let original_scope = prepared.scope.value.clone();
        let result = if knowledge {
            let result = successful_knowledge_receipt();
            persist_knowledge_receipt(&conn, &args, &result);
            conn.execute("UPDATE knowledge_library SET revision=2 WHERE id='k'", [])
                .unwrap();
            result
        } else {
            conn.execute("UPDATE project_library_grant SET readAllowed=0,revision=revision+1 WHERE projectId='p' AND libraryId='k'",[]).unwrap();
            json!({"projectId":"p","libraryId":"k","ok":true,"revoked":true})
        };
        let live = memory::scope_stamp(&conn, &prepared.session).unwrap().value;
        assert_ne!(live, original_scope);
        receipt::migrate(&conn).unwrap();
        if fail_checkpoint {
            conn.execute_batch("CREATE TRIGGER source_audit_checkpoint_failure BEFORE INSERT ON platform_turn_checkpoint BEGIN SELECT RAISE(ABORT,'fixture checkpoint failure');END;").unwrap();
        }
        let mut messages = prepared.messages();
        prepared.base_len = messages.len();
        messages.push(ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call.clone()],
            raw_blocks: vec![],
        });
        let hash = policy::operation_hash(name, &args);
        policy::begin(&conn, "s", &prepared.user_id, name, &hash).unwrap();
        let database = Arc::new(Mutex::new(conn));
        let (outcome, advance) = finalize_journaled_result(
            Some(&database),
            "s",
            &prepared.user_id,
            name,
            &hash,
            ToolOutcome::delivered(result.to_string(), false),
            Some(receipt::Input {
                session: "s",
                turn: &prepared.user_id,
                scope_hash: original_scope.clone(),
                base_len: prepared.base_len,
                messages: &messages,
                call: &call,
                args: &args,
                outcome: &StreamOutcome::default(),
            }),
            Some((&prepared, &fence)),
        );
        let conn = database.lock().unwrap();
        assert_eq!(prepared.scope.value, original_scope);
        let state: String = conn
            .query_row("SELECT state FROM platform_operation", [], |row| row.get(0))
            .unwrap();
        if fail_checkpoint {
            assert!(
                outcome.unknown_side_effects
                    && outcome.content.contains("fixture checkpoint failure"),
                "{}",
                outcome.content
            );
            assert!(advance.is_none());
            assert_eq!(state, "started");
            assert_eq!(business_transition_count(&conn), 0);
            assert!(policy::begin(&conn, "s", "new-user", name, &hash)
                .unwrap_err()
                .contains("OPERATION_UNKNOWN"));
            continue;
        }
        assert!(!outcome.is_error, "{}", outcome.content);
        assert_eq!(state, "succeeded");
        assert_eq!(business_transition_count(&conn), 1);
        let stored_scope: String = conn
            .query_row(
                "SELECT scopeHash FROM platform_turn_checkpoint",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored_scope, live);
        prepared.apply_source_advance(advance);
        assert_eq!(prepared.scope.value, live);
        prepared.verify(&conn).unwrap();
        receipt::recover(&conn, &prepared.session, false).unwrap();
        receipt::recover(&conn, &prepared.session, false).unwrap();
        let history = memory::load_history(&conn, &prepared.scope).unwrap();
        let recovered = history
            .iter()
            .find(|turn| turn.user_id == prepared.user_id)
            .unwrap();
        assert_eq!(
            recovered
                .messages
                .iter()
                .filter(
                    |message| matches!(message,ChatMsg::Tool{call_id,content,is_error:false}
            if call_id==&call.id && content==&result.to_string())
                )
                .count(),
            1
        );
    }
}

#[test]
fn source_audit_recovery_rejects_scope_edge_without_trusted_receipt_before_history_write() {
    let (conn, session, _) = knowledge_write_fixture();
    let (prepared, messages) = build_prepared(&conn, session.clone(), false);
    let database = Arc::new(Mutex::new(conn));
    assert!(!finish_fixture(&database, &prepared, &messages).is_error);
    let conn = database.lock().unwrap();
    conn.execute(
        "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
        [],
    )
    .unwrap();
    let live = memory::scope_stamp(&conn, &session).unwrap();
    assert_ne!(live.value, prepared.scope.value);
    conn.execute("INSERT INTO session_context_scope_transition(sessionId,fromHash,toHash,userMessageId,operationHash,receiptHash,createdAt) VALUES('s',?1,?2,?3,'untrusted-operation','missing-receipt',1)",
        params![prepared.scope.value,live.value,prepared.user_id]).unwrap();
    assert!(memory::accepted_scope(&conn, &live, &prepared.scope.value).unwrap());
    assert!(receipt::recover(&conn, &session, false)
        .unwrap_err()
        .contains("缺少可信回执"));
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM session_context_turn WHERE userMessageId=?1",
            [&prepared.user_id],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row(
            "SELECT count(*) FROM message WHERE role='tool_result'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn source_audit_recovery_preserves_exact_large_result_with_normal_bounded_replay() {
    let (conn, session) = fixture(0, 32768);
    let (mut prepared, messages) = build_prepared(&conn, session.clone(), false);
    let (call, args, hash) = fixture_calls();
    let original = "精确原始回执".repeat(8_000);
    let expected = prepared.wire_result(&call.id, &original);
    policy::begin(&conn, "s", &prepared.user_id, &call.name, &hash).unwrap();
    let database = Arc::new(Mutex::new(conn));
    let outcome = finalize_journaled_result(
        Some(&database),
        "s",
        &prepared.user_id,
        &call.name,
        &hash,
        ToolOutcome::delivered(original.clone(), false),
        Some(receipt::Input {
            session: "s",
            turn: &prepared.user_id,
            scope_hash: prepared.scope.value.clone(),
            base_len: prepared.base_len,
            messages: &messages,
            call: &call,
            args: &args,
            outcome: &StreamOutcome::default(),
        }),
        None,
    )
    .0;
    assert!(!outcome.is_error, "{}", outcome.content);
    let conn = database.lock().unwrap();
    receipt::recover(&conn, &session, false).unwrap();
    let continuation = context_runtime::Prepared::load(&conn, session, "follow-up".into()).unwrap();
    assert!(continuation.history[0].messages.iter().any(
        |message| matches!(message,ChatMsg::Tool{call_id,content,is_error:false}
        if call_id==&call.id && content==&expected)
    ));
    assert_eq!(
        conn.query_row(
            "SELECT content FROM message WHERE role='tool_result'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        original
    );
    let reference = memory::result_ref(&prepared.user_id, &call.id);
    assert_eq!(
        memory::read_context(
            &continuation.history,
            &continuation.blocks,
            &reference,
            0,
            256
        )
        .unwrap()["content"],
        memory::byte_page(&original, 0, 256).unwrap()["content"]
    );
}

fn started_input<'a>(
    prepared: &'a context_runtime::Prepared,
    messages: &'a [ChatMsg],
    call: &'a ToolCall,
    args: &'a Value,
    outcome: &'a StreamOutcome,
) -> receipt::Input<'a> {
    receipt::Input {
        session: &prepared.session.id,
        turn: &prepared.user_id,
        scope_hash: prepared.scope.value.clone(),
        base_len: prepared.base_len,
        messages,
        call,
        args,
        outcome,
    }
}

#[test]
fn started_checkpoint_recovers_first_and_later_model_round_after_hard_exit() {
    const TEST:&str="commands::platform_agent::context_tests::receipt_tests::started_checkpoint_recovers_first_and_later_model_round_after_hard_exit";
    if let Ok(stage) = std::env::var("NC25_STARTED_STAGE") {
        let first = std::env::var("NC25_STARTED_FIRST").unwrap() == "1";
        let conn = Connection::open(std::env::var_os("NC25_STARTED_DB").unwrap()).unwrap();
        if stage == "write" {
            let (conn, session) = fixture_on(conn, 0, 32768);
            conn.execute_batch("PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE fixture_started_effect(call TEXT PRIMARY KEY,n INTEGER);INSERT INTO fixture_started_effect VALUES('A',0),('B',0);").unwrap();
            let (prepared, mut messages) = build_prepared(&conn, session, false);
            let database = Arc::new(Mutex::new(conn));
            let mut outcome = StreamOutcome::default();
            if !first {
                let (call, args, hash) = fixture_calls();
                {
                    let conn = database.lock().unwrap();
                    let input = started_input(&prepared, &messages, &call, &args, &outcome);
                    claim_journaled_operation(
                        &conn,
                        "s",
                        &prepared.user_id,
                        &call.name,
                        &hash,
                        Some(&input),
                    )
                    .unwrap();
                    conn.execute("UPDATE fixture_started_effect SET n=n+1 WHERE call='A'", [])
                        .unwrap();
                }
                let result = finalize_journaled_result(
                    Some(&database),
                    "s",
                    &prepared.user_id,
                    &call.name,
                    &hash,
                    ToolOutcome::delivered(RESULT.into(), false),
                    Some(started_input(&prepared, &messages, &call, &args, &outcome)),
                    None,
                )
                .0;
                assert!(!result.is_error, "{}", result.content);
                outcome.push_tool_result(call.id.clone(), RESULT.into(), false, None);
                messages.push(ChatMsg::Tool {
                    call_id: call.id,
                    content: RESULT.into(),
                    is_error: false,
                });
            } else {
                messages.pop();
            }
            let args = json!({"operation":"B","exact":"完整原参数，不能重放"});
            let call = management_call("round-B", "fixture_write", args.clone());
            let peer = management_call(
                "never-dispatched-peer",
                "fixture_write",
                json!({"peer":true}),
            );
            messages.push(ChatMsg::Assistant{text:"second model response".into(),tool_calls:vec![call.clone(),peer],
                raw_blocks:vec![json!({"type":"thinking","thinking":"synthetic","signature":"round-B-original-signature"})]});
            let input = started_input(&prepared, &messages, &call, &args, &outcome);
            let conn = database.lock().unwrap();
            claim_journaled_operation(
                &conn,
                "s",
                &prepared.user_id,
                &call.name,
                &policy::operation_hash(&call.name, &args),
                Some(&input),
            )
            .unwrap();
            conn.execute("UPDATE fixture_started_effect SET n=n+1 WHERE call='B'", [])
                .unwrap();
            #[cfg(windows)]
            unsafe extern "C" {
                fn _exit(status: i32) -> !;
            }
            #[cfg(windows)]
            unsafe {
                _exit(74)
            }
            #[cfg(not(windows))]
            std::process::exit(74);
        }
        assert!(stage == "recover" || stage == "continue");
        let session=serde_json::from_value(json!({"id":"s","projectId":null,"serverId":null,"title":"t","cliId":null,
            "providerId":"p","modelId":"m","effort":null,"draft":"","createdAt":1,"updatedAt":1,"messageCount":1,"runner":"platform"})).unwrap();
        receipt::recover(&conn, &session, false).unwrap();
        receipt::recover(&conn, &session, false).unwrap();
        let prepared = context_runtime::Prepared::load(&conn, session, "continue".into()).unwrap();
        let history = &prepared.history[0];
        memory::validate_pairs(&history.messages).unwrap();
        let wire = assert_interrupted_wire(&prepared, &payload().content);
        assert!(history.messages.iter().any(|message|matches!(message,ChatMsg::Assistant{tool_calls,raw_blocks,..}
            if raw_blocks.first().is_some_and(|block|block["signature"]=="round-B-original-signature")
            && tool_calls[0].id=="round-B" && serde_json::from_str::<Value>(&tool_calls[0].arguments).unwrap()["exact"]=="完整原参数，不能重放")));
        let tools: Vec<_> = history
            .messages
            .iter()
            .filter_map(|message| match message {
                ChatMsg::Tool {
                    call_id,
                    content,
                    is_error,
                } => Some((call_id.as_str(), content.as_str(), *is_error)),
                _ => None,
            })
            .collect();
        assert_eq!(tools.len(), if first { 2 } else { 3 });
        let offset = if first { 0 } else { 1 };
        if !first {
            assert_eq!(tools[0], ("fixture-call", RESULT, false));
        }
        assert!(
            tools[offset].0 == "round-B"
                && tools[offset].1.contains("OPERATION_UNKNOWN")
                && tools[offset].2
        );
        assert!(
            tools[offset + 1].0 == "never-dispatched-peer"
                && tools[offset + 1].1.starts_with("未执行")
                && tools[offset + 1].2
        );
        let wire_tools: Vec<_> = wire
            .iter()
            .filter_map(|message| match message {
                ChatMsg::Tool {
                    call_id,
                    content,
                    is_error,
                } => Some((call_id.as_str(), content.as_str(), *is_error)),
                _ => None,
            })
            .collect();
        assert_eq!(wire_tools, tools);
        assert_eq!(
            conn.query_row(
                "SELECT n FROM fixture_started_effect WHERE call='A'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            if first { 0 } else { 1 }
        );
        assert_eq!(
            conn.query_row(
                "SELECT n FROM fixture_started_effect WHERE call='B'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(conn.query_row("SELECT state FROM platform_operation WHERE tool='fixture_write' AND state='unknown'",[],|row|row.get::<_,String>(0)).unwrap(),"unknown");
        assert!(
            policy::begin(&conn, "s", "new-user", "fixture_write", "fresh-hash")
                .unwrap_err()
                .contains("OPERATION_UNKNOWN")
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM session_context_turn", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM message WHERE role='tool_result'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            tools.len() as i64
        );
        return;
    }
    for first in [false, true] {
        let root =
            std::env::temp_dir().join(format!("nc25-started-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir(&root).unwrap();
        let dir = TurnFixtureDir(root);
        let db = dir.0.join("t.db");
        let run = |stage: &str| {
            std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", TEST, "--nocapture"])
                .env("NC25_STARTED_STAGE", stage)
                .env("NC25_STARTED_DB", &db)
                .env("NC25_STARTED_FIRST", if first { "1" } else { "0" })
                .output()
                .unwrap()
        };
        let write = run("write");
        assert_eq!(
            write.status.code(),
            Some(74),
            "{} {}",
            String::from_utf8_lossy(&write.stdout),
            String::from_utf8_lossy(&write.stderr)
        );
        let recover = run("recover");
        assert!(
            recover.status.success(),
            "{} {}",
            String::from_utf8_lossy(&recover.stdout),
            String::from_utf8_lossy(&recover.stderr)
        );
        eprintln!(
            "hardExit=74; first={first}; freshProcesses=2; fixture={}",
            db.display()
        );
    }
}

#[test]
fn managed_started_checkpoint_recovers_after_hard_exit_without_replay() {
    const TEST:&str="commands::platform_agent::context_tests::receipt_tests::managed_started_checkpoint_recovers_after_hard_exit_without_replay";
    const SESSION: &str = "consumer-session-nc25-managed";
    const OLD_INPUT: &str = "managed-old-input-must-not-replay";
    const NEW_INPUT: &str = "managed-explicit-new-input";
    if let Ok(stage) = std::env::var("NC25_MANAGED_STARTED_STAGE") {
        let path = std::path::PathBuf::from(std::env::var_os("NC25_MANAGED_STARTED_DB").unwrap());
        let conn = Connection::open(&path).unwrap();
        if stage == "write" {
            let (conn, mut session) = fixture_on(conn, 0, 32768);
            conn.execute("UPDATE session SET id=?1 WHERE id='s'", [SESSION])
                .unwrap();
            session.id = SESSION.into();
            conn.execute_batch("PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;CREATE TABLE fixture_managed_effect(n INTEGER);INSERT INTO fixture_managed_effect VALUES(0);").unwrap();
            let input = SendPayload {
                session_id: SESSION.into(),
                content: OLD_INPUT.into(),
                refs: vec![],
                attachments: vec![],
                permission_id: None,
            };
            assert!(
                crate::commands::execution::worker::consumer_scope::is_managed_session(
                    &crate::commands::ai_tools::ToolContext {
                        project_id: None,
                        data_dir: std::env::temp_dir(),
                        execution_feature_id: None,
                        session_id: Some(SESSION.into())
                    }
                )
            );
            let managed_ctx = crate::commands::ai_tools::ToolContext {
                project_id: None,
                data_dir: std::env::temp_dir(),
                execution_feature_id: None,
                session_id: Some(SESSION.into()),
            };
            assert!(
                crate::commands::execution::worker::consumer_scope::recheck_platform_if_managed(
                    &conn,
                    &managed_ctx
                )
                .is_err()
            );
            let (prepared, messages) = {
                let mut prepared =
                    context_runtime::Prepared::load_managed(&conn, session, &input).unwrap();
                prepared.base_len = prepared.messages().len();
                let (_tx, abort) = tokio::sync::watch::channel(false);
                prepared.accept(&conn, &input, &abort).unwrap();
                let mut messages = prepared.messages();
                messages.push(ChatMsg::Assistant {
                    text: "managed started fixture".into(),
                    tool_calls: vec![
                        management_call(
                            "managed-started",
                            "artifact_publication_read",
                            json!({"artifactId":"fixture"}),
                        ),
                        management_call(
                            "managed-never-dispatched",
                            "artifact_publication_read",
                            json!({"artifactId":"peer"}),
                        ),
                    ],
                    raw_blocks: vec![],
                });
                (prepared, messages)
            };
            let call = match messages.last().unwrap() {
                ChatMsg::Assistant { tool_calls, .. } => &tool_calls[0],
                _ => unreachable!(),
            };
            let args: Value = serde_json::from_str(&call.arguments).unwrap();
            let hash = policy::operation_hash(&call.name, &args);
            claim_journaled_operation(
                &conn,
                SESSION,
                &prepared.user_id,
                &call.name,
                &hash,
                Some(&started_input(
                    &prepared,
                    &messages,
                    call,
                    &args,
                    &StreamOutcome::default(),
                )),
            )
            .unwrap();
            conn.execute("UPDATE fixture_managed_effect SET n=n+1", [])
                .unwrap();
            hard_exit_fixture(75);
        }
        assert!(stage == "recover" || stage == "continue");
        let mut session = fixture_session();
        session.id = SESSION.into();
        receipt::recover(&conn, &session, true).unwrap();
        receipt::recover(&conn, &session, true).unwrap();
        let input = SendPayload {
            session_id: SESSION.into(),
            content: NEW_INPUT.into(),
            refs: vec![],
            attachments: vec![],
            permission_id: None,
        };
        let mut prepared = context_runtime::Prepared::load_managed(&conn, session, &input).unwrap();
        assert_eq!(prepared.history.len(), 1);
        let history = &prepared.history[0];
        memory::validate_pairs(&history.messages).unwrap();
        let wire = assert_interrupted_wire(&prepared, OLD_INPUT);
        assert!(wire.iter().any(|message|matches!(message,ChatMsg::Tool{content,is_error:true,..} if content.contains("OPERATION_UNKNOWN"))));
        assert!(wire.iter().any(|message|matches!(message,ChatMsg::Tool{content,is_error:true,..} if content.starts_with("未执行"))));
        let old_user = &history.user_id;
        let operation_hash: String = conn
            .query_row(
                "SELECT operationHash FROM platform_operation WHERE sessionId=?1 AND turnId=?2",
                rusqlite::params![SESSION, old_user],
                |r| r.get(0),
            )
            .unwrap();
        assert!(policy::begin(
            &conn,
            SESSION,
            old_user,
            "artifact_publication_read",
            &operation_hash
        )
        .unwrap_err()
        .contains("OPERATION_UNKNOWN"));
        assert_eq!(
            conn.query_row("SELECT n FROM fixture_managed_effect", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        if stage == "recover" {
            return;
        }
        assert_eq!(stage, "continue");
        let managed_ctx = crate::commands::ai_tools::ToolContext {
            project_id: None,
            data_dir: std::env::temp_dir(),
            execution_feature_id: None,
            session_id: Some(SESSION.into()),
        };
        assert!(
            crate::commands::execution::worker::consumer_scope::recheck_platform_if_managed(
                &conn,
                &managed_ctx
            )
            .is_err()
        );
        let (_tx, abort) = tokio::sync::watch::channel(false);
        prepared.accept(&conn, &input, &abort).unwrap();
        let model = MockModel::new(move |body, index| {
            assert_eq!(index, 0);
            let wire = body.to_string();
            assert!(wire.contains(NEW_INPUT));
            assert!(!wire.contains(OLD_INPUT));
            response(text_stream(
                "openai",
                "managed fresh request delivered",
                true,
            ))
        });
        let reply = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(request_model_captured(
                &model.turn("openai"),
                &prepared.messages(),
                &[],
                None,
                &abort,
                &prepared.budget,
            ))
            .unwrap_or_else(|failure| panic!("{}", failure.message));
        assert_eq!(reply.text, "managed fresh request delivered");
        assert_eq!(model.requests.lock().unwrap().len(), 1);
        assert_eq!(
            conn.query_row("SELECT n FROM fixture_managed_effect", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        return;
    }
    let root = std::env::temp_dir().join(format!("nc25-managed-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir(&root).unwrap();
    let dir = TurnFixtureDir(root);
    let db = dir.0.join("t.db");
    let run = |stage: &str| {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST, "--nocapture"])
            .env("NC25_MANAGED_STARTED_STAGE", stage)
            .env("NC25_MANAGED_STARTED_DB", &db)
            .output()
            .unwrap()
    };
    let exit = run("write");
    assert_eq!(
        exit.status.code(),
        Some(75),
        "{} {}",
        String::from_utf8_lossy(&exit.stdout),
        String::from_utf8_lossy(&exit.stderr)
    );
    let recovery = run("recover");
    assert!(
        recovery.status.success(),
        "{} {}",
        String::from_utf8_lossy(&recovery.stdout),
        String::from_utf8_lossy(&recovery.stderr)
    );
    let second_open = run("continue");
    assert!(
        second_open.status.success(),
        "{} {}",
        String::from_utf8_lossy(&second_open.stdout),
        String::from_utf8_lossy(&second_open.stderr)
    );
    eprintln!("managed consumer Prepared; started checkpoint; hardExit=75; fresh recovery processes=2; explicit new request delivered once");
}

#[test]
fn started_checkpoint_failure_prevents_claim_dispatch_and_preserves_previous_receipt() {
    for previous in [false, true] {
        let (conn, session) = fixture(0, 32768);
        let (prepared, mut messages) = build_prepared(&conn, session, false);
        let database = Arc::new(Mutex::new(conn));
        let mut outcome = StreamOutcome::default();
        if previous {
            assert!(!finish_fixture(&database, &prepared, &messages).is_error);
            outcome.push_tool_result("fixture-call".into(), RESULT.into(), false, None);
            messages.push(ChatMsg::Tool {
                call_id: "fixture-call".into(),
                content: RESULT.into(),
                is_error: false,
            });
        } else {
            messages.pop();
        }
        let call = management_call("start-failure", "fixture_write", json!({"failure":true}));
        let args = json!({"failure":true});
        messages.push(ChatMsg::Assistant {
            text: String::new(),
            tool_calls: vec![call.clone()],
            raw_blocks: vec![],
        });
        let conn = database.lock().unwrap();
        receipt::migrate(&conn).unwrap();
        policy::recover(&conn, "s").unwrap();
        conn.execute_batch("CREATE TRIGGER started_fixture_failure BEFORE INSERT ON platform_turn_checkpoint BEGIN SELECT RAISE(ABORT,'pre-dispatch checkpoint failure');END;").unwrap();
        let input = started_input(&prepared, &messages, &call, &args, &outcome);
        let claimed = claim_journaled_operation(
            &conn,
            "s",
            &prepared.user_id,
            &call.name,
            &policy::operation_hash(&call.name, &args),
            Some(&input),
        );
        let dispatched = claimed.is_ok();
        assert!(claimed
            .unwrap_err()
            .contains("pre-dispatch checkpoint failure"));
        assert!(!dispatched);
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM platform_operation WHERE state='started'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM platform_operation", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            if previous { 1 } else { 0 }
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM platform_turn_checkpoint", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap(),
            if previous { 1 } else { 0 }
        );
        if previous {
            assert!(conn
                .query_row(
                    "SELECT transcriptJson FROM platform_turn_checkpoint",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap()
                .contains("fixture-1"));
        }
    }
}

#[test]
fn started_checkpoint_terminal_upgrade_preserves_all_rounds_and_rejects_ledger_mismatch() {
    for mutation in ["none", "ledger", "permission"] {
        let (conn, session) = fixture(0, 32768);
        let (prepared, messages) = build_prepared(&conn, session.clone(), false);
        let (call, args, hash) = fixture_calls();
        let outcome = StreamOutcome::default();
        let input = started_input(&prepared, &messages, &call, &args, &outcome);
        claim_journaled_operation(
            &conn,
            "s",
            &prepared.user_id,
            &call.name,
            &hash,
            Some(&input),
        )
        .unwrap();
        match mutation {
            "ledger" => {
                policy::finish(&conn, "s", &prepared.user_id, &hash, "succeeded").unwrap();
                assert!(receipt::recover(&conn, &session, false)
                    .unwrap_err()
                    .contains("OPERATION_RECEIPT_INVALID"));
                assert_eq!(
                    conn.query_row("SELECT count(*) FROM session_context_turn", [], |row| row
                        .get::<_, i64>(
                        0
                    ))
                    .unwrap(),
                    0
                );
            }
            "permission" => {
                conn.execute(
                    "UPDATE session SET permissionMode='readonly' WHERE id='s'",
                    [],
                )
                .unwrap();
                let database = Arc::new(Mutex::new(conn));
                let result = finalize_journaled_result(
                    Some(&database),
                    "s",
                    &prepared.user_id,
                    &call.name,
                    &hash,
                    ToolOutcome::delivered(RESULT.into(), false),
                    Some(input),
                    None,
                )
                .0;
                assert!(
                    result.unknown_side_effects
                        && result.content.contains("OPERATION_RECEIPT_INVALID"),
                    "{}",
                    result.content
                );
                let conn = database.lock().unwrap();
                assert_eq!(
                    conn.query_row("SELECT state FROM platform_operation", [], |row| row
                        .get::<_, String>(0))
                        .unwrap(),
                    "started"
                );
                assert!(receipt::recover(&conn, &session, false)
                    .unwrap_err()
                    .contains("OPERATION_RECEIPT_INVALID"));
                assert_eq!(
                    conn.query_row("SELECT count(*) FROM session_context_turn", [], |row| row
                        .get::<_, i64>(
                        0
                    ))
                    .unwrap(),
                    0
                );
            }
            _ => {
                let database = Arc::new(Mutex::new(conn));
                let result = finalize_journaled_result(
                    Some(&database),
                    "s",
                    &prepared.user_id,
                    &call.name,
                    &hash,
                    ToolOutcome::delivered(RESULT.into(), false),
                    Some(input),
                    None,
                )
                .0;
                assert!(!result.is_error, "{}", result.content);
                let conn = database.lock().unwrap();
                receipt::recover(&conn, &session, false).unwrap();
                assert_eq!(
                    conn.query_row(
                        "SELECT content FROM message WHERE role='tool_result'",
                        [],
                        |row| row.get::<_, String>(0)
                    )
                    .unwrap(),
                    RESULT
                );
            }
        }
    }
}

#[test]
fn started_checkpoint_failure_returns_before_production_business_dispatch() {
    let (conn, session) = fixture(0, 32768);
    let (prepared, mut messages) = build_prepared(&conn, session, false);
    let args = json!({"id":"fixture","content":"must not dispatch"});
    let call = management_call("dispatch-failure", "write_requirement_doc", args.clone());
    *messages.last_mut().unwrap() = ChatMsg::Assistant {
        text: String::new(),
        tool_calls: vec![call.clone()],
        raw_blocks: vec![],
    };
    receipt::migrate(&conn).unwrap();
    policy::recover(&conn, "s").unwrap();
    conn.execute_batch("CREATE TABLE fixture_dispatch_effect(n INTEGER);INSERT INTO fixture_dispatch_effect VALUES(0);
        CREATE TRIGGER dispatch_checkpoint_failure BEFORE INSERT ON platform_turn_checkpoint BEGIN SELECT RAISE(ABORT,'dispatch prevented by checkpoint failure');END;").unwrap();
    let database = Arc::new(Mutex::new(conn));
    let turn = PlatformTurn {
        session_id: "s".into(),
        project_id: None,
        protocol: "openai".into(),
        base_url: "http://127.0.0.1:9".into(),
        api_key: "synthetic-only".into(),
        model_id: "m".into(),
        effort: None,
        efforts: EffortMap::new(),
        extra_headers: vec![],
        client_identity: None,
    };
    let ctx = crate::commands::ai_tools::ToolContext {
        project_id: None,
        data_dir: std::path::PathBuf::from("D:/synthetic-never-used"),
        execution_feature_id: None,
        session_id: Some("s".into()),
    };
    let (_sender, abort) = tokio::sync::watch::channel(false);
    let outcome = StreamOutcome::default();
    let input = started_input(&prepared, &messages, &call, &args, &outcome);
    let approval = super::browser_approval_epoch("s");
    let (result, advance) = tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(run_journaled_tool(
            &ctx,
            &call.name,
            &args,
            &turn,
            &prepared.user_id,
            None,
            &abort,
            Some(approval),
            Some(&database),
            Some(input),
            None,
        ));
    assert!(advance.is_none());
    assert!(
        result.is_error
            && !result.unknown_side_effects
            && result
                .content
                .contains("dispatch prevented by checkpoint failure"),
        "{}",
        result.content
    );
    let conn = database.lock().unwrap();
    assert_eq!(
        conn.query_row("SELECT count(*) FROM platform_operation", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        conn.query_row("SELECT n FROM fixture_dispatch_effect", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn started_checkpoint_recovery_rejects_user_and_authority_drift() {
    for mutation in [
        "user",
        "scope",
        "permission",
        "checkpoint_hash",
        "ledger_hash",
    ] {
        let (conn, session, _) = knowledge_write_fixture();
        let (prepared, messages) = build_prepared(&conn, session.clone(), false);
        let (call, args, hash) = fixture_calls();
        let outcome = StreamOutcome::default();
        let input = started_input(&prepared, &messages, &call, &args, &outcome);
        claim_journaled_operation(
            &conn,
            "s",
            &prepared.user_id,
            &call.name,
            &hash,
            Some(&input),
        )
        .unwrap();
        match mutation {
            "user" => {
                conn.execute(
                    "UPDATE message SET content='different user input' WHERE id=?1",
                    [&prepared.user_id],
                )
                .unwrap();
            }
            "scope" => {
                conn.execute("UPDATE project_library_grant SET readAllowed=0,revision=revision+1 WHERE projectId='p' AND libraryId='k'",[]).unwrap();
                assert_ne!(
                    memory::scope_stamp(&conn, &session).unwrap().value,
                    input.scope_hash
                );
            }
            "permission" => {
                conn.execute(
                    "UPDATE session SET permissionMode='readonly' WHERE id='s'",
                    [],
                )
                .unwrap();
            }
            "checkpoint_hash" => {
                conn.execute(
                    "UPDATE platform_turn_checkpoint SET checkpointHash='tampered'",
                    [],
                )
                .unwrap();
            }
            "ledger_hash" => {
                conn.execute("UPDATE platform_operation SET operationHash='tampered'", [])
                    .unwrap();
            }
            _ => unreachable!(),
        }
        let error = match receipt::recover(&conn, &session, false) {
            Err(error) => error,
            Ok(()) => panic!("mutation={mutation} unexpectedly recovered"),
        };
        assert!(
            error.contains(if mutation == "scope" {
                "CONTEXT_SOURCE_CHANGED"
            } else {
                "OPERATION_RECEIPT_INVALID"
            }),
            "{mutation}: {error}"
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM session_context_turn WHERE userMessageId=?1",
                [&prepared.user_id],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM message WHERE role='tool_result'",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert!(
            policy::begin(&conn, "s", "new-turn", "fixture_write", "new-hash")
                .unwrap_err()
                .contains("OPERATION_UNKNOWN")
        );
    }
}

const CRASH_INPUT: &str = "fixture-nc25-old-request-unique";
const COMPLETED_ANSWER: &str = "fixture-nc25-completed-answer";

fn fixture_session() -> crate::models::SessionMeta {
    serde_json::from_value(json!({"id":"s","projectId":null,"serverId":null,"title":"t","cliId":null,
        "providerId":"p","modelId":"m","effort":null,"draft":"","unread":null,"createdAt":1,"updatedAt":1,
        "messageCount":1,"runner":"platform"})).unwrap()
}

fn prepare_fixture_turn(
    conn: &Connection,
    session: crate::models::SessionMeta,
    input: &SendPayload,
    managed: bool,
) -> context_runtime::Prepared {
    if managed {
        context_runtime::Prepared::load_managed(conn, session, input).unwrap()
    } else {
        context_runtime::Prepared::load(conn, session, input.content.clone()).unwrap()
    }
}

fn hard_exit_fixture(code: i32) -> ! {
    #[cfg(windows)]
    unsafe extern "C" {
        fn _exit(status: i32) -> !;
    }
    #[cfg(windows)]
    unsafe {
        _exit(code)
    }
    #[cfg(not(windows))]
    std::process::exit(code)
}

struct TurnFixtureDir(std::path::PathBuf);
impl Drop for TurnFixtureDir {
    fn drop(&mut self) {
        if let Ok(entries) = std::fs::read_dir(&self.0) {
            for entry in entries.flatten() {
                if entry.file_type().is_ok_and(|kind| kind.is_file()) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
        let _ = std::fs::remove_dir(&self.0);
    }
}

#[test]
fn lifecycle_accept_first_response_and_completed_across_process_exit() {
    const TEST: &str = "commands::platform_agent::context_tests::receipt_tests::lifecycle_accept_first_response_and_completed_across_process_exit";
    if let Ok(stage) = std::env::var("NC25_LIFECYCLE_STAGE") {
        let path = std::path::PathBuf::from(std::env::var_os("NC25_LIFECYCLE_DB").unwrap());
        let window = std::env::var("NC25_LIFECYCLE_WINDOW").unwrap();
        let managed = std::env::var("NC25_LIFECYCLE_MANAGED").unwrap() == "1";
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;PRAGMA synchronous=FULL;")
            .unwrap();
        if stage == "write" {
            let (conn, session) = fixture_on(conn, 0, 32768);
            conn.execute_batch(
                "PRAGMA journal_mode=WAL;CREATE TABLE fixture_requests(body TEXT NOT NULL);",
            )
            .unwrap();
            let input = SendPayload {
                content: CRASH_INPUT.into(),
                ..payload()
            };
            let mut prepared = prepare_fixture_turn(&conn, session, &input, managed);
            let (_tx, abort) = tokio::sync::watch::channel(false);
            prepared.accept(&conn, &input, &abort).unwrap();
            match window.as_str() {
                "accepted" => hard_exit_fixture(82),
                "first-response" => {
                    let model = MockModel::new(move |body, index| {
                        assert_eq!(index, 0);
                        let wire = body.to_string();
                        assert!(wire.contains(CRASH_INPUT));
                        Connection::open(&path)
                            .unwrap()
                            .execute("INSERT INTO fixture_requests(body) VALUES(?1)", [wire])
                            .unwrap();
                        hard_exit_fixture(83); // the local endpoint has not sent any response bytes
                    });
                    let runtime = tokio::runtime::Runtime::new().unwrap();
                    let turn = model.turn("openai");
                    let messages = prepared.messages();
                    runtime.block_on(async {
                        let _ = tokio::time::timeout(
                            std::time::Duration::from_secs(5),
                            request_model_captured(
                                &turn,
                                &messages,
                                &[],
                                None,
                                &abort,
                                &prepared.budget,
                            ),
                        )
                        .await;
                    });
                    panic!("the fixture did not exit before first response");
                }
                "completed" => {
                    let mut outcome = StreamOutcome::default();
                    outcome.push_text(COMPLETED_ANSWER);
                    let transcript = [
                        ChatMsg::User(input.content),
                        ChatMsg::Assistant {
                            text: COMPLETED_ANSWER.into(),
                            tool_calls: vec![],
                            raw_blocks: vec![],
                        },
                    ];
                    prepared.persist(&conn, &outcome, &transcript).unwrap();
                    hard_exit_fixture(84);
                }
                _ => panic!("unexpected crash window {window}"),
            }
        }
        assert!(matches!(stage.as_str(), "reopen" | "reopen-and-send"));
        let session = fixture_session();
        receipt::recover(&conn, &session, managed).unwrap();
        let input = SendPayload {
            content: "fixture-nc25-new-intent".into(),
            ..payload()
        };
        let mut prepared = prepare_fixture_turn(&conn, session, &input, managed);
        let lifecycle = crate::commands::platform_turn_lifecycle::owner_epoch();
        assert_eq!(
            crate::commands::platform_turn_lifecycle::reconcile_old_epoch(&conn, "s", lifecycle)
                .unwrap(),
            0
        );
        let (original, state, reason, epoch): (String, String, String, String) = conn
            .query_row(
                "SELECT turnId,state,reason,ownerEpoch FROM platform_turn_lifecycle",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_ne!(epoch.as_str(), lifecycle);
        assert_eq!(
            conn.query_row(
                "SELECT content FROM message WHERE id=?1",
                [&original],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            CRASH_INPUT
        );
        let completed = window == "completed";
        let interrupted =
            crate::commands::platform_turn_lifecycle::interrupted_for_session(&conn, "s").unwrap();
        assert_eq!(interrupted.len(), if completed { 0 } else { 1 });
        if completed {
            assert_eq!((state.as_str(), reason.as_str()), ("completed", ""));
        } else {
            assert_eq!(
                (state.as_str(), reason.as_str()),
                ("interrupted", "process-exit")
            );
            assert_eq!(interrupted[0].turn_id, original);
            assert!(prepared.history.is_empty());
        }
        let wire = serde_json::to_string(&prepared.messages()).unwrap();
        assert_eq!(wire.contains(CRASH_INPUT), completed);
        assert_eq!(wire.contains(COMPLETED_ANSWER), completed);
        assert!(wire.contains(&input.content));
        assert_eq!(
            conn.query_row("SELECT count(*) FROM fixture_requests", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            if window == "first-response" { 1 } else { 0 }
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM platform_operation", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        if stage == "reopen-and-send" {
            let (_tx, abort) = tokio::sync::watch::channel(false);
            prepared.accept(&conn, &input, &abort).unwrap();
            assert_ne!(prepared.user_id, original);
            // A real new model request may proceed; the subprocess does not
            // reopen the previous intent or dispatch any tool.
            let model = MockModel::new(move |body, index| {
                assert_eq!(index, 0);
                let wire = body.to_string();
                assert!(wire.contains("fixture-nc25-new-intent"));
                assert_eq!(wire.contains(CRASH_INPUT), completed);
                response(text_stream("openai", "fixture new answer", true))
            });
            let reply = tokio::runtime::Runtime::new()
                .unwrap()
                .block_on(request_model_captured(
                    &model.turn("openai"),
                    &prepared.messages(),
                    &[],
                    None,
                    &abort,
                    &prepared.budget,
                ))
                .unwrap_or_else(|failure| panic!("{}", failure.message));
            assert_eq!(reply.text, "fixture new answer");
            assert_eq!(model.requests.lock().unwrap().len(), 1);
        }
        return;
    }

    for managed in [false, true] {
        for (window, code) in [("accepted", 82), ("first-response", 83), ("completed", 84)] {
            let path = std::env::temp_dir().join(format!("n25-{}", uuid::Uuid::new_v4().simple()));
            std::fs::create_dir(&path).unwrap();
            let dir = TurnFixtureDir(path);
            let db = dir.0.join("t.db");
            let run = |stage: &str| {
                std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", TEST, "--nocapture"])
                    .env("NC25_LIFECYCLE_STAGE", stage)
                    .env("NC25_LIFECYCLE_WINDOW", window)
                    .env("NC25_LIFECYCLE_DB", &db)
                    .env("NC25_LIFECYCLE_MANAGED", if managed { "1" } else { "0" })
                    .output()
                    .unwrap()
            };
            for (stage, expected) in [("write", code), ("reopen", 0), ("reopen-and-send", 0)] {
                let result = run(stage);
                assert_eq!(
                    result.status.code(),
                    Some(expected),
                    "managed={managed}; window={window}; stage={stage}\n{}\n{}",
                    String::from_utf8_lossy(&result.stdout),
                    String::from_utf8_lossy(&result.stderr)
                );
            }
            eprintln!("managed={managed}; window={window}; hardExit={code}; two fresh opens; explicit new request delivered once");
        }
    }
}

#[test]
fn lifecycle_accept_and_complete_roll_back_on_transaction_failure() {
    for managed in [false, true] {
        let (conn, session) = fixture(0, 32768);
        let input = SendPayload {
            content: CRASH_INPUT.into(),
            ..payload()
        };
        let mut prepared = prepare_fixture_turn(&conn, session, &input, managed);
        let (_tx, abort) = tokio::sync::watch::channel(false);
        conn.execute_batch(
            "CREATE TRIGGER fixture_accept_failure BEFORE INSERT ON platform_turn_lifecycle
            BEGIN SELECT RAISE(ABORT,'fixture accept denied'); END;",
        )
        .unwrap();
        assert!(prepared
            .accept(&conn, &input, &abort)
            .unwrap_err()
            .contains("fixture accept denied"));
        for table in ["message", "platform_turn_lifecycle"] {
            assert_eq!(
                conn.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
        }
        conn.execute_batch("DROP TRIGGER fixture_accept_failure;")
            .unwrap();
        prepared.accept(&conn, &input, &abort).unwrap();
        conn.execute_batch("CREATE TRIGGER fixture_complete_failure BEFORE UPDATE OF state ON platform_turn_lifecycle
            WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT,'fixture complete denied'); END;").unwrap();
        let mut outcome = StreamOutcome::default();
        outcome.push_text(COMPLETED_ANSWER);
        let transcript = [
            ChatMsg::User(input.content),
            ChatMsg::Assistant {
                text: COMPLETED_ANSWER.into(),
                tool_calls: vec![],
                raw_blocks: vec![],
            },
        ];
        assert!(prepared
            .persist(&conn, &outcome, &transcript)
            .unwrap_err()
            .contains("fixture complete denied"));
        assert_eq!(
            conn.query_row("SELECT state FROM platform_turn_lifecycle", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "accepted"
        );
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM message WHERE role='assistant'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT count(*) FROM session_context_turn", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
