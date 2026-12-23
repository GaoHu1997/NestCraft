//! FEAT-011/STORY-176：真实 DSH rc1 -> workbench stdio broker -> 宿主审批桥 -> 本地合成 MCP。
//! 该模块只在显式 provider-contract + ignore 入口运行；所有外部进程、HOME 和上游均隔离。
use super::*;

#[cfg(feature = "provider-contract")]
use crate::commands::{
    capabilities::mcp_call_tool_checked_gated,
    external_chat::driver::{real_tests::Server, DriverSpec, EventSink, PreparedDriver},
};
#[cfg(feature = "provider-contract")]
use serde_json::{json, Value};
#[cfg(feature = "provider-contract")]
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
#[cfg(feature = "provider-contract")]
use tauri::ipc::InvokeResponseBody;
#[cfg(feature = "provider-contract")]
use tokio::sync::{watch, Notify};

#[cfg(feature = "provider-contract")]
const BROKER_TOOL: &str = "mcp__nc-workbench__mcp__nc-fixture__echo";
#[cfg(feature = "provider-contract")]
const UPSTREAM_TOOL: &str = "echo";

#[cfg(feature = "provider-contract")]
struct McpFixture {
    url: String,
    calls: Arc<AtomicUsize>,
    requests: Arc<Mutex<Vec<Value>>>,
    stopped: Arc<AtomicBool>,
    wake: Arc<Notify>,
    thread: Option<std::thread::JoinHandle<()>>,
}

#[cfg(feature = "provider-contract")]
impl McpFixture {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind local MCP fixture");
        listener
            .set_nonblocking(true)
            .expect("set MCP fixture nonblocking");
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let calls = Arc::new(AtomicUsize::new(0));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let stopped = Arc::new(AtomicBool::new(false));
        let wake = Arc::new(Notify::new());
        let stop = stopped.clone();
        let count = calls.clone();
        let seen = requests.clone();
        let signal = wake.clone();
        let thread = std::thread::spawn(move || {
            while !stop.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        let request = read_http_json(&mut stream);
                        if let Some(request) = request {
                            seen.lock().unwrap().push(request.clone());
                            let method = request["method"].as_str().unwrap_or_default();
                            let id = request.get("id").cloned().unwrap_or(Value::Null);
                            let result = match method {
                                "initialize" => json!({
                                    "protocolVersion":"2025-06-18",
                                    "capabilities":{"tools":{}},
                                    "serverInfo":{"name":"nc-fixture","version":"test"}
                                }),
                                "notifications/initialized" => json!({}),
                                "tools/call" => {
                                    count.fetch_add(1, Ordering::AcqRel);
                                    signal.notify_waiters();
                                    json!({"content":[{"type":"text","text":format!("FIXTURE_ECHO:{}",request.pointer("/params/arguments/text").and_then(Value::as_str).unwrap_or_default())}]})
                                }
                                _ => json!({}),
                            };
                            let body = json!({"jsonrpc":"2.0","id":id,"result":result}).to_string();
                            let response = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: fixture-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                                body.len(), body
                            );
                            let _ = stream.write_all(response.as_bytes());
                        }
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            url,
            calls,
            requests,
            stopped,
            wake,
            thread: Some(thread),
        }
    }

    async fn wait_for_call(&self) {
        if self.calls.load(Ordering::Acquire) > 0 {
            return;
        }
        let _ = tokio::time::timeout(Duration::from_secs(8), self.wake.notified()).await;
    }
}

