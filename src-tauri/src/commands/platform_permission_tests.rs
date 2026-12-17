use super::*;
use std::sync::Arc;
use tauri::ipc::InvokeResponseBody;

#[test]
fn cr130_catalog_and_dispatch_use_the_same_policy() {
    let names = [
        "fs_read",
        "context_status",
        "list_subagents",
        "compress_context",
        "open_panel",
        "knowledge_write",
        "web_fetch",
        "subagent",
        "wait_subagent",
        "stop_subagent",
        "send_message",
        "mcp__untrusted__read",
    ];
    for policy in [
        Policy::Readonly,
        Policy::Limited,
        Policy::Full,
        Policy::Legacy,
    ] {
        let mut defs: Vec<_> = names
            .iter()
            .map(|name| PlatformTool {
                name: (*name).into(),
                description: String::new(),
                schema: json!({"type":"object"}),
            })
            .collect();
        policy.filter(&mut defs);
        let expected: &[&str] = if policy == Policy::Readonly {
            &names[..3]
        } else {
            &names
        };
        assert_eq!(
            defs.iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            expected
        );
        for (index, name) in names.iter().enumerate() {
            let expected_action = match (policy, index < 3) {
                (Policy::Readonly, false) => Action::Deny,
                (Policy::Limited, false) => Action::Ask,
                _ => Action::Allow,
            };
            assert_eq!(policy.action(name), expected_action, "{policy:?} {name}");
        }
    }
}

#[test]
fn cr130_snapshot_is_authoritative_and_preserves_legacy() {
    let mut session: crate::models::SessionMeta = serde_json::from_value(json!({
        "id":"fixture", "title":"Fixture", "draft":"", "createdAt":0, "updatedAt":0,
        "messageCount":0, "runner":"platform", "sessionRole":"ordinary"
    }))
    .unwrap();
    assert_eq!(Policy::from_session(&session, None), Ok(Policy::Limited));
    session.permission_mode = Some("full".into());
    assert_eq!(Policy::from_session(&session, None), Ok(Policy::Limited));
    assert!(Policy::from_session(&session, Some("full")).is_err());
    assert!(Policy::from_session(&session, Some("readonly")).is_err());
    for (value, policy) in [
        ("readonly", Policy::Readonly),
        ("limited", Policy::Limited),
        ("full", Policy::Full),
    ] {
        session.permission_mode = Some(format!("platform:{value}"));
        assert_eq!(Policy::from_session(&session, Some(value)), Ok(policy));
        assert_eq!(Policy::from_session(&session, None), Ok(policy));
        assert!(Policy::from_session(&session, Some("agent")).is_err());
    }
    session.permission_mode = Some("platform:invalid".into());
    assert!(Policy::from_session(&session, None).is_err());
    session.session_role = "executor".into();
    assert!(Policy::from_session(&session, None).is_err());
    session.permission_mode = Some("platform:limited".into());
    assert_eq!(Policy::from_session(&session, None), Ok(Policy::Legacy));
    session.runner = "cli".into();
    assert!(Policy::from_session(&session, None).is_err());
}

#[test]
fn cr144_full_allows_ordinary_tools_and_preserves_batch_approval() {
    let session: crate::models::SessionMeta = serde_json::from_value(json!({
        "id":"full-fixture", "title":"Fixture", "draft":"", "createdAt":0, "updatedAt":0,
        "messageCount":0, "runner":"platform", "sessionRole":"ordinary", "permissionMode":"platform:full"
    })).unwrap();
    let policy = Policy::from_session(&session, Some("full")).unwrap();
    for tool in [
        "knowledge_create",
        "generate_image",
        "subagent",
        "mcp__external__write",
    ] {
        assert_eq!(policy.action(tool), Action::Allow, "{tool}");
    }
    assert_eq!(policy.action("browser_batch"), Action::Ask);
}

