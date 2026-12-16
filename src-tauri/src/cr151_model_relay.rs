use crate::commands::{dispatch, model_route, providers};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_REQUEST_BYTES: usize = 16 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
const MAX_REQUESTS: usize = 64;
const MAX_CONCURRENT_REQUESTS: usize = 4;
const LEASE_DURATION: Duration = Duration::from_secs(150 * 60);
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const SOCKET_TICK: Duration = Duration::from_millis(100);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const SYNTHETIC_SECRET_REF: &str = "cr151-model-relay-ticket";
const LOCAL_REQUEST_LIMIT_STATUS: u16 = 503;

#[derive(Debug, PartialEq, Eq)]
enum ClaimError {
    Inactive,
    RequestLimit,
}

struct ModelRoute {
    provider_id: String,
    model_id: String,
    upstream_url: String,
    secret: String,
    headers: Vec<(String, String)>,
    model: crate::models::ModelConfig,
}

struct Lease {
    token: String,
    expires: Instant,
    stopped: AtomicBool,
    requests: AtomicUsize,
    request_limit_reached: AtomicBool,
    usage_path: PathBuf,
    usage_lock: Mutex<()>,
    stop_path: PathBuf,
}

struct ActiveRequest(Arc<AtomicUsize>);

impl ActiveRequest {
    fn try_acquire(active: Arc<AtomicUsize>) -> Option<Self> {
        active
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                (count < MAX_CONCURRENT_REQUESTS).then_some(count + 1)
            })
            .ok()
            .map(|_| Self(active))
    }
}

impl Drop for ActiveRequest {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Lease {
    fn active(&self) -> bool {
        !self.stopped.load(Ordering::SeqCst)
            && Instant::now() < self.expires
            && !self.stop_path.exists()
    }

    fn claim(&self) -> Result<(), ClaimError> {
        if !self.active() {
            return Err(ClaimError::Inactive);
        }
        if self
            .requests
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                (count < MAX_REQUESTS).then_some(count + 1)
            })
            .is_err()
        {
            self.request_limit_reached.store(true, Ordering::SeqCst);
            self.record_usage();
            return Err(ClaimError::RequestLimit);
        }
        self.record_usage();
        Ok(())
    }

    fn record_usage(&self) {
        let Ok(_guard) = self.usage_lock.lock() else {
            return;
        };
        let usage = json!({
            "schemaVersion": 1,
            "requestCount": self.requests.load(Ordering::SeqCst),
            "maxRequests": MAX_REQUESTS,
            "requestLimitReached": self.request_limit_reached.load(Ordering::SeqCst),
        });
        if let Ok(mut file) = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&self.usage_path)
        {
            let _ = file.write_all(usage.to_string().as_bytes());
            let _ = file.flush();
        }
    }
}

struct DescriptorGuard(PathBuf);

impl Drop for DescriptorGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn plain_path(path: &Path) -> bool {
    path.ancestors().all(|ancestor| {
        fs::symlink_metadata(ancestor).is_ok_and(|metadata| {
            if metadata.file_type().is_symlink() {
                return false;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    return false;
                }
            }
            true
        })
    })
}

fn validation_root(value: &str) -> Result<PathBuf, String> {
    let root = PathBuf::from(value);
    if !root.is_absolute()
        || !plain_path(&root)
        || !root
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("cr151-v5-live-"))
    {
        return Err("CR151_RELAY_ROOT_DENIED".into());
    }
    let root = fs::canonicalize(root).map_err(|_| "CR151_RELAY_ROOT_DENIED")?;
    for marker in [".cr151-native-validation", "project/.cr151-fixture"] {
        let marker = root.join(marker);
        if !marker.is_file() || !plain_path(&marker) {
            return Err("CR151_RELAY_FIXTURE_REQUIRED".into());
        }
    }
    if root.join("model-relay.json").exists() || root.join("model-relay.stop").exists() {
        return Err("CR151_RELAY_ROOT_ALREADY_USED".into());
    }
    Ok(root)
}

fn upstream_url(base: &str) -> Result<String, String> {
    let mut url = tauri::Url::parse(base.trim()).map_err(|_| "CR151_RELAY_ENDPOINT_DENIED")?;
    let local_http = url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "::1"));
    if !(url.scheme() == "https" || local_http)
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("CR151_RELAY_ENDPOINT_DENIED".into());
    }
    let mut path = url.path().trim_end_matches('/').to_owned();
    for suffix in ["/responses", "/chat/completions", "/messages"] {
        if path.ends_with(suffix) {
            path.truncate(path.len() - suffix.len());
            break;
        }
    }
    if path.is_empty() {
        path = "/v1".into();
    }
    url.set_path(&format!("{path}/responses"));
    Ok(url.to_string())
}

