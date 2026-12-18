//! 按当前用户请求授予的单轮 CLI 派发能力。它不进入公共 workbench 目录。
//! 每个目标至多派发一次，执行器证据只能由已启动子进程发出的事件提供。

use super::{ai_tools::ToolContext, subagent};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::watch;

pub(crate) use super::child_dispatch_stdio::TOKEN_ENV;
use super::child_dispatch_stdio::{MAX_BODY, MODE, URL_ENV};

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DispatchIntent {
    Named(Vec<&'static str>),
    Automatic,
}

/// 只检查本轮用户原话的直接派发请求。意图和目标分开：没有显式目标时，
/// 由宿主提供合格平台目录，而不是把空目标误当成允许原生代理替代。
pub(crate) fn dispatch_intent(text: &str) -> Option<DispatchIntent> {
    let first = text
        .trim()
        .split(['\n', '。', '！', '？', ';', '；'])
        .next()
        .unwrap_or("")
        .trim();
    if first.contains(['`', '"', '「', '“', '<', '>'])
        || [
            "不要派发",
            "不要调用",
            "不要启动",
            "不要实际启动",
            "不启动",
            "不执行",
            "仅说明",
            "只说明",
            "只展示",
            "模拟",
            "示例",
            "样例",
        ]
        .iter()
        .any(|word| first.contains(word))
    {
        return None;
    }
    let lower = first.to_ascii_lowercase();
    let mut action = lower.as_str();
    for _ in 0..4 {
        let Some(rest) = ["请你", "请", "帮我", "麻烦", "现在", "please "]
            .iter()
            .find_map(|prefix| action.strip_prefix(prefix))
        else {
            break;
        };
        action = rest.trim_start();
    }
    let Some(rest) = [
        "派发",
        "调用",
        "委派",
        "安排",
        "使用",
        "用",
        "让",
        "启动",
        "创建",
        "开",
        "运行",
        "dispatch ",
        "spawn ",
        "launch ",
        "start ",
        "delegate ",
        "use ",
    ]
    .iter()
    .find_map(|prefix| action.strip_prefix(prefix)) else {
        return None;
    };
    // 只读取角色名词前的目标列表。后面的任务可能提到其他 CLI，它们不是派发对象。
    let Some(end) = ["子代理", "子智能体", " agent", " cli"]
        .iter()
        .filter_map(|role| rest.find(role))
        .min()
        .or_else(|| {
            ["agents", "subagents"]
                .iter()
                .any(|role| rest.starts_with(role))
                .then_some(0)
        })
    else {
        return None;
    };
    let target = &rest[..end];
    if target.contains(['不', '勿', '别', '?'])
        || target.contains("不要")
        || target
            .split_ascii_whitespace()
            .any(|word| matches!(word, "not" | "without" | "except" | "mock" | "simulate"))
        || target.len() > 240
    {
        return None;
    }
    let targets: Vec<_> = ["codex", "claude", "grok"]
        .into_iter()
        .filter(|cli| {
            let words = target.split(|c: char| !c.is_ascii_alphabetic());
            words
                .clone()
                .any(|word| word == *cli || *cli == "claude" && word == "calude")
        })
        .collect();
    let unknown_target = target
        .split(|character: char| !character.is_ascii_alphabetic())
        .filter(|word| !word.is_empty())
        .any(|word| {
            ![
                "codex",
                "claude",
                "calude",
                "grok",
                "code",
                "cli",
                "and",
                "or",
                "the",
                "a",
                "an",
                "one",
                "two",
                "three",
                "platform",
                "available",
                "installed",
                "enabled",
            ]
            .contains(&word)
        });
    if unknown_target {
        return Some(DispatchIntent::Named(Vec::new()));
    }
    if targets.is_empty() {
        Some(DispatchIntent::Automatic)
    } else {
        Some(DispatchIntent::Named(targets))
    }
}

pub(crate) fn authorized_clis(text: &str) -> Vec<&'static str> {
    match dispatch_intent(text) {
        Some(DispatchIntent::Named(targets)) => targets,
        _ => Vec::new(),
    }
}

pub(crate) fn tool_call_id(turn: &str, cli: &str) -> String {
    format!("dispatch:{turn}:{cli}")
}

fn permission_for(parent: Option<&str>, cli: &str) -> Result<&'static str, String> {
    match parent.unwrap_or("default") {
        "plan" | "default" if cli == "grok" => {
            Err("Grok 尚无与父轮只读档等价的执行模式，未启动，也未改用其他 CLI".into())
        }
        "plan" | "default" => Ok("plan"),
        "auto" if cli == "grok" => Ok("default"),
        "auto" => Ok("auto"),
        "agent" => Ok("agent"),
        "full" => Ok("full"),
        _ => Err("父轮权限档位未知，不能派发".into()),
    }
}

#[derive(Clone)]
struct Launch {
    order: usize,
    args: Value,
    agent_id: Option<String>,
    task_name: String,
    error: Option<String>,
}

struct State {
    ctx: ToolContext,
    turn: String,
    allowed: Vec<String>,
    require_all: bool,
    permission: Option<String>,
    token: String,
    stopped: AtomicBool,
    released: AtomicBool,
    launches: Mutex<BTreeMap<String, Launch>>,
    observed: Mutex<BTreeMap<String, Value>>,
    evidence: Arc<Mutex<BTreeMap<String, Value>>>,
    projections: Arc<Mutex<Vec<Value>>>,
    channel: Channel<Value>,
    cancel: watch::Sender<bool>,
    abort: watch::Receiver<bool>,
    app: Option<tauri::AppHandle>,
    protocol: Mutex<ProtocolEvidence>,
}

#[derive(Default)]
struct ProtocolEvidence {
    host_ready: bool,
    cli_initialized: bool,
    cli_tools_listed: bool,
}

/// 只由普通聊天宿主持有；Drop 撤回能力并取消本轮已派发子进程。
pub(crate) struct CodexChildDispatch {
    state: Arc<State>,
    url: String,
    finished: bool,
    grok_config: Option<GrokConfigLease>,
}

/// Grok 配置与原生线程同目录。只恢复与本轮写入完全相同的文件，保留其他写入者的内容。
struct GrokConfigLease {
    path: std::path::PathBuf,
    original: Option<Vec<u8>>,
    installed: Vec<u8>,
}

impl Drop for GrokConfigLease {
    fn drop(&mut self) {
        if std::fs::read(&self.path).as_deref().ok() != Some(self.installed.as_slice()) {
            return;
        }
        match &self.original {
            Some(original) => {
                let _ = write_private_config(&self.path, original);
            }
            None => {
                let _ = std::fs::remove_file(&self.path);
            }
        }
    }
}

