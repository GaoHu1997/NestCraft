//! CR-141 / FEAT-025：CLI 的原 MCP 调用等待宿主原审批，不向工具进程授予服务器执行权。
//! 短命令牌只注入内置 workbench；会话、父轮和子代次均从宿主取得。

use super::ai_tools::ToolContext;
use super::platform_agent::ParentPermissionSnapshot;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use tokio::sync::{watch, Notify};

pub(crate) const URL_ENV: &str = "NESTCRAFT_CLI_APPROVAL_URL";
pub(crate) const TOKEN_ENV: &str = "NESTCRAFT_CLI_APPROVAL_TOKEN";
pub(crate) const TOOL_TIMEOUT_SEC: u64 = 720;
// JSON may expand control characters in a valid 64 KiB command.
const MAX_FRAME: u64 = 512 * 1024;
const HEARTBEAT_TTL: Duration = Duration::from_secs(5);
type Reply = Result<Value, String>;
type Handler = Arc<
    dyn Fn(
            Value,
            watch::Receiver<bool>,
            Arc<AtomicU8>,
        ) -> Pin<Box<dyn Future<Output = Reply> + Send>>
        + Send
        + Sync,
>;

#[derive(Clone, Copy)]
enum CancelReason {
    ParentStopped = 1,
    RequestCancelled,
    ConnectionLost,
    RunEnded,
    ChildStopped,
}

impl CancelReason {
    fn code(reason: &AtomicU8) -> &'static str {
        match reason.load(Ordering::Acquire) {
            value if value == Self::ParentStopped as u8 => "parent-stopped",
            value if value == Self::RequestCancelled as u8 => "cli-request-cancelled",
            value if value == Self::ConnectionLost as u8 => "cli-connection-lost",
            value if value == Self::ChildStopped as u8 => "cli-child-stopped",
            _ => "cli-run-ended",
        }
    }
}

#[derive(Clone)]
struct Authority {
    context: ToolContext,
    turn: String,
    parent: ParentPermissionSnapshot,
    child: Option<ChildIdentity>,
    scope_token: Option<String>,
    channel: Channel<Value>,
    upstream: watch::Receiver<bool>,
    mcp_app: Option<tauri::AppHandle>,
    mcp_tools: Vec<super::dispatch::mcp_broker::BrokerTool>,
}

#[derive(Clone)]
struct ChildIdentity {
    id: String,
    generation: u64,
    cli: String,
    permission: String,
}

struct ActiveAuthority {
    authority: Authority,
    abort: watch::Receiver<bool>,
    cancel_reason: Arc<AtomicU8>,
}
fn authorities() -> &'static Mutex<HashMap<String, ActiveAuthority>> {
    static ACTIVE: OnceLock<Mutex<HashMap<String, ActiveAuthority>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashMap::new()))
}
struct AuthorityGuard(String);
impl Drop for AuthorityGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = authorities().lock() {
            active.remove(&self.0);
        }
    }
}

struct Call {
    args: Value,
    cancel: watch::Sender<bool>,
    cancel_reason: Arc<AtomicU8>,
    polled_at: Mutex<Instant>,
    result: Mutex<Option<Reply>>,
    finished: Notify,
}

impl Call {
    fn cancel(&self, reason: CancelReason) {
        let _ = self.cancel_reason.compare_exchange(
            0,
            reason as u8,
            Ordering::AcqRel,
            Ordering::Acquire,
        );
        self.cancel.send_replace(true);
    }
}

struct State {
    token: String,
    ready: AtomicBool,
    revoked: AtomicBool,
    used: AtomicBool,
    cancel: watch::Sender<bool>,
    calls: Mutex<HashMap<String, Arc<Call>>>,
    handler: Handler,
    heartbeat_ttl: Duration,
}

/// 配置和真实父轮共同持有；Drop 先撤销令牌并取消等待，不依赖数据库写锁。
pub(crate) struct CliApprovalBridge {
    url: String,
    state: Arc<State>,
}

impl CliApprovalBridge {
    pub(crate) fn start(
        context: ToolContext,
        turn: &str,
        permission: Option<&str>,
        child: Option<(&str, u64, &str, &str)>,
        channel: Channel<Value>,
        abort: watch::Receiver<bool>,
    ) -> Result<Self, String> {
        let parent = {
            let session = context
                .session_id
                .as_deref()
                .ok_or("CLI审批桥缺少宿主会话")?;
            let guard = crate::db::conn()?;
            ParentPermissionSnapshot::capture(
                guard.as_ref().ok_or("db not initialized")?,
                session,
                permission,
            )?
        };
        Self::start_with_parent(context, turn, &parent, child, channel, abort, None)
    }

    pub(crate) fn start_with_parent(
        context: ToolContext,
        turn: &str,
        parent: &ParentPermissionSnapshot,
        child: Option<(&str, u64, &str, &str)>,
        channel: Channel<Value>,
        abort: watch::Receiver<bool>,
        scope_token: Option<&str>,
    ) -> Result<Self, String> {
        Self::start_with_parent_and_mcp_app(
            context,
            turn,
            parent,
            child,
            channel,
            abort,
            scope_token,
            None,
        )
    }