fn allowed_header(name: &str, value: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
        && !value.contains(['\r', '\n'])
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "authorization"
                | "x-api-key"
                | "cookie"
                | "proxy-authorization"
                | "host"
                | "connection"
                | "content-length"
                | "transfer-encoding"
                | "accept-encoding"
        )
}

fn load_route(provider_id: &str, model_id: &str) -> Result<ModelRoute, String> {
    if provider_id.is_empty()
        || model_id.is_empty()
        || [provider_id, model_id]
            .iter()
            .any(|value| value.len() > 512 || value.contains(['\r', '\n', '\0']))
    {
        return Err("CR151_RELAY_MODEL_DENIED".into());
    }
    let data_root = crate::storage_layout::active_root()
        .map_err(|_| "CR151_RELAY_MANAGED_STORAGE_UNAVAILABLE")?;
    let database = data_root.join("db/workbench.db");
    if !plain_path(&database) {
        return Err("CR151_RELAY_METADATA_DENIED".into());
    }
    let connection = Connection::open_with_flags(
        database,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|_| "CR151_RELAY_METADATA_UNAVAILABLE")?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(|_| "CR151_RELAY_METADATA_UNAVAILABLE")?;
    let providers =
        providers::load_providers_inner(&connection).map_err(|_| "CR151_RELAY_METADATA_INVALID")?;
    let route = model_route::resolve_for_cli(&providers, provider_id, "codex", model_id)
        .map_err(|_| "CR151_RELAY_ROUTE_INELIGIBLE")?;
    let provider = providers
        .iter()
        .find(|provider| provider.id == provider_id)
        .ok_or("CR151_RELAY_ROUTE_INELIGIBLE")?;
    let model = provider
        .models
        .iter()
        .find(|model| model.model_id == model_id)
        .cloned()
        .ok_or("CR151_RELAY_ROUTE_INELIGIBLE")?;
    let url = upstream_url(&route.endpoint.base_url)?;
    let reference: String = connection
        .query_row(
            "SELECT secretRef FROM provider_key WHERE providerId=?1 AND id=?2 AND enabled=1",
            rusqlite::params![provider_id, route.key.id],
            |row| row.get(0),
        )
        .map_err(|_| "CR151_RELAY_MANAGED_CREDENTIAL_UNAVAILABLE")?;
    let secret = dispatch::read_secret_from(&data_root, &reference)
        .filter(|secret| !secret.trim().is_empty() && !secret.contains(['\r', '\n']))
        .ok_or("CR151_RELAY_MANAGED_CREDENTIAL_UNAVAILABLE")?;
    let headers = provider
        .headers_json
        .as_deref()
        .and_then(|headers| serde_json::from_str::<BTreeMap<String, String>>(headers).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|(name, value)| allowed_header(name, value))
        .collect();
    Ok(ModelRoute {
        provider_id: provider_id.into(),
        model_id: model_id.into(),
        upstream_url: url,
        secret,
        headers,
        model,
    })
}

fn descriptor(route: &ModelRoute, lease: &Lease, base_url: &str) -> Value {
    let now = crate::models::now_ms();
    json!({
        "schemaVersion": 1,
        "baseUrl": base_url,
        "token": lease.token,
        "providerId": route.provider_id,
        "modelId": route.model_id,
        "expiresAt": now + LEASE_DURATION.as_millis() as i64,
        "maxRequests": MAX_REQUESTS,
        "tables": [
            ["provider", [{"id":route.provider_id,"name":"CR151 应用托管验证","protocol":"openai","disabled":0,"createdAt":now,"updatedAt":now,"apiMode":"Responses","sortOrder":0,"headersJson":null,"fingerprintJson":null}]],
            ["provider_endpoint", [{"id":"cr151-model-relay-endpoint","providerId":route.provider_id,"protocol":"openai","baseUrl":base_url,"enabled":1,"createdAt":now}]],
            ["model", [{"id":"cr151-model-relay-model","providerId":route.provider_id,"modelId":route.model_id,"displayName":route.model_id,"text":1,"vision":route.model.vision as i64,"imageGen":0,"effortsJson":serde_json::to_string(&route.model.efforts).unwrap_or_else(|_| "{}".into()),"defaultEffort":route.model.default_effort,"contextWindow":route.model.context_window,"maxTokens":route.model.max_tokens,"createdAt":now,"sortOrder":0}]],
            ["provider_key", [{"id":"cr151-model-relay-key","providerId":route.provider_id,"secretRef":SYNTHETIC_SECRET_REF,"masked":"validation-only","enabled":1,"protocol":"Responses","modelsJson":serde_json::to_string(&vec![route.model_id.clone()]).unwrap_or_else(|_| "[]".into()),"createdAt":now,"scopeSource":null,"probedAt":null}]]
        ]
    })
}

