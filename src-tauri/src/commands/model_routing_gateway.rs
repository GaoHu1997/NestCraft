//! CR-118：同协议 loopback 转发。首个可观察输出是提交边界，之后永不重放。
use crate::commands::{
    dispatch, model_route,
    model_routing::{self, RouteGroup, RouteMember},
};
use crate::models::{ModelCandidate, Provider};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    net::{Shutdown, SocketAddr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

const MAX_REQUEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_STREAM_FRAME: usize = 1024 * 1024;
const SPEED_TTL: i64 = 600_000;

#[derive(Clone)]
pub(crate) struct GatewayTarget {
    pub base_url: String,
    pub token: String,
    generation: Arc<AtomicU64>,
    cancelled: Arc<AtomicBool>,
    managed_session: bool,
    connections: Arc<Mutex<HashMap<SocketAddr, Arc<ClientConnection>>>>,
}

/// tiny_http不暴露socket：入口转发层保留连接探针，只判断传输状态，不解析正文。
struct ClientConnection {
    closed: AtomicBool,
    probe: Mutex<TcpStream>,
}
impl ClientConnection {
    fn disconnected(&self) -> bool {
        if self.closed.load(Ordering::SeqCst) {
            return true;
        }
        let Ok(probe) = self.probe.lock() else {
            return true;
        };
        let mut byte = [0];
        match probe.peek(&mut byte) {
            Ok(0) => {
                self.closed.store(true, Ordering::SeqCst);
                true
            }
            Ok(_) => false,
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) =>
            {
                false
            }
            Err(_) => {
                self.closed.store(true, Ordering::SeqCst);
                true
            }
        }
    }
}

fn copy_connection(mut source: TcpStream, mut destination: TcpStream, state: &ClientConnection) {
    let mut bytes = [0; 16384];
    while !state.closed.load(Ordering::SeqCst) {
        match source.read(&mut bytes) {
            Ok(0) => break,
            Ok(n) => {
                if destination.write_all(&bytes[..n]).is_err() {
                    break;
                }
            }
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(_) => break,
        }
    }
    state.closed.store(true, Ordering::SeqCst);
    let _ = source.shutdown(Shutdown::Both);
    let _ = destination.shutdown(Shutdown::Both);
}

