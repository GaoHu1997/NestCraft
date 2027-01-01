//! Grok ACP 客户端。每个 NestCraft 轮次独占连接与权限请求。
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, sync::Mutex, time::Duration};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Child,
    sync::{oneshot, watch},
};

/// 宿主冻结的父轮身份；CLI 提供的原生 sessionId 不能替代它。
#[derive(Clone, Debug)]
pub struct ApprovalContext {
    pub session_id: String,
    pub turn_id: String,
    pub agent_id: Option<String>,
    pub generation: Option<u64>,
}

impl ApprovalContext {
    fn valid(&self) -> bool {
        [&self.session_id, &self.turn_id]
            .into_iter()
            .all(|value| valid_identity(value))
            && match (&self.agent_id, self.generation) {
                (None, None) => true,
                (Some(agent), Some(generation)) => valid_identity(agent) && generation > 0,
                _ => false,
            }
    }
}

fn valid_identity(value: &str) -> bool {
    !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
}

struct PendingRequest {
    session_id: String,
    abort: watch::Receiver<bool>,
    sender: oneshot::Sender<bool>,
}
static PENDING: Mutex<BTreeMap<String, PendingRequest>> = Mutex::new(BTreeMap::new());
const MAX_FRAME: usize = 2 * 1024 * 1024;
const APPROVAL_LIMIT: usize = 16 * 1024;
const MODEL_WRITE_RETRY_LIMIT: u32 = 4;
const MODEL_WRITE_RETRY_DELAY: Duration = Duration::from_millis(1200);
const MODEL_CATALOG_WAIT: Duration = Duration::from_secs(10);
const MODEL_CONFIRM_WAIT: Duration = Duration::from_secs(3);

/// npm 的启动脚本会优先命中 GROK_HOME/bin。将版本缓存独立于会话配置。
pub fn launch_binary(registered: &str) -> Result<std::path::PathBuf, String> {
    let path = std::path::PathBuf::from(registered);
    #[cfg(windows)]
    if path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"))
    {
        use sha2::{Digest, Sha256};
        use std::os::windows::process::CommandExt;
        let Some(parent) = path.parent() else {
            return Ok(path);
        };
        let package = parent.join("node_modules/@xai-official/grok/package.json");
        if !package.is_file() {
            return Ok(path);
        }
        let metadata: Value = std::fs::read(&package)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .ok_or("无法读取已安装 Grok 的版本")?;
        let version = metadata["version"]
            .as_str()
            .filter(|version| {
                version.as_bytes().first().is_some_and(u8::is_ascii_digit)
                    && version.len() <= 64
                    && version
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
            })
            .ok_or("已安装 Grok 的版本无效")?;
        let source = format!("{:x}", Sha256::digest(package.to_string_lossy().as_bytes()));
        let cache = crate::storage_layout::root()?
            .join("chat/grok-cli-bin")
            .join(source)
            .join(version);
        let binary = cache.join("bin").join(format!("grok-{version}.exe"));
        static BOOTSTRAP: Mutex<()> = Mutex::new(());
        let _guard = BOOTSTRAP.lock().map_err(|_| "Grok 版本缓存不可用")?;
        if !binary.is_file() {
            let output = std::process::Command::new(&path)
                .arg("--version")
                .env("GROK_HOME", &cache)
                .env("GROK_NO_AUTO_UPDATE", "1")
                .creation_flags(0x08000000)
                .output()
                .map_err(|_| "无法启动已安装的 Grok")?;
            let actual = String::from_utf8_lossy(&output.stdout);
            if !output.status.success()
                || actual.split_whitespace().nth(1) != Some(version)
                || !binary.is_file()
            {
                return Err("Grok 软件包与启动版本不一致，请在 SDK 与 CLI 中检查安装。".into());
            }
        }
        return Ok(binary);
    }
    Ok(path)
}

pub fn answer(session_id: &str, id: &str, decision: &str) -> Result<(), String> {
    let allow = match decision {
        "allowOnce" => true,
        "deny" => false,
        _ => return Err("无效的工具审批决定".into()),
    };
    let mut requests = PENDING.lock().map_err(|_| "审批状态不可用")?;
    let request = requests.get(id).ok_or("该审批请求已结束")?;
    if session_id.is_empty() || request.session_id != session_id {
        return Err("该审批不属于当前会话".into());
    }
    let stopped = *request.abort.borrow();
    let request = requests.remove(id).ok_or("该审批请求已结束")?;
    drop(requests);
    if stopped {
        return Err("会话已停止，该审批已失效".into());
    }
    request
        .sender
        .send(allow)
        .map_err(|_| "该审批请求已结束".into())
}

struct Pending<'a> {
    id: String,
    context: &'a ApprovalContext,
    tool_id: &'a str,
    channel: &'a Channel<Value>,
    abort: watch::Receiver<bool>,
    status: &'static str,
}
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = PENDING.lock() {
            pending.remove(&self.id);
        }
        let status = if *self.abort.borrow() && !matches!(self.status, "allowed" | "denied") {
            "cancelled"
        } else {
            self.status
        };
        let _ = self.channel.send(
            json!({"type":"approvalSettled", "requestId":self.id,"status":status,
            "sessionId":self.context.session_id,"turnId":self.context.turn_id,"toolId":self.tool_id,
            "agentId":self.context.agent_id,"generation":self.context.generation}),
        );
    }
}

fn selected(params: &Value, kind: &str) -> Value {
    params["options"]
        .as_array()
        .and_then(|options| {
            options.iter().find_map(|option| {
                (option["kind"].as_str() == Some(kind))
                    .then(|| option["optionId"].as_str())
                    .flatten()
            })
        })
        .map(|option| json!({"outcome":"selected","optionId":option}))
        .unwrap_or_else(|| json!({"outcome":"cancelled"}))
}

