//! CR-141 的宿主轮次到真实 Grok ACP 夹具回归。
use super::{approval_history, chat_approve_tool, db, lifecycle, reserve_turn};
use crate::commands::{ai_tools::ToolContext, subagent::*};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::watch;

include!("../../tests/fixtures/cr115_lifecycle_support.rs");

#[tokio::test]
async fn cr141_grok_approval_is_visible_in_the_parent_and_scoped_to_one_request() {
    let fixture = Fixture::new();
    let other_session = format!("{}-other", fixture.session);
    db::conn().unwrap().as_ref().unwrap().execute(
        "INSERT INTO session(id,projectId,runner,createdAt,updatedAt) VALUES(?1,'test','platform',1,1)",
        [&other_session],
    ).unwrap();
    let (other_running, _other_abort) = reserve_turn(&other_session).unwrap();

    for (decision, status) in [
        ("allowOnce", "completed"),
        ("deny", "failed"),
        ("stop", "stopped"),
    ] {
        fixture.events.lock().unwrap().clear();
        let (mut running, abort) = reserve_turn(&fixture.session).unwrap();
        let turn = crate::models::new_id("cr141-user");
        {
            let guard = db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            conn.execute(
                "INSERT INTO message(id,sessionId,role,content,createdAt) VALUES(?1,?2,'user','隔离审批任务',1)",
                [&turn, &fixture.session],
            ).unwrap();
            lifecycle::accept(
                conn,
                &fixture.session,
                &turn,
                "fixture",
                lifecycle::owner_epoch(),
            )
            .unwrap();
        }
        running.bind_platform_user(&turn);

        let session = fixture.session.clone();
        let original_turn = turn.clone();
        let sink = fixture.channel.clone();
        let recorded_channel = Channel::<Value>::new(move |body| {
            let InvokeResponseBody::Json(text) = body else {
                panic!("JSON 事件预期")
            };
            let event: Value = serde_json::from_str(&text).unwrap();
            if matches!(
                event["type"].as_str(),
                Some("approvalRequest" | "approvalSettled")
            ) {
                let guard = db::conn().unwrap();
                approval_history::record(
                    guard.as_ref().unwrap(),
                    &session,
                    &original_turn,
                    &event,
                    crate::models::now_ms(),
                )
                .unwrap();
            }
            sink.send(event)
        });
        let parent = {
            let guard = db::conn().unwrap();
            crate::commands::platform_agent::ParentPermissionSnapshot::capture(
                guard.as_ref().unwrap(),
                &fixture.session,
                None,
            )
            .unwrap()
        };
        let agent = spawn_cli_subagent_for_turn(
            &fixture.ctx,
            &fixture.session,
            &turn,
            Some("dispatch-call"),
            &json!({"cli":"grok","task":"status=approval\nlabel=approval"}),
            &recorded_channel,
            &abort,
            None,
            &parent,
        )
        .unwrap();
        let request = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(event) = fixture
                    .events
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
        .expect("父会话收到审批请求");
        let id = request["requestId"].as_str().unwrap().to_owned();
        let tool = request["toolId"].as_str().unwrap().to_owned();
        assert!(request["agentTask"].is_string());
        assert!(request["inputJson"]
            .as_str()
            .unwrap()
            .contains("diagnostic"));
        assert_eq!(request["sessionId"], fixture.session);
        assert_eq!(request["turnId"], turn);
        assert_eq!(request["agentId"], agent.id);
        assert_eq!(request["generation"], 1);
        assert_eq!(tool, "fixture-tool");

        let answer = |session: &str, turn: &str, tool: &str, decision: &str| {
            chat_approve_tool(
                session.into(),
                id.clone(),
                decision.into(),
                Some(turn.into()),
                Some(tool.into()),
            )
        };
        assert!(answer(&other_session, other_running.turn_id(), &tool, "allowOnce").is_err());
        assert!(answer(&fixture.session, "wrong-turn", &tool, "allowOnce").is_err());
        assert!(answer(&fixture.session, &turn, "wrong-tool", "allowOnce").is_err());
        assert!(answer(&fixture.session, &turn, &tool, "allowAlways").is_err());
        if decision == "stop" {
            stop_subagent(&fixture.session, &agent.id).unwrap();
        } else {
            answer(&fixture.session, &turn, &tool, decision).unwrap();
        }

        let rows = fixture.done(&abort).await;
        let row = rows.iter().find(|row| row.id == agent.id).unwrap();
        assert_eq!(row.status, status, "{}", row.output);
        let expected = match decision {
            "deny" => "denied",
            "stop" => "cancelled",
            _ => "allowed",
        };
        let events = fixture.events.lock().unwrap();
        assert!(events.iter().any(|event| event["type"] == "approvalSettled"
            && event["sessionId"] == fixture.session
            && event["turnId"] == turn
            && event["toolId"] == tool
            && event["requestId"] == id
            && event["status"] == expected));
        if decision == "deny" {
            assert!(row.output.contains("已拒绝 Grok"));
        }
        assert_no_stderr(&rows, &events);
        assert!(answer(&fixture.session, &turn, &tool, "allowOnce").is_err());
    }
}
