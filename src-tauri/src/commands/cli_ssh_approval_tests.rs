use super::*;
use crate::commands::servers::approvals;
use std::sync::atomic::AtomicUsize;

fn args() -> Value {
    json!({"hostId":"fixture-host","command":"echo fixture"})
}

fn save_fixture_codex_permission(conn: &rusqlite::Connection, mode: &str) {
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','cli.preferences.codex',?1,?2)
         ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![json!({"permission":mode}).to_string(), crate::models::now_ms()],
    ).unwrap();
}

fn bridge(handler: Handler, heartbeat: Duration) -> (watch::Sender<bool>, CliApprovalBridge) {
    let (tx, rx) = watch::channel(false);
    let bridge =
        CliApprovalBridge::start_with(rx, handler, heartbeat, CancelReason::ParentStopped).unwrap();
    bridge.activate();
    (tx, bridge)
}

fn waiting_handler(called: Arc<AtomicUsize>) -> Handler {
    Arc::new(move |_, mut cancel, reason| {
        called.fetch_add(1, Ordering::AcqRel);
        Box::pin(async move {
            if !*cancel.borrow() {
                let _ = cancel.wait_for(|value| *value).await;
            }
            Ok(
                json!({"status":"cancelled","executed":false,"replayAllowed":false,"cancelReason":CancelReason::code(&reason)}),
            )
        })
    })
}

fn rpc(state: &Arc<State>, action: &str, id: &str, body: Option<Value>) -> Reply {
    let mut payload = json!({"action":action,"callId":id});
    if let Some(body) = body {
        payload["args"] = body;
    }
    handle(state, &tokio::runtime::Handle::current(), payload)
}