    pub(crate) fn start_with_parent_and_mcp_app(
        context: ToolContext,
        turn: &str,
        parent: &ParentPermissionSnapshot,
        child: Option<(&str, u64, &str, &str)>,
        channel: Channel<Value>,
        abort: watch::Receiver<bool>,
        scope_token: Option<&str>,
        mcp: Option<(
            tauri::AppHandle,
            Vec<super::dispatch::mcp_broker::BrokerTool>,
        )>,
    ) -> Result<Self, String> {
        let session = context
            .session_id
            .as_deref()
            .ok_or("CLI审批桥缺少宿主会话")?;
        if !valid_id(session)
            || !valid_id(turn)
            || child.is_some_and(|(agent, generation, _, _)| !valid_id(agent) || generation == 0)
            || *abort.borrow()
            || abort.has_changed().is_err()
        {
            return Err("CLI审批桥缺少有效原轮或已停止".into());
        }
        let (mcp_app, mcp_tools) = match mcp {
            Some((app, tools)) => (Some(app), tools),
            None => (None, Vec::new()),
        };
        let authority = Authority {
            context,
            turn: turn.into(),
            parent: parent.clone(),
            child: child.map(|(id, generation, cli, permission)| ChildIdentity {
                id: id.into(),
                generation,
                cli: cli.into(),
                permission: permission.into(),
            }),
            scope_token: scope_token.map(str::to_owned),
            channel,
            upstream: abort.clone(),
            mcp_app,
            mcp_tools,
        };
        let upstream_reason = if authority.child.is_some() {
            CancelReason::ChildStopped
        } else {
            CancelReason::ParentStopped
        };
        let handler: Handler = Arc::new(move |args, abort, reason| {
            let authority = authority.clone();
            Box::pin(async move {
                if let Some((name, arguments)) = builtin_args(&args)? {
                    run_builtin_approval(authority, name, arguments, abort).await
                } else if let Some((name, arguments)) = external_mcp_args(&args)? {
                    run_external_mcp_approval(authority, name, arguments, abort).await
                } else {
                    run_approval(authority, args, abort, reason).await
                }
            })
        });
        Self::start_with(abort, handler, HEARTBEAT_TTL, upstream_reason)
    }

    fn start_with(
        mut abort: watch::Receiver<bool>,
        handler: Handler,
        heartbeat_ttl: Duration,
        upstream_reason: CancelReason,
    ) -> Result<Self, String> {
        let server =
            tiny_http::Server::http("127.0.0.1:0").map_err(|_| "无法建立CLI原轮审批入口")?;
        let port = server
            .server_addr()
            .to_ip()
            .ok_or("CLI审批入口无有效地址")?
            .port();
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let (cancel, _) = watch::channel(false);
        let state = Arc::new(State {
            token,
            ready: AtomicBool::new(false),
            revoked: AtomicBool::new(false),
            used: AtomicBool::new(false),
            cancel,
            calls: Mutex::new(HashMap::new()),
            handler,
            heartbeat_ttl,
        });
        let runtime =
            tokio::runtime::Handle::try_current().map_err(|_| "CLI审批桥缺少宿主运行时")?;
        let serving = state.clone();
        std::thread::Builder::new()
            .name("cli-approval-bridge".into())
            .spawn(move || {
                while !serving.revoked.load(Ordering::Acquire) {
                    match server.recv_timeout(Duration::from_millis(100)) {
                        Ok(Some(request)) => serve(request, &serving, &runtime),
                        Ok(None) => {}
                        Err(_) => break,
                    }
                }
                if !serving.revoked.load(Ordering::Acquire) {
                    revoke(&serving, CancelReason::ConnectionLost);
                }
            })
            .map_err(|_| "无法启动CLI审批桥")?;
        let observed = state.clone();
        let mut closed = observed.cancel.subscribe();
        tokio::spawn(async move {
            tokio::select! {
                result = abort.wait_for(|value| *value) => {
                    let reason=if result.is_ok(){upstream_reason}else{CancelReason::RunEnded};
                    // wait_for 返回的是读守卫；先释放上游，再给原调用写取消，
                    // 避免上游→调用的写入与末端多通道守卫形成锁序倒置。
                    drop(result);
                    revoke(&observed,reason);
                },
                _ = closed.wait_for(|value| *value) => {},
            }
        });
        Ok(Self {
            url: format!("http://127.0.0.1:{port}/approval"),
            state,
        })
    }

    pub(crate) fn environment(&self) -> BTreeMap<String, String> {
        BTreeMap::from([
            (URL_ENV.into(), self.url.clone()),
            (TOKEN_ENV.into(), self.state.token.clone()),
        ])
    }

    pub(crate) fn activate(&self) {
        self.state.ready.store(true, Ordering::Release);
    }

    /// 与接纳请求共用同一把锁。重试只在旧凭据撤销且未接纳工具调用后发生。
    pub(crate) fn retire_for_retry(&self) -> bool {
        let Ok(calls) = self.state.calls.lock() else {
            return false;
        };
        if self.state.used.load(Ordering::Acquire) {
            return false;
        }
        self.state.revoked.store(true, Ordering::Release);
        self.state.cancel.send_replace(true);
        drop(calls);
        true
    }

