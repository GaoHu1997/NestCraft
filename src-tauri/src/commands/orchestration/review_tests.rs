use super::*;

fn database() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys=ON;
      CREATE TABLE orchestration_run(id TEXT PRIMARY KEY, projectId TEXT NOT NULL, UNIQUE(id,projectId));
      CREATE TABLE orchestration_node_run(id TEXT PRIMARY KEY, projectId TEXT NOT NULL, runId TEXT NOT NULL, UNIQUE(id,projectId));
      INSERT INTO orchestration_run VALUES('run','project');
      INSERT INTO orchestration_node_run VALUES('node','project','run');").unwrap();
    ensure_schema(&conn).unwrap();
    conn
}

fn config(rule: &str) -> Value {
    json!({"members":[
      {"id":"a","cli":"claude","providerId":"provider","model":"model-a","role":"正确性"},
      {"id":"b","cli":"codex","providerId":"provider","model":"model-b","role":"安全"}],
      "rounds":1,"rule":rule,"chairId":"a","maxTokens":10000,"timeoutSec":60})
}

fn next(conn: &Connection, cfg: &Value) -> ReviewAction {
    advance(
        conn,
        "project",
        "run",
        "node",
        cfg,
        "仅本节点的输入快照",
        100,
    )
    .unwrap()
}

fn calls(action: ReviewAction) -> (ReviewSession, Vec<ReviewCall>) {
    match action {
        ReviewAction::Calls { session, calls } => (session, calls),
        other => panic!("预期请求，实际{other:?}"),
    }
}

fn reply(call: &ReviewCall, verdict: &str) -> ReviewReply {
    ReviewReply{request_id:call.request_id.clone(),
      text:json!({"verdict":verdict,"reasons":[format!("{}-{}-{verdict}",call.member_id,call.round)],"issues":if verdict=="fail"{vec!["边界错误"]}else{vec![]},"stance":"supplement"}).to_string(),
      tokens:Some(10),cost:Some(0.001),failure_class:None,reason:None,execution_task_id:None,execution_attempt_id:None}
}

fn submit(conn: &Connection, call: &ReviewCall, verdict: &str) -> ReviewSession {
    submit_reply(
        conn,
        "project",
        &call.session_id,
        reply(call, verdict),
        110 + call.round as i64,
    )
    .unwrap()
}

fn finish_votes(conn: &Connection, cfg: &Value, verdicts: [&str; 2]) -> ReviewAction {
    let (_, first) = calls(next(conn, cfg));
    for call in &first {
        submit(conn, call, "pass");
    }
    let (_, second) = calls(next(conn, cfg));
    for (call, verdict) in second.iter().zip(verdicts) {
        submit(conn, call, verdict);
    }
    next(conn, cfg)
}

#[test]
fn config_rejects_missing_duplicate_members_rounds_chair_and_bad_budget() {
    assert!(validate(&config("all_pass")).is_empty());
    let mut cfg = config("chair");
    cfg["chairId"] = json!("unknown");
    cfg["rounds"] = json!(4);
    cfg["maxTokens"] = json!(0);
    cfg["members"][1]["id"] = json!("a");
    assert_eq!(validate(&cfg).len(), 4);
    cfg["members"] = json!([]);
    assert!(validate(&cfg).iter().any(|s| s.contains("2～32")));
    assert!(!validate(&json!({"members":"bad"})).is_empty());
}

