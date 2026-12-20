//! Host-resolved MCP transport only; callers retain authority and this future until terminal.
//! No AppHandle, credential lookup, Node permission minting, or automatic replay belongs here.

use super::{mcp_http_payload, mcp_result_outcome, rpc, McpCallOutcome};
use serde_json::Value;
use std::collections::BTreeMap;
use std::io::Read;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::watch;
use tokio::time::Instant;

const REQUEST_BUDGET: Duration = Duration::from_secs(120);
const INITIALIZE_BUDGET: Duration = Duration::from_secs(10);
const HTTP_IO_BUDGET: Duration = Duration::from_secs(20);
const OAUTH_REFRESH_BUDGET: Duration = Duration::from_secs(15);
const CLEANUP_BUDGET: Duration = Duration::from_secs(5);
const CANCEL_NOTICE_BUDGET: Duration = Duration::from_millis(200);
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_DNS_BYTES: usize = 64 * 1024;
const INITIALIZING: u8 = 0;
const CALL_MAY_HAVE_BEEN_SENT: u8 = 1;
const STOPPED_BEFORE_CALL: u8 = 2;

/// Secrets remain host-only. In particular, do not derive Serialize or Debug for this type.
#[derive(Clone)]
pub(crate) enum McpInvocation {
    Stdio {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Http {
        url: String,
        bearer: Option<String>,
        allow_insecure_local_tls: bool,
    },
}

#[derive(Clone, Copy)]
enum StopReason {
    Cancelled = 1,
    Deadline = 2,
    ChannelClosed = 3,
}

impl StopReason {
    fn label(self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::Deadline => "request_deadline",
            Self::ChannelClosed => "cancel_channel_closed",
        }
    }
}

struct Control {
    phase: AtomicU8,
    stopped: AtomicU8,
    deadline: Instant,
    initialize_deadline: Instant,
}

impl Control {
    fn new(deadline: Instant) -> Self {
        Self {
            phase: AtomicU8::new(INITIALIZING),
            stopped: AtomicU8::new(0),
            deadline,
            initialize_deadline: deadline.min(Instant::now() + INITIALIZE_BUDGET),
        }
    }

    fn stop(&self, reason: StopReason) {
        let _ = self
            .stopped
            .compare_exchange(0, reason as u8, Ordering::SeqCst, Ordering::SeqCst);
        // This gate and the worker's send gate linearize cancellation before tools/call.
        let _ = self.phase.compare_exchange(
            INITIALIZING,
            STOPPED_BEFORE_CALL,
            Ordering::SeqCst,
            Ordering::SeqCst,
        );
    }

    fn observe(&self, abort: &watch::Receiver<bool>) -> Option<StopReason> {
        if *abort.borrow() {
            self.stop(StopReason::Cancelled);
        } else if abort.has_changed().is_err() {
            self.stop(StopReason::ChannelClosed);
        } else if Instant::now() >= self.deadline {
            self.stop(StopReason::Deadline);
        }
        match self.stopped.load(Ordering::SeqCst) {
            1 => Some(StopReason::Cancelled),
            2 => Some(StopReason::Deadline),
            3 => Some(StopReason::ChannelClosed),
            _ => None,
        }
    }

    fn check(&self, abort: &watch::Receiver<bool>) -> Result<(), String> {
        if self.observe(abort).is_some() {
            return Err("MCP 传输已停止".into());
        }
        Ok(())
    }

    fn claim_call(&self, abort: &watch::Receiver<bool>) -> Result<(), String> {
        self.check(abort)?;
        self.phase
            .compare_exchange(
                INITIALIZING,
                CALL_MAY_HAVE_BEEN_SENT,
                Ordering::SeqCst,
                Ordering::SeqCst,
            )
            .map(|_| ())
            .map_err(|_| "MCP 工具调用在发送前已停止".to_string())
    }
}

async fn wait_for_stop(abort: &watch::Receiver<bool>) -> StopReason {
    let mut stopped = abort.clone();
    loop {
        if *stopped.borrow() {
            return StopReason::Cancelled;
        }
        if stopped.changed().await.is_err() {
            return StopReason::ChannelClosed;
        }
    }
}

