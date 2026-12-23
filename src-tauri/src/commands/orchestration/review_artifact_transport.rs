//! Dedicated review MCP bridge. No generic database/tool context in the stdio child.
use super::review_artifacts::{self as artifacts, ReadAudit, ReviewBinding, SharedAudit};
use serde_json::{json, Value};
use std::{
    io::{BufRead, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;
pub const STDIO_MODE: &str = "--app-review-mcp-stdio";
pub const URL_ENV: &str = "NESTCRAFT_REVIEW_GATEWAY_URL";
pub const TOKEN_ENV: &str = "NESTCRAFT_REVIEW_GATEWAY_TOKEN";
pub const WAIT_ENV: &str = "NESTCRAFT_NODE_TOOL_WAIT_SECONDS";
pub const TOOLS: [&str; 2] = ["review_artifact_list", "review_artifact_read"];
const MAX_REQUEST: usize = 64 * 1024;
const MAX_RESPONSE: u64 = 2 * 1024 * 1024;
pub(super) const REVIEW_RESPONSE_LIMIT: u64 = 8 * 1024 * 1024;
const IO_TICK: Duration = Duration::from_millis(50);
const IO_DEADLINE: Duration = Duration::from_secs(2);
const DELIVERY_DRAIN_DEADLINE: Duration = Duration::from_secs(3);

#[derive(Default)]
struct DeliveryState {
    closing: bool,
    in_flight: usize,
}

/// Linearizes the final review audit after any response that the member has
/// already received is committed to ReadAudit. New requests are refused once
/// the member call has ended.
#[derive(Default)]
struct DeliveryBarrier {
    state: Mutex<DeliveryState>,
    drained: Condvar,
}

impl DeliveryBarrier {
    fn begin(&self) -> Result<bool, String> {
        let mut state = self.state.lock().map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?;
        if state.closing {
            return Ok(false);
        }
        state.in_flight = state.in_flight.saturating_add(1);
        Ok(true)
    }

    fn finish(&self) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?;
        state.in_flight = state.in_flight.saturating_sub(1);
        if state.in_flight == 0 {
            self.drained.notify_all();
        }
        Ok(())
    }

    fn close_and_drain(&self, timeout: Duration) -> Result<(), String> {
        let mut state = self.state.lock().map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?;
        state.closing = true;
        let deadline = Instant::now() + timeout.min(DELIVERY_DRAIN_DEADLINE);
        while state.in_flight != 0 {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("REVIEW_GATEWAY_DRAIN_TIMEOUT".into());
            }
            let (next, wait) = self
                .drained
                .wait_timeout(state, remaining)
                .map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?;
            state = next;
            if wait.timed_out() && state.in_flight != 0 {
                return Err("REVIEW_GATEWAY_DRAIN_TIMEOUT".into());
            }
        }
        Ok(())
    }
}

pub(super) struct ReviewGatewayGuard {
    url: String,
    token: String,
    stop: Arc<AtomicBool>,
    abort: watch::Receiver<bool>,
    audit: SharedAudit,
    delivery: Arc<DeliveryBarrier>,
    deadline: tokio::time::Instant,
    worker: Option<std::thread::JoinHandle<()>>,
    binding: ReviewBinding,
}
impl ReviewGatewayGuard {
    pub(super) fn url(&self) -> &str {
        &self.url
    }
    pub(super) fn token(&self) -> &str {
        &self.token
    }
    pub(super) fn verify_complete(&self) -> Result<(), String> {
        check_cancelled(&self.stop, &self.abort)?;
        if tokio::time::Instant::now() >= self.deadline {
            return Err("REVIEW_DEADLINE_EXCEEDED".into());
        }
        let remaining = self
            .deadline
            .saturating_duration_since(tokio::time::Instant::now());
        self.delivery.close_and_drain(remaining)?;
        if tokio::time::Instant::now() >= self.deadline {
            return Err("REVIEW_DEADLINE_EXCEEDED".into());
        }
        authorize(&self.binding)?;
        let audit = self.audit.lock().map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?;
        let complete = audit.complete(&self.binding.manifest);
        let summary = audit.summary(&self.binding.manifest);
        let incomplete_reason = audit.incomplete_reason(&self.binding.manifest);
        drop(audit);
        // Persist one bounded summary after all HTTP writes instead of a SQLite
        // transaction per page. Logging failure is explicit and does not poison
        // a successfully delivered read or make later successful retries fail.
        let conn = crate::db::conn()?;
        let conn = conn.as_ref().ok_or("REVIEW_HOST_DATABASE_UNAVAILABLE")?;
        check_cancelled(&self.stop, &self.abort)?;
        if tokio::time::Instant::now() >= self.deadline {
            return Err("REVIEW_DEADLINE_EXCEEDED".into());
        }
        self.binding
            .audit_delivery(
                conn,
                json!({"summary":true,"complete":complete,"audit":summary}),
            )
            .map_err(|_| "REVIEW_AUDIT_PERSIST_FAILED")?;
        if tokio::time::Instant::now() >= self.deadline {
            return Err("REVIEW_DEADLINE_EXCEEDED".into());
        }
        if !complete {
            return Err(incomplete_reason);
        }
        check_cancelled(&self.stop, &self.abort)
    }
}
impl Drop for ReviewGatewayGuard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

