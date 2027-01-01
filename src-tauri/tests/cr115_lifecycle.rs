// 隔离数据库与可复现 CLI 子进程，覆盖产品执行器；同一测试源可由独立target或库测试复用。
use agent_workbench_lib::{
    commands::{ai_tools::ToolContext, subagent::*},
    db,
};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::watch;
include!("fixtures/cr115_lifecycle_support.rs");

#[tokio::test]
async fn story129_failure_diagnostic_keeps_exit_and_never_persists_stderr() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let agent = f.spawn("claude", "status=startup-exit", &abort);
    let rows = f.done(&abort).await;
    assert_eq!(rows[0].status, "failed");
    assert_no_stderr(&rows, &f.events.lock().unwrap());
    let files: Vec<_> = std::fs::read_dir(f.root.join("logs/subagents"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1);
    let text = std::fs::read_to_string(&files[0]).unwrap();
    assert!(text.len() < 2048);
    for private in [
        "PRIVATE_STDERR",
        "CR115_TEST_SECRET_NEVER_RETURN",
        "私有正文",
        "--private-example",
    ] {
        assert!(!text.contains(private), "不允许原始stderr落盘");
    }
    let record: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(record["parentSessionId"], f.session);
    assert_eq!(record["agentId"], agent.id);
    assert_eq!(record["generation"], 1);
    assert_eq!(record["exitCode"], 7);
    assert_eq!(record["stderrCategory"], "invalid_cli_arguments");
    assert_eq!(record["stderrTruncated"], true);
    assert_eq!(record["stderrComplete"], true);
    assert_eq!(record["nativeSessionObserved"], false);
    assert_eq!(record["completedFrame"], false);
    assert!(record["stderrBytes"].as_u64().unwrap() > 16 * 1024);
}

#[tokio::test]
async fn story129_exit_before_reading_stdin_still_produces_diagnostic() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("INSERT INTO model(id,providerId,modelId,displayName,createdAt) VALUES('early','cr115-provider','cr115-early-exit','early',1)", []).unwrap();
    }
    let task = "大".repeat(15_000);
    let agent = spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"claude","model":"cr115-early-exit","task":task}),
        &f.channel,
        &abort,
        None,
    )
    .unwrap();
    let rows = f.done(&abort).await;
    assert_eq!(rows[0].status, "failed");
    let files: Vec<_> = std::fs::read_dir(f.root.join("logs/subagents"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1);
    let text = std::fs::read_to_string(&files[0]).unwrap();
    assert!(!text.contains("PRIVATE_STDERR"));
    assert!(!text.contains("CR115_TEST_SECRET_NEVER_RETURN"));
    let record: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(record["agentId"], agent.id);
    assert_eq!(record["exitCode"], 9);
    assert_eq!(record["stderrCategory"], "invalid_cli_arguments");
    assert_eq!(record["nativeSessionObserved"], false);
    assert_eq!(record["stderrComplete"], true);
}

#[tokio::test]
async fn subagent_protocol_accepts_large_events_without_losing_completion() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let agents: Vec<_> = ["claude", "codex", "grok"]
        .into_iter()
        .map(|cli| f.spawn(cli, "status=wide\nlabel=large-event-ok", &abort))
        .collect();
    let rows = f.done(&abort).await;
    for cli in ["claude", "codex", "grok"] {
        let row = rows.iter().find(|row| row.cli == cli).unwrap();
        assert_eq!(row.status, "completed", "{}: {}", cli, row.output);
        assert!(row.output.contains("label=large-event-ok"));
        assert!(row.output.chars().count() <= 20_010);
    }
    let events = f.events.lock().unwrap();
    for agent in &agents {
        let run: Vec<_> = events
            .iter()
            .filter(|event| event["id"] == agent.id)
            .collect();
        assert!(!run.is_empty());
        assert!(run.iter().all(|event| {
            event
                .get("content")
                .and_then(Value::as_str)
                .map_or(true, |text| text.chars().count() <= 20_010)
                && event
                    .get("toolInput")
                    .and_then(Value::as_str)
                    .map_or(true, |text| text.chars().count() <= 800)
        }));
    }
    assert!(!serde_json::to_string(&*events)
        .unwrap()
        .contains(&"x".repeat(801)));
}

