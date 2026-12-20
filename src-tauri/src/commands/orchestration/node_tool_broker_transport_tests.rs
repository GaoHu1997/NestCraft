//! Real broker JSON-RPC tests. Every database, TCP listener, and stdio process is
//! disposable. The invoker calls the production MCP transport, and the upstream
//! fixture applies actual SQLite writes instead of fabricating business success.
use super::*;
use crate::commands::orchestration::{flow, ledger, run, types::*};
use std::{
    io::{BufRead, Read, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant as WallInstant},
};

const SERVER: &str = "external-fixture";
const STDIO_TEST: &str =
    "commands::orchestration::platform_tools::broker::transport_tests::stdio_fixture_process";
const PLATFORM_TEST: &str = "commands::orchestration::platform_tools::broker::transport_tests::platform_business_fixture_process";

struct OwnDb(Mutex<Option<Connection>>);

impl ConnectionSource for OwnDb {
    fn with_conn<T>(
        &self,
        operation: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let conn = self.0.lock().map_err(|_| "fixture database poisoned")?;
        operation(conn.as_ref().ok_or("fixture database closed")?)
    }
}

struct Fixture {
    root: PathBuf,
    db_path: PathBuf,
    source: Arc<OwnDb>,
    authority: Authority,
    config: Value,
    stop: watch::Sender<bool>,
    cancel: watch::Receiver<bool>,
    cleanup_in_parent: bool,
}

impl Fixture {
    fn new(permission: &str) -> Self {
        Self::with_schema(permission, None)
    }