fn finish(
    result: Result<McpCallOutcome, String>,
    control: &Control,
    abort: &watch::Receiver<bool>,
    cleanup: Result<(), String>,
) -> Result<McpCallOutcome, String> {
    let stopped = control.observe(abort);
    let sent = control.phase.load(Ordering::SeqCst) == CALL_MAY_HAVE_BEEN_SENT;
    let receipt = result.as_ref().ok().map(
        |outcome| serde_json::json!({"content": outcome.content, "isError": outcome.is_error}),
    );
    if let Err(error) = cleanup {
        // A terminal future alone does not prove a stopped local process tree.
        return Err(format!(
            "MCP_UNKNOWN：MCP_CLEANUP_INCOMPLETE：{}",
            serde_json::json!({
                "callMayHaveBeenSent": sent, "cleanupComplete": false,
                "replayAllowed": false, "reason": error, "lateReceipt": receipt,
                "stopReason": stopped.map(StopReason::label),
            })
        ));
    }
    if let Some(reason) = stopped {
        let code = match (sent, reason) {
            (true, StopReason::Deadline) => "MCP_UNKNOWN",
            (true, _) => "MCP_CANCELLED_UNKNOWN",
            (false, StopReason::Deadline) => "MCP_DEADLINE",
            (false, _) => "MCP_CANCELLED",
        };
        return Err(format!(
            "{code}：{}",
            serde_json::json!({
                "callMayHaveBeenSent": sent, "cleanupComplete": true,
                "replayAllowed": false, "stopReason": reason.label(),
                "lateReceipt": receipt, "transportError": result.as_ref().err(),
            })
        ));
    }
    if sent {
        result.map_err(|error| {
            format!(
                "MCP_UNKNOWN：{}",
                serde_json::json!({
                    "callMayHaveBeenSent": true, "cleanupComplete": true,
                    "replayAllowed": false, "transportError": error,
                })
            )
        })
    } else {
        result
    }
}

pub(crate) async fn mcp_invoke(
    invocation: McpInvocation,
    tool: &str,
    arguments: Value,
    abort: &watch::Receiver<bool>,
) -> Result<McpCallOutcome, String> {
    mcp_invoke_until(
        invocation,
        tool,
        arguments,
        abort,
        Instant::now() + REQUEST_BUDGET,
    )
    .await
}

pub(crate) async fn mcp_invoke_until(
    invocation: McpInvocation,
    tool: &str,
    arguments: Value,
    abort: &watch::Receiver<bool>,
    deadline: Instant,
) -> Result<McpCallOutcome, String> {
    mcp_invoke_tracked_until(invocation, tool, arguments, abort, deadline, None).await
}

/// The ordinary platform's opaque guard stays inside the actual HTTP worker even if its
/// caller is unexpectedly dropped. No public transport input can manufacture this guard.
pub(super) async fn mcp_invoke_tracked_until(
    invocation: McpInvocation,
    tool: &str,
    arguments: Value,
    abort: &watch::Receiver<bool>,
    deadline: Instant,
    keep_alive: Option<Box<dyn Send>>,
) -> Result<McpCallOutcome, String> {
    let control = Arc::new(Control::new(deadline));
    if control.observe(abort).is_some() {
        return finish(Err("尚未开始工具调用".into()), &control, abort, Ok(()));
    }
    match invocation {
        McpInvocation::Stdio { command, args, env } => {
            let _keep_alive = keep_alive;
            invoke_stdio(&command, &args, &env, tool, arguments, abort, &control).await
        }
        McpInvocation::Http {
            url,
            bearer,
            allow_insecure_local_tls,
        } => {
            invoke_http(
                url,
                bearer,
                allow_insecure_local_tls,
                tool,
                arguments,
                abort,
                control,
                keep_alive,
            )
            .await
        }
    }
}

async fn send_line(stdin: &mut tokio::process::ChildStdin, message: String) -> Result<(), String> {
    stdin
        .write_all(message.as_bytes())
        .await
        .map_err(|_| "MCP stdin 写入失败".to_string())?;
    stdin
        .write_all(b"\n")
        .await
        .map_err(|_| "MCP stdin 写入失败".to_string())?;
    stdin
        .flush()
        .await
        .map_err(|_| "MCP stdin flush 失败".to_string())
}

async fn read_response(
    stdout: &mut tokio::io::BufReader<tokio::process::ChildStdout>,
    id: i64,
    deadline: Instant,
) -> Result<Value, String> {
    loop {
        let mut line = Vec::new();
        loop {
            // timeout_at can return a ready buffered read even after its deadline;
            // a notification flood must not extend initialization indefinitely.
            if Instant::now() >= deadline {
                return Err("MCP 响应超时".into());
            }
            let buffer = tokio::time::timeout_at(deadline, stdout.fill_buf())
                .await
                .map_err(|_| "MCP 响应超时".to_string())?
                .map_err(|_| "MCP stdout 读取失败".to_string())?;
            if buffer.is_empty() {
                return Err("MCP 服务器已退出或关闭 stdout".into());
            }
            let end = buffer.iter().position(|byte| *byte == b'\n').map(|n| n + 1);
            let count = end.unwrap_or(buffer.len());
            if count > MAX_RESPONSE_BYTES.saturating_sub(line.len()) {
                return Err("MCP 响应超过 8MiB 上限".into());
            }
            line.extend_from_slice(&buffer[..count]);
            stdout.consume(count);
            if end.is_some() {
                break;
            }
        }
        if let Ok(value) = serde_json::from_slice::<Value>(&line) {
            if value.get("id").and_then(Value::as_i64) == Some(id) {
                return Ok(value);
            }
        }
    }
}