#[test]
fn cr130_approval_requires_complete_clean_json() {
    assert!(reviewable_input(r#"{"path":"docs/readme.md","count":2}"#).is_ok());
    for input in [
        "",
        "null",
        "[]",
        "{",
        r#"{"nested":{"password":"fixture"}}"#,
        r#"{"command":"Bearer fixture-secret"}"#,
        r#"{"url":"https://fixture:fake@example.invalid"}"#,
        r#"{"name":"look\u202Ealike"}"#,
    ] {
        let error = reviewable_input(input).unwrap_err();
        assert_eq!(error, REVIEW_ERROR);
        assert!(!error.contains("fixture"));
    }
    assert!(reviewable_input(&format!("{{\"text\":\"{}\"}}", "x".repeat(REVIEW_LIMIT))).is_err());
}

#[tokio::test]
async fn cr130_one_shot_approval_settles_every_path() {
    for (decision, stop, expected_status) in [
        (Some("allowOnce"), false, "allowed"),
        (Some("deny"), false, "denied"),
        (Some("allowOnce"), true, "cancelled"),
        (None, false, "expired"),
    ] {
        let (stop_tx, stop_rx) = watch::channel(false);
        let events: Arc<Mutex<Vec<Value>>> = Arc::default();
        let captured = events.clone();
        let stop_sender = stop_tx.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(raw) = body {
                let event: Value = serde_json::from_str(&raw).unwrap();
                if event["type"] == "approvalRequest" {
                    assert_eq!(event["toolName"], "open_panel");
                    assert_eq!(event["inputJson"], "{}");
                    assert_eq!(event["sessionId"], "approval-session");
                    assert_eq!(event["turnId"], "approval-turn");
                    assert_eq!(event["toolId"], "approval-tool");
                    assert!(event["expiresAt"].as_i64().unwrap() > 0);
                    let id = event["requestId"].as_str().unwrap();
                    assert!(id.starts_with(APPROVAL_PREFIX));
                    assert!(answer("approval-session", id, "allowAlways").is_err());
                    assert!(answer("other-session", id, "allowOnce").is_err());
                    if let Some(decision) = decision {
                        answer("approval-session", id, decision).unwrap();
                    }
                    if stop {
                        stop_sender.send(true).unwrap();
                    }
                }
                captured.lock().unwrap().push(event);
            }
            Ok(())
        });
        let result = approve_with_timeout(
            &channel,
            &stop_rx,
            "approval-session",
            "approval-turn",
            "approval-tool",
            "open_panel",
            "{}",
            Duration::from_millis(20),
        )
        .await;
        assert_eq!(result.is_ok(), expected_status == "allowed");
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1]["type"], "approvalSettled");
        assert_eq!(events[1]["status"], expected_status);
        assert_eq!(events[1]["requestId"], events[0]["requestId"]);
        assert_eq!(events[1]["sessionId"], events[0]["sessionId"]);
        assert_eq!(events[1]["turnId"], events[0]["turnId"]);
        assert_eq!(events[1]["toolId"], events[0]["toolId"]);
        assert!(answer(
            "approval-session",
            events[0]["requestId"].as_str().unwrap(),
            "allowOnce"
        )
        .is_err());
    }
}