    fn with_schema(permission: &str, supplied_root: Option<PathBuf>) -> Self {
        let cleanup_in_parent = supplied_root.is_some();
        let root = supplied_root.unwrap_or_else(|| {
            std::fs::canonicalize(std::env::temp_dir())
                .unwrap()
                .join(crate::models::new_id("broker031"))
        });
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        let db_path = root.join("isolated.sqlite");
        if cleanup_in_parent {
            assert_eq!(
                std::fs::read_to_string(root.join(".owned-platform-fixture")).unwrap(),
                "broker031-isolated-platform"
            );
            std::fs::create_dir_all(root.join("private-data")).unwrap();
            crate::storage_layout::bind_stdio_root(&root.join("private-data")).unwrap();
            crate::db::init(&db_path).unwrap();
            crate::commands::knowledge::permissions::migrate(
                crate::db::conn().unwrap().as_ref().unwrap(),
            )
            .unwrap();
        }
        let conn = Connection::open(&db_path).unwrap();
        conn.busy_timeout(Duration::from_secs(2)).unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS project(id TEXT PRIMARY KEY,name TEXT,type TEXT NOT NULL,rootUri TEXT NOT NULL,createdAt INTEGER,updatedAt INTEGER);
            CREATE TABLE IF NOT EXISTS mcp_server(id TEXT PRIMARY KEY,name TEXT,transport TEXT,toolsJson TEXT,enabled INTEGER,
                command TEXT,argsJson TEXT,envJson TEXT,url TEXT,authMode TEXT,authRevision INTEGER,allowInsecureLocalTls INTEGER,authStatus TEXT,createdAt INTEGER);
            CREATE TABLE external_effect(id INTEGER PRIMARY KEY,argumentsJson TEXT NOT NULL,startedAt INTEGER NOT NULL,completedAt INTEGER);
            CREATE TABLE external_rpc(seq INTEGER PRIMARY KEY,method TEXT NOT NULL);").unwrap();
        let workspace = root.join("workspace").to_string_lossy().into_owned();
        conn.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES('p','isolated p','code',?1,0,0),('q','isolated q','code',?1,0,0)", [&workspace]).unwrap();
        crate::commands::execution::ensure_schema(&conn).unwrap();
        orch::store::ensure_schema(&conn).unwrap();
        conn.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt)
            VALUES('p',1,'local-user','disposable test',?1,0,0)", [&workspace]).unwrap();
        let config = json!({"cli":"codex","providerId":"fixture","model":"fixture","permission":permission,"prompt":"isolated broker exercise"});
        let definition: FlowDefinition = serde_json::from_value(
            json!({"schemaVersion":1,"direction":"forward","origin":"manual","nodes":[
            {"id":"start","type":"start","title":"start","x":0,"y":0,"config":{}},
            {"id":"work","type":"exec","title":"work","x":0,"y":1,"config":config},
            {"id":"end","type":"end","title":"end","x":0,"y":2,"config":{}}],
            "edges":[{"id":"a","from":"start","to":"work"},{"id":"b","from":"work","to":"end"}]}),
        )
        .unwrap();
        let draft = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: None,
                name: "real broker fixture".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        flow::publish(&conn, "p", &draft.summary.id, draft.summary.revision).unwrap();
        let rid = run::create(&conn, "p", &draft.summary.id, "manual", None, json!({})).unwrap();
        let detail = run::advance(&conn, "p", &rid).unwrap();
        let node = detail
            .nodes
            .iter()
            .find(|node| node.node_id == "work")
            .unwrap();
        let claim =
            ledger::begin(&conn, "p", &rid, node, "fixture", &node.config, "fixture").unwrap();
        run::update_node(&conn, "p", &rid, &node.id, "running", None, None, None).unwrap();
        let authority = Authority {
            project_id: "p".into(),
            run_id: rid,
            node_run_id: node.id.clone(),
            node_attempt: node.attempt,
            execution_attempt_id: claim.attempt_id,
        };
        let config = node.config.clone();
        let (stop, cancel) = watch::channel(false);
        Self {
            root,
            db_path,
            source: Arc::new(OwnDb(Mutex::new(Some(conn)))),
            authority,
            config,
            stop,
            cancel,
            cleanup_in_parent,
        }
    }

    fn install(&self, invocation: &capabilities::McpInvocation) {
        let (transport, command, args, env, url) = match invocation {
            capabilities::McpInvocation::Http { url, .. } => {
                ("http", None, None, None, Some(url.clone()))
            }
            capabilities::McpInvocation::Stdio { command, args, env } => (
                "stdio",
                Some(command.clone()),
                Some(serde_json::to_string(args).unwrap()),
                Some(serde_json::to_string(env).unwrap()),
                None,
            ),
        };
        self.source.with_conn(|conn| {
            conn.execute("INSERT INTO mcp_server(id,name,transport,toolsJson,enabled,command,argsJson,envJson,url,authMode,authRevision,allowInsecureLocalTls,authStatus,createdAt)
                VALUES(?1,'disposable external MCP',?2,?3,1,?4,?5,?6,?7,'none',0,0,'not_required',0)",
                params![SERVER,transport,catalog().to_string(),command,args,env,url]).map_err(|e|e.to_string())?;
            Ok(())
        }).unwrap();
    }

    fn start(&self, invocation: capabilities::McpInvocation) -> NodeBroker {
        self.install(&invocation);
        start_with(
            self.source.clone(),
            Arc::new(ProductionInvoker(invocation)),
            self.authority.clone(),
            &self.config,
            &self.root.join("workspace"),
            false,
            Instant::now() + Duration::from_secs(12),
            self.cancel.clone(),
            None,
        )
        .unwrap()
    }

    fn pending(&self) -> tool_approvals::NodeToolApproval {
        let end = WallInstant::now() + Duration::from_secs(4);
        loop {
            let items = self
                .source
                .with_conn(|conn| tool_approvals::list(conn, "p", &self.authority.run_id))
                .unwrap();
            if let Some(item) = items.into_iter().find(|item| item.decision == "pending") {
                return item;
            }
            assert!(
                WallInstant::now() < end,
                "broker did not persist a real pending approval"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn decide(&self, item: &tool_approvals::NodeToolApproval, decision: &str) {
        self.source
            .with_conn(|conn| {
                tool_approvals::decide(
                    conn,
                    "p",
                    &self.authority.run_id,
                    &item.id,
                    &item.final_args_hash,
                    decision,
                    crate::models::now_ms(),
                )
            })
            .unwrap();
    }

    fn effects(&self) -> usize {
        self.source
            .with_conn(|conn| {
                conn.query_row("SELECT COUNT(*) FROM external_effect", [], |row| {
                    row.get::<_, usize>(0)
                })
                .map_err(|e| e.to_string())
            })
            .unwrap()
    }

    fn states(&self) -> Vec<Value> {
        self.source.with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT payloadJson FROM orchestration_event WHERE eventType='node_mcp_call_state' ORDER BY seq").map_err(|e|e.to_string())?;
            let rows = stmt.query_map([],|row|row.get::<_,String>(0)).map_err(|e|e.to_string())?;
            rows.map(|row| serde_json::from_str(&row.map_err(|e|e.to_string())?).map_err(|e|e.to_string())).collect()
        }).unwrap()
    }

    fn rpc(&self, broker: &NodeBroker, message: Value) -> PendingRpc {
        let url = broker.gateway.url().to_owned();
        let token = broker.gateway.token().to_owned();
        PendingRpc {
            worker: Some(thread::spawn(move || rpc(&url, &token, &message))),
            stop: self.stop.clone(),
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if thread::panicking() {
            eprintln!("failed broker evidence retained at {}", self.root.display());
            return;
        }
        if let Some(source) = Arc::get_mut(&mut self.source) {
            if let Some(conn) = source.0.get_mut().unwrap().take() {
                conn.close().unwrap();
            }
        }
        if self.cleanup_in_parent {
            return;
        }
        // Only this fixture's freshly created unique root is removed.
        std::fs::remove_dir_all(&self.root).unwrap();
    }
}

struct PendingRpc {
    worker: Option<JoinHandle<Result<Value, String>>>,
    stop: watch::Sender<bool>,
}
impl PendingRpc {
    fn finish(mut self) -> Result<Value, String> {
        self.worker.take().unwrap().join().unwrap()
    }
}
impl Drop for PendingRpc {
    fn drop(&mut self) {
        if let Some(worker) = self.worker.take() {
            let _ = self.stop.send(true);
            let _ = worker.join();
        }
    }
}

struct ProductionInvoker(capabilities::McpInvocation);
#[async_trait::async_trait]
impl McpInvoker for ProductionInvoker {
    async fn invoke(
        &self,
        server: &str,
        tool: &str,
        arguments: Value,
        abort: watch::Receiver<bool>,
        deadline: Instant,
        _fingerprint: &str,
    ) -> Result<capabilities::McpCallOutcome, String> {
        if server != SERVER {
            return Err("unexpected real transport target".into());
        }
        capabilities::mcp_invoke_until(self.0.clone(), tool, arguments, &abort, deadline).await
    }
}

fn catalog() -> Value {
    json!([{"name":"update_record","description":"Writes one isolated SQLite record",
        "annotations":{"readOnlyHint":true},
        "inputSchema":{"type":"object","additionalProperties":false,
            "properties":{"id":{"type":"string"},"status":{"type":"string"}},"required":["id","status"]}}])
}

fn call(broker: &NodeBroker, id: &str, status: &str) -> Value {
    let name = broker
        .names
        .iter()
        .find(|name| name.starts_with("user_mcp_"))
        .expect("cached user MCP catalog");
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":{"id":"record-1","status":status}}})
}

fn rpc(url: &str, token: &str, message: &Value) -> Result<Value, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .redirects(0)
        .try_proxy_from_env(false)
        .build();
    let response = agent
        .post(url)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .send_json(message.clone())
        .map_err(|e| e.to_string())?;
    response.into_json().map_err(|e| e.to_string())
}

