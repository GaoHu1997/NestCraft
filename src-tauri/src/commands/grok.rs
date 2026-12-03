//! Grok ACP 客户端。每个 NestCraft 轮次独占连接与权限请求。
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, sync::Mutex, time::Duration};
use tauri::ipc::Channel;
use tokio::{io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader}, process::Child, sync::{oneshot, watch}};

static PENDING: Mutex<BTreeMap<String, oneshot::Sender<bool>>> = Mutex::new(BTreeMap::new());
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
    if path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("cmd")) {
        use sha2::{Digest, Sha256};
        use std::os::windows::process::CommandExt;
        let Some(parent) = path.parent() else { return Ok(path) };
        let package = parent.join("node_modules/@xai-official/grok/package.json");
        if !package.is_file() { return Ok(path); }
        let metadata: Value = std::fs::read(&package).ok().and_then(|data| serde_json::from_slice(&data).ok())
            .ok_or("无法读取已安装 Grok 的版本")?;
        let version = metadata["version"].as_str().filter(|version| {
            version.as_bytes().first().is_some_and(u8::is_ascii_digit)
                && version.len() <= 64 && version.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
        }).ok_or("已安装 Grok 的版本无效")?;
        let source = format!("{:x}", Sha256::digest(package.to_string_lossy().as_bytes()));
        let cache = crate::storage_layout::root()?.join("chat/grok-cli-bin").join(source).join(version);
        let binary = cache.join("bin").join(format!("grok-{version}.exe"));
        static BOOTSTRAP: Mutex<()> = Mutex::new(());
        let _guard = BOOTSTRAP.lock().map_err(|_| "Grok 版本缓存不可用")?;
        if !binary.is_file() {
            let output = std::process::Command::new(&path).arg("--version")
                .env("GROK_HOME", &cache).env("GROK_NO_AUTO_UPDATE", "1")
                .creation_flags(0x08000000).output().map_err(|_| "无法启动已安装的 Grok")?;
            let actual = String::from_utf8_lossy(&output.stdout);
            if !output.status.success() || actual.split_whitespace().nth(1) != Some(version) || !binary.is_file() {
                return Err("Grok 软件包与启动版本不一致，请在 SDK 与 CLI 中检查安装。".into());
            }
        }
        return Ok(binary);
    }
    Ok(path)
}

pub fn answer(id: &str, decision: &str) -> Result<(), String> {
    let allow = match decision {
        "allowOnce" => true,
        "deny" => false,
        _ => return Err("无效的工具审批决定".into()),
    };
    PENDING.lock().map_err(|_| "审批状态不可用")?.remove(id)
        .ok_or("该审批请求已结束")?.send(allow).map_err(|_| "该审批请求已结束".into())
}

struct Pending<'a> { id: String, channel: &'a Channel<Value>, status: &'static str }
impl Drop for Pending<'_> {
    fn drop(&mut self) {
        if let Ok(mut pending) = PENDING.lock() { pending.remove(&self.id); }
        let _ = self.channel.send(json!({"type":"approvalSettled", "requestId":self.id,"status":self.status}));
    }
}

fn selected(params: &Value, kind: &str) -> Value {
    params["options"].as_array().and_then(|options| options.iter().find_map(|option| {
        (option["kind"].as_str() == Some(kind)).then(|| option["optionId"].as_str()).flatten()
    })).map(|option| json!({"outcome":"selected","optionId":option}))
        .unwrap_or_else(|| json!({"outcome":"cancelled"}))
}