fn initialize_message() -> String {
    rpc(
        1,
        "initialize",
        serde_json::json!({
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "agent-workbench", "version": "0.1.0"},
        }),
    )
}

fn check_initialize(value: &Value) -> Result<(), String> {
    if value.get("id").and_then(Value::as_i64) != Some(1) {
        return Err("MCP 初始化响应标识不匹配".into());
    }
    if value.get("error").is_some() {
        return Err("MCP 初始化返回协议错误".into());
    }
    if !value.get("result").is_some_and(Value::is_object) {
        return Err("MCP 初始化缺少有效 result".into());
    }
    Ok(())
}

async fn invoke_stdio(
    command: &str,
    args: &[String],
    env: &BTreeMap<String, String>,
    tool: &str,
    arguments: Value,
    abort: &watch::Receiver<bool>,
    control: &Control,
) -> Result<McpCallOutcome, String> {
    let mut cmd = Command::new(crate::util::resolve_command(command));
    cmd.args(args).envs(env);
    configure_child(&mut cmd);
    let mut child = match cmd
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            return finish(
                Err(format!("MCP 进程启动失败：{:?}", error.kind())),
                control,
                abort,
                Ok(()),
            )
        }
    };
    let mut tree = match ProcessTree::attach(&child) {
        Ok(tree) => tree,
        Err(error) => {
            let cleanup = cleanup_unattached(&mut child).await;
            return finish(Err(error), control, abort, cleanup);
        }
    };
    let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let (Some(mut stdin), Some(stdout), Some(mut stderr)) = pipes else {
        let cleanup = cleanup_process(&mut child, &mut tree, Instant::now() + CLEANUP_BUDGET).await;
        return finish(Err("MCP 管道不可用".into()), control, abort, cleanup);
    };
    let mut stdout = tokio::io::BufReader::new(stdout);
    // This drain is polled in the owning future, not spawned into a detachable task.
    let mut stderr_sink = tokio::io::sink();
    let drain = async { tokio::io::copy(&mut stderr, &mut stderr_sink).await };
    tokio::pin!(drain);
    let mut stderr_done = false;
    let mut stderr_error = false;
    let result = if let Err(error) = tree.resume(&child) {
        Err(error)
    } else {
        let exchange = async {
            control.check(abort)?;
            send_line(&mut stdin, initialize_message()).await?;
            check_initialize(&read_response(&mut stdout, 1, control.initialize_deadline).await?)?;
            control.check(abort)?;
            send_line(
                &mut stdin,
                serde_json::json!({"jsonrpc":"2.0","method":"notifications/initialized"})
                    .to_string(),
            )
            .await?;
            let call = rpc(
                2,
                "tools/call",
                serde_json::json!({"name": tool, "arguments": arguments}),
            );
            control.claim_call(abort)?;
            // Claim immediately before the first possible tool byte; partial writes are unknown.
            send_line(&mut stdin, call).await?;
            let value = read_response(&mut stdout, 2, control.deadline).await?;
            mcp_result_outcome(&value)
        };
        tokio::pin!(exchange);
        loop {
            tokio::select! {
                biased;
                reason = wait_for_stop(abort) => {
                    control.stop(reason);
                    break Err("MCP 传输停止，正在收尾".into());
                }
                _ = tokio::time::sleep_until(control.deadline) => {
                    control.stop(StopReason::Deadline);
                    break Err("MCP 原请求截止时间已到".into());
                }
                value = &mut exchange => break value,
                value = &mut drain, if !stderr_done => {
                    stderr_done = true;
                    stderr_error = value.is_err();
                }
            }
        }
    };
    let cleanup_deadline = Instant::now() + CLEANUP_BUDGET;
    if control.observe(abort).is_some()
        && control.phase.load(Ordering::SeqCst) == CALL_MAY_HAVE_BEEN_SENT
    {
        let _ = tokio::time::timeout_at(
            cleanup_deadline.min(Instant::now() + CANCEL_NOTICE_BUDGET),
            send_line(
                &mut stdin,
                serde_json::json!({
                    "jsonrpc":"2.0","method":"notifications/cancelled",
                    "params":{"requestId":2,"reason":"宿主停止或原请求截止"},
                })
                .to_string(),
            ),
        )
        .await;
    }
    drop(stdin);
    drop(stdout);
    let pipe_cleanup = async {
        if stderr_done {
            if stderr_error {
                Err("MCP stderr drain 失败".to_string())
            } else {
                Ok(())
            }
        } else {
            tokio::time::timeout_at(cleanup_deadline, &mut drain)
                .await
                .map_err(|_| "MCP stderr drain 未在清理预算内结束".to_string())?
                .map(|_| ())
                .map_err(|_| "MCP stderr drain 失败".to_string())
        }
    };
    let (process_cleanup, pipe_cleanup) = tokio::join!(
        cleanup_process(&mut child, &mut tree, cleanup_deadline),
        pipe_cleanup,
    );
    finish(result, control, abort, process_cleanup.and(pipe_cleanup))
}

