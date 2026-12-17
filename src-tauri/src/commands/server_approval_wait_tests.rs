use super::super::{claim_and_freeze, create_with_scope, finish, mark_dispatch_conn, read_status};
use super::*;

fn fixture() -> (Connection, String, ApprovalWaitBinding) {
    let conn = super::super::tests::fixture();
    conn.execute_batch(
        "CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);
         INSERT INTO session(id,projectId,serverId,permissionMode)
         VALUES('s1','p1',NULL,'platform:full'),('s2','p1',NULL,'platform:full');",
    )
    .unwrap();
    let id = create_with_scope(
        &conn,
        "h",
        "echo result",
        "builtin-tool",
        Some((Some("p1"), "s1")),
        crate::models::now_ms(),
    )
    .unwrap();
    let binding = bind_to_turn(&conn, &id, Some("p1"), "s1", "turn-1", "call-1").unwrap();
    (conn, id, binding)
}

#[test]
fn cr141_binding_is_idempotent_and_rejects_other_session_turn_or_call() {
    let (conn, id, binding) = fixture();
    bind_to_turn(&conn, &id, Some("p1"), "s1", "turn-1", "call-1").unwrap();
    assert_eq!(poll_bound(&conn, &binding).unwrap()["status"], "pending");
    assert!(bind_to_turn(&conn, &id, Some("p1"), "s2", "turn-1", "call-1").is_err());
    assert!(bind_to_turn(&conn, &id, Some("p1"), "s1", "turn-2", "call-1").is_err());
    assert!(bind_to_turn(&conn, &id, Some("p1"), "s1", "turn-1", "call-2").is_err());
    let mut forged = binding.clone();
    forged.tool_call_id = "another-call".into();
    assert!(cancel_bound(&conn, &forged, crate::models::now_ms()).is_err());
    assert_eq!(read_status(&conn, &id).unwrap(), "pending");
    let unsupported = create_with_scope(
        &conn,
        "h",
        "echo other",
        "builtin-tool",
        Some((Some("p1"), "s1")),
        crate::models::now_ms(),
    )
    .unwrap();
    conn.execute(
        "UPDATE tool_approval SET operationJson='{}' WHERE id=?1",
        [&unsupported],
    )
    .unwrap();
    assert!(
        bind_to_turn(&conn, &unsupported, Some("p1"), "s1", "turn-1", "call-2").is_err(),
        "SSH命令等待器不能消费部署或其他受管操作"
    );
}

#[test]
fn cr141_binding_and_stop_wait_for_concurrent_writer_without_snapshot_upgrade_failure() {
    use std::time::Instant;
    for cancel in [false, true] {
        let (conn, id, binding) = fixture();
        let folder =
            std::env::temp_dir().join(format!("cr141-approval-writer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("approval.db");
        conn.execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])
            .unwrap();
        drop(conn);
        let mut writer = Connection::open(&path).unwrap();
        writer.pragma_update(None, "journal_mode", "WAL").unwrap();
        let tx = writer
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        tx.execute(
            "UPDATE tool_approval SET note='concurrent writer' WHERE id=?1",
            [&id],
        )
        .unwrap();
        let worker_path = path.clone();
        let (started, ready) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let conn = Connection::open(worker_path).unwrap();
            conn.busy_timeout(Duration::from_secs(2)).unwrap();
            started.send(()).unwrap();
            let now = Instant::now();
            let view = if cancel {
                cancel_bound(&conn, &binding, crate::models::now_ms())
            } else {
                bind_to_turn(&conn, &id, Some("p1"), "s1", "turn-1", "call-1")
                    .and_then(|bound| poll_bound(&conn, &bound))
            };
            (view, now.elapsed())
        });
        ready.recv().unwrap();
        std::thread::sleep(Duration::from_millis(80));
        tx.commit().unwrap();
        let (view, elapsed) = worker.join().unwrap();
        assert_eq!(
            view.unwrap()["status"],
            if cancel { "cancelled" } else { "pending" }
        );
        assert!(
            elapsed >= Duration::from_millis(50),
            "应等待原写事务结束而非读后写升级失败"
        );
        drop(writer);
        std::fs::remove_file(&path).unwrap();
        for suffix in ["-wal", "-shm"] {
            let extra = folder.join(format!("approval.db{suffix}"));
            if extra.exists() {
                std::fs::remove_file(extra).unwrap();
            }
        }
        std::fs::remove_dir(folder).unwrap();
    }
}