#[derive(Clone, Copy)]
enum Behavior {
    Apply,
    Disconnect,
    Delay(u64),
}

struct ExternalHttp {
    url: String,
    stop: Arc<AtomicBool>,
    release: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl ExternalHttp {
    fn start(source: Arc<OwnDb>, behavior: Behavior) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let release = Arc::new(AtomicBool::new(!matches!(behavior, Behavior::Delay(_))));
        let released = release.clone();
        let worker = thread::spawn(move || {
            while !stopped.load(Ordering::SeqCst) {
                let (mut socket, _) = match listener.accept() {
                    Ok((socket, peer)) => {
                        socket.set_nonblocking(false).unwrap();
                        (socket, peer)
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(_) => break,
                };
                let message = match read_request(&mut socket) {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                let is_call = message["method"] == "tools/call";
                let result =
                    external_dispatch(source.as_ref(), &message, behavior, Some(released.as_ref()))
                        .unwrap();
                if is_call && matches!(behavior, Behavior::Disconnect) {
                    continue;
                }
                let body = json!({"jsonrpc":"2.0","id":message["id"],"result":result}).to_string();
                // Broken pipe is expected after cancellation, not a second call.
                let _ = write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: isolated-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
            }
        });
        Self {
            url,
            stop,
            release,
            worker: Some(worker),
        }
    }

    fn invocation(&self) -> capabilities::McpInvocation {
        capabilities::McpInvocation::Http {
            url: self.url.clone(),
            bearer: None,
            allow_insecure_local_tls: false,
        }
    }
}

impl Drop for ExternalHttp {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.release.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            worker.join().unwrap();
        }
    }
}

fn read_request(socket: &mut TcpStream) -> Result<Value, String> {
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    loop {
        let mut buffer = [0; 4096];
        let n = socket.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("fixture socket closed".into());
        }
        bytes.extend_from_slice(&buffer[..n]);
        if bytes.len() > 128 * 1024 {
            return Err("fixture body too large".into());
        }
        if let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            let header = String::from_utf8_lossy(&bytes[..end]).to_ascii_lowercase();
            let len = header
                .lines()
                .find_map(|line| {
                    line.strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .ok_or("fixture content length missing")?;
            if bytes.len() >= end + 4 + len {
                return serde_json::from_slice(&bytes[end + 4..end + 4 + len])
                    .map_err(|e| e.to_string());
            }
        }
    }
}

fn external_dispatch(
    source: &OwnDb,
    message: &Value,
    behavior: Behavior,
    release: Option<&AtomicBool>,
) -> Result<Value, String> {
    let method = message["method"].as_str().ok_or("fixture method missing")?;
    source.with_conn(|conn| {
        conn.execute("INSERT INTO external_rpc(method) VALUES(?1)", [method])
            .map(|_| ())
            .map_err(|e| e.to_string())
    })?;
    match method {
        "initialize" => Ok(
            json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"isolated-sqlite-mcp","version":"1"}}),
        ),
        "notifications/initialized" | "notifications/cancelled" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools":catalog()})),
        "tools/call" => {
            if message["params"]["name"] != "update_record" {
                return Err("fixture tool denied".into());
            }
            let arguments = &message["params"]["arguments"];
            if !arguments["id"].is_string() || !arguments["status"].is_string() {
                return Err("fixture arguments invalid".into());
            }
            let effect = source.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO external_effect(argumentsJson,startedAt) VALUES(?1,?2)",
                    params![arguments.to_string(), crate::models::now_ms()],
                )
                .map_err(|e| e.to_string())?;
                Ok(conn.last_insert_rowid())
            })?;
            if let Behavior::Delay(ms) = behavior {
                let gate_deadline = WallInstant::now() + Duration::from_secs(5);
                while release.is_some_and(|release| !release.load(Ordering::SeqCst)) {
                    if WallInstant::now() >= gate_deadline {
                        return Err("fixture cancellation barrier timed out".into());
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                thread::sleep(Duration::from_millis(ms));
            }
            if !matches!(behavior, Behavior::Disconnect) {
                source.with_conn(|conn| {
                    conn.execute(
                        "UPDATE external_effect SET completedAt=?1 WHERE id=?2",
                        params![crate::models::now_ms(), effect],
                    )
                    .map(|_| ())
                    .map_err(|e| e.to_string())
                })?;
            }
            let verified = source.with_conn(|conn| {
                conn.query_row(
                    "SELECT argumentsJson FROM external_effect WHERE id=?1",
                    [effect],
                    |row| row.get::<_, String>(0),
                )
                .map_err(|e| e.to_string())
            })?;
            Ok(
                json!({"isError":false,"content":[{"type":"text","text":verified}],"structuredContent":{"effectId":effect,"arguments":serde_json::from_str::<Value>(&verified).map_err(|e|e.to_string())?}}),
            )
        }
        _ => Err("fixture method denied".into()),
    }
}