async fn decide(channel: &Channel<Value>, task: Option<&str>, params: &Value) -> (Value, Option<&'static str>) {
    let tool = &params["toolCall"];
    let name = tool.pointer("/_meta/x.ai~1tool/name").and_then(Value::as_str)
        .or_else(|| tool["kind"].as_str()).unwrap_or("工具");
    let title = tool["title"].as_str().unwrap_or(name);
    let input = &tool["rawInput"];
    let raw = serde_json::to_string_pretty(input).unwrap_or_default();
    // 授权前必须能完整审阅参数。疑似凭证不能透过审批事件发送到前端。
    if input.is_null() || raw.len() > APPROVAL_LIMIT || title.len() > APPROVAL_LIMIT
        || super::chat::sanitize_error_detail(raw.trim()).as_deref() != Some(raw.trim())
        || super::chat::sanitize_error_detail(title.trim()).as_deref() != Some(title.trim())
        || selected(params, "allow_once")["outcome"] == "cancelled" {
        return (selected(params, "reject_once"), Some("Grok 无法展示完整的工具审批信息，操作未执行。"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (send, receive) = oneshot::channel();
    if PENDING.lock().map(|mut requests| requests.insert(id.clone(), send)).is_err() {
        return (selected(params, "reject_once"), Some("Grok 工具审批状态不可用，操作未执行。"));
    }
    let mut pending = Pending { id, channel, status: "ended" };
    if channel.send(json!({"type":"approvalRequest","requestId":pending.id,"toolName":name,
        "inputJson":raw,"risk":"工具操作","toolTitle":title,"agentTask":task})).is_err() {
        return (selected(params, "reject_once"), Some("Grok 无法显示工具审批，操作未执行。"));
    }
    match tokio::time::timeout(Duration::from_secs(300), receive).await {
        Ok(Ok(true)) => { pending.status = "allowed"; (selected(params,"allow_once"), None) }
        Ok(Ok(false)) => { pending.status = "denied"; (selected(params,"reject_once"), Some("已拒绝 Grok 请求的工具操作。")) }
        _ => (selected(params,"reject_once"), Some("Grok 工具审批已过期，操作未执行。")),
    }
}

async fn write(stdin: &mut tokio::process::ChildStdin, value: Value) -> Result<(), String> {
    let mut line = serde_json::to_vec(&value).map_err(|_| "无法编码 Grok 请求")?;
    line.push(b'\n');
    stdin.write_all(&line).await.map_err(|_| "无法写入 Grok 请求".into())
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
    value.get("configOptions").and_then(Value::as_array)
        .or_else(|| value.pointer("/models/configOptions").and_then(Value::as_array))
        .map(|options| options.to_vec())
}

fn model_option(options: &[Value]) -> Option<&Value> {
    options.iter()
        .find(|option| option["type"].as_str() == Some("select")
            && option["category"].as_str() == Some("model"))
        .or_else(|| options.iter()
            .find(|option| option["type"].as_str() == Some("select")
                && option["id"].as_str() == Some("model")))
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
    result.pointer("/models/availableModels").and_then(Value::as_array)
        .into_iter().flatten()
        .filter_map(|model| model["modelId"].as_str().or_else(|| model.as_str()))
        .filter(|model| !model.is_empty()).map(str::to_string).collect()
}

fn session_model_from(result: &Value) -> Option<String> {
    result.pointer("/models/currentModelId").and_then(Value::as_str)
        .filter(|model| !model.is_empty()).map(str::to_string)
}

/// Grok 1.0.100 会在模型目录尚未加载时先返回会话，`configOptions` 可能稍后才更新。
/// 因此配置项存在时总是显式写入，不能把 `currentValue` 当作已生效证据。
fn model_write_for(options: &[Value], available: &[String], requested: &str) -> Option<ModelWrite> {
    if let Some(id) = model_option(options).and_then(|option| option["id"].as_str())
        .filter(|id| !id.is_empty()) {
        return Some(ModelWrite::Config(id.to_string()));
    }
    available.iter().any(|model| model == requested).then_some(ModelWrite::Session)
}

fn model_write_confirmed(write: &ModelWrite, options: &[Value], _session_model: Option<&str>, requested: &str) -> bool {
    match write {
        ModelWrite::Config(id) => model_option(options)
            .filter(|option| option["id"].as_str() == Some(id.as_str()))
            .and_then(|option| option["currentValue"].as_str()) == Some(requested),
        // `session/set_model` 的响应按 ACP 契约可以为空，成功响应即视为已生效。
        ModelWrite::Session => true,
    }
}

fn model_failure(model: &str, options: &[Value], available: &[String], last_error: Option<&str>) -> (String, String) {
    let mut names = model_option(options).map(model_choice_values).unwrap_or_default();
    if names.is_empty() {
        names.extend(available.iter().cloned());
    }
    let mut unique = Vec::new();
    for name in names {
        if !unique.contains(&name) {
            unique.push(name);
        }
    }
    let shown = unique.iter().take(5).cloned().collect::<Vec<_>>().join("、");
    let available_text = if unique.len() > 5 {
        format!("{} 等 {} 个模型", shown, unique.len())
    } else if shown.is_empty() {
        "模型目录未返回可用模型".to_string()
    } else {
        shown
    };
    let summary = format!("Grok 未能使用所选模型「{model}」，本次未发送消息。可用模型：{available_text}。");
    let detail = match last_error.filter(|error| !error.trim().is_empty()) {
        Some(error) => format!("{summary}\n模型切换错误：{error}"),
        None => summary.clone(),
    };
    (summary, detail)
}

async fn send_model_write(stdin: &mut tokio::process::ChildStdin, session: &str, selection: &ModelWrite, model: &str) -> Result<(), String> {
    let (method, params) = match selection {
        ModelWrite::Config(config_id) => ("session/set_config_option",
            json!({"sessionId":session,"configId":config_id,"value":model})),
        ModelWrite::Session => ("session/set_model", json!({"sessionId":session,"modelId":model})),
    };
    write(stdin, request(3, method, params)).await
}

async fn send_prompt(stdin: &mut tokio::process::ChildStdin, session: &str, prompt: &str) -> Result<(), String> {
    write(stdin, request(4, "session/prompt",
        json!({"sessionId":session,"prompt":[{"type":"text","text":prompt}]}))).await
}

pub async fn stream(
    child: &mut Child, abort: &mut watch::Receiver<bool>, cwd: &Path, prompt: &str, model_id: &str,
    channel: &Channel<Value>, task: Option<&str>, mut frame: impl FnMut(Value) -> Result<(), String>,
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
    let work = async {
        let mut stdin = child.stdin.take().ok_or("Grok 输入管道不可用")?;
        let mut stdout = BufReader::new(child.stdout.take().ok_or("Grok 输出管道不可用")?);
        write(&mut stdin, request(1,"initialize",json!({"protocolVersion":1,"clientCapabilities":{},
            "clientInfo":{"name":"NestCraft","version":env!("CARGO_PKG_VERSION")}}))).await?;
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
            let mut bounded = (&mut stdout).take((MAX_FRAME + 1) as u64);
            let timeout_at = match phase {
                Phase::Prompt => None,
                Phase::WaitModelCatalog => Some(retry_at.unwrap_or(startup_deadline).min(startup_deadline)),
                Phase::ConfirmModel => Some(confirm_deadline.unwrap_or(startup_deadline).min(startup_deadline)),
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
            if read == 0 { return Err(denied.unwrap_or("Grok 进程退出前未返回本轮结果").into()); }
            if line.len() > MAX_FRAME { return Err("Grok 单条输出超过上限".into()); }
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
            let method = v["method"].as_str();
            let id = v.get("id");
            let params = &v["params"];
            if let (Some(method), Some(id)) = (method, id) {
                if method == "session/request_permission" {
                    let (outcome, reason) = if phase == Phase::Prompt && params["sessionId"].as_str() == session.as_deref() {
                        tokio::select! {
                            // 审批期间进程异常退出时，立即释放旧请求。
                            status = child.wait() => {
                                let _ = status;
                                return Err("Grok 等待工具审批时退出，操作未执行。".into());
                            }
                            decision = decide(channel, task, params) => decision,
                        }
                    } else { (json!({"outcome":"cancelled"}), None) };
                    denied = reason.or(denied);
                    write(&mut stdin,json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}})).await?;
                } else {
                    write(&mut stdin,json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Client method not supported"}})).await?;
                }
                continue;
            }
            if id.and_then(Value::as_u64) == Some(expected) && method.is_none() {
                if let Some(error) = v.get("error") {
                    let msg = super::chat::sanitize_error_detail(error["message"].as_str().unwrap_or_default());
                    if phase == Phase::ModelWrite {
                        last_model_error = msg.clone();
                        if model_attempts < MODEL_WRITE_RETRY_LIMIT {
                            phase = Phase::WaitModelCatalog;
                            retry_at = Some(tokio::time::Instant::now() + MODEL_WRITE_RETRY_DELAY);
                            catalog_deadline.get_or_insert_with(|| tokio::time::Instant::now() + MODEL_CATALOG_WAIT);
                            continue 'session;
                        }
                        let (summary, detail) = model_failure(requested_model, &options, &available, last_model_error.as_deref());
                        frame(json!({"type":"error","message":detail}))?;
                        return Err(summary);
                    }
                    frame(json!({"type":"error","message":msg.unwrap_or_else(|| "Grok 请求失败".into())}))?;
                    return Err(denied.unwrap_or("Grok 请求失败，已保留本轮输出。").into());
                }
                let result = &v["result"];
                match phase {
                    Phase::Initialize => {
                        if result["protocolVersion"].as_u64() != Some(1) { return Err("Grok 返回了不兼容的会话协议".into()); }
                        expected = 2;
                        phase = Phase::NewSession;
                        startup_deadline = tokio::time::Instant::now() + Duration::from_secs(90);
                        write(&mut stdin, request(2,"session/new",json!({"cwd":cwd,"mcpServers":[]}))).await?;
                    }
                    Phase::NewSession => {
                        let sid = result["sessionId"].as_str().filter(|id| !id.is_empty()).ok_or("Grok 未返回会话标识")?;
                        session = Some(sid.into());
                        options = config_options_from(result).unwrap_or_default();
                        available = available_models_from(result);
                        session_model = session_model_from(result);
                        if let Some(option) = model_option(&options) {
                            if let Some(model) = option["currentValue"].as_str().filter(|model| !model.is_empty()) {
                                session_model = Some(model.to_string());
                            }
                        }
                        if requested_model.is_empty() {
                            send_prompt(&mut stdin, sid, prompt).await?;
                            expected = 4;
                            phase = Phase::Prompt;
                        } else if let Some(write) = model_write_for(&options, &available, requested_model) {
                            model_attempts = 1;
                            pending_write = Some(write.clone());
                            send_model_write(&mut stdin, sid, &write, requested_model).await?;
                            expected = 3;
                            phase = Phase::ModelWrite;
                        } else if session_model.as_deref() == Some(requested_model)
                            && available.iter().any(|model| model == requested_model) {
                            send_prompt(&mut stdin, sid, prompt).await?;
                            expected = 4;
                            phase = Phase::Prompt;
                        } else {
                            catalog_deadline = Some(tokio::time::Instant::now() + MODEL_CATALOG_WAIT);
                            retry_at = Some(tokio::time::Instant::now() + Duration::from_millis(300));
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
                            if let Some(model) = option["currentValue"].as_str().filter(|model| !model.is_empty()) {
                                session_model = Some(model.to_string());
                            }
                        }
                        let write = pending_write.clone()
                            .or_else(|| model_write_for(&options, &available, requested_model));
                        let confirmed = write.as_ref().is_some_and(|write| {
                            model_write_confirmed(write, &options, session_model.as_deref(), requested_model)
                        });
                        if confirmed {
                            let sid = session.as_deref().unwrap_or_default();
                            send_prompt(&mut stdin, sid, prompt).await?;
                            expected = 4;
                            phase = Phase::Prompt;
                        } else {
                            confirm_deadline = Some(tokio::time::Instant::now() + MODEL_CONFIRM_WAIT);
                            expected = 0;
                            phase = Phase::ConfirmModel;
                        }
                    }
                    Phase::Prompt => {
                        let reason = result["stopReason"].as_str().unwrap_or("unknown");
                        if let Some(reason) = denied { return Err(reason.into()); }
                        frame(json!({"type":"end","stopReason":reason,"sessionId":session}))?;
                        return Ok(());
                    }
                    Phase::WaitModelCatalog | Phase::ConfirmModel => {}
                }
                continue;
            }
            if !matches!(method, Some("session/update" | "_x.ai/session/update" | "x.ai/session/update")) || params["sessionId"].as_str() != session.as_deref() { continue; }
            let update = &params["update"];
            if update["sessionUpdate"].as_str() == Some("config_option_update") {
                if let Some(updated) = config_options_from(update) {
                    options = updated;
                }
                if let Some(model) = model_option(&options)
                    .and_then(|option| option["currentValue"].as_str()).filter(|model| !model.is_empty()) {
                    session_model = Some(model.to_string());
                }
                if phase == Phase::WaitModelCatalog && !requested_model.is_empty() {
                    if let Some(write) = model_write_for(&options, &available, requested_model) {
                        model_attempts += 1;
                        pending_write = Some(write.clone());
                        send_model_write(&mut stdin, session.as_deref().unwrap_or_default(), &write, requested_model).await?;
                        expected = 3;
                        phase = Phase::ModelWrite;
                    }
                } else if phase == Phase::ConfirmModel
                    && model_option(&options).and_then(|option| option["currentValue"].as_str()) == Some(requested_model) {
                    send_prompt(&mut stdin, session.as_deref().unwrap_or_default(), prompt).await?;
                    expected = 4;
                    phase = Phase::Prompt;
                }
            }
            forward_update(update, &mut tools, &mut frame)?;
        }
    };
    if *abort.borrow() { return Ok(true); }
    let result = tokio::select! { biased;
        _ = abort.changed() => Ok(true),
        result = work => result.map(|()| false),
    };
    // stdin 的拥有者在上面的返回/取消时已释放，正常结束给 CLI 时间写会话日志。
    if *abort.borrow() || tokio::time::timeout(Duration::from_secs(2), child.wait()).await.is_err() {
        let _ = child.kill().await;
    }
    result
}

fn forward_update(update: &Value, tools: &mut BTreeMap<String, String>, frame: &mut impl FnMut(Value) -> Result<(), String>) -> Result<(), String> {
    match update["sessionUpdate"].as_str() {
        Some(kind @ ("agent_message_chunk" | "agent_thought_chunk")) => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                frame(json!({"type":if kind == "agent_message_chunk" { "text" } else { "thought" }, "data":text}))?;
            }
        }
        Some("tool_call") => {
            if let Some(id) = update["toolCallId"].as_str() {
                let name = update.pointer("/_meta/x.ai~1tool/name").and_then(Value::as_str)
                    .or_else(|| update["title"].as_str()).unwrap_or("工具");
                if tools.insert(id.into(), name.into()).is_none() {
                    frame(json!({"type":"tool_call","id":id,"name":name}))?;
                }
            }
        }
        Some("tool_call_update") => {
            if let (Some(id), Some(status @ ("completed" | "failed"))) = (update["toolCallId"].as_str(), update["status"].as_str()) {
                if tools.remove(id).is_some() {
                    let text = update["content"].as_array().into_iter().flatten()
                        .filter_map(|part| part.pointer("/content/text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n");
                    frame(json!({"type":"tool_result","id":id,"isError":status=="failed","data":text,
                        "exitCode":update.pointer("/rawOutput/exit_code")}))?;
                }
            }
        }
        Some("turn_completed") => {
            if let Some(usage) = update.get("usage").filter(|v| !v.is_null()) { frame(json!({"type":"usage","usage":usage}))?; }
        }
        _ => {}
    }
    Ok(())
}