#[tokio::test]
async fn story129_permissions_reach_cli_without_implicit_elevation() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute(
            "UPDATE session SET permissionMode='platform:full' WHERE id=?1",
            [&f.session],
        )
        .unwrap();
        conn.execute("INSERT OR REPLACE INTO setting_default(scope,key,value,updatedAt) VALUES('global','cli.preferences.claude',?1,1)",
            [json!({"permission":"auto"}).to_string()]).unwrap();
    }
    let inherited = f.spawn("claude", "label=inherited", &abort);
    let explicit = spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"claude","task":"label=explicit","permission":"default"}),
        &f.channel,
        &abort,
        None,
    )
    .unwrap();
    assert!(spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"claude","task":"label=denied","permission":"full"}),
        &f.channel,
        &abort,
        None
    )
    .is_err());
    let rows = f.done(&abort).await;
    assert_eq!(rows.len(), 2);
    for row in &rows {
        assert_eq!(row.status, "completed", "{}", row.output);
        let expected = if row.id == inherited.id {
            "--permission-mode auto"
        } else {
            assert_eq!(row.id, explicit.id);
            "--permission-mode default"
        };
        assert!(row.output.contains(expected), "{}", row.output);
    }
    assert!(
        !f.root.join("logs/subagents").exists(),
        "成功不能产生失败诊断"
    );
}

#[tokio::test]
async fn cr115_parallel_cli_processes_and_native_resume() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let start = Instant::now();
    let mut agents = Vec::new();
    for cli in ["claude", "codex", "grok"] {
        agents.push(f.spawn(cli, &format!("delay=600\nlabel={cli}"), &abort));
    }
    assert!(
        start.elapsed() < Duration::from_millis(500),
        "派发必须在任务完成前返回"
    );
    let pending = wait_subagents(&f.session, None, Some(Duration::from_millis(50)), &abort).await;
    assert_eq!(
        pending.iter().filter(|r| r.status == "running").count(),
        3,
        "wait 超时不得取消"
    );
    let rows = f.done(&abort).await;
    assert!(
        start.elapsed() < Duration::from_millis(1700),
        "三个任务应重叠执行"
    );
    for row in &rows {
        assert_eq!(row.status, "completed");
        assert!(row.output.contains(&format!("label={}", row.cli)));
        assert!(row
            .output
            .contains(f.root.to_string_lossy().trim_start_matches(r"\\?\")));
    }
    for agent in &agents {
        let result = send_subagent_message(
            &f.ctx,
            &f.session,
            &agent.id,
            "label=resumed",
            &f.channel,
            &abort,
            None,
        );
        if agent.cli == "grok" {
            assert!(result.err().unwrap().contains("不支持续接"));
        } else {
            assert_eq!(result.unwrap().1, "resumed");
        }
    }
    let rows = f.done(&abort).await;
    for row in rows.iter().filter(|r| r.cli != "grok") {
        assert_eq!(row.generation, 2);
        assert_eq!(row.status, "completed");
        assert!(row.output.contains(&format!("resume=fixture-{}", row.cli)));
    }
    let notices = pending_notifications(&f.session);
    assert_eq!(notices.len(), 5, "三次首发和两次续接独立回传");
    acknowledge_notifications(&f.session, &[notification_key(&notices[0])]);
    assert_eq!(pending_notifications(&f.session).len(), 4);
    assert_no_stderr(&rows, &f.events.lock().unwrap());
    assert!(f
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|v| v["kind"] == "tool_use"));
    assert!(f
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|v| v["kind"] == "tool_result"));
}
#[tokio::test]
async fn cr115_queued_continuations_keep_each_result_and_ack_generation() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let agent = f.spawn("codex", "delay=200\nlabel=first", &abort);
    assert_eq!(
        send_subagent_message(
            &f.ctx,
            &f.session,
            &agent.id,
            "delay=80\nlabel=second",
            &f.channel,
            &abort,
            None
        )
        .unwrap()
        .1,
        "queued"
    );
    f.done(&abort).await;
    let notices = pending_notifications(&f.session);
    assert_eq!(notices.len(), 2);
    assert!(notices[0].output.contains("label=first"));
    assert!(notices[1].output.contains("label=second"));
    acknowledge_notifications(&f.session, &[notification_key(&notices[0])]);
    let remaining = pending_notifications(&f.session);
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].generation, 2);
}