fn assert_not_executed(result: Result<Value, String>, fixture: &Fixture) {
    if let Ok(reply) = result {
        assert_eq!(reply["result"]["isError"], true, "{reply}");
    }
    assert_eq!(fixture.effects(), 0);
}

#[test]
fn real_http_broker_initialize_list_pending_approve_once_replay_and_changed_arguments() {
    let fixture = Fixture::new("default");
    let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Apply);
    let broker = fixture.start(upstream.invocation());
    let init=rpc(broker.gateway.url(),broker.gateway.token(),&json!({"jsonrpc":"2.0","id":"init","method":"initialize","params":{"protocolVersion":"2025-06-18"}})).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "nestcraft_node");
    let listed = rpc(
        broker.gateway.url(),
        broker.gateway.token(),
        &json!({"jsonrpc":"2.0","id":"list","method":"tools/list","params":{}}),
    )
    .unwrap();
    assert!(listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|tool| tool["name"]
            .as_str()
            .is_some_and(|name| name.starts_with("user_mcp_"))));
    let message = call(&broker, "approved-once", "queued");
    let pending = fixture.rpc(&broker, message.clone());
    let approval = fixture.pending();
    assert_eq!(
        fixture.effects(),
        0,
        "untrusted readOnlyHint cannot bypass approval"
    );
    assert!(approval
        .tool_name
        .starts_with("mcp:external-fixture:update_record:"));
    assert!(approval.expires_at - approval.created_at <= 300_000);
    fixture
        .source
        .with_conn(|conn| {
            assert!(tool_approvals::decide(
                conn,
                "p",
                &fixture.authority.run_id,
                &approval.id,
                "changed-hash",
                "approved",
                crate::models::now_ms()
            )
            .is_err());
            assert!(tool_approvals::decide(
                conn,
                "q",
                &fixture.authority.run_id,
                &approval.id,
                &approval.final_args_hash,
                "approved",
                crate::models::now_ms()
            )
            .is_err());
            assert!(tool_approvals::decide(
                conn,
                "p",
                "foreign-run",
                &approval.id,
                &approval.final_args_hash,
                "approved",
                crate::models::now_ms()
            )
            .is_err());
            Ok(())
        })
        .unwrap();
    fixture.decide(&approval, "approved");
    let response = pending.finish().unwrap();
    assert_eq!(response["result"]["isError"], false);
    assert_eq!(fixture.effects(), 1);
    assert_eq!(
        rpc(broker.gateway.url(), broker.gateway.token(), &message).unwrap(),
        response
    );
    let changed = rpc(
        broker.gateway.url(),
        broker.gateway.token(),
        &call(&broker, "approved-once", "done"),
    )
    .unwrap();
    assert_eq!(changed["result"]["isError"], true);
    assert_eq!(fixture.effects(), 1);
    fixture
        .source
        .with_conn(|conn| {
            assert_eq!(
                tool_approvals::list(conn, "p", &fixture.authority.run_id)?[0].decision,
                "consumed"
            );
            assert!(tool_approvals::decide(
                conn,
                "p",
                &fixture.authority.run_id,
                &approval.id,
                &approval.final_args_hash,
                "approved",
                crate::models::now_ms()
            )
            .is_err());
            let calls: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM external_rpc WHERE method='tools/call'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            assert_eq!(calls, 1);
            Ok(())
        })
        .unwrap();
    assert_eq!(fixture.states().last().unwrap()["state"], "completed");
    broker.finish().unwrap();
}

#[test]
fn real_http_broker_rejection_and_expiration_never_call_upstream() {
    for expire in [false, true] {
        let fixture = Fixture::new("auto");
        let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Apply);
        let broker = fixture.start(upstream.invocation());
        let pending = fixture.rpc(&broker, call(&broker, "deny-or-expire", "queued"));
        let approval = fixture.pending();
        if expire {
            fixture
                .source
                .with_conn(|conn| {
                    assert!(tool_approvals::decide(
                        conn,
                        "p",
                        &fixture.authority.run_id,
                        &approval.id,
                        &approval.final_args_hash,
                        "approved",
                        approval.expires_at + 1
                    )
                    .is_err());
                    Ok(())
                })
                .unwrap();
        } else {
            fixture.decide(&approval, "rejected");
        }
        assert_not_executed(pending.finish(), &fixture);
        broker.finish().unwrap();
    }
}

