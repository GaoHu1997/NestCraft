use super::*;
use std::sync::Arc;
use tauri::ipc::InvokeResponseBody;

#[test]
fn cr130_catalog_and_dispatch_use_the_same_policy() {
    let names = ["fs_read", "context_status", "list_subagents", "compress_context", "open_panel",
        "knowledge_write", "web_fetch", "subagent", "wait_subagent", "stop_subagent", "send_message", "mcp__untrusted__read"];
    for policy in [Policy::Readonly, Policy::Limited, Policy::Full, Policy::Legacy] {
        let mut defs: Vec<_> = names.iter().map(|name| PlatformTool {
            name: (*name).into(), description: String::new(), schema: json!({"type":"object"}),
        }).collect();
        policy.filter(&mut defs);
        let expected: &[&str] = if policy == Policy::Readonly { &names[..3] } else { &names };
        assert_eq!(defs.iter().map(|tool| tool.name.as_str()).collect::<Vec<_>>(), expected);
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
    })).unwrap();
    assert_eq!(Policy::from_session(&session, None), Ok(Policy::Legacy));
    session.permission_mode = Some("full".into());
    assert_eq!(Policy::from_session(&session, Some("readonly")), Ok(Policy::Legacy));
    for (value, policy) in [("readonly", Policy::Readonly), ("limited", Policy::Limited), ("full", Policy::Full)] {
        session.permission_mode = Some(format!("platform:{value}"));
        assert_eq!(Policy::from_session(&session, Some(value)), Ok(policy));
        assert_eq!(Policy::from_session(&session, None), Ok(policy));
        assert!(Policy::from_session(&session, Some("agent")).is_err());
    }
    session.permission_mode = Some("platform:invalid".into());
    assert!(Policy::from_session(&session, None).is_err());
    session.session_role = "executor".into();
    assert_eq!(Policy::from_session(&session, None), Ok(Policy::Legacy));
    session.runner = "cli".into();
    assert!(Policy::from_session(&session, None).is_err());
}

#[test]
fn cr130_approval_requires_complete_clean_json() {
    assert!(reviewable_input(r#"{"path":"docs/readme.md","count":2}"#).is_ok());
    for input in ["", "null", "[]", "{", r#"{"nested":{"password":"fixture"}}"#,
        r#"{"command":"Bearer fixture-secret"}"#, r#"{"url":"https://fixture:fake@example.invalid"}"#,
        r#"{"name":"look\u202Ealike"}"#] {
        let error = reviewable_input(input).unwrap_err();
        assert_eq!(error, REVIEW_ERROR);
        assert!(!error.contains("fixture"));
    }
    assert!(reviewable_input(&format!("{{\"text\":\"{}\"}}", "x".repeat(REVIEW_LIMIT))).is_err());
}

#[tokio::test]
async fn cr130_one_shot_approval_settles_every_path() {
    for (decision, stop, expected_status) in [
        (Some("allowOnce"), false, "allowed"), (Some("deny"), false, "denied"),
        (Some("allowOnce"), true, "ended"), (None, false, "ended"),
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
                    let id = event["requestId"].as_str().unwrap();
                    assert!(id.starts_with(APPROVAL_PREFIX));
                    assert!(answer(id, "allowAlways").is_err());
                    if let Some(decision) = decision {
                        super::super::super::chat::chat_approve_tool(String::new(), id.to_string(), decision.to_string()).unwrap();
                    }
                    if stop { stop_sender.send(true).unwrap(); }
                }
                captured.lock().unwrap().push(event);
            }
            Ok(())
        });
        let result = approve_with_timeout(&channel, &stop_rx, "open_panel", "{}", Duration::from_millis(20)).await;
        assert_eq!(result.is_ok(), expected_status == "allowed");
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1]["type"], "approvalSettled");
        assert_eq!(events[1]["status"], expected_status);
        assert_eq!(events[1]["requestId"], events[0]["requestId"]);
        assert!(answer(events[0]["requestId"].as_str().unwrap(), "allowOnce").is_err());
    }
}