#[tokio::test]
async fn cr122_task_identity_and_sequence_survive_queued_and_manual_resume() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let agent = spawn_cli_subagent_for_tool(
        &f.ctx,
        &f.session,
        Some("call-cr122"),
        &json!({"cli":"codex","taskName":"检查执行代次","task":"delay=150\nlabel=first"}),
        &f.channel,
        &abort,
        None,
    )
    .unwrap();
    assert_eq!(agent.task, "检查执行代次");
    assert_eq!(
        send_subagent_message(
            &f.ctx,
            &f.session,
            &agent.id,
            "label=queued",
            &f.channel,
            &abort,
            None
        )
        .unwrap()
        .1,
        "queued"
    );
    f.done(&abort).await;
    assert_eq!(
        send_subagent_message(
            &f.ctx,
            &f.session,
            &agent.id,
            "label=manual",
            &f.channel,
            &abort,
            None
        )
        .unwrap()
        .1,
        "resumed"
    );
    let rows = f.done(&abort).await;
    assert_eq!(rows[0].generation, 3);
    assert_eq!(rows[0].status, "completed");
    let events = f.events.lock().unwrap();
    let mut ids = std::collections::HashSet::new();
    for generation in 1..=3 {
        let run: Vec<_> = events
            .iter()
            .filter(|event| event["id"] == agent.id && event["generation"] == generation)
            .collect();
        assert!(!run.is_empty(), "每代都必须产生事件");
        let mut runtime_sequence = 0u64;
        for event in &run {
            assert_eq!(event["parentToolCallId"], "call-cr122");
            assert_eq!(event["taskName"], "检查执行代次");
            if event["eventId"].as_str().unwrap().ends_with(":created") {
                assert_eq!(generation, 1, "新派发的创建事件只属于首代");
                assert_eq!(event["sequence"], 0);
                assert_eq!(event["status"], "dispatching");
                assert_eq!(event["requestedCli"], "codex");
                assert_eq!(event["processStarted"], false);
                assert!(event["actualCli"].is_null());
            } else {
                runtime_sequence += 1;
                assert_eq!(event["sequence"], runtime_sequence);
            }
            assert!(ids.insert(event["eventId"].as_str().unwrap().to_string()));
        }
        let use_event = run
            .iter()
            .find(|event| event["kind"] == "tool_use")
            .unwrap();
        let result = run
            .iter()
            .find(|event| event["kind"] == "tool_result")
            .unwrap();
        assert_eq!(use_event["toolCallId"], result["toolCallId"]);
        assert_eq!(result["exitCode"], 0);
        assert_eq!(run.last().unwrap()["status"], "done");
    }
}

#[tokio::test]
async fn cr122_queued_generation_remains_cancellable_by_parent() {
    let f = Fixture::new();
    let (tx, abort) = watch::channel(false);
    let agent = f.spawn("codex", "delay=100\nlabel=first", &abort);
    send_subagent_message(
        &f.ctx,
        &f.session,
        &agent.id,
        "delay=10000\nlabel=queued",
        &f.channel,
        &abort,
        None,
    )
    .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !f
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|event| event["id"] == agent.id && event["generation"] == 2)
    {
        assert!(Instant::now() < deadline, "第二代未开始");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tx.send(true).unwrap();
    let (_wait_tx, wait_rx) = watch::channel(false);
    let rows = f.done(&wait_rx).await;
    assert_eq!(rows[0].generation, 2);
    assert_eq!(rows[0].status, "stopped");
}