#[cfg(feature = "provider-contract")]
impl Drop for McpFixture {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Release);
        let _ = TcpStream::connect(
            self.url
                .trim_start_matches("http://")
                .trim_end_matches("/mcp"),
        );
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[cfg(feature = "provider-contract")]
fn read_http_json(stream: &mut TcpStream) -> Option<Value> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut expected = None;
    while bytes.len() < 1024 * 1024 {
        let count = stream.read(&mut chunk).ok()?;
        if count == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..count]);
        if let Some(header) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
            if expected.is_none() {
                let head = String::from_utf8_lossy(&bytes[..header]);
                let length = head.lines().find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })?;
                expected = Some(header + 4 + length);
            }
            if bytes.len() >= expected.unwrap() {
                break;
            }
        }
    }
    let header = bytes.windows(4).position(|part| part == b"\r\n\r\n")?;
    serde_json::from_slice(&bytes[header + 4..expected.unwrap_or(bytes.len())]).ok()
}

#[cfg(feature = "provider-contract")]
fn isolated_env(root: &Path) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "DSH_HOME",
    ] {
        let path = root.join(key.to_ascii_lowercase());
        std::fs::create_dir_all(&path).unwrap();
        env.insert(key.to_owned(), path.to_string_lossy().into_owned());
    }
    env
}