async fn cleanup_unattached(child: &mut Child) -> Result<(), String> {
    // Windows children are still suspended here: no unowned descendant could have run.
    let _ = child.start_kill();
    tokio::time::timeout(CLEANUP_BUDGET, child.wait())
        .await
        .map_err(|_| "MCP 未绑定子进程未在清理预算内结束".to_string())?
        .map(|_| ())
        .map_err(|_| "MCP 子进程退出状态不可核验".to_string())
}

async fn cleanup_process(
    child: &mut Child,
    tree: &mut ProcessTree,
    deadline: Instant,
) -> Result<(), String> {
    let terminated = tree.terminate();
    let _ = child.start_kill();
    let reap = async {
        tokio::time::timeout_at(deadline, child.wait())
            .await
            .map_err(|_| "MCP 子进程 wait 超出清理预算".to_string())?
            .map(|_| ())
            .map_err(|_| "MCP 子进程退出状态不可核验".to_string())
    };
    let stopped = async {
        loop {
            if tree.is_stopped()? {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err("MCP 进程树未在清理预算内停止".to_string());
            }
            tokio::time::sleep_until(deadline.min(Instant::now() + Duration::from_millis(10)))
                .await;
        }
    };
    let (reaped, stopped) = tokio::join!(reap, stopped);
    // An already exited tree can make terminate report an error; proof of quiescence wins.
    reaped.and(stopped).map_err(|error| {
        terminated
            .err()
            .map(|why| format!("{why}；{error}"))
            .unwrap_or(error)
    })
}

async fn invoke_http(
    url: String,
    bearer: Option<String>,
    tls: bool,
    tool: &str,
    arguments: Value,
    abort: &watch::Receiver<bool>,
    control: Arc<Control>,
    keep_alive: Option<Box<dyn Send>>,
) -> Result<McpCallOutcome, String> {
    if !super::is_allowed_mcp_http_url(&url) {
        return finish(
            Err("HTTP MCP 地址必须是 HTTPS 或本机 loopback".into()),
            &control,
            abort,
            Ok(()),
        );
    }
    let (netloc, addresses) = match resolve_endpoint(&url, abort, &control).await {
        Ok(resolved) => resolved,
        Err(error) => {
            let cleanup = if error.contains("MCP_CLEANUP_INCOMPLETE") {
                Err(error.clone())
            } else {
                Ok(())
            };
            return finish(Err(error), &control, abort, cleanup);
        }
    };
    if control.observe(abort).is_some() {
        return finish(
            Err("HTTP MCP 在初始化前已停止".into()),
            &control,
            abort,
            Ok(()),
        );
    }
    let tool = tool.to_string();
    let request_abort = abort.clone();
    let worker_control = control.clone();
    let mut worker = tokio::task::spawn_blocking(move || {
        let _keep_alive = keep_alive;
        http_exchange(
            &url,
            bearer.as_deref(),
            tls,
            &tool,
            arguments,
            &request_abort,
            &worker_control,
            netloc,
            addresses,
        )
    });
    let joined = tokio::select! {
        biased;
        reason = wait_for_stop(abort) => {
            control.stop(reason);
            // Cancels a queued blocking job; a running job remains owned and awaited.
            worker.abort();
            worker.await
        }
        _ = tokio::time::sleep_until(control.deadline) => {
            control.stop(StopReason::Deadline);
            worker.abort();
            worker.await
        }
        joined = &mut worker => joined,
    };
    let result = joined
        .map_err(|_| "MCP HTTP worker 未返回可核验结果".to_string())
        .and_then(|result| result);
    // The worker and its sockets really ended. Cancellation/deadline still cannot become success.
    finish(result, &control, abort, Ok(()))
}