#[tokio::test]
async fn cr122_valid_task_slot_is_tried_before_invalid_parent_route_fallback() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    {
        let guard = db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute("UPDATE session SET providerId='__route_groups__',modelId='route-missing::openai' WHERE id=?1",[&f.session]).unwrap();
        let pref = json!({"route":{"slots":[{"model":"cr115-provider/cr115-model","effort":"medium","types":["代码审查"]}],"fallback":{"model":"","effort":"medium"}}});
        conn.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','cli.preferences.claude',?1,1)",[pref.to_string()]).unwrap();
    }
    let agent = f.spawn("claude", "代码审查\nlabel=valid-task-slot", &abort);
    let rows = f.done(&abort).await;
    assert_eq!(rows[0].id, agent.id);
    assert_eq!(rows[0].status, "completed", "{}", rows[0].output);
    assert!(rows[0].output.contains("injectedModel=cr115-model"));
}
#[tokio::test]
async fn cr115_single_stop_parent_abort_and_process_tree_cleanup() {
    let f = Fixture::new();
    let (tx, abort) = watch::channel(false);
    let marker = f.root.join("orphan-marker.txt");
    let a = f.spawn(
        "codex",
        &format!(
            "delay=10000\nchildMarker={}\nlabel=cancelled",
            marker.display()
        ),
        &abort,
    );
    let b = f.spawn("claude", "delay=450\nlabel=unaffected", &abort);
    send_subagent_message(
        &f.ctx,
        &f.session,
        &a.id,
        "label=must-not-execute",
        &f.channel,
        &abort,
        None,
    )
    .unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(stop_subagent(&f.session, &a.id).unwrap().status, "running");
    let rows = f.done(&abort).await;
    assert_eq!(
        rows.iter().find(|r| r.id == a.id).unwrap().status,
        "stopped"
    );
    assert_eq!(
        rows.iter().find(|r| r.id == b.id).unwrap().status,
        "completed"
    );
    assert!(rows.iter().all(|r| !r.output.contains("must-not-execute")));
    f.spawn("codex", "delay=10000\nlabel=parent-abort", &abort);
    f.spawn("claude", "delay=10000\nlabel=parent-abort", &abort);
    tokio::time::sleep(Duration::from_millis(70)).await;
    tx.send(true).unwrap();
    let (_wait_tx, wait_rx) = watch::channel(false);
    let rows = f.done(&wait_rx).await;
    assert_eq!(rows.iter().filter(|r| r.status == "stopped").count(), 3);
    tokio::time::sleep(Duration::from_millis(1850)).await;
    assert!(!Path::new(&marker).exists(), "Windows 停止必须终止孙进程");
}
#[tokio::test]
async fn cr115_failures_validation_and_bounded_output() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    for cli in ["claude", "codex", "grok"] {
        f.spawn(cli, "status=error\nlabel=partial", &abort);
    }
    f.spawn("claude", "status=long", &abort);
    let rows = f.done(&abort).await;
    assert_eq!(rows.iter().filter(|r| r.status == "failed").count(), 3);
    assert!(rows.iter().all(|r| r.output.chars().count() <= 8000));
    assert_no_stderr(&rows, &f.events.lock().unwrap());
    for bad in [
        json!({"cli":"platform","task":"x"}),
        json!({"cli":"codex","task":" "}),
        json!({"cli":"codex","task":"x","cwd":"/"}),
    ] {
        assert!(spawn_cli_subagent(&f.ctx, &f.session, &bad, &f.channel, &abort, None).is_err());
    }
    {
        let c = db::conn().unwrap();
        c.as_ref()
            .unwrap()
            .execute("UPDATE cli_sdk SET enabled=0 WHERE id='codex'", [])
            .unwrap();
    }
    assert!(spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"codex","task":"x"}),
        &f.channel,
        &abort,
        None
    )
    .is_err());
}

