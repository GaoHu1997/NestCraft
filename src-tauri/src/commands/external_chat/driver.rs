//! CR-139：每轮独占原生 ACP 进程。配置确认与 prompt 写入分开，调用者在两者之间持久登记。
use super::{
    adapters,
    transport::{FrameReader, FrameWriter, RpcFrame, RpcId, RpcReply, WireProtocol},
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap, future::Future, path::PathBuf, pin::Pin, sync::Arc, time::Duration,
};
use tokio::{
    io::BufReader,
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::watch,
    time::Instant,
};

pub(crate) type EventSink = Arc<dyn Fn(Value) -> Result<(), String> + Send + Sync>;
pub(crate) type ApprovalSink =
    Arc<dyn Fn(Value) -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

/// env 可能含一次性供应商凭据，不实现 Debug/Serialize。
pub(crate) struct DriverSpec {
    pub executor_id: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub strip_prefixes: Vec<String>,
    pub exact_model: String,
    pub effort: Option<String>,
    pub mode: Option<String>,
    pub mcp_servers: Vec<Value>,
}

#[derive(Debug)]
pub(crate) struct DriverResult {
    pub completed: bool,
    pub cancelled: bool,
    pub quiescent: bool,
    pub native_session: String,
}

#[derive(Debug)]
pub(crate) struct DriverFailure {
    pub message: String,
    pub prompt_written: bool,
}

impl DriverFailure {
    fn new(message: impl Into<String>, written: bool) -> Self {
        Self {
            message: message.into(),
            prompt_written: written,
        }
    }
}

pub(crate) struct PreparedDriver {
    child: Child,
    tree: ProcessTree,
    reader: FrameReader<BufReader<ChildStdout>>,
    writer: FrameWriter<ChildStdin>,
    stderr: Option<tokio::task::JoinHandle<()>>,
    executor: String,
    native: String,
    next_id: u64,
    events: EventSink,
    approval: ApprovalSink,
    tools: BTreeMap<String, Value>,
    platform_mcp_names: Vec<String>,
    replay: bool,
    written: bool,
    had_output: bool,
}

// 初始化与 session/new 需要等待执行器启动、以及其在 session/new 内同步拉起已配置 MCP
//（含 npx 首次下载/启动）。实测冷启动 session/new 可到 26s 且受安全软件重启影响显著变慢；
// 45s 余量不足，改为 120s，仍是有界等待而非无限等待。
const CONFIG_WAIT: Duration = Duration::from_secs(120);
const TURN_WAIT: Duration = Duration::from_secs(1200);
const STOP_WAIT: Duration = Duration::from_secs(12);

/// 仅真实npm+平台模型/MCP/审批/停止/恢复证据齐备的组合才能在此签发。
/// Kimi 2.9.1 与 MiMo 0.1.18 已用官方 npm 入口验证平台 MCP、审批、停止、恢复及项目隔离。
pub(crate) fn supports_release(executor_id: &str, version: &str) -> bool {
    matches!(
        (executor_id, version),
        ("kimi", "2.9.1") | ("mimo", "0.1.18")
    )
}

