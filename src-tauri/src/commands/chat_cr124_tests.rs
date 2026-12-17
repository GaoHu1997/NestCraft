//! CR-124：事务草稿复用、失败持久化与真实子进程管道回归；全为合成内容。
use super::*;
use serde_json::json;

fn fixture() -> rusqlite::Connection {
    let c = super::tests::page_conn();
    c.execute_batch("ALTER TABLE session ADD nativeCompatibilityKey TEXT;
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
        ALTER TABLE session ADD nativeGrantRevision INTEGER;
        ALTER TABLE execution_session_turn ADD turnSeq INTEGER;
        ALTER TABLE execution_session_turn ADD mode TEXT;
        ALTER TABLE execution_session_turn ADD expectedBindingRevision INTEGER;
        ALTER TABLE execution_session_turn ADD grantRevision INTEGER;
        ALTER TABLE execution_session_turn ADD settledAt INTEGER;
        ALTER TABLE execution_session_turn ADD refFingerprint TEXT;
        CREATE TABLE project_library_grant(projectId TEXT,revision INTEGER);
        INSERT INTO session(id,projectId,createdAt,updatedAt) VALUES('s','p',1,1);").unwrap();
    c
}
fn rows(c: &rusqlite::Connection) -> Vec<(String, String, serde_json::Value)> {
    c.prepare("SELECT role,content,metaJson FROM message ORDER BY createdAt,rowid")
        .unwrap()
        .query_map([], |r| {
            let meta: Option<String> = r.get(2)?;
            Ok((
                r.get(0)?,
                r.get(1)?,
                serde_json::from_str(meta.as_deref().unwrap_or("{}")).unwrap(),
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}
fn output() -> StreamOutcome {
    let mut out = StreamOutcome::default();
    out.persistence_key = Some(("turn-test".into(), 2));
    out.emitted_ref = Some("thread-test".into());
    out.push_text("已读取说明。");
    out
}
fn save_failure(
    c: &rusqlite::Connection,
    fail: &StreamFailure,
    requested: Option<&str>,
    revision: i64,
    grant: i64,
) -> Result<(), String> {
    persist_failure_with_conn(
        c,
        "s",
        fail,
        "turn-test",
        requested,
        revision,
        grant,
        "key",
        true,
        "codex",
        None,
        None,
    )
}

#[test]
fn bug040_terminal_timing_survives_success_failure_and_stop_persistence() {
    for terminal in ["success", "failure", "stop"] {
        let c = fixture();
        c.execute("INSERT INTO message(id,sessionId,role,content,metaJson,createdAt) VALUES('user-timing','s','user','check','{\"attachments\":[1]}',1)",[]).unwrap();
        let mut out = output();
        out.set_work_timing("user-timing", "turn-test", 114703);
        match terminal {
            "failure" => {
                let mut fail = StreamFailure::new("failed", false);
                fail.partial = Box::new(out);
                save_failure(&c, &fail, None, 0, 0).unwrap();
            }
            "stop" => {
                out.aborted = true;
                insert_assistant_messages(&c, "s", &out).unwrap();
            }
            _ => insert_assistant_messages(&c, "s", &out).unwrap(),
        }
        let (raw, created): (String, i64) = c
            .query_row(
                "SELECT metaJson,createdAt FROM message WHERE id='user-timing'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let meta: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(meta["workDurationMs"], 114703, "{terminal}");
        assert_eq!(meta["attachments"], json!([1]));
        assert_eq!(created, 1);
    }
}

#[test]
fn cr124_draft_reuse_preserves_configuration_and_excludes_started_scopes() {
    let c = fixture();
    c.execute_batch("UPDATE session SET draft='保留草稿',runner='cli',cliId='codex',modelId='chosen',permissionMode='plan' WHERE id='s';
        INSERT INTO session(id,projectId,createdAt,updatedAt) VALUES('newer','p',10,10);
        INSERT INTO session(id,projectId,createdAt,updatedAt) VALUES('other','q',20,20);
        INSERT INTO session(id,projectId,serverId,createdAt,updatedAt) VALUES('server','p','host',30,30);
        INSERT INTO session(id,projectId,sessionRole,featureId,createdAt,updatedAt) VALUES('exec','p','executor','F',40,40);").unwrap();
    for _ in 0..5 {
        assert_eq!(
            reusable_project_draft(&c, "p").unwrap().as_deref(),
            Some("s")
        );
    }
    assert_eq!(c.query_row("SELECT draft||':'||runner||':'||modelId||':'||permissionMode FROM session WHERE id='s'",[],|r|r.get::<_,String>(0)).unwrap(),"保留草稿:cli:chosen:plan");
    c.execute(
        "INSERT INTO message VALUES('u','s','user','发送',NULL,NULL,NULL,1)",
        [],
    )
    .unwrap();
    assert_eq!(
        reusable_project_draft(&c, "p").unwrap().as_deref(),
        Some("newer")
    );
    c.execute(
        "INSERT INTO execution_session_turn(id,sessionId,createdAt) VALUES('t','newer',2)",
        [],
    )
    .unwrap();
    assert!(reusable_project_draft(&c, "p").unwrap().is_none());
    assert_eq!(
        reusable_project_draft(&c, "q").unwrap().as_deref(),
        Some("other")
    );
}

#[test]
fn cr125_create_persists_platform_permission_and_keeps_legacy_callers() {
    let c = fixture();
    let read = |id: &str| {
        c.query_row(
            "SELECT runner,permissionMode FROM session WHERE id=?1",
            [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .unwrap()
    };
    for platform_mode in ["readonly", "limited", "full"] {
        let id = create_or_reuse_session(
            &c,
            SessionCreateOptions {
                runner: Some("platform"),
                permission_id: Some(platform_mode),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            read(&id),
            ("platform".into(), Some(format!("platform:{platform_mode}")))
        );
    }
    let legacy_id = create_or_reuse_session(&c, SessionCreateOptions::default()).unwrap();
    assert_eq!(read(&legacy_id), ("cli".into(), None));
    let rows = |conn: &rusqlite::Connection| {
        conn.query_row("SELECT count(*) FROM session", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = rows(&c);
    for (runner, invalid) in [
        ("platform", "plan"),
        ("cli", "readonly"),
        ("cli", "limited"),
        ("platform", ""),
    ] {
        assert!(create_or_reuse_session(
            &c,
            SessionCreateOptions {
                runner: Some(runner),
                permission_id: Some(invalid),
                ..Default::default()
            }
        )
        .is_err());
    }
    assert_eq!(rows(&c), before);
}

#[test]
fn cr125_reused_project_draft_keeps_its_saved_permission() {
    let c = fixture();
    c.execute("UPDATE session SET runner='platform', permissionMode='readonly', draft='未发草稿' WHERE id='s'", []).unwrap();
    let id = create_or_reuse_session(
        &c,
        SessionCreateOptions {
            project_id: Some("p"),
            runner: Some("platform"),
            permission_id: Some("full"),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(id, "s");
    assert_eq!(
        c.query_row(
            "SELECT permissionMode||':'||draft FROM session WHERE id=?1",
            [&id],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "readonly:未发草稿"
    );
    assert_eq!(
        c.query_row("SELECT count(*) FROM session", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn cr124_immediate_transaction_serializes_independent_creators() {
    let file = std::env::temp_dir().join(format!("cr124-{}.db", uuid::Uuid::new_v4()));
    let source = fixture();
    source
        .execute("VACUUM INTO ?1", [file.to_string_lossy().as_ref()])
        .unwrap();
    {
        let c = rusqlite::Connection::open(&file).unwrap();
        c.execute("DELETE FROM session", []).unwrap();
    }
    let workers: Vec<_>=(0..6).map(|i| { let file=file.clone(); std::thread::spawn(move || {
        let c=rusqlite::Connection::open(file).unwrap();c.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
        let tx=rusqlite::Transaction::new_unchecked(&c,rusqlite::TransactionBehavior::Immediate).unwrap();
        let id=reusable_project_draft(&tx,"p").unwrap().unwrap_or_else(|| {
            let id=format!("draft-{i}");tx.execute("INSERT INTO session(id,projectId,createdAt,updatedAt) VALUES(?1,'p',1,1)",[&id]).unwrap();id
        });tx.commit().unwrap();id
    }) }).collect();
    let ids: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    assert!(ids.iter().all(|id| id == &ids[0]));
    let c = rusqlite::Connection::open(&file).unwrap();
    assert_eq!(
        c.query_row("SELECT count(*) FROM session", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    drop(c);
    std::fs::remove_file(file).unwrap();
}

#[test]
fn cr124_checkpoint_and_failure_are_idempotent_keep_order_and_single_usage() {
    let c = fixture();
    let mut out = output();
    out.usage = Some((10, 2, 0));
    persist_assistant_with_conn(&c, "s", &out).unwrap();
    out.push_tool_use(
        "mcp-1".into(),
        "mcp__workbench__read_skill".into(),
        "{}".into(),
    );
    out.push_tool_result("mcp-1".into(), "已读取".into(), false, None);
    out.push_text("正在整理。");
    out.usage = Some((20, 5, 1));
    for _ in 0..3 {
        persist_assistant_with_conn(&c, "s", &out).unwrap();
    }
    let fail = StreamFailure {
        partial: Box::new(out),
        ..StreamFailure::new("模型服务拒绝请求", false)
    };
    save_failure(&c, &fail, None, 0, 0).unwrap();
    save_failure(&c, &fail, None, 0, 0).unwrap();
    let rows = rows(&c);
    assert_eq!(
        rows.iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
        [
            "assistant",
            "tool_use",
            "tool_result",
            "assistant",
            "system"
        ]
    );
    assert_eq!(
        rows.iter().filter(|r| r.2.get("usage").is_some()).count(),
        1
    );
    assert_eq!(rows[3].2["usage"]["inputTokens"], 20);
    assert_eq!(rows[4].2["kind"], "turnFailure");
    let failure_id: String = c
        .query_row("SELECT id FROM message WHERE role='system'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(failure_id, "msg-turn-test-failure");
    let (reason,ref_,revision):(String,String,i64)=c.query_row("SELECT t.reasonCode,s.nativeThreadRef,s.nativeBindingRevision FROM session s JOIN execution_session_turn t ON t.sessionId=s.id",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert_eq!(
        (reason.as_str(), ref_.as_str(), revision),
        ("STREAM_FAILED", "thread-test", 1)
    );
}

#[test]
fn cr124_failure_without_progress_can_create_but_partial_timeout_cannot() {
    for (partial, timed, expected) in [
        (false, false, "CREATE_FAILED"),
        (true, false, "STREAM_FAILED"),
        (true, true, "TIMEOUT"),
    ] {
        let c = fixture();
        let mut fail = StreamFailure::new("失败", timed);
        if partial {
            fail.partial.push_text("已经输出");
        }
        save_failure(&c, &fail, None, 0, 0).unwrap();
        assert_eq!(
            c.query_row("SELECT reasonCode FROM execution_session_turn", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            expected
        );
        let snapshot = crate::commands::chat_binding::load_binding(&c, "s").unwrap();
        let decision = crate::commands::chat_binding::resolve_binding(
            &snapshot,
            "codex",
            "key",
            0,
            true,
            expected == "CREATE_FAILED",
        );
        assert_eq!(
            matches!(
                decision,
                crate::commands::chat_binding::BindingDecision::Send { mode: "create", .. }
            ),
            !partial
        );
    }
}

#[test]
fn cr124_failure_transaction_rolls_back_partial_and_binding() {
    let c = fixture();
    c.execute_batch("CREATE TRIGGER reject_failure BEFORE INSERT ON message WHEN NEW.role='system' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    let fail = StreamFailure {
        partial: Box::new(output()),
        ..StreamFailure::new("失败", false)
    };
    assert!(save_failure(&c, &fail, None, 0, 0).is_err());
    assert!(rows(&c).is_empty());
    assert_eq!(
        c.query_row("SELECT nativeBindingRevision FROM session", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn cr124_failure_binding_respects_revision_grant_and_requested_identity() {
    for case in ["late", "grant", "different", "resume"] {
        let c = fixture();
        let (request, revision) = if case == "different" || case == "resume" {
            c.execute("UPDATE session SET nativeThreadRef='previous',nativeBindingRevision=2,nativeCompatibilityKey='key',nativeGrantRevision=0",[]).unwrap();
            (Some("previous"), 2)
        } else {
            (None, 0)
        };
        if case == "late" {
            c.execute("UPDATE session SET nativeBindingRevision=1", [])
                .unwrap();
        }
        if case == "grant" {
            c.execute("INSERT INTO project_library_grant VALUES('p',1)", [])
                .unwrap();
        }
        let mut out = output();
        if case == "resume" {
            out.emitted_ref = Some("previous".into());
        }
        save_failure(
            &c,
            &StreamFailure {
                partial: Box::new(out),
                ..StreamFailure::new("失败", false)
            },
            request,
            revision,
            0,
        )
        .unwrap();
        let (ref_, rev): (Option<String>, i64) = c
            .query_row(
                "SELECT nativeThreadRef,nativeBindingRevision FROM session",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(ref_.as_deref(), request);
        assert_eq!(
            rev,
            match case {
                "resume" => 3,
                "different" => 2,
                "late" => 1,
                _ => 0,
            }
        );
    }
}

#[test]
fn cr124_mcp_stages_errors_structured_result_and_reopen() {
    let c = fixture();
    let mut out = output();
    let ch = tauri::ipc::Channel::new(|_| Ok(()));
    for stage in [
        "item.started",
        "item.updated",
        "item.completed",
        "item.completed",
    ] {
        parse_cli_line(
            &json!({"type":stage,"item":{"id":"m1","type":"mcp_tool_call","server":"workbench","tool":"read_skill","arguments":{"name":"demo"},"status":"completed","result":{"content":[],"structuredContent":{"found":true}},"error":null}}),
            "codex",
            &mut out,
            &ch,
        );
    }
    parse_cli_line(
        &json!({"type":"item.completed","item":{"id":"m2","type":"mcp_tool_call","server":"workbench","tool":"read_skill","status":"failed","error":{"message":"不存在"}}}),
        "codex",
        &mut out,
        &ch,
    );
    assert_eq!(out.tool_uses.len(), 2);
    assert_eq!(out.tool_results.len(), 2);
    assert_eq!(out.tool_results[0].1, "{\"found\":true}");
    assert!(out.tool_results[1].2);
    persist_assistant_with_conn(&c, "s", &out).unwrap();
    assert_eq!(rows(&c).iter().filter(|r| r.0 == "tool_result").count(), 2);
}

#[test]
fn cr124_retry_never_replays_observed_output_or_tools() {
    let mut fail = StreamFailure::new("502", false);
    assert!(retry_reason(&fail).is_some());
    fail.partial
        .push_tool_use("t".into(), "write".into(), "{}".into());
    assert!(retry_reason(&fail).is_none());
    fail.partial = Box::default();
    fail.partial.emitted_ref = Some("thread".into());
    assert!(retry_reason(&fail).is_none());
}

#[test]
fn cr124_real_codex_0172_stdout_replays_into_history() {
    let mut out = output();
    let ch = tauri::ipc::Channel::new(|_| Ok(()));
    for line in include_str!("../../tests/fixtures/cr124-codex-0172-mcp.jsonl").lines() {
        parse_cli_line(&serde_json::from_str(line).unwrap(), "codex", &mut out, &ch);
    }
    assert_eq!(out.tool_uses.len(), 1);
    assert_eq!(out.tool_results[0].1, "{\"skills\":[]}");
    assert!(!out.tool_results[0].2);
    assert!(out.assistant_text.contains("平台技能工具已读取"));
    let c = fixture();
    persist_assistant_with_conn(&c, "s", &out).unwrap();
    assert_eq!(
        rows(&c).iter().map(|r| r.0.as_str()).collect::<Vec<_>>(),
        ["assistant", "tool_use", "tool_result", "assistant"]
    );
    let ev = codex_mcp_events(
        "item.completed",
        &json!({"id":"structured","server":"workbench","tool":"inspect","status":"completed","result":{"content":[],"structured_content":{"ok":true}}}),
        &mut out,
    );
    assert_eq!(ev[1]["content"], "{\"ok\":true}");
}

#[cfg(windows)]
async fn process(
    script: &str,
    stop: bool,
    reject_checkpoint: bool,
) -> Result<StreamOutcome, StreamFailure> {
    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    spawn_cmd(&mut cmd);
    let child = cmd.spawn().unwrap();
    let (tx, rx) = watch::channel(false);
    if stop {
        let abort = tx.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1300)).await;
            let _ = abort.send(true);
        });
    }
    run_cli_stream_inner(
        child,
        rx,
        "codex",
        "synthetic",
        "test-process",
        &tauri::ipc::Channel::new(|_| Ok(())),
        |_| {
            if reject_checkpoint {
                Err("模拟磁盘写入失败".into())
            } else {
                Ok(())
            }
        },
    )
    .await
}

#[cfg(windows)]
#[tokio::test]
async fn cr124_process_nonzero_and_error_frame_keep_partial() {
    let fail=process("Write-Output '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"partial\"}}'; Write-Output '{\"type\":\"turn.failed\",\"error\":{\"message\":\"invalid_request\"}}'; exit 1",false,false).await.err().expect("失败结果");
    assert_eq!(fail.partial.assistant_text, "partial");
    assert!(fail.message.contains("模型服务拒绝"));
}

#[cfg(windows)]
#[tokio::test]
async fn cr124_process_partial_line_survives_checkpoint_ticks() {
    let out=process("[Console]::Write('{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",'); Start-Sleep -Milliseconds 1300; [Console]::WriteLine('\"text\":\"whole-line\"}}')",false,false).await.ok().expect("完整半行");
    assert_eq!(out.assistant_text, "whole-line");
}

#[cfg(windows)]
#[tokio::test]
async fn cr124_process_stop_and_storage_failure_preserve_partial() {
    let script="Write-Output '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"partial\"}}'; Start-Sleep -Seconds 8";
    let out = process(script, true, false).await.ok().expect("已停止");
    assert!(out.aborted);
    assert!(out.assistant_text.starts_with("partial"));
    let fail = process(script, false, true).await.err().expect("磁盘失败");
    assert!(fail.message.contains("磁盘"));
    assert_eq!(fail.partial.assistant_text, "partial");
}

#[cfg(windows)]
#[tokio::test]
async fn bug035_cli_can_stay_quiet_then_complete() {
    let script = "Write-Output '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"before\"}}'; Start-Sleep -Milliseconds 2100; Write-Output '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"-after\"}}'";
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        process(script, false, false),
    )
    .await
    .expect("测试进程应自行退出")
    .ok()
    .expect("暂停输出后应照常完成");
    assert_eq!(result.assistant_text, "before-after");
    assert!(!result.aborted);
}

#[test]
fn bug034_codex_collaboration_reaches_channel_and_history_once() {
    let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = captured.clone();
    let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(text) = body {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str::<serde_json::Value>(&text).unwrap());
        }
        Ok(())
    });
    let mut out = output();
    let item = |id, tool, status, receivers, states| {
        json!({
            "type":"collab_tool_call","id":id,"tool":tool,"status":status,
            "sender_thread_id":"parent","receiver_thread_ids":receivers,"agents_states":states,
            "prompt":"从 1 到 10 选一个数"
        })
    };
    let frames = [
        (
            "item.completed",
            item("item_0", "spawn_agent", "failed", json!([]), json!({})),
        ),
        (
            "item.started",
            item("item_1", "spawn_agent", "in_progress", json!([]), json!({})),
        ),
        (
            "item.completed",
            item(
                "item_1",
                "spawn_agent",
                "completed",
                json!(["a"]),
                json!({"a":{"status":"pending_init"}}),
            ),
        ),
        (
            "item.completed",
            item(
                "item_2",
                "spawn_agent",
                "completed",
                json!(["b"]),
                json!({"b":{"status":"running"}}),
            ),
        ),
        (
            "item.completed",
            item(
                "item_3",
                "spawn_agent",
                "completed",
                json!(["c"]),
                json!({"c":{"status":"running"}}),
            ),
        ),
        (
            "item.completed",
            item(
                "item_4",
                "wait",
                "completed",
                json!(["a", "b", "c"]),
                json!({"a":{"status":"completed","message":"7"},"b":{"status":"running"},"c":{"status":"errored","message":"失败"}}),
            ),
        ),
        (
            "item.completed",
            item(
                "item_4",
                "wait",
                "completed",
                json!(["a", "b", "c"]),
                json!({"a":{"status":"completed","message":"7"}}),
            ),
        ),
        (
            "item.completed",
            item(
                "item_5",
                "close_agent",
                "completed",
                json!(["a", "b"]),
                json!({"a":{"status":"shutdown"},"b":{"status":"shutdown"}}),
            ),
        ),
    ];
    for (stage, item) in frames {
        parse_cli_line(
            &json!({"type":stage,"item":item}),
            "codex",
            &mut out,
            &channel,
        );
    }
    let events = captured.lock().unwrap();
    let agents = events
        .iter()
        .filter(|e| e["type"] == "subagent")
        .collect::<Vec<_>>();
    assert_eq!(
        agents
            .iter()
            .filter(|e| e["status"] == "running")
            .map(|e| e["id"].as_str().unwrap())
            .collect::<std::collections::HashSet<_>>()
            .len(),
        3
    );
    assert!(agents.iter().all(|e| e["cli"] == "codex"));
    assert!(agents
        .iter()
        .any(|e| e["status"] == "done" && e["output"] == "7"));
    let agent_key = |receiver: &str| {
        format!(
            "codex-native:{}",
            super::native_digest(&format!("turn-test\n{}", receiver))
        )
    };
    assert_eq!(out.codex_agents[&agent_key("a")].status, "done");
    assert_eq!(out.codex_agents[&agent_key("b")].status, "stopped");
    assert_eq!(out.codex_agents[&agent_key("c")].status, "failed");
    assert_eq!(out.tool_uses.len(), 6);
    assert_eq!(out.tool_results.len(), 6);
    assert!(out.tool_results[0].2);
    let c = fixture();
    persist_assistant_with_conn(&c, "s", &out).unwrap();
    persist_assistant_with_conn(&c, "s", &out).unwrap();
    let stored = rows(&c);
    assert_eq!(stored.iter().filter(|r| r.0 == "tool_use").count(), 6);
    assert_eq!(stored.iter().filter(|r| r.0 == "tool_result").count(), 6);
}

#[test]
fn bug034_real_codex_0172_collab_stdout_replays_without_inventing_completion() {
    let mut out = output();
    let channel = tauri::ipc::Channel::new(|_| Ok(()));
    for line in include_str!("../../tests/fixtures/bug034-codex-0172-collab.jsonl").lines() {
        parse_cli_line(
            &serde_json::from_str(line).unwrap(),
            "codex",
            &mut out,
            &channel,
        );
    }
    assert_eq!(out.codex_agents.len(), 3);
    assert_eq!(
        out.codex_agents
            .values()
            .filter(|agent| agent.status == "done")
            .count(),
        2
    );
    assert_eq!(
        out.codex_agents
            .values()
            .filter(|agent| agent.status == "running")
            .count(),
        1
    );
    assert!(out
        .codex_agents
        .values()
        .filter(|agent| agent.status == "done")
        .all(|agent| agent.output.as_deref() == Some("合成子线程选择数字 7。")));
    assert_eq!(out.tool_uses.len(), 4);
    assert_eq!(out.tool_results.len(), 4);
    let conn = fixture();
    persist_assistant_with_conn(&conn, "s", &out).unwrap();
    assert_eq!(
        rows(&conn).iter().filter(|row| row.0 == "tool_use").count(),
        4
    );
}