fn transient(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
    )
}

fn read_request(socket: &mut TcpStream, lease: &Lease) -> Result<Vec<u8>, u16> {
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 8192];
    let (body_start, length) = loop {
        if !lease.active() || Instant::now() >= deadline {
            return Err(408);
        }
        if let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            if end > MAX_HEADER_BYTES {
                return Err(431);
            }
            let text = std::str::from_utf8(&bytes[..end]).map_err(|_| 400u16)?;
            let mut lines = text.split("\r\n");
            let mut request_line = lines.next().unwrap_or_default().split(' ');
            if request_line.next() != Some("POST") {
                return Err(405);
            }
            if request_line.next() != Some("/v1/responses") {
                return Err(404);
            }
            if request_line.next() != Some("HTTP/1.1") || request_line.next().is_some() {
                return Err(505);
            }
            let mut authorization = None;
            let mut length = None;
            let mut host = None;
            for line in lines {
                let (name, value) = line.split_once(':').ok_or(400u16)?;
                let value = value.trim();
                if name.eq_ignore_ascii_case("origin")
                    || name.eq_ignore_ascii_case("transfer-encoding")
                    || name.eq_ignore_ascii_case("te")
                    || name.eq_ignore_ascii_case("expect")
                {
                    return Err(403);
                }
                if name.eq_ignore_ascii_case("authorization")
                    && authorization.replace(value).is_some()
                {
                    return Err(400);
                }
                if name.eq_ignore_ascii_case("content-length")
                    && length
                        .replace(value.parse::<usize>().map_err(|_| 400u16)?)
                        .is_some()
                {
                    return Err(400);
                }
                if name.eq_ignore_ascii_case("host") && host.replace(value).is_some() {
                    return Err(400);
                }
            }
            if authorization != Some(format!("Bearer {}", lease.token).as_str()) {
                return Err(401);
            }
            let address = socket.local_addr().map_err(|_| 400u16)?.to_string();
            if host != Some(address.as_str()) {
                return Err(403);
            }
            let length = length.ok_or(411u16)?;
            if length > MAX_REQUEST_BYTES {
                return Err(413);
            }
            break (end + 4, length);
        }
        if bytes.len() > MAX_HEADER_BYTES {
            return Err(431);
        }
        match socket.read(&mut buffer) {
            Ok(0) => return Err(400),
            Ok(count) => bytes.extend_from_slice(&buffer[..count]),
            Err(error) if transient(&error) => continue,
            Err(_) => return Err(400),
        }
    };
    while bytes.len() < body_start + length {
        if !lease.active() || Instant::now() >= deadline {
            return Err(408);
        }
        let remaining = (body_start + length - bytes.len()).min(buffer.len());
        match socket.read(&mut buffer[..remaining]) {
            Ok(0) => return Err(400),
            Ok(count) => bytes.extend_from_slice(&buffer[..count]),
            Err(error) if transient(&error) => continue,
            Err(_) => return Err(400),
        }
    }
    if bytes.len() != body_start + length {
        return Err(400);
    }
    Ok(bytes[body_start..].to_vec())
}

fn write_checked(socket: &mut TcpStream, mut bytes: &[u8], lease: &Lease) -> io::Result<()> {
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    while !bytes.is_empty() {
        if !lease.active() || Instant::now() >= deadline {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "relay stopped"));
        }
        match socket.write(bytes) {
            Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
            Ok(count) => bytes = &bytes[count..],
            Err(error) if transient(&error) => continue,
            Err(error) => return Err(error),
        }
    }
    socket.flush()
}