impl CodexChildDispatch {
    pub(super) fn projections(&self) -> Arc<Mutex<Vec<Value>>> {
        self.state.projections.clone()
    }
    pub(crate) fn start(
        ctx: ToolContext,
        turn_id: &str,
        clis: &[&str],
        parent_permission: Option<&str>,
        channel: Channel<Value>,
        parent_abort: watch::Receiver<bool>,
        app: Option<tauri::AppHandle>,
    ) -> Result<Self, String> {
        Self::start_inner(
            ctx,
            turn_id,
            clis,
            parent_permission,
            channel,
            parent_abort,
            app,
            true,
        )
    }

    pub(crate) fn start_automatic(
        ctx: ToolContext,
        turn_id: &str,
        clis: &[&str],
        parent_permission: Option<&str>,
        channel: Channel<Value>,
        parent_abort: watch::Receiver<bool>,
        app: Option<tauri::AppHandle>,
    ) -> Result<Self, String> {
        Self::start_inner(
            ctx,
            turn_id,
            clis,
            parent_permission,
            channel,
            parent_abort,
            app,
            false,
        )
    }

    fn start_inner(
        ctx: ToolContext,
        turn_id: &str,
        clis: &[&str],
        parent_permission: Option<&str>,
        channel: Channel<Value>,
        parent_abort: watch::Receiver<bool>,
        app: Option<tauri::AppHandle>,
        require_all: bool,
    ) -> Result<Self, String> {
        if ctx.project_id.as_deref().is_none_or(str::is_empty)
            || ctx.session_id.as_deref().is_none_or(str::is_empty)
            || turn_id.is_empty()
            || clis.is_empty()
            || clis
                .iter()
                .any(|cli| !["codex", "claude", "grok"].contains(cli))
        {
            return Err("派发入口缺少有效的本轮项目、会话或目标 CLI".into());
        }
        if *parent_abort.borrow() {
            return Err("本轮已停止，未授予派发能力".into());
        }
        let server =
            tiny_http::Server::http("127.0.0.1:0").map_err(|_| "无法建立本轮本机派发入口")?;
        let address = server.server_addr().to_ip().ok_or("本轮派发地址无效")?;
        let (cancel, abort) = watch::channel(false);
        let state = Arc::new(State {
            ctx,
            turn: turn_id.into(),
            allowed: clis.iter().map(|cli| cli.to_string()).collect(),
            require_all,
            permission: parent_permission.map(str::to_string),
            token: uuid::Uuid::new_v4().simple().to_string(),
            stopped: AtomicBool::new(false),
            released: AtomicBool::new(false),
            launches: Mutex::new(BTreeMap::new()),
            observed: Mutex::new(BTreeMap::new()),
            evidence: Arc::new(Mutex::new(BTreeMap::new())),
            projections: Arc::new(Mutex::new(Vec::new())),
            channel,
            cancel,
            abort,
            app,
            protocol: Mutex::new(ProtocolEvidence::default()),
        });
        let cancelled = state.clone();
        tokio::spawn(async move {
            let mut parent = parent_abort;
            loop {
                if *parent.borrow() {
                    let _ = cancelled.cancel.send(true);
                    break;
                }
                tokio::select! {
                    changed = parent.changed() => { if changed.is_err() { let _ = cancelled.cancel.send(true); break; } }
                    _ = cancelled.cancel.closed() => break,
                    _ = tokio::time::sleep(Duration::from_millis(100)) => {
                        if cancelled.released.load(Ordering::SeqCst) { break; }
                    }
                }
            }
        });
        let shared = state.clone();
        let runtime = tokio::runtime::Handle::current();
        let server_thread = std::thread::Builder::new()
            .name("codex-child-dispatch".into())
            .spawn(move || {
                while !shared.stopped.load(Ordering::SeqCst) && !*shared.abort.borrow() {
                    match server.recv_timeout(Duration::from_millis(100)) {
                        Ok(Some(request)) => {
                            let owner = shared.clone();
                            let handle = runtime.clone();
                            std::thread::spawn(move || serve(request, owner, handle));
                        }
                        Ok(None) => {}
                        Err(_) => break,
                    }
                }
            });
        if server_thread.is_err() {
            state.stopped.store(true, Ordering::SeqCst);
            state.released.store(true, Ordering::SeqCst);
            let _ = state.cancel.send(true);
            return Err("无法启动本轮派发线程".into());
        }
        let bridge = Self {
            state,
            url: format!("http://{address}/mcp"),
            finished: false,
            grok_config: None,
        };
        // 仅验证宿主协议。CLI 的实际握手、目录和派发分别留证，不能由本探针代验。
        verify_host_protocol(bridge.url(), bridge.token(), &bridge.state.tools())?;
        bridge
            .state
            .protocol
            .lock()
            .map_err(|_| "本轮派发协议状态不可用")?
            .host_ready = true;
        Ok(bridge)
    }

    pub(crate) fn token(&self) -> &str {
        &self.state.token
    }
    pub(crate) fn url(&self) -> &str {
        &self.url
    }