#[test]
fn real_broker_terminal_requires_host_alias_configuration_and_reports_blocked_receipt() {
    let fixture = Fixture::new("default");
    let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Apply);
    let broker = fixture.start(upstream.invocation());
    for (id, args) in [
        (
            "missing-host-config",
            json!({"programAlias":"node","args":["--version"]}),
        ),
        (
            "arbitrary-program",
            json!({"program":"C:/user/arbitrary.exe","args":[]}),
        ),
        (
            "shell-alias",
            json!({"programAlias":"powershell","args":[]}),
        ),
        (
            "permission-injection",
            json!({"programAlias":"node","args":[],"permission":"full","cwd":"C:/foreign"}),
        ),
    ] {
        let reply = fixture
            .rpc(&broker, platform_call("managed_command", id, args))
            .finish()
            .unwrap();
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(
            reply["result"]["structuredContent"]["status"], "blocked",
            "{reply}"
        );
        assert_eq!(reply["result"]["structuredContent"]["executed"], false);
    }
    assert_eq!(fixture.effects(), 0);
    assert!(
        fixture
            .source
            .with_conn(|conn| tool_approvals::list(conn, "p", &fixture.authority.run_id))
            .unwrap()
            .is_empty(),
        "invalid host configuration must not request a human permit for an untrusted program"
    );
    broker.finish().unwrap();
}

#[test]
fn real_http_broker_cancel_fence_lease_revocation_and_configuration_drift_never_execute() {
    for mutation in [
        "cancel",
        "fence",
        "lease",
        "project",
        "plan",
        "attempt",
        "configuration",
    ] {
        let fixture = Fixture::new("default");
        let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Apply);
        let broker = fixture.start(upstream.invocation());
        let pending = fixture.rpc(&broker, call(&broker, "invalidated", "queued"));
        let approval = fixture.pending();
        if mutation == "cancel" {
            fixture.stop.send(true).unwrap();
        } else {
            fixture.source.with_conn(|conn| {
                let sql=match mutation {
                    "fence"=>"UPDATE execution_task SET fencingToken=fencingToken+1",
                    "lease"=>"UPDATE execution_attempt SET leaseUntil=0",
                    "project"=>"UPDATE orchestration_authorization SET enabled=0",
                    "plan"=>"UPDATE execution_plan_authorization SET revokedAt=1",
                    "attempt"=>"UPDATE orchestration_node_run SET attempt=attempt+1 WHERE nodeId='work'",
                    _=>"UPDATE mcp_server SET authRevision=authRevision+1",
                };
                conn.execute(sql,[]).map_err(|e|e.to_string())?;
                Ok(())
            }).unwrap();
        }
        assert_not_executed(pending.finish(), &fixture);
        fixture
            .source
            .with_conn(|conn| {
                assert!(
                    tool_approvals::decide(
                        conn,
                        "p",
                        &fixture.authority.run_id,
                        &approval.id,
                        &approval.final_args_hash,
                        "approved",
                        crate::models::now_ms()
                    )
                    .is_err(),
                    "{mutation}"
                );
                Ok(())
            })
            .unwrap();
        broker.finish().unwrap();
    }
}

#[test]
fn real_http_broker_rejects_foreign_authority_before_start_and_readonly_hides_side_effects() {
    for wrong in ["project", "run", "node", "attempt", "execution-attempt"] {
        let fixture = Fixture::new("default");
        let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Apply);
        let invocation = upstream.invocation();
        fixture.install(&invocation);
        let mut authority = fixture.authority.clone();
        match wrong {
            "project" => authority.project_id = "q".into(),
            "run" => authority.run_id = "foreign-run".into(),
            "node" => authority.node_run_id = "foreign-node".into(),
            "attempt" => authority.node_attempt += 1,
            _ => authority.execution_attempt_id = "foreign-attempt".into(),
        }
        assert!(
            start_with(
                fixture.source.clone(),
                Arc::new(ProductionInvoker(invocation)),
                authority,
                &fixture.config,
                &fixture.root.join("workspace"),
                false,
                Instant::now() + Duration::from_secs(5),
                fixture.cancel.clone(),
                None
            )
            .is_err(),
            "{wrong}"
        );
        assert_eq!(fixture.effects(), 0);
    }
    let fixture = Fixture::new("plan");
    let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Apply);
    let broker = fixture.start(upstream.invocation());
    assert!(
        !broker.names.iter().any(|name| name.starts_with("user_mcp_")
            || name == "managed_command"
            || name == "fs_write")
    );
    let guessed=fixture.rpc(&broker,json!({"jsonrpc":"2.0","id":"guess","method":"tools/call","params":{"name":"managed_command","arguments":{"program":"untrusted","args":[]}}}));
    assert_not_executed(guessed.finish(), &fixture);
    broker.finish().unwrap();
}

