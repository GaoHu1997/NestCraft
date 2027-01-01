//! Per-attempt loopback proxy that enforces the tool surface for CLI model calls.
//!
//! The upstream endpoint and credential are resolved by the existing dispatch
//! path. This module never resolves providers, follows redirects, reads process
//! proxy settings, or exposes upstream credentials to the local CLI.

use crate::commands::model_route::ModelApi;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Read, Write},
    net::{Shutdown, SocketAddr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tokio::sync::watch;

const MAX_REQUEST: usize = 16 * 1024 * 1024;
const MAX_RESPONSE: usize = 16 * 1024 * 1024;
const MAX_HEADERS: usize = 32 * 1024;
const IO_TICK: Duration = Duration::from_millis(50);
const LOCAL_REQUEST_DEADLINE: Duration = Duration::from_secs(2);
const DROP_WAKE_TIMEOUT: Duration = Duration::from_secs(1);
const DROP_JOIN_BUDGET: Duration = Duration::from_millis(250);
const SEARCH_TOOL: &str = "search_tool";
const USE_TOOL: &str = "use_tool";
const MAX_SEARCH_QUERY: usize = 4096;
const MAX_SEARCH_LIMIT: u64 = 50;

#[derive(Default)]
struct Stats {
    requests: AtomicUsize,
    successful: AtomicUsize,
    violations: AtomicUsize,
    failures: AtomicUsize,
    rejected_routes: AtomicUsize,
    empty_connections: AtomicUsize,
    closed_after_validation: AtomicUsize,
    diagnostics: Mutex<Vec<Value>>,
}

#[derive(Default)]
struct RequestDiagnostic {
    path: &'static str,
    status: Option<u16>,
    method: String,
    raw_path: String,
}

fn diagnostic_path(path: &str) -> &'static str {
    match path {
        "/v1/chat/completions" | "/chat/completions" => "chat/completions",
        "/v1/responses" | "/responses" => "responses",
        "/v1/messages" | "/messages" => "messages",
        "/v1/models" | "/models" => "models",
        _ => "other",
    }
}

pub(super) struct ToolPolicyGateway {
    base_url: String,
    token: String,
    address: SocketAddr,
    deadline: tokio::time::Instant,
    cancel: watch::Receiver<bool>,
    stop: Arc<AtomicBool>,
    active: Arc<Mutex<Option<TcpStream>>>,
    stats: Arc<Stats>,
    worker: Option<thread::JoinHandle<()>>,
}

impl ToolPolicyGateway {
    pub(super) fn base_url(&self) -> &str {
        &self.base_url
    }

    pub(super) fn token(&self) -> &str {
        &self.token
    }

    /// Bounded technical metadata only: never request bodies, headers or secrets.
    pub(super) fn diagnostics(&self) -> Value {
        json!({"requests":self.stats.requests.load(Ordering::SeqCst),
            "successful":self.stats.successful.load(Ordering::SeqCst),
            "violations":self.stats.violations.load(Ordering::SeqCst),
            "failures":self.stats.failures.load(Ordering::SeqCst),
            "rejectedRoutes":self.stats.rejected_routes.load(Ordering::SeqCst),
            "emptyConnections":self.stats.empty_connections.load(Ordering::SeqCst),
            "closedAfterValidation":self.stats.closed_after_validation.load(Ordering::SeqCst),
            "errors":self.stats.diagnostics.lock().map(|items|items.clone()).unwrap_or_default()})
    }

    pub(super) fn verify(&self) -> Result<(), String> {
        check_live(&self.stop, &self.cancel, self.deadline)?;
        if self.stats.violations.load(Ordering::SeqCst) != 0 {
            return Err("TOOL_POLICY_VIOLATION".into());
        }
        if self.stats.failures.load(Ordering::SeqCst) != 0 {
            return Err("TOOL_POLICY_REQUEST_FAILED".into());
        }
        if self.stats.successful.load(Ordering::SeqCst) == 0 {
            return Err("TOOL_POLICY_NO_REQUEST".into());
        }
        Ok(())
    }
}

impl Drop for ToolPolicyGateway {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Ok(active) = self.active.lock() {
            if let Some(socket) = active.as_ref() {
                let _ = socket.shutdown(Shutdown::Both);
            }
        }
        // Wake the nonblocking accept loop. The endpoint is bound only to loopback.
        let _ = TcpStream::connect_timeout(&self.address, DROP_WAKE_TIMEOUT);
        if let Some(worker) = self.worker.take() {
            let started = Instant::now();
            while !worker.is_finished() && started.elapsed() < DROP_JOIN_BUDGET {
                thread::sleep(Duration::from_millis(10));
            }
            if worker.is_finished() {
                let _ = worker.join();
            }
            // A synchronous upstream read can legitimately outlive the local
            // gateway's drop budget. Dropping the handle detaches that bounded
            // worker; its socket/credential state remains owned by the worker
            // and it exits at the original request deadline.
        }
    }
}

pub(super) fn start(
    upstream_base: &str,
    upstream_token: &str,
    api: ModelApi,
    allowed_names: BTreeSet<String>,
    deadline: tokio::time::Instant,
    cancel: watch::Receiver<bool>,
) -> Result<ToolPolicyGateway, String> {
    start_with_headers(
        upstream_base,
        upstream_token,
        api,
        allowed_names,
        BTreeMap::new(),
        deadline,
        cancel,
    )
}

fn forbidden_custom_header(lower_name: &str) -> bool {
    matches!(
        lower_name,
        "host"
            | "content-length"
            | "transfer-encoding"
            | "connection"
            | "keep-alive"
            | "upgrade"
            | "te"
            | "trailer"
            | "authorization"
            | "x-api-key"
            | "anthropic-version"
            | "content-type"
            | "accept"
    )
}

fn sanitize_gateway_headers(raw: BTreeMap<String, String>) -> Vec<(String, String)> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for (name, value) in raw {
        let trimmed_name = name.trim();
        let trimmed_val = value.trim();
        if trimmed_name.is_empty()
            || !trimmed_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            || trimmed_val.contains(['\r', '\n', '\0'])
            || trimmed_val.chars().any(char::is_control)
        {
            continue;
        }
        let lower = trimmed_name.to_ascii_lowercase();
        if forbidden_custom_header(&lower) || !seen.insert(lower) {
            continue;
        }
        out.push((trimmed_name.to_owned(), trimmed_val.to_owned()));
    }
    out
}