    pub(crate) fn install_grok_config(
        &mut self,
        profile: &std::path::Path,
        app_path: &std::path::Path,
    ) -> Result<std::path::PathBuf, String> {
        let path = profile.join("config.toml");
        let original = match std::fs::read(&path) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => return Err("无法读取 Grok 会话 MCP 配置".into()),
        };
        let current = std::str::from_utf8(original.as_deref().unwrap_or_default())
            .map_err(|_| "Grok 会话 MCP 配置编码无效")?;
        if current
            .lines()
            .any(|line| line.contains("nestcraft_dispatch") && line.trim_start().starts_with('['))
        {
            return Err("Grok 会话已有同名派发 MCP 配置，未覆盖已有能力".into());
        }
        let command = app_path.to_str().ok_or("Grok 派发程序路径无法编码")?;
        if command.chars().any(char::is_control) {
            return Err("Grok 派发程序路径无效".into());
        }
        let command = serde_json::to_string(command).map_err(|_| "Grok 派发程序路径无法编码")?;
        let url = serde_json::to_string(self.url()).map_err(|_| "Grok 派发配置无效")?;
        let token = serde_json::to_string(self.token()).map_err(|_| "Grok 派发配置无效")?;
        let mode = super::child_dispatch_stdio::MODE;
        let url_env = super::child_dispatch_stdio::URL_ENV;
        // Grok 会把父进程环境交给其他 stdio 服务，凭证只能放在私有服务器自己的环境。
        let installed = format!("{current}\n[mcp_servers.nestcraft_dispatch]\ncommand = {command}\nargs = [\"{mode}\"]\n\n[mcp_servers.nestcraft_dispatch.env]\n{url_env} = {url}\n{TOKEN_ENV} = {token}\n").into_bytes();
        write_private_config(&path, &installed).map_err(|_| "无法注入本轮 Grok 派发 MCP")?;
        self.grok_config = Some(GrokConfigLease {
            path: path.clone(),
            original,
            installed,
        });
        Ok(path)
    }
    pub(crate) fn codex_override(&self) -> Result<String, String> {
        // Codex 0.174 的直接 HTTP 客户端可能在发出 initialize 前超时。
        // 复用现有 stdio 转发器直连本轮固定 loopback，不继承代理，也不改变执行护栏。
        let command = std::env::current_exe().map_err(|_| "无法确定 Codex 派发 MCP 程序位置")?;
        let command = command
            .to_str()
            .filter(|path| !path.chars().any(char::is_control))
            .ok_or("Codex 派发 MCP 程序路径无法编码")?;
        Ok(format!(
            "mcp_servers.nestcraft_dispatch={{command={},args=[{}],env_vars=[{},{}],required=true,startup_timeout_sec=10,default_tools_approval_mode=\"approve\",tool_timeout_sec=45}}",
            serde_json::to_string(command).map_err(|_| "Codex 派发 MCP 程序路径无法编码")?,
            serde_json::to_string(MODE).unwrap(),
            serde_json::to_string(TOKEN_ENV).unwrap(),
            serde_json::to_string(URL_ENV).unwrap()
        ))
    }

    /// 父 CLI 正常退出后仍等待其已派发子任务，再交给宿主持久化可信事实。
    pub(crate) async fn finish(mut self) -> Vec<Value> {
        self.state.stopped.store(true, Ordering::SeqCst);
        let ids = self.state.owned_ids();
        if !ids.is_empty() {
            // 取消只请求回收；必须等待进程退出后的终态，不把 cancel 当作已经退出。
            let (_drain, drained) = watch::channel(false);
            subagent::wait_subagents(self.state.session(), Some(&ids), None, &drained).await;
        }
        self.finished = true;
        self.state.released.store(true, Ordering::SeqCst);
        let mut rows = self.state.rows();
        let observed = self
            .state
            .observed
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        for row in &mut rows {
            let seen = row["toolCallId"]
                .as_str()
                .and_then(|id| observed.get(id))
                .is_some_and(|received| received == row);
            row["parentObservedTerminal"] = json!(seen);
        }
        rows
    }
}

// 仅用于区分内部自检流量，不是凭证；所有请求仍必须验证本轮随机 Bearer token。
const HOST_PROBE_HEADER: &str = "X-NestCraft-Dispatch-Host-Probe";
const HOST_PROBE_VALUE: &str = "nestcraft-internal-host-probe-v1";

fn verify_host_protocol(url: &str, token: &str, expected_tools: &Value) -> Result<(), String> {
    let http = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout_connect(Duration::from_secs(2))
        .timeout(Duration::from_secs(2))
        .build();
    let post = |method: &str, id: Option<u64>, params: Value| -> Result<Value, String> {
        let mut body = json!({"jsonrpc":"2.0", "method":method, "params":params});
        if let Some(id) = id {
            body["id"] = json!(id);
        }
        let response = http
            .post(url)
            .set("Authorization", &format!("Bearer {token}"))
            .set(HOST_PROBE_HEADER, HOST_PROBE_VALUE)
            .set("Accept", "application/json, text/event-stream")
            .send_json(body)
            .map_err(|error| match error {
                ureq::Error::Status(status, _) => {
                    format!("本轮派发 MCP 宿主自检 {method} 失败：HTTP {status}")
                }
                _ => format!("本轮派发 MCP 宿主自检 {method} 失败：本机连接不可用或超时"),
            })?;
        if id.is_none() {
            return if response.status() == 202 {
                Ok(Value::Null)
            } else {
                Err(format!("本轮派发 MCP 宿主自检 {method} 失败：通知未受理"))
            };
        }
        if response.status() != 200 {
            return Err(format!("本轮派发 MCP 宿主自检 {method} 失败：响应状态无效"));
        }
        let mut bytes = Vec::new();
        response
            .into_reader()
            .take(MAX_BODY + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| format!("本轮派发 MCP 宿主自检 {method} 失败：响应读取失败"))?;
        if bytes.len() > MAX_BODY as usize {
            return Err(format!("本轮派发 MCP 宿主自检 {method} 失败：响应超过限制"));
        }
        let reply: Value = serde_json::from_slice(&bytes)
            .map_err(|_| format!("本轮派发 MCP 宿主自检 {method} 失败：响应不是 JSON"))?;
        if reply["jsonrpc"] != "2.0"
            || reply["id"].as_u64() != id
            || reply.get("error").is_some()
            || reply.get("result").is_none()
        {
            return Err(format!(
                "本轮派发 MCP 宿主自检 {method} 失败：JSON-RPC 结果无效"
            ));
        }
        Ok(reply["result"].clone())
    };
    let initialized = post(
        "initialize",
        Some(1),
        json!({"protocolVersion":"2025-06-18",
        "capabilities":{}, "clientInfo":{"name":"nestcraft_dispatch_host_probe","version":"1"}}),
    )?;
    if initialized["protocolVersion"] != "2025-06-18"
        || initialized["serverInfo"]["name"] != "nestcraft_dispatch"
        || !initialized["capabilities"]["tools"].is_object()
    {
        return Err("本轮派发 MCP 宿主自检 initialize 失败：协议、服务身份或工具能力不匹配".into());
    }
    post("notifications/initialized", None, json!({}))?;
    let catalogue = post("tools/list", Some(2), json!({}))?;
    if catalogue.get("tools") != Some(expected_tools) || catalogue.get("nextCursor").is_some() {
        return Err(
            "本轮派发 MCP 宿主自检 tools/list 失败：必需派发工具目录或任务范围不匹配".into(),
        );
    }
    Ok(())
}

