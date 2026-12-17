use super::*;
use serde_json::json;

#[test]
fn bug041_generation_steps_pair_once_and_ignore_unidentified_boundaries() {
    let mut out = StreamOutcome::default();
    assert!(claude_generation_events("message_start", &json!({"message":{}}), &mut out).is_none());
    let start = json!({"message":{"id":"model-1"}});
    assert_eq!(
        claude_generation_events("message_start", &start, &mut out).unwrap()["phase"],
        "start"
    );
    assert!(claude_generation_events("message_start", &start, &mut out).is_none());
    assert_eq!(
        claude_generation_events("message_stop", &json!({}), &mut out).unwrap()["phase"],
        "end"
    );
    assert_eq!(out.cli_closed_steps.len(), 1);
    assert!(claude_generation_events("message_stop", &json!({}), &mut out).is_none());
    assert!(claude_generation_events("message_start", &start, &mut out).is_none());
    assert_eq!(out.cli_closed_steps.len(), 1);
}

#[test]
fn bug041_only_main_claude_generation_contributes_boundaries() {
    let sent = std::sync::Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
    let observed = sent.clone();
    let channel = tauri::ipc::Channel::new(move |body| {
        if let tauri::ipc::InvokeResponseBody::Json(raw) = body {
            observed
                .lock()
                .unwrap()
                .push(serde_json::from_str(&raw).unwrap());
        }
        Ok(())
    });
    let mut out = StreamOutcome::default();
    for frame in [
        json!({"type":"stream_event","parent_tool_use_id":"child","event":{"type":"message_start","message":{"id":"sub-message"}}}),
        json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"main-message"}}}),
        json!({"type":"stream_event","event":{"type":"message_stop"}}),
    ] {
        parse_cli_line(&frame, "claude", &mut out, &channel);
    }
    let events = sent.lock().unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|event| event["type"] == "generationStep")
            .count(),
        2
    );
    assert!(events.iter().all(|event| event["id"] != "sub-message"));
    assert_eq!(out.cli_closed_steps.len(), 1);
}