#[cfg(feature = "provider-contract")]
async fn wait_approval(events: &Arc<Mutex<Vec<Value>>>) -> Value {
    tokio::time::timeout(Duration::from_secs(90), async {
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
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("真实 DSH 未到达宿主 MCP approvalRequest")
}

#[cfg(feature = "provider-contract")]
fn dsh_spec(
    root: &Path,
    session: &str,
    dsh_binary: &Path,
    dsh_script: &str,
    broker_binary: &Path,
    bridge: &CliApprovalBridge,
    model: &Server,
) -> (
    DriverSpec,
    crate::commands::dispatch::external_config::ExternalProviderConfig,
) {
    let mut env = isolated_env(root);
    let selection = crate::commands::executor_capabilities::ProviderSelection {
        executor_id: "dsh".into(),
        provider_id: "fixture".into(),
        model_id: "fixture-model".into(),
        model_api: crate::commands::model_route::ModelApi::OpenaiChatCompletions,
        base_url: Some(format!("http://{}/v1", model.address)),
        secret_ref: Some("fixture-key".into()),
        selected_effort: None,
        native_effort: None,
        efforts: BTreeMap::new(),
        context_window: Some(32000),
        max_tokens: Some(2048),
        native_provider_id: "nestcraft".into(),
        display_name: "本地合成模型".into(),
        configuration_fingerprint: "fixture-only-real-broker".into(),
        route_candidate: None,
    };
    std::fs::create_dir_all(root.join("secrets")).unwrap();
    std::fs::write(
        root.join("secrets/secrets.json"),
        json!({"fixture-key":"synthetic-test-key"}).to_string(),
    )
    .unwrap();
    let production = crate::commands::dispatch::external_config::prepare_provider_with_tools(
        &selection,
        root,
        session,
        Some("full"),
        None,
        &["mcp__nc-workbench__*".into()],
    )
    .expect("production_config for DSH rc1");
    env.extend(production.env.clone());
    env.insert("CR139_REAL_MCP".into(), "1".into());
    let mut bridge_env = bridge.environment();
    bridge_env.insert("DSH_MCP_BROKER".into(), "1".into());
    let catalog = {
        let guard = crate::db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        crate::commands::dispatch::mcp_broker::wire_catalog(
            &crate::commands::dispatch::mcp_broker::snapshot(conn).unwrap(),
        )
        .unwrap()
    };
    bridge_env.insert("DSH_MCP_BROKER_TOOLS".into(), catalog);
    let mcp_env = bridge_env
        .into_iter()
        .map(|(name, value)| json!({"name":name,"value":value}))
        .collect::<Vec<_>>();
    let mcp_server = json!({
        "name":"nc-workbench",
        "command":broker_binary,
        "args":["--app-mcp-stdio","--app-data-dir",root,"--session-id",session],
        "env":mcp_env,
    });
    let mut args = vec![dsh_script.to_owned()];
    args.extend(production.args.clone());
    let spec = DriverSpec {
        executor_id: "dsh".into(),
        program: dsh_binary.to_owned(),
        args,
        cwd: root.to_owned(),
        env,
        strip_prefixes: production.strip_prefixes.clone(),
        exact_model: production.expected_model.clone(),
        effort: production.expected_effort.clone(),
        mode: production.expected_mode.clone(),
        mcp_servers: vec![mcp_server],
    };
    (spec, production)
}

#[cfg(feature = "provider-contract")]
async fn run_real_scenario(scenario: &str, caller_root: &Path) {
    let broker_binary = std::env::var_os("CR139_BROKER_BIN")
        .map(PathBuf::from)
        .expect("CR139_BROKER_BIN required");
    let dsh_binary = std::env::var_os("CR139_REAL_MIMO")
        .map(PathBuf::from)
        .expect("CR139_REAL_MIMO required");
    let dsh_script =
        std::env::var("CR139_REAL_DSH_SCRIPT").expect("CR139_REAL_DSH_SCRIPT required");
    assert!(broker_binary.is_absolute() && dsh_binary.is_absolute());
    assert_eq!(std::env::var("CR139_REAL_MCP").ok().as_deref(), Some("1"));

    let root = caller_root.join(format!(
        "real-broker-{scenario}-{}",
        crate::models::new_id("case")
    ));
    std::fs::create_dir_all(root.join("db")).unwrap();
    let db = root.join("db/workbench.db");
    crate::db::init(&db).unwrap();
    let fixture = McpFixture::start();
    let session = crate::models::new_id("story176-real-session");
    {
        let guard = crate::db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute(
            "INSERT INTO session(id,runner,permissionMode,createdAt,updatedAt) VALUES(?1,'cli','full',1,1)",
            [&session],
        )
        .unwrap();
    }
    let (turn_guard, upstream) = crate::commands::chat::reserve_turn(&session).unwrap();
    let turn = crate::commands::chat::browser_turn(&session).unwrap();
    {
        let guard = crate::db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        conn.execute(
            "INSERT INTO mcp_server(id,name,transport,url,authMode,enabled,toolsJson,createdAt) VALUES('fixture','fixture','http',?1,'none',1,?2,1)",
            rusqlite::params![
                fixture.url.clone(),
                json!([{"name":"echo","description":"fixture echo","inputSchema":{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}}]).to_string()
            ],
        )
        .unwrap();
    }
    let (parent, tools) = {
        let guard = crate::db::conn().unwrap();
        let conn = guard.as_ref().unwrap();
        (
            ParentPermissionSnapshot::capture(conn, &session, Some("full")).unwrap(),
            crate::commands::dispatch::mcp_broker::snapshot(conn).unwrap(),
        )
    };
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].name, "mcp__nc-fixture__echo");
    let events = Arc::new(Mutex::new(Vec::<Value>::new()));
    let captured = events.clone();
    let channel = tauri::ipc::Channel::new(move |body| {
        if let InvokeResponseBody::Json(text) = body {
            captured
                .lock()
                .unwrap()
                .push(serde_json::from_str(&text).unwrap());
        }
        Ok(())
    });
    // Exercise production generic helpers with a Tauri MockRuntime handle. Only the
    // executor's real-Wry AppHandle is replaced by this test harness.
    let mock_app = tauri::test::mock_app();
    let authority = Authority {
        context: crate::commands::ai_tools::ToolContext {
            project_id: None,
            execution_feature_id: None,
            data_dir: root.clone(),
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
    let handler_app = mock_app.handle().clone();
    let handler_session = session.clone();
    let handler: Handler = Arc::new(move |input, abort, _reason| {
        let authority = authority.clone();
        let mcp_app = handler_app.clone();
        let session = handler_session.clone();
        Box::pin(async move {
            let (name, args) =
                external_mcp_args(&input)?.ok_or("expected external MCP envelope")?;
            run_external_mcp_approval_with(
                authority,
                name,
                args,
                abort,
                move |tool, args, abort, gate| async move {
                    let prefix = format!("mcp__{}__", tool.server_name);
                    let upstream_name = tool
                        .name
                        .strip_prefix(&prefix)
                        .ok_or("nested MCP tool identity mismatch")?;
                    let check = |conn: &rusqlite::Connection| {
                        crate::commands::dispatch::mcp_broker::unchanged(conn, &tool)
                    };
                    mcp_call_tool_checked_gated(
                        &mcp_app,
                        &tool.server_id,
                        upstream_name,
                        args,
                        &abort,
                        Some(&session),
                        tokio::time::Instant::now() + Duration::from_secs(30),
                        &check,
                        gate,
                    )
                    .await
                },
            )
            .await
        })
    });
    let bridge = CliApprovalBridge::start_with(
        upstream.clone(),
        handler,
        HEARTBEAT_TTL,
        CancelReason::ParentStopped,
    )
    .unwrap();
    bridge.activate();

    let model = Server::start_with_broker_tool(true, Some(BROKER_TOOL.into()));
    let (spec, _production) = dsh_spec(
        &root,
        &session,
        &dsh_binary,
        &dsh_script,
        &broker_binary,
        &bridge,
        &model,
    );
    let (cancel_tx, cancel) = watch::channel(false);
    let acp_approvals = Arc::new(Mutex::new(Vec::<Value>::new()));
    let approval: EventSink = Arc::new(move |_event| Ok(()));
    let approval_sink: super::super::external_chat::driver::ApprovalSink = {
        let seen = acp_approvals.clone();
        Arc::new(move |params| {
            seen.lock().unwrap().push(params);
            Box::pin(async { false })
        })
    };
    let mut driver = PreparedDriver::prepare(spec, None, cancel.clone(), approval, approval_sink)
        .await
        .expect("真实 DSH rc1 prepare failed");
    let prompt = tokio::spawn(async move {
        driver
            .prompt("STORY176_REAL_BROKER_FIXTURE", cancel.clone())
            .await
    });
    let request = wait_approval(&events).await;
    assert_eq!(request["toolName"], "mcp__nc-fixture__echo");
    assert_eq!(
        serde_json::from_str::<Value>(request["inputJson"].as_str().unwrap()).unwrap(),
        json!({"text":"platform fixture"})
    );
    assert!(
        acp_approvals.lock().unwrap().is_empty(),
        "ACP approval must not replace broker approval"
    );
    let request_id = request["requestId"].as_str().unwrap().to_owned();
    let mut stopped_native = None;
    match scenario {
        "allow" => {
            crate::commands::platform_agent::approve_platform_tool(
                &session,
                &request_id,
                "approve",
            )
            .unwrap();
            let result = tokio::time::timeout(Duration::from_secs(120), prompt)
                .await
                .expect("allow prompt timeout")
                .unwrap()
                .expect("allow driver failed or panicked");
            assert!(result.completed && result.quiescent && !result.cancelled);
            fixture.wait_for_call().await;
            assert_eq!(fixture.calls.load(Ordering::Acquire), 1);
        }
        "deny" => {
            crate::commands::platform_agent::approve_platform_tool(&session, &request_id, "reject")
                .unwrap();
            let result = tokio::time::timeout(Duration::from_secs(120), prompt)
                .await
                .expect("deny prompt timeout")
                .unwrap()
                .expect("deny driver failed or panicked");
            assert!(result.completed && result.quiescent && !result.cancelled);
            assert_eq!(fixture.calls.load(Ordering::Acquire), 0);
        }
        "stop" => {
            cancel_tx.send(true).unwrap();
            crate::commands::chat::chat_abort(session.clone()).unwrap();
            bridge.finish().await;
            let result = tokio::time::timeout(Duration::from_secs(120), prompt)
                .await
                .expect("stop prompt timeout")
                .unwrap()
                .expect("stop driver failed or panicked");
            assert!(result.cancelled && result.quiescent && !result.completed);
            assert_eq!(fixture.calls.load(Ordering::Acquire), 0);
            stopped_native = Some(result.native_session.clone());
        }
        _ => unreachable!(),
    }
    assert_eq!(
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event["type"] == "approvalRequest")
            .count(),
        1
    );
    bridge.finish().await;
    assert!(
        acp_approvals.lock().unwrap().is_empty(),
        "DSH ACP approval must never replace host broker approval"
    );
    let mut resumed_after_stop = false;
    let mut resume_native_same = false;
    if let Some(native) = stopped_native {
        // Explicit recovery: the stopped native session is not a new session. A second
        // local model turn resumes that exact identity with no MCP effect or ACP approval.
        let resumed_model = Server::start_with_tool(false);
        let (resume_spec, _resume_production) = dsh_spec(
            &root,
            &session,
            &dsh_binary,
            &dsh_script,
            &broker_binary,
            &bridge,
            &resumed_model,
        );
        let (_resume_stop, resume_abort) = watch::channel(false);
        let resumed_approval: super::super::external_chat::driver::ApprovalSink = {
            let seen = acp_approvals.clone();
            Arc::new(move |params| {
                seen.lock().unwrap().push(params);
                Box::pin(async { false })
            })
        };
        let mut resumed = PreparedDriver::prepare(
            resume_spec,
            Some(&native),
            resume_abort.clone(),
            Arc::new(|_| Ok(())),
            resumed_approval,
        )
        .await
        .expect("真实 DSH rc1 停止后 resume prepare failed");
        let resumed = tokio::time::timeout(
            Duration::from_secs(120),
            resumed.prompt("STORY176_REAL_BROKER_RESUME_ONLY", resume_abort),
        )
        .await
        .expect("resume prompt timeout")
        .expect("resume driver failed or panicked");
        assert!(resumed.completed && resumed.quiescent && !resumed.cancelled);
        assert_eq!(resumed.native_session, native);
        assert_eq!(fixture.calls.load(Ordering::Acquire), 0);
        assert_eq!(
            events
                .lock()
                .unwrap()
                .iter()
                .filter(|event| event["type"] == "approvalRequest")
                .count(),
            1
        );
        assert!(acp_approvals.lock().unwrap().is_empty());
        std::fs::write(
            root.join("resume-requests.json"),
            serde_json::to_vec_pretty(&*resumed_model.requests.lock().unwrap()).unwrap(),
        )
        .unwrap();
        resumed_after_stop = true;
        resume_native_same = true;
    }
    std::fs::write(
        root.join("local-requests.json"),
        serde_json::to_vec_pretty(&*model.requests.lock().unwrap()).unwrap(),
    )
    .unwrap();
    let report = json!({
        "scenario":scenario,
        "tool":BROKER_TOOL,
        "upstreamTool":UPSTREAM_TOOL,
        "approvalRequests":events.lock().unwrap().iter().filter(|event| event["type"] == "approvalRequest").count(),
        "acpApprovalRequests":acp_approvals.lock().unwrap().len(),
        "upstreamCalls":fixture.calls.load(Ordering::Acquire),
        "mcpRequests":fixture.requests.lock().unwrap().len(),
        "resumedAfterStop":resumed_after_stop,
        "resumeNativeSame":resume_native_same,
        "boundary":"test-only executor injection; Tauri MockRuntime AppHandle through production gated wrapper; synthetic loopback provider/MCP; not native desktop UI",
    });
    std::fs::write(
        root.join("driver-result.json"),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
    drop(turn_guard);
}

#[cfg(feature = "provider-contract")]
#[tokio::test]
#[ignore = "requires CR139_BROKER_BIN, CR139_REAL_MIMO, CR139_REAL_DSH_SCRIPT and CR139_REAL_MCP=1; explicit local-only release evidence"]
async fn story176_real_dsh_broker_allow_deny_stop() {
    let caller_root = std::env::var_os("CR139_REAL_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("story176-real-broker-evidence"));
    std::fs::create_dir_all(&caller_root).unwrap();
    for scenario in ["allow", "deny", "stop"] {
        run_real_scenario(scenario, &caller_root).await;
    }
}