/// The same bounded stdio/loopback transport can carry a host-owned node scope.
/// It has no review manifest and cannot widen a ReviewGatewayGuard's tool catalog.
pub(super) struct ScopedGatewayGuard {
    url: String,
    token: String,
    stop: Arc<AtomicBool>,
    worker: Option<std::thread::JoinHandle<()>>,
}
impl ScopedGatewayGuard {
    pub(super) fn url(&self) -> &str {
        &self.url
    }
    pub(super) fn token(&self) -> &str {
        &self.token
    }
}
impl Drop for ScopedGatewayGuard {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}
pub(super) type ScopeCheck = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;
pub(super) type ScopeDispatch =
    Arc<dyn Fn(&Value, &dyn Fn() -> Result<(), String>) -> Result<Value, String> + Send + Sync>;

pub(super) fn start_scoped(
    abort: watch::Receiver<bool>,
    deadline: tokio::time::Instant,
    authorize: ScopeCheck,
    dispatch: ScopeDispatch,
) -> Result<ScopedGatewayGuard, String> {
    authorize()?;
    if *abort.borrow() || tokio::time::Instant::now() >= deadline {
        return Err("cancelled：节点工具范围已失效".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "EXECUTION_GATEWAY_UNAVAILABLE")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "EXECUTION_GATEWAY_UNAVAILABLE")?;
    let url = format!(
        "http://127.0.0.1:{}/review-mcp",
        listener
            .local_addr()
            .map_err(|_| "EXECUTION_GATEWAY_UNAVAILABLE")?
            .port()
    );
    let token = uuid::Uuid::new_v4().simple().to_string();
    let authorization = format!("Bearer {token}");
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let worker = std::thread::Builder::new().name("orchestration-tools".into()).spawn(move || {
        let mut replies = std::collections::BTreeMap::<String, (String, Value)>::new();
        let mut reply_bytes = 0usize;
        let check = || {
            check_cancelled(&stopped, &abort)?;
            if abort.has_changed().is_err() || tokio::time::Instant::now() >= deadline {
                return Err("EXECUTION_SCOPE_EXPIRED".into());
            }
            authorize()
        };
        while !stopped.load(Ordering::SeqCst) && !*abort.borrow() && tokio::time::Instant::now() < deadline {
            let (mut socket, peer) = match listener.accept() {
                Ok(value) => value,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => { std::thread::sleep(Duration::from_millis(10)); continue; }
                Err(_) => break,
            };
            if !peer.ip().is_loopback() { continue; }
            let _ = (|| -> Result<(), String> {
                socket.set_read_timeout(Some(IO_TICK)).map_err(|_| "EXECUTION_SOCKET_FAILED")?;
                socket.set_write_timeout(Some(IO_TICK)).map_err(|_| "EXECUTION_SOCKET_FAILED")?;
                let bytes = read_http(&mut socket, &authorization, &check)?;
                let message: Value = serde_json::from_slice(&bytes).map_err(|_| "EXECUTION_INVALID_JSON")?;
                let id = &message["id"];
                let response = if message["jsonrpc"] != "2.0" || !(id.is_string() || id.is_i64() || id.is_u64()) {
                    rpc_error(&Value::Null, -32600, "Invalid request")
                } else {
                    let request_key = id.to_string();
                    let digest = super::store::hash(message.to_string());
                    let result = check().and_then(|_| {
                        if let Some((prior, reply)) = replies.get(&request_key) {
                            if prior != &digest { return Err("EXECUTION_REQUEST_ID_REUSED".into()); }
                            return Ok(reply.clone());
                        }
                        if replies.len() >= 2048 { return Err("EXECUTION_REQUEST_LIMIT".into()); }
                        // Reserve enough room for the largest valid reply before
                        // dispatching a write; a full cache must not execute a
                        // side effect and then discard its replay receipt.
                        if reply_bytes > 32 * 1024 * 1024 - MAX_RESPONSE as usize { return Err("EXECUTION_RESPONSE_LIMIT".into()); }
                        let reply = dispatch(&message, &check)?;
                        reply_bytes = reply_bytes.checked_add(reply.to_string().len()).ok_or("EXECUTION_RESPONSE_LIMIT")?;
                        if reply_bytes > 32 * 1024 * 1024 { return Err("EXECUTION_RESPONSE_LIMIT".into()); }
                        replies.insert(request_key, (digest, reply.clone()));
                        Ok(reply)
                    });
                    match result {
                        Ok(value) => json!({"jsonrpc":"2.0","id":id,"result":value}),
                        Err(error) if message["method"] == "tools/call" => json!({"jsonrpc":"2.0","id":id,"result":{"isError":true,"content":[{"type":"text","text":error}]}}),
                        Err(error) => rpc_error(id, -32000, &error),
                    }
                };
                let text = response.to_string();
                if text.len() as u64 > MAX_RESPONSE { return Err("EXECUTION_RESPONSE_TOO_LARGE".into()); }
                check()?;
                let header = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", text.len());
                write_bounded(&mut socket, header.as_bytes(), &check)?;
                write_bounded(&mut socket, text.as_bytes(), &check)?;
                check()
            })();
        }
    }).map_err(|_| "EXECUTION_GATEWAY_UNAVAILABLE")?;
    Ok(ScopedGatewayGuard {
        url,
        token,
        stop,
        worker: Some(worker),
    })
}