pub(super) fn start_with_headers(
    upstream_base: &str,
    upstream_token: &str,
    api: ModelApi,
    allowed_names: BTreeSet<String>,
    custom_headers: BTreeMap<String, String>,
    deadline: tokio::time::Instant,
    cancel: watch::Receiver<bool>,
) -> Result<ToolPolicyGateway, String> {
    if upstream_token.is_empty() || upstream_token.contains(['\r', '\n']) {
        return Err("TOOL_POLICY_CONFIG_INVALID".into());
    }
    validate_upstream_base(upstream_base)?;
    check_live(&AtomicBool::new(false), &cancel, deadline)?;

    let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| "TOOL_POLICY_BIND_FAILED")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "TOOL_POLICY_BIND_FAILED")?;
    let address = listener
        .local_addr()
        .map_err(|_| "TOOL_POLICY_BIND_FAILED")?;
    let token = uuid::Uuid::new_v4().simple().to_string();
    let base_url = format!("http://127.0.0.1:{}/v1", address.port());
    let stop = Arc::new(AtomicBool::new(false));
    let active = Arc::new(Mutex::new(None));
    let stats = Arc::new(Stats::default());

    let worker_stop = stop.clone();
    let worker_active = active.clone();
    let worker_stats = stats.clone();
    let worker_cancel = cancel.clone();
    let worker_token = token.clone();
    let worker_base = upstream_base.trim_end_matches('/').to_string();
    let worker_upstream_token = upstream_token.to_string();
    let worker_headers = Arc::new(sanitize_gateway_headers(custom_headers));
    let allowed = Arc::new(allowed_names);
    let worker_allowed = allowed.clone();
    let worker = thread::Builder::new()
        .name("tool-policy-gateway".into())
        .spawn(move || {
            while check_live(&worker_stop, &worker_cancel, deadline).is_ok() {
                let (mut socket, peer) = match listener.accept() {
                    Ok(value) => value,
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    Err(_) => break,
                };
                if !peer.ip().is_loopback() {
                    let _ = socket.shutdown(Shutdown::Both);
                    continue;
                }
                let _ = socket.set_read_timeout(Some(IO_TICK));
                let _ = socket.set_write_timeout(Some(IO_TICK));
                if let Ok(mut guard) = worker_active.lock() {
                    *guard = socket.try_clone().ok();
                }
                let mut diagnostic = RequestDiagnostic::default();
                if let Err(error) = serve_one(
                    &mut socket,
                    &worker_token,
                    &worker_base,
                    &worker_upstream_token,
                    &worker_headers,
                    api,
                    &worker_allowed,
                    deadline,
                    &worker_cancel,
                    &worker_stop,
                    &worker_stats,
                    &mut diagnostic,
                ) {
                    if error == "TOOL_POLICY_EMPTY_CONNECTION" {
                        // A TCP readiness probe has submitted no HTTP request.
                        // It neither succeeds nor invalidates an actual task call.
                        worker_stats.empty_connections.fetch_add(1, Ordering::SeqCst);
                    } else {
                        worker_stats.failures.fetch_add(1, Ordering::SeqCst);
                    }
                    if let Ok(mut rows) = worker_stats.diagnostics.lock() {
                        if rows.len() < 32 {
                            let class = if error.starts_with("TOOL_POLICY_") && error.bytes().all(|byte|byte.is_ascii_uppercase() || byte == b'_') { error.as_str() } else { "TOOL_POLICY_UNKNOWN_FAILURE" };
                            rows.push(json!({"api":format!("{api:?}"),"path":diagnostic.path,"status":diagnostic.status,"class":class,
                                "method":diagnostic.method,"rawPath":diagnostic.raw_path}));
                        }
                    }
                }
                if let Ok(mut guard) = worker_active.lock() {
                    *guard = None;
                }
                let _ = socket.shutdown(Shutdown::Both);
            }
        })
        .map_err(|_| "TOOL_POLICY_THREAD_FAILED")?;

    Ok(ToolPolicyGateway {
        base_url,
        token,
        address,
        deadline,
        cancel,
        stop,
        active,
        stats,
        worker: Some(worker),
    })
}

fn validate_upstream_base(base: &str) -> Result<(), String> {
    let url = tauri::Url::parse(base.trim()).map_err(|_| "TOOL_POLICY_CONFIG_INVALID")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("TOOL_POLICY_CONFIG_INVALID".into());
    }
    Ok(())
}

fn check_live(
    stop: &AtomicBool,
    cancel: &watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) -> Result<(), String> {
    if stop.load(Ordering::SeqCst) || *cancel.borrow() {
        return Err("TOOL_POLICY_CANCELLED".into());
    }
    if cancel.has_changed().is_err() || tokio::time::Instant::now() >= deadline {
        return Err("TOOL_POLICY_EXPIRED".into());
    }
    Ok(())
}

#[derive(Debug)]
struct HttpRequest {
    method: String,
    path: String,
    headers: BTreeMap<String, String>,
    body: Vec<u8>,
}

fn read_request(
    socket: &mut TcpStream,
    stop: &AtomicBool,
    cancel: &watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) -> Result<HttpRequest, String> {
    let local_deadline = Instant::now() + LOCAL_REQUEST_DEADLINE;
    let mut bytes = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end = None;
    let mut content_length = None;
    loop {
        check_live(stop, cancel, deadline)?;
        if Instant::now() >= local_deadline {
            return Err("TOOL_POLICY_REQUEST_TIMEOUT".into());
        }
        match socket.read(&mut chunk) {
            Ok(0) => {
                return Err(if bytes.is_empty() {
                    "TOOL_POLICY_EMPTY_CONNECTION"
                } else {
                    "TOOL_POLICY_BAD_REQUEST"
                }
                .into())
            }
            Ok(count) => {
                bytes.extend_from_slice(&chunk[..count]);
                if bytes.len() > MAX_HEADERS + MAX_REQUEST {
                    return Err("TOOL_POLICY_REQUEST_TOO_LARGE".into());
                }
                if let Some(position) = find_header_end(&bytes) {
                    if position > MAX_HEADERS {
                        return Err("TOOL_POLICY_HEADERS_TOO_LARGE".into());
                    }
                    let header = std::str::from_utf8(&bytes[..position])
                        .map_err(|_| "TOOL_POLICY_BAD_REQUEST")?;
                    let (_, _, parsed_length) = parse_headers(header)?;
                    header_end = Some(position);
                    content_length = Some(parsed_length);
                    if parsed_length > MAX_REQUEST {
                        return Err("TOOL_POLICY_REQUEST_TOO_LARGE".into());
                    }
                    if bytes.len() >= position + 4 + parsed_length {
                        break;
                    }
                } else if bytes.len() > MAX_HEADERS {
                    return Err("TOOL_POLICY_HEADERS_TOO_LARGE".into());
                }
            }
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(_) => return Err("TOOL_POLICY_BAD_REQUEST".into()),
        }
    }
    let header_end = header_end.ok_or("TOOL_POLICY_BAD_REQUEST")?;
    let content_length = content_length.ok_or("TOOL_POLICY_BAD_REQUEST")?;
    let body_start = header_end + 4;
    if bytes.len() != body_start + content_length {
        return Err("TOOL_POLICY_BAD_REQUEST".into());
    }
    let header =
        std::str::from_utf8(&bytes[..header_end]).map_err(|_| "TOOL_POLICY_BAD_REQUEST")?;
    let (request_line, headers, parsed_length) = parse_headers(header)?;
    if parsed_length != content_length {
        return Err("TOOL_POLICY_BAD_REQUEST".into());
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or("TOOL_POLICY_BAD_REQUEST")?;
    let path = parts.next().ok_or("TOOL_POLICY_BAD_REQUEST")?;
    let version = parts.next().ok_or("TOOL_POLICY_BAD_REQUEST")?;
    if parts.next().is_some()
        || version != "HTTP/1.1"
        || !path.starts_with('/')
        || path.contains('?')
    {
        return Err("TOOL_POLICY_BAD_REQUEST".into());
    }
    Ok(HttpRequest {
        method: method.to_string(),
        path: path.to_string(),
        headers,
        body: bytes[body_start..].to_vec(),
    })
}

fn find_header_end(bytes: &[u8]) -> Option<usize> {
    bytes.windows(4).position(|window| window == b"\r\n\r\n")
}

fn parse_headers(header: &str) -> Result<(&str, BTreeMap<String, String>, usize), String> {
    let mut lines = header.split("\r\n");
    let first = lines.next().ok_or("TOOL_POLICY_BAD_REQUEST")?;
    let mut parsed = BTreeMap::new();
    let mut content_length = None;
    for line in lines {
        let (name, value) = line.split_once(':').ok_or("TOOL_POLICY_BAD_REQUEST")?;
        let lower = name.trim().to_ascii_lowercase();
        if lower.is_empty() || parsed.contains_key(&lower) {
            return Err("TOOL_POLICY_BAD_REQUEST".into());
        }
        let value = value.trim();
        if lower == "transfer-encoding" && !value.eq_ignore_ascii_case("identity") {
            return Err("TOOL_POLICY_BAD_REQUEST".into());
        }
        if lower == "content-length" {
            content_length = Some(
                value
                    .parse::<usize>()
                    .map_err(|_| "TOOL_POLICY_BAD_REQUEST")?,
            );
        }
        parsed.insert(lower, value.to_string());
    }
    let content_length = match content_length {
        Some(length) => length,
        None if first.starts_with("GET ") || first.starts_with("HEAD ") => 0,
        None => return Err("TOOL_POLICY_BODY_LENGTH_REQUIRED".into()),
    };
    Ok((first, parsed, content_length))
}

fn authorized(headers: &BTreeMap<String, String>, token: &str) -> bool {
    headers
        .get("authorization")
        .is_some_and(|value| value == &format!("Bearer {token}"))
        || headers.get("x-api-key").is_some_and(|value| value == token)
}

fn route(api: ModelApi, path: &str) -> Option<&'static str> {
    match (api, path) {
        (ModelApi::OpenaiChatCompletions, "/v1/chat/completions" | "/chat/completions") => {
            Some("/chat/completions")
        }
        (ModelApi::OpenaiResponses, "/v1/responses" | "/responses") => Some("/responses"),
        (ModelApi::AnthropicMessages, "/v1/messages" | "/messages") => Some("/messages"),
        _ => None,
    }
}