#[test]
fn cr141_wait_reads_actual_output_and_never_claims_or_executes_request() {
    let (conn, id, binding) = fixture();
    assert_eq!(poll_bound(&conn, &binding).unwrap()["status"], "pending");
    let now = crate::models::now_ms();
    claim_and_freeze(&conn, &id, now, "executor").unwrap();
    assert_eq!(poll_bound(&conn, &binding).unwrap()["status"], "executing");
    finish(
        &conn,
        &id,
        "executor",
        json!({"exitCode":0,"output":"docker actual result"}),
        "succeeded",
        now + 1,
    )
    .unwrap();
    let view = poll_bound(&conn, &binding).unwrap();
    assert_eq!(view["status"], "succeeded");
    assert_eq!(view["result"]["result"]["output"], "docker actual result");
    assert_eq!(view["result"]["result"]["exitCode"], 0);
    assert!(claim_and_freeze(&conn, &id, now + 2, "replay").is_err());
    let stopped = cancel_bound(&conn, &binding, now + 3).unwrap();
    assert_eq!(stopped["status"], "succeeded");
    assert_eq!(
        stopped["result"]["result"]["output"],
        "docker actual result"
    );
}

#[test]
fn cr141_stop_before_dispatch_blocks_late_approval_and_late_executor() {
    for claimed in [false, true] {
        let (conn, id, binding) = fixture();
        let now = crate::models::now_ms();
        let frozen = claimed.then(|| claim_and_freeze(&conn, &id, now, "executor").unwrap());
        let view = cancel_bound(&conn, &binding, now + 1).unwrap();
        assert_eq!(view["status"], "cancelled");
        assert_eq!(view["executed"], false);
        assert!(claim_and_freeze(&conn, &id, now + 2, "late").is_err());
        if let Some(frozen) = frozen {
            assert!(mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).is_err());
            assert!(finish(
                &conn,
                &id,
                "executor",
                json!({"exitCode":0}),
                "succeeded",
                now + 3
            )
            .is_err());
        }
        assert_eq!(read_status(&conn, &id).unwrap(), "cancelled");
    }
}

#[test]
fn cr141_stop_after_dispatch_preserves_uncertain_remote_fact_and_final_result() {
    let (conn, id, binding) = fixture();
    let (stop, abort) = watch::channel(false);
    let _active = activate(&binding, &abort).unwrap();
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap();
    assert!(mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).is_err());
    stop.send_replace(true);
    let view = cancel_bound(&conn, &binding, now + 1).unwrap();
    assert_eq!(view["status"], "executing");
    assert!(view["executed"].is_null());
    assert_eq!(view["waitingStopped"], true);
    assert_eq!(view["replayAllowed"], false);
    finish(
        &conn,
        &id,
        "executor",
        json!({"exitCode":2,"output":"command failed"}),
        "failed",
        now + 2,
    )
    .unwrap();
    let view = poll_bound(&conn, &binding).unwrap();
    assert_eq!(view["status"], "failed");
    assert_eq!(view["result"]["result"]["exitCode"], 2);
}

#[test]
fn cr141_rejection_expiry_and_revocation_remain_distinct() {
    let (conn, id, binding) = fixture();
    super::super::reject(&conn, &id, crate::models::now_ms()).unwrap();
    assert_eq!(poll_bound(&conn, &binding).unwrap()["status"], "rejected");
    let (conn, id, binding) = fixture();
    conn.execute(
        "UPDATE tool_approval SET createdAt=?2 WHERE id=?1",
        params![
            id,
            crate::models::now_ms() - super::super::APPROVAL_TTL_MS - 1
        ],
    )
    .unwrap();
    assert_eq!(poll_bound(&conn, &binding).unwrap()["status"], "expired");
    let (conn, _id, binding) = fixture();
    super::super::invalidate_host_pending(&conn, "h", "用户撤权", crate::models::now_ms()).unwrap();
    assert_eq!(
        poll_bound(&conn, &binding).unwrap()["status"],
        "invalidated"
    );
}