#[tokio::test]
async fn bug035_legacy_timeout_and_wait_expiry_do_not_stop_cli() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    // 旧代码将 1 秒夹到 30 秒，夹具必须越过旧上限才能验证真实执行行为。
    let agent = spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"codex","task":"delay=31000\nlabel=finished-after-legacy-limit","timeoutSec":1}),
        &f.channel,
        &abort,
        None,
    )
    .unwrap();
    let target = [agent.id];
    let pending = wait_subagents(
        &f.session,
        Some(&target),
        Some(Duration::from_millis(100)),
        &abort,
    )
    .await;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].status, "running");

    let finished = wait_subagents(
        &f.session,
        Some(&target),
        Some(Duration::from_secs(45)),
        &abort,
    )
    .await;
    assert_eq!(finished.len(), 1);
    assert_eq!(finished[0].status, "completed", "{}", finished[0].output);
    assert_eq!(finished[0].generation, pending[0].generation);
    assert!(finished[0]
        .output
        .contains("label=finished-after-legacy-limit"));
}

#[tokio::test]
async fn cr115_preflight_rejections_and_resume_cannot_bypass_capacity() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let no_project = ToolContext {
        project_id: None,
        data_dir: f.root.clone(),
        execution_feature_id: None,
        session_id: Some(f.session.clone()),
    };
    assert!(spawn_cli_subagent(
        &no_project,
        &f.session,
        &json!({"cli":"codex","task":"x"}),
        &f.channel,
        &abort,
        None
    )
    .unwrap_err()
    .contains("绑定项目"));
    assert!(f.events.lock().unwrap().is_empty());
    let completed = f.spawn("codex", "label=for-resume", &abort);
    f.done(&abort).await;
    let mut agents = Vec::new();
    for _ in 0..MAX_RUNNING_SUBAGENTS {
        agents.push(f.spawn("codex", "delay=10000", &abort));
    }
    assert!(spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"codex","task":"x"}),
        &f.channel,
        &abort,
        None
    )
    .unwrap_err()
    .contains("上限"));
    assert!(send_subagent_message(
        &f.ctx,
        &f.session,
        &completed.id,
        "new",
        &f.channel,
        &abort,
        None
    )
    .unwrap_err()
    .contains("已达"));
    assert_eq!(
        list_subagents(&f.session)
            .iter()
            .filter(|row| row.status == "running")
            .count(),
        MAX_RUNNING_SUBAGENTS
    );
    for agent in agents {
        stop_subagent(&f.session, &agent.id).unwrap();
    }
    f.done(&abort).await;
}

#[tokio::test]
async fn cr115_platform_model_injection_rejects_defaults_and_keeps_resume_profile() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    let mut starts = Vec::new();
    for cli in ["claude", "codex", "grok"] {
        starts.push(f.spawn(cli, "label=injected", &abort));
    }
    let first = f.done(&abort).await;
    for row in &first {
        assert_eq!(row.status, "completed", "{}", row.output);
        assert!(row.output.contains("injectedModel=cr115-model"));
        assert!(row.output.contains("endpoint=https://cr115.invalid"));
        assert!(
            row.output.contains(&row.id),
            "每个子代理应有自己独立的原生线程目录"
        );
        assert!(!row.output.contains("CR115_TEST_SECRET_NEVER_RETURN"));
    }
    // 改父会话不改变已存在 agent 的模型、思考档位或线程目录。
    {
        let g = db::conn().unwrap();
        g.as_ref()
            .unwrap()
            .execute(
                "UPDATE session SET modelId='not-configured',effort='high' WHERE id=?1",
                [&f.session],
            )
            .unwrap();
    }
    for row in first.iter().filter(|r| r.cli != "grok") {
        send_subagent_message(
            &f.ctx,
            &f.session,
            &row.id,
            "label=resumed",
            &f.channel,
            &abort,
            None,
        )
        .unwrap();
    }
    let resumed = f.done(&abort).await;
    assert!(resumed
        .iter()
        .filter(|r| r.cli != "grok")
        .all(|r| r.status == "completed"
            && r.output.contains("injectedModel=cr115-model")
            && r.output.contains(&r.id)));
    let before = f.events.lock().unwrap().len();
    assert!(spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"codex","task":"x"}),
        &f.channel,
        &abort,
        None
    )
    .unwrap_err()
    .contains("不属于供应商"));
    assert_eq!(
        f.events.lock().unwrap().len(),
        before,
        "错误配置不创建成功事件或子进程"
    );
    {
        let g = db::conn().unwrap();
        g.as_ref()
            .unwrap()
            .execute(
                "UPDATE provider_endpoint SET enabled=0 WHERE protocol='anthropic'",
                [],
            )
            .unwrap();
    }
    assert!(spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"claude","model":"cr115-provider/cr115-model","task":"x"}),
        &f.channel,
        &abort,
        None
    )
    .unwrap_err()
    .contains("anthropic 端点"));
    {
        let g = db::conn().unwrap();
        g.as_ref()
            .unwrap()
            .execute(
                "UPDATE provider_key SET modelsJson='[\"another-model\"]' WHERE protocol='Chat'",
                [],
            )
            .unwrap();
    }
    assert!(spawn_cli_subagent(
        &f.ctx,
        &f.session,
        &json!({"cli":"codex","model":"cr115-model","task":"x"}),
        &f.channel,
        &abort,
        None
    )
    .unwrap_err()
    .contains("密钥模型范围不覆盖"));
}

