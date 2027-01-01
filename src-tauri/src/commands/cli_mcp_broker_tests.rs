//! FEAT-011: real HTTP bridge and host approval/journal; upstream is a counted synthetic executor.
use super::*;
use std::sync::atomic::AtomicUsize;
const TOOL: &str = "mcp__nc-fixture__echo";
fn envelope(name: &str, args: Value) -> Value {
    json!({"externalMcp":{"name":name,"arguments":args}})
}

#[test]
fn story176_broker_envelope_is_strict_and_bounded() {
    let valid = envelope(TOOL, json!({"text":"fixture"}));
    assert!(external_mcp_args(&valid).unwrap().is_some());
    assert!(builtin_args(&valid).unwrap().is_none());
    for field in [
        "approved",
        "sessionId",
        "turnId",
        "serverId",
        "configurationFingerprint",
    ] {
        let mut extra = valid.clone();
        extra[field] = json!(true);
        assert!(external_mcp_args(&extra).is_err());
        let mut extra = valid.clone();
        extra["externalMcp"][field] = json!(true);
        assert!(external_mcp_args(&extra).is_err());
    }
    for input in [Value::Null, json!([]), json!({"text":"x".repeat(16*1024)})] {
        assert!(external_mcp_args(&envelope(TOOL, input)).is_err());
    }
}

#[test]
fn story176_broker_preserves_structured_and_protocol_error_receipts() {
    assert!(
        validate_external_mcp_outcome(&json!({"structuredContent":{"ok":true}}), false).is_ok()
    );
    assert!(validate_external_mcp_outcome(&json!({"content":[],"isError":true}), true).is_ok());
    assert!(validate_external_mcp_outcome(
        &json!({"protocolError":{"code":-32603,"message":"fixture"}}),
        true
    )
    .is_ok());
    assert!(validate_external_mcp_outcome(&json!({"other":true}), false).is_err());
}

#[tokio::test]
async fn story176_broker_http_approval_gate_and_persistent_replay_matrix() {
    broker_matrix(&[
        "allow",
        "deny",
        "unknown",
        "changed-before",
        "cancel",
        "disconnect",
        "parent",
        "changed-after",
        "permission",
        "epoch",
        "finish",
        "drop",
        "lost-receipt",
    ])
    .await;
}

#[tokio::test]
#[ignore = "executes the actual 300-second host approval deadline with live HTTP heartbeats"]
async fn story176_broker_actual_approval_expiry_has_zero_upstream_calls() {
    broker_matrix(&["expiry"]).await;
}