#[test]
fn cr141_async_wait_does_not_return_pending_and_stop_wakes_without_extra_poll() {
    use std::cell::Cell;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let (_send, receiver) = watch::channel(false);
    let reads = Cell::new(0);
    let result = runtime
        .block_on(wait_with(
            &receiver,
            || {
                reads.set(reads.get() + 1);
                Ok(if reads.get() < 3 {
                    json!({"status":"pending"})
                } else {
                    json!({"status":"succeeded","result":{"output":"done"}})
                })
            },
            || panic!("未停止时不能取消"),
            Duration::from_millis(1),
        ))
        .unwrap();
    assert_eq!(reads.get(), 3);
    assert_eq!(result["status"], "succeeded");
    let (send, receiver) = watch::channel(false);
    let reads = Cell::new(0);
    let stops = Cell::new(0);
    runtime.block_on(async {
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2)).await;
            send.send(true).unwrap();
        });
        let view = wait_with(
            &receiver,
            || {
                reads.set(reads.get() + 1);
                Ok(json!({"status":"pending"}))
            },
            || {
                stops.set(stops.get() + 1);
                Ok(json!({"status":"cancelled","waitingStopped":true}))
            },
            Duration::from_secs(1),
        )
        .await
        .unwrap();
        assert_eq!(view["status"], "cancelled");
    });
    assert_eq!(reads.get(), 1);
    assert_eq!(stops.get(), 1);
}

#[test]
fn cr141_chat_routing_uses_explicit_atomic_source_and_preserves_manual_operations() {
    let (conn, id, binding) = fixture();
    let route = |request: &str| {
        super::super::pending(&conn)
            .unwrap()
            .into_iter()
            .find(|item| item["id"] == request)
            .unwrap()["approvalRoute"]
            .clone()
    };
    assert_eq!(route(&id), "chat");
    assert!(require_decision_source(&conn, &id, None).is_err());
    let unbound = create_with_scope(
        &conn,
        "h",
        "echo pending",
        "builtin-tool",
        Some((Some("p1"), "s1")),
        crate::models::now_ms(),
    )
    .unwrap();
    assert_eq!(route(&unbound), "operations");
    let atomic = super::super::create_chat_scoped(
        &conn,
        "h",
        "echo pending",
        Some("p1"),
        "s1",
        "turn-2",
        "call-2",
        crate::models::now_ms(),
    )
    .unwrap();
    assert_eq!(route(&atomic), "chat", "提案首次落库时即固定其会话审批入口");
    assert!(require_decision_source(&conn, &atomic, None).is_err());
    assert!(require_decision_source(&conn, &atomic, Some(("s1", "turn-2", "call-2"))).is_err());
    assert!(bind_to_turn(&conn, &atomic, Some("p1"), "s1", "turn-2", "call-2").is_ok());
    assert!(require_decision_source(&conn, &unbound, Some(("s1", "turn-1", "call-1"))).is_err());
    let manual = super::super::create(
        &conn,
        "h",
        "echo standalone",
        "server-ai",
        crate::models::now_ms(),
    )
    .unwrap();
    assert_eq!(route(&manual), "operations");
    require_decision_source(&conn, &manual, None).unwrap();
    assert!(
        require_live(&conn, &binding.request_id).is_err(),
        "持久绑定不能冒充宿主正在等待"
    );
}

#[test]
fn cr141_decision_requires_current_source_and_stop_immediately_revokes_dispatch_authority() {
    let (conn, id, binding) = fixture();
    let (send, abort) = watch::channel(false);
    let active = activate(&binding, &abort).unwrap();
    require_decision_source(&conn, &id, Some(("s1", "turn-1", "call-1"))).unwrap();
    assert!(require_decision_source(&conn, &id, Some(("s2", "turn-1", "call-1"))).is_err());
    assert!(require_decision_source(&conn, &id, Some(("s1", "turn-2", "call-1"))).is_err());
    assert!(require_decision_source(&conn, &id, Some(("s1", "turn-1", "call-2"))).is_err());
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    require_live(&conn, &id).unwrap();
    send.send(true).unwrap();
    assert!(
        require_live(&conn, &id).is_err(),
        "不等待150ms轮询也必须挡住迟到派发"
    );
    assert!(mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).is_err());
    cancel_bound(&conn, &binding, now + 1).unwrap();
    drop(active);
    assert!(require_decision_source(&conn, &id, Some(("s1", "turn-1", "call-1"))).is_err());
    assert_eq!(read_status(&conn, &id).unwrap(), "cancelled");
}