/// OAuth refresh uses the same bounded DNS/HTTP ownership, but its response is a
/// credential, not a model-visible tool receipt. Never include it in any error.
pub(super) async fn mcp_refresh_http_until(
    endpoint: &str,
    form: &[(String, String)],
    abort: &watch::Receiver<bool>,
    deadline: Instant,
) -> Result<Value, String> {
    let deadline = deadline.min(Instant::now() + OAUTH_REFRESH_BUDGET);
    let control = Arc::new(Control::new(deadline));
    if control.observe(abort).is_some() {
        return finish_refresh(Err("刷新尚未发送".into()), &control, abort, Ok(()));
    }
    let (netloc, addresses) = match resolve_endpoint(endpoint, abort, &control).await {
        Ok(addresses) => addresses,
        Err(error) => {
            let cleanup = if error.contains("MCP_CLEANUP_INCOMPLETE") {
                Err(error.clone())
            } else {
                Ok(())
            };
            return finish_refresh(Err(error), &control, abort, cleanup);
        }
    };
    if control.observe(abort).is_some() {
        return finish_refresh(Err("刷新尚未发送".into()), &control, abort, Ok(()));
    }
    let endpoint = endpoint.to_string();
    let form = form.to_vec();
    let request_abort = abort.clone();
    let worker_control = control.clone();
    let mut worker = tokio::task::spawn_blocking(move || {
        worker_control.check(&request_abort)?;
        let agent = resolved_http_agent(false, &endpoint, netloc, addresses);
        let remaining = worker_control
            .deadline
            .saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("MCP 刷新阶段截止时间已到".to_string());
        }
        let request = agent
            .post(&endpoint)
            .timeout(remaining.min(OAUTH_REFRESH_BUDGET));
        let form: Vec<_> = form
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        worker_control.claim_call(&request_abort)?;
        let response = request.send_form(&form).map_err(|error| match error {
            ureq::Error::Status(code, _) => format!("MCP 刷新请求失败（HTTP {code}）"),
            ureq::Error::Transport(_) => "MCP 刷新网络请求失败或超时".to_string(),
        })?;
        let mut bytes = Vec::new();
        response
            .into_reader()
            .take((MAX_RESPONSE_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| "MCP 刷新响应读取失败或超时".to_string())?;
        if bytes.len() > MAX_RESPONSE_BYTES {
            return Err("MCP 刷新响应超过上限".into());
        }
        serde_json::from_slice::<Value>(&bytes).map_err(|_| "MCP刷新响应无效".into())
    });
    let joined = tokio::select! {
        biased;
        reason = wait_for_stop(abort) => {
            control.stop(reason);
            worker.abort();
            worker.await
        }
        _ = tokio::time::sleep_until(deadline) => {
            control.stop(StopReason::Deadline);
            worker.abort();
            worker.await
        }
        joined = &mut worker => joined,
    };
    let result = joined
        .map_err(|_| "MCP 刷新 worker 未返回可核验结果".to_string())
        .and_then(|result| result);
    finish_refresh(result, &control, abort, Ok(()))
}

fn finish_refresh(
    result: Result<Value, String>,
    control: &Control,
    abort: &watch::Receiver<bool>,
    cleanup: Result<(), String>,
) -> Result<Value, String> {
    let stopped = control.observe(abort);
    let sent = control.phase.load(Ordering::SeqCst) == CALL_MAY_HAVE_BEEN_SENT;
    if cleanup.is_err() || stopped.is_some() || (sent && result.is_err()) {
        let code = match (sent, stopped) {
            (_, _) if cleanup.is_err() => "MCP_UNKNOWN：MCP_CLEANUP_INCOMPLETE",
            (true, Some(StopReason::Cancelled | StopReason::ChannelClosed)) => {
                "MCP_CANCELLED_UNKNOWN"
            }
            (true, _) => "MCP_UNKNOWN",
            (false, Some(StopReason::Deadline)) => "MCP_DEADLINE",
            (false, _) => "MCP_CANCELLED",
        };
        return Err(format!(
            "{code}：MCP_AUTH_REFRESH：{}",
            serde_json::json!({
                "operation":"oauth_refresh", "toolCallSent":false,
                "refreshRequestMayHaveBeenSent":sent, "cleanupComplete":cleanup.is_ok(),
                "replayAllowed":false, "stopReason":stopped.map(StopReason::label),
                // A late token value, endpoint, or posted secret must never leave this boundary.
                "lateResponseReceived":result.is_ok(),
                "transportError":result.as_ref().err(), "cleanupError":cleanup.err(),
            })
        ));
    }
    result
}

/// Preserve synchronous credential callers without nesting a runtime on their thread.
/// The compatibility thread runs the same transport, has a 15s deadline, and is joined.
pub(super) fn mcp_refresh_http(endpoint: &str, form: &[(String, String)]) -> Result<Value, String> {
    let endpoint = endpoint.to_string();
    let form = form.to_vec();
    std::thread::Builder::new()
        .name("mcp-oauth-refresh".into())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| "MCP 刷新 runtime 不可用".to_string())?;
            let (_sender, abort) = watch::channel(false);
            runtime.block_on(mcp_refresh_http_until(
                &endpoint,
                &form,
                &abort,
                Instant::now() + OAUTH_REFRESH_BUDGET,
            ))
        })
        .map_err(|_| "MCP 刷新兼容线程不可用".to_string())?
        .join()
        .map_err(|_| {
            "MCP_UNKNOWN：MCP_AUTH_REFRESH：兼容线程未返回可核验结果；工具未发送，禁止自动重放"
                .to_string()
        })?
}