async fn settled(call: &Arc<Call>) -> Reply {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if let Some(value) = call.result.lock().unwrap().clone() {
                return value;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("原调用按时结算")
}

#[test]
fn cr141_cli_ssh_rejects_forged_identity_and_managed_operations() {
    assert!(read_args(&args()).is_ok());
    for (key, value) in [
        ("sessionId", json!("forged")),
        ("turnId", json!("forged")),
        ("toolId", json!("forged")),
        ("approved", json!(true)),
        ("agentId", json!("forged")),
    ] {
        let mut input = args();
        input[key] = value;
        assert!(read_args(&input).is_err(), "{key}");
    }
    for command in [
        "",
        " ",
        "nestcraft-software:plan",
        "  nestcraft-managed:plan",
        "echo\0fixture",
    ] {
        assert!(read_args(&json!({"hostId":"fixture","command":command})).is_err());
    }
}

#[test]
fn cr144_builtin_approval_bridge_rejects_unknown_routing_and_self_authorization() {
    for name in [
        "get_context",
        "ssh_exec",
        "browser_batch",
        "mcp__external__write",
        "unknown",
    ] {
        assert!(
            builtin_args(&json!({"tool":name,"arguments":{}})).is_err(),
            "{name}"
        );
    }
    for field in [
        "approved",
        "sessionId",
        "agentId",
        "generation",
        "turnId",
        "scopeToken",
    ] {
        let mut payload = json!({"tool":"image_artifact_export","arguments":{}});
        payload[field] = json!(true);
        assert!(builtin_args(&payload).is_err(), "{field}");
    }
    assert!(
        builtin_args(&json!({"tool":"generate_image","arguments":{"prompt":"合成样例"}}))
            .unwrap()
            .is_some()
    );
}

#[tokio::test]
async fn cr141_cli_ssh_same_transport_call_is_not_submitted_twice() {
    let called = Arc::new(AtomicUsize::new(0));
    let (_parent, bridge) = bridge(waiting_handler(called.clone()), HEARTBEAT_TTL);
    let id = "a".repeat(32);
    assert_eq!(
        rpc(&bridge.state, "start", &id, Some(args())).unwrap()["state"],
        "waiting"
    );
    let _ = rpc(&bridge.state, "start", &id, Some(args())).unwrap();
    tokio::task::yield_now().await;
    assert_eq!(called.load(Ordering::Acquire), 1);
    assert!(!bridge.retire_for_retry());
    assert!(rpc(
        &bridge.state,
        "start",
        &id,
        Some(json!({"hostId":"fixture-host","command":"different"}))
    )
    .is_err());
    assert!(rpc(&bridge.state, "poll", &"b".repeat(32), None).is_err());
    let call = bridge.state.calls.lock().unwrap()[&id].clone();
    let _ = rpc(&bridge.state, "cancel", &id, None).unwrap();
    assert_eq!(
        settled(&call).await.unwrap()["cancelReason"],
        "cli-request-cancelled"
    );
    let repeat = rpc(&bridge.state, "start", &id, Some(args())).unwrap();
    assert_eq!(repeat["result"]["executed"], false);
    assert_eq!(called.load(Ordering::Acquire), 1);
}

#[tokio::test]
async fn cr141_cli_ssh_parent_stop_and_configuration_drop_cancel_original_wait() {
    for stop_parent in [true, false] {
        let called = Arc::new(AtomicUsize::new(0));
        let (parent, bridge) = bridge(waiting_handler(called), HEARTBEAT_TTL);
        let id = "a".repeat(32);
        rpc(&bridge.state, "start", &id, Some(args())).unwrap();
        let call = bridge.state.calls.lock().unwrap()[&id].clone();
        if stop_parent {
            parent.send_replace(true);
        } else {
            drop(bridge);
        }
        let result = settled(&call).await.unwrap();
        assert_eq!(result["executed"], false);
        assert_eq!(
            result["cancelReason"],
            if stop_parent {
                "parent-stopped"
            } else {
                "cli-run-ended"
            }
        );
    }
}

#[tokio::test]
async fn cr141_cli_ssh_dead_client_expires_only_its_own_original_call() {
    let called = Arc::new(AtomicUsize::new(0));
    let (_parent, bridge) = bridge(waiting_handler(called), Duration::from_millis(150));
    let stale = "a".repeat(32);
    let live = "b".repeat(32);
    rpc(&bridge.state, "start", &stale, Some(args())).unwrap();
    rpc(&bridge.state, "start", &live, Some(args())).unwrap();
    let stale_call = bridge.state.calls.lock().unwrap()[&stale].clone();
    let live_call = bridge.state.calls.lock().unwrap()[&live].clone();
    for _ in 0..5 {
        tokio::time::sleep(Duration::from_millis(50)).await;
        rpc(&bridge.state, "poll", &live, None).unwrap();
    }
    assert_eq!(
        settled(&stale_call).await.unwrap()["cancelReason"],
        "cli-connection-lost"
    );
    assert!(live_call.result.lock().unwrap().is_none());
    rpc(&bridge.state, "cancel", &live, None).unwrap();
    assert_eq!(settled(&live_call).await.unwrap()["status"], "cancelled");
}

#[tokio::test]
async fn cr141_cli_ssh_real_http_roundtrip_preserves_execution_receipt() {
    for status in [
        "succeeded",
        "failed",
        "rejected",
        "expired",
        "invalidated",
        "unknown",
    ] {
        let called = Arc::new(AtomicUsize::new(0));
        let counted = called.clone();
        let handler: Handler = Arc::new(move |_, _, _| {
            counted.fetch_add(1, Ordering::AcqRel);
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(130)).await;
                Ok(
                    json!({"status":status,"executed":status=="succeeded","result":{"result":{"exitCode":if status=="failed"{7}else{0},"output":"合成SSH回执"}},"replayAllowed":false}),
                )
            })
        });
        let (_parent, bridge) = bridge(handler, HEARTBEAT_TTL);
        let url = bridge.url.clone();
        let token = bridge.state.token.clone();
        let result = tokio::task::spawn_blocking(move || {
            call_at(&url, &token, &args(), &AtomicBool::new(false))
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(result["status"], status);
        assert_eq!(result["result"]["result"]["output"], "合成SSH回执");
        assert_eq!(
            result["result"]["result"]["exitCode"],
            if status == "failed" { 7 } else { 0 }
        );
        assert_eq!(called.load(Ordering::Acquire), 1);
    }
}