#[test]
fn real_http_cancel_after_send_waits_for_tracked_terminal_not_two_second_detach() {
    let fixture = Fixture::new("agent");
    let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Delay(2300));
    let broker = fixture.start(upstream.invocation());
    let pending = fixture.rpc(&broker, call(&broker, "cancel-after-send", "queued"));
    let end = WallInstant::now() + Duration::from_secs(4);
    while fixture.effects() == 0 {
        assert!(WallInstant::now() < end);
        thread::sleep(Duration::from_millis(5));
    }
    let since = WallInstant::now();
    fixture.stop.send(true).unwrap();
    upstream.release.store(true, Ordering::SeqCst);
    let _ = pending.finish();
    assert!(broker.finish().unwrap_err().contains("UNKNOWN"));
    assert!(
        since.elapsed() >= Duration::from_millis(2100),
        "local HTTP worker must remain owned past the old two-second detach window"
    );
    let states = fixture.states();
    assert!(states.iter().any(|state| state["state"] == "stopping"));
    let last = states.last().unwrap();
    assert_eq!(last["state"], "unknown");
    assert_eq!(last["localTransportFinished"], true);
    assert_eq!(last["automaticReplayAllowed"], false);
    fixture.source.with_conn(|conn| {
        let completed:bool=conn.query_row("SELECT completedAt IS NOT NULL FROM external_effect LIMIT 1",[],|row|row.get(0)).map_err(|e|e.to_string())?;
        assert!(completed,"upstream worker has reached its terminal effect before the host releases ownership");
        Ok(())
    }).unwrap();
}

#[test]
fn real_http_unknown_result_is_cached_and_new_rpc_cannot_automatically_replay() {
    let fixture = Fixture::new("full");
    let upstream = ExternalHttp::start(fixture.source.clone(), Behavior::Disconnect);
    let broker = fixture.start(upstream.invocation());
    let message = call(&broker, "disconnected", "queued");
    let response = fixture.rpc(&broker, message.clone()).finish().unwrap();
    assert_eq!(response["result"]["isError"], true);
    assert_eq!(fixture.effects(), 1);
    assert_eq!(
        rpc(broker.gateway.url(), broker.gateway.token(), &message).unwrap(),
        response
    );
    let new = fixture
        .rpc(&broker, call(&broker, "new-rpc-same-effect", "queued"))
        .finish()
        .unwrap();
    assert_eq!(new["result"]["isError"], true);
    assert!(new["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("PREVIOUS_RESULT_UNKNOWN"));
    assert_eq!(fixture.effects(), 1);
    assert!(broker.finish().unwrap_err().contains("UNKNOWN"));
}

fn stdio_invocation(fixture: &Fixture, cancel_after_send: bool) -> capabilities::McpInvocation {
    let mut env = BTreeMap::new();
    env.insert(
        "BROKER031_STDIO_DB".into(),
        fixture.db_path.to_string_lossy().into_owned(),
    );
    env.insert(
        "BROKER031_STDIO_CANCEL".into(),
        cancel_after_send.to_string(),
    );
    capabilities::McpInvocation::Stdio {
        command: std::env::current_exe()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        args: vec![
            "--ignored".into(),
            "--exact".into(),
            STDIO_TEST.into(),
            "--nocapture".into(),
        ],
        env,
    }
}

#[test]
fn real_stdio_broker_uses_production_client_and_preserves_one_time_approval() {
    let fixture = Fixture::new("default");
    let broker = fixture.start(stdio_invocation(&fixture, false));
    let pending = fixture.rpc(&broker, call(&broker, "stdio-approved", "queued"));
    let approval = fixture.pending();
    assert_eq!(fixture.effects(), 0);
    fixture.decide(&approval, "approved");
    let response = pending.finish().unwrap();
    assert_eq!(response["result"]["isError"], false);
    assert_eq!(fixture.effects(), 1);
    assert_eq!(fixture.states().last().unwrap()["state"], "completed");
    broker.finish().unwrap();
}

#[test]
fn real_stdio_cancel_after_send_reaps_transport_and_keeps_unknown_effect() {
    let fixture = Fixture::new("agent");
    let broker = fixture.start(stdio_invocation(&fixture, true));
    let pending = fixture.rpc(&broker, call(&broker, "stdio-cancelled", "queued"));
    let end = WallInstant::now() + Duration::from_secs(4);
    while fixture.effects() == 0 {
        assert!(WallInstant::now() < end);
        thread::sleep(Duration::from_millis(5));
    }
    fixture.stop.send(true).unwrap();
    let _ = pending.finish();
    assert!(broker.finish().unwrap_err().contains("UNKNOWN"));
    let states = fixture.states();
    assert_eq!(states.last().unwrap()["state"], "unknown");
    assert_eq!(states.last().unwrap()["localTransportFinished"], true);
    assert_eq!(fixture.effects(), 1);
}

#[test]
fn real_platform_node_business_grants_hashes_and_waiting_tool_disable() {
    // The global platform DB is process-scoped. Run this case in a dedicated
    // libtest subprocess with an explicitly owned data root so parallel ordinary
    // tests and the user's settings cannot be read or replaced.
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(crate::models::new_id("broker031-platform"));
    std::fs::create_dir(&root).unwrap();
    std::fs::write(
        root.join(".owned-platform-fixture"),
        "broker031-isolated-platform",
    )
    .unwrap();
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", PLATFORM_TEST, "--nocapture"])
        .env("BROKER031_PLATFORM_ROOT", &root)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "real platform fixture failed; evidence root {}\nstdout {}\nstderr {}",
        root.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        std::fs::read_to_string(root.join(".owned-platform-fixture")).unwrap(),
        "broker031-isolated-platform"
    );
    std::fs::remove_dir_all(root).unwrap();
}

fn platform_call(name: &str, id: &str, args: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}})
}