#[tokio::test]
async fn cr115_uses_each_clis_configured_task_slot_and_fallback() {
    let f = Fixture::new();
    let (_tx, abort) = watch::channel(false);
    {
        let g = db::conn().unwrap();
        let conn = g.as_ref().unwrap();
        for (cli, model) in [
            ("claude", "anthropic-model"),
            ("codex", "responses-model"),
            ("grok", "chat-model"),
        ] {
            conn.execute("INSERT INTO model(id,providerId,modelId,displayName,createdAt) VALUES(?1,'cr115-provider',?1,?1,1)",[model]).unwrap();
            let pref = json!({"route":{"slots":[{"model":"cr115-provider/responses-model","effort":"high","types":["代码审查"]}],"fallback":{"model":format!("cr115-provider/{model}"),"effort":"low"}}});
            conn.execute(
                "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,1)",
                rusqlite::params![format!("cli.preferences.{cli}"), pref.to_string()],
            )
            .unwrap();
        }
    }
    let mut trials = Vec::new();
    for (cli, expected) in [
        ("claude", "anthropic-model"),
        ("codex", "responses-model"),
        ("grok", "chat-model"),
    ] {
        let row = f.spawn(cli, "label=fallback", &abort);
        trials.push((row.id, expected));
    }
    trials.push((
        f.spawn("grok", "label=代码审查", &abort).id,
        "responses-model",
    ));
    let rows = f.done(&abort).await;
    for (id, expected) in trials {
        let row = rows.iter().find(|r| r.id == id).unwrap();
        assert_eq!(row.status, "completed", "{}", row.output);
        assert!(
            row.output.contains(&format!("injectedModel={expected};")),
            "{}",
            row.output
        );
        if row.cli == "grok" && expected == "responses-model" {
            assert!(row.output.contains("--reasoning-effort high"));
        }
    }
    // 命中槽失效时仅按该 CLI 的兜底，不选父模型，也不启动默认登录。
    let bad = json!({"route":{"slots":[{"model":"missing-provider/missing","types":["代码审查"]}],"fallback":{"model":"cr115-provider/chat-model"}}});
    {
        let g = db::conn().unwrap();
        g.as_ref()
            .unwrap()
            .execute(
                "UPDATE setting_default SET value=?1 WHERE key='cli.preferences.grok'",
                [bad.to_string()],
            )
            .unwrap();
    }
    let row = f.spawn("grok", "label=代码审查", &abort);
    assert!(f
        .done(&abort)
        .await
        .iter()
        .find(|r| r.id == row.id)
        .unwrap()
        .output
        .contains("injectedModel=chat-model;"));
}