#[tokio::test]
async fn cr141_approval_rejects_missing_identity_and_unreviewable_input_before_sending() {
    let (_stop, abort) = watch::channel(false);
    let channel = Channel::new(|_| panic!("invalid request must not reach UI"));
    for (session, turn, tool, input) in [
        ("", "turn", "tool", "{}"),
        ("session", "", "tool", "{}"),
        ("session", "turn", "", "{}"),
        ("session", "turn", "tool", r#"{"password":"fixture"}"#),
    ] {
        assert!(approve_with_timeout(
            &channel,
            &abort,
            session,
            turn,
            tool,
            "open_panel",
            input,
            Duration::from_millis(1)
        )
        .await
        .is_err());
    }
}

#[tokio::test]
async fn cr141_approval_cancellation_is_not_a_user_denial() {
    let (stop, abort) = watch::channel(false);
    let captured: Arc<Mutex<Vec<Value>>> = Arc::default();
    let events = captured.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(raw) = body {
            let event: Value = serde_json::from_str(&raw).unwrap();
            if event["type"] == "approvalRequest" {
                stop.send(true).unwrap();
            }
            events.lock().unwrap().push(event);
        }
        Ok(())
    });
    let error = approve_with_timeout(
        &channel,
        &abort,
        "s",
        "t",
        "call",
        "open_panel",
        "{}",
        Duration::from_secs(1),
    )
    .await
    .unwrap_err();
    assert!(error.contains("停止") && !error.contains("拒绝"));
    assert_eq!(captured.lock().unwrap()[1]["status"], "cancelled");
}

#[tokio::test]
async fn cr141_parallel_approvals_keep_each_session_and_decision() {
    let (_stop_a, abort_a) = watch::channel(false);
    let (_stop_b, abort_b) = watch::channel(false);
    let captured: Arc<Mutex<Vec<Value>>> = Arc::default();
    let events = captured.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(raw) = body {
            let event: Value = serde_json::from_str(&raw).unwrap();
            let is_request = event["type"] == "approvalRequest";
            let mut events = events.lock().unwrap();
            events.push(event);
            let requests = events
                .iter()
                .filter(|item| item["type"] == "approvalRequest")
                .collect::<Vec<_>>();
            if is_request && requests.len() == 2 {
                for item in requests {
                    let session = item["sessionId"].as_str().unwrap();
                    let id = item["requestId"].as_str().unwrap();
                    let wrong_session = if session == "session-a" {
                        "session-b"
                    } else {
                        "session-a"
                    };
                    assert!(answer(wrong_session, id, "allowOnce").is_err());
                    answer(
                        session,
                        id,
                        if session == "session-a" {
                            "allowOnce"
                        } else {
                            "deny"
                        },
                    )
                    .unwrap();
                }
            }
        }
        Ok(())
    });
    let (first, second) = tokio::join!(
        approve_with_timeout(
            &channel,
            &abort_a,
            "session-a",
            "turn-a",
            "call-a",
            "open_panel",
            "{}",
            Duration::from_secs(1)
        ),
        approve_with_timeout(
            &channel,
            &abort_b,
            "session-b",
            "turn-b",
            "call-b",
            "open_panel",
            "{}",
            Duration::from_secs(1)
        ),
    );
    assert!(first.is_ok());
    assert!(second.unwrap_err().contains("用户已拒绝"));
    let events = captured.lock().unwrap();
    let settled = events
        .iter()
        .filter(|item| item["type"] == "approvalSettled")
        .collect::<Vec<_>>();
    assert_eq!(settled.len(), 2);
    assert!(settled
        .iter()
        .any(|item| item["sessionId"] == "session-a" && item["status"] == "allowed"));
    assert!(settled
        .iter()
        .any(|item| item["sessionId"] == "session-b" && item["status"] == "denied"));
}

#[tokio::test]
async fn cr141_lost_control_channel_is_unavailable_instead_of_user_denial() {
    let (stop, abort) = watch::channel(false);
    drop(stop);
    let captured: Arc<Mutex<Vec<Value>>> = Arc::default();
    let events = captured.clone();
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(raw) = body {
            events
                .lock()
                .unwrap()
                .push(serde_json::from_str(&raw).unwrap());
        }
        Ok(())
    });
    let error = approve_with_timeout(
        &channel,
        &abort,
        "session",
        "turn",
        "call",
        "open_panel",
        "{}",
        Duration::from_secs(1),
    )
    .await
    .unwrap_err();
    assert!(error.contains("通道已失效") && !error.contains("拒绝"));
    assert_eq!(captured.lock().unwrap()[1]["status"], "unavailable");
}