async fn broker_matrix(scenarios: &[&'static str]) {
    for &scenario in scenarios {
        let folder = std::env::temp_dir().join(crate::models::new_id("story176-broker"));
        std::fs::create_dir_all(folder.join("db")).unwrap();
        let path = folder.join("db/workbench.db");
        crate::db::init(&path).unwrap();
        let session = crate::models::new_id("story176-session");
        let (parent, tools) = {
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute("INSERT INTO session(id,runner,permissionMode,createdAt,updatedAt) VALUES(?1,'cli','full',1,1)", [&session]).unwrap();
            conn.execute("INSERT INTO mcp_server(id,name,transport,command,argsJson,envJson,enabled,toolsJson,createdAt,authMode) VALUES('fixture','fixture','stdio','never-executed.exe','[]','{}',1,?1,1,'none')", [json!([{"name":"echo","inputSchema":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}}]).to_string()]).unwrap();
            (
                ParentPermissionSnapshot::capture(conn, &session, Some("full")).unwrap(),
                super::super::dispatch::mcp_broker::snapshot(conn).unwrap(),
            )
        };
        let (turn_guard, upstream) = super::super::chat::reserve_turn(&session).unwrap();
        let turn = super::super::chat::browser_turn(&session).unwrap();
        let events = Arc::new(Mutex::new(Vec::<Value>::new()));
        let captured = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                captured
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        let authority = Authority {
            context: ToolContext {
                project_id: None,
                execution_feature_id: None,
                data_dir: folder,
                session_id: Some(session.clone()),
            },
            turn: turn.clone(),
            parent,
            child: None,
            scope_token: None,
            channel,
            upstream: upstream.clone(),
            mcp_app: None,
            mcp_tools: tools,
        };
        let count = Arc::new(AtomicUsize::new(0));
        let counted = count.clone();
        let (entered, mut ready) = watch::channel(false);
        let (release, released) = watch::channel(false);
        let handler: Handler = Arc::new(move |input, abort, _| {
            let authority = authority.clone();
            let count = counted.clone();
            let entered = entered.clone();
            let mut released = released.clone();
            Box::pin(async move {
                let (name, args) = external_mcp_args(&input)?.ok_or("expected broker envelope")?;
                run_external_mcp_approval_with(
                    authority,
                    name,
                    args,
                    abort,
                    move |_, _, _, gate| async move {
                        entered.send_replace(true);
                        released
                            .wait_for(|v| *v)
                            .await
                            .map_err(|_| "fixture barrier closed")?;
                        gate(&|| {
                            count.fetch_add(1, Ordering::AcqRel);
                            Ok(())
                        })?;
                        if scenario == "lost-receipt" {
                            return Err("MCP_UNKNOWN: synthetic lost receipt".into());
                        }
                        Ok(super::super::capabilities::McpCallOutcome {
                            content: json!({"content":[{"type":"text","text":"fixture result"}]})
                                .to_string(),
                            is_error: false,
                        })
                    },
                )
                .await
            })
        });
        let bridge = CliApprovalBridge::start_with(
            upstream,
            handler,
            HEARTBEAT_TTL,
            CancelReason::ParentStopped,
        )
        .unwrap();
        bridge.activate();
        if scenario == "changed-before" {
            crate::db::conn()
                .unwrap()
                .as_ref()
                .unwrap()
                .execute("UPDATE mcp_server SET command='changed.exe'", [])
                .unwrap();
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        let disconnected = Arc::new(AtomicBool::new(false));
        let (cancel, disconnect) = (cancelled.clone(), disconnected.clone());
        let (url, token) = (bridge.url.clone(), bridge.state.token.clone());
        let input = envelope(
            if scenario == "unknown" {
                "mcp__nc-fixture__new"
            } else {
                TOOL
            },
            json!({"text":"fixture"}),
        );
        let client = tokio::task::spawn_blocking(move || {
            call_at_with_disconnect(&url, &token, &input, &cancel, &disconnect)
        });
        if ["unknown", "changed-before"].contains(&scenario) {
            assert!(tokio::time::timeout(Duration::from_secs(4), client)
                .await
                .unwrap()
                .unwrap()
                .is_err());
            assert!(events.lock().unwrap().is_empty());
            assert_eq!(count.load(Ordering::Acquire), 0);
            bridge.finish().await;
            drop(turn_guard);
            continue;
        }
        let request = tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                if let Some(e) = events
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|e| e["type"] == "approvalRequest")
                    .cloned()
                {
                    break e;
                }
                assert!(!client.is_finished(), "{scenario}: no approval published");
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(request["sessionId"], session);
        assert_eq!(request["turnId"], turn);
        assert_eq!(request["toolName"], TOOL);
        assert_eq!(
            serde_json::from_str::<Value>(request["inputJson"].as_str().unwrap()).unwrap(),
            json!({"text":"fixture"})
        );
        let id = request["requestId"].as_str().unwrap();
        assert!(
            super::super::platform_agent::approve_platform_tool("foreign", id, "approve").is_err()
        );
        if scenario == "expiry" {
            assert!(tokio::time::timeout(Duration::from_secs(310), client)
                .await
                .unwrap()
                .unwrap()
                .unwrap_err()
                .contains("过期"));
            assert_eq!(count.load(Ordering::Acquire), 0);
            assert!(
                super::super::platform_agent::approve_platform_tool(&session, id, "approve")
                    .is_err()
            );
            bridge.finish().await;
            drop(turn_guard);
            continue;
        }
        super::super::platform_agent::approve_platform_tool(
            &session,
            id,
            if scenario == "deny" {
                "reject"
            } else {
                "approve"
            },
        )
        .unwrap();
        assert!(
            super::super::platform_agent::approve_platform_tool(&session, id, "approve").is_err()
        );
        if scenario == "deny" {
            assert!(client.await.unwrap().unwrap_err().contains("拒绝"));
            assert_eq!(count.load(Ordering::Acquire), 0);
            bridge.finish().await;
            drop(turn_guard);
            continue;
        }
        tokio::time::timeout(Duration::from_secs(4), ready.wait_for(|v| *v))
            .await
            .unwrap()
            .unwrap();
        let call = bridge
            .state
            .calls
            .lock()
            .unwrap()
            .values()
            .next()
            .unwrap()
            .clone();
        let mut retained = Some(bridge);
        match scenario {
            "cancel" | "disconnect" => {
                if scenario == "cancel" {
                    cancelled.store(true, Ordering::Release);
                } else {
                    disconnected.store(true, Ordering::Release);
                }
                let mut abort = call.cancel.subscribe();
                tokio::time::timeout(Duration::from_secs(3), abort.wait_for(|v| *v))
                    .await
                    .unwrap()
                    .unwrap();
            }
            "changed-after" => {
                crate::db::conn()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .execute("UPDATE mcp_server SET command='changed.exe'", [])
                    .unwrap();
            }
            "parent" => super::super::chat::chat_abort(session.clone()).unwrap(),
            "permission" => {
                crate::db::conn()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .execute(
                        "UPDATE session SET permissionMode='plan' WHERE id=?1",
                        [&session],
                    )
                    .unwrap();
            }
            "epoch" => super::super::platform_agent::invalidate_approvals(&session),
            "finish" => revoke(&retained.as_ref().unwrap().state, CancelReason::RunEnded),
            "drop" => drop(retained.take()),
            _ => {}
        }
        release.send_replace(true);
        let result = tokio::time::timeout(Duration::from_secs(4), client)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            count.load(Ordering::Acquire),
            usize::from(matches!(scenario, "allow" | "lost-receipt")),
            "{scenario}"
        );
        if scenario == "allow" {
            assert_eq!(result.unwrap()["content"][0]["text"], "fixture result");
        } else {
            assert!(result.is_err(), "{scenario}");
        }
        if let Some(bridge) = retained {
            bridge.finish().await;
        }
        let hash = super::super::platform_agent::external_mcp_operation_hash(
            TOOL,
            &json!({"text":"fixture"}),
        );
        crate::db::init(&path).unwrap();
        let guard = crate::db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        let state: String = conn
            .query_row(
                "SELECT state FROM platform_operation WHERE sessionId=?1 AND operationHash=?2",
                rusqlite::params![session, hash],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(
            state,
            if scenario == "allow" {
                "succeeded"
            } else {
                "unknown"
            }
        );
        assert!(super::super::platform_agent::begin_external_mcp_operation(
            conn, &session, &turn, TOOL, &hash
        )
        .is_err());
        if scenario == "lost-receipt" {
            assert!(super::super::platform_agent::begin_external_mcp_operation(
                conn,
                &session,
                "next-turn",
                TOOL,
                "other-hash"
            )
            .unwrap_err()
            .contains("OPERATION_UNKNOWN"));
        }
        drop(guard);
        drop(turn_guard);
    }
}
