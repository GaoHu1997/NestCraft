use super::*;
fn fixture() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));").unwrap();
    conn
}
fn request(id: &str) -> Value {
    json!({"type":"approvalRequest","sessionId":"s","turnId":"t","toolId":"tool","requestId":id,"agentId":"a","generation":2,"toolName":"run_terminal_command","inputJson":"{\"command\":\"Get-Random\"}","toolTitle":"生成随机数","agentTask":"检查"})
}
fn settled(id: &str, status: &str) -> Value {
    let mut v = request(id);
    v["type"] = json!("approvalSettled");
    v["status"] = json!(status);
    v
}
#[test]
fn history_keeps_parameters_and_distinct_final_causes() {
    let conn = fixture();
    for status in [
        "allowed",
        "denied",
        "expired",
        "cancelled",
        "unavailable",
        "channel_error",
    ] {
        record(&conn, "s", "t", &request(status), 1).unwrap();
        record(&conn, "s", "t", &settled(status, status), 2).unwrap();
    }
    let rows = messages(&conn, "s", None).unwrap();
    assert_eq!(rows.len(), 6);
    for row in rows {
        let m: Value = serde_json::from_str(row.meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(m["approvalId"], m["approvalStatus"]);
        assert!(m["input"].as_str().unwrap().contains("Get-Random"));
    }
}
#[test]
fn stale_and_cross_run_events_never_reopen_another_request() {
    let conn = fixture();
    record(&conn, "s", "t", &request("one"), 1).unwrap();
    record(&conn, "s", "t", &settled("one", "denied"), 2).unwrap();
    record(&conn, "s", "t", &request("one"), 3).unwrap();
    record(&conn, "s", "t", &settled("one", "allowed"), 4).unwrap();
    assert!(record(&conn, "other", "t", &request("one"), 5).is_err());
    let mut changed = settled("one", "allowed");
    changed["generation"] = json!(3);
    record(&conn, "s", "t", &changed, 6).unwrap();
    let rows = messages(&conn, "s", Some("t")).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].meta_json.as_ref().unwrap().contains("denied"));
}
#[test]
fn reopened_pending_record_has_no_live_actions_after_host_turn_disappears() {
    let conn = fixture();
    record(&conn, "s", "t", &request("one"), 1).unwrap();
    assert!(messages(&conn, "s", Some("t")).unwrap()[0]
        .meta_json
        .as_ref()
        .unwrap()
        .contains("pending"));
    assert!(messages(&conn, "s", None).unwrap()[0]
        .meta_json
        .as_ref()
        .unwrap()
        .contains("unavailable"));
    assert!(messages(&conn, "other", Some("t")).unwrap().is_empty());
    forget(&conn, "s").unwrap();
    assert!(messages(&conn, "s", None).unwrap().is_empty());
}

#[test]
fn decision_requires_matching_active_request_and_tool() {
    let conn = fixture();
    record(&conn, "s", "t", &request("one"), 1).unwrap();
    assert!(require_pending(&conn, "s", "t", "tool", "one").is_ok());
    assert!(require_pending_request(&conn, "s", "t", "one").is_ok());
    assert!(require_pending(&conn, "s", "t", "other-tool", "one").is_err());
    assert!(require_pending_request(&conn, "s", "old-turn", "one").is_err());
    assert!(require_pending_request(&conn, "other-sid", "t", "one").is_err());
    record(&conn, "s", "t", &settled("one", "cancelled"), 2).unwrap();
    assert!(require_pending_request(&conn, "s", "t", "one").is_err());
    let mut server = request("server");
    server["source"] = json!("server");
    record(&conn, "s", "t", &server, 3).unwrap();
    assert!(require_pending_request(&conn, "s", "t", "server").is_err());
}

#[test]
fn cr141_server_receipt_keeps_execution_and_cancellation_facts_after_reopen() {
    let conn = fixture();
    for dispatched in [false, true] {
        let id = if dispatched {
            "dispatched"
        } else {
            "not-dispatched"
        };
        let mut pending = request(id);
        pending["source"] = json!("server");
        record(&conn, "s", "t", &pending, 1).unwrap();
        let mut event = settled(id, if dispatched { "ended" } else { "cancelled" });
        event["source"] = json!("server");
        event["serverStatus"] = json!(if dispatched { "executing" } else { "cancelled" });
        event["executed"] = if dispatched {
            Value::Null
        } else {
            json!(false)
        };
        event["cancelReason"] = json!("cli-connection-lost");
        record(&conn, "s", "t", &event, 2).unwrap();
    }
    let rows = messages(&conn, "s", None).unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let meta: Value = serde_json::from_str(row.meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta["approvalSource"], "server");
        assert_eq!(meta["approvalCancelReason"], "cli-connection-lost");
        if meta["approvalId"] == "dispatched" {
            assert_eq!(meta["approvalServerStatus"], "executing");
            assert_eq!(meta["approvalExecuted"], Value::Null);
        } else {
            assert_eq!(meta["approvalServerStatus"], "cancelled");
            assert_eq!(meta["approvalExecuted"], false);
        }
    }
}

#[test]
fn cr141_receipt_ignores_non_server_and_invalid_execution_facts() {
    let conn = fixture();
    for is_server in [false, true] {
        let id = if is_server { "invalid" } else { "grok" };
        let mut pending = request(id);
        if is_server {
            pending["source"] = json!("server");
        }
        record(&conn, "s", "t", &pending, 1).unwrap();
        let mut event = settled(id, "ended");
        event["source"] = json!("server");
        event["serverStatus"] = json!(if is_server { "made-up" } else { "executing" });
        event["executed"] = if is_server {
            json!("false")
        } else {
            Value::Null
        };
        event["cancelReason"] = json!(if is_server {
            "model-approved"
        } else {
            "cli-connection-lost"
        });
        record(&conn, "s", "t", &event, 2).unwrap();
    }
    for row in messages(&conn, "s", None).unwrap() {
        let meta: Value = serde_json::from_str(row.meta_json.as_deref().unwrap()).unwrap();
        for field in [
            "approvalServerStatus",
            "approvalExecuted",
            "approvalCancelReason",
        ] {
            assert!(meta.get(field).is_none());
        }
    }
}