fn is_platform_mcp_tool(name: &str, servers: &[String]) -> bool {
    servers.iter().any(|server| {
        name.strip_prefix("mcp__")
            .and_then(|value| value.strip_prefix(server))
            .and_then(|value| value.strip_prefix("__"))
            .is_some_and(|tool| {
                !tool.is_empty()
                    && tool
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
    })
}

fn is_mimo_mcp_tool(name: &str, servers: &[String]) -> bool {
    servers.iter().any(|server| {
        name.strip_prefix(server)
            .and_then(|value| value.strip_prefix('_'))
            .is_some_and(|tool| {
                !tool.is_empty()
                    && tool
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
    })
}

fn kimi_review_input(update: &Value, request: &Value, servers: &[String]) -> Option<Value> {
    let title = request["title"].as_str()?;
    if update["status"] != "pending"
        || update["title"] != title
        || !is_platform_mcp_tool(title, servers)
    {
        return None;
    }
    let [content] = update["content"].as_array()?.as_slice() else {
        return None;
    };
    if content["type"] != "content" || content.pointer("/content/type")?.as_str()? != "text" {
        return None;
    }
    let text = content.pointer("/content/text")?.as_str()?;
    if text.len() > 16 * 1024 {
        return None;
    }
    let input: Value = serde_json::from_str(text).ok()?;
    input.is_object().then_some(input)
}

impl PreparedDriver {
    pub(crate) async fn prepare(
        spec: DriverSpec,
        resume: Option<&str>,
        abort: watch::Receiver<bool>,
        events: EventSink,
        approval: ApprovalSink,
    ) -> Result<Self, DriverFailure> {
        Self::prepare_with_limit(
            spec,
            resume,
            abort,
            events,
            approval,
            super::transport::MAX_FRAME_BYTES,
        )
        .await
    }

    pub(crate) async fn prepare_with_limit(
        spec: DriverSpec,
        resume: Option<&str>,
        mut abort: watch::Receiver<bool>,
        events: EventSink,
        approval: ApprovalSink,
        max_frame_bytes: usize,
    ) -> Result<Self, DriverFailure> {
        if !matches!(spec.executor_id.as_str(), "mimo" | "dsh" | "kimi") {
            return Err(DriverFailure::new(
                "该发行版的普通会话驱动尚未核验，草稿已保留",
                false,
            ));
        }
        if !spec.program.is_absolute()
            || !spec.cwd.is_absolute()
            || spec.exact_model.trim().is_empty()
        {
            return Err(DriverFailure::new(
                "执行器启动配置不完整，草稿已保留",
                false,
            ));
        }
        if *abort.borrow() {
            return Err(DriverFailure::new("发送已停止", false));
        }
        let mut cmd = Command::new(&spec.program);
        for (name, _) in std::env::vars_os() {
            if spec
                .strip_prefixes
                .iter()
                .any(|prefix| name.to_string_lossy().starts_with(prefix))
            {
                cmd.env_remove(name);
            }
        }
        cmd.args(&spec.args)
            .current_dir(&spec.cwd)
            .envs(&spec.env)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000 | 0x00000004);
        let mut child = cmd
            .spawn()
            .map_err(|_| DriverFailure::new("无法启动已安装执行器", false))?;
        let tree = ProcessTree::attach(&child).map_err(|e| DriverFailure::new(e, false))?;
        tree.resume(&child)
            .map_err(|e| DriverFailure::new(e, false))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| DriverFailure::new("执行器输出不可用", false))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| DriverFailure::new("执行器输入不可用", false))?;
        let stderr = child.stderr.take().map(|stream| {
            tokio::spawn(async move {
                let _ = super::transport::drain_stderr(stream).await;
            })
        });
        let mut driver = Self {
            child,
            tree,
            reader: FrameReader::with_limit(
                WireProtocol::Acp,
                BufReader::new(stdout),
                max_frame_bytes,
            ),
            writer: FrameWriter::new(stdin),
            stderr,
            executor: spec.executor_id,
            native: resume.unwrap_or_default().to_owned(),
            next_id: 1,
            events,
            approval,
            platform_mcp_names: spec
                .mcp_servers
                .iter()
                .filter_map(|server| server["name"].as_str().map(str::to_owned))
                .collect(),
            tools: BTreeMap::new(),
            replay: resume.is_some(),
            written: false,
            had_output: false,
        };
        let init = driver
            .rpc(
                adapters::acp_initialize(env!("CARGO_PKG_VERSION")),
                &mut abort,
                CONFIG_WAIT,
                true,
            )
            .await?;
        adapters::require_acp_v1(&init)
            .map_err(|_| DriverFailure::new("执行器不支持当前 ACP 协议", false))?;
        let cwd = spec
            .cwd
            .to_str()
            .ok_or_else(|| DriverFailure::new("工作目录不是有效文本路径", false))?;
        let open = match driver.executor.as_str() {
            "mimo" => adapters::Mimo::open(cwd, resume).0,
            "kimi" => adapters::Kimi::open(cwd, resume),
            _ => adapters::Dsh::open(cwd, resume),
        }
        .mcp_servers(&spec.mcp_servers);
        let session = driver.rpc(open, &mut abort, CONFIG_WAIT, true).await?;
        if resume.is_none() {
            driver.native = session["sessionId"]
                .as_str()
                .filter(|id| valid_id(id))
                .ok_or_else(|| DriverFailure::new("执行器未返回有效会话身份", false))?
                .to_owned();
        } else if session
            .get("sessionId")
            .and_then(Value::as_str)
            .is_some_and(|id| id != driver.native)
        {
            return Err(DriverFailure::new(
                "执行器恢复了不同会话，原历史和草稿已保留",
                false,
            ));
        }
        // load 的历史只由平台既有投影展示；准备期间不重播、重计或重新执行工具。
        driver.replay = false;
        let calls = if driver.executor == "mimo" {
            let mode = spec
                .mode
                .as_deref()
                .ok_or_else(|| DriverFailure::new("MiMo 缺少明确的权限模式", false))?;
            adapters::Mimo::configuration(&driver.native, &spec.exact_model, mode)
                .into_iter()
                .zip([
                    ("model", spec.exact_model.clone()),
                    ("mode", mode.to_owned()),
                ])
                .collect::<Vec<_>>()
        } else if driver.executor == "kimi" {
            let mode = spec
                .mode
                .as_deref()
                .ok_or_else(|| DriverFailure::new("Kimi 缺少明确的权限模式", false))?;
            let options = [
                ("model", spec.exact_model.clone()),
                ("mode", mode.to_owned()),
            ]
            .into_iter()
            .chain(
                spec.effort
                    .as_ref()
                    .map(|value| ("thinking", value.clone())),
            );
            adapters::Kimi::configuration(
                &driver.native,
                &spec.exact_model,
                spec.effort.as_deref(),
                mode,
            )
            .into_iter()
            .zip(options)
            .collect::<Vec<_>>()
        } else {
            let options = std::iter::once(("model", spec.exact_model.clone())).chain(
                spec.effort
                    .as_ref()
                    .map(|value| ("reasoning_effort", value.clone())),
            );
            adapters::Dsh::configuration(&driver.native, &spec.exact_model, spec.effort.as_deref())
                .into_iter()
                .zip(options)
                .collect::<Vec<_>>()
        };
        for (call, (option, expected)) in calls {
            let configured = driver.rpc(call, &mut abort, CONFIG_WAIT, true).await?;
            adapters::verify_acp_configuration(&configured, option, &expected).map_err(|_| {
                DriverFailure::new("执行器未确认所选模型、思考或权限，草稿已保留", false)
            })?;
        }
        Ok(driver)
    }

    pub(crate) fn native_session(&self) -> &str {
        &self.native
    }

    fn id(&mut self) -> u64 {
        let value = self.next_id;
        self.next_id += 1;
        value
    }

    async fn rpc(
        &mut self,
        call: adapters::Call,
        abort: &mut watch::Receiver<bool>,
        duration: Duration,
        cancellable: bool,
    ) -> Result<Value, DriverFailure> {
        let id = self.id();
        let started = Instant::now();
        let deadline = started + duration;
        let method = call.method();
        let context = |message: String| {
            DriverFailure::new(
                format!(
                    "{message}（{}，已等待 {:.1}s）",
                    method,
                    started.elapsed().as_secs_f32()
                ),
                self.written,
            )
        };
        if let Err(error) = self
            .writer
            .send(&call.request(WireProtocol::Acp, id), deadline)
            .await
        {
            return Err(context(error.to_string()));
        }
        self.response(id, abort, deadline, cancellable, method)
            .await
            .map_err(|failure| {
                DriverFailure::new(
                    format!(
                        "{}（{}，已等待 {:.1}s）",
                        failure.message,
                        method,
                        started.elapsed().as_secs_f32()
                    ),
                    failure.prompt_written,
                )
            })
    }

    async fn response(
        &mut self,
        expected: u64,
        abort: &mut watch::Receiver<bool>,
        deadline: Instant,
        cancellable: bool,
        method: &str,
    ) -> Result<Value, DriverFailure> {
        loop {
            let frame = if cancellable {
                tokio::select! {
                    biased;
                    _ = abort.wait_for(|stopped| *stopped) => return Err(DriverFailure::new("发送已停止", self.written)),
                    frame = self.reader.read(deadline) => frame,
                }
            } else {
                self.reader.read(deadline).await
            };
            let frame = frame
                .map_err(|e| DriverFailure::new(e.to_string(), self.written))?
                .ok_or_else(|| DriverFailure::new("执行器连接提前结束", self.written))?;
            match frame {
                RpcFrame::Response {
                    id: RpcId::Number(id),
                    reply,
                } if id.as_u64() == Some(expected) => {
                    return match reply {
                        RpcReply::Result(value) => Ok(value),
                        RpcReply::Error(code) => Err(DriverFailure::new(
                            format!("执行器拒绝了 {method} 请求（RPC {code}）；输入未自动重试"),
                            self.written,
                        )),
                    }
                }
                RpcFrame::Response { .. } => {
                    return Err(DriverFailure::new("执行器回执身份不匹配", self.written))
                }
                RpcFrame::Notification { method, params } => {
                    self.notification(&method, params.unwrap_or(Value::Null))?
                }
                RpcFrame::Request { id, method, params } => {
                    self.reverse(id, &method, params.unwrap_or(Value::Null), abort, deadline)
                        .await?
                }
            }
        }
    }

    fn notification(&mut self, method: &str, params: Value) -> Result<(), DriverFailure> {
        if method != "session/update" {
            return Ok(());
        }
        if self.replay {
            return Ok(());
        }
        if params["sessionId"].as_str() != Some(self.native.as_str()) {
            return Err(DriverFailure::new("执行器事件不属于当前会话", self.written));
        }
        let update = &params["update"];
        if matches!(
            update["sessionUpdate"].as_str(),
            Some("agent_message_chunk" | "agent_thought_chunk")
        ) && update
            .pointer("/content/text")
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
        {
            self.had_output = true;
        }
        if let Some(id) = update["toolCallId"].as_str().filter(|id| valid_id(id)) {
            if matches!(
                update["sessionUpdate"].as_str(),
                Some("tool_call" | "tool_call_update")
            ) {
                let prior = self.tools.entry(id.to_owned()).or_insert_with(|| json!({}));
                if let (Some(previous), Some(next)) = (prior.as_object_mut(), update.as_object()) {
                    for (key, value) in next {
                        previous.insert(key.clone(), value.clone());
                    }
                }
            }
        }
        (self.events)(update.clone())
            .map_err(|_| DriverFailure::new("会话事件无法可靠显示，执行已中止", self.written))
    }

    async fn reverse(
        &mut self,
        id: RpcId,
        method: &str,
        mut params: Value,
        abort: &mut watch::Receiver<bool>,
        deadline: Instant,
    ) -> Result<(), DriverFailure> {
        if self.replay {
            self.writer
                .send(&WireProtocol::Acp.unsupported(&id), deadline)
                .await
                .map_err(|e| DriverFailure::new(e.to_string(), self.written))?;
            return Err(DriverFailure::new(
                "执行器在历史恢复期间要求执行新操作",
                self.written,
            ));
        }
        let mut mimo_mcp_reviewed = false;
        if let Some(tool) = params
            .pointer("/toolCall/toolCallId")
            .and_then(Value::as_str)
            .and_then(|key| self.tools.get(key))
        {
            let original = params["toolCall"].clone();
            let mut merged = tool.clone();
            if let (Some(target), Some(fields)) = (merged.as_object_mut(), original.as_object()) {
                for (key, value) in fields {
                    target.insert(key.clone(), value.clone());
                }
            }
            // Kimi 2.9.1 在审批前以同一 toolCallId 的 pending 更新提供完整 JSON 参数。
            // request_permission 自身的 content 是说明文字，不能作为参数使用。
            if self.executor == "kimi" && merged.get("rawInput").is_none_or(Value::is_null) {
                if let Some(input) = kimi_review_input(tool, &original, &self.platform_mcp_names) {
                    merged["rawInput"] = input;
                }
            }
            // MiMo 的审批帧 rawInput 是 permission.metadata，MCP 调用固定发送 {}。
            // 参数以同一会话、同一调用 ID 和工具名的原始工具事件为准。
            if self.executor == "mimo"
                && original["title"] == tool["title"]
                && is_mimo_mcp_tool(
                    original["title"].as_str().unwrap_or_default(),
                    &self.platform_mcp_names,
                )
                && original["rawInput"]
                    .as_object()
                    .is_some_and(serde_json::Map::is_empty)
                && tool["rawInput"].is_object()
            {
                merged["rawInput"] = tool["rawInput"].clone();
                mimo_mcp_reviewed = true;
            }
            params["toolCall"] = merged;
        }
        let title = params
            .pointer("/toolCall/title")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let platform_scope = match self.executor.as_str() {
            "kimi" => is_platform_mcp_tool(title, &self.platform_mcp_names),
            "mimo" => is_mimo_mcp_tool(title, &self.platform_mcp_names),
            _ => true,
        };
        let reviewable = platform_scope
            && (self.executor != "mimo" || mimo_mcp_reviewed)
            && params
                .pointer("/toolCall/rawInput")
                .is_some_and(|value| !value.is_null())
            && serde_json::to_vec(&params).is_ok_and(|data| data.len() <= 16 * 1024);
        let request = adapters::acp_reverse(method, &id, &params, &self.native, reviewable);
        let (reply, stop) = match request {
            adapters::ReverseRequest::Approval(scope) => {
                let mut cancelled = abort.clone();
                let allow = tokio::select! {
                    biased;
                    _ = cancelled.wait_for(|stopped| *stopped) => false,
                    result = tokio::time::timeout(Duration::from_secs(300), (self.approval)(params)) => result.unwrap_or(false),
                };
                (
                    scope.reply(WireProtocol::Acp, &id, allow && !*abort.borrow()),
                    false,
                )
            }
            adapters::ReverseRequest::Reply(reply) => (reply, false),
            adapters::ReverseRequest::RejectAndStop(reply) => (reply, true),
        };
        self.writer
            .send(&reply, deadline)
            .await
            .map_err(|e| DriverFailure::new(e.to_string(), self.written))?;
        if stop {
            return Err(DriverFailure::new(
                "执行器请求了尚未支持或无法完整审阅的操作，执行已中止",
                self.written,
            ));
        }
        Ok(())
    }

    /// 调用前用户消息和 DSH pending 必须已由同一宿主事务保存；任何错误都不重发。
    /// 普通会话保持既有 1200 秒轮次上限；编排节点改用 `prompt_until` 传入自己的截止时刻（CR-222）。
    pub(crate) async fn prompt(
        &mut self,
        text: &str,
        abort: watch::Receiver<bool>,
    ) -> Result<DriverResult, DriverFailure> {
        self.prompt_until(text, abort, Instant::now() + TURN_WAIT)
            .await
    }

    /// CR-222：编排节点不设时长上限时传入远未来截止时刻；仍可被 abort 取消。
    pub(crate) async fn prompt_until(
        &mut self,
        text: &str,
        mut abort: watch::Receiver<bool>,
        turn_deadline: Instant,
    ) -> Result<DriverResult, DriverFailure> {
        if self.written {
            return Err(DriverFailure::new("本轮输入已发送，禁止重复提交", true));
        }
        if *abort.borrow() {
            return Err(DriverFailure::new("发送已停止", false));
        }
        let id = self.id();
        let frame = adapters::acp_prompt(&self.native, text).request(WireProtocol::Acp, id);
        // 从首次尝试写起保守认为可能送达，短写/关闭不能触发自动重试。
        self.written = true;
        self.writer
            .send(&frame, Instant::now() + CONFIG_WAIT)
            .await
            .map_err(|e| DriverFailure::new(e.to_string(), e.may_have_written()))?;
        let result = self
            .response(id, &mut abort, turn_deadline, true, "session/prompt")
            .await;
        let stopped = *abort.borrow();
        let result = if stopped {
            self.writer
                .send(
                    &adapters::acp_cancel(&self.native).notification(WireProtocol::Acp),
                    Instant::now() + STOP_WAIT,
                )
                .await
                .map_err(|e| DriverFailure::new(e.to_string(), true))?;
            // 取消后继续 drain 原 prompt，不能以本地停止意图伪装已确认取消。
            match result {
                Ok(terminal) => Ok(terminal),
                Err(_) => {
                    self.response(
                        id,
                        &mut abort,
                        Instant::now() + STOP_WAIT,
                        false,
                        "session/prompt",
                    )
                    .await
                }
            }
        } else {
            result
        };
        let terminal = result?;
        let completed = terminal["stopReason"] == "end_turn" && !stopped;
        let cancelled = stopped || terminal["stopReason"] == "cancelled";
        let valid_terminal = adapters::acp_terminal(&terminal)
            .map_err(|_| DriverFailure::new("执行器没有返回可核验的轮次终态", true))?;
        let _ = valid_terminal;
        if completed && !self.had_output && self.tools.is_empty() {
            return Err(DriverFailure::new(
                "执行器未提供可核验的模型输出，不能确认本轮成功",
                true,
            ));
        }
        if self
            .tools
            .values()
            .any(|tool| matches!(tool["status"].as_str(), Some("pending" | "in_progress")))
        {
            return Err(DriverFailure::new(
                "执行器结束时仍有未收敛工具，原输入未自动重试",
                true,
            ));
        }
        if matches!(self.executor.as_str(), "dsh" | "kimi") {
            self.rpc(
                adapters::Dsh::close(&self.native),
                &mut abort,
                STOP_WAIT,
                false,
            )
            .await?;
        }
        self.tree
            .stop()
            .await
            .map_err(|e| DriverFailure::new(e, true))?;
        let _ = tokio::time::timeout(Duration::from_secs(2), self.child.wait()).await;
        if let Some(stderr) = self.stderr.take() {
            let _ = tokio::time::timeout(Duration::from_secs(2), stderr).await;
        }
        Ok(DriverResult {
            completed,
            cancelled,
            quiescent: true,
            native_session: self.native.clone(),
        })
    }
}

fn valid_id(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 4096 && !value.chars().any(char::is_control)
}

impl Drop for PreparedDriver {
    fn drop(&mut self) {
        // Job close 保证仅回收本连接拥有的后代；不按PID查杀外部执行器。
        let _ = self.child.start_kill();
        if let Some(stderr) = self.stderr.take() {
            stderr.abort();
        }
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
        let process = child.raw_handle().ok_or("执行器已退出")?;
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err("无法创建执行器进程监督".into());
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
                return Err("无法监督执行器进程树".into());
            }
            Ok(tree)
        }
    }
    fn resume(&self, child: &Child) -> Result<(), String> {
        if unsafe { NtResumeProcess(child.raw_handle().ok_or("执行器已退出")?) } < 0 {
            return Err("无法启动受监督执行器".into());
        }
        Ok(())
    }
    async fn stop(&mut self) -> Result<(), String> {
        use windows_sys::Win32::System::JobObjects::*;
        if unsafe { TerminateJobObject(self.0, 0) } == 0 {
            return Err("无法确认执行器进程树已退出".into());
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION =
                unsafe { std::mem::zeroed() };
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
                return Err("无法核对执行器后代状态".into());
            }
            if accounting.ActiveProcesses == 0 {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err("执行器后代退出尚未确认".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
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

#[cfg(not(windows))]
struct ProcessTree;
#[cfg(not(windows))]
impl ProcessTree {
    fn attach(_: &Child) -> Result<Self, String> {
        Err("当前执行器进程树仅验证 Windows 平台".into())
    }
    fn resume(&self, _: &Child) -> Result<(), String> {
        Err("平台未验证".into())
    }
    async fn stop(&mut self) -> Result<(), String> {
        Err("平台未验证".into())
    }
}

#[cfg(test)]
#[path = "driver_real_tests.rs"]
pub(crate) mod real_tests;
#[cfg(test)]
#[path = "driver_tests.rs"]
mod tests;