fn write_error(socket: &mut TcpStream, status: u16) {
    write_error_code(socket, status, &format!("CR151_RELAY_HTTP_{status}"));
}

fn write_error_code(socket: &mut TcpStream, status: u16, code: &str) {
    let body =
        json!({"error":{"code":code,"message":"隔离模型调用未获准或上游未完成请求"}}).to_string();
    let response = format!("HTTP/1.1 {status} Relay Error\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let _ = socket.write_all(response.as_bytes());
    let _ = socket.flush();
}

fn payload_allowed(body: &[u8], model_id: &str) -> bool {
    serde_json::from_slice::<Value>(body)
        .ok()
        .is_some_and(|payload| payload.is_object() && payload["model"].as_str() == Some(model_id))
}

fn relay_response(
    socket: &mut TcpStream,
    mut reader: impl Read,
    content_type: &str,
    lease: &Lease,
) -> io::Result<()> {
    let content_type = if content_type
        .to_ascii_lowercase()
        .contains("text/event-stream")
    {
        "text/event-stream"
    } else {
        "application/json"
    };
    write_checked(socket, format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nCache-Control: no-store\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").as_bytes(), lease)?;
    let mut buffer = [0u8; 8192];
    let mut total = 0usize;
    loop {
        if !lease.active() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            return write_checked(socket, b"0\r\n\r\n", lease);
        }
        total = total.saturating_add(count);
        if total > MAX_RESPONSE_BYTES {
            return Err(io::ErrorKind::InvalidData.into());
        }
        write_checked(socket, format!("{count:x}\r\n").as_bytes(), lease)?;
        write_checked(socket, &buffer[..count], lease)?;
        write_checked(socket, b"\r\n", lease)?;
    }
}

fn serve(mut socket: TcpStream, route: &ModelRoute, lease: &Lease) {
    let _ = socket.set_nodelay(true);
    let _ = socket.set_read_timeout(Some(SOCKET_TICK));
    let _ = socket.set_write_timeout(Some(SOCKET_TICK));
    let result = (|| -> Result<(), u16> {
        let body = read_request(&mut socket, lease)?;
        if !payload_allowed(&body, &route.model_id) {
            return Err(400);
        }
        if let Err(error) = lease.claim() {
            if error == ClaimError::RequestLimit {
                write_error_code(
                    &mut socket,
                    LOCAL_REQUEST_LIMIT_STATUS,
                    "CR151_RELAY_REQUEST_LIMIT",
                );
                return Ok(());
            }
            return Err(503);
        }
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .try_proxy_from_env(false)
            .timeout(UPSTREAM_TIMEOUT)
            .timeout_connect(Duration::from_secs(30))
            .build();
        let mut request = agent
            .post(&route.upstream_url)
            .set("Content-Type", "application/json")
            .set("Accept", "text/event-stream, application/json")
            .set("Accept-Encoding", "identity")
            .set("Authorization", &format!("Bearer {}", route.secret));
        for (name, value) in &route.headers {
            request = request.set(name, value);
        }
        let upstream = request.send_bytes(&body).map_err(|error| match error {
            ureq::Error::Status(status, _) => status,
            _ => 502,
        })?;
        if !(200..300).contains(&upstream.status()) {
            return Err(502);
        }
        let content_type = upstream
            .header("Content-Type")
            .unwrap_or("application/json")
            .to_owned();
        let _ = relay_response(&mut socket, upstream.into_reader(), &content_type, lease);
        Ok(())
    })();
    if let Err(status) = result {
        write_error(&mut socket, status);
    }
    let _ = socket.shutdown(Shutdown::Both);
}

pub fn run(args: &[String]) -> Result<(), String> {
    if !cfg!(debug_assertions)
        || std::env::var("CR151_MODEL_RELAY").ok().as_deref() != Some("1")
        || args.len() != 4
        || args[0] != "--cr151-model-relay"
    {
        return Err("CR151_RELAY_MODE_DENIED".into());
    }
    let root = validation_root(&args[1])?;
    let route = Arc::new(load_route(&args[2], &args[3])?);
    let listener =
        TcpListener::bind("127.0.0.1:0").map_err(|_| "CR151_RELAY_LISTENER_UNAVAILABLE")?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "CR151_RELAY_LISTENER_UNAVAILABLE")?;
    let address = listener
        .local_addr()
        .map_err(|_| "CR151_RELAY_LISTENER_UNAVAILABLE")?;
    let active_requests = Arc::new(AtomicUsize::new(0));
    let lease = Arc::new(Lease {
        token: uuid::Uuid::new_v4().simple().to_string(),
        expires: Instant::now() + LEASE_DURATION,
        stopped: AtomicBool::new(false),
        requests: AtomicUsize::new(0),
        request_limit_reached: AtomicBool::new(false),
        usage_path: root.join("model-relay-usage.json"),
        usage_lock: Mutex::new(()),
        stop_path: root.join("model-relay.stop"),
    });
    lease.record_usage();
    let descriptor_path = root.join("model-relay.json");
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&descriptor_path)
        .map_err(|_| "CR151_RELAY_DESCRIPTOR_UNAVAILABLE")?;
    let _descriptor_guard = DescriptorGuard(descriptor_path);
    let body = serde_json::to_vec(&descriptor(&route, &lease, &format!("http://{address}/v1")))
        .map_err(|_| "CR151_RELAY_DESCRIPTOR_UNAVAILABLE")?;
    file.write_all(&body)
        .and_then(|_| file.sync_all())
        .map_err(|_| "CR151_RELAY_DESCRIPTOR_UNAVAILABLE")?;
    drop(file);
    let stopped = lease.clone();
    std::thread::spawn(move || {
        let mut input = io::stdin().lock();
        let mut buffer = [0u8; 64];
        while matches!(input.read(&mut buffer), Ok(count) if count > 0) {}
        stopped.stopped.store(true, Ordering::SeqCst);
    });
    let watchdog = lease.clone();
    let watchdog_descriptor = root.join("model-relay.json");
    std::thread::spawn(move || {
        while watchdog.active() {
            std::thread::sleep(SOCKET_TICK);
        }
        let _ = fs::remove_file(watchdog_descriptor);
        std::process::exit(0);
    });
    while lease.active() {
        match listener.accept() {
            Ok((mut socket, address)) if address.ip().is_loopback() => {
                let Some(active_request) = ActiveRequest::try_acquire(active_requests.clone())
                else {
                    write_error(&mut socket, 503);
                    let _ = socket.shutdown(Shutdown::Both);
                    continue;
                };
                let route = route.clone();
                let lease = lease.clone();
                let _ = std::thread::Builder::new()
                    .name("cr151-model-request".into())
                    .spawn(move || {
                        let _active_request = active_request;
                        serve(socket, &route, &lease);
                    });
            }
            Ok((socket, _)) => {
                let _ = socket.shutdown(Shutdown::Both);
            }
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                std::thread::sleep(SOCKET_TICK);
            }
            Err(_) => return Err("CR151_RELAY_LISTENER_FAILED".into()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::sync::mpsc;

    fn lease() -> Lease {
        Lease {
            token: "0123456789abcdef0123456789abcdef".into(),
            expires: Instant::now() + Duration::from_secs(5),
            stopped: AtomicBool::new(false),
            requests: AtomicUsize::new(0),
            request_limit_reached: AtomicBool::new(false),
            usage_path: std::env::temp_dir().join(format!("relay-{}.json", uuid::Uuid::new_v4())),
            usage_lock: Mutex::new(()),
            stop_path: std::env::temp_dir().join(format!("relay-{}.stop", uuid::Uuid::new_v4())),
        }
    }

    #[test]
    fn relay_accepts_parallel_requests_with_a_bounded_limit() {
        let active = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let release = Arc::new(std::sync::Barrier::new(3));
        let workers = (0..2)
            .map(|_| {
                let active = active.clone();
                let barrier = barrier.clone();
                let release = release.clone();
                std::thread::spawn(move || {
                    let permit = ActiveRequest::try_acquire(active).unwrap();
                    barrier.wait();
                    release.wait();
                    drop(permit);
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();
        assert_eq!(active.load(Ordering::SeqCst), 2);
        release.wait();
        for worker in workers {
            worker.join().unwrap();
        }

        let permits = (0..MAX_CONCURRENT_REQUESTS)
            .map(|_| ActiveRequest::try_acquire(active.clone()).unwrap())
            .collect::<Vec<_>>();
        assert!(ActiveRequest::try_acquire(active.clone()).is_none());
        drop(permits);
        assert_eq!(active.load(Ordering::SeqCst), 0);
        assert!(ActiveRequest::try_acquire(active).is_some());
    }

    fn exchange(request: impl FnOnce(&str) -> String) -> Result<Vec<u8>, u16> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(SOCKET_TICK)).unwrap();
            read_request(&mut socket, &lease())
        });
        let mut socket = TcpStream::connect(&address).unwrap();
        socket.write_all(request(&address).as_bytes()).unwrap();
        socket.shutdown(Shutdown::Write).unwrap();
        worker.join().unwrap()
    }

    fn http_request(address: &str, line: &str, token: &str, length: usize, body: &str) -> String {
        format!("{line}\r\nHost: {address}\r\nAuthorization: Bearer {token}\r\nContent-Length: {length}\r\n\r\n{body}")
    }

    #[test]
    fn relay_rejects_unauthorized_paths_methods_versions_and_large_requests() {
        let token = lease().token;
        for (line, expected) in [
            ("GET /v1/responses HTTP/1.1", 405),
            ("POST /v1/chat/completions HTTP/1.1", 404),
            (
                "POST /v1/responses?url=https://example.invalid HTTP/1.1",
                404,
            ),
            ("POST /v1/responses HTTP/1.0", 505),
        ] {
            assert_eq!(
                exchange(|address| http_request(address, line, &token, 2, "{}")),
                Err(expected)
            );
        }
        assert_eq!(
            exchange(|address| http_request(
                address,
                "POST /v1/responses HTTP/1.1",
                "bad",
                2,
                "{}"
            )),
            Err(401)
        );
        assert_eq!(
            exchange(|address| http_request(
                address,
                "POST /v1/responses HTTP/1.1",
                &token,
                MAX_REQUEST_BYTES + 1,
                ""
            )),
            Err(413)
        );
        assert!(exchange(|address| http_request(
            address,
            "POST /v1/responses HTTP/1.1",
            &token,
            2,
            "{}"
        ))
        .is_ok());
        assert!(payload_allowed(br#"{"model":"chosen"}"#, "chosen"));
        assert!(!payload_allowed(br#"{"model":"other"}"#, "chosen"));
        assert!(!payload_allowed(b"invalid json", "chosen"));
    }

    #[test]
    fn relay_rejects_ambiguous_headers_browser_origin_and_trailing_bytes() {
        let token = lease().token;
        for header in [
            "Origin: https://example.invalid",
            "TE: identity",
            "Transfer-Encoding: chunked",
            "Content-Length: 2",
            "Authorization: Bearer duplicate",
            "Host: 127.0.0.1:1",
            "Expect: 100-continue",
        ] {
            assert!(exchange(|address| format!("POST /v1/responses HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {token}\r\nContent-Length: 2\r\n{header}\r\n\r\n{{}}")).is_err());
        }
        assert_eq!(
            exchange(|address| http_request(
                address,
                "POST /v1/responses HTTP/1.1",
                &token,
                2,
                "{}unexpected"
            )),
            Err(400)
        );
    }

    #[test]
    fn relay_lease_enforces_request_limit_expiry_and_stop_file() {
        let mut state = lease();
        for _ in 0..MAX_REQUESTS {
            assert_eq!(state.claim(), Ok(()));
        }
        assert_eq!(state.claim(), Err(ClaimError::RequestLimit));
        let usage: Value = serde_json::from_slice(&fs::read(&state.usage_path).unwrap()).unwrap();
        assert_eq!(usage["requestCount"], MAX_REQUESTS);
        assert_eq!(usage["requestLimitReached"], true);
        fs::remove_file(&state.usage_path).unwrap();
        state = lease();
        state.expires = Instant::now() - Duration::from_millis(1);
        assert_eq!(state.claim(), Err(ClaimError::Inactive));
        state = lease();
        fs::write(&state.stop_path, b"stop").unwrap();
        assert_eq!(state.claim(), Err(ClaimError::Inactive));
        fs::remove_file(&state.stop_path).unwrap();
        state.stopped.store(true, Ordering::SeqCst);
        assert_eq!(state.claim(), Err(ClaimError::Inactive));
    }

    struct DelayedReader {
        first: bool,
        released: mpsc::Receiver<()>,
    }

    impl Read for DelayedReader {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if self.first {
                self.first = false;
                let event = b"data: first\n\n";
                buffer[..event.len()].copy_from_slice(event);
                Ok(event.len())
            } else {
                self.released.recv_timeout(Duration::from_secs(3)).unwrap();
                Ok(0)
            }
        }
    }

    #[test]
    fn relay_flushes_small_sse_before_upstream_finishes() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (release, released) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            relay_response(
                &mut socket,
                DelayedReader {
                    first: true,
                    released,
                },
                "text/event-stream",
                &lease(),
            )
            .unwrap();
        });
        let socket = TcpStream::connect(address).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let mut reader = BufReader::new(socket);
        let mut line = String::new();
        loop {
            line.clear();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" {
                break;
            }
        }
        line.clear();
        reader.read_line(&mut line).unwrap();
        let chunk_len = usize::from_str_radix(line.trim(), 16).unwrap();
        let mut bytes = vec![0; chunk_len];
        reader.read_exact(&mut bytes).unwrap();
        assert_eq!(bytes, b"data: first\n\n");
        release.send(()).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn relay_serves_sse_through_ureq_before_upstream_closes() {
        let upstream_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let upstream_address = upstream_listener.local_addr().unwrap();
        let (release, released) = mpsc::channel();
        let upstream_worker = std::thread::spawn(move || {
            let (socket, _) = upstream_listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut reader = BufReader::new(socket);
            let mut header = String::new();
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                header.push_str(&line);
                if let Some((name, value)) = line.split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        length = value.trim().parse().unwrap();
                    }
                }
                if line == "\r\n" {
                    break;
                }
            }
            assert!(header.starts_with("POST /v1/responses HTTP/1.1\r\n"));
            assert!(header
                .to_ascii_lowercase()
                .contains("accept-encoding: identity\r\n"));
            assert!(header.contains("Authorization: Bearer synthetic-upstream-secret\r\n"));
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            assert!(payload_allowed(&body, "chosen"));
            let mut socket = reader.into_inner();
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\nd\r\ndata: first\n\n\r\n").unwrap();
            socket.flush().unwrap();
            released.recv_timeout(Duration::from_secs(3)).unwrap();
            socket.write_all(b"0\r\n\r\n").unwrap();
        });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            let route = ModelRoute {
                provider_id: "synthetic-provider".into(),
                model_id: "chosen".into(),
                upstream_url: format!("http://{upstream_address}/v1/responses"),
                secret: "synthetic-upstream-secret".into(),
                headers: Vec::new(),
                model: serde_json::from_value(json!({
                    "id": "synthetic-model", "providerId": "synthetic-provider",
                    "modelId": "chosen", "displayName": "chosen", "text": true,
                    "vision": false, "imageGen": false, "efforts": {}
                }))
                .unwrap(),
            };
            let (socket, _) = listener.accept().unwrap();
            serve(socket, &route, &lease());
        });
        let mut socket = TcpStream::connect(address).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let body = r#"{"model":"chosen","stream":true}"#;
        socket
            .write_all(
                http_request(
                    &address.to_string(),
                    "POST /v1/responses HTTP/1.1",
                    &lease().token,
                    body.len(),
                    body,
                )
                .as_bytes(),
            )
            .unwrap();
        let mut reader = BufReader::new(socket);
        let mut line = String::new();
        loop {
            line.clear();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" {
                break;
            }
        }
        line.clear();
        reader.read_line(&mut line).unwrap();
        let mut event = vec![0; usize::from_str_radix(line.trim(), 16).unwrap()];
        reader.read_exact(&mut event).unwrap();
        assert_eq!(event, b"data: first\n\n");
        release.send(()).unwrap();
        upstream_worker.join().unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn relay_endpoint_normalization_rejects_credentials_redirect_inputs_and_remote_http() {
        for endpoint in [
            "https://secret@example.invalid/v1",
            "https://example.invalid/v1?secret=value",
            "https://example.invalid/v1#fragment",
            "http://example.invalid/v1",
            "file:///C:/private",
        ] {
            assert!(upstream_url(endpoint).is_err());
        }
        assert_eq!(
            upstream_url("https://example.invalid").unwrap(),
            "https://example.invalid/v1/responses"
        );
        assert_eq!(
            upstream_url("https://example.invalid/v1/responses").unwrap(),
            "https://example.invalid/v1/responses"
        );
        assert!(allowed_header("x-request-id", "fixture"));
        for name in [
            "Authorization",
            "x-api-key",
            "Cookie",
            "Host",
            "Content-Length",
        ] {
            assert!(!allowed_header(name, "fixture"));
        }
    }
}