#[tokio::test]
async fn cr141_cli_ssh_client_cancellation_waits_for_same_call_receipt() {
    let called = Arc::new(AtomicUsize::new(0));
    let (_parent, bridge) = bridge(waiting_handler(called.clone()), HEARTBEAT_TTL);
    let cancelled = Arc::new(AtomicBool::new(false));
    let signal = cancelled.clone();
    let url = bridge.url.clone();
    let token = bridge.state.token.clone();
    let client = tokio::task::spawn_blocking(move || call_at(&url, &token, &args(), &signal));
    tokio::time::timeout(Duration::from_secs(2), async {
        while called.load(Ordering::Acquire) == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    cancelled.store(true, Ordering::Release);
    assert_eq!(client.await.unwrap().unwrap()["status"], "cancelled");
    assert_eq!(called.load(Ordering::Acquire), 1);
}

#[tokio::test]
async fn cr141_cli_ssh_rejects_foreign_token_browser_and_unknown_method() {
    let called = Arc::new(AtomicUsize::new(0));
    let (_parent, bridge) = bridge(waiting_handler(called.clone()), HEARTBEAT_TTL);
    let url = bridge.url.clone();
    let token = bridge.state.token.clone();
    tokio::task::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(2))
            .build();
        let data = json!({"action":"start","callId":"a".repeat(32),"args":args()});
        assert!(matches!(
            agent.post(&url).send_json(&data),
            Err(ureq::Error::Status(403, _))
        ));
        assert!(matches!(
            agent
                .post(&url)
                .set("Authorization", &format!("Bearer {token}"))
                .set("Origin", "http://localhost:3000")
                .send_json(&data),
            Err(ureq::Error::Status(403, _))
        ));
        assert!(matches!(
            agent
                .get(&url)
                .set("Authorization", &format!("Bearer {token}"))
                .call(),
            Err(ureq::Error::Status(405, _))
        ));
    })
    .await
    .unwrap();
    assert_eq!(called.load(Ordering::Acquire), 0);
}

#[test]
fn cr141_cli_ssh_fails_closed_for_invalid_environment_and_pre_cancelled_call() {
    for url in [
        "https://127.0.0.1:40/approval",
        "http://example.invalid:40/approval",
        "http://127.0.0.1:40/wrong",
        "http://127.0.0.1:40/approval?sessionId=forged",
        "http://user@127.0.0.1:40/approval",
    ] {
        assert!(call_at(url, &"a".repeat(64), &args(), &AtomicBool::new(false)).is_err());
    }
    assert!(call_at(
        "http://127.0.0.1:40/approval",
        "invalid-token",
        &args(),
        &AtomicBool::new(false)
    )
    .is_err());
    assert!(call_at(
        "http://127.0.0.1:40/approval",
        &"a".repeat(64),
        &args(),
        &AtomicBool::new(true)
    )
    .unwrap_err()
    .contains("取消"));
    assert!(call_at_with_disconnect(
        "http://127.0.0.1:40/approval",
        &"a".repeat(64),
        &args(),
        &AtomicBool::new(false),
        &AtomicBool::new(true),
    )
    .unwrap_err()
    .contains("断开"));
}

