//! 隔离数据库与可复现 CLI 子进程，覆盖产品执行器，不替换为模拟状态机。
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
static DB_LOCK: Mutex<()> = Mutex::new(());
fn fixture_exe() -> PathBuf {
    static EXE: OnceLock<PathBuf> = OnceLock::new();
    EXE.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("nc-cr115-cli-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("fixture.rs");
        std::fs::write(&source, include_str!("fixtures/cr115_cli.rs")).unwrap();
        let exe = dir.join(if cfg!(windows) {
            "fixture.exe"
        } else {
            "fixture"
        });
        assert!(std::process::Command::new("rustc")
            .arg("--edition=2021")
            .arg(&source)
            .arg("-o")
            .arg(&exe)
            .status()
            .unwrap()
            .success());
        exe
    })
    .clone()
}
struct Fixture {
    root: PathBuf,
    ctx: ToolContext,
    session: String,
    events: Arc<Mutex<Vec<Value>>>,
    channel: Channel<Value>,
    _guard: std::sync::MutexGuard<'static, ()>,
}
impl Fixture {
    fn new() -> Self {
        let guard = DB_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("nc-cr115-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        db::init(&root.join("workbench.db")).unwrap();
        {
            let conn = db::conn().unwrap();
            let conn = conn.as_ref().unwrap();
            conn.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES('test','test','code',?1,1,1)",[root.to_string_lossy().as_ref()]).unwrap();
            for cli in ["claude", "codex", "grok"] {
                conn.execute("INSERT OR REPLACE INTO cli_sdk(id,package,enabled,installState,path,updatedAt) VALUES(?1,'fixture',1,'installed',?2,1)",rusqlite::params![cli,fixture_exe().to_string_lossy().as_ref()]).unwrap();
            }
        }
        let session = format!("test-{}", uuid::Uuid::new_v4());
        std::fs::create_dir(root.join("secrets")).unwrap();
        std::fs::write(
            root.join("secrets/secrets.json"),
            r#"{"cr115-key":"CR115_TEST_SECRET_NEVER_RETURN"}"#,
        )
        .unwrap();
        {
            let conn = db::conn().unwrap();
            let conn = conn.as_ref().unwrap();
            conn.execute_batch("INSERT INTO provider(id,name,protocol,createdAt,updatedAt) VALUES('cr115-provider','fixture','openai',1,1);
                INSERT INTO model(id,providerId,modelId,displayName,createdAt) VALUES('cr115-model','cr115-provider','cr115-model','fixture',1);
                INSERT INTO provider_endpoint(id,providerId,protocol,baseUrl,createdAt) VALUES('cr115-openai','cr115-provider','openai','https://cr115.invalid/v1',1),('cr115-anthropic','cr115-provider','anthropic','https://cr115.invalid',1);
                INSERT INTO provider_key(id,providerId,secretRef,protocol,createdAt) VALUES('cr115-openai-key','cr115-provider','cr115-key','Chat',1),('cr115-anthropic-key','cr115-provider','cr115-key','Anthropic',1);").unwrap();
            conn.execute("INSERT INTO session(id,projectId,providerId,modelId,effort,runner,createdAt,updatedAt) VALUES(?1,'test','cr115-provider','cr115-model','medium','platform',1,1)",[&session]).unwrap();
        }
        let ctx = ToolContext {
            project_id: Some("test".into()),
            data_dir: root.clone(),
            execution_feature_id: None,
            session_id: Some(session.clone()),
        };
        let events: Arc<Mutex<Vec<Value>>> = Default::default();
        let received = events.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(text) = body {
                received
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        Self {
            root,
            ctx,
            session,
            events,
            channel,
            _guard: guard,
        }
    }
    fn spawn(&self, cli: &str, task: &str, abort: &watch::Receiver<bool>) -> AgentSnapshot {
        spawn_cli_subagent(
            &self.ctx,
            &self.session,
            &json!({"cli":cli,"task":task}),
            &self.channel,
            abort,
            None,
        )
        .unwrap()
    }
    async fn done(&self, abort: &watch::Receiver<bool>) -> Vec<AgentSnapshot> {
        let rows = wait_subagents(&self.session, None, Some(Duration::from_secs(10)), abort).await;
        assert!(
            rows.iter().all(|r| r.status != "running"),
            "{}",
            serde_json::to_string(&rows).unwrap()
        );
        rows
    }
}
fn assert_no_stderr(rows: &[AgentSnapshot], events: &[Value]) {
    assert!(!serde_json::to_string(rows)
        .unwrap()
        .contains("PRIVATE_STDERR"));
    assert!(!serde_json::to_string(events)
        .unwrap()
        .contains("PRIVATE_STDERR"));
}

#[tokio::test]
async fn bug037_approval_is_visible_in_parent_and_scoped_to_one_request() {
    use agent_workbench_lib::commands::chat::chat_approve_tool;
    let fixture = Fixture::new();
    let (_stop, abort) = watch::channel(false);
    for (decision, status) in [("allowOnce", "completed"), ("deny", "failed"), ("stop", "stopped")] {
        fixture.events.lock().unwrap().clear();
        let agent = fixture.spawn("grok", "status=approval\nlabel=approval", &abort);
        let request = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Some(event) = fixture.events.lock().unwrap().iter().find(|event| event["type"] == "approvalRequest").cloned() {
                    break event;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }).await.expect("父会话收到审批请求");
        let id = request["requestId"].as_str().unwrap().to_owned();
        assert!(request["agentTask"].is_string());
        assert!(request["inputJson"].as_str().unwrap().contains("diagnostic"));
        if decision == "stop" {
            stop_subagent(&fixture.session, &agent.id).unwrap();
        } else {
            assert!(chat_approve_tool(fixture.session.clone(), id.clone(), "allowAlways".into()).is_err());
            chat_approve_tool(fixture.session.clone(), id.clone(), decision.into()).unwrap();
        }
        let rows = fixture.done(&abort).await;
        let row = rows.iter().find(|row| row.id == agent.id).unwrap();
        assert_eq!(row.status, status, "{}", row.output);
        if decision == "deny" { assert!(row.output.contains("已拒绝 Grok")); }
        assert!(chat_approve_tool(fixture.session.clone(), id, "allowOnce".into()).is_err());
    }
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
        for (index, event) in run.iter().enumerate() {
            assert_eq!(event["parentToolCallId"], "call-cr122");
            assert_eq!(event["taskName"], "检查执行代次");
            assert_eq!(event["sequence"], index as u64 + 1);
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