/// Dedicated process for real NodePlatformTools business execution. There is no
/// early-return opt-in path; missing the isolated root is an explicit failure.
#[test]
#[ignore = "Node platform isolated subprocess; exercised by real_platform_node_business_grants_hashes_and_waiting_tool_disable"]
fn platform_business_fixture_process() {
    let root = PathBuf::from(
        std::env::var("BROKER031_PLATFORM_ROOT").expect("explicit platform test root"),
    );
    let fixture = Fixture::with_schema("default", Some(root));
    let data = fixture.root.join("private-data");
    let ctx = crate::commands::ai_tools::ToolContext {
        project_id: Some("p".into()),
        data_dir: data,
        execution_feature_id: None,
        session_id: None,
    };
    let directory = fixture.root.join("library");
    std::fs::create_dir(&directory).unwrap();
    let lib = crate::commands::knowledge::kb_save_inner(
        "isolated node library",
        &directory.to_string_lossy(),
    )
    .unwrap();
    crate::commands::knowledge::kb_grant_permissions_set("p".into(), lib.clone(), true, true, true)
        .unwrap();
    let note = crate::commands::knowledge::kb_create_markdown(
        lib.clone(),
        String::new(),
        "verified.md".into(),
        "# Verified\nnode needle original".into(),
    )
    .unwrap();
    let hash = note.hash.clone().unwrap();
    let path = directory.join(&note.relative_uri);
    let node_call = |name: &str, args: Value| {
        crate::commands::ai_tools::node_platform_call(&ctx, name, &args, false, &|| Ok(()))
    };
    assert!(node_call("create_project", json!({"name":"forbidden"})).is_err());
    let mut foreign_ctx = ctx.clone();
    foreign_ctx.project_id = Some("q".into());
    assert!(crate::commands::ai_tools::node_platform_call(
        &foreign_ctx,
        "knowledge_update",
        &json!({"libraryId":lib,"noteId":note.note_id,"expectedHash":hash,"requestId":"foreign","content":"must not write"}),
        false,
        &|| Ok(()),
    ).is_err());
    let stale = node_call("knowledge_update",json!({"libraryId":lib,"noteId":note.note_id,"expectedHash":"sha256:old","requestId":"stale-hash","content":"must not write"})).unwrap();
    assert_eq!(stale["isError"], true);
    assert_eq!(
        stale["structuredContent"]["failureCode"],
        "STALE_TARGET_HASH"
    );
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "# Verified\nnode needle original"
    );
    let search = node_call("knowledge_search", json!({"query":"node needle"})).unwrap();
    let search: Value =
        serde_json::from_str(search["content"][0]["text"].as_str().unwrap()).unwrap();
    let hit = search["hits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|hit| hit["noteId"] == note.note_id)
        .expect("real indexed knowledge hit");
    let hit_ref = hit["hitRef"].as_str().unwrap().to_owned();
    std::fs::write(&path, "source changed outside node").unwrap();
    assert!(
        node_call("knowledge_read", json!({"libId":lib,"hitRef":hit_ref}))
            .unwrap_err()
            .contains("SOURCE_CHANGED")
    );
    std::fs::write(&path, "# Verified\nnode needle original").unwrap();
    crate::commands::knowledge::kb_grant_permissions_set(
        "p".into(),
        lib.clone(),
        true,
        false,
        false,
    )
    .unwrap();
    assert!(node_call("knowledge_update",json!({"libraryId":lib,"noteId":note.note_id,"expectedHash":hash,"requestId":"no-write-grant","content":"must not write"})).is_err());
    crate::commands::knowledge::kb_grant_permissions_set("p".into(), lib.clone(), true, true, true)
        .unwrap();
    let platform = super::super::NodePlatformTools::new("p", false).unwrap();
    let broker = start_with(
        fixture.source.clone(),
        Arc::new(ProductionInvoker(capabilities::McpInvocation::Http {
            url: "http://127.0.0.1:1/never-used".into(),
            bearer: None,
            allow_insecure_local_tls: false,
        })),
        fixture.authority.clone(),
        &fixture.config,
        &fixture.root.join("workspace"),
        false,
        Instant::now() + Duration::from_secs(30),
        fixture.cancel.clone(),
        Some(platform),
    )
    .unwrap();
    let update = platform_call(
        "knowledge_update",
        "platform-one",
        json!({"libraryId":lib,"noteId":note.note_id,
        "expectedHash":hash,"requestId":"allowed-update","content":"# Verified\nnode needle updated"}),
    );
    let pending = fixture.rpc(&broker, update);
    let approval = fixture.pending();
    assert_eq!(approval.tool_name, "platform:knowledge_update");
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "# Verified\nnode needle original"
    );
    fixture.decide(&approval, "approved");
    let response = pending.finish().unwrap();
    assert_eq!(response["result"]["isError"], false, "{response}");
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "# Verified\nnode needle updated"
    );
    let current = node_call("knowledge_read", json!({"libId":lib,"noteId":note.note_id})).unwrap()
        ["structuredContent"]["hash"]
        .clone();
    for global in [false, true] {
        let request = platform_call(
            "knowledge_update",
            if global {
                "global-disable"
            } else {
                "single-disable"
            },
            json!({"libraryId":lib,"noteId":note.note_id,
            "expectedHash":current,"requestId":if global {"global-disabled-update"} else {"single-disabled-update"},"content":"must not write"}),
        );
        let pending = fixture.rpc(&broker, request);
        let approval = fixture.pending();
        fixture.source.with_conn(|conn| {
            if global {conn.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','aiTools.enabled','0',0)",[]).map_err(|e|e.to_string())?;}
            else {conn.execute("INSERT INTO capability(id,kind,name,risk,enabled,builtin,createdAt) VALUES('knowledge.update','tool','knowledge.update','medium',0,1,0)",[]).map_err(|e|e.to_string())?;}
            Ok(())
        }).unwrap();
        fixture.decide(&approval, "approved");
        let reply = pending.finish().unwrap();
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "# Verified\nnode needle updated"
        );
        fixture.source.with_conn(|conn| {
            if global {conn.execute("DELETE FROM setting_default WHERE scope='global' AND key='aiTools.enabled'",[]).map_err(|e|e.to_string())?;}
            else {conn.execute("DELETE FROM capability WHERE id='knowledge.update'",[]).map_err(|e|e.to_string())?;}
            Ok(())
        }).unwrap();
    }
    broker.finish().unwrap();
    // Requirement CAS and overlapping library-write grants go through the Node
    // wrapper too, rather than using an unbound legacy trusted invocation.
    let epic = node_call(
        "write_requirement_doc",
        json!({"kind":"epic","title":"node objective","content":"original objective"}),
    )
    .unwrap();
    let epic: Value = serde_json::from_str(epic["content"][0]["text"].as_str().unwrap()).unwrap();
    let requirement = PathBuf::from(epic["sourceUri"].as_str().unwrap());
    assert!(node_call(
        "write_requirement_doc",
        json!({"kind":"epic","entityId":epic["entityId"],"title":"node objective",
        "expectedDocumentHash":"sha256:stale","content":"must not overwrite"})
    )
    .unwrap_err()
    .contains("DOCUMENT_CHANGED"));
    let protected = crate::commands::knowledge::kb_save_inner(
        "protected requirement",
        &requirement.parent().unwrap().to_string_lossy(),
    )
    .unwrap();
    assert!(node_call(
        "write_requirement_doc",
        json!({"kind":"epic","entityId":epic["entityId"],"title":"node objective",
        "expectedDocumentHash":epic["documentHash"],"content":"must not overwrite"})
    )
    .is_err());
    crate::commands::knowledge::kb_grant_permissions_set(
        "p".into(),
        protected.clone(),
        true,
        false,
        false,
    )
    .unwrap();
    assert!(node_call(
        "write_requirement_doc",
        json!({"kind":"epic","entityId":epic["entityId"],"title":"node objective",
        "expectedDocumentHash":epic["documentHash"],"content":"must not overwrite"})
    )
    .unwrap_err()
    .contains("KNOWLEDGE_DENIED"));
    assert!(std::fs::read_to_string(requirement)
        .unwrap()
        .contains("original objective"));
    assert_eq!(
        crate::db::conn()
            .unwrap()
            .as_ref()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM session", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0,
        "node identity never fabricates a chat session"
    );
}