#[tokio::test]
async fn cr141_cli_ssh_uses_original_sqlite_proposal_and_the_same_parent_events() {
    let folder = std::env::temp_dir().join(crate::models::new_id("cr141-cli-approval-fixture"));
    std::fs::create_dir_all(folder.join("db")).unwrap();
    crate::db::init(&folder.join("db/workbench.db")).unwrap();
    let session = "cr141-cli-approval-session";
    let host = crate::commands::servers::server_save_at(
        &folder,
        crate::commands::servers::HostDraft {
            id: None,
            name: "隔离主机".into(),
            host: "127.0.0.1".into(),
            port: 2222,
            username: "fixture".into(),
            auth_type: "none".into(),
            secret: None,
            key_path: None,
            group_tag: None,
            os: None,
        },
    )
    .unwrap();
    {
        let guard = crate::db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let target = crate::ssh::trust::HostKeyTarget::new("127.0.0.1", 2222, "fixture").unwrap();
        let fingerprint = "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let now = crate::models::now_ms();
        let probe = crate::ssh::trust::record_probe(conn, &target, fingerprint, now).unwrap();
        crate::ssh::trust::confirm(conn, &probe.challenge_id, fingerprint, now).unwrap();
        conn.execute("INSERT INTO session(id,runner,permissionMode,createdAt,updatedAt) VALUES(?1,'cli','full',1,1)",[session]).unwrap();
        save_fixture_codex_permission(conn, "full");
    }
    for expected in ["succeeded", "cancelled", "child"] {
        let (turn, abort) = super::super::chat::reserve_turn(session).unwrap();
        let turn_id = super::super::chat::browser_turn(session).unwrap();
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recorded = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                recorded
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        let (child_stop, child_abort) = watch::channel(false);
        let child = (expected == "child").then_some(("fixture-child", 2, "codex", "full"));
        let context = ToolContext {
            project_id: None,
            data_dir: folder.clone(),
            execution_feature_id: None,
            session_id: Some(session.into()),
        };
        let bridge = CliApprovalBridge::start(
            context,
            &turn_id,
            Some("full"),
            child,
            channel,
            if child.is_some() { child_abort } else { abort },
        )
        .unwrap();
        bridge.activate();
        let cancelled = Arc::new(AtomicBool::new(false));
        let signal = cancelled.clone();
        let url = bridge.url.clone();
        let token = bridge.state.token.clone();
        let params = json!({"hostId": host, "command": "echo fixture"});
        let client = tokio::task::spawn_blocking(move || call_at(&url, &token, &params, &signal));
        let request = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if client.is_finished() {
                    panic!("MCP 已提前结算，未发布审批请求");
                }
                if let Some(event) = events
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|event| event["type"] == "approvalRequest")
                    .cloned()
                {
                    break event;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("原轮收到真实数据库审批请求");
        assert_eq!(request["sessionId"], session);
        assert_eq!(request["turnId"], turn_id);
        if child.is_some() {
            assert_eq!(request["agentId"], "fixture-child");
            assert_eq!(request["generation"], 2);
        }
        let request_id = request["requestId"].as_str().unwrap();
        let tool_id = request["toolId"].as_str().unwrap();
        {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            assert_eq!(
                approvals::status_view(conn, request_id).unwrap()["status"],
                "pending"
            );
            assert!(approvals::waiter::require_decision_source(conn, request_id, None).is_err());
            assert!(approvals::waiter::require_decision_source(
                conn,
                request_id,
                Some((session, "forged", tool_id))
            )
            .is_err());
            assert!(approvals::waiter::require_decision_source(
                conn,
                request_id,
                Some((session, &turn_id, "forged"))
            )
            .is_err());
            approvals::waiter::require_decision_source(
                conn,
                request_id,
                Some((session, &turn_id, tool_id)),
            )
            .unwrap();
            if expected == "succeeded" {
                // 走正式认领和持久回执。只记录合成事实，不触发任何远程连接。
                let now = crate::models::now_ms();
                approvals::claim_and_freeze(conn, request_id, now, "fixture-executor").unwrap();
                assert!(approvals::claim_and_freeze(
                    conn,
                    request_id,
                    now + 1,
                    "duplicate-executor"
                )
                .is_err());
                conn.execute(
                    "UPDATE tool_approval SET dispatchedAt=?2 WHERE id=?1",
                    rusqlite::params![request_id, now],
                )
                .unwrap();
                approvals::finish(
                    conn,
                    request_id,
                    "fixture-executor",
                    json!({"exitCode":0,"output":"合成回执"}),
                    "succeeded",
                    now + 1,
                )
                .unwrap();
            } else if expected == "child" {
                save_fixture_codex_permission(conn, "plan");
                assert!(approvals::waiter::require_decision_source(
                    conn,
                    request_id,
                    Some((session, &turn_id, tool_id))
                )
                .is_err());
            }
        }
        if expected == "cancelled" {
            cancelled.store(true, Ordering::Release);
        }
        if expected == "child" {
            child_stop.send_replace(true);
        }
        let result = tokio::time::timeout(Duration::from_secs(5), client)
            .await
            .unwrap()
            .unwrap();
        if expected == "child" {
            // 子代停止同时关闭HTTP入口。数据库／父通道仍能按原请求结算。
            bridge.finish().await;
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            assert_eq!(
                approvals::status_view(conn, request_id).unwrap()["status"],
                "cancelled"
            );
        } else {
            let result = result.unwrap();
            assert_eq!(result["requestId"], request_id);
            assert_eq!(result["status"], expected);
            if expected == "succeeded" {
                assert_eq!(result["result"]["result"]["output"], "合成回执");
            } else {
                assert_eq!(result["cancelReason"], "cli-request-cancelled");
            }
        }
        let events = events.lock().unwrap();
        let settlement = events
            .iter()
            .find(|event| event["type"] == "approvalSettled")
            .unwrap();
        assert_eq!(settlement["requestId"], request_id);
        assert_eq!(settlement["toolId"], tool_id);
        assert_eq!(settlement["turnId"], turn_id);
        assert_eq!(
            settlement["serverStatus"],
            if expected == "child" {
                "cancelled"
            } else {
                expected
            }
        );
        drop(events);
        drop(turn);
    }
}