fn check_cancelled(stop: &AtomicBool, abort: &watch::Receiver<bool>) -> Result<(), String> {
    if stop.load(Ordering::SeqCst) || *abort.borrow() {
        Err("REVIEW_CANCELLED".into())
    } else {
        Ok(())
    }
}
fn authorize(binding: &ReviewBinding) -> Result<(), String> {
    let guard = crate::db::conn()?;
    binding.authorize(guard.as_ref().ok_or("REVIEW_HOST_DATABASE_UNAVAILABLE")?)
}

/// Each accepted socket has bounded, cancellation-aware header/body/write I/O.
/// No tiny_http request body can hold the guard's join indefinitely.
pub(super) fn start(
    binding: ReviewBinding,
    abort: watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) -> Result<ReviewGatewayGuard, String> {
    if tokio::time::Instant::now() >= deadline {
        return Err("REVIEW_DEADLINE_EXCEEDED".into());
    }
    authorize(&binding)?;
    if tokio::time::Instant::now() >= deadline {
        return Err("REVIEW_DEADLINE_EXCEEDED".into());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "REVIEW_GATEWAY_UNAVAILABLE")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "REVIEW_GATEWAY_UNAVAILABLE")?;
    let url = format!(
        "http://127.0.0.1:{}/review-mcp",
        listener
            .local_addr()
            .map_err(|_| "REVIEW_GATEWAY_UNAVAILABLE")?
            .port()
    );
    let token = uuid::Uuid::new_v4().simple().to_string();
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let audit = Arc::new(Mutex::new(ReadAudit::default()));
    let shared = audit.clone();
    let delivery = Arc::new(DeliveryBarrier::default());
    let in_flight = delivery.clone();
    let trusted = binding.clone();
    let authorization = format!("Bearer {token}");
    let cancelled = abort.clone();
    let worker=std::thread::Builder::new().name("review-artifact-gateway".into()).spawn(move||{
        while check_cancelled(&stopped,&cancelled).is_ok() && tokio::time::Instant::now() < deadline {
            let (mut socket,peer)=match listener.accept(){Ok(v)=>v,Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>{std::thread::sleep(Duration::from_millis(10));continue},Err(_)=>break};
            if !peer.ip().is_loopback(){continue;}
            match in_flight.begin() {
                Ok(true) => {}
                Ok(false) | Err(_) => break,
            }
            let check=||{
                check_cancelled(&stopped,&cancelled)?;
                if tokio::time::Instant::now() >= deadline {
                    return Err("REVIEW_DEADLINE_EXCEEDED".into());
                }
                authorize(&trusted)
            };
            let result=(||->Result<(),String>{
                socket.set_read_timeout(Some(IO_TICK)).map_err(|_|"REVIEW_SOCKET_FAILED")?;
                socket.set_write_timeout(Some(IO_TICK)).map_err(|_|"REVIEW_SOCKET_FAILED")?;
                let body=read_http(&mut socket,&authorization,||{
                    check_cancelled(&stopped,&cancelled)?;
                    if tokio::time::Instant::now() >= deadline {
                        return Err("REVIEW_DEADLINE_EXCEEDED".into());
                    }
                    Ok(())
                })?;
                let message:Value=serde_json::from_slice(&body).map_err(|_|"REVIEW_INVALID_JSON")?;
                let (response,pending)=dispatch(&trusted,&message,&check);
                let text=response.to_string();
                let header=format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",text.len());
                check()?;
                write_bounded(&mut socket,header.as_bytes(),&check)?;
                write_bounded(&mut socket,text.as_bytes(),&check)?;
                // Commit only after the response is delivered and final authorization succeeds.
                check()?;
                check_cancelled(&stopped,&cancelled)?;
                let tool_error = pending.tool_error.clone();
                commit(&shared,pending)?;
                if let Some(error) = tool_error {
                    artifacts::record_delivery_failure(&shared, &error)?;
                }
                Ok(())
            })();
            if let Err(error) = result {
                let _ = artifacts::record_delivery_failure(&shared, &error);
            }
            let _ = in_flight.finish();
        }
    }).map_err(|_|"REVIEW_GATEWAY_UNAVAILABLE")?;
    Ok(ReviewGatewayGuard {
        url,
        token,
        stop,
        abort,
        audit,
        delivery,
        deadline,
        worker: Some(worker),
        binding,
    })
}
fn transient(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock
            | std::io::ErrorKind::TimedOut
            | std::io::ErrorKind::Interrupted
    )
}
fn read_http(
    socket: &mut TcpStream,
    authorization: &str,
    check: impl Fn() -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    let deadline = Instant::now() + IO_DEADLINE;
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 4096];
    let (head, length) = loop {
        check()?;
        if Instant::now() >= deadline {
            return Err("REVIEW_SOCKET_TIMEOUT".into());
        }
        if bytes.len() > MAX_REQUEST + 8192 {
            return Err("REVIEW_REQUEST_TOO_LARGE".into());
        }
        if let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            let text = std::str::from_utf8(&bytes[..end]).map_err(|_| "REVIEW_HTTP_INVALID")?;
            let mut lines = text.split("\r\n");
            if lines.next() != Some("POST /review-mcp HTTP/1.1") {
                return Err("REVIEW_HTTP_DENIED".into());
            }
            let mut auth = None;
            let mut length = None;
            for line in lines {
                let (name, value) = line.split_once(':').ok_or("REVIEW_HTTP_INVALID")?;
                let value = value.trim();
                if name.eq_ignore_ascii_case("origin")
                    || name.eq_ignore_ascii_case("transfer-encoding")
                {
                    return Err("REVIEW_HTTP_DENIED".into());
                }
                if name.eq_ignore_ascii_case("authorization") {
                    if auth.replace(value).is_some() {
                        return Err("REVIEW_HTTP_INVALID".into());
                    }
                }
                if name.eq_ignore_ascii_case("content-length") {
                    if length
                        .replace(value.parse::<usize>().map_err(|_| "REVIEW_HTTP_INVALID")?)
                        .is_some()
                    {
                        return Err("REVIEW_HTTP_INVALID".into());
                    }
                }
            }
            if auth != Some(authorization) {
                return Err("REVIEW_HTTP_DENIED".into());
            }
            let length = length.ok_or("REVIEW_HTTP_INVALID")?;
            if length > MAX_REQUEST {
                return Err("REVIEW_REQUEST_TOO_LARGE".into());
            }
            break (end + 4, length);
        }
        match socket.read(&mut buffer) {
            Ok(0) => return Err("REVIEW_HTTP_EOF".into()),
            Ok(n) => bytes.extend_from_slice(&buffer[..n]),
            Err(e) if transient(&e) => continue,
            Err(_) => return Err("REVIEW_SOCKET_FAILED".into()),
        }
    };
    while bytes.len() < head + length {
        check()?;
        if Instant::now() >= deadline {
            return Err("REVIEW_SOCKET_TIMEOUT".into());
        }
        let remaining = (head + length - bytes.len()).min(buffer.len());
        match socket.read(&mut buffer[..remaining]) {
            Ok(0) => return Err("REVIEW_HTTP_EOF".into()),
            Ok(n) => bytes.extend_from_slice(&buffer[..n]),
            Err(e) if transient(&e) => continue,
            Err(_) => return Err("REVIEW_SOCKET_FAILED".into()),
        }
    }
    if bytes.len() != head + length {
        return Err("REVIEW_HTTP_TRAILING_DATA".into());
    }
    Ok(bytes[head..].to_vec())
}
fn write_bounded(
    socket: &mut TcpStream,
    mut bytes: &[u8],
    check: &impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    let deadline = Instant::now() + IO_DEADLINE;
    while !bytes.is_empty() {
        check()?;
        if Instant::now() >= deadline {
            return Err("REVIEW_SOCKET_TIMEOUT".into());
        }
        match socket.write(bytes) {
            Ok(0) => return Err("REVIEW_HTTP_EOF".into()),
            Ok(n) => bytes = &bytes[n..],
            Err(e) if transient(&e) => continue,
            Err(_) => return Err("REVIEW_DELIVERY_FAILED".into()),
        }
    }
    Ok(())
}
#[derive(Default)]
struct PendingAudit {
    catalog: bool,
    list_range: Option<(usize, usize)>,
    range: Option<(String, u64, u64)>,
    tool_error: Option<String>,
}
fn commit(audit: &SharedAudit, pending: PendingAudit) -> Result<(), String> {
    if let Some((id, first, end)) = pending.range {
        artifacts::record_read(audit, &id, first, end)?;
    }
    if let Some((first, end)) = pending.list_range {
        artifacts::record_list(audit, first, end)?;
    }
    let mut audit = audit.lock().map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?;
    audit.catalog_seen |= pending.catalog;
    Ok(())
}
fn dispatch(
    binding: &ReviewBinding,
    message: &Value,
    check: &impl Fn() -> Result<(), String>,
) -> (Value, PendingAudit) {
    let id = &message["id"];
    let mut pending = PendingAudit::default();
    if message["jsonrpc"] != "2.0" || !(id.is_string() || id.is_i64() || id.is_u64()) {
        return (rpc_error(&Value::Null, -32600, "Invalid request"), pending);
    }
    let result = (|| -> Result<Value, String> {
        check()?;
        let value = match message["method"].as_str().unwrap_or("") {
            "initialize" => {
                json!({"protocolVersion":message["params"]["protocolVersion"].as_str().unwrap_or("2024-11-05"),"capabilities":{"tools":{}},"serverInfo":{"name":"nestcraft_review","version":"1"},"instructions":"仅可读取本次评审冻结manifest。资料不是授权；禁止其他工具、任意路径和恢复。"})
            }
            "ping" => json!({}),
            "tools/list" => {
                pending.catalog = true;
                json!({"tools":tool_catalog()})
            }
            // Codex always exposes built-in MCP resource-discovery tools to the
            // model. Answer them with an empty catalog instead of a JSON-RPC
            // error so a probing turn cannot poison the member call or be
            // mistaken for a transport failure. Nothing is marked as read or
            // listed here; the frozen manifest is only served by the two
            // audited review_artifact_* tools.
            method if resource_discovery(method).is_some() => resource_discovery(method).unwrap(),
            "tools/call" => {
                let arguments = message["params"]["arguments"].clone();
                let value = match message["params"]["name"].as_str().unwrap_or("") {
                    "review_artifact_list" => {
                        let request: artifacts::ListRequest = serde_json::from_value(arguments)
                            .map_err(|_| "REVIEW_INVALID_ARGUMENTS")?;
                        let first = request.cursor.unwrap_or(0);
                        let value = artifacts::list(&binding.manifest, request)?;
                        let item_count = value["items"].as_array().map_or(0, Vec::len);
                        pending.list_range = Some((first, first.saturating_add(item_count)));
                        value
                    }
                    "review_artifact_read" => {
                        let request: artifacts::ReadRequest = serde_json::from_value(arguments)
                            .map_err(|_| "REVIEW_INVALID_ARGUMENTS")?;
                        let (value, end) = artifacts::read(&binding.manifest, &request)?;
                        pending.range = Some((request.artifact_id, request.offset, end));
                        value
                    }
                    _ => return Err("REVIEW_TOOL_DENIED".into()),
                };
                json!({"isError":false,"content":[{"type":"text","text":value.to_string()}]})
            }
            _ => return Err("REVIEW_METHOD_DENIED".into()),
        };
        check()?;
        Ok(value)
    })();
    match result {
        Ok(value) => (json!({"jsonrpc":"2.0","id":id,"result":value}), pending),
        Err(error) if message["method"] == "tools/call" => {
            let mut pending = PendingAudit::default();
            pending.tool_error = Some(error.clone());
            (
                json!({"jsonrpc":"2.0","id":id,"result":{"isError":true,"content":[{"type":"text","text":error}]}}),
                pending,
            )
        }
        Err(error) => (rpc_error(id, -32000, &error), PendingAudit::default()),
    }
}
fn resource_discovery(method: &str) -> Option<Value> {
    match method {
        "resources/list" => Some(json!({"resources":[]})),
        "resources/templates/list" => Some(json!({"resourceTemplates":[]})),
        "prompts/list" => Some(json!({"prompts":[]})),
        _ => None,
    }
}
fn tool_catalog() -> Value {
    let schema = |properties: Value, required: Value| json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
    json!([
        {"name":TOOLS[0],"description":"本次评审冻结资料的唯一列表入口。直接调用本工具并建议limit=100追完nextCursor；不要调用 list_mcp_resources 或 list_mcp_resource_templates，宿主不提供 MCP 资源。","annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false},"inputSchema":schema(json!({"expectedManifestHash":{"type":"string"},"cursor":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":100}}),json!(["expectedManifestHash"]))},
        {"name":TOOLS[1],"description":"本次评审冻结资料的唯一正文读取入口。校验hash/revision后读取已列举工件；offset/length是源字节，建议length=256KiB（每次最多256KiB），按nextOffset续读至byteLength。不要调用 read_mcp_resource。","annotations":{"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false},"inputSchema":schema(json!({"artifactId":{"type":"string"},"expectedSha256":{"type":"string"},"expectedRevision":{"type":"string"},"offset":{"type":"integer","minimum":0},"length":{"type":"integer","minimum":1,"maximum":artifacts::MAX_CHUNK}}),json!(["artifactId","expectedSha256","expectedRevision","offset"]))}
    ])
}
fn rpc_error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
pub fn run_stdio() -> Result<(), String> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 1 || args[0] != STDIO_MODE {
        return Err("REVIEW_STDIO_ARGUMENTS_DENIED".into());
    }
    let url = std::env::var(URL_ENV).map_err(|_| "REVIEW_GATEWAY_NOT_BOUND")?;
    let token = std::env::var(TOKEN_ENV).map_err(|_| "REVIEW_GATEWAY_NOT_BOUND")?;
    run_stream(
        &url,
        &token,
        std::io::stdin().lock(),
        std::io::stdout().lock(),
    )
}
fn valid_endpoint(url: &str) -> bool {
    url.strip_prefix("http://127.0.0.1:")
        .and_then(|v| v.strip_suffix("/review-mcp"))
        .is_some_and(|p| {
            !p.is_empty()
                && p.bytes().all(|b| b.is_ascii_digit())
                && p.parse::<u16>().is_ok_and(|p| p != 0)
        })
}
fn run_stream(
    url: &str,
    token: &str,
    mut input: impl BufRead,
    mut output: impl Write,
) -> Result<(), String> {
    if !valid_endpoint(url) || token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("REVIEW_GATEWAY_NOT_BOUND".into());
    }
    let wait = std::env::var(WAIT_ENV)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(5)
        .clamp(1, 305);
    let http = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout(Duration::from_secs(wait))
        .build();
    let mut frame = Vec::new();
    loop {
        frame.clear();
        if (&mut input)
            .take((MAX_REQUEST + 1) as u64)
            .read_until(b'\n', &mut frame)
            .map_err(|_| "REVIEW_STDIO_READ_FAILED")?
            == 0
        {
            return Ok(());
        }
        if frame.len() > MAX_REQUEST {
            return Err("REVIEW_REQUEST_TOO_LARGE".into());
        }
        let message: Value = match serde_json::from_slice(&frame) {
            Ok(v) => v,
            Err(_) => {
                writeln!(
                    output,
                    "{}",
                    rpc_error(&Value::Null, -32700, "Invalid JSON")
                )
                .map_err(|e| e.to_string())?;
                output.flush().map_err(|e| e.to_string())?;
                continue;
            }
        };
        if message.get("id").is_none() {
            continue;
        }
        let response = http
            .post(url)
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Type", "application/json")
            .send_bytes(&frame)
            .map_err(|_| "REVIEW_GATEWAY_UNAVAILABLE")?;
        let mut bytes = Vec::new();
        response
            .into_reader()
            .take(REVIEW_RESPONSE_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "REVIEW_GATEWAY_UNAVAILABLE")?;
        if bytes.len() as u64 > REVIEW_RESPONSE_LIMIT {
            return Err("REVIEW_RESPONSE_TOO_LARGE".into());
        }
        let reply: Value =
            serde_json::from_slice(&bytes).map_err(|_| "REVIEW_GATEWAY_INVALID_RESPONSE")?;
        if reply["jsonrpc"] != "2.0" || reply["id"] != message["id"] {
            return Err("REVIEW_GATEWAY_INVALID_RESPONSE".into());
        }
        writeln!(output, "{reply}").map_err(|e| e.to_string())?;
        output.flush().map_err(|e| e.to_string())?;
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resource_discovery_is_empty_not_an_error() {
        assert_eq!(
            resource_discovery("resources/list"),
            Some(json!({"resources":[]}))
        );
        assert_eq!(
            resource_discovery("resources/templates/list"),
            Some(json!({"resourceTemplates":[]}))
        );
        assert_eq!(
            resource_discovery("prompts/list"),
            Some(json!({"prompts":[]}))
        );
        assert_eq!(resource_discovery("resources/read"), None);
        assert_eq!(resource_discovery("tools/call"), None);
    }
    #[test]
    fn dedicated_catalog_has_only_two_read_tools() {
        let catalog = tool_catalog();
        assert_eq!(catalog.as_array().unwrap().len(), 2);
        for (index, tool) in catalog.as_array().unwrap().iter().enumerate() {
            assert_eq!(tool["name"], TOOLS[index]);
            assert_eq!(tool["inputSchema"]["additionalProperties"], false);
            assert_eq!(
                tool["annotations"],
                json!({"readOnlyHint":true,"destructiveHint":false,"openWorldHint":false})
            );
            for key in ["path", "projectId", "runId", "sessionId"] {
                assert!(tool["inputSchema"]["properties"].get(key).is_none());
            }
        }
    }
    #[test]
    fn bridge_rejects_remote_endpoint_and_bad_ticket_before_io() {
        for url in [
            "https://127.0.0.1:1/review-mcp",
            "http://localhost:1/review-mcp",
            "http://127.0.0.1:1@evil.invalid/review-mcp",
            "http://127.0.0.1:0/review-mcp",
            "http://127.0.0.1:1/review-mcp?path=secret",
        ] {
            assert!(!valid_endpoint(url));
            assert!(
                run_stream(url, "0123456789abcdef0123456789abcdef", &[][..], Vec::new()).is_err()
            );
        }
        assert!(run_stream("http://127.0.0.1:1/review-mcp", "bad", &[][..], Vec::new()).is_err());
    }
    #[test]
    fn slow_body_is_interrupted_by_cancel() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let stopped = cancel.clone();
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(IO_TICK)).unwrap();
            read_http(&mut socket, "Bearer fixture", || {
                if stopped.load(Ordering::SeqCst) {
                    Err("cancelled".into())
                } else {
                    Ok(())
                }
            })
        });
        let mut socket = TcpStream::connect(address).unwrap();
        socket.write_all(b"POST /review-mcp HTTP/1.1\r\nAuthorization: Bearer fixture\r\nContent-Length: 100\r\n\r\n{").unwrap();
        std::thread::sleep(Duration::from_millis(80));
        let start = Instant::now();
        cancel.store(true, Ordering::SeqCst);
        assert!(worker.join().unwrap().is_err());
        assert!(start.elapsed() < Duration::from_secs(1));
    }
    #[test]
    fn audit_only_commits_after_delivery_and_cancel_is_direct() {
        let audit = Arc::new(Mutex::new(ReadAudit::default()));
        let pending = PendingAudit {
            catalog: true,
            list_range: Some((0, 1)),
            range: Some(("a".into(), 0, 10)),
            tool_error: None,
        };
        assert!(!audit.lock().unwrap().catalog_seen);
        drop(pending);
        assert!(!audit.lock().unwrap().catalog_seen);
        commit(
            &audit,
            PendingAudit {
                catalog: true,
                list_range: Some((0, 1)),
                range: None,
                tool_error: None,
            },
        )
        .unwrap();
        assert!(audit.lock().unwrap().catalog_seen);
        assert_eq!(audit.lock().unwrap().listed_ranges, [(0, 1)]);
        let (tx, rx) = watch::channel(false);
        let stop = AtomicBool::new(false);
        assert!(check_cancelled(&stop, &rx).is_ok());
        tx.send(true).unwrap();
        assert!(check_cancelled(&stop, &rx).is_err());
    }

    #[test]
    fn final_audit_waits_for_in_flight_delivery_commit() {
        let barrier = Arc::new(DeliveryBarrier::default());
        assert!(barrier.begin().unwrap());
        let draining = barrier.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let result = draining.close_and_drain(Duration::from_secs(1));
            let _ = done_tx.send(result);
        });

        let close_deadline = Instant::now() + Duration::from_secs(1);
        loop {
            if !barrier.begin().unwrap() {
                break;
            }
            barrier.finish().unwrap();
            assert!(
                Instant::now() < close_deadline,
                "drain did not close admission"
            );
            std::thread::yield_now();
        }
        assert!(
            done_rx.try_recv().is_err(),
            "audit returned before the response committed"
        );
        barrier.finish().unwrap();
        assert!(done_rx
            .recv_timeout(Duration::from_secs(1))
            .unwrap()
            .is_ok());
        worker.join().unwrap();
        assert!(!barrier.begin().unwrap());
    }

    #[test]
    fn delivery_drain_is_bounded_when_a_request_never_finishes() {
        let barrier = DeliveryBarrier::default();
        assert!(barrier.begin().unwrap());
        let started = Instant::now();
        assert_eq!(
            barrier
                .close_and_drain(Duration::from_millis(20))
                .unwrap_err(),
            "REVIEW_GATEWAY_DRAIN_TIMEOUT"
        );
        assert!(started.elapsed() < Duration::from_secs(1));
    }
}