fn start_connection_front(
    listener: TcpListener,
    internal: SocketAddr,
    connections: Arc<Mutex<HashMap<SocketAddr, Arc<ClientConnection>>>>,
    stopped: Arc<AtomicBool>,
) -> Result<(), String> {
    listener
        .set_nonblocking(true)
        .map_err(|_| "无法初始化路由连接入口")?;
    std::thread::Builder::new()
        .name("model-route-connections".into())
        .spawn(move || {
            while !stopped.load(Ordering::SeqCst) {
                let client = match listener.accept() {
                    Ok((client, _)) => client,
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    Err(_) => break,
                };
                let mut map = connections.lock().unwrap_or_else(|e| e.into_inner());
                if map.len() >= 8 {
                    let _ = client.shutdown(Shutdown::Both);
                    continue;
                }
                let Ok(upstream) = TcpStream::connect_timeout(&internal, Duration::from_secs(1))
                else {
                    continue;
                };
                let Ok(peer) = upstream.local_addr() else {
                    continue;
                };
                // clone共享超时；转发读取把短超时当轮询，主动peek最多等待25ms。
                if client
                    .set_read_timeout(Some(Duration::from_millis(25)))
                    .is_err()
                    || upstream
                        .set_read_timeout(Some(Duration::from_millis(100)))
                        .is_err()
                    || client
                        .set_write_timeout(Some(Duration::from_secs(5)))
                        .is_err()
                    || upstream
                        .set_write_timeout(Some(Duration::from_secs(5)))
                        .is_err()
                {
                    continue;
                }
                let (Ok(probe), Ok(client_output), Ok(internal_input)) =
                    (client.try_clone(), client.try_clone(), upstream.try_clone())
                else {
                    continue;
                };
                let state = Arc::new(ClientConnection {
                    closed: AtomicBool::new(false),
                    probe: Mutex::new(probe),
                });
                map.insert(peer, state.clone());
                drop(map);
                let to_server = state.clone();
                let from_server = state.clone();
                let registry = connections.clone();
                let writer = std::thread::Builder::new()
                    .name("model-route-upload".into())
                    .spawn(move || copy_connection(client, upstream, &to_server));
                if writer.is_err() {
                    state.closed.store(true, Ordering::SeqCst);
                    connections
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&peer);
                    continue;
                }
                let output = std::thread::Builder::new()
                    .name("model-route-download".into())
                    .spawn(move || {
                        copy_connection(internal_input, client_output, &from_server);
                        registry
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .remove(&peer);
                    });
                if output.is_err() {
                    state.closed.store(true, Ordering::SeqCst);
                    connections
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .remove(&peer);
                }
            }
            for state in connections
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .values()
            {
                state.closed.store(true, Ordering::SeqCst);
                if let Ok(probe) = state.probe.lock() {
                    let _ = probe.shutdown(Shutdown::Both);
                }
            }
        })
        .map(|_| ())
        .map_err(|_| "无法启动路由连接监测".into())
}
impl GatewayTarget {
    pub(crate) fn cli_base_url(&self, cli: &str) -> String {
        // Anthropic SDK自行追加/v1/messages；OpenAI CLI追加/responses或/chat/completions。
        if cli == "claude" {
            self.base_url
                .strip_suffix("/v1")
                .unwrap_or(&self.base_url)
                .to_string()
        } else {
            self.base_url.clone()
        }
    }
}
#[derive(Default)]
struct SelectorState {
    cursors: HashMap<String, u64>,
    speeds: HashMap<String, (f64, i64)>,
    pinned: HashMap<String, (String, String)>,
}
fn selector_state() -> &'static Mutex<SelectorState> {
    static STATE: OnceLock<Mutex<SelectorState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(SelectorState::default()))
}
fn gateways() -> &'static Mutex<HashMap<String, GatewayTarget>> {
    static GATEWAYS: OnceLock<Mutex<HashMap<String, GatewayTarget>>> = OnceLock::new();
    GATEWAYS.get_or_init(|| Mutex::new(HashMap::new()))
}
pub(crate) fn cancel_session(session: &str) {
    if let Ok(map) = gateways().lock() {
        if let Some(target) = map.get(session) {
            target.cancelled.store(true, Ordering::SeqCst);
            target.generation.fetch_add(1, Ordering::SeqCst);
        }
    }
}
pub(crate) fn endpoint_for_session(
    app: tauri::AppHandle,
    session: &str,
) -> Result<GatewayTarget, String> {
    let mut map = gateways().lock().map_err(|_| "模型路由入口不可用")?;
    if let Some(target) = map.get(session) {
        target.cancelled.store(false, Ordering::SeqCst);
        return Ok(target.clone());
    }
    if map.len() >= 128 {
        return Err("本地路由会话数量已达上限，请稍后重试".into());
    }
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(|_| "无法启动本地模型路由入口")?;
    let internal = server.server_addr().to_ip().ok_or("本地路由地址不可用")?;
    let front = TcpListener::bind("127.0.0.1:0").map_err(|_| "无法绑定路由连接入口")?;
    let address = front.local_addr().map_err(|_| "本地路由地址不可用")?;
    let target = GatewayTarget {
        base_url: format!("http://{address}/v1"),
        token: uuid::Uuid::new_v4().simple().to_string(),
        generation: Arc::new(AtomicU64::new(0)),
        cancelled: Arc::new(AtomicBool::new(false)),
        managed_session: true,
        connections: Arc::new(Mutex::new(HashMap::new())),
    };
    let stopped = Arc::new(AtomicBool::new(false));
    start_connection_front(front, internal, target.connections.clone(), stopped.clone())?;
    let key = session.to_string();
    let shared = target.clone();
    std::thread::Builder::new()
        .name("model-route-gateway".into())
        .spawn(move || {
            // 空闲十分钟释放 socket 与线程；新请求重新取得入口，稳定会话指纹不包含端口。
            let mut idle = Instant::now();
            loop {
                match server.recv_timeout(Duration::from_secs(30)) {
                    Ok(Some(request)) => {
                        serve_request(request, &app, &key, &shared);
                        idle = Instant::now();
                    }
                    Ok(None)
                        if idle.elapsed() < Duration::from_secs(600)
                            || crate::commands::chat::is_running(&key) =>
                    {
                        continue
                    }
                    _ => break,
                }
            }
            stopped.store(true, Ordering::SeqCst);
            if let Ok(mut map) = gateways().lock() {
                if map.get(&key).is_some_and(|t| t.token == shared.token) {
                    map.remove(&key);
                }
            }
        })
        .map_err(|_| "无法启动模型路由线程")?;
    map.insert(session.to_string(), target.clone());
    Ok(target)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedSample {
    provider_id: String,
    model_id: String,
    tokens_per_second: f64,
    measured_at: i64,
}
#[tauri::command]
pub fn model_routing_speeds() -> Vec<SpeedSample> {
    selector_state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .speeds
        .iter()
        .filter_map(|(key, (rate, time))| {
            let (provider, model) = key.split_once('\0')?;
            (crate::models::now_ms() - time < SPEED_TTL).then(|| SpeedSample {
                provider_id: provider.into(),
                model_id: model.into(),
                tokens_per_second: *rate,
                measured_at: *time,
            })
        })
        .collect()
}
fn respond_error(request: tiny_http::Request, status: u16, message: &str) {
    let body = json!({"error":{"message":message,"type":"model_routing_error"}}).to_string();
    let response = tiny_http::Response::from_string(body)
        .with_status_code(status)
        .with_header(tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap());
    let _ = request.respond(response);
}
fn authorized(headers: &[tiny_http::Header], token: &str) -> bool {
    headers.iter().any(|h| {
        (h.field.equiv("Authorization") && h.value.as_str() == format!("Bearer {token}"))
            || (h.field.equiv("x-api-key") && h.value.as_str() == token)
    })
}
fn member_key(member: &RouteMember) -> String {
    format!("{}\0{}", member.provider_id, member.model_id)
}
fn pin_key(session: &str, group: &str, protocol: &str) -> String {
    format!("{session}\0{group}\0{protocol}")
}
fn serve_request(
    request: tiny_http::Request,
    app: &tauri::AppHandle,
    session: &str,
    target: &GatewayTarget,
) {
    serve_with(
        request,
        session,
        target,
        resolve_group,
        |provider, model, protocol| resolve_member(app, provider, model, protocol),
    );
}
fn serve_with<G, M>(
    mut request: tiny_http::Request,
    session: &str,
    target: &GatewayTarget,
    group_resolver: G,
    member_resolver: M,
) where
    G: Fn(
        &str,
        &str,
    ) -> Result<
        (
            RouteGroup,
            Vec<Provider>,
            Vec<(RouteMember, ModelCandidate)>,
        ),
        String,
    >,
    M: Fn(
        &Provider,
        &str,
        &str,
    ) -> Result<
        (
            crate::models::ProviderEndpoint,
            String,
            Vec<(String, String)>,
        ),
        String,
    >,
{
    let generation = target.generation.load(Ordering::SeqCst);
    let connection = request
        .remote_addr()
        .and_then(|peer| target.connections.lock().ok()?.get(peer).cloned());
    let cancelled = || {
        target.cancelled.load(Ordering::SeqCst)
            || target.generation.load(Ordering::SeqCst) != generation
            || target.managed_session && !crate::commands::chat::is_running(session)
            || target.managed_session && connection.is_none()
            || connection.as_ref().is_some_and(|c| c.disconnected())
    };
    if request.method() != &tiny_http::Method::Post {
        respond_error(request, 405, "只接受模型 POST 请求");
        return;
    }
    if !authorized(request.headers(), &target.token) {
        respond_error(request, 401, "本地模型路由认证失败");
        return;
    }
    let path = request
        .url()
        .split('?')
        .next()
        .unwrap_or_default()
        .to_string();
    let protocol = match path.as_str() {
        "/v1/messages" => "anthropic",
        "/v1/responses" | "/v1/chat/completions" => "openai",
        _ => {
            respond_error(request, 404, "模型路由接口不支持");
            return;
        }
    };
    let mut body = Vec::new();
    if request
        .as_reader()
        .take(MAX_REQUEST_BYTES + 1)
        .read_to_end(&mut body)
        .is_err()
        || body.len() as u64 > MAX_REQUEST_BYTES
    {
        respond_error(request, 413, "模型请求超过转发上限");
        return;
    }
    let Ok(payload) = serde_json::from_slice::<Value>(&body) else {
        respond_error(request, 400, "模型请求格式无效");
        return;
    };
    let selected = payload
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let result = group_resolver(selected, protocol);
    let (group, providers, candidates) = match result {
        Ok(v) => v,
        Err(e) => {
            respond_error(request, 503, &e);
            return;
        }
    };
    let pin = pin_key(session, &group.id, protocol);
    let mut attempts = order_members(&group, &candidates, crate::models::now_ms());
    if has_private_resume(&payload) {
        let previous = selector_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pinned
            .get(&pin)
            .cloned();
        attempts.retain(|(member, _)| {
            previous
                .as_ref()
                .is_some_and(|(id, _)| id == &member_key(member))
        });
        if attempts.is_empty() {
            respond_error(
                request,
                409,
                "请求含供应商私有续接或签名上下文，无法安全切换，请用完整历史新建会话",
            );
            return;
        }
    }
    attempts.retain(|(_, candidate)| payload_compatible(&payload, candidate));
    if attempts.is_empty() {
        respond_error(
            request,
            400,
            "路由组没有协议、能力、档位及上下文容量均兼容的模型",
        );
        return;
    }
    let mut failures = 0;
    for (member, candidate) in attempts {
        if cancelled() {
            respond_error(request, 499, "发送已停止");
            return;
        }
        let Some(provider) = providers.iter().find(|p| p.id == member.provider_id) else {
            continue;
        };
        if (provider.api_mode == "Chat" && path.ends_with("/responses"))
            || (provider.api_mode == "Responses" && path.ends_with("/chat/completions"))
        {
            failures += 1;
            continue;
        }
        let Ok((endpoint, secret, extra)) = member_resolver(provider, &member.model_id, protocol)
        else {
            failures += 1;
            continue;
        };
        let Ok(url) = upstream_url(&endpoint.base_url, &path) else {
            failures += 1;
            continue;
        };
        // 私有续接还绑定认证身份和端点；同名模型换密钥或换主机也不能复用旧引用。
        let target_hash = format!(
            "{:x}",
            Sha256::digest(format!("{}\0{}", endpoint.base_url, secret))
        );
        if has_private_resume(&payload)
            && selector_state()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .pinned
                .get(&pin)
                .is_some_and(|(_, hash)| hash != &target_hash)
        {
            respond_error(
                request,
                409,
                "原模型的端点或认证身份已变化，私有上下文不能安全续接，请新建会话",
            );
            return;
        }
        // 每次从原始请求克隆：只替换远端模型 ID，不裁剪历史、引用或工具结果。
        let mut outgoing = payload.clone();
        outgoing["model"] = json!(candidate.model_id);
        let builder = upstream_request(&url, protocol, &secret, &extra, request.headers());
        match builder.send_bytes(&serde_json::to_vec(&outgoing).unwrap_or_default()) {
            Ok(upstream) => {
                let content_type = upstream
                    .header("Content-Type")
                    .unwrap_or("application/json")
                    .to_string();
                let reader = upstream.into_reader();
                if content_type
                    .to_ascii_lowercase()
                    .contains("text/event-stream")
                {
                    match read_first_content(reader, protocol) {
                        Ok((first, reader, started, tokens)) => {
                            if cancelled() {
                                respond_error(request, 499, "发送已停止");
                                return;
                            }
                            selector_state()
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .pinned
                                .insert(pin.clone(), (member_key(&member), target_hash.clone()));
                            let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(8);
                            let response = tiny_http::Response::new(
                                200.into(),
                                vec![tiny_http::Header::from_bytes(
                                    "Content-Type",
                                    "text/event-stream",
                                )
                                .unwrap()],
                                RelayReader::new(rx),
                                None,
                                None,
                            );
                            let key = member_key(&member);
                            let epoch = target.generation.clone();
                            let spawned = std::thread::Builder::new()
                                .name("model-route-stream".into())
                                .spawn(move || {
                                    if tx.send(first).is_ok() {
                                        relay_stream(
                                            reader, tx, started, tokens, key, epoch, generation,
                                        );
                                    }
                                });
                            if spawned.is_err() {
                                respond_error(request, 503, "无法启动响应转发");
                                return;
                            }
                            let _ = request.respond(response);
                            return; // 提交后断流也绝不切换。
                        }
                        Err(_) => {
                            failures += 1;
                            continue;
                        }
                    }
                }
                let mut bytes = Vec::new();
                if reader
                    .take(MAX_RESPONSE_BYTES as u64 + 1)
                    .read_to_end(&mut bytes)
                    .is_err()
                    || bytes.len() > MAX_RESPONSE_BYTES
                    || !json_has_output(&bytes)
                {
                    failures += 1;
                    continue;
                }
                if cancelled() {
                    respond_error(request, 499, "发送已停止");
                    return;
                }
                selector_state()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .pinned
                    .insert(pin.clone(), (member_key(&member), target_hash));
                let _ = request.respond(tiny_http::Response::from_data(bytes).with_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
                ));
                return;
            }
            Err(ureq::Error::Status(code, _)) if !can_failover_http(code) => {
                respond_error(request, code, "上游拒绝当前请求，请检查输入和模型能力");
                return;
            }
            Err(_) => {
                failures += 1;
            }
        }
    }
    if cancelled() {
        respond_error(request, 499, "发送已停止");
    } else {
        respond_error(
            request,
            503,
            &format!("路由组的模型均不可用（{failures} 次尝试），请检查模型配置或稍后重试"),
        );
    }
}
fn resolve_group(
    model: &str,
    protocol: &str,
) -> Result<
    (
        RouteGroup,
        Vec<Provider>,
        Vec<(RouteMember, ModelCandidate)>,
    ),
    String,