async fn decide(
    channel: &Channel<Value>,
    task: Option<&str>,
    params: &Value,
    context: &ApprovalContext,
    abort: &watch::Receiver<bool>,
) -> (Value, Option<&'static str>) {
    decide_with_timeout(
        channel,
        task,
        params,
        context,
        abort,
        Duration::from_secs(300),
    )
    .await
}

async fn decide_with_timeout(
    channel: &Channel<Value>,
    task: Option<&str>,
    params: &Value,
    context: &ApprovalContext,
    abort: &watch::Receiver<bool>,
    timeout: Duration,
) -> (Value, Option<&'static str>) {
    let tool = &params["toolCall"];
    let tool_id = tool["toolCallId"]
        .as_str()
        .or_else(|| tool["id"].as_str())
        .unwrap_or_default();
    let name = tool
        .pointer("/_meta/x.ai~1tool/name")
        .and_then(Value::as_str)
        .or_else(|| tool["kind"].as_str())
        .unwrap_or("工具");
    let title = tool["title"].as_str().unwrap_or(name);
    let input = &tool["rawInput"];
    let raw = serde_json::to_string_pretty(input).unwrap_or_default();
    // 授权前必须能完整审阅参数。疑似凭证不能透过审批事件发送到前端。
    if !context.valid()
        || !valid_identity(tool_id)
        || *abort.borrow()
        || input.is_null()
        || raw.len() > APPROVAL_LIMIT
        || title.len() > APPROVAL_LIMIT
        || super::chat::sanitize_error_detail(raw.trim()).as_deref() != Some(raw.trim())
        || super::chat::sanitize_error_detail(title.trim()).as_deref() != Some(title.trim())
        || selected(params, "allow_once")["outcome"] == "cancelled"
    {
        return (
            selected(params, "reject_once"),
            Some("Grok 无法展示完整的工具审批信息，操作未执行。"),
        );
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (send, receive) = oneshot::channel();
    if PENDING
        .lock()
        .map(|mut requests| {
            requests.insert(
                id.clone(),
                PendingRequest {
                    session_id: context.session_id.clone(),
                    abort: abort.clone(),
                    sender: send,
                },
            )
        })
        .is_err()
    {
        return (
            selected(params, "reject_once"),
            Some("Grok 工具审批状态不可用，操作未执行。"),
        );
    }
    let mut pending = Pending {
        id,
        context,
        tool_id,
        channel,
        abort: abort.clone(),
        status: "unavailable",
    };
    if channel.send(json!({"type":"approvalRequest","requestId":pending.id,"toolName":name,
        "sessionId":context.session_id,"turnId":context.turn_id,"toolId":tool_id,
        "agentId":context.agent_id,"generation":context.generation,
        "inputJson":raw,"risk":"工具操作","toolTitle":title,"agentTask":task,
        "expiresAt":crate::models::now_ms().saturating_add(timeout.as_millis().min(i64::MAX as u128) as i64)})).is_err() {
        pending.status = "channel_error";
        return (selected(params, "reject_once"), Some("Grok 无法显示工具审批，操作未执行。"));
    }
    let mut cancelled = abort.clone();
    tokio::select! {
        biased;
        result = cancelled.wait_for(|stopped| *stopped) => {
            if result.is_ok() {
                pending.status = "cancelled";
                (selected(params,"reject_once"), Some("会话已停止，Grok 工具未执行。"))
            } else {
                (selected(params,"reject_once"), Some("Grok 会话控制通道已失效，操作未执行。"))
            }
        }
        result = tokio::time::timeout(timeout, receive) => match result {
            Ok(Ok(true)) if !*abort.borrow() => { pending.status = "allowed"; (selected(params,"allow_once"), None) }
            Ok(Ok(true)) => { pending.status = "cancelled"; (selected(params,"reject_once"), Some("会话已停止，Grok 工具未执行。")) }
            Ok(Ok(false)) => { pending.status = "denied"; (selected(params,"reject_once"), Some("用户已拒绝 Grok 请求的工具操作。")) }
            Ok(Err(_)) => (selected(params,"reject_once"), Some("Grok 工具审批通道已失效，操作未执行。")),
            Err(_) => { pending.status = "expired"; (selected(params,"reject_once"), Some("Grok 工具审批已过期，操作未执行。")) }
        },
    }
}

async fn write(stdin: &mut tokio::process::ChildStdin, value: Value) -> Result<(), String> {
    let mut line = serde_json::to_vec(&value).map_err(|_| "无法编码 Grok 请求")?;
    line.push(b'\n');
    stdin
        .write_all(&line)
        .await
        .map_err(|_| "无法写入 Grok 请求".into())
}

fn request(id: u64, method: &str, params: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ModelWrite {
    Config(String),
    Session,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Initialize,
    NewSession,
    ModelWrite,
    WaitModelCatalog,
    ConfirmModel,
    Prompt,
}

fn config_options_from(value: &Value) -> Option<Vec<Value>> {
    value
        .get("configOptions")
        .and_then(Value::as_array)
        .or_else(|| {
            value
                .pointer("/models/configOptions")
                .and_then(Value::as_array)
        })
        .map(|options| options.to_vec())
}

fn model_option(options: &[Value]) -> Option<&Value> {
    options
        .iter()
        .find(|option| {
            option["type"].as_str() == Some("select")
                && option["category"].as_str() == Some("model")
        })
        .or_else(|| {
            options.iter().find(|option| {
                option["type"].as_str() == Some("select") && option["id"].as_str() == Some("model")
            })
        })
}

fn model_choice_values(option: &Value) -> Vec<String> {
    let mut values = Vec::new();
    for item in option["options"].as_array().into_iter().flatten() {
        if let Some(value) = item["value"].as_str().filter(|value| !value.is_empty()) {
            values.push(value.to_string());
        }
        for child in item["options"].as_array().into_iter().flatten() {
            if let Some(value) = child["value"].as_str().filter(|value| !value.is_empty()) {
                values.push(value.to_string());
            }
        }
    }
    values
}

fn available_models_from(result: &Value) -> Vec<String> {
    result
        .pointer("/models/availableModels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|model| model["modelId"].as_str().or_else(|| model.as_str()))
        .filter(|model| !model.is_empty())
        .map(str::to_string)
        .collect()
}

fn session_model_from(result: &Value) -> Option<String> {
    result
        .pointer("/models/currentModelId")
        .and_then(Value::as_str)
        .filter(|model| !model.is_empty())
        .map(str::to_string)
}

/// Grok 1.0.100 会在模型目录尚未加载时先返回会话，`configOptions` 可能稍后才更新。
/// 因此配置项存在时总是显式写入，不能把 `currentValue` 当作已生效证据。
fn model_write_for(options: &[Value], available: &[String], requested: &str) -> Option<ModelWrite> {
    if let Some(id) = model_option(options)
        .and_then(|option| option["id"].as_str())
        .filter(|id| !id.is_empty())
    {
        return Some(ModelWrite::Config(id.to_string()));
    }
    available
        .iter()
        .any(|model| model == requested)
        .then_some(ModelWrite::Session)
}

fn model_write_confirmed(
    write: &ModelWrite,
    options: &[Value],
    _session_model: Option<&str>,
    requested: &str,
) -> bool {
    match write {
        ModelWrite::Config(id) => {
            model_option(options)
                .filter(|option| option["id"].as_str() == Some(id.as_str()))
                .and_then(|option| option["currentValue"].as_str())
                == Some(requested)
        }
        // `session/set_model` 的响应按 ACP 契约可以为空，成功响应即视为已生效。
        ModelWrite::Session => true,
    }
}

fn model_failure(
    model: &str,
    options: &[Value],
    available: &[String],
    last_error: Option<&str>,
) -> (String, String) {
    let mut names = model_option(options)
        .map(model_choice_values)
        .unwrap_or_default();
    if names.is_empty() {
        names.extend(available.iter().cloned());
    }
    let mut unique = Vec::new();
    for name in names {
        if !unique.contains(&name) {
            unique.push(name);
        }
    }
    let shown = unique
        .iter()
        .take(5)
        .cloned()
        .collect::<Vec<_>>()
        .join("、");
    let available_text = if unique.len() > 5 {
        format!("{} 等 {} 个模型", shown, unique.len())
    } else if shown.is_empty() {
        "模型目录未返回可用模型".to_string()
    } else {
        shown
    };
    let summary =
        format!("Grok 未能使用所选模型「{model}」，本次未发送消息。可用模型：{available_text}。");
    let detail = match last_error.filter(|error| !error.trim().is_empty()) {
        Some(error) => format!("{summary}\n模型切换错误：{error}"),
        None => summary.clone(),
    };
    (summary, detail)
}

async fn send_model_write(
    stdin: &mut tokio::process::ChildStdin,
    session: &str,
    selection: &ModelWrite,
    model: &str,
) -> Result<(), String> {
    let (method, params) = match selection {
        ModelWrite::Config(config_id) => (
            "session/set_config_option",
            json!({"sessionId":session,"configId":config_id,"value":model}),
        ),
        ModelWrite::Session => (
            "session/set_model",
            json!({"sessionId":session,"modelId":model}),
        ),
    };
    write(stdin, request(3, method, params)).await
}

async fn send_prompt(
    stdin: &mut tokio::process::ChildStdin,
    session: &str,
    prompt: &str,
) -> Result<(), String> {
    write(
        stdin,
        request(
            4,
            "session/prompt",
            json!({"sessionId":session,"prompt":[{"type":"text","text":prompt}]}),
        ),
    )
    .await
}

/// Reuse the ordinary Grok ACP implementation with an explicit MCP and approval scope.
/// This controls host-provided MCP wiring only; it does not disable Grok native tools.
pub(crate) async fn stream_scoped(
    child: &mut Child,
    abort: &mut watch::Receiver<bool>,
    cwd: &Path,
    prompt: &str,
    model_id: &str,
    mcp_servers: &[Value],
    approval: super::external_chat::driver::ApprovalSink,
    deadline: tokio::time::Instant,
    mut frame: impl FnMut(Value) -> Result<(), String>,
) -> Result<bool, String> {
    stream_with_policy(
        child,
        abort,
        cwd,
        prompt,
        model_id,
        mcp_servers,
        approval,
        Some(deadline),
        MAX_FRAME,
        &mut frame,
    )
    .await
}

/// Preserve ordinary chat's channel-based approval events and unbounded turn lifetime.
/// All ACP framing and model confirmation remains in `stream_with_limit`.
pub async fn stream(
    child: &mut Child,
    abort: &mut watch::Receiver<bool>,
    cwd: &Path,
    prompt: &str,
    model_id: &str,
    channel: &Channel<Value>,
    task: Option<&str>,
    approval_context: &ApprovalContext,
    mut frame: impl FnMut(Value) -> Result<(), String>,
) -> Result<bool, String> {
    stream_with_limit(
        child,
        abort,
        cwd,
        prompt,
        model_id,
        channel,
        task,
        approval_context,
        MAX_FRAME,
        &mut frame,
    )
    .await
}

/// 子代理独享的有界协议帧预算，容纳平台支持的内联图片结果。
pub(crate) async fn stream_for_subagent(
    child: &mut Child,
    abort: &mut watch::Receiver<bool>,
    cwd: &Path,
    prompt: &str,
    model_id: &str,
    channel: &Channel<Value>,
    task: Option<&str>,
    approval_context: &ApprovalContext,
    max_frame: usize,
    mut frame: impl FnMut(Value) -> Result<(), String>,
) -> Result<bool, String> {
    stream_with_limit(
        child,
        abort,
        cwd,
        prompt,
        model_id,
        channel,
        task,
        approval_context,
        max_frame,
        &mut frame,
    )
    .await
}

async fn stream_with_limit(
    child: &mut Child,
    abort: &mut watch::Receiver<bool>,
    cwd: &Path,
    prompt: &str,
    model_id: &str,
    channel: &Channel<Value>,
    task: Option<&str>,
    approval_context: &ApprovalContext,
    max_frame: usize,
    mut frame: impl FnMut(Value) -> Result<(), String>,
) -> Result<bool, String> {
    use std::sync::Arc;

    let denial = Arc::new(Mutex::new(None::<String>));
    let denial_sink = denial.clone();
    let approval_channel = channel.clone();
    let approval_task = task.map(str::to_string);
    let approval_context = approval_context.clone();
    let approval_abort = abort.clone();
    let approval: super::external_chat::driver::ApprovalSink = Arc::new(move |params| {
        let channel = approval_channel.clone();
        let task = approval_task.clone();
        let context = approval_context.clone();
        let abort = approval_abort.clone();
        let denial = denial_sink.clone();
        Box::pin(async move {
            let (outcome, reason) =
                decide(&channel, task.as_deref(), &params, &context, &abort).await;
            if let Some(reason) = reason {
                if let Ok(mut denied) = denial.lock() {
                    *denied = Some(reason.into());
                }
            }
            outcome["outcome"] == "selected"
                && outcome["optionId"] == selected(&params, "allow_once")["optionId"]
        })
    });
    let result = stream_with_policy(
        child,
        abort,
        cwd,
        prompt,
        model_id,
        &[],
        approval,
        None,
        max_frame,
        &mut frame,
    )
    .await;
    if matches!(&result, Ok(true)) {
        return result;
    }
    if let Some(reason) = denial.lock().ok().and_then(|reason| reason.clone()) {
        return Err(reason);
    }
    result
}

async fn stream_with_policy(
    child: &mut Child,
    abort: &mut watch::Receiver<bool>,
    cwd: &Path,
    prompt: &str,
    model_id: &str,
    mcp_servers: &[Value],
    approval: super::external_chat::driver::ApprovalSink,
    deadline: Option<tokio::time::Instant>,
    max_frame: usize,
    frame: &mut impl FnMut(Value) -> Result<(), String>,
) -> Result<bool, String> {
    #[cfg(windows)]
    let cwd = {
        let path = cwd.to_string_lossy();
        if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            std::path::PathBuf::from(format!(r"\\{unc}"))
        } else {
            std::path::PathBuf::from(path.strip_prefix(r"\\?\").unwrap_or(&path))
        }
    };
    if *abort.borrow() {
        let _ = child.kill().await;
        return Ok(true);
    }
    if deadline.is_some_and(|deadline| tokio::time::Instant::now() >= deadline) {
        let _ = child.kill().await;
        return Err("timeout：Grok 执行截止时间已到".into());
    }
    let result = {
        let work = async {
            let mut stdin = child.stdin.take().ok_or("Grok 输入管道不可用")?;
            let mut stdout = BufReader::new(child.stdout.take().ok_or("Grok 输出管道不可用")?);
            write(
                &mut stdin,
                request(
                    1,
                    "initialize",
                    json!({"protocolVersion":1,"clientCapabilities":{},
                "clientInfo":{"name":"NestCraft","version":env!("CARGO_PKG_VERSION")}}),
                ),
            )
            .await?;
            let mut session = None::<String>;
            let requested_model = model_id.trim();
            let mut expected = 1;
            let mut phase = Phase::Initialize;
            let mut denied = None;
            let mut line = Vec::new();
            let mut tools = BTreeMap::<String, String>::new();
            let mut options = Vec::<Value>::new();
            let mut available = Vec::<String>::new();
            let mut session_model = None::<String>;
            let mut pending_write = None::<ModelWrite>;
            let mut model_attempts = 0_u32;
            let mut last_model_error = None::<String>;
            let mut retry_at = None::<tokio::time::Instant>;
            let mut catalog_deadline = None::<tokio::time::Instant>;
            let mut confirm_deadline = None::<tokio::time::Instant>;
            let mut startup_deadline = tokio::time::Instant::now() + Duration::from_secs(90);
            'session: loop {
                line.clear();
                let mut bounded = (&mut stdout).take((max_frame + 1) as u64);
                let timeout_at = match phase {
                    Phase::Prompt => None,
                    Phase::WaitModelCatalog => {
                        Some(retry_at.unwrap_or(startup_deadline).min(startup_deadline))
                    }
                    Phase::ConfirmModel => Some(
                        confirm_deadline
                            .unwrap_or(startup_deadline)
                            .min(startup_deadline),
                    ),
                    _ => Some(startup_deadline),
                };
                let read = tokio::select! {
                    result = bounded.read_until(b'\n', &mut line) => result.map_err(|_| "Grok 输出读取中断")?,
                    _ = tokio::time::sleep_until(timeout_at.unwrap_or(startup_deadline)), if timeout_at.is_some() => {
                        match phase {
                            Phase::WaitModelCatalog => {
                                if let Some(write) = model_write_for(&options, &available, requested_model) {
                                    model_attempts += 1;
                                    pending_write = Some(write.clone());
                                    send_model_write(&mut stdin, session.as_deref().unwrap_or_default(), &write, requested_model).await?;
                                    expected = 3;
                                    phase = Phase::ModelWrite;
                                    continue 'session;
                                }
                                if catalog_deadline.is_some_and(|deadline| tokio::time::Instant::now() >= deadline)
                                    || model_attempts >= MODEL_WRITE_RETRY_LIMIT {
                                    let (summary, detail) = model_failure(requested_model, &options, &available, last_model_error.as_deref());
                                    frame(json!({"type":"error","message":detail}))?;
                                    return Err(summary);
                                }
                                retry_at = Some(tokio::time::Instant::now() + Duration::from_millis(300));
                                continue 'session;
                            }
                            Phase::ConfirmModel => {
                                let (summary, detail) = model_failure(requested_model, &options, &available, Some("模型服务未确认所选模型已生效"));
                                frame(json!({"type":"error","message":detail}))?;
                                return Err(summary);
                            }
                            _ => return Err("Grok 会话初始化超时".into()),
                        }
                    }
                };
                if read == 0 {
                    return Err(denied.unwrap_or("Grok 进程退出前未返回本轮结果").into());
                }
                if line.len() > max_frame {
                    return Err("Grok 单条输出超过上限".into());
                }
                let Ok(v) = serde_json::from_slice::<Value>(&line) else {
                    continue;
                };
                let method = v["method"].as_str();
                let id = v.get("id");
                let params = &v["params"];
                if let (Some(method), Some(id)) = (method, id) {
                    if method == "session/request_permission" {
                        let (outcome, reason) = if phase == Phase::Prompt
                            && params["sessionId"].as_str() == session.as_deref()
                        {
                            tokio::select! {
                                // 审批期间进程异常退出时，立即释放旧请求。
                                status = child.wait() => {
                                    let _ = status;
                                    return Err("Grok 等待工具审批时退出，操作未执行。".into());
                                }
                                approved = approval(params.clone()) => {
                                    if approved {
                                        (selected(params, "allow_once"), None)
                                    } else {
                                        (selected(params, "reject_once"), Some("Grok 工具请求未获批准。"))
                                    }
                                },
                            }
                        } else {
                            (json!({"outcome":"cancelled"}), None)
                        };
                        denied = reason.or(denied);
                        write(
                            &mut stdin,
                            json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}}),
                        )
                        .await?;
                    } else {
                        write(&mut stdin,json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Client method not supported"}})).await?;
                    }
                    continue;
                }
                if id.and_then(Value::as_u64) == Some(expected) && method.is_none() {
                    if let Some(error) = v.get("error") {
                        let msg = super::chat::sanitize_error_detail(
                            error["message"].as_str().unwrap_or_default(),
                        );
                        if phase == Phase::ModelWrite {
                            last_model_error = msg.clone();
                            if model_attempts < MODEL_WRITE_RETRY_LIMIT {
                                phase = Phase::WaitModelCatalog;
                                retry_at =
                                    Some(tokio::time::Instant::now() + MODEL_WRITE_RETRY_DELAY);
                                catalog_deadline.get_or_insert_with(|| {
                                    tokio::time::Instant::now() + MODEL_CATALOG_WAIT
                                });
                                continue 'session;
                            }
                            let (summary, detail) = model_failure(
                                requested_model,
                                &options,
                                &available,
                                last_model_error.as_deref(),
                            );
                            frame(json!({"type":"error","message":detail}))?;
                            return Err(summary);
                        }
                        frame(
                            json!({"type":"error","message":msg.unwrap_or_else(|| "Grok 请求失败".into())}),
                        )?;
                        return Err(denied.unwrap_or("Grok 请求失败，已保留本轮输出。").into());
                    }
                    let result = &v["result"];
                    match phase {
                        Phase::Initialize => {
                            if result["protocolVersion"].as_u64() != Some(1) {
                                return Err("Grok 返回了不兼容的会话协议".into());
                            }
                            expected = 2;
                            phase = Phase::NewSession;
                            startup_deadline =
                                tokio::time::Instant::now() + Duration::from_secs(90);
                            write(
                                &mut stdin,
                                request(
                                    2,
                                    "session/new",
                                    json!({"cwd":cwd,"mcpServers":mcp_servers}),
                                ),
                            )
                            .await?;
                        }
                        Phase::NewSession => {
                            let sid = result["sessionId"]
                                .as_str()
                                .filter(|id| !id.is_empty())
                                .ok_or("Grok 未返回会话标识")?;
                            session = Some(sid.into());
                            options = config_options_from(result).unwrap_or_default();
                            available = available_models_from(result);
                            session_model = session_model_from(result);
                            if let Some(option) = model_option(&options) {
                                if let Some(model) = option["currentValue"]
                                    .as_str()
                                    .filter(|model| !model.is_empty())
                                {
                                    session_model = Some(model.to_string());
                                }
                            }
                            if requested_model.is_empty() {
                                send_prompt(&mut stdin, sid, prompt).await?;
                                expected = 4;
                                phase = Phase::Prompt;
                            } else if let Some(write) =
                                model_write_for(&options, &available, requested_model)
                            {
                                model_attempts = 1;
                                pending_write = Some(write.clone());
                                send_model_write(&mut stdin, sid, &write, requested_model).await?;
                                expected = 3;
                                phase = Phase::ModelWrite;
                            } else if session_model.as_deref() == Some(requested_model)
                                && available.iter().any(|model| model == requested_model)
                            {
                                send_prompt(&mut stdin, sid, prompt).await?;
                                expected = 4;
                                phase = Phase::Prompt;
                            } else {
                                catalog_deadline =
                                    Some(tokio::time::Instant::now() + MODEL_CATALOG_WAIT);
                                retry_at =
                                    Some(tokio::time::Instant::now() + Duration::from_millis(300));
                                expected = 0;
                                phase = Phase::WaitModelCatalog;
                            }
                        }
                        Phase::ModelWrite => {
                            options = config_options_from(result).unwrap_or(options.clone());
                            if let Some(model) = session_model_from(result) {
                                session_model = Some(model);
                            }
                            if let Some(option) = model_option(&options) {
                                if let Some(model) = option["currentValue"]
                                    .as_str()
                                    .filter(|model| !model.is_empty())
                                {
                                    session_model = Some(model.to_string());
                                }
                            }
                            let write = pending_write
                                .clone()
                                .or_else(|| model_write_for(&options, &available, requested_model));
                            let confirmed = write.as_ref().is_some_and(|write| {
                                model_write_confirmed(
                                    write,
                                    &options,
                                    session_model.as_deref(),
                                    requested_model,
                                )
                            });
                            if confirmed {
                                let sid = session.as_deref().unwrap_or_default();
                                send_prompt(&mut stdin, sid, prompt).await?;
                                expected = 4;
                                phase = Phase::Prompt;
                            } else {
                                confirm_deadline =
                                    Some(tokio::time::Instant::now() + MODEL_CONFIRM_WAIT);
                                expected = 0;
                                phase = Phase::ConfirmModel;
                            }
                        }
                        Phase::Prompt => {
                            let reason = result["stopReason"].as_str().unwrap_or("unknown");
                            if let Some(reason) = denied {
                                return Err(reason.into());
                            }
                            frame(json!({"type":"end","stopReason":reason,"sessionId":session}))?;
                            return Ok(());
                        }
                        Phase::WaitModelCatalog | Phase::ConfirmModel => {}
                    }
                    continue;
                }
                if !matches!(
                    method,
                    Some("session/update" | "_x.ai/session/update" | "x.ai/session/update")
                ) || params["sessionId"].as_str() != session.as_deref()
                {
                    continue;
                }
                let update = &params["update"];
                if update["sessionUpdate"].as_str() == Some("config_option_update") {
                    if let Some(updated) = config_options_from(update) {
                        options = updated;
                    }
                    if let Some(model) = model_option(&options)
                        .and_then(|option| option["currentValue"].as_str())
                        .filter(|model| !model.is_empty())
                    {
                        session_model = Some(model.to_string());
                    }
                    if phase == Phase::WaitModelCatalog && !requested_model.is_empty() {
                        if let Some(write) = model_write_for(&options, &available, requested_model)
                        {
                            model_attempts += 1;
                            pending_write = Some(write.clone());
                            send_model_write(
                                &mut stdin,
                                session.as_deref().unwrap_or_default(),
                                &write,
                                requested_model,
                            )
                            .await?;
                            expected = 3;
                            phase = Phase::ModelWrite;
                        }
                    } else if phase == Phase::ConfirmModel
                        && model_option(&options).and_then(|option| option["currentValue"].as_str())
                            == Some(requested_model)
                    {
                        send_prompt(&mut stdin, session.as_deref().unwrap_or_default(), prompt)
                            .await?;
                        expected = 4;
                        phase = Phase::Prompt;
                    }
                }
                forward_update(update, &mut tools, frame)?;
            }
        };
        tokio::pin!(work);
        tokio::select! { biased;
            stopped = abort.wait_for(|stopped| *stopped) => match stopped {
                Ok(_) => Ok(true),
                Err(_) => Err("Grok 会话控制通道已失效".into()),
            },
            _ = async {
                if let Some(deadline) = deadline {
                    tokio::time::sleep_until(deadline).await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => Err("timeout：Grok 执行截止时间已到".into()),
            result = &mut work => result.map(|()| false),
        }
    };
    if matches!(&result, Ok(true)) {
        let _ = child.kill().await;
        return result;
    }
    if deadline.is_some_and(|deadline| tokio::time::Instant::now() >= deadline) {
        let _ = child.kill().await;
        return Err("timeout：Grok 执行截止时间已到".into());
    }
    // stdin 的拥有者在上面的返回/取消时已释放，正常结束给 CLI 时间写会话日志。
    enum ChildWaitOutcome {
        Cancelled,
        ControlChannelLost,
        Deadline,
        Finished(bool),
    }
    let child_wait = tokio::select! { biased;
        stopped = abort.wait_for(|stopped| *stopped) => {
            if stopped.is_ok() { ChildWaitOutcome::Cancelled }
            else { ChildWaitOutcome::ControlChannelLost }
        },
        _ = async {
            if let Some(deadline) = deadline {
                tokio::time::sleep_until(deadline).await;
            } else {
                std::future::pending::<()>().await;
            }
        } => ChildWaitOutcome::Deadline,
        status = tokio::time::timeout(Duration::from_secs(2), child.wait()) => {
            ChildWaitOutcome::Finished(status.is_err())
        },
    };
    match child_wait {
        ChildWaitOutcome::Cancelled => {
            let _ = child.kill().await;
            return Ok(true);
        }
        ChildWaitOutcome::ControlChannelLost => {
            let _ = child.kill().await;
            return Err("Grok 会话控制通道已失效".into());
        }
        ChildWaitOutcome::Deadline => {
            let _ = child.kill().await;
            return Err("timeout：Grok 执行截止时间已到".into());
        }
        ChildWaitOutcome::Finished(true) => {
            let _ = child.kill().await;
        }
        ChildWaitOutcome::Finished(false) => {}
    }
    result
}

fn forward_update(
    update: &Value,
    tools: &mut BTreeMap<String, String>,
    frame: &mut impl FnMut(Value) -> Result<(), String>,
) -> Result<(), String> {
    match update["sessionUpdate"].as_str() {
        Some(kind @ ("agent_message_chunk" | "agent_thought_chunk")) => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                frame(
                    json!({"type":if kind == "agent_message_chunk" { "text" } else { "thought" }, "data":text}),
                )?;
            }
        }
        Some("tool_call") => {
            if let Some(id) = update["toolCallId"].as_str() {
                let name = update
                    .pointer("/_meta/x.ai~1tool/name")
                    .and_then(Value::as_str)
                    .or_else(|| update["title"].as_str())
                    .unwrap_or("工具");
                if tools.insert(id.into(), name.into()).is_none() {
                    frame(json!({"type":"tool_call","id":id,"name":name,
                        "rawInput":update.get("rawInput").cloned().unwrap_or(Value::Null)}))?;
                }
            }
        }
        Some("tool_call_update") => {
            if let (Some(id), Some(status @ ("completed" | "failed"))) =
                (update["toolCallId"].as_str(), update["status"].as_str())
            {
                if tools.remove(id).is_some() {
                    let text = update["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|part| part.pointer("/content/text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n");
                    frame(
                        json!({"type":"tool_result","id":id,"isError":status=="failed","data":text,
                        "exitCode":update.pointer("/rawOutput/exit_code")}),
                    )?;
                }
            }
        }
        Some("turn_completed") => {
            if let Some(usage) = update.get("usage").filter(|v| !v.is_null()) {
                frame(json!({"type":"usage","usage":usage}))?;
            }
        }
        _ => {}
    }
    Ok(())
}

pub fn stop_error(frame: &Value) -> Option<&'static str> {
    match frame["stopReason"].as_str() {
        Some("end_turn") => None,
        Some("cancelled" | "canceled" | "permission_cancelled") => {
            Some("Grok 取消了本轮操作，已保留产生的内容。")
        }
        Some("max_turn_requests" | "max_tokens") => {
            Some("Grok 达到本轮执行上限，已保留产生的内容。")
        }
        _ => Some("Grok 未正常完成本轮，已保留产生的内容。"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_option() -> Value {
        json!({
            "id": "model",
            "name": "Model",
            "category": "model",
            "type": "select",
            "currentValue": "diag-local",
            "options": [
                {"value": "diag-local", "name": "diag-local"},
                {"groupId": "remote", "name": "Remote", "options": [
                    {"value": "diag-alt", "name": "diag-alt"}
                ]}
            ]
        })
    }

    #[test]
    fn finds_model_option_and_flattens_grouped_choices() {
        let options = vec![
            json!({"id":"mode","type":"select","category":"mode","currentValue":"ask","options":[]}),
            config_option(),
        ];
        let option = model_option(&options).unwrap();
        assert_eq!(option["id"], "model");
        assert_eq!(model_choice_values(option), vec!["diag-local", "diag-alt"]);
    }

    #[test]
    fn reads_session_model_state() {
        let result = json!({
            "models": {
                "currentModelId": "diag-local",
                "availableModels": [
                    {"modelId": "diag-local", "name": "diag-local"},
                    {"modelId": "diag-alt", "name": "diag-alt"}
                ]
            }
        });
        assert_eq!(session_model_from(&result).as_deref(), Some("diag-local"));
        assert_eq!(
            available_models_from(&result),
            vec!["diag-local", "diag-alt"]
        );
    }

    #[test]
    fn explicit_config_write_wins_even_when_current_value_matches() {
        let option = config_option();
        let write = model_write_for(std::slice::from_ref(&option), &[], "diag-local").unwrap();
        assert_eq!(write, ModelWrite::Config("model".into()));
    }

    #[test]
    fn falls_back_to_set_model_without_config_option() {
        let available = vec!["diag-alt".to_string()];
        assert_eq!(
            model_write_for(&[], &available, "diag-alt"),
            Some(ModelWrite::Session)
        );
        assert_eq!(model_write_for(&[], &available, "missing"), None);
    }

    #[test]
    fn confirm_requires_model_config_value_or_trusted_set_model_response() {
        let options = vec![config_option()];
        assert!(model_write_confirmed(
            &ModelWrite::Config("model".into()),
            &options,
            None,
            "diag-local"
        ));
        assert!(!model_write_confirmed(
            &ModelWrite::Config("model".into()),
            &options,
            None,
            "diag-alt"
        ));
        assert!(model_write_confirmed(
            &ModelWrite::Session,
            &[],
            None,
            "diag-alt"
        ));
        assert!(model_write_confirmed(
            &ModelWrite::Session,
            &[],
            Some("diag-alt"),
            "diag-alt"
        ));
        assert!(model_write_confirmed(
            &ModelWrite::Session,
            &[],
            Some("diag-local"),
            "diag-alt"
        ));
    }

    #[test]
    fn model_requests_use_grok_acp_shapes() {
        let config = request(
            3,
            "session/set_config_option",
            json!({"sessionId":"s1","configId":"model","value":"diag-alt"}),
        );
        assert_eq!(config["method"], "session/set_config_option");
        assert_eq!(config["params"]["value"], "diag-alt");
        let model = request(
            3,
            "session/set_model",
            json!({"sessionId":"s1","modelId":"diag-alt"}),
        );
        assert_eq!(model["method"], "session/set_model");
        assert_eq!(model["params"]["modelId"], "diag-alt");
    }

    #[test]
    fn failure_lists_available_models() {
        let options = vec![config_option()];
        let (summary, detail) = model_failure("tierflow", &options, &[], Some("model_not_found"));
        assert!(summary.contains("tierflow"));
        assert!(summary.contains("diag-local"));
        assert!(detail.contains("model_not_found"));
    }

    fn approval_context() -> ApprovalContext {
        ApprovalContext {
            session_id: "parent-session".into(),
            turn_id: "parent-turn".into(),
            agent_id: Some("agent-fixture".into()),
            generation: Some(2),
        }
    }

    fn permission_params() -> Value {
        json!({
            "toolCall":{"toolCallId":"native-tool", "kind":"execute", "title":"生成随机数",
                "rawInput":{"command":"Get-Random"}, "_meta":{"x.ai/tool":{"name":"run_terminal_command"}}},
            "options":[{"kind":"allow_once","optionId":"allow-1"},{"kind":"reject_once","optionId":"reject-1"}]
        })
    }

    #[tokio::test]
    async fn cr141_native_approval_is_bound_single_use_and_distinguishes_outcomes() {
        use std::sync::Arc;
        use tauri::ipc::InvokeResponseBody;
        for (decision, stop, status) in [
            (Some("allowOnce"), false, "allowed"),
            (Some("deny"), false, "denied"),
            (Some("allowOnce"), true, "cancelled"),
            (None, false, "expired"),
        ] {
            let (stop_tx, abort) = watch::channel(false);
            let events: Arc<Mutex<Vec<Value>>> = Arc::default();
            let captured = events.clone();
            let channel = Channel::new(move |body| {
                if let InvokeResponseBody::Json(raw) = body {
                    let event: Value = serde_json::from_str(&raw).unwrap();
                    if event["type"] == "approvalRequest" {
                        assert_eq!(event["sessionId"], "parent-session");
                        assert_eq!(event["turnId"], "parent-turn");
                        assert_eq!(event["toolId"], "native-tool");
                        assert_eq!(event["agentId"], "agent-fixture");
                        assert_eq!(event["generation"], 2);
                        let id = event["requestId"].as_str().unwrap();
                        assert!(answer("another-session", id, "allowOnce").is_err());
                        assert!(answer("parent-session", id, "allowAlways").is_err());
                        if let Some(decision) = decision {
                            answer("parent-session", id, decision).unwrap();
                        }
                        if stop {
                            stop_tx.send(true).unwrap();
                        }
                    }
                    captured.lock().unwrap().push(event);
                }
                Ok(())
            });
            let context = approval_context();
            let params = permission_params();
            let (outcome, reason) = decide_with_timeout(
                &channel,
                Some("随机数任务"),
                &params,
                &context,
                &abort,
                Duration::from_millis(15),
            )
            .await;
            assert_eq!(
                outcome["optionId"],
                if status == "allowed" {
                    "allow-1"
                } else {
                    "reject-1"
                }
            );
            assert_eq!(reason.is_none(), status == "allowed");
            if status != "denied" {
                assert!(!reason.unwrap_or_default().contains("用户已拒绝"));
            }
            let events = events.lock().unwrap();
            assert_eq!(events.len(), 2);
            assert_eq!(events[1]["status"], status);
            for field in [
                "requestId",
                "sessionId",
                "turnId",
                "toolId",
                "agentId",
                "generation",
            ] {
                assert_eq!(events[0][field], events[1][field]);
            }
            assert!(answer(
                "parent-session",
                events[0]["requestId"].as_str().unwrap(),
                "allowOnce"
            )
            .is_err());
        }
    }

    #[tokio::test]
    async fn cr141_native_approval_requires_reviewable_identity_and_one_time_option() {
        let (_stop, abort) = watch::channel(false);
        let channel = Channel::new(|_| panic!("invalid approval must not be shown"));
        let mut bad_context = approval_context();
        bad_context.turn_id.clear();
        let mut no_tool_id = permission_params();
        no_tool_id["toolCall"]
            .as_object_mut()
            .unwrap()
            .remove("toolCallId");
        let mut no_allow_once = permission_params();
        no_allow_once["options"] = json!([{"kind":"allow_always", "optionId":"all"}]);
        let mut secret_input = permission_params();
        secret_input["toolCall"]["rawInput"] = json!({"authorization":"Bearer fixture-secret"});
        for (context, params) in [
            (bad_context, permission_params()),
            (approval_context(), no_tool_id),
            (approval_context(), no_allow_once),
            (approval_context(), secret_input),
        ] {
            let (outcome, reason) = decide_with_timeout(
                &channel,
                None,
                &params,
                &context,
                &abort,
                Duration::from_millis(1),
            )
            .await;
            assert!(reason.is_some());
            assert_ne!(outcome["optionId"], "all");
            assert_ne!(outcome["optionId"], "allow-1");
        }
    }

    #[tokio::test]
    async fn cr141_native_dropped_request_is_unavailable_and_cannot_be_answered_later() {
        use std::sync::Arc;
        use tauri::ipc::InvokeResponseBody;
        let (_stop, abort) = watch::channel(false);
        let events: Arc<Mutex<Vec<Value>>> = Arc::default();
        let captured = events.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(raw) = body {
                captured
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&raw).unwrap());
            }
            Ok(())
        });
        let context = approval_context();
        let params = permission_params();
        assert!(tokio::time::timeout(
            Duration::from_millis(10),
            decide_with_timeout(
                &channel,
                None,
                &params,
                &context,
                &abort,
                Duration::from_secs(1),
            )
        )
        .await
        .is_err());
        let events = events.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1]["status"], "unavailable");
        assert!(answer(
            "parent-session",
            events[0]["requestId"].as_str().unwrap(),
            "allowOnce"
        )
        .is_err());
    }
}

#[cfg(test)]
#[path = "grok_cr155_tests.rs"]
mod cr155_tests;