#[tokio::test]
async fn cr141_cli_ssh_activates_only_after_turn_start_and_retires_unused_retry_lease() {
    let (_tx, rx) = watch::channel(false);
    let called = Arc::new(AtomicUsize::new(0));
    let old = CliApprovalBridge::start_with(
        rx,
        waiting_handler(called.clone()),
        HEARTBEAT_TTL,
        CancelReason::ParentStopped,
    )
    .unwrap();
    let id = "a".repeat(32);
    assert!(rpc(&old.state, "start", &id, Some(args())).is_err());
    old.activate();
    assert!(old.retire_for_retry());
    assert!(rpc(&old.state, "start", &id, Some(args())).is_err());
    assert_eq!(called.load(Ordering::Acquire), 0);
}

#[tokio::test]
async fn cr141_cli_ssh_http_distinguishes_request_cancel_and_connection_disconnect() {
    for expected in ["cli-request-cancelled", "cli-connection-lost", "both"] {
        let called = Arc::new(AtomicUsize::new(0));
        let (_parent, bridge) = bridge(waiting_handler(called.clone()), HEARTBEAT_TTL);
        let cancelled = Arc::new(AtomicBool::new(false));
        let disconnected = Arc::new(AtomicBool::new(false));
        let request_signal = cancelled.clone();
        let connection_signal = disconnected.clone();
        let url = bridge.url.clone();
        let token = bridge.state.token.clone();
        let client = tokio::task::spawn_blocking(move || {
            call_at_with_disconnect(&url, &token, &args(), &request_signal, &connection_signal)
        });
        tokio::time::timeout(Duration::from_secs(2), async {
            while called.load(Ordering::Acquire) == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        if expected != "cli-connection-lost" {
            cancelled.store(true, Ordering::Release);
        }
        if expected != "cli-request-cancelled" {
            disconnected.store(true, Ordering::Release);
        }
        let result = tokio::time::timeout(Duration::from_secs(3), client)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            result["cancelReason"],
            if expected == "both" {
                "cli-request-cancelled"
            } else {
                expected
            }
        );
        assert_eq!(result["status"], "cancelled");
        assert_eq!(result["executed"], false);
        assert_eq!(called.load(Ordering::Acquire), 1);
    }
}

#[tokio::test]
async fn cr141_cli_ssh_retry_retirement_and_first_submission_are_mutually_exclusive() {
    for _ in 0..16 {
        let called = Arc::new(AtomicUsize::new(0));
        let (_parent, bridge) = bridge(waiting_handler(called.clone()), HEARTBEAT_TTL);
        let bridge = Arc::new(bridge);
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let start_barrier = barrier.clone();
        let retire_barrier = barrier.clone();
        let state = bridge.state.clone();
        let runtime = tokio::runtime::Handle::current();
        let retiring = bridge.clone();
        let submit = std::thread::spawn(move || {
            start_barrier.wait();
            handle(
                &state,
                &runtime,
                json!({"action":"start","callId":"a".repeat(32),"args":args()}),
            )
        });
        let retire = std::thread::spawn(move || {
            retire_barrier.wait();
            retiring.retire_for_retry()
        });
        barrier.wait();
        let submitted = submit.join().unwrap();
        let retired = retire.join().unwrap();
        assert_ne!(submitted.is_ok(), retired, "重试撤销与原调用接纳必须互斥");
        bridge.finish().await;
        assert_eq!(
            called.load(Ordering::Acquire),
            usize::from(submitted.is_ok())
        );
    }
}

fn trusted_fixture(tag: &str) -> (std::path::PathBuf, String, String) {
    let folder = std::env::temp_dir().join(crate::models::new_id(tag));
    std::fs::create_dir_all(folder.join("db")).unwrap();
    crate::db::init(&folder.join("db/workbench.db")).unwrap();
    let session = crate::models::new_id("cr141-cli-session");
    let host = crate::commands::servers::server_save_at(
        &folder,
        crate::commands::servers::HostDraft {
            id: None,
            name: "隔离门禁主机".into(),
            host: "127.0.0.1".into(),
            port: 2222,
            username: "fixture".into(),
            auth_type: "none".into(),
            secret: None,
            key_path: None,
            group_tag: None,
            os: None,
        },
    )
    .unwrap();
    let guard = crate::db::conn().unwrap();
    let conn = guard.as_ref().unwrap();
    let target = crate::ssh::trust::HostKeyTarget::new("127.0.0.1", 2222, "fixture").unwrap();
    let fingerprint = "SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let now = crate::models::now_ms();
    let probe = crate::ssh::trust::record_probe(conn, &target, fingerprint, now).unwrap();
    crate::ssh::trust::confirm(conn, &probe.challenge_id, fingerprint, now).unwrap();
    conn.execute("INSERT INTO session(id,runner,permissionMode,createdAt,updatedAt) VALUES(?1,'cli','full',1,1)", [&session]).unwrap();
    save_fixture_codex_permission(conn, "full");
    (folder, session, host)
}

async fn trusted_request(events: &Arc<Mutex<Vec<Value>>>, call: &Arc<Call>) -> Value {
    tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            if let Some(event) = events
                .lock()
                .unwrap()
                .iter()
                .find(|event| event["type"] == "approvalRequest")
                .cloned()
            {
                return event;
            }
            if let Some(result) = call.result.lock().unwrap().as_ref() {
                panic!("原请求未发布便提前结算：{result:?}");
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("原轮必须收到真实审批通知")
}

#[tokio::test]
async fn cr141_cli_ssh_final_dispatch_guard_orders_all_real_cancel_sources() {
    let (folder, session, host) = trusted_fixture("cr141-cli-dispatch-order");
    for kind in ["request", "disconnect", "parent", "child", "run-ended"] {
        let (turn, parent_abort) = super::super::chat::reserve_turn(&session).unwrap();
        let turn_id = super::super::chat::browser_turn(&session).unwrap();
        let (child_stop, child_abort) = watch::channel(false);
        let child = (kind == "child").then_some(("fixture-child", 2, "codex", "full"));
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recorded = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                recorded
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        let context = ToolContext {
            project_id: None,
            data_dir: folder.clone(),
            execution_feature_id: None,
            session_id: Some(session.clone()),
        };
        let bridge = CliApprovalBridge::start(
            context,
            &turn_id,
            Some("full"),
            child,
            channel,
            if child.is_some() {
                child_abort
            } else {
                parent_abort
            },
        )
        .unwrap();
        bridge.activate();
        let id = "a".repeat(32);
        rpc(
            &bridge.state,
            "start",
            &id,
            Some(json!({"hostId":host,"command":"echo order fixture"})),
        )
        .unwrap();
        let call = bridge.state.calls.lock().unwrap()[&id].clone();
        let request = trusted_request(&events, &call).await;
        assert_eq!(request["sessionId"], session);
        assert_eq!(request["turnId"], turn_id);
        let request_id = request["requestId"].as_str().unwrap();
        let (ready, released) = std::sync::mpsc::channel();
        let (attempting, attempted) = std::sync::mpsc::channel();
        let (finished, completion) = std::sync::mpsc::channel();
        let cancelling = call.clone();
        let parent_stop = (kind == "parent")
            .then(|| super::super::chat::test_turn_cancel_sender(&session, &turn_id).unwrap());
        let mut retained = Some(bridge);
        let retired = if kind == "run-ended" {
            retained.take()
        } else {
            None
        };
        let canceller = std::thread::spawn(move || {
            released.recv().unwrap();
            attempting.send(()).unwrap();
            match kind {
                "request" => cancelling.cancel(CancelReason::RequestCancelled),
                "disconnect" => cancelling.cancel(CancelReason::ConnectionLost),
                "parent" => {
                    parent_stop.unwrap().send_replace(true);
                }
                "child" => {
                    child_stop.send_replace(true);
                }
                "run-ended" => drop(retired),
                _ => unreachable!(),
            }
            finished.send(()).unwrap();
        });
        {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let frozen = approvals::claim_and_freeze(
                conn,
                request_id,
                crate::models::now_ms(),
                "fixture-executor",
            )
            .unwrap();
            let tx = rusqlite::Transaction::new_unchecked(
                conn,
                rusqlite::TransactionBehavior::Immediate,
            )
            .unwrap();
            approvals::waiter::with_live(conn, request_id, || {
                ready.send(()).unwrap();
                attempted.recv_timeout(Duration::from_secs(1)).unwrap();
                assert!(completion.recv_timeout(Duration::from_millis(50)).is_err(), "{kind} 不得穿过校验后的同步派发守卫");
                assert_eq!(tx.execute(
                    "UPDATE tool_approval SET dispatchedAt=?3 WHERE id=?1 AND executorEpoch=?2 AND status='executing' AND dispatchedAt IS NULL",
                    rusqlite::params![request_id, "fixture-executor", crate::models::now_ms()],
                ).unwrap(), 1);
                tx.commit().unwrap();
                Ok(())
            }).unwrap();
            assert!(approvals::claim_and_freeze(
                conn,
                request_id,
                crate::models::now_ms(),
                "repeat-executor"
            )
            .is_err());
            assert!(!frozen.target_hash.is_empty());
        }
        completion.recv_timeout(Duration::from_secs(2)).unwrap();
        canceller.join().unwrap();
        let result = settled(&call).await.unwrap();
        assert_eq!(
            result["status"], "executing",
            "派发先提交后 {kind} 不得改成未执行"
        );
        assert_eq!(result["replayAllowed"], false);
        let expected = match kind {
            "request" => "cli-request-cancelled",
            "disconnect" => "cli-connection-lost",
            "parent" => "parent-stopped",
            "child" => "cli-child-stopped",
            "run-ended" => "cli-run-ended",
            _ => unreachable!(),
        };
        assert_eq!(result["cancelReason"], expected);
        let settlement = events
            .lock()
            .unwrap()
            .iter()
            .find(|event| event["type"] == "approvalSettled")
            .cloned()
            .unwrap();
        assert_eq!(settlement["requestId"], request_id);
        assert_eq!(settlement["toolId"], request["toolId"]);
        assert_eq!(settlement["status"], "ended");
        assert_eq!(settlement["cancelReason"], expected);
        assert!(settlement["detail"].as_str().unwrap().contains("已派发"));
        {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let dispatched: Option<i64> = conn
                .query_row(
                    "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
                    [request_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(dispatched.is_some());
            approvals::finish(
                conn,
                request_id,
                "fixture-executor",
                json!({"exitCode":0,"output":"合成后续回执"}),
                "succeeded",
                crate::models::now_ms(),
            )
            .unwrap();
            assert_eq!(
                approvals::status_view(conn, request_id).unwrap()["result"]["result"]["output"],
                "合成后续回执"
            );
        }
        if let Some(bridge) = retained {
            bridge.finish().await;
        }
        drop(turn);
    }
}

#[tokio::test]
async fn cr141_cli_ssh_cancel_before_final_gate_never_dispatches_and_preserves_reason() {
    let (folder, session, host) = trusted_fixture("cr141-cli-cancel-first");
    for kind in ["request", "disconnect", "parent", "child", "run-ended"] {
        let (turn, parent_abort) = super::super::chat::reserve_turn(&session).unwrap();
        let turn_id = super::super::chat::browser_turn(&session).unwrap();
        let (child_stop, child_abort) = watch::channel(false);
        let child = (kind == "child").then_some(("fixture-child", 2, "codex", "full"));
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recorded = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                recorded
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        let bridge = CliApprovalBridge::start(
            ToolContext {
                project_id: None,
                data_dir: folder.clone(),
                execution_feature_id: None,
                session_id: Some(session.clone()),
            },
            &turn_id,
            Some("full"),
            child,
            channel,
            if child.is_some() {
                child_abort
            } else {
                parent_abort
            },
        )
        .unwrap();
        bridge.activate();
        let id = "a".repeat(32);
        rpc(
            &bridge.state,
            "start",
            &id,
            Some(json!({"hostId":host,"command":"echo cancellation fixture"})),
        )
        .unwrap();
        let call = bridge.state.calls.lock().unwrap()[&id].clone();
        let request = trusted_request(&events, &call).await;
        let request_id = request["requestId"].as_str().unwrap();
        let frozen = {
            let guard = crate::db::conn().unwrap();
            approvals::claim_and_freeze(
                guard.as_ref().unwrap(),
                request_id,
                crate::models::now_ms(),
                "fixture-executor",
            )
            .unwrap()
        };
        let mut retained = Some(bridge);
        match kind {
            "request" => call.cancel(CancelReason::RequestCancelled),
            "disconnect" => call.cancel(CancelReason::ConnectionLost),
            "parent" => super::super::chat::chat_abort(session.clone()).unwrap(),
            "child" => {
                child_stop.send_replace(true);
            }
            "run-ended" => drop(retained.take()),
            _ => unreachable!(),
        }
        let failure = approvals::mark_dispatch(request_id, "fixture-executor", &frozen.target_hash)
            .unwrap_err();
        {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            approvals::waiter::settle_dispatch_failure(
                conn,
                request_id,
                "fixture-executor",
                &failure,
                crate::models::now_ms(),
            )
            .unwrap();
        }
        let result = settled(&call).await.unwrap();
        let expected = match kind {
            "request" => "cli-request-cancelled",
            "disconnect" => "cli-connection-lost",
            "parent" => "parent-stopped",
            "child" => "cli-child-stopped",
            "run-ended" => "cli-run-ended",
            _ => unreachable!(),
        };
        assert_eq!(result["status"], "cancelled");
        assert_eq!(result["executed"], false);
        assert_eq!(result["result"]["reason"], expected);
        {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            let dispatched: Option<i64> = conn
                .query_row(
                    "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
                    [request_id],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(dispatched.is_none());
            assert!(approvals::claim_and_freeze(
                conn,
                request_id,
                crate::models::now_ms(),
                "replay"
            )
            .is_err());
        }
        if let Some(bridge) = retained {
            bridge.finish().await;
        }
        drop(turn);
    }
}