> {
    let id = model_routing::parse_model_id(model, protocol)?;
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let group = model_routing::config_for(conn)?
        .groups
        .into_iter()
        .find(|g| g.id == id && g.enabled)
        .ok_or("路由组不存在或已停用")?;
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let real = model_route::model_candidates_from(&providers);
    let candidates = group
        .members
        .iter()
        .flat_map(|m| {
            real.iter()
                .filter(move |c| {
                    c.provider_id == m.provider_id
                        && c.model_id == m.model_id
                        && c.protocol == protocol
                })
                .cloned()
                .map(|c| (m.clone(), c))
        })
        .collect();
    Ok((group, providers, candidates))
}
fn order_members(
    group: &RouteGroup,
    candidates: &[(RouteMember, ModelCandidate)],
    now: i64,
) -> Vec<(RouteMember, ModelCandidate)> {
    let mut state = selector_state().lock().unwrap_or_else(|e| e.into_inner());
    order_with_state(group, candidates, now, &mut state)
}
fn order_with_state(
    group: &RouteGroup,
    candidates: &[(RouteMember, ModelCandidate)],
    now: i64,
    state: &mut SelectorState,
) -> Vec<(RouteMember, ModelCandidate)> {
    let mut rows = candidates.to_vec();
    if rows.len() < 2 {
        return rows;
    }
    let scope = format!("{}:{}", group.id, rows[0].1.protocol);
    let cursor = state.cursors.entry(scope).or_default();
    let start = *cursor;
    *cursor = cursor.saturating_add(1);
    match group.strategy.as_str() {
        "rotate" => {
            let len = rows.len();
            rows.rotate_left(start as usize % len);
        }
        "speed" => {
            let speed = |m: &RouteMember| {
                state
                    .speeds
                    .get(&member_key(m))
                    .filter(|(_, t)| now.saturating_sub(*t) < SPEED_TTL)
                    .map(|(v, _)| *v)
            };
            rows.sort_by(|a, b| match (speed(&a.0), speed(&b.0)) {
                (Some(x), Some(y)) => y.total_cmp(&x),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                _ => std::cmp::Ordering::Equal,
            });
            let unknown: Vec<usize> = rows
                .iter()
                .enumerate()
                .filter(|(_, r)| speed(&r.0).is_none())
                .map(|(i, _)| i)
                .collect();
            // 没有样本时轮换；有样本时每五个自然请求给一个未知/过期成员机会。
            if !unknown.is_empty() && (unknown.len() == rows.len() || start % 5 == 0) {
                let sample_cursor = if unknown.len() == rows.len() {
                    start
                } else {
                    start / 5
                };
                let index = unknown[sample_cursor as usize % unknown.len()];
                let sample = rows.remove(index);
                rows.insert(0, sample);
            }
        }
        _ => {}
    }
    rows
}
fn payload_compatible(payload: &Value, candidate: &ModelCandidate) -> bool {
    let output = payload
        .get("max_tokens")
        .or_else(|| payload.get("max_completion_tokens"))
        .or_else(|| payload.get("max_output_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(4096);
    let input = payload.to_string().len().saturating_add(256) as u64;
    if input.saturating_add(output)
        > candidate.context_window.filter(|n| *n > 0).unwrap_or(32768) as u64
        || candidate
            .max_tokens
            .filter(|n| *n > 0)
            .is_some_and(|n| output > n as u64)
    {
        return false;
    }
    let effort = payload
        .get("reasoning_effort")
        .or_else(|| payload.pointer("/reasoning/effort"))
        .and_then(Value::as_str);
    if effort.is_some_and(|wire| {
        !candidate
            .efforts
            .values()
            .any(|v| v.as_deref() == Some(wire))
    }) {
        return false;
    }
    if payload
        .pointer("/thinking/type")
        .and_then(Value::as_str)
        .is_some_and(|mode| matches!(mode, "enabled" | "adaptive"))
        && !candidate
            .efforts
            .iter()
            .any(|(level, wire)| level != "off" && wire.as_deref().is_some_and(|s| !s.is_empty()))
    {
        return false;
    }
    if !candidate.vision && contains_type(payload, &["image", "image_url", "input_image"]) {
        return false;
    }
    true
}
fn contains_type(value: &Value, types: &[&str]) -> bool {
    match value {
        Value::Object(o) => {
            o.get("type")
                .and_then(Value::as_str)
                .is_some_and(|t| types.contains(&t))
                || o.values().any(|v| contains_type(v, types))
        }
        Value::Array(a) => a.iter().any(|v| contains_type(v, types)),
        _ => false,
    }
}
fn has_private_resume(payload: &Value) -> bool {
    fn signed(v: &Value) -> bool {
        match v {
            Value::Object(o) => {
                o.get("signature")
                    .or_else(|| o.get("encrypted_content"))
                    .is_some_and(|s| s.as_str().is_some_and(|s| !s.is_empty()))
                    || o.values().any(signed)
            }
            Value::Array(a) => a.iter().any(signed),
            _ => false,
        }
    }
    payload
        .get("previous_response_id")
        .is_some_and(|v| !v.is_null() && v.as_str() != Some(""))
        || payload
            .get("conversation")
            .is_some_and(|v| !v.is_null() && v != &json!(false))
        || signed(payload)
}
fn resolve_member(
    app: &tauri::AppHandle,
    provider: &Provider,
    model: &str,
    protocol: &str,
) -> Result<
    (
        crate::models::ProviderEndpoint,
        String,
        Vec<(String, String)>,
    ),
    String,
> {
    let cli = if protocol == "anthropic" {
        "claude"
    } else {
        "codex"
    };
    let route =
        model_route::resolve_for_cli(std::slice::from_ref(provider), &provider.id, cli, model)?;
    let key_ref =
        crate::commands::providers::key_secret_ref_for_routing(&provider.id, &route.key.id)?;
    let secret = dispatch::read_secret(app, &key_ref)
        .filter(|s| !s.trim().is_empty() && !s.contains(['\r', '\n']))
        .ok_or("模型密钥不可用")?;
    let headers = provider
        .headers_json
        .as_deref()
        .and_then(|h| serde_json::from_str::<HashMap<String, String>>(h).ok())
        .unwrap_or_default()
        .into_iter()
        .filter(|(k, v)| header_allowed(k) && !v.contains(['\r', '\n']))
        .collect();
    Ok((route.endpoint.clone(), secret, headers))
}
fn upstream_url(endpoint: &str, path: &str) -> Result<String, String> {
    let mut url = tauri::Url::parse(endpoint.trim()).map_err(|_| "模型端点无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("模型端点无效".into());
    }
    let mut base = url.path().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/messages", "/responses"] {
        if base.ends_with(suffix) {
            base.truncate(base.len() - suffix.len());
            break;
        }
    }
    if base.is_empty() {
        base = "/v1".into();
    }
    url.set_path(&format!(
        "{}{}",
        base,
        path.strip_prefix("/v1").unwrap_or(path)
    ));
    Ok(url.to_string())
}
fn header_allowed(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&c))
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "authorization"
                | "x-api-key"
                | "host"
                | "cookie"
                | "proxy-authorization"
                | "content-length"
                | "connection"
                | "transfer-encoding"
                | "accept-encoding"
        )
}
fn upstream_request(
    url: &str,
    protocol: &str,
    secret: &str,
    extra: &[(String, String)],
    incoming: &[tiny_http::Header],
) -> ureq::Request {
    let mut req = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(90))
        .build()
        .post(url)
        .set("Accept", "text/event-stream, application/json")
        .set("Content-Type", "application/json");
    req = if protocol == "anthropic" {
        req.set("x-api-key", secret)
            .set("anthropic-version", "2023-06-01")
    } else {
        req.set("Authorization", &format!("Bearer {secret}"))
    };
    for h in incoming {
        let name = h.field.as_str().as_str();
        if header_allowed(name) {
            req = req.set(name, h.value.as_str());
        }
    }
    for (name, value) in extra {
        if header_allowed(name) {
            req = req.set(name, value);
        }
    }
    req
}
fn can_failover_http(code: u16) -> bool {
    matches!(code, 401 | 403 | 404 | 408 | 409 | 422 | 429) || code >= 500
}
fn nonempty(v: Option<&Value>) -> bool {
    v.is_some_and(|v| match v {
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
        _ => false,
    })
}
fn visible_delta(v: &Value, protocol: &str) -> bool {
    let kind = v.get("type").and_then(Value::as_str).unwrap_or_default();
    if protocol == "anthropic" {
        return (kind == "content_block_start"
            && (v.pointer("/content_block/type").and_then(Value::as_str) == Some("tool_use")
                || nonempty(v.pointer("/content_block/text"))
                || nonempty(v.pointer("/content_block/thinking"))
                || nonempty(v.pointer("/content_block/data"))))
            || (kind == "content_block_delta"
                && ["/delta/text", "/delta/thinking", "/delta/partial_json"]
                    .iter()
                    .any(|p| nonempty(v.pointer(p))));
    }
    if matches!(
        kind,
        "response.output_text.delta"
            | "response.reasoning_text.delta"
            | "response.reasoning_summary_text.delta"
            | "response.function_call_arguments.delta"
    ) {
        return nonempty(v.get("delta"));
    }
    if kind == "response.output_item.added"
        && v.pointer("/item/type").and_then(Value::as_str) == Some("function_call")
    {
        return true;
    }
    v.get("choices")
        .and_then(Value::as_array)
        .is_some_and(|xs| {
            xs.iter().any(|c| {
                [
                    "/delta/content",
                    "/delta/tool_calls",
                    "/delta/reasoning_content",
                    "/delta/reasoning",
                    "/delta/function_call",
                ]
                .iter()
                .any(|p| nonempty(c.pointer(p)))
            })
        })
}
fn json_has_output(bytes: &[u8]) -> bool {
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else {
        return false;
    };
    if v.get("error").is_some()
        || matches!(
            v.get("status").and_then(Value::as_str),
            Some("failed" | "incomplete")
        )
    {
        return false;
    }
    nonempty(v.get("content"))
        || nonempty(v.get("output"))
        || v.get("choices").and_then(Value::as_array).is_some_and(|a| {
            a.iter().any(|c| {
                nonempty(c.pointer("/message/content"))
                    || nonempty(c.pointer("/message/tool_calls"))
            })
        })
}
fn usage(v: &Value) -> Option<i64> {
    [
        "/usage/completion_tokens",
        "/usage/output_tokens",
        "/response/usage/output_tokens",
        "/message/usage/output_tokens",
    ]
    .iter()
    .find_map(|p| v.pointer(p).and_then(Value::as_i64))
}
fn terminal(v: &Value) -> bool {
    matches!(
        v.get("type").and_then(Value::as_str),
        Some("message_stop" | "response.completed")
    )
}
fn failed(v: &Value) -> bool {
    v.get("error").is_some()
        || matches!(
            v.get("type").and_then(Value::as_str),
            Some("error" | "response.failed" | "response.incomplete")
        )
}
// 按完整 SSE 事件读取，限制单事件而非无限 read_line 分配。
fn read_frame<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut frame = Vec::new();
    loop {
        let mut line = Vec::new();
        let size = (&mut *reader)
            .take((MAX_STREAM_FRAME - frame.len() + 1) as u64)
            .read_until(b'\n', &mut line)
            .map_err(|_| "上游流中断")?;
        if size == 0 {
            return if frame.is_empty() {
                Ok(frame)
            } else {
                Err("上游 SSE 事件未完整结束".into())
            };
        }
        frame.extend_from_slice(&line);
        if frame.len() > MAX_STREAM_FRAME {
            return Err("上游 SSE 事件超过缓冲上限".into());
        }
        if line == b"\n" || line == b"\r\n" {
            return Ok(frame);
        }
    }
}
fn frame_data(frame: &[u8]) -> String {
    String::from_utf8_lossy(frame)
        .lines()
        .filter_map(|l| l.strip_prefix("data:").map(str::trim))
        .collect::<Vec<_>>()
        .join("\n")
}
fn read_first_content<R: Read>(
    reader: R,
    protocol: &str,
) -> Result<(Vec<u8>, BufReader<R>, Instant, Option<i64>), String> {
    let mut reader = BufReader::new(reader);
    let mut prefix = Vec::new();
    let mut tokens = None;
    loop {
        let frame = read_frame(&mut reader)?;
        if frame.is_empty() {
            return Err("上游结束前没有有效输出".into());
        }
        if prefix.len() + frame.len() > MAX_STREAM_FRAME {
            return Err("上游输出前缓冲超过上限".into());
        }
        let data = frame_data(&frame);
        prefix.extend_from_slice(&frame);
        if data == "[DONE]" {
            return Err("上游结束前没有有效输出".into());
        }
        if let Ok(v) = serde_json::from_str::<Value>(&data) {
            if failed(&v) {
                return Err("上游返回错误".into());
            }
            tokens = usage(&v).or(tokens);
            if visible_delta(&v, protocol) {
                return Ok((prefix, reader, Instant::now(), tokens));
            }
            if terminal(&v) {
                return Err("上游结束前没有有效输出".into());
            }
        }
    }
}
struct RelayReader {
    rx: mpsc::Receiver<Vec<u8>>,
    current: Vec<u8>,
    offset: usize,
}
impl RelayReader {
    fn new(rx: mpsc::Receiver<Vec<u8>>) -> Self {
        Self {
            rx,
            current: Vec::new(),
            offset: 0,
        }
    }
}
impl Read for RelayReader {
    fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        while self.offset >= self.current.len() {
            match self.rx.recv() {
                Ok(frame) => {
                    self.current = frame;
                    self.offset = 0;
                }
                Err(_) => return Ok(0),
            }
        }
        let count = output.len().min(self.current.len() - self.offset);
        output[..count].copy_from_slice(&self.current[self.offset..self.offset + count]);
        self.offset += count;
        Ok(count)
    }
}
fn relay_stream<R: Read>(
    mut reader: BufReader<R>,
    tx: mpsc::SyncSender<Vec<u8>>,
    started: Instant,
    mut tokens: Option<i64>,
    member: String,
    epoch: Arc<AtomicU64>,
    generation: u64,
) {
    let mut total = 0;
    let mut complete = false;
    let mut ended = None;
    while epoch.load(Ordering::SeqCst) == generation {
        let Ok(frame) = read_frame(&mut reader) else {
            break;
        };
        if epoch.load(Ordering::SeqCst) != generation {
            break;
        }
        if frame.is_empty() {
            break;
        }
        total += frame.len();
        if total > MAX_RESPONSE_BYTES {
            break;
        }
        let data = frame_data(&frame);
        if data == "[DONE]" {
            complete = true;
            ended.get_or_insert_with(Instant::now);
        } else if let Ok(v) = serde_json::from_str::<Value>(&data) {
            tokens = usage(&v).or(tokens);
            if failed(&v) {
                complete = false;
                let safe = format!(
                    "data: {}\n\n",
                    json!({"type":"error","error":{"message":"上游流中断，本次不会自动重放","type":"model_routing_error"}})
                );
                let _ = tx.send(safe.into_bytes());
                break;
            }
            if terminal(&v) {
                complete = true;
                ended.get_or_insert_with(Instant::now);
            }
        }
        if tx.send(frame).is_err() {
            complete = false;
            break;
        }
        if complete {
            break;
        }
    }
    if complete && epoch.load(Ordering::SeqCst) == generation {
        if let Some(tokens) = tokens.filter(|n| *n > 0) {
            let elapsed = ended
                .unwrap_or_else(Instant::now)
                .duration_since(started)
                .as_secs_f64();
            if elapsed >= 0.01 {
                let rate = tokens as f64 / elapsed;
                let mut state = selector_state().lock().unwrap_or_else(|e| e.into_inner());
                let old = state
                    .speeds
                    .get(&member)
                    .filter(|(_, t)| crate::models::now_ms() - t < SPEED_TTL)
                    .map(|(v, _)| *v)
                    .unwrap_or(rate);
                state
                    .speeds
                    .insert(member, (old * 0.65 + rate * 0.35, crate::models::now_ms()));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    fn row(id: &str) -> (RouteMember, ModelCandidate) {
        (
            RouteMember {
                provider_id: id.into(),
                model_id: format!("m-{id}"),
            },
            ModelCandidate {
                provider_id: id.into(),
                provider_name: id.into(),
                protocol: "openai".into(),
                model_row_id: id.into(),
                model_id: format!("m-{id}"),
                display_name: id.into(),
                vision: false,
                default_effort: None,
                efforts: Default::default(),
                context_window: Some(100000),
                max_tokens: Some(10000),
            },
        )
    }
    fn group(strategy: &str, rows: &[(RouteMember, ModelCandidate)]) -> RouteGroup {
        RouteGroup {
            id: format!("route-{}", uuid::Uuid::new_v4()),
            name: "测试组".into(),
            enabled: true,
            strategy: strategy.into(),
            members: rows.iter().map(|r| r.0.clone()).collect(),
        }
    }
    fn event(v: Value) -> String {
        format!("data: {v}\n\n")
    }
    fn fixture_provider(id: &str, url: &str) -> Provider {
        Provider {
            id: id.into(),
            name: id.into(),
            protocol: "openai".into(),
            api_mode: "Chat".into(),
            sort_order: 0,
            disabled: false,
            headers_json: None,
            fingerprint_json: None,
            keys: vec![],
            models: vec![],
            endpoints: vec![crate::models::ProviderEndpoint {
                id: id.into(),
                base_url: url.into(),
                protocol: "openai".into(),
                enabled: true,
            }],
        }
    }
    fn stream() -> String {
        event(json!({"choices":[{"delta":{"content":"完成"}}]}))
            + &event(json!({"choices":[],"usage":{"completion_tokens":10}}))
            + "data: [DONE]\n\n"
    }
    struct Mock {
        url: String,
        received: Arc<Mutex<Vec<Value>>>,
        worker: Option<std::thread::JoinHandle<()>>,
        stopped: Arc<AtomicBool>,
    }
    impl Mock {
        fn start(status: u16, body: String, epoch: Option<Arc<AtomicU64>>) -> Self {
            let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
            let url = format!("http://{}", server.server_addr());
            let received = Arc::new(Mutex::new(vec![]));
            let capture = received.clone();
            let stopped = Arc::new(AtomicBool::new(false));
            let stop = stopped.clone();
            let worker = std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let mut req = match server.recv_timeout(Duration::from_millis(25)) {
                        Ok(Some(req)) => req,
                        Ok(None) => continue,
                        Err(_) => break,
                    };
                    let mut bytes = Vec::new();
                    req.as_reader().read_to_end(&mut bytes).unwrap();
                    capture
                        .lock()
                        .unwrap()
                        .push(serde_json::from_slice(&bytes).unwrap());
                    if let Some(epoch) = epoch {
                        epoch.fetch_add(1, Ordering::SeqCst);
                    }
                    let _ = req.respond(
                        tiny_http::Response::from_string(body)
                            .with_status_code(status)
                            .with_header(
                                tiny_http::Header::from_bytes("Content-Type", "text/event-stream")
                                    .unwrap(),
                            ),
                    );
                    break;
                }
            });
            Self {
                url,
                received,
                worker: Some(worker),
                stopped,
            }
        }
        fn join(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
            self.worker.take().unwrap().join().unwrap();
        }
    }
    fn run_gateway(
        group: RouteGroup,
        rows: Vec<(RouteMember, ModelCandidate)>,
        urls: Vec<String>,
        mut payload: Value,
        epoch: Arc<AtomicU64>,
    ) -> (u16, String) {
        payload["model"] = json!(format!("{}::openai", group.id));
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let internal = server.server_addr().to_ip().unwrap();
        let front = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", front.local_addr().unwrap());
        let providers: Vec<_> = rows
            .iter()
            .zip(urls)
            .map(|(row, url)| fixture_provider(&row.0.provider_id, &url))
            .collect();
        let target = GatewayTarget {
            base_url: url.clone(),
            token: "local-fixture".into(),
            generation: epoch,
            cancelled: Arc::new(AtomicBool::new(false)),
            managed_session: false,
            connections: Arc::new(Mutex::new(HashMap::new())),
        };
        let stopped = Arc::new(AtomicBool::new(false));
        start_connection_front(front, internal, target.connections.clone(), stopped.clone())
            .unwrap();
        let worker = std::thread::spawn(move || {
            let request = server
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .unwrap();
            serve_with(
                request,
                "isolated-test",
                &target,
                |model, protocol| {
                    model_routing::parse_model_id(model, protocol)?;
                    Ok((group.clone(), providers.clone(), rows.clone()))
                },
                |p, _, _| Ok((p.endpoints[0].clone(), "upstream-fixture".into(), vec![])),
            );
        });
        let response = ureq::post(&url)
            .timeout(Duration::from_secs(15))
            .set("Authorization", "Bearer local-fixture")
            .send_bytes(&serde_json::to_vec(&payload).unwrap());
        let response = match response {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(e) => panic!("mock gateway: {e}"),
        };
        let status = response.status();
        let body = response.into_string().unwrap();
        worker.join().unwrap();
        stopped.store(true, Ordering::SeqCst);
        (status, body)
    }
    #[test]
    fn order_and_rotation_are_deterministic() {
        let rows = vec![row("a"), row("b"), row("c")];
        let mut state = SelectorState::default();
        let g = group("order", &rows);
        for _ in 0..3 {
            assert_eq!(
                order_with_state(&g, &rows, 0, &mut state)[0].0.provider_id,
                "a"
            );
        }
        let g = group("rotate", &rows);
        for expected in ["a", "b", "c", "a"] {
            assert_eq!(
                order_with_state(&g, &rows, 0, &mut state)[0].0.provider_id,
                expected
            );
        }
    }
    #[test]
    fn rotation_is_atomic_across_concurrent_requests() {
        let rows = vec![row("a"), row("b"), row("c")];
        let g = group("rotate", &rows);
        let workers: Vec<_> = (0..30)
            .map(|_| {
                let g = g.clone();
                let rows = rows.clone();
                std::thread::spawn(move || order_members(&g, &rows, 0)[0].0.provider_id.clone())
            })
            .collect();
        let ids: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        for id in ["a", "b", "c"] {
            assert_eq!(ids.iter().filter(|s| s.as_str() == id).count(), 10);
        }
    }
    #[test]
    fn speed_ranks_success_samples_and_explores_unknown_without_locking_twice() {
        let rows = vec![row("a"), row("b"), row("c")];
        let g = group("speed", &rows);
        let mut state = SelectorState::default();
        state.speeds.insert(member_key(&rows[0].0), (20.0, 100));
        state.speeds.insert(member_key(&rows[1].0), (50.0, 100));
        assert_eq!(
            order_with_state(&g, &rows, 101, &mut state)[0]
                .0
                .provider_id,
            "c"
        );
        assert_eq!(
            order_with_state(&g, &rows, 101, &mut state)[0]
                .0
                .provider_id,
            "b"
        );
        let mut fresh = SelectorState::default();
        for id in ["a", "b", "c"] {
            assert_eq!(
                order_with_state(&g, &rows, 101, &mut fresh)[0]
                    .0
                    .provider_id,
                id
            );
        }
    }
    #[test]
    fn speed_expiry_and_equal_rates_keep_stable_order() {
        let rows = vec![row("a"), row("b")];
        let g = group("speed", &rows);
        let mut state = SelectorState::default();
        for r in &rows {
            state.speeds.insert(member_key(&r.0), (50.0, 100));
        }
        assert_eq!(
            order_with_state(&g, &rows, 101, &mut state)[0]
                .0
                .provider_id,
            "a"
        );
        assert_eq!(
            order_with_state(&g, &rows, SPEED_TTL + 101, &mut state)[0]
                .0
                .provider_id,
            "b"
        );
    }
    #[test]
    fn first_content_recognizes_all_three_protocol_streams() {
        for (protocol, initial, output) in [
            (
                "openai",
                json!({"choices":[{"delta":{"role":"assistant"}}]}),
                json!({"choices":[{"delta":{"content":"正文"}}]}),
            ),
            (
                "openai",
                json!({"type":"response.created"}),
                json!({"type":"response.output_text.delta","delta":"正文"}),
            ),
            (
                "anthropic",
                json!({"type":"content_block_start","content_block":{"type":"text","text":""}}),
                json!({"type":"content_block_delta","delta":{"type":"text_delta","text":"正文"}}),
            ),
        ] {
            let bytes = event(initial) + &event(output);
            let (prefix, _, _, _) =
                read_first_content(Cursor::new(bytes.as_bytes()), protocol).unwrap();
            assert_eq!(prefix, bytes.as_bytes());
        }
    }
    #[test]
    fn tool_and_thinking_are_commit_boundaries() {
        assert!(visible_delta(
            &json!({"choices":[{"delta":{"tool_calls":[{"id":"t"}]}}]}),
            "openai"
        ));
        assert!(visible_delta(
            &json!({"type":"response.output_item.added","item":{"type":"function_call"}}),
            "openai"
        ));
        assert!(visible_delta(
            &json!({"type":"content_block_delta","delta":{"thinking":"思考"}}),
            "anthropic"
        ));
        assert!(!visible_delta(
            &json!({"choices":[{"delta":{"content":"","tool_calls":[]}}]}),
            "openai"
        ));
    }
    #[test]
    fn empty_error_and_oversize_streams_fail_before_commit() {
        for bytes in [
            "data: [DONE]\n\n".into(),
            event(json!({"type":"error","error":{"message":"secret"}})),
            event(json!({"type":"response.failed"})),
            "data: {}\n".into(),
            format!("data: {}\n\n", "x".repeat(MAX_STREAM_FRAME + 1)),
        ] {
            assert!(read_first_content(Cursor::new(bytes), "openai").is_err());
        }
    }
    #[test]
    fn private_state_and_capacity_are_guarded() {
        assert!(has_private_resume(&json!({"previous_response_id":"r"})));
        assert!(has_private_resume(
            &json!({"messages":[{"content":[{"type":"thinking","signature":"s"}]}]})
        ));
        assert!(!has_private_resume(&json!({"messages":[]})));
        let (_, mut c) = row("a");
        c.context_window = Some(512);
        assert!(!payload_compatible(
            &json!({"messages":[],"max_tokens":1000}),
            &c
        ));
        c.context_window = Some(100000);
        assert!(!payload_compatible(
            &json!({"messages":[{"content":[{"type":"image_url","image_url":{"url":"mock"}}]}]}),
            &c
        ));
        assert!(!payload_compatible(&json!({"reasoning_effort":"high"}), &c));
    }
    #[test]
    fn url_auth_and_json_validation_are_safe() {
        let target = GatewayTarget {
            base_url: "http://127.0.0.1:12345/v1".into(),
            token: "test".into(),
            generation: Arc::new(AtomicU64::new(0)),
            cancelled: Arc::new(AtomicBool::new(false)),
            managed_session: false,
            connections: Arc::new(Mutex::new(HashMap::new())),
        };
        assert_eq!(target.cli_base_url("claude"), "http://127.0.0.1:12345");
        assert_eq!(target.cli_base_url("codex"), "http://127.0.0.1:12345/v1");
        assert_eq!(target.cli_base_url("grok"), "http://127.0.0.1:12345/v1");
        assert_eq!(
            upstream_url("https://example.test", "/v1/messages").unwrap(),
            "https://example.test/v1/messages"
        );
        assert_eq!(
            upstream_url(
                "https://example.test/api/v1/chat/completions",
                "/v1/responses"
            )
            .unwrap(),
            "https://example.test/api/v1/responses"
        );
        assert!(upstream_url("https://user:password@example.test", "/v1/messages").is_err());
        assert!(authorized(
            &[tiny_http::Header::from_bytes("x-api-key", "token").unwrap()],
            "token"
        ));
        assert!(!authorized(&[], "token"));
        assert!(!json_has_output(b"{\"error\":{\"message\":\"secret\"}}"));
        assert!(!json_has_output(b"{}"));
        assert!(json_has_output(
            b"{\"choices\":[{\"message\":{\"content\":\"ok\"}}]}"
        ));
    }
    #[test]
    fn fallback_preserves_complete_context_over_http() {
        for status in [401, 429, 503] {
            let mut first = Mock::start(status, "secret-value".into(), None);
            let mut second = Mock::start(200, stream(), None);
            let rows = vec![row("a"), row("b")];
            let g = group("order", &rows);
            let payload = json!({"messages":[{"role":"system","content":"规则"},{"role":"assistant","tool_calls":[{"id":"t","type":"function","function":{"name":"read","arguments":"{}"}}]},{"role":"tool","tool_call_id":"t","content":"原结果"},{"role":"user","content":"本轮"}],"stream":true,"tools":[{"type":"function","function":{"name":"read"}}]});
            let (status, body) = run_gateway(
                g,
                rows,
                vec![first.url.clone(), second.url.clone()],
                payload,
                Arc::new(AtomicU64::new(0)),
            );
            assert_eq!(status, 200);
            assert!(body.contains("完成"));
            first.join();
            second.join();
            let mut a = first.received.lock().unwrap()[0].clone();
            let mut b = second.received.lock().unwrap()[0].clone();
            assert_eq!(a["model"], "m-a");
            assert_eq!(b["model"], "m-b");
            a.as_object_mut().unwrap().remove("model");
            b.as_object_mut().unwrap().remove("model");
            assert_eq!(a, b);
        }
    }
    #[test]
    fn empty_sse_retries_but_partial_output_never_replays() {
        for (response, expected_second) in [
            ("data: [DONE]\n\n".into(), 1usize),
            (
                event(json!({"choices":[{"delta":{"content":"已开始"}}]})),
                0,
            ),
        ] {
            let mut first = Mock::start(200, response, None);
            let mut second = Mock::start(200, stream(), None);
            let rows = vec![row("a"), row("b")];
            let g = group("order", &rows);
            let (status, _) = run_gateway(
                g,
                rows,
                vec![first.url.clone(), second.url.clone()],
                json!({"messages":[],"stream":true}),
                Arc::new(AtomicU64::new(0)),
            );
            assert_eq!(status, 200);
            first.join();
            second.join();
            assert_eq!(second.received.lock().unwrap().len(), expected_second);
        }
    }
    #[test]
    fn cancel_and_private_resume_prevent_fallback() {
        let epoch = Arc::new(AtomicU64::new(0));
        let mut first = Mock::start(503, "error".into(), Some(epoch.clone()));
        let mut second = Mock::start(200, stream(), None);
        let rows = vec![row("a"), row("b")];
        let g = group("order", &rows);
        let (status, body) = run_gateway(
            g.clone(),
            rows.clone(),
            vec![first.url.clone(), second.url.clone()],
            json!({"messages":[]}),
            epoch,
        );
        assert_eq!(status, 499);
        assert!(body.contains("发送已停止"));
        first.join();
        second.join();
        assert!(second.received.lock().unwrap().is_empty());
        let (status, _) = run_gateway(
            g,
            rows,
            vec!["http://127.0.0.1:1".into(), "http://127.0.0.1:1".into()],
            json!({"previous_response_id":"private"}),
            Arc::new(AtomicU64::new(0)),
        );
        assert_eq!(status, 409);
    }
    #[test]
    fn all_failed_and_bad_request_errors_do_not_expose_upstream_body() {
        for status in [503, 400] {
            let mut first = Mock::start(status, "sensitive-api-key".into(), None);
            let rows = vec![row("a")];
            let g = group("order", &rows);
            let (result, body) = run_gateway(
                g,
                rows,
                vec![first.url.clone()],
                json!({"messages":[]}),
                Arc::new(AtomicU64::new(0)),
            );
            assert_eq!(result, status);
            assert!(!body.contains("sensitive"));
            first.join();
        }
    }
    #[test]
    fn speed_uses_decode_time_and_valid_usage() {
        let key = format!("test-speed-{}", uuid::Uuid::new_v4());
        let data =
            event(json!({"choices":[],"usage":{"completion_tokens":12}})) + "data: [DONE]\n\n";
        let (tx, rx) = mpsc::sync_channel(8);
        relay_stream(
            BufReader::new(Cursor::new(data)),
            tx,
            Instant::now() - Duration::from_millis(100),
            None,
            key.clone(),
            Arc::new(AtomicU64::new(0)),
            0,
        );
        assert!(rx.into_iter().count() > 0);
        let state = selector_state().lock().unwrap();
        let rate = state.speeds.get(&key).unwrap().0;
        assert!(rate > 0.0 && rate < 130.0);
    }

    #[test]
    fn committed_stream_errors_are_sanitized() {
        let data = event(json!({"type":"error","error":{"message":"sensitive-api-key"}}));
        let (tx, rx) = mpsc::sync_channel(8);
        relay_stream(
            BufReader::new(Cursor::new(data)),
            tx,
            Instant::now(),
            None,
            "error-test".into(),
            Arc::new(AtomicU64::new(0)),
            0,
        );
        let output = String::from_utf8(rx.into_iter().flatten().collect()).unwrap();
        assert!(output.contains("本次不会自动重放"));
        assert!(!output.contains("sensitive-api-key"));
    }

    #[test]
    fn private_resume_rejects_changed_endpoint_or_credentials() {
        let mut upstream = Mock::start(200, stream(), None);
        let rows = vec![row("a")];
        let g = group("order", &rows);
        selector_state().lock().unwrap().pinned.insert(
            pin_key("isolated-test", &g.id, "openai"),
            (member_key(&rows[0].0), "previous-auth-hash".into()),
        );
        let (status, body) = run_gateway(
            g,
            rows,
            vec![upstream.url.clone()],
            json!({"previous_response_id":"private-id"}),
            Arc::new(AtomicU64::new(0)),
        );
        assert_eq!(status, 409);
        assert!(body.contains("认证身份已变化"));
        upstream.join();
        assert!(upstream.received.lock().unwrap().is_empty());
    }
    #[test]
    fn disconnected_tcp_before_first_output_never_attempts_next_member() {
        let first = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let second = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let rows = vec![row("disconnect-a"), row("disconnect-b")];
        let g = group("order", &rows);
        let providers = vec![
            fixture_provider(
                &rows[0].0.provider_id,
                &format!("http://{}", first.server_addr()),
            ),
            fixture_provider(
                &rows[1].0.provider_id,
                &format!("http://{}", second.server_addr()),
            ),
        ];
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let front = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = front.local_addr().unwrap();
        let target = GatewayTarget {
            base_url: format!("http://{address}/v1"),
            token: "fixture".into(),
            generation: Arc::new(AtomicU64::new(0)),
            cancelled: Arc::new(AtomicBool::new(false)),
            managed_session: false,
            connections: Arc::new(Mutex::new(HashMap::new())),
        };
        let stopped = Arc::new(AtomicBool::new(false));
        start_connection_front(
            front,
            server.server_addr().to_ip().unwrap(),
            target.connections.clone(),
            stopped.clone(),
        )
        .unwrap();
        let payload=json!({"model":format!("{}::openai",g.id),"messages":[{"role":"user","content":"上下文"}],"stream":true}).to_string();
        let worker = std::thread::spawn(move || {
            let request = server
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .unwrap();
            serve_with(
                request,
                "disconnect-test",
                &target,
                |_, _| Ok((g.clone(), providers.clone(), rows.clone())),
                |p, _, _| Ok((p.endpoints[0].clone(), "fixture".into(), vec![])),
            );
        });
        let mut client = TcpStream::connect(address).unwrap();
        write!(client,"POST /v1/chat/completions HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer fixture\r\nContent-Length: {}\r\n\r\n{}",payload.len(),payload).unwrap();
        let req = first
            .recv_timeout(Duration::from_secs(10))
            .unwrap()
            .unwrap();
        // 先证明请求已到首成员，再关闭真实客户端；首成员随后才失败。
        client.shutdown(Shutdown::Both).unwrap();
        drop(client);
        let _ = req.respond(tiny_http::Response::from_string("error").with_status_code(503));
        worker.join().unwrap();
        assert!(second
            .recv_timeout(Duration::from_millis(200))
            .unwrap()
            .is_none());
        stopped.store(true, Ordering::SeqCst);
    }
    #[test]
    fn connection_front_does_not_treat_a_silent_live_client_as_cancelled() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (peer, _) = listener.accept().unwrap();
        peer.set_read_timeout(Some(Duration::from_millis(25)))
            .unwrap();
        let state = ClientConnection {
            closed: AtomicBool::new(false),
            probe: Mutex::new(peer),
        };
        assert!(!state.disconnected());
        client.shutdown(Shutdown::Both).unwrap();
        assert!(state.disconnected());
    }
}