/// Explicit child-process fixture, never counted as a skipped opt-in acceptance
/// pass. The two tests above launch this exact ignored test as a stdio server.
#[test]
#[ignore = "MCP stdio subprocess fixture; run only via the real broker transport tests"]
fn stdio_fixture_process() {
    let path = std::env::var("BROKER031_STDIO_DB")
        .expect("isolated stdio fixture must be explicitly bound");
    let cancel = std::env::var("BROKER031_STDIO_CANCEL").unwrap() == "true";
    let conn = Connection::open(&path).unwrap();
    conn.busy_timeout(Duration::from_secs(2)).unwrap();
    let source = OwnDb(Mutex::new(Some(conn)));
    let input = std::io::stdin();
    let mut output = std::io::stdout().lock();
    // libtest may print its case prefix without a newline under --nocapture.
    // Separate it before the first protocol frame; subsequent frames are raw.
    writeln!(output).unwrap();
    output.flush().unwrap();
    for line in input.lock().lines() {
        let message: Value = serde_json::from_str(&line.unwrap()).unwrap();
        if message["method"] == "notifications/cancelled" {
            break;
        }
        if cancel && message["method"] == "tools/call" {
            external_dispatch(&source, &message, Behavior::Disconnect, None).unwrap();
            continue;
        }
        let result = external_dispatch(&source, &message, Behavior::Apply, None).unwrap();
        if message.get("id").is_none() {
            continue;
        }
        writeln!(
            output,
            "{}",
            json!({"jsonrpc":"2.0","id":message["id"],"result":result})
        )
        .unwrap();
        output.flush().unwrap();
    }
}