fn upstream_url(base: &str, api_path: &str) -> Result<String, String> {
    let mut url = tauri::Url::parse(base).map_err(|_| "TOOL_POLICY_CONFIG_INVALID")?;
    let mut base_path = url.path().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/messages", "/responses"] {
        if base_path.ends_with(suffix) {
            base_path.truncate(base_path.len() - suffix.len());
            break;
        }
    }
    if base_path.is_empty() {
        base_path = "/v1".into();
    }
    url.set_path(&format!("{base_path}{api_path}"));
    Ok(url.to_string())
}

fn qualified_wildcard_prefixes(allowed: &BTreeSet<String>) -> Vec<String> {
    allowed
        .iter()
        .filter_map(|name| {
            let prefix = name.strip_suffix('*')?;
            (prefix.starts_with("nc-") && prefix.ends_with("__")).then(|| prefix.to_owned())
        })
        .collect()
}

fn matches_qualified_wildcard(name: &str, allowed: &BTreeSet<String>) -> bool {
    qualified_wildcard_prefixes(allowed).iter().any(|prefix| {
        name.strip_prefix(prefix.as_str()).is_some_and(|rest| {
            !rest.is_empty()
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
    })
}

fn request_name_allowed(name: &str, allowed: &BTreeSet<String>) -> bool {
    allowed.contains(name) || matches_qualified_wildcard(name, allowed)
}

fn qualified_tool_names(allowed: &BTreeSet<String>) -> Vec<String> {
    allowed
        .iter()
        .filter(|name| name.starts_with("nc-") && name.contains("__") && !name.ends_with('*'))
        .cloned()
        .collect()
}

fn wrapper_allowed(name: &str, allowed: &BTreeSet<String>) -> bool {
    matches!(name, SEARCH_TOOL | USE_TOOL)
        && (!qualified_tool_names(allowed).is_empty()
            || !qualified_wildcard_prefixes(allowed).is_empty())
}

fn wrapper_schema(name: &str, allowed: &BTreeSet<String>) -> Option<Value> {
    let qualified = qualified_tool_names(allowed);
    let wildcards = qualified_wildcard_prefixes(allowed);
    if qualified.is_empty() && wildcards.is_empty() {
        return None;
    }
    match name {
        SEARCH_TOOL => Some(json!({
            "type":"object",
            "properties": {
                "query": {"type":"string", "minLength":1, "maxLength":MAX_SEARCH_QUERY},
                "limit": {"type":"integer", "minimum":1, "maximum":MAX_SEARCH_LIMIT}
            },
            "required":["query"],
            "additionalProperties":false
        })),
        USE_TOOL => Some(json!({
            "type":"object",
            "properties": {
                "tool_name": if wildcards.is_empty() {
                    json!({"type":"string", "enum":qualified})
                } else {
                    let mut branches: Vec<String> =
                        qualified.iter().map(|item| regex::escape(item)).collect();
                    for prefix in &wildcards {
                        branches.push(format!("{}[A-Za-z0-9_-]+", regex::escape(prefix)));
                    }
                    json!({"type":"string", "pattern": format!("^(?:{})$", branches.join("|"))})
                },
                // Arguments belong to the discovered MCP tool's own schema.
                // The host MCP validates those arguments before any operation.
                "tool_input": {"type":"object"}
            },
            "required":["tool_name","tool_input"],
            "additionalProperties":false
        })),
        _ => None,
    }
}

fn contains_forbidden_file_key(value: &Value) -> bool {
    match value {
        Value::Object(map) => map.iter().any(|(key, value)| {
            matches!(key.as_str(), "file" | "tool_input_file") || contains_forbidden_file_key(value)
        }),
        Value::Array(items) => items.iter().any(contains_forbidden_file_key),
        _ => false,
    }
}

fn validate_wrapper_arguments(
    name: &str,
    arguments: &Value,
    allowed: &BTreeSet<String>,
) -> Result<(), String> {
    let object = arguments.as_object().ok_or("TOOL_POLICY_MALFORMED_CALL")?;
    match name {
        SEARCH_TOOL => {
            if object.keys().any(|key| key != "query" && key != "limit") {
                return Err("TOOL_POLICY_VIOLATION".into());
            }
            let query = object
                .get("query")
                .and_then(Value::as_str)
                .ok_or("TOOL_POLICY_MALFORMED_CALL")?;
            if query.is_empty() || query.len() > MAX_SEARCH_QUERY {
                return Err("TOOL_POLICY_VIOLATION".into());
            }
            if let Some(limit) = object.get("limit") {
                let limit = limit.as_u64().ok_or("TOOL_POLICY_MALFORMED_CALL")?;
                if !(1..=MAX_SEARCH_LIMIT).contains(&limit) {
                    return Err("TOOL_POLICY_VIOLATION".into());
                }
            }
        }
        USE_TOOL => {
            if object.len() != 2 || contains_forbidden_file_key(arguments) {
                return Err("TOOL_POLICY_VIOLATION".into());
            }
            let target = object
                .get("tool_name")
                .and_then(Value::as_str)
                .ok_or("TOOL_POLICY_MALFORMED_CALL")?;
            if !target.starts_with("nc-")
                || !target.contains("__")
                || !request_name_allowed(target, allowed)
                || !object.get("tool_input").is_some_and(Value::is_object)
            {
                return Err("TOOL_POLICY_VIOLATION".into());
            }
        }
        _ => {}
    }
    Ok(())
}

fn filtered_tool(tool: &Value, api: ModelApi, allowed: &BTreeSet<String>) -> Option<Value> {
    match api {
        ModelApi::OpenaiChatCompletions => {
            if tool.get("type")?.as_str()? != "function" {
                return None;
            }
            let name = tool.pointer("/function/name")?.as_str()?;
            if !request_name_allowed(name, allowed) && !wrapper_allowed(name, allowed) {
                return None;
            }
            let mut clone = tool.clone();
            if wrapper_allowed(name, allowed) {
                clone["function"]["parameters"] = wrapper_schema(name, allowed)?;
            }
            Some(clone)
        }
        ModelApi::OpenaiResponses => match tool.get("type")?.as_str()? {
            "function" => {
                let name = tool.get("name")?.as_str()?;
                if !request_name_allowed(name, allowed) && !wrapper_allowed(name, allowed) {
                    return None;
                }
                let mut clone = tool.clone();
                if wrapper_allowed(name, allowed) {
                    clone["parameters"] = wrapper_schema(name, allowed)?;
                }
                Some(clone)
            }
            "namespace" => {
                let mut clone = tool.clone();
                let namespace = tool.get("name")?.as_str()?;
                let entries = tool.get("tools")?.as_array()?;
                let allowed_entries: Vec<Value> = entries
                    .iter()
                    .filter(|entry| {
                        entry.get("type").and_then(Value::as_str) == Some("function")
                            && entry
                                .get("name")
                                .and_then(Value::as_str)
                                .is_some_and(|name| {
                                    request_name_allowed(name, allowed)
                                        || request_name_allowed(
                                            &format!("{namespace}__{name}"),
                                            allowed,
                                        )
                                })
                    })
                    .cloned()
                    .collect();
                if allowed_entries.is_empty() {
                    return None;
                }
                clone["tools"] = json!(allowed_entries);
                Some(clone)
            }
            _ => None,
        },
        ModelApi::AnthropicMessages => {
            if tool
                .get("type")
                .and_then(Value::as_str)
                .is_some_and(|kind| kind != "function")
            {
                return None;
            }
            let name = tool.get("name")?.as_str()?;
            if !request_name_allowed(name, allowed) && !wrapper_allowed(name, allowed) {
                return None;
            }
            let mut clone = tool.clone();
            if wrapper_allowed(name, allowed) {
                clone["input_schema"] = wrapper_schema(name, allowed)?;
            }
            Some(clone)
        }
    }
}

fn tool_choice_allowed(choice: &Value, api: ModelApi, allowed: &BTreeSet<String>) -> Option<bool> {
    let name = match api {
        ModelApi::OpenaiChatCompletions => choice.pointer("/function/name").and_then(Value::as_str),
        ModelApi::OpenaiResponses | ModelApi::AnthropicMessages => {
            choice.get("name").and_then(Value::as_str)
        }
    };
    if let Some(name) = name {
        return Some(request_name_allowed(name, allowed) || wrapper_allowed(name, allowed));
    }
    choice.as_object().map(|object| {
        let kind = object
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        !matches!(kind, "auto" | "none")
    })
}

fn filter_request(
    mut value: Value,
    api: ModelApi,
    allowed: &BTreeSet<String>,
) -> Result<Value, String> {
    let object = value
        .as_object_mut()
        .ok_or("TOOL_POLICY_BAD_REQUEST_JSON")?;
    let key = match api {
        ModelApi::OpenaiChatCompletions | ModelApi::OpenaiResponses => "tools",
        ModelApi::AnthropicMessages => "tools",
    };
    let original = object.remove(key);
    let had_tools = original.is_some();
    if !had_tools && !object.contains_key("tool_choice") {
        return Ok(value);
    }
    let filtered: Vec<Value> = if let Some(tools) = original {
        let entries = tools.as_array().ok_or("TOOL_POLICY_BAD_REQUEST_JSON")?;
        entries
            .iter()
            .filter_map(|tool| filtered_tool(tool, api, allowed))
            .collect()
    } else {
        Vec::new()
    };
    let choice_allowed = object
        .get("tool_choice")
        .and_then(|choice| tool_choice_allowed(choice, api, allowed));
    if filtered.is_empty() {
        match api {
            ModelApi::AnthropicMessages => {
                object.remove("tool_choice");
            }
            ModelApi::OpenaiChatCompletions | ModelApi::OpenaiResponses => {
                object.insert("tool_choice".into(), json!("none"));
            }
        }
    } else if choice_allowed == Some(false) {
        object.insert(
            "tool_choice".into(),
            if api == ModelApi::AnthropicMessages {
                json!({"type":"auto"})
            } else {
                json!("none")
            },
        );
    }
    if had_tools && (!filtered.is_empty() || api != ModelApi::AnthropicMessages) {
        object.insert(key.into(), json!(filtered));
    }
    Ok(value)
}

fn response_tool_names(
    value: &Value,
    api: ModelApi,
    allowed: &BTreeSet<String>,
) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    match api {
        ModelApi::OpenaiChatCompletions => {
            if let Some(choices) = value.get("choices").and_then(Value::as_array) {
                for choice in choices {
                    let message = choice.get("message").or_else(|| choice.get("delta"));
                    if let Some(calls) = message
                        .and_then(|m| m.get("tool_calls"))
                        .and_then(Value::as_array)
                    {
                        for call in calls {
                            if call
                                .get("type")
                                .and_then(Value::as_str)
                                .is_some_and(|kind| kind != "function")
                            {
                                return Err("TOOL_POLICY_VIOLATION".into());
                            }
                            let name = call
                                .pointer("/function/name")
                                .and_then(Value::as_str)
                                .ok_or("TOOL_POLICY_INCOMPLETE_CALL")?;
                            if let Some(arguments) = call.pointer("/function/arguments") {
                                let arguments =
                                    arguments.as_str().ok_or("TOOL_POLICY_MALFORMED_CALL")?;
                                if wrapper_allowed(name, allowed) {
                                    let parsed: Value = serde_json::from_str(arguments)
                                        .map_err(|_| "TOOL_POLICY_INCOMPLETE_CALL")?;
                                    validate_wrapper_arguments(name, &parsed, allowed)?;
                                }
                            }
                            names.push(name.to_string());
                        }
                    }
                    if let Some(call) = message.and_then(|m| m.get("function_call")) {
                        let name = call
                            .get("name")
                            .and_then(Value::as_str)
                            .ok_or("TOOL_POLICY_INCOMPLETE_CALL")?;
                        if let Some(arguments) = call.get("arguments") {
                            let arguments =
                                arguments.as_str().ok_or("TOOL_POLICY_MALFORMED_CALL")?;
                            if wrapper_allowed(name, allowed) {
                                let parsed: Value = serde_json::from_str(arguments)
                                    .map_err(|_| "TOOL_POLICY_INCOMPLETE_CALL")?;
                                validate_wrapper_arguments(name, &parsed, allowed)?;
                            }
                        }
                        names.push(name.to_string());
                    }
                }
            }
        }
        ModelApi::OpenaiResponses => {
            if let Some(output) = value
                .pointer("/response/output")
                .or_else(|| value.get("output"))
                .and_then(Value::as_array)
            {
                for item in output {
                    let kind = item.get("type").and_then(Value::as_str).unwrap_or_default();
                    if kind == "function_call" {
                        let name = item
                            .get("name")
                            .and_then(Value::as_str)
                            .ok_or("TOOL_POLICY_INCOMPLETE_CALL")?;
                        if let Some(arguments) = item.get("arguments") {
                            let arguments =
                                arguments.as_str().ok_or("TOOL_POLICY_MALFORMED_CALL")?;
                            if wrapper_allowed(name, allowed) {
                                let parsed: Value = serde_json::from_str(arguments)
                                    .map_err(|_| "TOOL_POLICY_INCOMPLETE_CALL")?;
                                validate_wrapper_arguments(name, &parsed, allowed)?;
                            }
                        }
                        names.push(name.to_string());
                    } else if kind.ends_with("_call") || kind == "server_tool_use" {
                        return Err("TOOL_POLICY_VIOLATION".into());
                    }
                }
            }
        }
        ModelApi::AnthropicMessages => {
            if let Some(content) = value.get("content").and_then(Value::as_array) {
                for block in content {
                    let kind = block
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    if kind == "tool_use" {
                        let name = block
                            .get("name")
                            .and_then(Value::as_str)
                            .ok_or("TOOL_POLICY_INCOMPLETE_CALL")?;
                        if let Some(input) = block.get("input") {
                            if wrapper_allowed(name, allowed) {
                                validate_wrapper_arguments(name, input, allowed)?;
                            }
                        }
                        names.push(name.to_string());
                    } else if kind.contains("tool_use") || kind.ends_with("_call") {
                        return Err("TOOL_POLICY_VIOLATION".into());
                    }
                }
            }
        }
    }
    Ok(names)
}

#[derive(Default)]
struct SseState {
    terminal: bool,
    names: Vec<String>,
    chat_name_parts: BTreeMap<String, String>,
    chat_ids_by_index: BTreeMap<u64, String>,
    chat_argument_parts: BTreeMap<String, String>,
    legacy_name: String,
    legacy_arguments: String,
    anthropic_arguments: BTreeMap<String, String>,
}

fn inspect_sse(bytes: &[u8], api: ModelApi, allowed: &BTreeSet<String>) -> Result<(), String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "TOOL_POLICY_MALFORMED_STREAM")?;
    let mut state = SseState::default();
    let mut data = Vec::new();
    let mut saw_data = false;
    for line in text.split_inclusive('\n') {
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            if !data.is_empty() {
                let payload = data.join("\n");
                data.clear();
                if payload == "[DONE]" {
                    state.terminal = true;
                    continue;
                }
                saw_data = true;
                let value: Value =
                    serde_json::from_str(&payload).map_err(|_| "TOOL_POLICY_MALFORMED_STREAM")?;
                let mut complete_value = value.clone();
                if api == ModelApi::OpenaiChatCompletions {
                    if let Some(choices) = complete_value
                        .get_mut("choices")
                        .and_then(Value::as_array_mut)
                    {
                        for choice in choices {
                            if let Some(delta) =
                                choice.get_mut("delta").and_then(Value::as_object_mut)
                            {
                                delta.remove("tool_calls");
                                delta.remove("function_call");
                            }
                        }
                    }
                }
                let mut names = response_tool_names(&complete_value, api, allowed)?;
                if api == ModelApi::OpenaiChatCompletions {
                    if let Some(choices) = value.get("choices").and_then(Value::as_array) {
                        for choice in choices {
                            if let Some(calls) = choice
                                .pointer("/delta/tool_calls")
                                .and_then(Value::as_array)
                            {
                                for call in calls {
                                    let index = call.get("index").and_then(Value::as_u64);
                                    let key =
                                        if let Some(id) = call.get("id").and_then(Value::as_str) {
                                            let key = format!("id:{id}");
                                            if let Some(index) = index {
                                                state.chat_ids_by_index.insert(index, key.clone());
                                            }
                                            key
                                        } else if let Some(index) = index {
                                            state
                                                .chat_ids_by_index
                                                .get(&index)
                                                .cloned()
                                                .unwrap_or_else(|| format!("index:{index}"))
                                        } else {
                                            return Err("TOOL_POLICY_MALFORMED_STREAM".into());
                                        };
                                    if let Some(part) =
                                        call.pointer("/function/name").and_then(Value::as_str)
                                    {
                                        state
                                            .chat_name_parts
                                            .entry(key.clone())
                                            .or_default()
                                            .push_str(part);
                                    }
                                    if let Some(part) =
                                        call.pointer("/function/arguments").and_then(Value::as_str)
                                    {
                                        state
                                            .chat_argument_parts
                                            .entry(key)
                                            .or_default()
                                            .push_str(part);
                                    }
                                }
                            }
                            if let Some(part) = choice
                                .pointer("/delta/function_call/name")
                                .and_then(Value::as_str)
                            {
                                state.legacy_name.push_str(part);
                            }
                            if let Some(part) = choice
                                .pointer("/delta/function_call/arguments")
                                .and_then(Value::as_str)
                            {
                                state.legacy_arguments.push_str(part);
                            }
                        }
                    }
                } else if api == ModelApi::OpenaiResponses {
                    if value.get("type").and_then(Value::as_str)
                        == Some("response.output_item.added")
                    {
                        if let Some(item) = value.get("item") {
                            names.extend(response_tool_names(
                                &json!({"output":[item]}),
                                api,
                                allowed,
                            )?);
                        }
                    }
                } else if api == ModelApi::AnthropicMessages
                    && value.get("type").and_then(Value::as_str) == Some("content_block_start")
                {
                    if let Some(block) = value.get("content_block") {
                        match block
                            .get("type")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                        {
                            "tool_use" => names.push(
                                block
                                    .get("name")
                                    .and_then(Value::as_str)
                                    .ok_or("TOOL_POLICY_INCOMPLETE_CALL")?
                                    .to_string(),
                            ),
                            kind if kind.contains("tool_use") || kind.ends_with("_call") => {
                                return Err("TOOL_POLICY_VIOLATION".into())
                            }
                            _ => {}
                        }
                        if let Some(name) = block.get("name").and_then(Value::as_str) {
                            if wrapper_allowed(name, allowed) {
                                let initial = block
                                    .get("input")
                                    .and_then(Value::as_object)
                                    .map(|input| serde_json::to_string(input).unwrap_or_default())
                                    .unwrap_or_default();
                                state.anthropic_arguments.insert(name.to_string(), initial);
                            }
                        }
                    }
                } else if api == ModelApi::AnthropicMessages
                    && value.get("type").and_then(Value::as_str) == Some("content_block_delta")
                {
                    if let Some(part) = value.pointer("/delta/partial_json").and_then(Value::as_str)
                    {
                        if let Some(name) = value
                            .get("index")
                            .and_then(Value::as_u64)
                            .and_then(|index| state.names.get(index as usize))
                        {
                            state
                                .anthropic_arguments
                                .entry(name.clone())
                                .or_default()
                                .push_str(part);
                        }
                    }
                }
                state.names.extend(names);
                let event = value
                    .get("type")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if matches!(event, "response.completed" | "message_stop") {
                    state.terminal = true;
                }
            }
        } else if let Some(value) = line.strip_prefix("data:") {
            data.push(value.trim_start().to_string());
        }
    }
    if !data.is_empty() {
        let payload = data.join("\n");
        if payload == "[DONE]" {
            state.terminal = true;
        } else {
            let value: Value =
                serde_json::from_str(&payload).map_err(|_| "TOOL_POLICY_MALFORMED_STREAM")?;
            state
                .names
                .extend(response_tool_names(&value, api, allowed)?);
            saw_data = true;
            if matches!(
                value.get("type").and_then(Value::as_str),
                Some("response.completed" | "message_stop")
            ) {
                state.terminal = true;
            }
        }
    }
    let chat_names = state.chat_name_parts.clone();
    state
        .names
        .extend(chat_names.values().filter(|name| !name.is_empty()).cloned());
    if !state.legacy_name.is_empty() {
        state.names.push(state.legacy_name.clone());
    }
    for (key, arguments) in state.chat_argument_parts {
        if let Some(name) = state.chat_name_parts.get(&key) {
            if wrapper_allowed(name, allowed) {
                let parsed: Value =
                    serde_json::from_str(&arguments).map_err(|_| "TOOL_POLICY_INCOMPLETE_CALL")?;
                validate_wrapper_arguments(name, &parsed, allowed)?;
            }
        }
    }
    if wrapper_allowed(&state.legacy_name, allowed) && !state.legacy_arguments.is_empty() {
        let parsed: Value = serde_json::from_str(&state.legacy_arguments)
            .map_err(|_| "TOOL_POLICY_INCOMPLETE_CALL")?;
        validate_wrapper_arguments(&state.legacy_name, &parsed, allowed)?;
    }
    for (name, arguments) in state.anthropic_arguments {
        if wrapper_allowed(&name, allowed) {
            let parsed: Value =
                serde_json::from_str(&arguments).map_err(|_| "TOOL_POLICY_INCOMPLETE_CALL")?;
            validate_wrapper_arguments(&name, &parsed, allowed)?;
        }
    }
    if !saw_data || !state.terminal {
        return Err("TOOL_POLICY_INCOMPLETE_STREAM".into());
    }
    if state
        .names
        .iter()
        .any(|name| !request_name_allowed(name, allowed))
    {
        return Err("TOOL_POLICY_VIOLATION".into());
    }
    Ok(())
}