#[test]
fn cr141_server_dispatch_rejects_claim_when_original_waiter_has_exited() {
    let (conn, id, binding) = fixture();
    let (_stop, abort) = watch::channel(false);
    let active = activate(&binding, &abort).unwrap();
    require_decision_source(&conn, &id, Some(("s1", "turn-1", "call-1"))).unwrap();
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();

    drop(active);
    let error = mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap_err();
    assert!(error.contains("未建立等待"));
    let dispatched_at: Option<i64> = conn
        .query_row(
            "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(dispatched_at, None);
}

#[test]
fn cr141_server_decision_and_dispatch_also_require_cli_bridge_authority() {
    let (conn, _, _) = fixture();
    let now = crate::models::now_ms();
    let tool = crate::models::new_id("cli-ssh");
    let id = super::super::create_chat_scoped(
        &conn,
        "h",
        "echo fixture",
        Some("p1"),
        "s1",
        "turn-cli",
        &tool,
        now,
    )
    .unwrap();
    let binding = bind_to_turn(&conn, &id, Some("p1"), "s1", "turn-cli", &tool).unwrap();
    let (_stop, abort) = watch::channel(false);
    let _active = activate(&binding, &abort).unwrap();

    let denied = require_decision_source(&conn, &id, Some(("s1", "turn-cli", &tool))).unwrap_err();
    assert!(denied.contains("CLI原调用已结束"));
    assert_eq!(read_status(&conn, &id).unwrap(), "pending");

    // 模拟先前作出决定和认领，而 CLI 在实际派发前结束的请求。
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    let denied = mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap_err();
    assert!(denied.contains("CLI原调用已结束"));
    let dispatched_at: Option<i64> = conn
        .query_row(
            "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(dispatched_at, None);
}

#[test]
fn cr141_event_uses_frozen_safe_parameters_and_same_identity_in_settlement() {
    let (conn, id, binding) = fixture();
    let event = approval_event(&conn, &binding).unwrap();
    assert_eq!(event["source"], "server");
    assert_eq!(event["sessionId"], "s1");
    assert_eq!(event["turnId"], "turn-1");
    assert_eq!(event["toolId"], "call-1");
    assert_eq!(event["requestId"], id);
    let input: Value = serde_json::from_str(event["inputJson"].as_str().unwrap()).unwrap();
    assert_eq!(input["command"], "echo result");
    assert!(input["target"].get("credentialRevision").is_none());
    assert!(input["target"].get("operationEpoch").is_none());
    assert_eq!(settled_event(&binding, "rejected")["status"], "denied");
    assert_eq!(
        settled_event(&binding, "invalidated")["status"],
        "unavailable"
    );
    let unknown = settled_event(&binding, "unknown");
    assert_eq!(unknown["status"], "ended");
    assert!(unknown["detail"].as_str().unwrap().contains("执行结果未知"));
    let failure = settled_result_event(
        &binding,
        &json!({"status":"failed","decision":"approved","executed":true,
        "result":{"result":{"exitCode":2,"output":"failure"}}}),
    );
    assert_eq!(failure["exitCode"], 2);
    assert_eq!(failure["executed"], true);
    assert!(failure["detail"].as_str().unwrap().contains("退出码 2"));
}

#[test]
fn cr141_wait_publishes_after_activation_and_releases_stale_decision_channel() {
    let (conn, id, binding) = fixture();
    let database = Arc::new(Mutex::new(conn));
    let (_send, abort) = watch::channel(false);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let view = runtime
        .block_on(wait_for_approval(
            &binding,
            &abort,
            Some(&database),
            |event| {
                assert_eq!(event["requestId"], id);
                let conn = database.lock().unwrap();
                require_decision_source(&conn, &id, Some(("s1", "turn-1", "call-1"))).unwrap();
                let now = crate::models::now_ms();
                claim_and_freeze(&conn, &id, now, "executor").unwrap();
                finish(
                    &conn,
                    &id,
                    "executor",
                    json!({"exitCode":0,"output":"actual once"}),
                    "succeeded",
                    now + 1,
                )
                .unwrap();
                Ok(())
            },
        ))
        .unwrap();
    assert_eq!(view["result"]["result"]["output"], "actual once");
    assert!(require_live(&database.lock().unwrap(), &id).is_err());
}

#[test]
fn cr141_lost_control_channel_is_not_reported_as_user_stop() {
    use std::cell::Cell;
    let (send, abort) = watch::channel(false);
    drop(send);
    let cancelled = Cell::new(false);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let error = runtime
        .block_on(wait_with(
            &abort,
            || Ok(json!({"status":"pending"})),
            || {
                cancelled.set(true);
                Ok(json!({"status":"cancelled"}))
            },
            Duration::from_secs(1),
        ))
        .unwrap_err();
    assert!(!cancelled.get());
    assert!(error.contains("控制通道已失效"));
}

#[test]
fn cr141_failed_approval_delivery_permanently_invalidates_the_original_pending_request() {
    let (conn, id, binding) = fixture();
    let database = Arc::new(Mutex::new(conn));
    let (_send, abort) = watch::channel(false);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let result = runtime
        .block_on(wait_for_approval(&binding, &abort, Some(&database), |_| {
            Err("synthetic notification failure".into())
        }))
        .unwrap();
    assert_eq!(result["status"], "invalidated");
    assert_eq!(result["executed"], false);
    assert_eq!(
        settled_result_event(&binding, &result)["status"],
        "channel_error"
    );
    let conn = database.lock().unwrap();
    assert!(claim_and_freeze(&conn, &id, crate::models::now_ms(), "late").is_err());
}

#[test]
fn cr141_cancellation_reason_is_durable_and_distinct_before_and_after_dispatch() {
    for (reason, expected) in [
        ("parent-stopped", "父会话已停止"),
        ("cli-request-cancelled", "CLI 已取消本次服务器请求"),
        ("cli-connection-lost", "CLI 工具连接已断开"),
        ("cli-run-ended", "CLI 原轮已结束"),
        ("cli-child-stopped", "CLI 子运行已停止"),
    ] {
        for dispatched in [false, true] {
            let (conn, id, binding) = fixture();
            let (_stop, abort) = watch::channel(false);
            let _active = activate(&binding, &abort).unwrap();
            let now = crate::models::now_ms();
            if dispatched {
                let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
                mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap();
            }
            let view = cancel_bound_with_reason(&conn, &binding, now + 1, reason).unwrap();
            assert_eq!(
                view["status"],
                if dispatched { "executing" } else { "cancelled" }
            );
            assert_eq!(view["cancelReason"], reason);
            assert_eq!(view["replayAllowed"], false);
            let event = settled_result_event(&binding, &view);
            assert_eq!(event["cancelReason"], reason);
            assert!(event["detail"].as_str().unwrap().contains(expected));
            if dispatched {
                assert!(view["executed"].is_null());
                assert!(event["detail"].as_str().unwrap().contains("已派发"));
                finish(
                    &conn,
                    &id,
                    "executor",
                    json!({"exitCode":0,"output":"actual"}),
                    "succeeded",
                    now + 2,
                )
                .unwrap();
                assert_eq!(poll_bound(&conn, &binding).unwrap()["status"], "succeeded");
            } else {
                assert_eq!(view["executed"], false);
                let persisted = poll_bound(&conn, &binding).unwrap();
                assert_eq!(persisted["result"]["reason"], reason);
                assert_eq!(
                    settled_result_event(&binding, &persisted)["cancelReason"],
                    reason
                );
                let repeated =
                    cancel_bound_with_reason(&conn, &binding, now + 2, "parent-stopped").unwrap();
                assert_eq!(
                    repeated["result"]["reason"], reason,
                    "终态原因不能被迟到的父停止覆盖"
                );
                assert_eq!(
                    settled_result_event(&binding, &repeated)["cancelReason"],
                    reason
                );
                assert!(claim_and_freeze(&conn, &id, now + 3, "replay").is_err());
            }
        }
    }
}

#[test]
fn cr141_waiting_cancellation_reason_is_resolved_at_original_stop() {
    use std::cell::Cell;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    for pre_cancelled in [false, true] {
        let (conn, id, binding) = fixture();
        let database = Arc::new(Mutex::new(conn));
        let (stop, abort) = watch::channel(pre_cancelled);
        let reason = Cell::new("parent-stopped");
        let published = Cell::new(false);
        if pre_cancelled {
            reason.set("cli-run-ended");
        }
        let view = runtime
            .block_on(wait_for_approval_with_cancel_reason(
                &binding,
                &abort,
                Some(&database),
                |_| {
                    published.set(true);
                    reason.set("cli-request-cancelled");
                    stop.send_replace(true);
                    Ok(())
                },
                || reason.get(),
            ))
            .unwrap();
        assert_eq!(published.get(), !pre_cancelled);
        assert_eq!(view["requestId"], id);
        assert_eq!(view["status"], "cancelled");
        assert_eq!(
            view["cancelReason"],
            if pre_cancelled {
                "cli-run-ended"
            } else {
                "cli-request-cancelled"
            }
        );
        assert!(!active_approvals().lock().unwrap().contains_key(&id));
    }
}

#[test]
fn cr141_late_cancellation_does_not_replace_final_execution_result() {
    let (conn, id, binding) = fixture();
    let now = crate::models::now_ms();
    claim_and_freeze(&conn, &id, now, "executor").unwrap();
    finish(
        &conn,
        &id,
        "executor",
        json!({"exitCode":7,"output":"actual failure"}),
        "failed",
        now + 1,
    )
    .unwrap();
    let before = poll_bound(&conn, &binding).unwrap();
    let stopped =
        cancel_bound_with_reason(&conn, &binding, now + 2, "cli-connection-lost").unwrap();
    assert_eq!(stopped["status"], before["status"]);
    assert_eq!(stopped["result"], before["result"]);
    let event = settled_result_event(&binding, &stopped);
    assert!(event["detail"].as_str().unwrap().contains("退出码 7"));
    assert!(!event["detail"]
        .as_str()
        .unwrap()
        .contains("原服务器命令未执行"));
}

#[test]
fn cr141_dispatch_failure_settles_original_stop_before_generic_failure() {
    let (conn, id, binding) = fixture();
    let (stop, abort) = watch::channel(false);
    let _active = activate(&binding, &abort).unwrap();
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    stop.send_replace(true);
    let denied = mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap_err();
    let settled = settle_dispatch_failure(&conn, &id, "executor", &denied, now + 1).unwrap();
    assert_eq!(settled["status"], "cancelled");
    assert_eq!(settled["result"]["reason"], "parent-stopped");
    let event = settled_result_event(&binding, &settled);
    assert_eq!(event["status"], "cancelled");
    assert!(event["detail"].as_str().unwrap().contains("父会话已停止"));
    assert!(!event["detail"].as_str().unwrap().contains("发出前失败"));
    assert!(claim_and_freeze(&conn, &id, now + 2, "replay").is_err());
}

#[test]
fn cr141_dispatch_failure_keeps_revocation_and_prior_execution_fact() {
    let (conn, id, binding) = fixture();
    let (_stop, abort) = watch::channel(false);
    let active = activate(&binding, &abort).unwrap();
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    drop(active);
    let denied = mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap_err();
    let settled = settle_dispatch_failure(&conn, &id, "executor", &denied, now + 1).unwrap();
    assert_eq!(settled["status"], "invalidated");
    assert_eq!(
        settled_result_event(&binding, &settled)["status"],
        "unavailable"
    );

    let (conn, id, binding) = fixture();
    let (_stop, abort) = watch::channel(false);
    let _active = activate(&binding, &abort).unwrap();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    mark_dispatch_conn(&conn, &id, "executor", &frozen.target_hash).unwrap();
    let retained =
        settle_dispatch_failure(&conn, &id, "executor", "late failure", now + 1).unwrap();
    assert_eq!(retained["status"], "executing");
    assert!(retained["executed"].is_null(), "已经派发不能标成未执行");
    let dispatched: Option<i64> = conn
        .query_row(
            "SELECT dispatchedAt FROM tool_approval WHERE id=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(dispatched.is_some());
    finish(
        &conn,
        &id,
        "executor",
        json!({"exitCode":2,"output":"real"}),
        "failed",
        now + 2,
    )
    .unwrap();
    let before = poll_bound(&conn, &binding).unwrap();
    let retained =
        settle_dispatch_failure(&conn, &id, "executor", "later failure", now + 3).unwrap();
    assert_eq!(retained["status"], before["status"]);
    assert_eq!(retained["result"], before["result"]);
}

#[test]
fn cr141_manual_dispatch_failure_keeps_original_operations_semantics() {
    let conn = super::super::tests::fixture();
    let now = crate::models::now_ms();
    let id = super::super::create(&conn, "h", "echo standalone", "test", now).unwrap();
    claim_and_freeze(&conn, &id, now, "executor").unwrap();
    let settled =
        settle_dispatch_failure(&conn, &id, "executor", "target unavailable", now + 1).unwrap();
    assert_eq!(settled["status"], "failed");
    assert_eq!(settled["result"]["result"]["message"], "target unavailable");
    let repeated =
        settle_dispatch_failure(&conn, &id, "executor", "late failure", now + 2).unwrap();
    assert_eq!(repeated["status"], settled["status"]);
    assert_eq!(repeated["result"], settled["result"]);
}

#[test]
fn cr141_final_dispatch_and_cancel_signal_have_one_order_without_a_postcheck_gap() {
    // 此同步闭包即正式 CAS/COMMIT 的持锁边界。取消发送在校验后尝试插入，
    // 必须等该同步动作完成；先完成的派发不改写成「未执行」。
    let (conn, id, binding) = fixture();
    let (stop, abort) = watch::channel(false);
    let _active = activate(&binding, &abort).unwrap();
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&conn, &id, now, "executor").unwrap();
    let (ready, received) = std::sync::mpsc::channel();
    let (attempting, attempt) = std::sync::mpsc::channel();
    let (done, completion) = std::sync::mpsc::channel();
    let canceller = std::thread::spawn(move || {
        received.recv().unwrap();
        attempting.send(()).unwrap();
        stop.send_replace(true);
        done.send(()).unwrap();
    });
    let tx = rusqlite::Transaction::new_unchecked(&conn, rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    super::super::recheck_claim_conn(&tx, &id, "executor", &frozen.target_hash).unwrap();
    with_live(&conn, &id, || {
        ready.send(()).unwrap();
        attempt.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(completion.recv_timeout(Duration::from_millis(50)).is_err(), "取消不得穿过同步派发守卫");
        assert_eq!(tx.execute(
            "UPDATE tool_approval SET dispatchedAt=?2 WHERE id=?1 AND status='executing' AND dispatchedAt IS NULL",
            params![id, now],
        ).unwrap(), 1);
        tx.commit().unwrap();
        Ok(())
    }).unwrap();
    completion.recv_timeout(Duration::from_secs(1)).unwrap();
    canceller.join().unwrap();
    assert!(*abort.borrow());
    let cancelled = cancel_bound(&conn, &binding, now + 1).unwrap();
    assert_eq!(cancelled["status"], "executing");
    assert!(cancelled["executed"].is_null());
    assert_eq!(cancelled["replayAllowed"], false);
}

#[test]
fn cr141_source_decision_and_cancel_share_the_original_synchronous_write_boundary() {
    for approve in [false, true] {
        let (conn, id, binding) = fixture();
        let (stop, abort) = watch::channel(false);
        let _active = activate(&binding, &abort).unwrap();
        let now = crate::models::now_ms();
        let (ready, received) = std::sync::mpsc::channel();
        let (attempting, attempt) = std::sync::mpsc::channel();
        let (done, completion) = std::sync::mpsc::channel();
        let canceller = std::thread::spawn(move || {
            received.recv().unwrap();
            attempting.send(()).unwrap();
            stop.send_replace(true);
            done.send(()).unwrap();
        });
        with_decision_source(&conn, &id, Some(("s1", "turn-1", "call-1")), || {
            ready.send(()).unwrap();
            attempt.recv_timeout(Duration::from_secs(1)).unwrap();
            assert!(completion.recv_timeout(Duration::from_millis(50)).is_err());
            if approve {
                claim_and_freeze(&conn, &id, now, "executor")?;
            } else {
                assert!(super::super::reject(&conn, &id, now)?);
            }
            Ok(())
        })
        .unwrap();
        completion.recv_timeout(Duration::from_secs(1)).unwrap();
        canceller.join().unwrap();
        assert_eq!(
            read_status(&conn, &id).unwrap(),
            if approve { "executing" } else { "rejected" }
        );
        let stopped = cancel_bound(&conn, &binding, now + 1).unwrap();
        assert_eq!(
            stopped["status"],
            if approve { "cancelled" } else { "rejected" }
        );
        assert_eq!(stopped["executed"], false);
    }
}

#[test]
fn cr141_stop_before_source_decision_never_runs_its_write_callback() {
    use std::cell::Cell;
    let (conn, id, binding) = fixture();
    let (stop, abort) = watch::channel(false);
    let _active = activate(&binding, &abort).unwrap();
    stop.send_replace(true);
    let called = Cell::new(false);
    let result = with_decision_source(&conn, &id, Some(("s1", "turn-1", "call-1")), || {
        called.set(true);
        Ok(())
    });
    assert!(result.is_err());
    assert!(!called.get());
    assert_eq!(read_status(&conn, &id).unwrap(), "pending");
    assert_eq!(
        cancel_bound(&conn, &binding, crate::models::now_ms()).unwrap()["status"],
        "cancelled"
    );
}