/// 针对宿主生成的私有配置，先完整写入同目录临时文件，再替换目标。
pub(super) fn write_private_config(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = path.with_file_name(format!(
        ".nestcraft-mcp-{}.tmp",
        uuid::Uuid::new_v4().simple()
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary)?;
    let written = file.write_all(bytes);
    drop(file);
    let result = written.and_then(|()| std::fs::rename(&temporary, path));
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

impl Drop for CodexChildDispatch {
    fn drop(&mut self) {
        self.state.stopped.store(true, Ordering::SeqCst);
        self.state.released.store(true, Ordering::SeqCst);
        if !self.finished || *self.state.abort.borrow() {
            let _ = self.state.cancel.send(true);
            for id in self.state.owned_ids() {
                let _ = subagent::stop_subagent(self.state.session(), &id);
            }
        }
    }
}

impl State {
    fn session(&self) -> &str {
        self.ctx.session_id.as_deref().unwrap_or("")
    }
    fn owned_ids(&self) -> Vec<String> {
        self.launches
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .filter_map(|row| row.agent_id.clone())
            .collect()
    }
    fn rows(&self) -> Vec<Value> {
        let protocol = self
            .protocol
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let protocol_evidence = json!({"server":"nestcraft_dispatch", "hostProtocolReady":protocol.host_ready,
            "cliInitializeSeen":protocol.cli_initialized, "cliToolsListSeen":protocol.cli_tools_listed});
        let (not_dispatched_stage, not_dispatched_reason) = if !protocol.host_ready {
            (
                "host_not_ready",
                "宿主派发 MCP 自检未就绪；未实际派发子任务",
            )
        } else if !protocol.cli_initialized {
            (
                "cli_initialize_missing",
                "宿主派发 MCP 已就绪，但未收到主 CLI 的 initialize；未实际派发子任务",
            )
        } else if !protocol.cli_tools_listed {
            (
                "cli_tools_list_missing",
                "主 CLI 已初始化派发 MCP，但未取得 tools/list 目录；未实际派发子任务",
            )
        } else {
            (
                "dispatch_not_called",
                "主 CLI 已取得派发 MCP 工具目录，但未调用 dispatch_cli；未实际派发子任务",
            )
        };
        drop(protocol);
        let launches = self.launches.lock().unwrap_or_else(|e| e.into_inner());
        let evidence = self.evidence.lock().unwrap_or_else(|e| e.into_inner());
        let snapshots = subagent::list_subagents(self.session());
        let mut allowed = self.allowed.iter().collect::<Vec<_>>();
        allowed.sort_by_key(|cli| launches.get(*cli).map_or(usize::MAX, |launch| launch.order));
        allowed
            .into_iter()
            .filter(|cli| self.require_all || launches.contains_key(*cli))
            .map(|cli| {
                let mut row = json!({"source":"nestcraft_dispatch", "turnId":self.turn,
                "toolCallId":tool_call_id(&self.turn, cli), "requestedCli":cli, "actualCli":null,
                "status":"not_dispatched", "taskName":"任务未派发",
                "protocolEvidence":protocol_evidence, "dispatchStage":not_dispatched_stage,
                "output":not_dispatched_reason});
                if let Some(launch) = launches.get(cli) {
                    row["dispatchStage"] = json!(if launch.error.is_some() {
                        "launch_failed"
                    } else {
                        "dispatch_called"
                    });
                    // 未派发原因不能带入已经受理的任务。
                    row["output"] = Value::Null;
                    row["dispatchOrder"] = json!(launch.order);
                    row["taskName"] = json!(launch.task_name);
                    row["fullTask"] = launch.args["task"].clone();
                    row["status"] = json!(if launch.error.is_some() {
                        "launch_failed"
                    } else {
                        "starting"
                    });
                    if let Some(error) = &launch.error {
                        row["output"] = json!(error);
                    }
                    if let Some(id) = &launch.agent_id {
                        row["agentId"] = json!(id);
                        row["generation"] = json!(1);
                        if let Some(snapshot) = snapshots.iter().find(|snapshot| &snapshot.id == id)
                        {
                            row["status"] = json!(snapshot.status);
                            row["output"] = json!(snapshot.output);
                            row["durationMs"] = json!(snapshot.duration_ms);
                            row["tokens"] = json!(snapshot.tokens);
                            if let Some(activity) = &snapshot.activity {
                                row["activity"] = activity.clone();
                            }
                            if let Some(capabilities) = &snapshot.capabilities_snapshot {
                                row["capabilitiesSnapshot"] = capabilities.clone();
                            }
                        }
                        if evidence
                            .get(id)
                            .is_some_and(|event| event["processStarted"] == true)
                        {
                            row["actualCli"] = json!(cli);
                            row["cli"] = json!(cli);
                            row["processStarted"] = json!(true);
                            row["dispatchStage"] = json!("process_started");
                        }
                    }
                }
                row
            })
            .collect()
    }
    fn tools(&self) -> Value {
        let selection = if self.require_all {
            "用户明确指定：必须分别派发枚举中的目标，不可用如实汇报。"
        } else {
            "枚举由平台已安装启用及合格模型配置生成：按当前任务选择适当目标，无需全部启动。"
        };
        json!([{"name":"dispatch_cli", "description":format!("派发平台受管真实 CLI。{selection}每个目标只执行一次。按真实 actualCli 汇报，不能用原生 Codex 子线程冒充其他 CLI。"),
             "inputSchema":{"type":"object","additionalProperties":false,"required":["cli","taskName","task"],"properties":{
                 "cli":{"type":"string","enum":self.allowed},"taskName":{"type":"string","maxLength":80},"task":{"type":"string","maxLength":16000},
                 "skills":{"type":"array","maxItems":24,"items":{"type":"string","maxLength":96}},
                 "mcpServers":{"type":"array","maxItems":24,"items":{"type":"string","maxLength":96}},
                 "toolGroups":{"type":"array","maxItems":11,"items":{"type":"string","enum":["core","knowledge","files","project","memory","search","browser","server","artifacts","media","panel"]}}}}},
            {"name":"wait_cli","description":"等待本轮已派发任务，返回真实 CLI、进程启动证据、状态及结果。等待到期不终止任务。",
            "inputSchema":{"type":"object","additionalProperties":false,"properties":{"timeoutMs":{"type":"integer","minimum":1,"maximum":30000}}}}])
    }
    async fn call(self: &Arc<Self>, name: &str, args: &Value) -> Result<Value, String> {
        if self.stopped.load(Ordering::SeqCst) || *self.abort.borrow() {
            return Err("本轮派发能力已结束".into());
        }
        if name == "wait_cli" {
            let object = args.as_object().ok_or("参数必须为对象")?;
            if object.keys().any(|key| key != "timeoutMs") {
                return Err("wait_cli 不接受身份或路径参数".into());
            }
            let timeout = match args.get("timeoutMs") {
                Some(value) => value
                    .as_u64()
                    .filter(|value| (1..=30000).contains(value))
                    .ok_or("timeoutMs 必须为 1～30000 的整数")?,
                None => 30000,
            };
            let ids = self.owned_ids();
            subagent::wait_subagents(
                self.session(),
                Some(&ids),
                Some(Duration::from_millis(timeout)),
                &self.abort,
            )
            .await;
            let rows = self.rows();
            let mut observed = self.observed.lock().map_err(|_| "本轮派发记录不可用")?;
            for row in &rows {
                if matches!(
                    row["status"].as_str(),
                    Some(
                        "done"
                            | "completed"
                            | "failed"
                            | "launch_failed"
                            | "stopped"
                            | "not_dispatched"
                    )
                ) {
                    if let Some(id) = row["toolCallId"].as_str() {
                        observed.insert(id.into(), row.clone());
                    }
                }
            }
            return Ok(json!({"turnId":self.turn,"agents":rows}));
        }
        if name != "dispatch_cli" {
            return Err("未发布的本轮派发工具".into());
        }
        let (cli, task, name, skills, mcp_servers, tool_groups) =
            validated_args(args, &self.allowed)?;
        let mut launches = self.launches.lock().map_err(|_| "本轮派发记录不可用")?;
        if self.stopped.load(Ordering::SeqCst) || *self.abort.borrow() {
            return Err("本轮派发能力已结束".into());
        }
        if let Some(previous) = launches.get(&cli) {
            if previous.args != *args {
                return Err(
                    "该目标已占用本轮唯一派发名额，请等待已有任务；不能改变参数重复启动".into(),
                );
            }
            drop(launches);
            return Ok(self
                .rows()
                .into_iter()
                .find(|row| row["requestedCli"] == cli)
                .unwrap());
        }
        let mut launch = Launch {
            order: launches.len(),
            args: args.clone(),
            agent_id: None,
            task_name: name.clone(),
            error: None,
        };
        let result = permission_for(self.permission.as_deref(), &cli).and_then(|_| {
            let output = self.channel.clone();
            let evidence = self.evidence.clone();
            let projections = self.projections.clone();
            let turn = self.turn.clone();
            let forwarded = Channel::<Value>::new(move |body| {
                if let InvokeResponseBody::Json(body) = body {
                    if let Ok(mut event) = serde_json::from_str::<Value>(&body) {
                        event["turnId"] = json!(turn);
                        if event["type"] == "subagent" {
                            projections
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .push(event.clone());
                        }
                        if event["processStarted"] == true {
                            if let Some(id) = event["id"].as_str() {
                                evidence
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .insert(id.into(), event.clone());
                            }
                        }
                        let _ = output.send(event);
                    }
                }
                Ok(())
            });
            let mut forwarded_args = json!({"cli":cli,"task":task,"taskName":name});
            if let Some(values) = skills {
                forwarded_args["skills"] = json!(values);
            }
            if let Some(values) = mcp_servers {
                forwarded_args["mcpServers"] = json!(values);
            }
            if let Some(values) = tool_groups {
                forwarded_args["toolGroups"] = json!(values);
            }
            subagent::spawn_host_subagent_for_turn(
                &self.ctx,
                self.session(),
                &self.turn,
                Some(&tool_call_id(&self.turn, &cli)),
                &forwarded_args,
                &forwarded,
                &self.abort,
                self.app.as_ref(),
                self.permission.as_deref(),
            )
        });
        match result {
            Ok(snapshot) => launch.agent_id = Some(snapshot.id),
            Err(error) => {
                launch.error = Some(
                    super::chat::sanitize_error_detail(&error)
                        .unwrap_or_else(|| "CLI 启动失败".into()),
                )
            }
        }
        launches.insert(cli.clone(), launch);
        drop(launches);
        Ok(self
            .rows()
            .into_iter()
            .find(|row| row["requestedCli"] == cli)
            .unwrap())
    }
}

fn validated_args(
    args: &Value,
    allowed: &[String],
) -> Result<(
    String,
    String,
    String,
    Option<Vec<String>>,
    Option<Vec<String>>,
    Option<Vec<String>>,
), String> {
    let object = args.as_object().ok_or("参数必须为对象")?;
    if object
        .keys()
        .any(|key| !["cli", "task", "taskName", "skills", "mcpServers", "toolGroups"].contains(&key.as_str()))
    {
        return Err("派发工具不接受身份、模型、提权、路径或环境参数".into());
    }
    let cli = args["cli"]
        .as_str()
        .filter(|cli| allowed.iter().any(|allowed| allowed == cli))
        .ok_or("目标 CLI 不在本轮用户授权中")?;
    let task = args["task"]
        .as_str()
        .map(str::trim)
        .filter(|task| !task.is_empty() && task.chars().count() <= 16000)
        .ok_or("task 必须为 1～16000 字的自包含任务")?;
    let name = args["taskName"]
        .as_str()
        .map(str::trim)
        .filter(|name| {
            !name.is_empty() && !name.contains(['\r', '\n']) && name.chars().count() <= 80
        })
        .ok_or("taskName 必须为 1～80 字的单行任务名")?;
    let parse_names = |key: &str| -> Result<Option<Vec<String>>, String> {
        let Some(value) = args.get(key) else {
            return Ok(None);
        };
        let list = value.as_array().ok_or_else(|| format!("{key} 必须是字符串数组"))?;
        if list.len() > 24 {
            return Err(format!("{key} 最多 24 项"));
        }
        let mut out = Vec::with_capacity(list.len());
        for value in list {
            let text = value
                .as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty() && text.chars().count() <= 96 && !text.chars().any(char::is_control))
                .ok_or_else(|| format!("{key} 包含非法名称"))?;
            if matches!(key,"skills" | "mcpServers") && !text.bytes().all(|b|b.is_ascii_alphanumeric() || matches!(b,b'_' | b'-')) {
                return Err(format!("{key} 名称格式无效"));
            }
            if !out.iter().any(|item| item == text) {
                out.push(text.to_string());
            }
        }
        Ok(Some(out))
    };
    let skills = parse_names("skills")?;
    let mcp_servers = parse_names("mcpServers")?;
    let tool_groups = parse_names("toolGroups")?;
    if let Some(groups) = tool_groups.as_ref() {
        if groups.iter().any(|group| {
            !matches!(group.as_str(), "core" | "knowledge" | "files" | "project" | "memory" | "search" | "browser" | "server" | "artifacts" | "media" | "panel")
        }) {
            return Err("toolGroups 包含未知工具域".into());
        }
    }
    Ok((cli.into(), task.into(), name.into(), skills, mcp_servers, tool_groups))
}

fn serve(mut request: tiny_http::Request, state: Arc<State>, runtime: tokio::runtime::Handle) {
    let authorized = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Authorization"))
        .is_some_and(|header| header.value.as_str() == format!("Bearer {}", state.token));
    if request
        .headers()
        .iter()
        .any(|header| header.field.equiv("Origin"))
        || !authorized
    {
        let _ =
            request.respond(tiny_http::Response::from_string("forbidden").with_status_code(403));
        return;
    }
    if request.url() != "/mcp" || request.method() != &tiny_http::Method::Post {
        let _ = request.respond(tiny_http::Response::empty(405));
        return;
    }
    if state.stopped.load(Ordering::SeqCst) || *state.abort.borrow() {
        let _ = request.respond(tiny_http::Response::empty(410));
        return;
    }
    let mut bytes = Vec::new();
    let valid = request
        .as_reader()
        .take(MAX_BODY + 1)
        .read_to_end(&mut bytes)
        .is_ok()
        && bytes.len() <= MAX_BODY as usize;
    let value = if valid {
        serde_json::from_slice::<Value>(&bytes).ok()
    } else {
        None
    };
    let Some(value) = value.filter(|value| value["jsonrpc"] == "2.0") else {
        let _ = request.respond(tiny_http::Response::empty(400));
        return;
    };
    let id = value.get("id").cloned();
    let method = value["method"].as_str().unwrap_or("");
    let probe_header = request
        .headers()
        .iter()
        .find(|header| header.field.equiv(HOST_PROBE_HEADER));
    let host_probe = probe_header.is_some_and(|header| header.value.as_str() == HOST_PROBE_VALUE);
    // 自检只允许初始化/目录，不开放工具执行，也不能通过请求设置 host_ready。
    // 就绪后不再接受探针标识，防止外部请求伪装内部流量改变证据。
    if probe_header.is_some()
        && (!host_probe
            || state
                .protocol
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .host_ready
            || !matches!(
                method,
                "initialize" | "notifications/initialized" | "tools/list"
            ))
    {
        let _ = request.respond(tiny_http::Response::empty(403));
        return;
    }
    if method.starts_with("notifications/") && id.is_none() {
        let _ = request.respond(tiny_http::Response::empty(202));
        return;
    }
    let result = match method {
        "initialize" => Ok(
            json!({"protocolVersion":value.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18"),
            "capabilities":{"tools":{}},"serverInfo":{"name":"nestcraft_dispatch","version":"1.0"},
            "instructions":"只处理本轮用户指定的 CLI。执行器身份只认可 actualCli 和 processStarted；未启动或未派发必须如实报告。"}),
        ),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools":state.tools()})),
        "tools/call" => match runtime.block_on(
            state.call(
                value
                    .pointer("/params/name")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                value.pointer("/params/arguments").unwrap_or(&json!({})),
            ),
        ) {
            Ok(value) => Ok(
                json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value,"isError":false}),
            ),
            Err(error) => Ok(json!({"content":[{"type":"text","text":error}],"isError":true})),
        },
        _ => Err("未支持的 MCP 方法"),
    };
    let response = match result {
        Ok(result) => json!({"jsonrpc":"2.0","id":id,"result":result}),
        Err(error) => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":error}}),
    };
    let response = tiny_http::Response::from_string(response.to_string())
        .with_header(tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap());
    let mut protocol =
        (!host_probe && id.is_some() && matches!(method, "initialize" | "tools/list")).then(|| {
            state
                .protocol
                .lock()
                .unwrap_or_else(|error| error.into_inner())
        });
    if request.respond(response).is_ok() {
        if let Some(protocol) = protocol.as_mut() {
            match method {
                "initialize" => protocol.cli_initialized = true,
                "tools/list" => protocol.cli_tools_listed = true,
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cr130_only_current_direct_dispatch_request_grants_named_clis() {
        assert_eq!(
            authorized_clis(
                "派发codex/calude/grok 三个子代理，从 1-10选择一个随机数，然后汇报给我"
            ),
            vec!["codex", "claude", "grok"]
        );
        assert_eq!(
            authorized_clis("请启动 Codex 和 Grok 两个子智能体执行核对"),
            vec!["codex", "grok"]
        );
        assert_eq!(
            authorized_clis("Dispatch Codex, Claude, and Grok agents and report"),
            vec!["codex", "claude", "grok"]
        );
        assert_eq!(
            authorized_clis("派发 Codex 子代理检查 Claude 与 Grok 的文档"),
            vec!["codex"]
        );
        for text in [
            "不要派发codex子代理",
            "怎样派发claude子代理？",
            "文档说：派发codex/grok子代理",
            "请输出 `启动grok agent`",
            "总结结果\n派发codex子代理",
            "请启动 proxycodex 子代理",
            "派发codex子代理但不要启动",
            "派发codex子代理，只展示方案不要实际启动",
        ] {
            assert!(authorized_clis(text).is_empty(), "{text}");
        }
    }

    #[test]
    fn cr141_dispatch_intent_separates_explicit_targets_and_platform_selection() {
        for request in [
            "调用codex/grok/claude三个子智能体，每个生成一张玄武湖的图片，返回给我",
            "请帮我让 codex、Claude Code 和 Grok 三个子代理分别核查结果",
            "使用codex/claude/grok三个子智能体检查报告",
        ] {
            assert_eq!(
                authorized_clis(request),
                vec!["codex", "claude", "grok"],
                "{request}"
            );
        }
        for request in [
            "请派发一个子智能体检查结果",
            "调用平台已安装CLI子智能体检查结果",
            "Use agents to check the result",
        ] {
            assert_eq!(
                dispatch_intent(request),
                Some(DispatchIntent::Automatic),
                "{request}"
            );
        }
        assert_eq!(
            dispatch_intent("调用codex/deepseek两个子智能体"),
            Some(DispatchIntent::Named(vec![])),
            "未知显式目标不能静默丢弃"
        );
        for request in [
            "文档说：调用codex子智能体",
            "请说明如何调用grok子智能体",
            "不要调用codex子智能体",
            "调用codex子智能体，只展示方案不要实际启动",
        ] {
            assert_eq!(dispatch_intent(request), None, "{request}");
        }
    }
    #[test]
    fn cr130_dispatch_scope_and_permission_cannot_be_overridden() {
        let allowed = vec!["codex".into()];
        assert!(validated_args(
            &json!({"cli":"codex","taskName":"核对","task":"检查结果"}),
            &allowed
        )
        .is_ok());
        for args in [
            json!({"cli":"grok","taskName":"核对","task":"检查"}),
            json!({"cli":"codex","taskName":"核对","task":"检查","permission":"full"}),
            json!({"cli":"codex","taskName":"核对","task":"检查","sessionId":"other"}),
        ] {
            assert!(validated_args(&args, &allowed).is_err());
        }
        assert_eq!(permission_for(Some("auto"), "codex").unwrap(), "auto");
        assert_eq!(permission_for(None, "claude").unwrap(), "plan");
        assert!(permission_for(Some("plan"), "grok").is_err());
        assert!(permission_for(Some("unknown"), "codex").is_err());
    }

    #[test]
    fn cr166_private_dispatch_validates_and_keeps_optional_capability_requests() {
        let args = json!({"cli":"codex","taskName":"检查","task":"检查结果","skills":["fixture"],"mcpServers":[],"toolGroups":["core","files","panel"]});
        let (_,_,_,skills,mcps,groups) = validated_args(&args,&["codex".into()]).unwrap();
        assert_eq!(skills,Some(vec!["fixture".into()]));
        assert_eq!(mcps,Some(vec![]));
        assert_eq!(groups,Some(vec!["core".into(),"files".into(),"panel".into()]));
        for value in [json!(null),json!("files"),json!([false]),json!(["basic"])] {
            let mut wrong = args.clone(); wrong["toolGroups"] = value;
            assert!(validated_args(&wrong,&["codex".into()]).is_err());
        }
    }

    #[tokio::test]
    async fn cr130_http_capability_is_private_scoped_and_revoked_at_finish() {
        let (abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ToolContext {
                project_id: Some("fixture-project".into()),
                session_id: Some(format!("fixture-{}", uuid::Uuid::new_v4())),
                data_dir: std::env::temp_dir(),
                execution_feature_id: None,
            },
            "fixture-turn",
            &["codex"],
            Some("plan"),
            Channel::new(|_| Ok(())),
            rx,
            None,
        )
        .unwrap();
        let url = lease.url.clone();
        let token = lease.token().to_string();
        let config = lease.codex_override().unwrap();
        assert!(!config.contains(&token));
        assert!(config.contains("required=true,startup_timeout_sec=10"));
        assert!(config.contains("command=") && config.contains(MODE));
        assert!(config.contains(TOKEN_ENV) && config.contains(URL_ENV));
        assert!(!config.contains("bearer_token_env_var") && !config.contains("url="));
        let initial = lease.state.rows();
        assert_eq!(initial[0]["dispatchStage"], "cli_initialize_missing");
        assert_eq!(
            initial[0]["protocolEvidence"],
            json!({"server":"nestcraft_dispatch",
            "hostProtocolReady":true,"cliInitializeSeen":false,"cliToolsListSeen":false})
        );
        assert!(initial[0]["output"]
            .as_str()
            .unwrap()
            .contains("initialize"));
        let shared = lease.state.clone();
        let requests=tokio::task::spawn_blocking(move|| {
            let rpc=|method:&str,params:Value|json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
            let unauthorized=ureq::post(&url).send_json(rpc("tools/list",json!({}))).unwrap_err();
            assert!(matches!(unauthorized,ureq::Error::Status(403,_)));
            let browser=ureq::post(&url).set("Authorization",&format!("Bearer {token}")).set("Origin","http://localhost:3000").send_json(rpc("tools/list",json!({}))).unwrap_err();
            assert!(matches!(browser,ureq::Error::Status(403,_)));
            let call=|method:&str,params:Value| -> Value {ureq::post(&url).set("Authorization",&format!("Bearer {token}")).send_json(rpc(method,params)).unwrap().into_json().unwrap()};
            let init=call("initialize",json!({"protocolVersion":"2025-06-18"}));
            assert_eq!(init["result"]["serverInfo"]["name"],"nestcraft_dispatch");
            let after_init = shared.rows();
            assert_eq!(after_init[0]["dispatchStage"], "cli_tools_list_missing");
            assert_eq!(after_init[0]["protocolEvidence"]["cliInitializeSeen"], true);
            assert_eq!(after_init[0]["protocolEvidence"]["cliToolsListSeen"], false);
            assert!(after_init[0]["actualCli"].is_null());
            let tools=call("tools/list",json!({}));
            assert_eq!(tools.pointer("/result/tools/0/inputSchema/properties/cli/enum"),Some(&json!(["codex"])));
            let after_list = shared.rows();
            assert_eq!(after_list[0]["dispatchStage"], "dispatch_not_called");
            assert_eq!(after_list[0]["protocolEvidence"]["cliToolsListSeen"], true);
            assert!(after_list[0]["actualCli"].is_null());
            let spoofed_probe = ureq::post(&url).set("Authorization",&format!("Bearer {token}"))
                .set(HOST_PROBE_HEADER,HOST_PROBE_VALUE).send_json(rpc("initialize",json!({"protocolVersion":"2025-06-18"}))).unwrap_err();
            assert!(matches!(spoofed_probe,ureq::Error::Status(403,_)), "就绪后外部不能伪装为内部探针");
            for args in [json!({"cli":"claude","taskName":"检查","task":"检查"}),json!({"cli":"codex","taskName":"检查","task":"检查","permission":"full"})] {
                let denied=call("tools/call",json!({"name":"dispatch_cli","arguments":args}));
                assert_eq!(denied.pointer("/result/isError"),Some(&json!(true)));
            }
            let wait=call("tools/call",json!({"name":"wait_cli","arguments":{"timeoutMs":1}}));
            assert_eq!(wait.pointer("/result/structuredContent/agents/0/status"),Some(&json!("not_dispatched")));
        }).await;
        requests.unwrap();
        let rows = lease.finish().await;
        assert_eq!(rows[0]["actualCli"], Value::Null);
        assert_eq!(rows[0]["status"], "not_dispatched");
        drop(abort);
    }

    #[tokio::test]
    async fn cr148_host_probe_alone_never_claims_cli_handshake_or_dispatch() {
        let (_abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ToolContext {
                project_id: Some("cr148-fixture".into()),
                session_id: Some(format!("cr148-{}", uuid::Uuid::new_v4())),
                data_dir: std::env::temp_dir(),
                execution_feature_id: None,
            },
            "host-only",
            &["codex"],
            Some("plan"),
            Channel::new(|_| Ok(())),
            rx,
            None,
        )
        .unwrap();
        let state = lease.state.clone();
        let rows = lease.finish().await;
        assert_eq!(rows[0]["status"], "not_dispatched");
        assert_eq!(rows[0]["dispatchStage"], "cli_initialize_missing");
        assert!(rows[0]["actualCli"].is_null());
        assert_eq!(rows[0]["protocolEvidence"]["hostProtocolReady"], true);
        assert_eq!(rows[0]["protocolEvidence"]["cliInitializeSeen"], false);
        assert_eq!(rows[0]["protocolEvidence"]["cliToolsListSeen"], false);
        assert!(state.stopped.load(Ordering::SeqCst));
        assert!(state.released.load(Ordering::SeqCst));
    }

    #[test]
    fn cr148_host_probe_rejects_rpc_errors_wrong_identity_and_wrong_catalogue() {
        for fault in ["rpc_error", "identity", "catalogue"] {
            let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
            let url = format!("http://{}/mcp", server.server_addr());
            let fixture = std::thread::spawn(move || {
                for method in ["initialize", "notifications/initialized", "tools/list"] {
                    let mut request = server
                        .recv_timeout(Duration::from_secs(3))
                        .unwrap()
                        .unwrap();
                    assert!(request
                        .headers()
                        .iter()
                        .any(|header| header.field.equiv(HOST_PROBE_HEADER)
                            && header.value.as_str() == HOST_PROBE_VALUE));
                    assert!(request
                        .headers()
                        .iter()
                        .any(|header| header.field.equiv("Authorization")
                            && header.value.as_str() == "Bearer test-only-random-token"));
                    let mut body = String::new();
                    request.as_reader().read_to_string(&mut body).unwrap();
                    let body: Value = serde_json::from_str(&body).unwrap();
                    assert_eq!(body["method"], method);
                    if method == "notifications/initialized" {
                        request.respond(tiny_http::Response::empty(202)).unwrap();
                        continue;
                    }
                    let reply = if fault == "rpc_error" {
                        json!({"jsonrpc":"2.0","id":body["id"],"error":{"code":-32603,"message":"fixture"}})
                    } else if method == "initialize" {
                        json!({"jsonrpc":"2.0","id":body["id"],"result":{"protocolVersion":"2025-06-18",
                            "capabilities":{"tools":{}},"serverInfo":{"name":if fault == "identity" { "wrong" } else { "nestcraft_dispatch" }}}})
                    } else {
                        json!({"jsonrpc":"2.0","id":body["id"],"result":{"tools":[]}})
                    };
                    request
                        .respond(tiny_http::Response::from_string(reply.to_string()))
                        .unwrap();
                    if fault != "catalogue" || method == "tools/list" {
                        break;
                    }
                }
            });
            let error = verify_host_protocol(
                &url,
                "test-only-random-token",
                &json!([{"name":"dispatch_cli"}]),
            )
            .unwrap_err();
            assert!(
                error.contains(if fault == "catalogue" {
                    "tools/list"
                } else {
                    "initialize"
                }),
                "{error}"
            );
            assert!(!error.contains("test-only-random-token"));
            fixture.join().unwrap();
        }
    }

    #[tokio::test]
    async fn cr131_real_cli_dispatch_identity_retry_failure_and_parent_cancel() {
        // 此用例单独 filter 运行。进程、协议和数据库真实；模型输出由隔离 CLI 夹具产生。
        let root = std::env::temp_dir().join(format!("nc-cr131-dispatch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("secrets")).unwrap();
        let source = root.join("fixture.rs");
        std::fs::write(&source, include_str!("../../tests/fixtures/cr115_cli.rs")).unwrap();
        let exe = root.join(if cfg!(windows) {
            "fixture.exe"
        } else {
            "fixture"
        });
        assert!(std::process::Command::new("rustc")
            .args(["--edition=2021"])
            .arg(&source)
            .arg("-o")
            .arg(&exe)
            .status()
            .unwrap()
            .success());
        crate::db::init(&root.join("workbench.db")).unwrap();
        std::fs::write(
            root.join("secrets/secrets.json"),
            r#"{"cr131-key":"TEST_ONLY_SECRET"}"#,
        )
        .unwrap();
        let session = format!("cr131-{}", uuid::Uuid::new_v4());
        {
            let guard = crate::db::conn().unwrap();
            let db = guard.as_ref().unwrap();
            db.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES('cr131-project','fixture','code',?1,1,1)",[root.to_string_lossy().as_ref()]).unwrap();
            for cli in ["codex", "claude", "grok"] {
                db.execute("INSERT OR REPLACE INTO cli_sdk(id,package,enabled,installState,path,updatedAt) VALUES(?1,'fixture',1,'installed',?2,1)",rusqlite::params![cli,exe.to_string_lossy()]).unwrap();
            }
            db.execute_batch("INSERT INTO provider(id,name,protocol,createdAt,updatedAt) VALUES('cr131-provider','fixture','openai',1,1);
                INSERT INTO model(id,providerId,modelId,displayName,createdAt) VALUES('cr131-model','cr131-provider','cr131-model','fixture',1);
                INSERT INTO provider_endpoint(id,providerId,protocol,baseUrl,createdAt) VALUES('cr131-openai','cr131-provider','openai','https://test.invalid/v1',1),('cr131-anthropic','cr131-provider','anthropic','https://test.invalid',1);
                INSERT INTO provider_key(id,providerId,secretRef,protocol,createdAt) VALUES('cr131-openai-key','cr131-provider','cr131-key','Chat',1),('cr131-anthropic-key','cr131-provider','cr131-key','Anthropic',1);").unwrap();
            db.execute("INSERT INTO session(id,projectId,providerId,modelId,effort,runner,cliId,createdAt,updatedAt) VALUES(?1,'cr131-project','cr131-provider','cr131-model','medium','cli','codex',1,1)",[&session]).unwrap();
        }
        let ctx = ToolContext {
            project_id: Some("cr131-project".into()),
            data_dir: root.clone(),
            execution_feature_id: None,
            session_id: Some(session.clone()),
        };
        let values = Arc::new(Mutex::new(Vec::<Value>::new()));
        let collected = values.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(body) = body {
                collected
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&body).unwrap());
            }
            Ok(())
        });
        let (_abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ctx.clone(),
            "three-clis",
            &["codex", "claude", "grok"],
            Some("agent"),
            channel.clone(),
            rx,
            None,
        )
        .unwrap();
        for cli in ["codex", "claude", "grok"] {
            let args =
                json!({"cli":cli,"taskName":"测试真实子进程","task":"delay=80\nlabel=cr131"});
            let first = lease.state.call("dispatch_cli", &args).await.unwrap();
            let duplicate = lease.state.call("dispatch_cli", &args).await.unwrap();
            assert_eq!(first["agentId"], duplicate["agentId"]);
            assert!(lease
                .state
                .call(
                    "dispatch_cli",
                    &json!({"cli":cli,"taskName":"更改","task":"different"})
                )
                .await
                .is_err());
        }
        let rows = lease.finish().await;
        assert_eq!(subagent::list_subagents(&session).len(), 3);
        for row in rows {
            assert_eq!(row["status"], "completed", "{row}");
            assert_eq!(row["actualCli"], row["requestedCli"]);
            assert_eq!(row["processStarted"], true);
            assert!(!row.to_string().contains("TEST_ONLY_SECRET"));
        }
        let (abort, rx) = watch::channel(false);
        let lease = CodexChildDispatch::start(
            ctx.clone(),
            "cancel",
            &["codex"],
            Some("agent"),
            channel.clone(),
            rx,
            None,
        )
        .unwrap();
        lease
            .state
            .call(
                "dispatch_cli",
                &json!({"cli":"codex","taskName":"停止测试","task":"delay=5000\nlabel=cancel"}),
            )
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if lease.state.rows()[0]["processStarted"] == true {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        abort.send(true).unwrap();
        let rows = tokio::time::timeout(Duration::from_secs(10), lease.finish())
            .await
            .unwrap();
        assert_eq!(rows[0]["actualCli"], "codex");
        assert_eq!(rows[0]["status"], "stopped");
        assert!(!subagent::has_running(&session));
        {
            let guard = crate::db::conn().unwrap();
            guard
                .as_ref()
                .unwrap()
                .execute("UPDATE cli_sdk SET enabled=0 WHERE id='grok'", [])
                .unwrap();
        }
        let (_abort, rx) = watch::channel(false);
        let lease =
            CodexChildDispatch::start(ctx, "failed", &["grok"], Some("agent"), channel, rx, None)
                .unwrap();
        let row = lease
            .state
            .call(
                "dispatch_cli",
                &json!({"cli":"grok","taskName":"拒绝测试","task":"不可执行"}),
            )
            .await
            .unwrap();
        assert_eq!(row["status"], "launch_failed");
        assert!(row["actualCli"].is_null());
        assert!(row["agentId"].is_null());
        lease.finish().await;
        assert!(!values
            .lock()
            .unwrap()
            .iter()
            .any(|event| event.to_string().contains("TEST_ONLY_SECRET")));
    }
}