pub fn stop_error(frame: &Value) -> Option<&'static str> {
    match frame["stopReason"].as_str() {
        Some("end_turn") => None,
        Some("cancelled" | "canceled" | "permission_cancelled") => Some("Grok 取消了本轮操作，已保留产生的内容。"),
        Some("max_turn_requests" | "max_tokens") => Some("Grok 达到本轮执行上限，已保留产生的内容。"),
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
        let options = vec![json!({"id":"mode","type":"select","category":"mode","currentValue":"ask","options":[]}), config_option()];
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
        assert_eq!(available_models_from(&result), vec!["diag-local", "diag-alt"]);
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
        assert_eq!(model_write_for(&[], &available, "diag-alt"), Some(ModelWrite::Session));
        assert_eq!(model_write_for(&[], &available, "missing"), None);
    }

    #[test]
    fn confirm_requires_model_config_value_or_trusted_set_model_response() {
        let options = vec![config_option()];
        assert!(model_write_confirmed(&ModelWrite::Config("model".into()), &options, None, "diag-local"));
        assert!(!model_write_confirmed(&ModelWrite::Config("model".into()), &options, None, "diag-alt"));
        assert!(model_write_confirmed(&ModelWrite::Session, &[], None, "diag-alt"));
        assert!(model_write_confirmed(&ModelWrite::Session, &[], Some("diag-alt"), "diag-alt"));
        assert!(model_write_confirmed(&ModelWrite::Session, &[], Some("diag-local"), "diag-alt"));
    }

    #[test]
    fn model_requests_use_grok_acp_shapes() {
        let config = request(3, "session/set_config_option",
            json!({"sessionId":"s1","configId":"model","value":"diag-alt"}));
        assert_eq!(config["method"], "session/set_config_option");
        assert_eq!(config["params"]["value"], "diag-alt");
        let model = request(3, "session/set_model", json!({"sessionId":"s1","modelId":"diag-alt"}));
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
}