fn http_exchange(
    url: &str,
    bearer: Option<&str>,
    tls: bool,
    tool: &str,
    arguments: Value,
    abort: &watch::Receiver<bool>,
    control: &Control,
    netloc: String,
    addresses: Vec<SocketAddr>,
) -> Result<McpCallOutcome, String> {
    control.check(abort)?;
    let agent = resolved_http_agent(tls, url, netloc, addresses);
    let (session, text) = http_rpc_until(
        &agent,
        url,
        bearer,
        None,
        &initialize_message(),
        control.initialize_deadline,
    )?;
    control.check(abort)?;
    check_initialize(&mcp_http_payload(&text)?)?;
    http_rpc_until(
        &agent,
        url,
        bearer,
        session.as_deref(),
        &serde_json::json!({"jsonrpc":"2.0","method":"notifications/initialized"}).to_string(),
        control.initialize_deadline,
    )?;
    control.check(abort)?;
    let call = rpc(
        2,
        "tools/call",
        serde_json::json!({"name":tool,"arguments":arguments}),
    );
    control.claim_call(abort)?;
    let (_, text) = http_rpc_until(
        &agent,
        url,
        bearer,
        session.as_deref(),
        &call,
        control.deadline,
    )?;
    let value = mcp_http_payload(&text)?;
    if value.get("id").and_then(Value::as_i64) != Some(2) {
        return Err("MCP 工具响应标识不匹配".into());
    }
    mcp_result_outcome(&value)
}

fn resolved_http_agent(
    tls: bool,
    url: &str,
    netloc: String,
    addresses: Vec<SocketAddr>,
) -> ureq::Agent {
    let builder = ureq::AgentBuilder::new()
        .timeout(HTTP_IO_BUDGET)
        .redirects(0)
        .try_proxy_from_env(false)
        .resolver(move |target: &str| {
            if target == netloc {
                Ok(addresses.clone())
            } else {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "MCP 解析目标发生变化",
                ))
            }
        });
    // Preserve the same strict TLS/default roots and the same explicit loopback-only exception.
    if tls && url.starts_with("https://") && super::is_loopback_url(url) {
        let provider = rustls::crypto::ring::default_provider();
        let verifier = super::LoopbackOnlyVerifier(provider.clone());
        if let Ok(versions) = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
        {
            return builder
                .tls_config(Arc::new(
                    versions
                        .dangerous()
                        .with_custom_certificate_verifier(Arc::new(verifier))
                        .with_no_client_auth(),
                ))
                .build();
        }
    }
    builder.build()
}

fn http_rpc_until(
    agent: &ureq::Agent,
    url: &str,
    bearer: Option<&str>,
    session: Option<&str>,
    body: &str,
    deadline: Instant,
) -> Result<(Option<String>, String), String> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err("MCP HTTP 阶段截止时间已到".into());
    }
    let mut request = agent
        .post(url)
        .timeout(remaining.min(HTTP_IO_BUDGET))
        .set("Content-Type", "application/json")
        .set("Accept", "application/json, text/event-stream");
    if let Some(token) = bearer {
        request = request.set("Authorization", &format!("Bearer {token}"));
    }
    if let Some(session) = session {
        request = request.set("Mcp-Session-Id", session);
    }
    let response = request.send_string(body).map_err(|error| match error {
        ureq::Error::Status(code, _) => format!("MCP HTTP 请求失败（HTTP {code}）"),
        // ureq's Display may include the URL and query credentials: never expose it here.
        ureq::Error::Transport(_) => "MCP HTTP 网络请求失败或超时".to_string(),
    })?;
    let session = response.header("mcp-session-id").map(str::to_string);
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "MCP HTTP 响应读取失败或超时".to_string())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("MCP HTTP 响应超过 8MiB 上限".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "MCP HTTP 响应不是 UTF-8".to_string())?;
    Ok((session, text))
}

