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
    owner: RouteOwner,
    stopped: Arc<AtomicBool>,
    models: Arc<Mutex<HashMap<String, ModelCandidate>>>,
    connections: Arc<Mutex<HashMap<SocketAddr, Arc<ClientConnection>>>>,
}

/// 主会话与子执行代次分别拥有入口。子代理不属于 chat::RUNNING。
#[derive(Clone)]
enum RouteOwner {
    ChatSession(String),
    CliSubagent {
        parent_session_id: String,
        agent_id: String,
        run_generation: u64,
        cancel: tokio::sync::watch::Receiver<bool>,
    },
    #[cfg(test)]
    Fixture,
}

impl RouteOwner {
    fn state_scope(&self, fallback: &str) -> String {
        match self {
            Self::ChatSession(id) => id.clone(),
            Self::CliSubagent { parent_session_id, agent_id, run_generation, .. } =>
                format!("subagent:{parent_session_id}:{agent_id}:{run_generation}"),
            #[cfg(test)] Self::Fixture => fallback.into(),
        }
    }
    fn cancelled(&self) -> bool {
        match self {
            Self::ChatSession(id) => !crate::commands::chat::is_running(id),
            Self::CliSubagent { cancel, .. } => *cancel.borrow() || cancel.has_changed().is_err(),
            #[cfg(test)]
            Self::Fixture => false,
        }
    }

    fn needs_connection(&self) -> bool {
        #[cfg(test)]
        if matches!(self, Self::Fixture) {
            return false;
        }
        true
    }
}

/// DispatchConfig 唯一持有；准备失败、退出、停止与超时均回收本代次。
pub(crate) struct SubagentRouteLease {
    registry_key: String,
    target: GatewayTarget,
}

impl Drop for SubagentRouteLease {
    fn drop(&mut self) {
        self.target.stop();
        if let Ok(mut map) = gateways().lock() {
            if map
                .get(&self.registry_key)
                .is_some_and(|t| t.token == self.target.token)
            {
                map.remove(&self.registry_key);
            }
        }
    }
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
    fn stop(&self) {
        let scope = self.owner.state_scope("");
        if !scope.is_empty() {
            if let Ok(mut state) = selector_state().lock() {
                state.tier_holds.retain(|key, _| key.split('\0').next() != Some(scope.as_str()));
            }
        }
        if !self.cancelled.swap(true, Ordering::SeqCst) {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        self.stopped.store(true, Ordering::SeqCst);
        if let Ok(connections) = self.connections.lock() {
            for state in connections.values() {
                state.closed.store(true, Ordering::SeqCst);
                if let Ok(probe) = state.probe.lock() {
                    let _ = probe.shutdown(Shutdown::Both);
                }
            }
        }
    }

    pub(crate) fn register_model(&self, candidate: ModelCandidate) {
        if let Ok(mut models) = self.models.lock() {
            if !models.contains_key(&candidate.model_id) {
                let scope = self.owner.state_scope("");
                if let Ok(mut state) = selector_state().lock() {
                    state.tier_holds.retain(|key, _| key.split('\0').next() != Some(scope.as_str()));
                }
            }
            // 每次派发只公开本次选择，避免携带其它会话的模型清单。
            models.clear();
            models.insert(candidate.model_id.clone(), candidate);
        }
    }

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
#[derive(Default, Clone)]
struct SelectorState {
    cursors: HashMap<String, u64>,
    speeds: HashMap<String, (f64, i64)>,
    pinned: HashMap<String, (String, String)>,
    /// CR-161：平滑加权轮询（SWRR）按 scope 维护各成员当前权重。
    weighted_currents: HashMap<String, HashMap<String, i64>>,
    /// CR-161：会话防抖滞回状态（key = session:group:protocol → (held_tier, remaining_turns, updated_ms)）。
    tier_holds: HashMap<String, (String, u8, i64)>,
    pool_fingerprints: HashMap<String, String>,
}
fn selector_state() -> &'static Mutex<SelectorState> {
    static STATE: OnceLock<Mutex<SelectorState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(SelectorState::default()))
}
fn gateways() -> &'static Mutex<HashMap<String, GatewayTarget>> {
    static GATEWAYS: OnceLock<Mutex<HashMap<String, GatewayTarget>>> = OnceLock::new();
    GATEWAYS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn supersede_subagent(
    map: &mut HashMap<String, GatewayTarget>,
    parent: &str,
    agent: &str,
    generation: u64,
) -> Result<(), String> {
    for target in map.values() {
        if let RouteOwner::CliSubagent {
            parent_session_id,
            agent_id,
            run_generation,
            ..
        } = &target.owner
        {
            if parent_session_id == parent && agent_id == agent && *run_generation >= generation {
                return Err("子智能体执行代次已存在或过期".into());
            }
        }
    }
    map.retain(|_, target| {
        let previous = matches!(&target.owner, RouteOwner::CliSubagent { parent_session_id, agent_id, .. } if parent_session_id == parent && agent_id == agent);
        if previous { target.stop(); }
        !previous
    });
    Ok(())
}