    /// 先使尚未派发的请求不可执行，再等其本地结算写入历史。
    pub(crate) async fn finish(&self) {
        revoke(&self.state, CancelReason::RunEnded);
        let calls = self
            .state
            .calls
            .lock()
            .map(|calls| calls.values().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for call in calls {
            if !call
                .result
                .lock()
                .map(|result| result.is_some())
                .unwrap_or(true)
            {
                call.finished.notified().await;
            }
        }
    }
}

fn external_mcp_args(args: &Value) -> Result<Option<(&str, &Value)>, String> {
    let Some(object) = args
        .as_object()
        .filter(|object| object.contains_key("externalMcp"))
    else {
        return Ok(None);
    };
    if object.len() != 1 {
        return Err("MCP broker 审批请求包含额外字段".into());
    }
    let request = &args["externalMcp"];
    let name = request["name"]
        .as_str()
        .filter(|name| name.starts_with("mcp__nc-") && name.len() <= 300)
        .ok_or("MCP broker 工具身份无效")?;
    let input = request
        .get("arguments")
        .filter(|value| value.is_object())
        .ok_or("MCP broker 参数必须为对象")?;
    if request.as_object().is_none_or(|fields| fields.len() != 2) {
        return Err("MCP broker 审批请求格式无效".into());
    }
    super::dispatch::mcp_broker::reviewable_arguments(input)?;
    Ok(Some((name, input)))
}

impl Drop for CliApprovalBridge {
    fn drop(&mut self) {
        revoke(&self.state, CancelReason::RunEnded);
    }
}

fn revoke(state: &State, reason: CancelReason) {
    state.revoked.store(true, Ordering::Release);
    if let Ok(calls) = state.calls.lock() {
        for call in calls.values() {
            call.cancel(reason);
        }
    }
    state.cancel.send_replace(true);
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

fn read_args(args: &Value) -> Result<(&str, &str), String> {
    let object = args.as_object().ok_or("服务器命令参数必须为对象")?;
    if object.len() != 2
        || object
            .keys()
            .any(|key| !matches!(key.as_str(), "hostId" | "command"))
    {
        return Err("服务器命令只接受hostId和command，来源由宿主决定".into());
    }
    let host = args["hostId"]
        .as_str()
        .filter(|value| valid_id(value))
        .ok_or("服务器身份无效")?;
    let command = args["command"]
        .as_str()
        .filter(|value| {
            !value.trim().is_empty() && value.len() <= 64 * 1024 && !value.contains('\0')
        })
        .ok_or("服务器命令为空或超过范围")?;
    if command.trim_start().starts_with("nestcraft-software")
        || command.trim_start().starts_with("nestcraft-managed:")
    {
        return Err("受管操作须使用原有专用审批工具".into());
    }
    Ok((host, command))
}

fn builtin_args(args: &Value) -> Result<Option<(&str, &Value)>, String> {
    // External MCP envelopes have their own strict parser. Do not reinterpret
    // them as legacy SSH arguments at either the client or host entry point.
    if external_mcp_args(args)?.is_some() {
        return Ok(None);
    }
    let Some(arguments) = args
        .as_object()
        .filter(|object| object.contains_key("tool"))
    else {
        read_args(args)?;
        return Ok(None);
    };
    let name = arguments
        .get("tool")
        .and_then(Value::as_str)
        .filter(|name| valid_id(name))
        .ok_or("工具名称缺失或无效")?;
    let input = arguments
        .get("arguments")
        .filter(|value| value.is_object())
        .ok_or("工具参数必须为对象")?;
    if arguments.len() != 2 || !super::ai_tools::is_cli_builtin_approval_tool(name) {
        return Err("原轮审批桥仅接受受支持的内置工具及其参数".into());
    }
    Ok(Some((name, input)))
}

fn require_authority(
    conn: &rusqlite::Connection,
    authority: &Authority,
    abort: &watch::Receiver<bool>,
) -> Result<(), String> {
    let session = authority
        .context
        .session_id
        .as_deref()
        .ok_or("CLI审批桥缺少宿主会话")?;
    // RUNNING 必须在任何 watch 借用之前读取；chat_abort 持 RUNNING 写同一信号。
    let parent = super::chat::image_scope_cancel(session, &authority.turn);
    if signal_ended(abort)
        || signal_ended(&authority.upstream)
        || parent.as_ref().is_none_or(signal_ended)
    {
        return Err("CLI审批原轮已结束或停止，未提交操作".into());
    }
    let current: (Option<String>, Option<String>) = conn
        .query_row(
            "SELECT projectId,featureId FROM session WHERE id=?1",
            [session],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "CLI审批所属会话不存在")?;
    if current.0 != authority.context.project_id
        || current.1 != authority.context.execution_feature_id
    {
        return Err("CLI审批所属项目、特性或父权限已变化".into());
    }
    authority.parent.recheck(conn, session)?;
    if matches!(
        authority.parent.effective_permission.as_str(),
        "plan" | "readonly"
    ) || authority
        .child
        .as_ref()
        .is_some_and(|child| matches!(child.permission.as_str(), "plan" | "platform:readonly"))
    {
        return Err("当前只读权限不能提交服务器写操作".into());
    }
    if let Some(child) = &authority.child {
        super::subagent::require_current_cli_permission(
            conn,
            session,
            &child.cli,
            &child.permission,
            &authority.parent,
        )?;
    }
    if !super::ai_tools::workbench_master_enabled(conn)? {
        return Err("工作台工具已停用，原服务器命令未执行".into());
    }
    Ok(())
}

async fn run_builtin_approval(
    authority: Authority,
    name: &str,
    args: &Value,
    abort: watch::Receiver<bool>,
) -> Reply {
    let session = authority
        .context
        .session_id
        .as_deref()
        .ok_or("原工具缺少父会话")?;
    let child = authority.child.as_ref().ok_or("原工具缺少子代次身份")?;
    let token = authority
        .scope_token
        .as_deref()
        .ok_or("原工具缺少子代次授权")?;
    {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        require_authority(conn, &authority, &abort)?;
        super::image_artifacts::authorize_host_tool_on(
            conn,
            &authority.context,
            token,
            &authority.parent,
            Some((&child.id, child.generation, &child.permission)),
            true,
        )?;
        super::ai_tools::validate_host_builtin_tool(conn, &authority.context, name, args)?;
    }
    let tool_id = crate::models::new_id("cli-workbench");
    let epoch = super::platform_agent::request_cli_builtin_approval(
        session,
        &authority.turn,
        &tool_id,
        name,
        args,
        &authority.channel,
        &abort,
        Some((&child.id, child.generation)),
    )
    .await?;

    let name = name.to_owned();
    let args = args.clone();
    tokio::task::spawn_blocking(move || {
        let token = authority
            .scope_token
            .as_deref()
            .ok_or("原工具缺少子代次授权")?;
        let context = ToolContext {
            session_id: None,
            ..authority.context.clone()
        };
        super::ai_tools::run_approved_cli_tool(&context, &name, &args, token, &|| {
            claim_builtin(&authority, &abort, epoch, &name, &args)
        })
    })
    .await
    .map_err(|_| "原工具执行中断，请核实结果".to_string())?
}

async fn run_external_mcp_approval(
    authority: Authority,
    name: &str,
    args: &Value,
    abort: watch::Receiver<bool>,
) -> Reply {
    let app = authority
        .mcp_app
        .clone()
        .ok_or("DSH MCP broker 的宿主执行器不可用；上游未调用")?;
    let session = authority.context.session_id.clone();
    run_external_mcp_approval_with(
        authority,
        name,
        args,
        abort,
        move |tool, args, abort, gate| async move {
            let upstream_name = tool
                .name
                .strip_prefix(&format!("mcp__{}__", tool.server_name))
                .ok_or("DSH MCP 工具身份校验失败；上游未调用")?;
            super::capabilities::mcp_call_tool_checked_gated(
                &app,
                &tool.server_id,
                upstream_name,
                args,
                &abort,
                session.as_deref(),
                tokio::time::Instant::now() + Duration::from_secs(120),
                &|conn| super::dispatch::mcp_broker::unchanged(conn, &tool),
                gate,
            )
            .await
        },
    )
    .await
}

async fn run_external_mcp_approval_with<F, Fut>(
    authority: Authority,
    name: &str,
    args: &Value,
    abort: watch::Receiver<bool>,
    execute: F,
) -> Reply
where
    F: FnOnce(
        super::dispatch::mcp_broker::BrokerTool,
        Value,
        watch::Receiver<bool>,
        super::capabilities::McpDispatchGate,
    ) -> Fut,
    Fut: Future<Output = Result<super::capabilities::McpCallOutcome, String>>,
{
    let session = authority
        .context
        .session_id
        .as_deref()
        .ok_or("DSH MCP broker 缺少宿主会话；上游未调用")?;
    if *abort.borrow() || *authority.upstream.borrow() {
        return Err("DSH MCP broker 当前轮已停止；上游未调用".into());
    }
    let frozen = super::dispatch::mcp_broker::resolve(&authority.mcp_tools, name)
        .cloned()
        .ok_or("DSH MCP 工具不在宿主启动冻结目录；上游未调用")?;
    {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("会话数据库不可用；上游未调用")?;
        require_authority(conn, &authority, &abort)?;
        super::dispatch::mcp_broker::unchanged(conn, &frozen)?;
        super::dispatch::mcp_broker::validate_arguments(&frozen, args)?;
    }
    let tool_id = crate::models::new_id("dsh-mcp");
    let epoch = super::platform_agent::request_external_mcp_approval(
        session,
        &authority.turn,
        &tool_id,
        name,
        args,
        &authority.channel,
        &abort,
    )
    .await?;
    // Keep the request lease (cancel / EOF / stale heartbeat), not only the parent turn.
    if signal_ended(&abort) || signal_ended(&authority.upstream) {
        return Err("DSH MCP broker 当前轮已停止；上游未调用".into());
    }
    let operation = super::platform_agent::external_mcp_operation_hash(name, args);
    {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("会话数据库不可用；上游未调用")?;
        require_authority(conn, &authority, &abort)?;
        crate::commands::platform_agent::require_approval_epoch(session, epoch)?;
        crate::commands::dispatch::mcp_broker::unchanged(conn, &frozen)?;
        super::platform_agent::begin_external_mcp_operation(
            conn,
            session,
            &authority.turn,
            name,
            &operation,
        )?;
    }
    let gate_authority = authority.clone();
    let gate_tool = frozen.clone();
    let gate_abort = abort.clone();
    let gate: super::capabilities::McpDispatchGate = Arc::new(move |claim| {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("MCP 执行前数据库不可用")?;
        require_authority(conn, &gate_authority, &gate_abort)?;
        super::dispatch::mcp_broker::unchanged(conn, &gate_tool)?;
        let session = gate_authority
            .context
            .session_id
            .as_deref()
            .ok_or("MCP 会话身份不可用")?;
        let parent = super::chat::image_scope_cancel(session, &gate_authority.turn)
            .ok_or("MCP 原轮已结束")?;
        let mut signals = vec![&parent];
        for signal in [&gate_abort, &gate_authority.upstream] {
            if !signals.iter().any(|held| held.same_channel(signal)) {
                signals.push(signal);
            }
        }
        let held = signals
            .iter()
            .map(|signal| signal.borrow())
            .collect::<Vec<_>>();
        if held.iter().any(|value| **value)
            || signals.iter().any(|signal| signal.has_changed().is_err())
        {
            return Err("MCP 请求或原轮已停止；未认领发送".into());
        }
        // No network wait under these guards: only the transport's atomic send claim.
        super::platform_agent::with_external_mcp_approval_epoch(session, epoch, claim)
    });
    let _background = super::platform_agent::track_background(session)?;
    let result = execute(frozen, args.clone(), abort.clone(), gate)
        .await
        .and_then(|outcome| {
            let value: Value = serde_json::from_str(&outcome.content)
                .map_err(|_| "MCP 上游回执无法解析；不得重放".to_string())?;
            validate_external_mcp_outcome(&value, outcome.is_error)
                .map(|_| (value, outcome.is_error))
        });
    // Any transport error after admission is conservatively unknown. The journal blocks
    // a fresh callId or a later turn from silently replaying a possibly executed operation.
    {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("MCP 回执无法保存；不得重放")?;
        super::platform_agent::finish_external_mcp_operation(
            conn,
            session,
            &authority.turn,
            &operation,
            match &result {
                Ok((_, true)) => "failed",
                Ok((_, false)) => "succeeded",
                Err(_) => "unknown",
            },
        )?;
    }
    result.map(|(value, _)| value)
}

fn validate_external_mcp_outcome(value: &Value, is_error: bool) -> Result<(), String> {
    if !value.is_object() {
        return Err("MCP 上游回执不是对象；不得重放".into());
    }
    if value.get("protocolError").is_some_and(Value::is_object) {
        return Ok(());
    }
    if value.get("content").is_some_and(Value::is_array)
        || value.get("structuredContent").is_some_and(Value::is_object)
    {
        return Ok(());
    }
    if is_error {
        return Err("MCP 错误回执缺少协议错误或内容块；不得重放".into());
    }
    Err("MCP 上游回执缺少内容块和结构化结果；不得重放".into())
}

fn claim_builtin(
    authority: &Authority,
    abort: &watch::Receiver<bool>,
    epoch: u64,
    name: &str,
    args: &Value,
) -> Result<(), String> {
    let session = authority
        .context
        .session_id
        .as_deref()
        .ok_or("原工具缺少父会话")?;
    let child = authority.child.as_ref().ok_or("原工具缺少子代次身份")?;
    let token = authority
        .scope_token
        .as_deref()
        .ok_or("原工具缺少子代次授权")?;
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_authority(conn, authority, abort)?;
    super::image_artifacts::authorize_host_tool_on(
        conn,
        &authority.context,
        token,
        &authority.parent,
        Some((&child.id, child.generation, &child.permission)),
        true,
    )?;
    super::ai_tools::validate_host_builtin_tool(conn, &authority.context, name, args)?;
    let parent = super::chat::image_scope_cancel(session, &authority.turn)
        .ok_or("CLI审批原轮已结束，未执行")?;
    let mut signals = vec![&parent];
    for signal in [&authority.upstream, abort] {
        if !signals.iter().any(|held| held.same_channel(signal)) {
            signals.push(signal);
        }
    }
    let held = signals
        .iter()
        .map(|signal| signal.borrow())
        .collect::<Vec<_>>();
    if super::platform_agent::browser_approval_epoch(session) != epoch
        || held.iter().any(|signal| **signal)
        || signals.iter().any(|signal| signal.has_changed().is_err())
    {
        return Err("审批已失效，工具未执行".into());
    }
    Ok(())
}

fn signal_ended(signal: &watch::Receiver<bool>) -> bool {
    let stopped = *signal.borrow();
    stopped || signal.has_changed().is_err()
}

/// F017 在其同一数据库锁内的决定、claim与最后dispatch处调用，关闭撤权竞态。
/// 仅约束本模块生成的cli-ssh身份，旧运维和平台提案保持原入口。
pub(crate) fn require_server_authority(
    conn: &rusqlite::Connection,
    request: &str,
) -> Result<(), String> {
    with_server_authority(conn, request, |_| Ok(()))
}

/// F017 的同步 CAS/COMMIT 必须在闭包中完成。持有真实取消通道的读守卫，
/// 使每次请求取消、父轮停止和子代停止与派发只有一个可观察的先后顺序。
/// 所有 RUNNING/权限查询均在取得读守卫之前完成，不持守卫重新获取运行表锁。
pub(crate) fn with_server_authority<T>(
    conn: &rusqlite::Connection,
    request: &str,
    action: impl FnOnce(bool) -> Result<T, String>,
) -> Result<T, String> {
    let source: (Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT sessionId,sourceTurnId,sourceToolCallId FROM tool_approval WHERE id=?1",
            [request],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|error| error.to_string())?;
    let Some(tool) = source
        .2
        .as_deref()
        .filter(|tool| tool.starts_with("cli-ssh-"))
    else {
        return action(false);
    };
    let active = authorities().lock().map_err(|_| "CLI原轮权限状态不可用")?;
    let current = active.get(tool).ok_or("CLI原调用已结束，未执行")?;
    if source.0 != current.authority.context.session_id
        || source.1.as_deref() != Some(&current.authority.turn)
    {
        return Err("CLI审批原会话身份不匹配".into());
    }
    require_authority(conn, &current.authority, &current.abort)?;
    let session = current
        .authority
        .context
        .session_id
        .as_deref()
        .ok_or("CLI审批桥缺少宿主会话")?;
    let parent = super::chat::image_scope_cancel(session, &current.authority.turn)
        .ok_or("CLI审批原轮已结束，未执行")?;
    // 普通 CLI 的 upstream 就是 parent。重复借用同一个 watch 通道，可能在
    // 已排队的写入者面前阻塞自身，因此同一通道只取得一个读守卫。
    let mut signals = vec![&parent];
    if !signals
        .iter()
        .any(|signal| signal.same_channel(&current.authority.upstream))
    {
        signals.push(&current.authority.upstream);
    }
    if !signals
        .iter()
        .any(|signal| signal.same_channel(&current.abort))
    {
        signals.push(&current.abort);
    }
    let held = signals
        .iter()
        .map(|signal| signal.borrow())
        .collect::<Vec<_>>();
    if held.iter().any(|signal| **signal)
        || signals.iter().any(|signal| signal.has_changed().is_err())
    {
        return Err("CLI审批原轮已结束或停止，未执行".into());
    }
    action(true)
}

/// 只从宿主保留的取消通道和原因读取；模型或 GUI 不能指定取消原因。
pub(crate) fn server_cancel_reason(
    conn: &rusqlite::Connection,
    request: &str,
) -> Result<Option<&'static str>, String> {
    let tool: Option<String> = conn
        .query_row(
            "SELECT sourceToolCallId FROM tool_approval WHERE id=?1",
            [request],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let Some(tool) = tool.filter(|tool| tool.starts_with("cli-ssh-")) else {
        return Ok(None);
    };
    let active = authorities().lock().map_err(|_| "CLI原轮权限状态不可用")?;
    let Some(current) = active.get(&tool) else {
        return Ok(Some("cli-run-ended"));
    };
    let parent = current
        .authority
        .context
        .session_id
        .as_deref()
        .and_then(|session| super::chat::image_scope_cancel(session, &current.authority.turn));
    let parent_stopped = parent.as_ref().is_some_and(|parent| *parent.borrow());
    if *current.abort.borrow() {
        let reason = CancelReason::code(&current.cancel_reason);
        return Ok(Some(if reason == "cli-child-stopped" && parent_stopped {
            "parent-stopped"
        } else {
            reason
        }));
    }
    if parent_stopped {
        return Ok(Some("parent-stopped"));
    }
    if parent.is_none()
        || parent
            .as_ref()
            .is_some_and(|parent| parent.has_changed().is_err())
    {
        return Ok(Some("cli-run-ended"));
    }
    if *current.authority.upstream.borrow() {
        return Ok(Some(if current.authority.child.is_some() {
            "cli-child-stopped"
        } else {
            "parent-stopped"
        }));
    }
    if current.authority.upstream.has_changed().is_err() {
        return Ok(Some("cli-run-ended"));
    }
    Ok(None)
}

async fn run_approval(
    authority: Authority,
    args: Value,
    abort: watch::Receiver<bool>,
    reason: Arc<AtomicU8>,
) -> Reply {
    let session = authority
        .context
        .session_id
        .as_deref()
        .ok_or("CLI审批桥缺少宿主会话")?;
    let tool = crate::models::new_id("cli-ssh");
    authorities()
        .lock()
        .map_err(|_| "CLI原轮权限状态不可用")?
        .insert(
            tool.clone(),
            ActiveAuthority {
                authority: authority.clone(),
                abort: abort.clone(),
                cancel_reason: reason.clone(),
            },
        );
    let _authority_guard = AuthorityGuard(tool.clone());
    let binding = {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        require_authority(conn, &authority, &abort)?;
        let proposal = super::ai_tools::submit_host_ssh_approval_on(
            conn,
            &authority.context,
            &args,
            &authority.turn,
            &tool,
        )?;
        let request = proposal["requestId"]
            .as_str()
            .ok_or("原审批提交后缺少可信编号，请核对原记录")?;
        super::servers::approvals::waiter::bind_to_turn(
            conn,
            request,
            authority.context.project_id.as_deref(),
            session,
            &authority.turn,
            &tool,
        )?
    };
    let event_authority = authority.clone();
    let view = super::servers::approvals::waiter::wait_for_approval_with_cancel_reason(
        &binding,
        &abort,
        None,
        move |mut event| {
            add_child(&mut event, &event_authority);
            event_authority
                .channel
                .send(event)
                .map_err(|_| "原会话审批通知未送达".into())
        },
        || {
            let code = CancelReason::code(&reason);
            // 子代次停止信号可能源自父轮，同时检查真实父轮的信号。
            if code == "cli-child-stopped"
                && super::chat::image_scope_cancel(session, &authority.turn)
                    .is_some_and(|parent| *parent.borrow())
            {
                "parent-stopped"
            } else {
                code
            }
        },
    )
    .await?;
    let mut settled = super::servers::approvals::waiter::settled_result_event(&binding, &view);
    add_child(&mut settled, &authority);
    let _ = authority.channel.send(settled);
    Ok(view)
}

fn add_child(event: &mut Value, authority: &Authority) {
    if let Some(child) = &authority.child {
        event["agentId"] = json!(child.id);
        event["generation"] = json!(child.generation);
    }
}

fn serve(mut request: tiny_http::Request, state: &Arc<State>, runtime: &tokio::runtime::Handle) {
    let authenticated = request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Authorization"))
        .is_some_and(|header| {
            header.value.as_str().strip_prefix("Bearer ") == Some(state.token.as_str())
        });
    let from_browser = request
        .headers()
        .iter()
        .any(|header| header.field.equiv("Origin") || header.field.equiv("Referer"));
    if !authenticated || from_browser {
        let _ = request.respond(tiny_http::Response::empty(403));
        return;
    }
    if request.method() != &tiny_http::Method::Post || request.url() != "/approval" {
        let _ = request.respond(tiny_http::Response::empty(405));
        return;
    }
    if state.revoked.load(Ordering::Acquire) {
        let _ = request.respond(tiny_http::Response::empty(410));
        return;
    }
    use std::io::Read;
    let mut bytes = Vec::new();
    let decoded = request
        .as_reader()
        .take(MAX_FRAME + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "审批桥请求无法读取".to_owned())
        .and_then(|_| {
            if bytes.len() as u64 > MAX_FRAME {
                Err("审批桥请求过大".into())
            } else {
                serde_json::from_slice::<Value>(&bytes).map_err(|_| "审批桥请求格式无效".into())
            }
        });
    let response = decoded.and_then(|payload| handle(state, runtime, payload));
    let response = match response {
        Ok(value) => json!({"ok":true,"value":value}),
        Err(error) => json!({"ok":false,"error":error}),
    };
    let _ = request.respond(
        tiny_http::Response::from_string(response.to_string()).with_header(
            tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
        ),
    );
}

fn handle(state: &Arc<State>, runtime: &tokio::runtime::Handle, payload: Value) -> Reply {
    let object = payload.as_object().ok_or("审批桥参数无效")?;
    let action = payload["action"].as_str().ok_or("审批桥动作缺失")?;
    let id = payload["callId"]
        .as_str()
        .filter(|value| value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or("审批桥请求身份无效")?;
    let allowed = if action == "start" {
        &["action", "callId", "args"][..]
    } else {
        &["action", "callId"][..]
    };
    if object.len() != allowed.len() || object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("审批桥不接受调用方提供的来源身份或扩展动作".into());
    }
    let mut calls = state.calls.lock().map_err(|_| "CLI审批状态不可用")?;
    if state.revoked.load(Ordering::Acquire) || !state.ready.load(Ordering::Acquire) {
        return Err("CLI审批原轮尚未接纳或已经结束".into());
    }
    let call = if action == "start" {
        builtin_args(&payload["args"])?;
        if let Some(call) = calls.get(id) {
            if call.args != payload["args"] {
                return Err("同一调用身份的参数已变化，未重新提交".into());
            }
            call.clone()
        } else {
            if calls.len() >= 128 {
                return Err("本轮审批请求过多，请拆分任务".into());
            }
            let (cancel, abort) = watch::channel(false);
            let call = Arc::new(Call {
                args: payload["args"].clone(),
                cancel,
                cancel_reason: Arc::new(AtomicU8::new(0)),
                polled_at: Mutex::new(Instant::now()),
                result: Mutex::new(None),
                finished: Notify::new(),
            });
            calls.insert(id.to_owned(), call.clone());
            state.used.store(true, Ordering::Release);
            spawn_call(state, runtime, call.clone(), abort);
            call
        }
    } else {
        calls
            .get(id)
            .cloned()
            .ok_or("找不到原调用；未重新提交操作")?
    };
    drop(calls);
    match action {
        "start" | "poll" => {
            *call.polled_at.lock().map_err(|_| "审批心跳不可用")? = Instant::now();
        }
        "cancel" => {
            call.cancel(CancelReason::RequestCancelled);
        }
        "disconnect" => {
            call.cancel(CancelReason::ConnectionLost);
        }
        _ => return Err("审批桥不支持此动作".into()),
    }
    let result = call.result.lock().map_err(|_| "审批结果不可用")?;
    Ok(match result.as_ref() {
        Some(Ok(value)) => json!({"state":"settled","result":value}),
        Some(Err(error)) => json!({"state":"error","error":error}),
        None => json!({"state":"waiting"}),
    })
}

fn spawn_call(
    state: &Arc<State>,
    runtime: &tokio::runtime::Handle,
    call: Arc<Call>,
    abort: watch::Receiver<bool>,
) {
    let handler = state.handler.clone();
    let request = call.clone();
    runtime.spawn(async move {
        // Join also completes the local wait if the business task fails or panics.
        let args = request.args.clone();
        let reason = request.cancel_reason.clone();
        let result = tokio::spawn(async move { handler(args, abort, reason).await })
            .await
            .unwrap_or_else(|_| Err("原轮审批处理中断，未重新提交操作".into()));
        if let Ok(mut saved) = request.result.lock() {
            *saved = Some(result);
        }
        request.finished.notify_one();
    });
    let mut lease_cancel = state.cancel.subscribe();
    let ttl = state.heartbeat_ttl;
    runtime.spawn(async move {
        loop {
            if call
                .result
                .lock()
                .map(|value| value.is_some())
                .unwrap_or(true)
            {
                return;
            }
            let stale = call
                .polled_at
                .lock()
                .map(|at| at.elapsed() > ttl)
                .unwrap_or(true);
            if *lease_cancel.borrow() || lease_cancel.has_changed().is_err() {
                return;
            }
            if stale {
                call.cancel(CancelReason::ConnectionLost);
                return;
            }
            tokio::select! {
                _ = lease_cancel.wait_for(|value| *value) => return,
                _ = tokio::time::sleep(Duration::from_millis(100)) => {},
            }
        }
    });
}

pub(crate) fn configured_in_stdio() -> bool {
    std::env::var_os(URL_ENV).is_some() || std::env::var_os(TOKEN_ENV).is_some()
}

/// F023 在通过原工具门禁后调用。一次 start，后续仅查询原调用，任何传输错误都不自动重放。
pub(crate) fn call_from_stdio(args: &Value, cancelled: &AtomicBool) -> Reply {
    call_from_stdio_with_disconnect(args, cancelled, &AtomicBool::new(false))
}

/// 显式取消仅影响原 JSON-RPC 请求；连接级 EOF/stdout 失败使用独立原因。
pub(crate) fn call_from_stdio_with_disconnect(
    args: &Value,
    cancelled: &AtomicBool,
    disconnected: &AtomicBool,
) -> Reply {
    let url = std::env::var(URL_ENV).map_err(|_| "原轮审批入口不完整，未创建其他提案")?;
    let token = std::env::var(TOKEN_ENV).map_err(|_| "原轮审批凭据缺失，未创建其他提案")?;
    call_at_with_disconnect(&url, &token, args, cancelled, disconnected)
}

pub(crate) fn call_builtin_from_stdio(
    name: &str,
    args: &Value,
    cancelled: &AtomicBool,
    disconnected: &AtomicBool,
) -> Reply {
    call_from_stdio_with_disconnect(
        &json!({"tool":name,"arguments":args}),
        cancelled,
        disconnected,
    )
}

pub(crate) fn call_external_mcp_from_stdio(
    name: &str,
    args: &Value,
    cancelled: &AtomicBool,
    disconnected: &AtomicBool,
) -> Reply {
    call_from_stdio_with_disconnect(
        &json!({"externalMcp":{"name":name,"arguments":args}}),
        cancelled,
        disconnected,
    )
}

fn call_at(url: &str, token: &str, args: &Value, cancelled: &AtomicBool) -> Reply {
    call_at_with_disconnect(url, token, args, cancelled, &AtomicBool::new(false))
}

fn call_at_with_disconnect(
    url: &str,
    token: &str,
    args: &Value,
    cancelled: &AtomicBool,
    disconnected: &AtomicBool,
) -> Reply {
    builtin_args(args)?;
    let parsed = tauri::Url::parse(url).map_err(|_| "原轮审批入口无效")?;
    if parsed.scheme() != "http"
        || parsed.host_str() != Some("127.0.0.1")
        || parsed.port().is_none()
        || parsed.path() != "/approval"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || token.len() != 64
        || !token.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("原轮审批入口或凭据无效，未提交操作".into());
    }
    if cancelled.load(Ordering::Acquire) {
        return Err("MCP调用已取消，未提交操作".into());
    }
    if disconnected.load(Ordering::Acquire) {
        return Err("MCP连接已断开，未提交操作".into());
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(3))
        .redirects(0)
        .try_proxy_from_env(false)
        .build();
    let id = uuid::Uuid::new_v4().simple().to_string();
    let send = |payload: Value| -> Reply {
        let response: Value = agent
            .post(url)
            .set("Authorization", &format!("Bearer {token}"))
            .send_json(payload)
            .map_err(|_| "原轮审批连接中断，请核对原请求；未重新提交".to_owned())?
            .into_json()
            .map_err(|_| "原轮审批响应无效；未重新提交".to_owned())?;
        if response["ok"] == true {
            Ok(response["value"].clone())
        } else {
            Err(response["error"]
                .as_str()
                .unwrap_or("原轮审批不可用；未重新提交")
                .into())
        }
    };
    let mut current = send(json!({"action":"start","callId":id,"args":args}))?;
    let mut stop_sent = false;
    loop {
        match current["state"].as_str() {
            Some("settled") => return Ok(current["result"].clone()),
            Some("error") => {
                return Err(current["error"]
                    .as_str()
                    .unwrap_or("原轮审批处理失败")
                    .into())
            }
            Some("waiting") => {}
            _ => return Err("原轮审批状态未知；未重新提交".into()),
        }
        std::thread::sleep(Duration::from_millis(100));
        let action = if !stop_sent && cancelled.load(Ordering::Acquire) {
            stop_sent = true;
            "cancel"
        } else if !stop_sent && disconnected.load(Ordering::Acquire) {
            stop_sent = true;
            "disconnect"
        } else {
            "poll"
        };
        current = send(json!({"action":action,"callId":id}))?;
    }
}

#[cfg(test)]
#[path = "cli_ssh_approval_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "cli_mcp_broker_tests.rs"]
mod mcp_tests;

#[cfg(test)]
#[path = "cli_mcp_broker_real_tests.rs"]
mod mcp_real_tests;