/// ureq 2 does not deadline-bound its default DNS resolver. Resolve before the HTTP
/// worker in a killable, host-owned read-only helper; the worker uses only these IPs.
async fn resolve_endpoint(
    url: &str,
    abort: &watch::Receiver<bool>,
    control: &Control,
) -> Result<(String, Vec<SocketAddr>), String> {
    let parsed = ureq::get(url)
        .request_url()
        .map_err(|_| "MCP URL 无效".to_string())?;
    let host = parsed.as_url().host_str().ok_or("MCP URL 缺少主机")?;
    let port = parsed
        .as_url()
        .port_or_known_default()
        .ok_or("MCP URL 缺少有效端口")?;
    let netloc = format!("{host}:{port}");
    let bare_host = host.trim_start_matches('[').trim_end_matches(']');
    if parsed.as_url().scheme() == "http"
        && !bare_host.eq_ignore_ascii_case("localhost")
        && !bare_host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
    {
        // Do not let a deceptive userinfo authority pass the legacy loopback check.
        return Err("HTTP MCP 的实际解析主机必须是 loopback".into());
    }
    if let Ok(ip) = bare_host.parse::<IpAddr>() {
        return Ok((netloc, vec![SocketAddr::new(ip, port)]));
    }
    if bare_host.eq_ignore_ascii_case("localhost") {
        return Ok((
            netloc,
            vec![
                SocketAddr::from(([127, 0, 0, 1], port)),
                SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port)),
            ],
        ));
    }
    let addresses = resolve_host(bare_host, abort, control)
        .await?
        .into_iter()
        .map(|ip| SocketAddr::new(ip, port))
        .collect();
    Ok((netloc, addresses))
}

async fn resolve_host(
    host: &str,
    abort: &watch::Receiver<bool>,
    control: &Control,
) -> Result<Vec<IpAddr>, String> {
    control.check(abort)?;
    let mut cmd = dns_command(host)?;
    configure_child(&mut cmd);
    let mut child = cmd
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "MCP DNS helper 启动失败".to_string())?;
    let mut tree = match ProcessTree::attach(&child) {
        Ok(tree) => tree,
        Err(error) => {
            return match cleanup_unattached(&mut child).await {
                Ok(()) => Err(error),
                Err(cleanup) => Err(format!("MCP_CLEANUP_INCOMPLETE：{cleanup}")),
            };
        }
    };
    let result = if let Err(error) = tree.resume(&child) {
        Err(error)
    } else {
        let pipes = (child.stdout.take(), child.stderr.take());
        if let (Some(stdout), Some(mut stderr)) = pipes {
            let exchange = async {
                let output = async {
                    let mut bytes = Vec::new();
                    stdout
                        .take((MAX_DNS_BYTES + 1) as u64)
                        .read_to_end(&mut bytes)
                        .await
                        .map_err(|_| "MCP DNS 输出不可读".to_string())?;
                    if bytes.len() > MAX_DNS_BYTES {
                        return Err("MCP DNS 输出超过上限".to_string());
                    }
                    Ok(bytes)
                };
                let mut sink = tokio::io::sink();
                let (output, drained, status) = tokio::join!(
                    output,
                    tokio::io::copy(&mut stderr, &mut sink),
                    child.wait()
                );
                drained.map_err(|_| "MCP DNS stderr drain 失败".to_string())?;
                if !status
                    .map_err(|_| "MCP DNS helper 退出不可核验".to_string())?
                    .success()
                {
                    return Err("MCP DNS 解析失败".to_string());
                }
                output
            };
            tokio::pin!(exchange);
            tokio::select! {
                biased;
                reason = wait_for_stop(abort) => { control.stop(reason); Err("MCP DNS 已停止".into()) }
                _ = tokio::time::sleep_until(control.initialize_deadline) => { Err("MCP DNS 初始化阶段超时".into()) }
                result = &mut exchange => result,
            }
        } else {
            Err("MCP DNS helper 管道不可用".into())
        }
    };
    if let Err(cleanup) =
        cleanup_process(&mut child, &mut tree, Instant::now() + CLEANUP_BUDGET).await
    {
        return Err(format!("MCP_CLEANUP_INCOMPLETE：{cleanup}"));
    }
    let bytes = result?;
    let output = std::str::from_utf8(&bytes).map_err(|_| "MCP DNS 输出不是 UTF-8".to_string())?;
    let mut addresses = Vec::new();
    for line in output.lines() {
        let candidate = line
            .strip_prefix("ip_address:")
            .or_else(|| line.strip_prefix("ipv6_address:"))
            .unwrap_or(line)
            .split_whitespace()
            .next();
        if let Some(ip) = candidate.and_then(|value| value.parse::<IpAddr>().ok()) {
            if !addresses.contains(&ip) {
                addresses.push(ip);
            }
        }
    }
    if addresses.is_empty() {
        return Err("MCP DNS 未返回有效 IP 地址".into());
    }
    Ok(addresses)
}

#[cfg(windows)]
fn dns_command(host: &str) -> Result<Command, String> {
    use base64::Engine as _;
    // A static UTF-16 script only. The host is data in a dedicated child environment,
    // never interpolated into PowerShell, and no profile or user config is loaded.
    const SCRIPT: &str = "$ErrorActionPreference='Stop';[Net.Dns]::GetHostAddresses($env:NESTCRAFT_MCP_DNS_HOST)|ForEach-Object{[Console]::Out.WriteLine($_.ToString())}";
    let root = std::env::var_os("SystemRoot").ok_or("MCP DNS 系统路径不可用")?;
    let executable =
        std::path::PathBuf::from(root).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let bytes: Vec<u8> = SCRIPT.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut cmd = Command::new(executable);
    cmd.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
    ])
    .arg(base64::engine::general_purpose::STANDARD.encode(bytes))
    .env("NESTCRAFT_MCP_DNS_HOST", host);
    Ok(cmd)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn dns_command(host: &str) -> Result<Command, String> {
    let mut cmd = Command::new("/usr/bin/getent");
    cmd.args(["ahosts", host]);
    Ok(cmd)
}