fn watch_subagent_cancel(target: &GatewayTarget) -> Result<(), String> {
    if matches!(target.owner, RouteOwner::CliSubagent { .. }) {
        let watched = target.clone();
        std::thread::Builder::new()
            .name("subagent-route-cancel".into())
            .spawn(move || {
                while !watched.stopped.load(Ordering::SeqCst) {
                    if watched.owner.cancelled() {
                        watched.stop();
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            })
            .map_err(|_| {
                target.stop();
                "无法启动子智能体路由取消监听"
            })?;
    }
    Ok(())
}
pub(crate) fn cancel_session(session: &str) {
    if let Ok(mut state) = selector_state().lock() {
        state.tier_holds.retain(|key, _| key.split('\0').next() != Some(session));
    }
    if let Ok(map) = gateways().lock() {
        for (key, target) in map.iter() {
            if key == session {
                target.cancelled.store(true, Ordering::SeqCst);
                target.generation.fetch_add(1, Ordering::SeqCst);
            } else if matches!(&target.owner, RouteOwner::CliSubagent { parent_session_id, .. } if parent_session_id == session)
            {
                target.stop();
            }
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
        // 平台/CLI可以在同一会话切换；新派发稍后注册自己的候选，不能沿用旧绑定。
        target.models.lock().map_err(|_| "模型目录不可用")?.clear();
        return Ok(target.clone());
    }
    if map.len() >= 128 {
        return Err("本地路由会话数量已达上限，请稍后重试".into());
    }
    let target = start_gateway(
        app,
        session,
        session,
        RouteOwner::ChatSession(session.into()),
        0,
    )?;
    map.insert(session.to_string(), target.clone());
    Ok(target)
}

pub(crate) fn endpoint_for_subagent(
    app: tauri::AppHandle,
    parent_session_id: &str,
    agent_id: &str,
    generation: u64,
    cancel: &tokio::sync::watch::Receiver<bool>,
) -> Result<(GatewayTarget, SubagentRouteLease), String> {
    if parent_session_id.is_empty() || agent_id.is_empty() || generation == 0 {
        return Err("子智能体路由缺少父会话、代理或执行代次".into());
    }
    let owner = RouteOwner::CliSubagent {
        parent_session_id: parent_session_id.into(),
        agent_id: agent_id.into(),
        run_generation: generation,
        cancel: cancel.clone(),
    };
    if owner.cancelled() {
        return Err("子智能体发送已停止".into());
    }
    let registry_key = format!("subagent\0{parent_session_id}\0{agent_id}\0{generation}");
    let mut map = gateways().lock().map_err(|_| "模型路由入口不可用")?;
    supersede_subagent(&mut map, parent_session_id, agent_id, generation)?;
    if map.len() >= 128 {
        return Err("本地路由会话数量已达上限，请稍后重试".into());
    }
    let target = start_gateway(app, &registry_key, agent_id, owner, generation)?;
    map.insert(registry_key.clone(), target.clone());
    let lease = SubagentRouteLease {
        registry_key,
        target: target.clone(),
    };
    Ok((target, lease))
}

fn start_gateway(
    app: tauri::AppHandle,
    registry_key: &str,
    pin_session: &str,
    owner: RouteOwner,
    generation: u64,
) -> Result<GatewayTarget, String> {
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(|_| "无法启动本地模型路由入口")?;
    let internal = server.server_addr().to_ip().ok_or("本地路由地址不可用")?;
    let front = TcpListener::bind("127.0.0.1:0").map_err(|_| "无法绑定路由连接入口")?;
    let address = front.local_addr().map_err(|_| "本地路由地址不可用")?;
    let target = GatewayTarget {
        base_url: format!("http://{address}/v1"),
        token: uuid::Uuid::new_v4().simple().to_string(),
        generation: Arc::new(AtomicU64::new(generation)),
        cancelled: Arc::new(AtomicBool::new(false)),
        owner,
        stopped: Arc::new(AtomicBool::new(false)),
        models: Arc::new(Mutex::new(HashMap::new())),
        connections: Arc::new(Mutex::new(HashMap::new())),
    };
    let stopped = target.stopped.clone();
    start_connection_front(front, internal, target.connections.clone(), stopped.clone())?;
    let key = registry_key.to_string();
    let session = pin_session.to_string();
    let shared = target.clone();
    watch_subagent_cancel(&target)?;
    std::thread::Builder::new()
        .name("model-route-gateway".into())
        .spawn(move || {
            // 空闲十分钟释放 socket 与线程；新请求重新取得入口，稳定会话指纹不包含端口。
            let mut idle = Instant::now();
            while !stopped.load(Ordering::SeqCst) {
                match server.recv_timeout(Duration::from_millis(100)) {
                    Ok(Some(request)) => {
                        serve_request(request, &app, &session, &shared);
                        idle = Instant::now();
                    }
                    Ok(None)
                        if idle.elapsed() < Duration::from_secs(600)
                            || matches!(shared.owner, RouteOwner::CliSubagent { .. })
                                && !shared.owner.cancelled()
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
        .map_err(|_| {
            target.stop();
            "无法启动模型路由线程"
        })?;
    Ok(target)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedSample {
    pub(crate) provider_id: String,
    pub(crate) model_id: String,
    pub(crate) tokens_per_second: f64,
    pub(crate) measured_at: i64,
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
            || target.owner.cancelled()
            || target.owner.needs_connection() && connection.is_none()
            || connection.as_ref().is_some_and(|c| c.disconnected())
    };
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
    if cancelled() {
        respond_error(request, 499, "发送已停止");
        return;
    }
    if request.method() == &tiny_http::Method::Get && path == "/v1/models" {
        let models = target.models.lock().unwrap_or_else(|e| e.into_inner());
        let data: Vec<_> = models
            .values()
            .map(|m| {
                json!({
                    "id":m.model_id,"object":"model","owned_by":"nestcraft",
                    "name":m.display_name,"context_window":m.context_window.unwrap_or(32768),
                    "api_backend":"chat_completions"
                })
            })
            .collect();
        let response =
            tiny_http::Response::from_string(json!({"object":"list","data":data}).to_string())
                .with_header(
                    tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
                );
        let _ = request.respond(response);
        return;
    }
    if request.method() != &tiny_http::Method::Post {
        respond_error(request, 405, "只接受模型请求与模型目录读取");
        return;
    }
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
    if target
        .models
        .lock()
        .map(|models| !models.is_empty() && !models.contains_key(selected))
        .unwrap_or(true)
    {
        respond_error(request, 400, "本次派发未授权该路由模型");
        return;
    }
    let result = group_resolver(selected, protocol);
    let (group, providers, candidates) = match result {
        Ok(v) => v,
        Err(e) => {
            respond_error(request, 503, &e);
            return;
        }
    };
    let candidates: Vec<_> = candidates.into_iter().filter(|(member, _)| {
        providers.iter().find(|p| p.id == member.provider_id).is_some_and(|p| {
            !((p.api_mode == "Chat" && path.ends_with("/responses"))
                || (p.api_mode == "Responses" && path.ends_with("/chat/completions")))
        })
    }).collect();
    let pin = pin_key(&target.owner.state_scope(session), &group.id, protocol);
    let now = crate::models::now_ms();
    let mut attempts = if has_private_resume(&payload) {
        order_members(&group, &candidates, now)
    } else {
        order_members_for_payload(
            &group,
            &candidates,
            &providers,
            &payload,
            protocol,
            &pin,
            now,
            &member_resolver,
        )
    };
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
    let mut configuration_failures = Vec::new();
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
        let credential_api = if protocol == "anthropic" { "anthropic" }
            else if path.ends_with("/responses") { "openai-responses" } else { "openai-chat" };
        let (endpoint, secret, extra) = match member_resolver(provider, &member.model_id, credential_api)
        {
            Ok(value) => value,
            Err(reason) => {
                failures += 1;
                if configuration_failures.len() < 4 {
                    configuration_failures.push(reason);
                }
                continue;
            }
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
        if group.is_tiered() { apply_tier_effort(&mut outgoing, &candidate, protocol); }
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
            &format!(
                "路由组的模型均不可用（{failures} 次尝试），请检查模型配置或稍后重试{}",
                if configuration_failures.is_empty() {
                    String::new()
                } else {
                    format!("；{}", configuration_failures.join("；"))
                }
            ),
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
        .all_members()
        .into_iter()
        .flat_map(|m| {
            real.iter()
                .filter(|c| {
                    c.provider_id == m.provider_id
                        && c.model_id == m.model_id
                        && c.protocol == protocol
                })
                .cloned()
                .map(|c| (m.clone(), c))
                .collect::<Vec<_>>()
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

pub(crate) fn title_candidates(model: &str, protocol: &str) -> Result<Vec<ModelCandidate>, String> {
    let (group, _, candidates) = resolve_group(model, protocol)?;
    Ok(order_members(&group, &candidates, crate::models::now_ms())
        .into_iter()
        .map(|(_, candidate)| candidate)
        .collect())
}

/// CR-161：从原始协议请求体中提取用于难度分层与条件规则的只读信号（不修改、不裁剪请求体）。
fn extract_signals_from_payload(payload: &Value) -> model_routing::RouteSignalInput {
    fn collect_text(v: &Value, out: &mut String, limit: usize) {
        if out.len() >= limit {
            return;
        }
        match v {
            Value::String(s) => {
                if !out.is_empty() {
                    out.push('\n');
                }
                for ch in s.chars() {
                    if out.len() + ch.len_utf8() > limit {
                        break;
                    }
                    out.push(ch);
                }
            }
            Value::Array(items) => {
                for item in items {
                    collect_text(item, out, limit);
                    if out.len() >= limit {
                        break;
                    }
                }
            }
            Value::Object(map) => {
                if map.get("type").and_then(Value::as_str).is_some_and(|t| t == "tool_result" || t == "function_call_output") { return; }
                if let Some(t) = map.get("text").or_else(|| map.get("content")) {
                    collect_text(t, out, limit);
                }
            }
            _ => {}
        }
    }

    let mut prompt = String::new();
    let mut recent_tool_errors: u32 = 0;
    let mut count_recent_errors = true;
    let failed_tool = |text: &str| {
        serde_json::from_str::<Value>(text).ok().is_some_and(|v| {
            v.get("is_error").and_then(Value::as_bool) == Some(true)
                || v.get("error").is_some_and(|e| !e.is_null() && e != &Value::Bool(false))
                || v.get("exit_code").and_then(Value::as_i64).is_some_and(|n| n != 0)
        }) || text.contains("[exit code: 1]") || text.starts_with("Error:") || text.starts_with("error:")
    };

    if let Some(messages) = payload.get("messages").and_then(Value::as_array) {
        for msg in messages.iter().rev() {
            let role = msg.get("role").and_then(Value::as_str).unwrap_or("");
            if prompt.is_empty() && role == "user" {
                if let Some(content) = msg.get("content") {
                    collect_text(content, &mut prompt, 8192);
                }
            }
            if role == "tool" && count_recent_errors {
                let text = msg.get("content").and_then(Value::as_str).unwrap_or("");
                if failed_tool(text) {
                    recent_tool_errors = recent_tool_errors.saturating_add(1);
                } else { count_recent_errors = false; }
            } else if let Some(blocks) = msg.get("content").and_then(Value::as_array) {
                for block in blocks.iter().rev() {
                    if count_recent_errors && block.get("type").and_then(Value::as_str) == Some("tool_result") {
                        if block.get("is_error").and_then(Value::as_bool) == Some(true) {
                            recent_tool_errors = recent_tool_errors.saturating_add(1);
                        } else { count_recent_errors = false; }
                    }
                }
            }
            if !prompt.is_empty() && recent_tool_errors >= 10 {
                break;
            }
        }
    } else if let Some(input) = payload.get("input") {
        if let Some(items) = input.as_array() {
            for item in items.iter().rev() {
                let role = item.get("role").and_then(Value::as_str).unwrap_or("");
                let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
                if prompt.is_empty() && role == "user" {
                    collect_text(item, &mut prompt, 8192);
                }
                if count_recent_errors && kind == "function_call_output" {
                    let out_str = item
                        .get("output")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if failed_tool(out_str) {
                        recent_tool_errors = recent_tool_errors.saturating_add(1);
                    } else { count_recent_errors = false; }
                }
            }
        } else {
            collect_text(input, &mut prompt, 8192);
        }
    }

    let estimated_tokens = super::platform_agent::estimated_model_input(payload) as u64;
    let has_image = contains_type(payload, &["image", "image_url", "input_image"]);
    let has_tools = payload
        .get("tools")
        .and_then(Value::as_array)
        .is_some_and(|t| !t.is_empty());

    model_routing::RouteSignalInput {
        prompt,
        estimated_tokens,
        has_image,
        has_tools,
        recent_tool_errors,
    }
}

/// CR-161：可选低置信度轻量小模型裁判（显式开启且带超时保护；失败或超时静默回落本地默认档）。
fn try_llm_judge_tier<M>(
    group: &RouteGroup,
    providers: &[Provider],
    signals: &model_routing::RouteSignalInput,
    member_resolver: &M,
) -> Option<String>
where
    M: Fn(
        &Provider,
        &str,
        &str,
    ) -> Result<(crate::models::ProviderEndpoint, String, Vec<(String, String)>), String>,
{
    let judge = &group.classifier.llm_judge;
    if !judge.enabled || judge.provider_id.trim().is_empty() || judge.model_id.trim().is_empty() {
        return None;
    }
    let provider = providers
        .iter()
        .find(|p| p.id == judge.provider_id && !p.disabled)?;
    let protocol = if provider.protocol.to_ascii_lowercase().contains("anthropic") {
        "anthropic"
    } else {
        "openai"
    };
    let credential_api = if protocol == "anthropic" { "anthropic" }
        else if provider.api_mode == "Responses" { "openai-responses" } else { "openai-chat" };
    let (endpoint, secret, extra) = member_resolver(provider, &judge.model_id, credential_api).ok()?;
    let path = if protocol == "anthropic" {
        "/v1/messages"
    } else if provider.api_mode == "Responses" {
        "/v1/responses"
    } else {
        "/v1/chat/completions"
    };
    let url = upstream_url(&endpoint.base_url, path).ok()?;
    let snippet: String = signals.prompt.chars().take(600).collect();
    let judge_prompt = format!(
        "Classify the coding/AI task difficulty into exactly one word: low, medium, or high.\n\
         Signals: estimated_tokens={}, has_image={}, has_tools={}, recent_tool_errors={}.\n\
         User message:\n{}",
        signals.estimated_tokens,
        signals.has_image,
        signals.has_tools,
        signals.recent_tool_errors,
        snippet
    );
    let body = if provider.api_mode == "Responses" && protocol != "anthropic" {
        json!({"model":judge.model_id, "input":judge_prompt, "max_output_tokens":16})
    } else { json!({
        "model": judge.model_id,
        "max_tokens": 12,
        "temperature": 0,
        "messages": [{"role": "user", "content": judge_prompt}]
    }) };
    let timeout = Duration::from_millis(judge.timeout_ms.clamp(500, 5000) as u64);
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout_connect(timeout)
        .timeout_read(timeout)
        .timeout_write(timeout)
        .build();
    let mut req = agent.post(&url).timeout(timeout).set("Content-Type", "application/json");
    if protocol == "anthropic" {
        req = req
            .set("x-api-key", &secret)
            .set("anthropic-version", "2023-06-01");
    } else {
        req = req.set("Authorization", &format!("Bearer {secret}"));
    }
    for (k, v) in extra {
        if header_allowed(&k) {
            req = req.set(&k, &v);
        }
    }
    let resp = req.send_json(body).ok()?;
    let mut bytes = Vec::new();
    resp.into_reader().take(65537).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 65536 { return None; }
    let val: Value = serde_json::from_slice(&bytes).ok()?;
    let raw_text = if protocol == "anthropic" {
        val.pointer("/content/0/text").and_then(Value::as_str)
    } else if provider.api_mode == "Responses" {
        val.pointer("/output/0/content/0/text").and_then(Value::as_str)
    } else {
        val.pointer("/choices/0/message/content")
            .and_then(Value::as_str)
    }?;
    let lower = raw_text.trim().trim_matches('"').to_ascii_lowercase();
    matches!(lower.as_str(), "high" | "low" | "medium").then_some(lower)
}

#[allow(clippy::too_many_arguments)]
fn order_members_for_payload<M>(
    group: &RouteGroup,
    candidates: &[(RouteMember, ModelCandidate)],
    providers: &[Provider],
    payload: &Value,
    protocol: &str,
    pin: &str,
    now: i64,
    member_resolver: &M,
) -> Vec<(RouteMember, ModelCandidate)>
where
    M: Fn(
        &Provider,
        &str,
        &str,
    ) -> Result<(crate::models::ProviderEndpoint, String, Vec<(String, String)>), String>,
{
    if !group.is_tiered() {
        return order_members(group, candidates, now);
    }
    let signals = extract_signals_from_payload(payload);
    let mut eval = model_routing::evaluate_group_difficulty(group, &signals);

    if eval.matched_rule_id.is_none()
        && eval.ambiguous_fallback
        && group.classifier.llm_judge.enabled
    {
        if let Some(judged_tier) = try_llm_judge_tier(group, providers, &signals, member_resolver) {
            eval.tier = judged_tier;
        }
    }

    let mut state = selector_state().lock().unwrap_or_else(|e| e.into_inner());
    state
        .tier_holds
        .retain(|_, (_, _, updated)| now.saturating_sub(*updated) < SPEED_TTL);

    let hold_turns = group.classifier.hold_turns_after_escalate;
    if hold_turns > 0 {
        if eval.tier == "high" {
            state
                .tier_holds
                .insert(pin.to_string(), ("high".into(), hold_turns, now));
        } else if let Some((held_tier, remaining, updated)) = state.tier_holds.get_mut(pin) {
            if held_tier == "high" && *remaining > 0 {
                eval.tier = "high".into();
                *remaining = remaining.saturating_sub(1);
                *updated = now;
            }
        }
    }

    let mut tier_order: Vec<&str> = vec![eval.tier.as_str()];
    if group.fallback_policy.escalate_on_exhausted {
        match eval.tier.as_str() {
            "low" => {
                tier_order.push("medium");
                tier_order.push("high");
            }
            "medium" => tier_order.push("high"),
            _ => {}
        }
    }
    if group.fallback_policy.allow_downgrade && eval.tier == "high" {
        tier_order.push("medium");
    }

    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();

    let mut append_pool = |pool_members: &[RouteMember], strategy: &str, scope_suffix: &str| {
        let matched: Vec<(RouteMember, ModelCandidate)> = pool_members
            .iter()
            .filter_map(|m| {
                candidates
                    .iter()
                    .find(|(cm, _)| cm.same_model(m))
                    .map(|(_, cand)| {
                        let mut cand = cand.clone();
                        cand.default_effort = if matches!(scope_suffix, "low" | "medium" | "high") {
                            Some(group.tiers.pool(scope_suffix).default_effort.clone())
                        } else { None };
                        (m.clone(), cand)
                    })
            })
            // 先排除硬约束不合格的成员，再计算轮转/权重，避免不合格成员占用负载份额。
            .filter(|(_, cand)| {
                let mut outgoing = payload.clone();
                apply_tier_effort(&mut outgoing, cand, protocol);
                payload_compatible(&outgoing, cand)
            })
            .collect();
        let scope = format!("{}:{}:{}", group.id, protocol, scope_suffix);
        let ordered = order_pool_with_state(&scope, strategy, &matched, now, &mut state);
        for row in ordered {
            let k = member_key(&row.0);
            if seen.insert(k) {
                result.push(row);
            }
        }
    };

    if let Some(pinned) = &eval.pinned_member {
        append_pool(std::slice::from_ref(pinned), "order", "pin");
    }
    for tid in tier_order {
        let pool = group.tiers.pool(tid);
        append_pool(&pool.members, &pool.strategy, tid);
    }
    if !group.fallback_policy.fallback_members.is_empty() {
        append_pool(&group.fallback_policy.fallback_members, "order", "fallback");
    }
    result
}

fn order_with_state(
    group: &RouteGroup,
    candidates: &[(RouteMember, ModelCandidate)],
    now: i64,
    state: &mut SelectorState,
) -> Vec<(RouteMember, ModelCandidate)> {
    if candidates.len() < 2 {
        return candidates.to_vec();
    }
    let scope = format!("{}:{}", group.id, candidates[0].1.protocol);
    order_pool_with_state(&scope, &group.strategy, candidates, now, state)
}

fn order_pool_with_state(
    scope: &str,
    strategy: &str,
    candidates: &[(RouteMember, ModelCandidate)],
    now: i64,
    state: &mut SelectorState,
) -> Vec<(RouteMember, ModelCandidate)> {
    let mut rows = candidates.to_vec();
    let fingerprint = rows.iter().map(|(m, _)| format!("{}:{}", member_key(m), m.weight)).collect::<Vec<_>>().join("|");
    if state.pool_fingerprints.get(scope) != Some(&fingerprint) {
        state.pool_fingerprints.insert(scope.into(), fingerprint);
        state.cursors.remove(scope);
        state.weighted_currents.remove(scope);
    }
    if rows.len() < 2 {
        return rows;
    }
    let cursor = state.cursors.entry(scope.to_string()).or_default();
    let start = *cursor;
    *cursor = cursor.saturating_add(1);
    match strategy {
        "rotate" => {
            let len = rows.len();
            rows.rotate_left(start as usize % len);
        }
        "weight" => {
            // 平滑加权轮询（SWRR）：按成员权重 1～100 选出本轮首选，其余按权重降序作为回退链。
            let currents = state
                .weighted_currents
                .entry(scope.to_string())
                .or_default();
            currents.retain(|key, _| rows.iter().any(|(m, _)| member_key(m) == *key));
            let total_weight: i64 = rows
                .iter()
                .map(|(m, _)| i64::from(m.weight.clamp(1, 100)))
                .sum();
            let mut best_idx = 0usize;
            let mut best_val = i64::MIN;
            for (idx, (m, _)) in rows.iter().enumerate() {
                let key = member_key(m);
                let w = i64::from(m.weight.clamp(1, 100));
                let entry = currents.entry(key).or_insert(0);
                *entry += w;
                if *entry > best_val {
                    best_val = *entry;
                    best_idx = idx;
                }
            }
            let chosen_key = member_key(&rows[best_idx].0);
            if let Some(v) = currents.get_mut(&chosen_key) {
                *v -= total_weight;
            }
            let primary = rows.remove(best_idx);
            rows.sort_by(|a, b| b.0.weight.cmp(&a.0.weight));
            rows.insert(0, primary);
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

/// 试算复用相同排序算法，克隆调度状态，不推进真实游标、权重或采样计数。
pub(crate) fn preview_pool_order(
    scope: &str, strategy: &str, candidates: &[(RouteMember, ModelCandidate)],
    speeds: &[SpeedSample],
) -> Vec<(RouteMember, ModelCandidate)> {
    let mut snapshot = selector_state().lock().unwrap_or_else(|e| e.into_inner()).clone();
    for sample in speeds {
        snapshot.speeds.insert(format!("{}\0{}", sample.provider_id, sample.model_id),
            (sample.tokens_per_second, sample.measured_at));
    }
    order_pool_with_state(scope, strategy, candidates, crate::models::now_ms(), &mut snapshot)
}

pub(crate) fn payload_compatible(payload: &Value, candidate: &ModelCandidate) -> bool {
    let output = payload
        .get("max_tokens")
        .or_else(|| payload.get("max_completion_tokens"))
        .or_else(|| payload.get("max_output_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(4096);
    let input = super::platform_agent::estimated_model_input(payload) as u64;
    if input.saturating_mul(11).div_ceil(10).saturating_add(output)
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

/// 只应用本档建议，保留客户端显式思考设置与私有续接；不支持建议档位则保持模型默认。
pub(crate) fn apply_tier_effort(payload: &mut Value, candidate: &ModelCandidate, protocol: &str) {
    if has_private_resume(payload) || payload.get("reasoning_effort").is_some()
        || payload.get("reasoning").is_some() || payload.get("thinking").is_some() { return; }
    let Some(level) = candidate.default_effort.as_deref().filter(|s| !s.is_empty()) else { return; };
    let Some(Some(wire)) = candidate.efforts.get(level) else { return; };
    if protocol == "anthropic" {
        let budget = match level { "minimal" => 1024, "low" => 2048, "medium" => 8192, "high" => 16384, "xhigh" | "max" => 32768, _ => return };
        if payload.get("max_tokens").and_then(Value::as_u64).unwrap_or(4096) > budget {
            payload["thinking"] = json!({"type":"enabled", "budget_tokens":budget});
        }
    } else if payload.get("input").is_some() {
        payload["reasoning"] = json!({"effort":wire});
    } else { payload["reasoning_effort"] = json!(wire); }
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
    let api = match protocol {
        "anthropic" => model_route::ModelApi::AnthropicMessages,
        "openai-chat" => model_route::ModelApi::OpenaiChatCompletions,
        _ => model_route::ModelApi::OpenaiResponses,
    };
    let route =
        model_route::resolve_for_model_api(std::slice::from_ref(provider), &provider.id, api, model)?;
    let key_ref =
        crate::commands::providers::key_secret_ref_for_routing(&provider.id, &route.key.id)?;
    let secret = dispatch::read_secret(app, &key_ref)
        .filter(|s| !s.trim().is_empty() && !s.contains(['\r', '\n']))
        .ok_or_else(|| format!("供应商「{}」的 {} 端点与密钥协议/模型范围已匹配，但密钥秘密值不可读取或为空；请重新保存该密钥", provider.name, protocol))?;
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
                weight: 100,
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
            description: String::new(),
            enabled: true,
            mode: "flat".into(),
            strategy: strategy.into(),
            members: rows.iter().map(|r| r.0.clone()).collect(),
            tiers: model_routing::RouteTiers::default(),
            fallback_policy: model_routing::RouteFallbackPolicy::default(),
            classifier: model_routing::RouteClassifierConfig::default(),
            rules: Vec::new(),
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
        payload: Value,
        epoch: Arc<AtomicU64>,
    ) -> (u16, String) {
        run_gateway_owned(group, rows, urls, payload, epoch, RouteOwner::Fixture)
    }
    fn run_gateway_owned(
        group: RouteGroup,
        rows: Vec<(RouteMember, ModelCandidate)>,
        urls: Vec<String>,
        mut payload: Value,
        epoch: Arc<AtomicU64>,
        owner: RouteOwner,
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
            owner,
            stopped: Arc::new(AtomicBool::new(false)),
            models: Arc::new(Mutex::new(HashMap::new())),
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
    fn cr141_managed_image_checks_vision_and_capacity_without_treating_base64_as_text() {
        let (_, mut candidate) = row("vision-fixture");
        candidate.context_window = Some(32768);
        candidate.vision = true;
        let data = "AAAA".repeat(65536);
        let openai = json!({"messages":[{"role":"user","content":[
            {"type":"image_url","image_url":{"url":format!("data:image/png;base64,{data}")}}
        ]}]});
        let anthropic = json!({"messages":[{"role":"user","content":[{"type":"tool_result","tool_use_id":"read-image",
            "content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":data}}]}]}]});
        for payload in [openai, anthropic] {
            assert!(payload_compatible(&payload, &candidate));
            candidate.vision = false;
            assert!(!payload_compatible(&payload, &candidate));
            candidate.vision = true;
        }
        assert!(!payload_compatible(
            &json!({"messages":[{"role":"user","content":data}]}),
            &candidate
        ));
        assert!(!payload_compatible(
            &json!({"messages":[],"tools":[{"schema":{"type":"image","source":{"type":"base64","media_type":"image/png","data":data}}}]}),
            &candidate
        ));
    }
    #[test]
    fn url_auth_and_json_validation_are_safe() {
        let target = GatewayTarget {
            base_url: "http://127.0.0.1:12345/v1".into(),
            token: "test".into(),
            generation: Arc::new(AtomicU64::new(0)),
            cancelled: Arc::new(AtomicBool::new(false)),
            owner: RouteOwner::Fixture,
            stopped: Arc::new(AtomicBool::new(false)),
            models: Arc::new(Mutex::new(HashMap::new())),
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
            owner: RouteOwner::Fixture,
            stopped: Arc::new(AtomicBool::new(false)),
            models: Arc::new(Mutex::new(HashMap::new())),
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

    fn child_target(
        parent: &str,
        agent: &str,
        generation: u64,
        cancel: tokio::sync::watch::Receiver<bool>,
    ) -> GatewayTarget {
        GatewayTarget {
            base_url: "http://127.0.0.1:1/v1".into(),
            token: uuid::Uuid::new_v4().to_string(),
            generation: Arc::new(AtomicU64::new(generation)),
            cancelled: Arc::new(AtomicBool::new(false)),
            owner: RouteOwner::CliSubagent {
                parent_session_id: parent.into(),
                agent_id: agent.into(),
                run_generation: generation,
                cancel,
            },
            stopped: Arc::new(AtomicBool::new(false)),
            models: Arc::new(Mutex::new(HashMap::new())),
            connections: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    #[test]
    fn cr122_subagent_owner_does_not_require_chat_running_and_is_independently_cancelled() {
        let (first_tx, first_rx) = tokio::sync::watch::channel(false);
        let (_other_tx, other_rx) = tokio::sync::watch::channel(false);
        let first = child_target("fixture-parent", "fixture-child-a", 1, first_rx);
        let other = child_target("fixture-parent", "fixture-child-b", 1, other_rx);
        assert!(!crate::commands::chat::is_running("fixture-child-a"));
        assert!(!first.owner.cancelled());
        assert!(first.owner.needs_connection());
        watch_subagent_cancel(&first).unwrap();
        first_tx.send(true).unwrap();
        for _ in 0..30 {
            if first.stopped.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(first.stopped.load(Ordering::SeqCst));
        assert_eq!(first.generation.load(Ordering::SeqCst), 2);
        assert!(!other.owner.cancelled() && !other.stopped.load(Ordering::SeqCst));
    }

    #[test]
    fn cr122_parent_cancel_stops_children_and_old_drop_cannot_cancel_new_generation() {
        let parent = format!("cr122-parent-{}", uuid::Uuid::new_v4());
        let (_first_tx, first_rx) = tokio::sync::watch::channel(false);
        let (_next_tx, next_rx) = tokio::sync::watch::channel(false);
        let (_sibling_tx, sibling_rx) = tokio::sync::watch::channel(false);
        let first = child_target(&parent, "a", 1, first_rx);
        let next = child_target(&parent, "a", 2, next_rx);
        let sibling = child_target(&parent, "b", 1, sibling_rx);
        let first_key = format!("{parent}-first");
        let next_key = format!("{parent}-next");
        let sibling_key = format!("{parent}-sibling");
        {
            let mut map = gateways().lock().unwrap();
            map.insert(first_key.clone(), first.clone());
            map.insert(sibling_key.clone(), sibling.clone());
            assert!(supersede_subagent(&mut map, &parent, "a", 1).is_err());
            supersede_subagent(&mut map, &parent, "a", 2).unwrap();
            assert!(first.stopped.load(Ordering::SeqCst));
            assert!(!sibling.stopped.load(Ordering::SeqCst));
            map.insert(next_key.clone(), next.clone());
        }
        drop(SubagentRouteLease {
            registry_key: first_key,
            target: first,
        });
        assert!(!next.stopped.load(Ordering::SeqCst));
        cancel_session(&parent);
        assert!(next.stopped.load(Ordering::SeqCst) && sibling.stopped.load(Ordering::SeqCst));
        let mut map = gateways().lock().unwrap();
        map.remove(&next_key);
        map.remove(&sibling_key);
    }

    #[test]
    fn cr122_closed_cancel_channel_fails_closed_and_lease_cleans_registry() {
        let (tx, rx) = tokio::sync::watch::channel(false);
        let target = child_target("parent", "child", 3, rx);
        assert!(!target.owner.cancelled());
        drop(tx);
        assert!(target.owner.cancelled());
        let key = format!("cr122-lease-{}", uuid::Uuid::new_v4());
        gateways()
            .lock()
            .unwrap()
            .insert(key.clone(), target.clone());
        drop(SubagentRouteLease {
            registry_key: key.clone(),
            target: target.clone(),
        });
        assert!(!gateways().lock().unwrap().contains_key(&key));
        assert!(target.stopped.load(Ordering::SeqCst));
    }

    #[test]
    fn cr122_child_http_reaches_upstream_without_chat_registration() {
        let (_tx, cancel) = tokio::sync::watch::channel(false);
        let mut first = Mock::start(429, "busy".into(), None);
        let mut second = Mock::start(200, stream(), None);
        let rows = vec![row("child-a"), row("child-b")];
        let owner = RouteOwner::CliSubagent {
            parent_session_id: "parent".into(),
            agent_id: "isolated-test".into(),
            run_generation: 1,
            cancel,
        };
        let (status, body) = run_gateway_owned(
            group("order", &rows),
            rows,
            vec![first.url.clone(), second.url.clone()],
            json!({"messages":[],"stream":true}),
            Arc::new(AtomicU64::new(1)),
            owner,
        );
        assert_eq!(status, 200);
        assert!(body.contains("完成"));
        first.join();
        second.join();
        assert_eq!(first.received.lock().unwrap().len(), 1);
        assert_eq!(second.received.lock().unwrap().len(), 1);
    }

    #[test]
    fn cr122_catalog_is_authenticated_and_bound_to_selected_virtual_model() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let (_tx, rx) = tokio::sync::watch::channel(false);
        let mut target = child_target("parent", "agent", 1, rx);
        // 此测试直接使用tiny_http，连接隔离另由真实front测试覆盖。
        target.owner = RouteOwner::Fixture;
        target.base_url = format!("http://{}/v1", server.server_addr());
        let mut candidate = row("catalog").1;
        candidate.model_id = "route-catalog::openai".into();
        target.register_model(candidate);
        let base = target.base_url.clone();
        let token = target.token.clone();
        let worker = std::thread::spawn(move || {
            for _ in 0..3 {
                let request = server
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap()
                    .unwrap();
                serve_with(
                    request,
                    "catalog",
                    &target,
                    |_, _| panic!("目录或未授权模型不得解析真实成员"),
                    |_, _, _| panic!("目录不得读取密钥"),
                );
            }
        });
        assert!(matches!(
            ureq::get(&format!("{base}/models")).call(),
            Err(ureq::Error::Status(401, _))
        ));
        let data: Value = ureq::get(&format!("{base}/models"))
            .set("Authorization", &format!("Bearer {token}"))
            .call()
            .unwrap()
            .into_json()
            .unwrap();
        assert_eq!(data["data"][0]["id"], "route-catalog::openai");
        assert_eq!(data["data"].as_array().unwrap().len(), 1);
        let response = ureq::post(&format!("{base}/chat/completions"))
            .set("Authorization", &format!("Bearer {token}"))
            .send_json(json!({"model":"grok-4.6","messages":[]}));
        assert!(matches!(response, Err(ureq::Error::Status(400, _))));
        worker.join().unwrap();
    }

    /// 显式提供本机CLI路径才运行；只使用隔离profile、loopback和不可执行凭据。
    #[test]
    #[ignore = "需设置 CR122_GROK_BIN 指向本机真实 Grok CLI"]
    fn cr122_real_grok_uses_virtual_route_and_fails_over_inside_gateway() {
        let binary = std::env::var("CR122_GROK_BIN").expect("CR122_GROK_BIN");
        let directory =
            std::env::temp_dir().join(format!("cr122-grok-gateway-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(directory.join("work")).unwrap();
        let first = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let second = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let mut rows = vec![row("grok-first"), row("grok-second")];
        for (_, candidate) in &mut rows {
            candidate.context_window = Some(1000000);
            candidate.max_tokens = Some(64000);
        }
        let mut group = group("order", &rows);
        group.id = "route-cr122-real".into();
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
        let captures = Arc::new(Mutex::new(Vec::<Value>::new()));
        let stop_upstream = Arc::new(AtomicBool::new(false));
        let mut upstream_threads = vec![];
        for (index, server) in [first, second].into_iter().enumerate() {
            let capture = captures.clone();
            let stop = stop_upstream.clone();
            upstream_threads.push(std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let Some(mut request) = server.recv_timeout(Duration::from_millis(25)).unwrap() else { continue };
                    let mut body = String::new(); request.as_reader().read_to_string(&mut body).unwrap();
                    let value: Value = serde_json::from_str(&body).unwrap();
                    capture.lock().unwrap().push(json!({"member":index,"body":value}));
                    if index == 0 { let _ = request.respond(tiny_http::Response::from_string("fixture busy").with_status_code(429)); }
                    else {
                        let body = event(json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"m-grok-second","choices":[{"index":0,"delta":{"role":"assistant","content":"RANDOM_NUMBER=7"},"finish_reason":null}]}))
                            + &event(json!({"id":"fixture","object":"chat.completion.chunk","created":1,"model":"m-grok-second","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]})) + "data: [DONE]\n\n";
                        let _ = request.respond(tiny_http::Response::from_string(body).with_header(tiny_http::Header::from_bytes("Content-Type", "text/event-stream").unwrap()));
                    }
                }
            }));
        }
        let internal = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let front = TcpListener::bind("127.0.0.1:0").unwrap();
        let (tx, cancel) = tokio::sync::watch::channel(false);
        let mut target = child_target("isolated-parent", "isolated-grok", 1, cancel);
        target.base_url = format!("http://{}/v1", front.local_addr().unwrap());
        let model = "route-cr122-real::openai";
        let mut candidate = rows[0].1.clone();
        candidate.model_id = model.into();
        candidate.context_window = Some(1000000);
        candidate.max_tokens = Some(64000);
        target.register_model(candidate);
        start_connection_front(
            front,
            internal.server_addr().to_ip().unwrap(),
            target.connections.clone(),
            target.stopped.clone(),
        )
        .unwrap();
        watch_subagent_cancel(&target).unwrap();
        let shared = target.clone();
        let gateway = std::thread::spawn(move || {
            while !shared.stopped.load(Ordering::SeqCst) {
                let Some(request) = internal.recv_timeout(Duration::from_millis(25)).unwrap()
                else {
                    continue;
                };
                serve_with(
                    request,
                    "isolated-grok",
                    &shared,
                    |selected, protocol| {
                        assert_eq!(
                            model_routing::parse_model_id(selected, protocol).unwrap(),
                            group.id
                        );
                        Ok((group.clone(), providers.clone(), rows.clone()))
                    },
                    |p, _, _| Ok((p.endpoints[0].clone(), "fixture-not-real".into(), vec![])),
                );
            }
        });
        let config=format!("[features]\ntelemetry=false\n[model.\"{model}\"]\nmodel=\"{model}\"\nbase_url=\"{}\"\nenv_key=\"XAI_API_KEY\"\napi_backend=\"chat_completions\"\ncontext_window=1000000\nmax_completion_tokens=64000\n",target.base_url);
        std::fs::write(directory.join("config.toml"), config).unwrap();
        let stdout = std::fs::File::create(directory.join("stdout.jsonl")).unwrap();
        let stderr = std::fs::File::create(directory.join("stderr.log")).unwrap();
        let mut command = std::process::Command::new(binary);
        command
            .args(["--output-format", "streaming-json", "--model", model])
            .current_dir(directory.join("work"))
            .stdin(std::process::Stdio::piped())
            .stdout(stdout)
            .stderr(stderr);
        for (key, _) in std::env::vars() {
            if [
                "GROK_",
                "XAI_",
                "OPENAI_",
                "ANTHROPIC_",
                "CLAUDE_",
                "CODEX_",
            ]
            .iter()
            .any(|p| key.starts_with(p))
            {
                command.env_remove(key);
            }
        }
        command
            .env("GROK_HOME", &directory)
            .env("USERPROFILE", &directory)
            .env("GROK_NO_AUTO_UPDATE", "1")
            .env("GROK_XAI_API_BASE_URL", &target.base_url)
            .env("GROK_MODELS_BASE_URL", &target.base_url)
            .env(
                "GROK_MODELS_LIST_URL",
                format!("{}/models", target.base_url),
            )
            .env("XAI_API_KEY", &target.token)
            .env("HTTP_PROXY", "http://127.0.0.1:1")
            .env("HTTPS_PROXY", "http://127.0.0.1:1")
            .env("ALL_PROXY", "http://127.0.0.1:1")
            .env("NO_PROXY", "127.0.0.1,localhost");
        for vendor in ["CLAUDE", "CURSOR", "CODEX"] {
            for cell in ["SKILLS", "RULES", "AGENTS", "MCPS", "HOOKS", "SESSIONS"] {
                command.env(format!("GROK_{vendor}_{cell}_ENABLED"), "false");
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"Reply with RANDOM_NUMBER=7 only. No tools.")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(55);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break Some(status);
            }
            if Instant::now() > deadline {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let _ = tx.send(true);
        target.stop();
        stop_upstream.store(true, Ordering::SeqCst);
        gateway.join().unwrap();
        for thread in upstream_threads {
            thread.join().unwrap();
        }
        let stdout = std::fs::read_to_string(directory.join("stdout.jsonl")).unwrap();
        let calls = captures.lock().unwrap();
        std::fs::write(
            directory.join("calls.json"),
            serde_json::to_string_pretty(&*calls).unwrap(),
        )
        .unwrap();
        eprintln!("CR122_GROK_EVIDENCE={}", directory.display());
        assert!(
            status.is_some_and(|s| s.success()),
            "真实CLI失败，见隔离stderr"
        );
        assert!(stdout.contains("RANDOM_NUMBER=7"));
        assert!(calls.len() >= 2 && calls[0]["member"] == 0 && calls[1]["member"] == 1);
        assert!(
            calls
                .iter()
                .all(|c| c["body"]["model"] == "m-grok-first"
                    || c["body"]["model"] == "m-grok-second")
        );
        let mut a = calls[0]["body"].clone();
        let mut b = calls[1]["body"].clone();
        a.as_object_mut().unwrap().remove("model");
        b.as_object_mut().unwrap().remove("model");
        assert_eq!(a, b);
    }

    #[test]
    fn cr161_smooth_weighted_round_robin_matches_configured_ratio() {
        let mut r1 = row("w70");
        r1.0.weight = 70;
        let mut r2 = row("w30");
        r2.0.weight = 30;
        let rows = [r1, r2];
        let g = group("weight", &rows);
        let mut state = SelectorState::default();
        let mut counts = HashMap::<String, usize>::new();
        for _ in 0..10 {
            let picked = order_with_state(&g, &rows, 0, &mut state)[0]
                .0
                .provider_id
                .clone();
            *counts.entry(picked).or_default() += 1;
        }
        assert_eq!(counts.get("w70").copied(), Some(7));
        assert_eq!(counts.get("w30").copied(), Some(3));
    }

    #[test]
    fn cr161_latest_user_text_excludes_tool_results_and_counts_consecutive_failures() {
        let payload = json!({"messages":[
            {"role":"user","content":"架构重构与并发排障"},
            {"role":"assistant","content":"执行工具"},
            {"role":"user","content":[{"type":"tool_result","is_error":true,"content":"用户关键词不能来自工具输出"}]}
        ]});
        let signal = extract_signals_from_payload(&payload);
        assert_eq!(signal.prompt, "架构重构与并发排障");
        assert_eq!(signal.recent_tool_errors, 1);
        let payload = json!({"messages":[
            {"role":"tool","content":"Error: old failure"},
            {"role":"tool","content":"success"},
            {"role":"tool","content":"Error: last failure"},
            {"role":"user","content":"继续"}
        ]});
        assert_eq!(extract_signals_from_payload(&payload).recent_tool_errors, 1);
        let response = json!({"input":[{"role":"user","content":"原任务"},{"role":"assistant","type":"message","content":"模型回复"}]});
        assert_eq!(extract_signals_from_payload(&response).prompt, "原任务");
    }

    #[test]
    fn cr161_tier_effort_preserves_explicit_parameters_and_private_resume() {
        let mut candidate = row("effort").1;
        candidate.default_effort = Some("high".into());
        candidate.efforts.insert("high".into(), Some("high".into()));
        let mut body = json!({"messages":[]});
        apply_tier_effort(&mut body, &candidate, "openai");
        assert_eq!(body["reasoning_effort"], "high");
        let mut body = json!({"input":[]});
        apply_tier_effort(&mut body, &candidate, "openai");
        assert_eq!(body["reasoning"]["effort"], "high");
        let mut body = json!({"reasoning_effort":"low"});
        apply_tier_effort(&mut body, &candidate, "openai");
        assert_eq!(body["reasoning_effort"], "low");
        let mut body = json!({"previous_response_id":"private"});
        apply_tier_effort(&mut body, &candidate, "openai");
        assert!(body.get("reasoning_effort").is_none());
    }

    #[test]
    fn cr161_weight_changes_reset_and_preview_does_not_advance_selector() {
        let mut a = row("70"); a.0.weight = 70;
        let mut b = row("30"); b.0.weight = 30;
        let mut local = SelectorState::default();
        let first = order_pool_with_state("reset", "weight", &[a.clone(), b.clone()], 0, &mut local);
        assert_eq!(first[0].0.provider_id, "70");
        a.0.weight = 10; b.0.weight = 90;
        let next = order_pool_with_state("reset", "weight", &[a.clone(), b.clone()], 0, &mut local);
        assert_eq!(next[0].0.provider_id, "30");
        let g = group("rotate", &[a.clone(), b.clone()]);
        let scope = format!("{}:openai", g.id);
        let first = preview_pool_order(&scope, "rotate", &[a.clone(), b.clone()], &[]);
        let second = preview_pool_order(&scope, "rotate", &[a.clone(), b.clone()], &[]);
        assert_eq!(first[0].0.provider_id, second[0].0.provider_id);
        assert_eq!(order_members(&g, &[a,b], 0)[0].0.provider_id, first[0].0.provider_id);
    }

    #[test]
    fn cr161_tiered_routing_dispatches_by_difficulty_escalates_and_holds() {
        let low_row = row("low");
        let med_row = row("med");
        let high_row = row("high");
        let mut low_mock = Mock::start(200, stream(), None);
        let mut med_mock = Mock::start(200, stream(), None);
        let mut high_mock = Mock::start(200, stream(), None);
        let epoch = Arc::new(AtomicU64::new(0));

        let mut g = group("order", &[]);
        g.mode = "tiered".into();
        g.tiers.low.members = vec![low_row.0.clone()];
        g.tiers.medium.members = vec![med_row.0.clone()];
        g.tiers.high.members = vec![high_row.0.clone()];
        g.classifier.hold_turns_after_escalate = 2;

        let urls = vec![low_mock.url.clone(), med_mock.url.clone(), high_mock.url.clone()];
        let candidates = vec![low_row.clone(), med_row.clone(), high_row.clone()];

        // 1. 低难度请求 → 命中 low 上游
        let low_payload = json!({
            "messages": [{"role": "user", "content": "你好，什么是 HTTP 429？请用两句话解释一下。"}],
            "stream": true
        });
        let (code1, _) = run_gateway(
            g.clone(),
            candidates.clone(),
            urls.clone(),
            low_payload.clone(),
            epoch.clone(),
        );
        assert_eq!(code1, 200);
        assert_eq!(low_mock.received.lock().unwrap().len(), 1);
        assert_eq!(high_mock.received.lock().unwrap().len(), 0);

        // 2. 高难度并发排障请求 → 命中 high 上游并激活防抖保持
        let long_trace = "stack trace frame at sqlite3LockAndPrepare ".repeat(260);
        let high_payload = json!({
            "messages": [
                {"role": "system", "content": long_trace},
                {"role": "user", "content": "Rust SQLite 并发事务死锁，请分步骤根因分析：1. 对比锁升级路径；2. 给出零数据丢失的重构架构方案。\n```rust\nlet tx = conn.transaction()?;\n```"}
            ],
            "tools": [{"type": "function", "function": {"name": "read_file"}}],
            "stream": true
        });
        let (code2, _) = run_gateway(
            g.clone(),
            candidates.clone(),
            urls.clone(),
            high_payload,
            epoch.clone(),
        );
        assert_eq!(code2, 200);
        assert_eq!(high_mock.received.lock().unwrap().len(), 1);
        high_mock.join();

        // 3. 同一会话防抖滞回：紧接着发一条短消息仍保持高档（hold_turns_after_escalate = 2）
        let mut high_mock2 = Mock::start(200, stream(), None);
        let urls_turn3 = vec![
            low_mock.url.clone(),
            med_mock.url.clone(),
            high_mock2.url.clone(),
        ];
        let (code3, _) = run_gateway(
            g.clone(),
            candidates.clone(),
            urls_turn3,
            low_payload,
            epoch.clone(),
        );
        assert_eq!(code3, 200);
        assert_eq!(
            high_mock2.received.lock().unwrap().len(),
            1,
            "防抖期内短消息应保持高档"
        );

        low_mock.join();
        med_mock.join();
        high_mock2.join();

        // 4. 低档上游 503 时自动向上升档至中档
        let mut fail_low = Mock::start(503, "busy".into(), None);
        let mut ok_med = Mock::start(200, stream(), None);
        let mut g2 = group("order", &[]);
        g2.mode = "tiered".into();
        g2.tiers.low.members = vec![low_row.0.clone()];
        g2.tiers.medium.members = vec![med_row.0.clone()];
        g2.fallback_policy.escalate_on_exhausted = true;
        let urls2 = vec![fail_low.url.clone(), ok_med.url.clone()];
        let (code4, _) = run_gateway(
            g2.clone(),
            vec![low_row, med_row],
            urls2,
            json!({
                "messages": [{"role": "user", "content": "你好，什么是 TCP？"}],
                "stream": true
            }),
            epoch,
        );
        assert_eq!(code4, 200);
        assert_eq!(fail_low.received.lock().unwrap().len(), 1);
        assert_eq!(ok_med.received.lock().unwrap().len(), 1);
        fail_low.join();
        ok_med.join();
    }
}