#[test]
fn independent_round_is_isolated_and_discussion_waits_for_every_member() {
    let conn = database();
    let cfg = config("all_pass");
    let (_, first) = calls(next(&conn, &cfg));
    assert!(first
        .iter()
        .all(|c| c.round == 0 && c.prompt.contains("\"previousRound\":[]")));
    submit(&conn, &first[0], "pass");
    assert!(matches!(next(&conn, &cfg), ReviewAction::Waiting { .. }));
    submit(&conn, &first[1], "fail");
    let (_, second) = calls(next(&conn, &cfg));
    assert!(second
        .iter()
        .all(|c| c.round == 1 && c.prompt.contains("a-0-pass") && c.prompt.contains("b-0-fail")));
    // 同轮a已改票时，b收到的冻结请求仍只含round0，不泄露同轮到达顺序。
    submit(&conn, &second[0], "fail");
    assert!(!second[1].prompt.contains("a-1-fail"));
    assert!(matches!(next(&conn, &cfg), ReviewAction::Waiting { .. }));
    submit(&conn, &second[1], "pass");
    let ReviewAction::Complete { conclusion, .. } = next(&conn, &cfg) else {
        panic!("应完成")
    };
    assert_eq!(conclusion.verdict, "fail");
    assert_eq!(conclusion.votes[0].verdict, "fail");
    assert_eq!(conclusion.votes[1].verdict, "pass");
    assert_eq!(conclusion.issues, vec!["边界错误"]);
    assert!(conclusion.dissent[0].contains("a-1-fail"));
}

#[test]
fn all_pass_and_majority_tie_and_chair_use_latest_vote() {
    for (rule, verdicts, expected) in [
        ("all_pass", ["pass", "pass"], "pass"),
        ("all_pass", ["pass", "fail"], "fail"),
        ("majority", ["pass", "fail"], "fail"),
        ("majority", ["pass", "abstain"], "pass"),
        ("chair", ["fail", "pass"], "fail"),
        ("chair", ["pass", "fail"], "pass"),
    ] {
        let conn = database();
        let ReviewAction::Complete {
            session,
            conclusion,
        } = finish_votes(&conn, &config(rule), verdicts)
        else {
            panic!("应完成")
        };
        assert_eq!(session.phase, "done");
        assert_eq!(conclusion.verdict, expected, "rule={rule}");
    }
}

#[test]
fn absent_member_is_not_counted_as_agree_and_chair_missing_is_incomplete() {
    for rule in ["all_pass", "majority", "chair"] {
        let conn = database();
        let cfg = config(rule);
        let (_, first) = calls(next(&conn, &cfg));
        let mut missing = reply(&first[0], "pass");
        missing.failure_class = Some("timeout".into());
        missing.reason = Some("模型超时".into());
        submit_reply(&conn, "project", &first[0].session_id, missing, 200).unwrap();
        submit(&conn, &first[1], "pass");
        let (_, second) = calls(next(&conn, &cfg));
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].member_id, "b");
        submit(&conn, &second[0], "pass");
        let ReviewAction::Complete { conclusion, .. } = next(&conn, &cfg) else {
            panic!("应完成")
        };
        assert_eq!(
            conclusion.verdict,
            match rule {
                "all_pass" => "fail",
                "majority" => "pass",
                _ => "incomplete",
            }
        );
        assert_eq!(conclusion.votes[0].verdict, "absent");
        assert_eq!(conclusion.absent_members[0].reason, "模型超时");
    }
}

#[test]
fn malformed_or_all_abstaining_results_do_not_fake_consensus() {
    let conn = database();
    let cfg = config("all_pass");
    let (_, first) = calls(next(&conn, &cfg));
    for call in &first {
        let mut result = reply(call, "pass");
        result.text = "进程退出成功，应该可以".into();
        submit_reply(&conn, "project", &call.session_id, result, 200).unwrap();
    }
    let ReviewAction::Complete { conclusion, .. } = next(&conn, &cfg) else {
        panic!("应完成")
    };
    assert_eq!(conclusion.verdict, "incomplete");
    assert_eq!(conclusion.absent_members.len(), 2);
    let conn = database();
    let ReviewAction::Complete { conclusion, .. } =
        finish_votes(&conn, &cfg, ["abstain", "abstain"])
    else {
        panic!("应完成")
    };
    assert_eq!(conclusion.verdict, "incomplete");
}