fn inspect_json_response(
    bytes: &[u8],
    api: ModelApi,
    allowed: &BTreeSet<String>,
) -> Result<(), String> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| "TOOL_POLICY_MALFORMED_RESPONSE")?;
    if value.get("error").is_some()
        || matches!(
            value.get("status").and_then(Value::as_str),
            Some("failed" | "incomplete")
        )
    {
        return Err("TOOL_POLICY_UPSTREAM_ERROR".into());
    }
    for name in response_tool_names(&value, api, allowed)? {
        if !request_name_allowed(&name, allowed) {
            return Err("TOOL_POLICY_VIOLATION".into());
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn serve_one(
    socket: &mut TcpStream,
    local_token: &str,
    upstream_base: &str,
    upstream_token: &str,
    custom_headers: &[(String, String)],
    api: ModelApi,
    allowed: &BTreeSet<String>,
    deadline: tokio::time::Instant,
    cancel: &watch::Receiver<bool>,
    stop: &AtomicBool,
    stats: &Stats,
    diagnostic: &mut RequestDiagnostic,
) -> Result<(), String> {
    let request = match read_request(socket, stop, cancel, deadline) {
        Ok(request) => request,
        Err(error) => {
            let status = if error == "TOOL_POLICY_REQUEST_TOO_LARGE" {
                413
            } else {
                400
            };
            let _ = write_local_response(
                socket,
                status,
                "application/json",
                br#"{"error":"bad request"}"#,
                stop,
                cancel,
                deadline,
            );
            return Err(error);
        }
    };
    diagnostic.path = diagnostic_path(&request.path);
    diagnostic.method = request.method.clone();
    diagnostic.raw_path = request
        .path
        .chars()
        .filter(|c| c.is_ascii_graphic())
        .take(200)
        .collect();
    if !authorized(&request.headers, local_token) {
        diagnostic.status = Some(401);
        write_local_response(
            socket,
            401,
            "application/json",
            br#"{"error":"unauthorized"}"#,
            stop,
            cancel,
            deadline,
        )?;
        // CLI liveness/readiness probes may hit the origin without model
        // credentials. The response stays denied and never reaches upstream;
        // count it as a rejected local probe, not as a task API failure.
        if matches!(request.method.as_str(), "GET" | "HEAD")
            && matches!(request.path.as_str(), "/" | "/v1/models" | "/models")
        {
            stats.rejected_routes.fetch_add(1, Ordering::SeqCst);
            return Ok(());
        }
        return Err("TOOL_POLICY_LOCAL_AUTH_FAILED".into());
    }
    if request.method != "POST" {
        diagnostic.status = Some(405);
        write_local_response(
            socket,
            405,
            "application/json",
            br#"{"error":"method not allowed"}"#,
            stop,
            cancel,
            deadline,
        )?;
        // Read-only metadata probes are denied locally, not model requests.
        // They grant no upstream access and cannot substitute for a successful
        // audited task request. Other methods remain a task failure.
        if matches!(request.method.as_str(), "GET" | "HEAD") {
            stats.rejected_routes.fetch_add(1, Ordering::SeqCst);
            return Ok(());
        }
        return Err("TOOL_POLICY_METHOD_NOT_ALLOWED".into());
    }
    let Some(api_path) = route(api, &request.path) else {
        diagnostic.status = Some(404);
        write_local_response(
            socket,
            404,
            "application/json",
            br#"{"error":"route not allowed"}"#,
            stop,
            cancel,
            deadline,
        )?;
        // Some CLI versions issue auxiliary title requests using a different
        // API. Keep those requests closed without submitting them upstream.
        // A valid task response is still required by verify(), and failures
        // on the selected task API remain fatal.
        stats.rejected_routes.fetch_add(1, Ordering::SeqCst);
        return Ok(());
    };
    let payload: Value =
        serde_json::from_slice(&request.body).map_err(|_| "TOOL_POLICY_BAD_REQUEST_JSON")?;
    let filtered = filter_request(payload, api, allowed)?;
    check_live(stop, cancel, deadline)?;
    let body = serde_json::to_vec(&filtered).map_err(|_| "TOOL_POLICY_BAD_REQUEST_JSON")?;
    if body.len() > MAX_REQUEST {
        return Err("TOOL_POLICY_REQUEST_TOO_LARGE".into());
    }
    stats.requests.fetch_add(1, Ordering::SeqCst);
    let url = upstream_url(upstream_base, api_path)?;
    let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
    if remaining.is_zero() {
        return Err("TOOL_POLICY_EXPIRED".into());
    }
    // The request deadline is the total upstream budget. Do not impose a
    // short fixed read timeout: streamed model responses commonly remain
    // active for tens of seconds. Cancellation still closes the local client
    // socket and the worker is detached after the bounded Drop join budget;
    // the bounded request deadline remains the final lifetime fence.
    let io_timeout = remaining;
    let agent = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout_connect(io_timeout.min(Duration::from_secs(2)))
        .timeout_write(io_timeout)
        .timeout_read(io_timeout)
        .timeout(io_timeout)
        .build();
    let mut outgoing = agent.post(&url);
    for (header_name, header_value) in custom_headers {
        outgoing = outgoing.set(header_name, header_value);
    }
    outgoing = outgoing
        .set("Content-Type", "application/json")
        .set("Accept", "application/json, text/event-stream");
    outgoing = match api {
        ModelApi::AnthropicMessages => outgoing
            .set("x-api-key", upstream_token)
            .set("anthropic-version", "2023-06-01"),
        ModelApi::OpenaiChatCompletions | ModelApi::OpenaiResponses => {
            outgoing.set("Authorization", &format!("Bearer {upstream_token}"))
        }
    };
    let upstream_abort = Arc::new(AtomicBool::new(false));
    let worker_abort = upstream_abort.clone();
    // ureq is synchronous. Keep it in a bounded child worker so cancellation
    // does not wait for a long model response; the child itself is bounded by
    // the original request deadline and is detached only after that fence.
    let (result_tx, result_rx) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name("tool-policy-upstream".into())
        .spawn(move || {
            if worker_abort.load(Ordering::SeqCst) {
                return;
            }
            let result = match outgoing.send_bytes(&body) {
                Ok(response) => {
                    if worker_abort.load(Ordering::SeqCst) {
                        return;
                    }
                    let status = response.status();
                    let content_type = response
                        .header("Content-Type")
                        .unwrap_or("application/json")
                        .to_ascii_lowercase();
                    let mut reader = response.into_reader();
                    let mut bytes = Vec::new();
                    let mut chunk = [0u8; 8192];
                    loop {
                        if worker_abort.load(Ordering::SeqCst)
                            || tokio::time::Instant::now() >= deadline
                        {
                            return;
                        }
                        match reader.read(&mut chunk) {
                            Ok(0) => break,
                            Ok(count) => {
                                bytes.extend_from_slice(&chunk[..count]);
                                if bytes.len() > MAX_RESPONSE {
                                    return;
                                }
                            }
                            Err(_) => return,
                        }
                    }
                    Ok((status, content_type, bytes))
                }
                Err(ureq::Error::Status(status, mut response)) => {
                    if worker_abort.load(Ordering::SeqCst) {
                        return;
                    }
                    let mut ignored = Vec::new();
                    let _ = response.into_reader().take(4096).read_to_end(&mut ignored);
                    Ok((status, "application/json".to_string(), Vec::new()))
                }
                Err(_) => Err("TOOL_POLICY_UPSTREAM_FAILED".to_string()),
            };
            let _ = result_tx.send(result);
        })
        .map_err(|_| "TOOL_POLICY_UPSTREAM_FAILED")?;
    let (status, content_type, bytes) = loop {
        if let Err(error) = check_live(stop, cancel, deadline) {
            upstream_abort.store(true, Ordering::SeqCst);
            return Err(error);
        }
        match result_rx.recv_timeout(IO_TICK) {
            Ok(Ok(value)) => break value,
            Ok(Err(error)) => return Err(error),
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("TOOL_POLICY_UPSTREAM_FAILED".into())
            }
        }
    };
    diagnostic.status = Some(status);
    if !(200..300).contains(&status) {
        let safe = br#"{"error":{"message":"upstream request failed"}}"#;
        write_local_response(
            socket,
            status,
            "application/json",
            safe,
            stop,
            cancel,
            deadline,
        )?;
        return Err("TOOL_POLICY_UPSTREAM_STATUS".into());
    }
    let is_sse = content_type.contains("text/event-stream");
    let safe_content_type = if is_sse {
        "text/event-stream"
    } else {
        "application/json"
    };
    if bytes.len() > MAX_RESPONSE {
        return Err("TOOL_POLICY_RESPONSE_INVALID".into());
    }
    check_live(stop, cancel, deadline)?;
    if bytes
        .windows(upstream_token.len())
        .any(|window| window == upstream_token.as_bytes())
        || bytes
            .windows(local_token.len())
            .any(|window| window == local_token.as_bytes())
    {
        stats.violations.fetch_add(1, Ordering::SeqCst);
        write_local_response(
            socket,
            502,
            "application/json",
            br#"{"error":{"message":"unsafe upstream response"}}"#,
            stop,
            cancel,
            deadline,
        )?;
        return Err("TOOL_POLICY_CREDENTIAL_ECHO".into());
    }
    let inspection = if is_sse {
        inspect_sse(&bytes, api, allowed)
    } else {
        inspect_json_response(&bytes, api, allowed)
    };
    if let Err(error) = inspection {
        if error == "TOOL_POLICY_VIOLATION" {
            stats.violations.fetch_add(1, Ordering::SeqCst);
        }
        write_local_response(
            socket,
            502,
            "application/json",
            br#"{"error":{"message":"unsafe model response"}}"#,
            stop,
            cancel,
            deadline,
        )?;
        return Err(error);
    }
    let delivery = write_local_response(
        socket,
        status,
        safe_content_type,
        &bytes,
        stop,
        cancel,
        deadline,
    );
    if let Err(error) = delivery {
        if error == "TOOL_POLICY_CLIENT_DISCONNECTED" {
            // The entire response was checked before attempting delivery. A
            // client may abandon a completed auxiliary/model request; do not
            // count it as successful or suppress any model/policy error above.
            stats.closed_after_validation.fetch_add(1, Ordering::SeqCst);
            return Ok(());
        }
        return Err(error);
    }
    stats.successful.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

fn write_local_response(
    socket: &mut TcpStream,
    status: u16,
    content_type: &str,
    body: &[u8],
    stop: &AtomicBool,
    cancel: &watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) -> Result<(), String> {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    write_cancellable(socket, header.as_bytes(), stop, cancel, deadline)?;
    write_cancellable(socket, body, stop, cancel, deadline)
}

fn write_cancellable(
    socket: &mut TcpStream,
    mut bytes: &[u8],
    stop: &AtomicBool,
    cancel: &watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) -> Result<(), String> {
    while !bytes.is_empty() {
        check_live(stop, cancel, deadline)?;
        match socket.write(bytes) {
            Ok(0) => return Err("TOOL_POLICY_CLIENT_DISCONNECTED".into()),
            Ok(written) => bytes = &bytes[written..],
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(_) => return Err("TOOL_POLICY_CLIENT_DISCONNECTED".into()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed() -> BTreeSet<String> {
        ["review_artifact_list", "review_artifact_read", "fs__read"]
            .into_iter()
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn request_filters_are_exact_for_all_three_apis() {
        let chat = filter_request(
            json!({"tools":[
            {"type":"function","function":{"name":"review_artifact_read"}},
            {"type":"function","function":{"name":"shell"}},
            {"type":"web_search"}
        ],"tool_choice":{"type":"function","function":{"name":"shell"}}}),
            ModelApi::OpenaiChatCompletions,
            &allowed(),
        )
        .unwrap();
        assert_eq!(chat["tools"].as_array().unwrap().len(), 1);
        assert_eq!(chat["tool_choice"], "none");

        let responses = filter_request(
            json!({"tools":[
                {"type":"namespace","name":"fs","tools":[
                    {"type":"function","name":"read"},
                    {"type":"function","name":"write"}
                ]},
                {"type":"function","name":"shell"}
            ]}),
            ModelApi::OpenaiResponses,
            &allowed(),
        )
        .unwrap();
        assert_eq!(responses["tools"].as_array().unwrap().len(), 1);
        assert_eq!(responses["tools"][0]["tools"].as_array().unwrap().len(), 1);
        assert_eq!(responses["tools"][0]["tools"][0]["name"], "read");

        let anthropic = filter_request(
            json!({"tools":[
            {"name":"review_artifact_list","input_schema":{}}, {"name":"Bash","input_schema":{}}
        ],"tool_choice":{"type":"tool","name":"Bash"}}),
            ModelApi::AnthropicMessages,
            &allowed(),
        )
        .unwrap();
        assert_eq!(anthropic["tools"].as_array().unwrap().len(), 1);
        assert_eq!(anthropic["tool_choice"]["type"], "auto");
    }

    #[test]
    fn native_anthropic_tool_types_and_malformed_tool_arrays_are_rejected() {
        let native = filter_request(
            json!({"tools":[{"type":"computer_20241022","name":"review_artifact_read"}]}),
            ModelApi::AnthropicMessages,
            &allowed(),
        )
        .unwrap();
        assert!(native.get("tools").is_none());
        assert!(filter_request(
            json!({"tools":{"type":"function","name":"review_artifact_read"}}),
            ModelApi::OpenaiChatCompletions,
            &allowed(),
        )
        .is_err());
    }

    #[test]
    fn grok_wrappers_are_schema_bound_and_argument_checked() {
        let mut names = allowed();
        names.insert(SEARCH_TOOL.into());
        names.insert(USE_TOOL.into());
        names.insert("nc-review__review_artifact_read".into());
        let request = filter_request(
            json!({"tools":[
                {"type":"function","function":{"name":"search_tool","parameters":{"type":"string"}}},
                {"type":"function","function":{"name":"use_tool","parameters":{"type":"string"}}}
            ]}),
            ModelApi::OpenaiChatCompletions,
            &names,
        )
        .unwrap();
        assert_eq!(
            request["tools"][0]["function"]["parameters"]["additionalProperties"],
            false
        );
        assert_eq!(
            request["tools"][1]["function"]["parameters"]["properties"]["tool_name"]["enum"][0],
            "nc-review__review_artifact_read"
        );
        assert!(inspect_json_response(
            br#"{"choices":[{"message":{"tool_calls":[{"type":"function","function":{"name":"use_tool","arguments":"{\"tool_name\":\"nc-review__review_artifact_read\",\"tool_input\":{}}"}}]}}]}"#,
            ModelApi::OpenaiChatCompletions,
            &names,
        )
        .is_ok());
        assert!(inspect_json_response(
            br#"{"choices":[{"message":{"tool_calls":[{"type":"function","function":{"name":"use_tool","arguments":"{\"tool_name\":\"nc-review__review_artifact_read\",\"tool_input_file\":{}}"}}]}}]}"#,
            ModelApi::OpenaiChatCompletions,
            &names,
        )
        .is_err());
    }

    #[test]
    fn empty_tool_surface_disables_tool_choice_without_unknown_schemas() {
        let empty = BTreeSet::new();
        let chat = filter_request(
            json!({"tools":[{"type":"computer","name":"computer"}],"tool_choice":"required"}),
            ModelApi::OpenaiChatCompletions,
            &empty,
        )
        .unwrap();
        assert_eq!(chat["tools"], json!([]));
        assert_eq!(chat["tool_choice"], "none");
        let anthropic = filter_request(
            json!({"tools":[{"name":"Bash"}],"tool_choice":{"type":"any"}}),
            ModelApi::AnthropicMessages,
            &empty,
        )
        .unwrap();
        assert!(anthropic.get("tools").is_none());
        assert!(anthropic.get("tool_choice").is_none());
    }

    #[test]
    fn json_responses_reject_unknown_functions_and_server_tools() {
        assert!(inspect_json_response(br#"{"choices":[{"message":{"tool_calls":[{"type":"function","function":{"name":"review_artifact_read"}}]}}]}"#, ModelApi::OpenaiChatCompletions, &allowed()).is_ok());
        assert!(inspect_json_response(
            br#"{"output":[{"type":"function_call","name":"shell"}]}"#,
            ModelApi::OpenaiResponses,
            &allowed()
        )
        .is_err());
        assert!(inspect_json_response(
            br#"{"output":[{"type":"web_search_call"}]}"#,
            ModelApi::OpenaiResponses,
            &allowed()
        )
        .is_err());
        assert!(inspect_json_response(
            br#"{"content":[{"type":"tool_use","name":"Bash"}]}"#,
            ModelApi::AnthropicMessages,
            &allowed()
        )
        .is_err());
        assert!(inspect_json_response(
            br#"{"content":[{"type":"tool_use","name":"review_artifact_list"}]}"#,
            ModelApi::AnthropicMessages,
            &allowed()
        )
        .is_ok());
    }

    #[test]
    fn sse_split_names_are_joined_and_partial_or_unknown_streams_fail() {
        let stream = b"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"review_artifact_\"}}]}}]}\n\ndata: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"read\"}}]}}]}\n\ndata: [DONE]\n\n";
        assert!(inspect_sse(stream, ModelApi::OpenaiChatCompletions, &allowed()).is_ok());
        let bad = b"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"shell\"}}]}}]}\n\ndata: [DONE]\n\n";
        assert_eq!(
            inspect_sse(bad, ModelApi::OpenaiChatCompletions, &allowed()).unwrap_err(),
            "TOOL_POLICY_VIOLATION"
        );
        assert_eq!(
            inspect_sse(b"data: {bad}\n\n", ModelApi::OpenaiResponses, &allowed()).unwrap_err(),
            "TOOL_POLICY_MALFORMED_STREAM"
        );
        assert_eq!(
            inspect_sse(
                b"data: {\"choices\":[]}\n\n",
                ModelApi::OpenaiChatCompletions,
                &allowed()
            )
            .unwrap_err(),
            "TOOL_POLICY_INCOMPLETE_STREAM"
        );
    }

    #[test]
    fn routes_and_upstream_urls_are_fixed_to_model_api() {
        assert_eq!(
            route(ModelApi::OpenaiChatCompletions, "/v1/chat/completions"),
            Some("/chat/completions")
        );
        assert_eq!(
            route(ModelApi::OpenaiResponses, "/v1/responses"),
            Some("/responses")
        );
        assert_eq!(
            route(ModelApi::AnthropicMessages, "/v1/messages"),
            Some("/messages")
        );
        assert!(route(ModelApi::OpenaiResponses, "/v1/chat/completions").is_none());
        assert_eq!(
            upstream_url("https://provider.example/v1", "/responses").unwrap(),
            "https://provider.example/v1/responses"
        );
        assert_eq!(
            upstream_url("https://provider.example", "/messages").unwrap(),
            "https://provider.example/v1/messages"
        );
        assert!(validate_upstream_base("file:///tmp/provider").is_err());
        assert!(validate_upstream_base("https://u:p@provider.example/v1").is_err());
    }

    #[test]
    fn auth_is_local_and_does_not_accept_upstream_secret() {
        let mut headers = BTreeMap::new();
        headers.insert("authorization".into(), "Bearer local".into());
        assert!(authorized(&headers, "local"));
        assert!(!authorized(&headers, "upstream-secret"));
        headers.clear();
        headers.insert("x-api-key".into(), "local".into());
        assert!(authorized(&headers, "local"));
    }

    #[test]
    fn request_size_and_duplicate_lengths_are_bounded() {
        let mut bytes = format!(
            "POST /v1/responses HTTP/1.1\r\nContent-Length: {}\r\n\r\n",
            MAX_REQUEST + 1
        )
        .into_bytes();
        let stop = AtomicBool::new(false);
        let (_tx, rx) = watch::channel(false);
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let writer = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).unwrap();
            stream.write_all(&bytes).unwrap();
        });
        let (mut stream, _) = server.accept().unwrap();
        let error = read_request(
            &mut stream,
            &stop,
            &rx,
            tokio::time::Instant::now() + Duration::from_secs(1),
        )
        .unwrap_err();
        writer.join().unwrap();
        assert_eq!(error, "TOOL_POLICY_REQUEST_TOO_LARGE");
    }

    #[test]
    fn cancel_and_expiry_are_checked() {
        let (tx, rx) = watch::channel(false);
        tx.send(true).unwrap();
        assert_eq!(
            check_live(
                &AtomicBool::new(false),
                &rx,
                tokio::time::Instant::now() + Duration::from_secs(2)
            )
            .unwrap_err(),
            "TOOL_POLICY_CANCELLED"
        );
        let (_tx, rx) = watch::channel(false);
        assert_eq!(
            check_live(
                &AtomicBool::new(false),
                &rx,
                tokio::time::Instant::now() - Duration::from_secs(1)
            )
            .unwrap_err(),
            "TOOL_POLICY_EXPIRED"
        );
    }

    #[test]
    fn verify_requires_a_request_and_no_policy_violation() {
        let (_tx, cancel) = watch::channel(false);
        let gateway = ToolPolicyGateway {
            base_url: String::new(),
            token: String::new(),
            address: "127.0.0.1:1".parse().unwrap(),
            deadline: tokio::time::Instant::now() + Duration::from_secs(2),
            cancel,
            stop: Arc::new(AtomicBool::new(false)),
            active: Arc::new(Mutex::new(None)),
            stats: Arc::new(Stats::default()),
            worker: None,
        };
        assert_eq!(gateway.verify().unwrap_err(), "TOOL_POLICY_NO_REQUEST");
        gateway.stats.requests.store(1, Ordering::SeqCst);
        assert_eq!(gateway.verify().unwrap_err(), "TOOL_POLICY_NO_REQUEST");
        gateway.stats.successful.store(1, Ordering::SeqCst);
        assert!(gateway.verify().is_ok());
        gateway.stats.violations.store(1, Ordering::SeqCst);
        assert_eq!(gateway.verify().unwrap_err(), "TOOL_POLICY_VIOLATION");
    }
}

#[cfg(test)]
#[path = "tool_policy_gateway_native_tests.rs"]
mod native_tests;