#[cfg(target_os = "macos")]
fn dns_command(host: &str) -> Result<Command, String> {
    let mut cmd = Command::new("/usr/bin/dscacheutil");
    cmd.args(["-q", "host", "-a", "name", host]);
    Ok(cmd)
}

#[cfg(not(any(windows, unix)))]
fn dns_command(_: &str) -> Result<Command, String> {
    Err("当前平台没有有界 MCP DNS helper".into())
}

fn configure_child(cmd: &mut Command) {
    #[cfg(windows)]
    cmd.creation_flags(0x08000000 | 0x00000004); // CREATE_NO_WINDOW | CREATE_SUSPENDED
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.as_std_mut().process_group(0);
    }
}

#[cfg(windows)]
struct ProcessTree(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for ProcessTree {}
#[cfg(windows)]
impl ProcessTree {
    fn attach(child: &Child) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let process = child.raw_handle().ok_or("MCP 子进程已退出")?;
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err("MCP 进程树 Job 创建失败".into());
            }
            let tree = Self(handle);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(handle, process) == 0
            {
                return Err("MCP 进程树 Job 绑定失败".into());
            }
            Ok(tree)
        }
    }
    fn resume(&self, child: &Child) -> Result<(), String> {
        if unsafe { NtResumeProcess(child.raw_handle().ok_or("MCP 子进程已退出")?) } < 0 {
            return Err("MCP 受监督子进程启动失败".into());
        }
        Ok(())
    }
    fn terminate(&mut self) -> Result<(), String> {
        if unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1) } == 0 {
            return Err("MCP Job 终止失败".into());
        }
        Ok(())
    }
    fn is_stopped(&mut self) -> Result<bool, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicAccountingInformation,
                &mut accounting as *mut _ as *mut _,
                std::mem::size_of_val(&accounting) as u32,
                std::ptr::null_mut(),
            )
        } == 0
        {
            return Err("MCP Job 活动进程不可核验".into());
        }
        Ok(accounting.ActiveProcesses == 0)
    }
}
#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process: windows_sys::Win32::Foundation::HANDLE) -> i32;
}

#[cfg(unix)]
struct ProcessTree(Option<i32>);
#[cfg(unix)]
impl ProcessTree {
    fn attach(child: &Child) -> Result<Self, String> {
        Ok(Self(Some(
            child
                .id()
                .ok_or("MCP 子进程已退出")?
                .try_into()
                .map_err(|_| "MCP 进程组 ID 无效")?,
        )))
    }
    fn resume(&self, _: &Child) -> Result<(), String> {
        Ok(())
    }
    fn terminate(&mut self) -> Result<(), String> {
        let Some(group) = self.0 else {
            return Ok(());
        };
        if unsafe { kill(-group, 9) } == 0 {
            return Ok(());
        }
        if std::io::Error::last_os_error().raw_os_error() == Some(3) {
            self.0 = None;
            return Ok(());
        }
        Err("MCP 进程组终止失败".into())
    }
    fn is_stopped(&mut self) -> Result<bool, String> {
        let Some(group) = self.0 else {
            return Ok(true);
        };
        if unsafe { kill(-group, 0) } == 0 {
            return Ok(false);
        }
        if std::io::Error::last_os_error().raw_os_error() == Some(3) {
            self.0 = None;
            return Ok(true);
        }
        Err("MCP 进程组状态不可核验".into())
    }
}
#[cfg(unix)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        let _ = self.terminate();
    }
}
#[cfg(unix)]
unsafe extern "C" {
    fn kill(pid: i32, signal: i32) -> i32;
}

#[cfg(not(any(windows, unix)))]
struct ProcessTree;
#[cfg(not(any(windows, unix)))]
impl ProcessTree {
    fn attach(_: &Child) -> Result<Self, String> {
        Err("当前平台无法监督 MCP 进程树".into())
    }
    fn resume(&self, _: &Child) -> Result<(), String> {
        Err("当前平台无法监督 MCP 进程树".into())
    }
    fn terminate(&mut self) -> Result<(), String> {
        Err("当前平台无法监督 MCP 进程树".into())
    }
    fn is_stopped(&mut self) -> Result<bool, String> {
        Err("当前平台无法监督 MCP 进程树".into())
    }
}

#[cfg(test)]
#[path = "mcp_transport_tests.rs"]
mod tests;