#[test]
fn unknown_usage_and_budget_reached_stop_before_next_round() {
    for mode in ["tokens", "unknown_tokens", "cost", "unknown_cost"] {
        let conn = database();
        let mut cfg = config("all_pass");
        if mode == "tokens" {
            cfg["maxTokens"] = json!(20);
        }
        if mode.contains("cost") {
            cfg["maxCost"] = json!(0.002);
        }
        let (_, first) = calls(next(&conn, &cfg));
        for call in &first {
            let mut value = reply(call, "pass");
            if mode == "unknown_tokens" {
                value.tokens = None;
            }
            if mode == "unknown_cost" {
                value.cost = None;
            }
            submit_reply(&conn, "project", &call.session_id, value, 200).unwrap();
        }
        let ReviewAction::Complete {
            conclusion,
            session,
        } = next(&conn, &cfg)
        else {
            panic!("预算达到时不能开始讨论")
        };
        assert_eq!(conclusion.verdict, "incomplete");
        assert_eq!(session.current_round, 0);
        assert_eq!(session.usage.calls, 2);
        assert!(conclusion.summary.contains("第 0 轮"));
    }
}

#[test]
fn human_decision_is_explicit_and_preserves_dissent_and_model_votes() {
    let conn = database();
    let cfg = config("human");
    let ReviewAction::WaitingHuman { session } = finish_votes(&conn, &cfg, ["fail", "fail"]) else {
        panic!("应等待人工")
    };
    assert_eq!(session.conclusion.as_ref().unwrap().verdict, "incomplete");
    assert!(decide(&conn, "project", "node", "pass", "", "local-user", 300).is_err());
    let session = decide(
        &conn,
        "project",
        "node",
        "pass",
        "接受已说明的风险",
        "local-user",
        300,
    )
    .unwrap();
    assert_eq!(session.conclusion.as_ref().unwrap().verdict, "pass");
    assert!(session
        .conclusion
        .as_ref()
        .unwrap()
        .votes
        .iter()
        .all(|v| v.verdict == "fail"));
    assert_eq!(session.conclusion.as_ref().unwrap().dissent.len(), 2);
    assert_eq!(session.human_decision.unwrap().decided_at, 300);
    assert!(decide(
        &conn,
        "project",
        "node",
        "fail",
        "重复决定",
        "local-user",
        301
    )
    .is_err());
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM orchestration_review_event WHERE eventType='human_decided'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn duplicate_and_late_replies_do_not_double_usage_or_override_cancel() {
    let conn = database();
    let cfg = config("all_pass");
    let (session, first) = calls(next(&conn, &cfg));
    submit(&conn, &first[0], "pass");
    assert!(submit_reply(&conn, "project", &session.id, reply(&first[0], "fail"), 200).is_err());
    assert_eq!(
        get(&conn, "project", "node").unwrap().unwrap().usage.calls,
        1
    );
    cancel(&conn, "project", "node", 250).unwrap();
    assert!(submit_reply(&conn, "project", &session.id, reply(&first[1], "pass"), 300).is_err());
    let session = get(&conn, "project", "node").unwrap().unwrap();
    assert_eq!(session.phase, "failed");
    assert_eq!(session.conclusion.unwrap().verdict, "incomplete");
    let ignored: i64 = conn
        .query_row(
            "SELECT count(*) FROM orchestration_review_event WHERE eventType='reply_ignored'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ignored, 2);
}

#[test]
fn database_ownership_append_only_and_reentrant_migration_are_enforced() {
    let conn = database();
    ensure_schema(&conn).unwrap();
    let cfg = config("human");
    let (session, first) = calls(next(&conn, &cfg));
    assert!(get(&conn, "another", "node").unwrap().is_none());
    assert!(advance(&conn, "another", "run", "node", &cfg, "", 100).is_err());
    assert!(submit_reply(&conn, "another", &session.id, reply(&first[0], "pass"), 200).is_err());
    assert!(advance(&conn, "project", "unrelated", "node", &cfg, "", 100).is_err());
    submit(&conn, &first[0], "pass");
    assert!(conn
        .execute("UPDATE orchestration_review_message SET content='篡改'", [])
        .is_err());
    assert!(conn
        .execute("DELETE FROM orchestration_review_message", [])
        .is_err());
    assert!(conn
        .execute("UPDATE orchestration_review_event SET eventType='篡改'", [])
        .is_err());
    assert!(conn
        .execute("DELETE FROM orchestration_review_event", [])
        .is_err());
    assert!(decide(
        &conn,
        "another",
        "node",
        "pass",
        "越项目",
        "local-user",
        300
    )
    .is_err());
}

#[test]
fn restart_reads_frozen_state_and_does_not_reissue_unfinished_calls() {
    let conn = database();
    let cfg = config("all_pass");
    let (original, first) = calls(next(&conn, &cfg));
    submit(&conn, &first[0], "pass");
    let mut changed = config("majority");
    changed["members"][0]["role"] = json!("后改角色");
    let ReviewAction::Waiting { session } =
        advance(&conn, "project", "run", "node", &changed, "后改输入", 200).unwrap()
    else {
        panic!("不应重复派发")
    };
    assert_eq!(session.id, original.id);
    assert_eq!(session.config.rule, "all_pass");
    assert_eq!(session.input_snapshot, "仅本节点的输入快照");
    assert_eq!(session.pending_calls.len(), 1);
    assert!(!session.pending_calls[0].prompt.contains("后改输入"));
    // 可嵌在调用方事务中使用，不需要长时间占用SQLite连接。
    conn.execute_batch("BEGIN").unwrap();
    submit(&conn, &first[1], "pass");
    conn.execute_batch("COMMIT").unwrap();
    assert_eq!(calls(next(&conn, &cfg)).1.len(), 2);
}

#[test]
fn discussion_requires_stance_and_retains_fenced_json() {
    let text = "```json\n{\"verdict\":\"pass\",\"reasons\":[\"核验通过\"],\"issues\":[]}\n```";
    assert!(parse_opinion(text, 0).is_ok());
    assert!(parse_opinion(text, 1).is_err());
    assert!(parse_opinion("{\"verdict\":\"pass\",\"reasons\":[],\"issues\":[]}", 0).is_err());
}

#[test]
fn execution_attempt_lineage_cannot_cross_project_or_task() {
    let conn = database();
    conn.execute_batch("CREATE TABLE execution_task(id TEXT PRIMARY KEY,projectId TEXT);
      CREATE TABLE execution_attempt(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT);
      INSERT INTO execution_task VALUES('task','project'),('other-task','other');
      INSERT INTO execution_attempt VALUES('attempt','project','task'),('other-attempt','other','other-task');").unwrap();
    let (session, first) = calls(next(&conn, &config("all_pass")));
    let mut value = reply(&first[0], "pass");
    value.execution_task_id = Some("task".into());
    assert!(submit_reply(&conn, "project", &session.id, value.clone(), 200).is_err());
    value.execution_attempt_id = Some("other-attempt".into());
    assert!(submit_reply(&conn, "project", &session.id, value.clone(), 200).is_err());
    value.execution_attempt_id = Some("attempt".into());
    let updated = submit_reply(&conn, "project", &session.id, value, 200).unwrap();
    assert_eq!(updated.usage.calls, 1);
    assert_eq!(
        updated.messages[0].execution_attempt_id.as_deref(),
        Some("attempt")
    );
}

#[test]
fn three_discussion_rounds_only_consume_the_immediately_previous_round() {
    let conn = database();
    let mut cfg = config("all_pass");
    cfg["rounds"] = json!(3);
    for round in 0..=3 {
        let (_, requests) = calls(next(&conn, &cfg));
        assert_eq!(requests.len(), 2);
        for call in &requests {
            assert_eq!(call.round, round);
            if round > 0 {
                assert!(call.prompt.contains(&format!("a-{}-pass", round - 1)));
                assert!(call.prompt.contains(&format!("b-{}-pass", round - 1)));
            }
            if round > 1 {
                assert!(!call.prompt.contains(&format!("a-{}-pass", round - 2)));
            }
            submit(&conn, call, "pass");
        }
    }
    let ReviewAction::Complete {
        session,
        conclusion,
    } = next(&conn, &cfg)
    else {
        panic!("三轮后必须终止，不能继续增加隐藏调用")
    };
    assert_eq!(session.usage.calls, 8);
    assert_eq!(session.messages.len(), 8);
    assert_eq!(conclusion.verdict, "pass");
}

#[test]
fn final_round_failure_does_not_reuse_an_earlier_pass_vote() {
    let conn = database();
    let cfg = config("all_pass");
    let (_, first) = calls(next(&conn, &cfg));
    for call in &first {
        submit(&conn, call, "pass");
    }
    let (_, second) = calls(next(&conn, &cfg));
    submit(&conn, &second[0], "pass");
    let mut failed = reply(&second[1], "pass");
    failed.failure_class = Some("quota_or_model".into());
    failed.reason = Some("讨论轮额度不足".into());
    submit_reply(&conn, "project", &second[1].session_id, failed, 200).unwrap();
    let ReviewAction::Complete {
        session,
        conclusion,
    } = next(&conn, &cfg)
    else {
        panic!("应结束")
    };
    assert_eq!(conclusion.verdict, "fail");
    assert_eq!(conclusion.votes[1].verdict, "absent");
    assert_eq!(conclusion.absent_members[0].round, 1);
    assert_eq!(
        session.messages[1].opinion.as_ref().unwrap().verdict,
        "pass"
    );
}

#[test]
fn cancelling_human_review_preserves_model_votes_and_blocks_late_decision() {
    let conn = database();
    let cfg = config("human");
    assert!(matches!(
        finish_votes(&conn, &cfg, ["pass", "fail"]),
        ReviewAction::WaitingHuman { .. }
    ));
    cancel(&conn, "project", "node", 300).unwrap();
    cancel(&conn, "project", "node", 301).unwrap();
    let saved = get(&conn, "project", "node").unwrap().unwrap();
    assert_eq!(saved.phase, "failed");
    assert_eq!(saved.conclusion.as_ref().unwrap().verdict, "incomplete");
    assert_eq!(saved.conclusion.unwrap().votes.len(), 2);
    assert!(saved.human_decision.is_none());
    assert!(decide(
        &conn,
        "project",
        "node",
        "pass",
        "取消后迟到",
        "local-user",
        302
    )
    .is_err());
    let votes: i64 = conn
        .query_row(
            "SELECT count(*) FROM orchestration_review_vote",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(votes, 2);
}

#[test]
fn oversized_multibyte_reply_is_invalid_and_storage_is_bounded_in_bytes() {
    let conn = database();
    let (_, requests) = calls(next(&conn, &config("all_pass")));
    let mut value = reply(&requests[0], "pass");
    value.text = "中".repeat(MAX_REPLY_BYTES);
    let session = submit_reply(&conn, "project", &requests[0].session_id, value, 200).unwrap();
    let message = &session.messages[0];
    assert!(message.opinion.is_none());
    assert_eq!(message.failure_class.as_deref(), Some("exec_failed"));
    assert!(message.content.len() <= MAX_REPLY_BYTES);
    assert!(message.reason.as_ref().unwrap().contains("128KiB"));
    assert_eq!(session.usage.calls, 1);
}

#[test]
fn unknown_usage_without_a_threshold_is_visible_but_does_not_invent_a_budget() {
    let conn = database();
    let mut cfg = config("all_pass");
    cfg["maxTokens"] = Value::Null;
    for _ in 0..=1 {
        let (_, requests) = calls(next(&conn, &cfg));
        for call in &requests {
            let mut value = reply(call, "pass");
            value.tokens = None;
            value.cost = None;
            submit_reply(&conn, "project", &call.session_id, value, 200).unwrap();
        }
    }
    let ReviewAction::Complete {
        session,
        conclusion,
    } = next(&conn, &cfg)
    else {
        panic!("应结束")
    };
    assert_eq!(conclusion.verdict, "pass");
    assert_eq!(session.usage.unknown_tokens, 4);
    assert_eq!(session.usage.unknown_cost, 4);
    assert!(session.budget_stop_reason.is_none());
}
