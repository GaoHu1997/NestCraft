//! FEAT-011：普通会话桥接；作为 chat 的子模块只复用已有消息投影和终态持久化。
use super::*;
use crate::commands::{
    executor_capabilities as caps,
    external_chat::{driver, ledger},
    sdk,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::OpenOptions,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::oneshot;

struct PendingApproval {
    session: String,
    abort: watch::Receiver<bool>,
    answer: oneshot::Sender<bool>,
}
static APPROVALS: Mutex<BTreeMap<String, PendingApproval>> = Mutex::new(BTreeMap::new());

pub(super) fn answer(session: &str, request: &str, decision: &str) -> Result<(), String> {
    let allow = match decision {
        "allowOnce" => true,
        "deny" => false,
        _ => return Err("无效工具审批决定".into()),
    };
    let mut pending = APPROVALS.lock().map_err(|_| "工具审批状态不可用")?;
    let current = pending.get(request).ok_or("该审批已结束")?;
    if current.session != session || *current.abort.borrow() {
        return Err("该审批不属于当前有效会话".into());
    }
    pending
        .remove(request)
        .ok_or("该审批已结束")?
        .answer
        .send(allow)
        .map_err(|_| "该审批已结束".into())
}

struct ApprovalGuard {
    request: String,
    session: String,
    turn: String,
    tool: String,
    channel: tauri::ipc::Channel<Value>,
    status: &'static str,
}
impl Drop for ApprovalGuard {
    fn drop(&mut self) {
        if let Ok(mut pending) = APPROVALS.lock() {
            pending.remove(&self.request);
        }
        let _ = self.channel.send(
            json!({"type":"approvalSettled","requestId":self.request,"sessionId":self.session,
            "turnId":self.turn,"toolId":self.tool,"status":self.status}),
        );
    }
}

pub(crate) async fn approve(
    params: Value,
    session: String,
    turn: String,
    channel: tauri::ipc::Channel<Value>,
    abort: watch::Receiver<bool>,
) -> bool {
    let tool = &params["toolCall"];
    let Some(tool_id) = tool["toolCallId"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 4096)
    else {
        return false;
    };
    let Some(input) = tool.get("rawInput").filter(|value| !value.is_null()) else {
        return false;
    };
    let Ok(raw) = serde_json::to_string_pretty(input) else {
        return false;
    };
    let title = tool["title"]
        .as_str()
        .or_else(|| tool["kind"].as_str())
        .unwrap_or("工具操作");
    if *abort.borrow()
        || raw.len() > 16 * 1024
        || title.len() > 4096
        || sanitize_error_detail(raw.trim()).as_deref() != Some(raw.trim())
        || sanitize_error_detail(title.trim()).as_deref() != Some(title.trim())
    {
        return false;
    }
    let request = format!("external-approval-{}", uuid::Uuid::new_v4());
    let (sender, receiver) = oneshot::channel();
    if APPROVALS
        .lock()
        .map(|mut pending| {
            pending.insert(
                request.clone(),
                PendingApproval {
                    session: session.clone(),
                    abort: abort.clone(),
                    answer: sender,
                },
            )
        })
        .is_err()
    {
        return false;
    }
    let mut guard = ApprovalGuard {
        request,
        session,
        turn,
        tool: tool_id.into(),
        channel,
        status: "unavailable",
    };
    if guard
        .channel
        .send(
            json!({"type":"approvalRequest","requestId":guard.request,"sessionId":guard.session,
        "turnId":guard.turn,"toolId":guard.tool,"toolName":title,"toolTitle":title,"inputJson":raw,
        "risk":"工具操作","expiresAt":now_ms()+300_000}),
        )
        .is_err()
    {
        guard.status = "channel_error";
        return false;
    }
    let mut stop_watch = abort.clone();
    tokio::select! {
        biased;
        _ = stop_watch.wait_for(|stopped| *stopped) => { guard.status="cancelled"; false }
        result = tokio::time::timeout(Duration::from_secs(300), receiver) => match result {
            Ok(Ok(true)) if !*abort.borrow() => { guard.status="allowed"; true }
            Ok(Ok(false)) => { guard.status="denied"; false }
            Ok(Ok(true)) => { guard.status="cancelled"; false }
            Err(_) => { guard.status="expired"; false }
            _ => false,
        }
    }
}

struct Output {
    outcome: StreamOutcome,
    tools: BTreeMap<String, Value>,
    completed_tools: BTreeSet<String>,
    context: Value,
}

impl Output {
    fn update(&mut self, value: Value, channel: &tauri::ipc::Channel<Value>) -> Result<(), String> {
        let mut events = Vec::new();
        match value["sessionUpdate"].as_str() {
            Some("agent_message_chunk" | "agent_thought_chunk") => {
                if value.pointer("/content/type").and_then(Value::as_str) != Some("text") {
                    return Err("执行器返回尚未支持的消息内容".into());
                }
                let text = value
                    .pointer("/content/text")
                    .and_then(Value::as_str)
                    .ok_or("执行器正文缺失")?;
                if value["sessionUpdate"] == "agent_thought_chunk" {
                    self.outcome.push_thinking(text);
                    events.push(json!({"type":"thinking","delta":text}));
                } else {
                    self.outcome.push_text(text);
                    events.push(json!({"type":"delta","delta":text}));
                }
            }
            Some("tool_call" | "tool_call_update") => {
                let id = value["toolCallId"]
                    .as_str()
                    .filter(|id| !id.is_empty() && id.len() <= 4096)
                    .ok_or("执行器工具身份无效")?
                    .to_owned();
                let entry = self.tools.entry(id.clone()).or_insert_with(|| json!({}));
                if let (Some(old), Some(new)) = (entry.as_object_mut(), value.as_object()) {
                    for (key, value) in new {
                        old.insert(key.clone(), value.clone());
                    }
                }
                let name = entry["title"]
                    .as_str()
                    .or_else(|| entry["kind"].as_str())
                    .unwrap_or("工具")
                    .to_owned();
                let input = entry
                    .get("rawInput")
                    .map(Value::to_string)
                    .unwrap_or_default();
                if let Some(index) = self
                    .outcome
                    .tool_uses
                    .iter()
                    .position(|(old, _, _)| old == &id)
                {
                    self.outcome.tool_uses[index] = (id.clone(), name.clone(), input.clone());
                    events.push(
                        json!({"type":"toolUpdate","toolId":id,"name":name,"inputJson":input}),
                    );
                } else {
                    self.outcome
                        .push_tool_use(id.clone(), name.clone(), input.clone());
                    events
                        .push(json!({"type":"toolUse","toolId":id,"name":name,"inputJson":input}));
                }
                if matches!(entry["status"].as_str(), Some("completed" | "failed"))
                    && self.completed_tools.insert(id.clone())
                {
                    let text = content_text(entry);
                    let error = entry["status"] == "failed";
                    self.outcome
                        .push_tool_result(id.clone(), text.clone(), error, None);
                    events.push(
                        json!({"type":"toolResult","toolId":id,"content":text,"isError":error}),
                    );
                }
            }
            Some("usage_update") => {
                // ACP used/size 是上下文，cost 为会话累计；不得伪装完整单轮token。
                self.context = value;
            }
            _ => {}
        }
        for event in events {
            channel
                .send(self.outcome.decorate_event(event))
                .map_err(|_| "会话显示通道不可用")?;
        }
        Ok(())
    }
}

fn content_text(value: &Value) -> String {
    let blocks = value["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| {
            block
                .pointer("/content/text")
                .or_else(|| block.get("text"))
                .and_then(Value::as_str)
        })
        .collect::<Vec<_>>()
        .join("\n");
    if !blocks.is_empty() {
        return blocks;
    }
    value["rawOutput"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| value.get("rawOutput").map(Value::to_string))
        .unwrap_or_default()
}

fn profile_lock(root: &Path) -> Result<std::fs::File, String> {
    let root = root.canonicalize().map_err(|_| "执行器会话目录不可用")?;
    let path = root.join(".nestcraft-session-owner.lock");
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000).share_mode(3);
    }
    let file = options.open(&path).map_err(|_| "执行器会话锁不可用")?;
    if !file.metadata().map_err(|_| "执行器会话锁不可用")?.is_file()
        || path.canonicalize().ok().as_ref() != Some(&path)
    {
        return Err("执行器会话锁身份无效".into());
    }
    file.try_lock()
        .map_err(|_| "该原生会话仍由另一应用实例使用，请先停止原会话")?;
    Ok(file)
}

pub(super) async fn send(
    app: tauri::AppHandle,
    payload: SendPayload,
    channel: tauri::ipc::Channel<Value>,
    session: SessionMeta,
    worktree_expected: Option<bool>,
) -> Result<(), String> {
    let cli = session
        .cli_id
        .as_deref()
        .ok_or("会话没有执行器")?
        .to_owned();
    if session.runner != "cli" || session.session_role != "ordinary" || session.feature_id.is_some()
    {
        return Err("该执行器当前仅支持普通会话".into());
    }
    if payload
        .attachments
        .iter()
        .any(|item| item.image_base64.is_some())
    {
        return Err("当前执行器尚未验证图片输入，草稿已保留".into());
    }
    let permission = session
        .permission_mode
        .as_deref()
        .or(payload.permission_id.as_deref())
        .unwrap_or("default")
        .to_owned();
    if session
        .permission_mode
        .as_ref()
        .zip(payload.permission_id.as_ref())
        .is_some_and(|(saved, requested)| saved != requested)
    {
        return Err("会话权限已变化，草稿已保留".into());
    }
    caps::validate_configuration_permission(&cli, Some(&permission))?;
    let (running, abort) = reserve_turn(&session.id)?;
    let locked = chat_session_get(session.id.clone())?;
    if locked.runner != session.runner
        || locked.cli_id != session.cli_id
        || locked.permission_mode != session.permission_mode
        || locked.provider_id != session.provider_id
        || locked.model_id != session.model_id
        || locked.effort != session.effort
    {
        return Err("会话配置已变化，草稿已保留".into());
    }
    let session = locked;
    let turn_id = running.turn_id().to_owned();
    let root = crate::storage_layout::root()?;
    let tools = crate::commands::dispatch::external_config::prepare_platform_tools(
        &app,
        &session.id,
        session.project_id.as_deref(),
        Some(&permission),
        &channel,
        abort.clone(),
        cli == "dsh",
    )?;
    let workspace =
        crate::commands::chat_worktree::prepare(&app, &session, worktree_expected).await?;
    if *abort.borrow() {
        return Err("发送已停止".into());
    }
    let (lease, selection, binding, grant, cwd, turn_mode, compatibility) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("会话数据库不可用")?;
        require_user_session(conn, &session.id)?;
        if cli == "dsh" {
            ledger::ensure_clear(conn, &session.id, None)?;
        }
        caps::ensure_external_chat_release(conn, &cli)?;
        let readiness = sdk::executor_readiness(conn, &cli)?;
        let instance = readiness.instance.ok_or("请先在 SDK 管理安装执行器")?;
        let lease = sdk::lease_external_instance(
            conn,
            &root,
            &cli,
            &instance.instance_id,
            readiness.revision,
        )?;
        let provider = session
            .provider_id
            .as_deref()
            .filter(|value| !value.is_empty())
            .ok_or("请先选择已配置供应商模型，草稿已保留")?;
        let model = session
            .model_id
            .as_deref()
            .filter(|value| !value.is_empty())
            .ok_or("请先选择模型，草稿已保留")?;
        let selection = caps::resolve_provider_selection(
            conn,
            &cli,
            provider,
            model,
            session.effort.as_deref(),
        )?;
        let grant = crate::commands::chat_binding::grant_revision_snapshot(
            conn,
            session.project_id.as_deref(),
        )?;
        let binding = crate::commands::chat_binding::load_binding(conn, &session.id)?;
        let cwd: PathBuf = match (workspace.as_ref(), session.project_id.as_deref()) {
            (Some(binding), _) => binding.cwd().to_path_buf(),
            (None, Some(project)) => conn
                .query_row(
                    "SELECT rootUri FROM project WHERE id=?1",
                    [project],
                    |row| row.get::<_, String>(0),
                )
                .map(PathBuf::from)
                .map_err(|_| "会话项目不存在")?,
            (None, None) => {
                let path = root.join("chat/external-workspaces").join(&session.id);
                std::fs::create_dir_all(&path).map_err(|_| "会话工作目录不可用")?;
                path
            }
        };
        let cwd = cwd.canonicalize().map_err(|_| "会话工作目录不可访问")?;
        if !cwd.is_dir() {
            return Err("会话工作目录无效".into());
        }
        let compatibility = external_compatibility(
            &cli,
            &lease.instance,
            &selection.configuration_fingerprint,
            &cwd,
            &tools.fingerprint,
        );
        let decision = crate::commands::chat_binding::resolve_binding(
            &binding,
            &cli,
            &compatibility,
            grant,
            session.message_count > 0,
            false,
        );
        let mode = match decision {
            crate::commands::chat_binding::BindingDecision::Send { mode, .. } => mode,
            crate::commands::chat_binding::BindingDecision::FreshPending { reason } => {
                return Err(format!(
                    "BINDING_FRESH_REQUIRED|{reason}|{}|{}",
                    binding.binding_revision,
                    crate::commands::chat_binding::reason_text(reason)
                ))
            }
            crate::commands::chat_binding::BindingDecision::Blocked { reason } => {
                return Err(format!(
                    "BINDING_BLOCKED|{reason}|{}|{}",
                    binding.binding_revision,
                    crate::commands::chat_binding::reason_text(reason)
                ))
            }
        };
        (lease, selection, binding, grant, cwd, mode, compatibility)
    };
    let config = crate::commands::dispatch::external_config::prepare_provider_with_tools(
        &selection,
        &root,
        &session.id,
        Some(&permission),
        Some(&app),
        &tools.allowed_patterns,
    )?;
    let owner = profile_lock(&config.profile_dir)?;
    let prompt = build_prompt(
        &app,
        &payload,
        session.project_id.as_deref(),
        workspace.as_ref(),
    )?;
    let mut args = lease.args_prefix.clone();
    args.extend(config.args.clone());
    let out = Arc::new(Mutex::new(Output {
        outcome: StreamOutcome {
            persistence_key: Some((turn_id.clone(), now_ms())),
            ..Default::default()
        },
        tools: BTreeMap::new(),
        completed_tools: BTreeSet::new(),
        context: Value::Null,
    }));
    let event_output = out.clone();
    let event_channel = channel.clone();
    let events: driver::EventSink = Arc::new(move |event| {
        event_output
            .lock()
            .map_err(|_| "执行器输出状态不可用".to_owned())?
            .update(event, &event_channel)
    });
    let approval_session = session.id.clone();
    let approval_turn = turn_id.clone();
    let approval_channel = channel.clone();
    let approval_abort = abort.clone();
    let approvals: driver::ApprovalSink = Arc::new(move |params| {
        Box::pin(approve(
            params,
            approval_session.clone(),
            approval_turn.clone(),
            approval_channel.clone(),
            approval_abort.clone(),
        ))
    });
    let spec = driver::DriverSpec {
        executor_id: cli.clone(),
        program: lease.program.clone(),
        args,
        cwd,
        env: config.env.clone(),
        strip_prefixes: config.strip_prefixes.clone(),
        exact_model: config.expected_model.clone(),
        effort: config.expected_effort.clone(),
        mode: config.expected_mode.clone(),
        mcp_servers: tools.mcp_servers.clone(),
    };
    let mut driver = driver::PreparedDriver::prepare(
        spec,
        binding.thread_ref.as_deref(),
        abort.clone(),
        events,
        approvals,
    )
    .await
    .map_err(|error| error.message)?;
    let native = driver.native_session().to_owned();
    let native_revision = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("会话数据库不可用")?;
        let current = caps::resolve_provider_selection(
            conn,
            &cli,
            &selection.provider_id,
            &selection.model_id,
            session.effort.as_deref(),
        )?;
        if current.configuration_fingerprint != selection.configuration_fingerprint
            || *abort.borrow()
        {
            return Err("会话配置已变化或已停止，草稿已保留".into());
        }
        register_native(
            conn,
            &session.id,
            &cli,
            &native,
            &compatibility,
            grant,
            binding.binding_revision,
            binding.thread_ref.as_deref(),
        )?
    };
    let message = new_id("msg");
    let attempt = new_id("attempt");
    let accepted_at = now_ms();
    let refs_json = serde_json::to_string(&payload.refs).ok();
    let attachment_meta = (!payload.attachments.is_empty())
        .then(|| json!({"attachments":payload.attachments}).to_string());
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("会话数据库不可用")?;
        if cli == "dsh" {
            let native_binding = ledger::NativeBinding::from_directory(
                &config.profile_dir,
                &native,
                &compatibility,
                native_revision,
                grant,
            )?;
            let ledger_turn = ledger::Turn {
                turn_id: &turn_id,
                session_id: &session.id,
                attempt_id: &attempt,
                generation: 1,
                instance_id: &lease.instance.instance_id,
                binding: &native_binding,
            };
            ledger::ensure_clear(conn, &session.id, Some(native_binding.fingerprint()))?;
            let permit = ledger::prepare(
                conn,
                &ledger_turn,
                ledger::UserMessage {
                    id: &message,
                    content: &payload.content,
                    meta_json: attachment_meta.as_deref(),
                    refs_json: refs_json.as_deref(),
                    git_context_json: None,
                    created_at: accepted_at,
                },
            )?;
            permit.write_once(|_| ());
        } else {
            conn.execute("INSERT INTO message(id,sessionId,role,content,metaJson,refsJson,createdAt) VALUES(?1,?2,'user',?3,?4,?5,?6)",
                rusqlite::params![message, session.id, payload.content, attachment_meta, refs_json, accepted_at]).map_err(|_| "输入无法保存，草稿已保留")?;
        }
    }
    channel
        .send(json!({"type":"turnAccepted","userMessageId":message}))
        .map_err(|_| "会话显示通道不可用")?;
    channel
        .send(json!({"type":"turnStarted","turnId":turn_id,"startedAt":accepted_at}))
        .map_err(|_| "会话显示通道不可用")?;
    tokio::spawn(async move {
        let _running = running;
        let _lease = lease;
        let _owner = owner;
        let _config = config;
        let started = std::time::Instant::now();
        tools.activate();
        let result = driver.prompt(&prompt, abort.clone()).await;
        drop(driver);
        tools.finish().await;
        let elapsed = started.elapsed().as_millis().min(u64::MAX as u128) as u64;
        let mut output = out.lock().unwrap_or_else(|error| error.into_inner());
        output.outcome.emitted_ref = Some(native.clone());
        output.outcome.requested_resume = binding.thread_ref.clone();
        match &result {
            Ok(result) => {
                output.outcome.aborted = result.cancelled;
                output.outcome.is_error = !result.completed && !result.cancelled;
                output.outcome.protocol_completed = result.completed;
            }
            Err(error) => {
                output.outcome.is_error = true;
                output.outcome.aborted = *abort.borrow();
                output.outcome.terminal_error = Some(error.message.clone());
            }
        }
        output.outcome.confirm_final();
        output.outcome.set_work_timing(&message, &turn_id, elapsed);
        let final_message = output
            .outcome
            .final_message
            .map(|(index, _)| output.outcome.message_id(index));
        let envelope = json!({"schemaVersion":1,"instanceId":_lease.instance.instance_id,"turnId":turn_id,"attemptId":attempt,"generation":1,"phase":"live","usage":{"scope":"context","snapshot":output.context,"turnCoverage":"unknown"}});
        let persisted = settle(
            &session,
            &cli,
            &turn_id,
            turn_mode,
            &native,
            &compatibility,
            native_revision,
            grant,
            &attempt,
            &_lease.instance.instance_id,
            &_config.profile_dir,
            &output.outcome,
            &result,
            &envelope,
        );
        drop(output);
        match persisted {
            Ok(mut done) => {
                done["workDurationMs"] = json!(elapsed);
                done["finalMessageId"] = json!(final_message);
                done["nativeResumed"] = json!(binding.thread_ref.is_some());
                if result.as_ref().is_ok_and(|value| value.completed) {
                    set_session_unread(&session.id, "success");
                } else if !*abort.borrow() {
                    set_session_unread(&session.id, "failed");
                }
                if let Err(failure) = &result {
                    let mut event = error_payload(&turn_id, &failure.message, true);
                    event["workDurationMs"] = json!(elapsed);
                    event["blocked"] = done["blocked"].clone();
                    event["reasonCode"] = done["reasonCode"].clone();
                    let _ = channel.send(event);
                } else if result
                    .as_ref()
                    .is_ok_and(|value| !value.completed && !value.cancelled)
                {
                    let _ = channel.send(error_payload(&turn_id, "执行器未成功完成本轮输入", true));
                } else {
                    let _ = channel.send(done);
                }
            }
            Err(error) => {
                let _ = channel.send(error_payload(&turn_id, &error, false));
            }
        }
    });
    Ok(())
}

fn external_compatibility(
    cli: &str,
    instance: &sdk::ExecutorInstance,
    config: &str,
    cwd: &Path,
    tools: &str,
) -> String {
    use sha2::{Digest, Sha256};
    let identity = json!([
        cli,
        "acp-driver-v1",
        instance.instance_id,
        instance.entry_hash,
        instance.version,
        instance.configuration_scope,
        config,
        cwd,
        tools
    ]);
    format!(
        "external-v1-{:x}",
        Sha256::digest(identity.to_string().as_bytes())
    )
}

fn register_native(
    conn: &rusqlite::Connection,
    session: &str,
    cli: &str,
    native: &str,
    compatibility: &str,
    grant: i64,
    revision: i64,
    requested: Option<&str>,
) -> Result<i64, String> {
    if requested.is_some_and(|reference| reference != native) {
        return Err("执行器恢复身份不一致，草稿已保留".into());
    }
    let changed=conn.execute("UPDATE session SET nativeThreadRef=?2,nativeCompatibilityKey=?3,nativeGrantRevision=?4,nativeBindingRevision=nativeBindingRevision+1 WHERE id=?1 AND sessionRole='ordinary' AND runner='cli' AND cliId=?5 AND nativeBindingRevision=?6 AND ((?7 IS NULL AND nativeThreadRef IS NULL) OR nativeThreadRef=?7)",
        rusqlite::params![session,native,compatibility,grant,cli,revision,requested]).map_err(|_|"无法保存原生会话身份")?;
    if changed != 1 {
        return Err("原生会话绑定已变化，草稿已保留".into());
    }
    Ok(revision + 1)
}

#[allow(clippy::too_many_arguments)]
fn settle(
    session: &SessionMeta,
    cli: &str,
    turn: &str,
    mode: &str,
    native: &str,
    compat: &str,
    revision: i64,
    grant: i64,
    attempt: &str,
    instance: &str,
    profile: &Path,
    out: &StreamOutcome,
    result: &Result<driver::DriverResult, driver::DriverFailure>,
    envelope: &Value,
) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("会话数据库不可用")?;
    let completed = result
        .as_ref()
        .is_ok_and(|value| value.completed && value.quiescent);
    let stopped = result
        .as_ref()
        .is_ok_and(|value| value.cancelled && value.quiescent);
    let persist = |tx: &rusqlite::Transaction<'_>| -> Result<(), String> {
        insert_assistant_messages(tx, &session.id, out).map_err(|_| "执行器回复无法保存")?;
        if !completed && !stopped {
            let message = result
                .as_ref()
                .err()
                .map(|error| error.message.as_str())
                .unwrap_or("执行器未成功完成本轮输入");
            tx.execute("INSERT INTO message(id,sessionId,role,content,metaJson,createdAt) VALUES(?1,?2,'system',?3,?4,?5) ON CONFLICT(id) DO NOTHING",
                rusqlite::params![format!("msg-{turn}-failure"),session.id,message,json!({"kind":"turnFailure","isError":true,"turnId":turn,"executorEventV1":envelope}).to_string(),now_ms()]).map_err(|_|"执行器失败状态无法保存")?;
        }
        // 仅更新本轮负责键，保留已有/未来 metadata。
        let pattern = format!("msg-{turn}-%");
        let mut statement = tx
            .prepare("SELECT id,metaJson FROM message WHERE sessionId=?1 AND id LIKE ?2")
            .map_err(|_| "消息元数据不可读取")?;
        let rows = statement
            .query_map(rusqlite::params![session.id, pattern], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(|_| "消息元数据不可读取")?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "消息元数据不可读取")?;
        drop(statement);
        for (id, metadata) in rows {
            let mut metadata = metadata
                .map(|raw| serde_json::from_str::<Value>(&raw))
                .transpose()
                .map_err(|_| "消息元数据格式无效")?
                .unwrap_or_else(|| json!({}));
            metadata
                .as_object_mut()
                .ok_or("消息元数据格式无效")?
                .insert("executorEventV1".into(), envelope.clone());
            tx.execute(
                "UPDATE message SET metaJson=?2 WHERE id=?1 AND sessionId=?3",
                rusqlite::params![id, metadata.to_string(), session.id],
            )
            .map_err(|_| "消息元数据无法保存")?;
        }
        let reason = if stopped {
            "STOPPED"
        } else if completed {
            ""
        } else {
            "STREAM_FAILED"
        };
        record_turn_row_tx(
            tx,
            &session.id,
            turn,
            mode,
            if completed { "confirmed" } else { "archived" },
            revision,
            grant,
            reason,
        )?;
        let changed=tx.execute("UPDATE session SET nativeConfirmedTurnId=CASE WHEN ?7 THEN ?2 ELSE nativeConfirmedTurnId END,updatedAt=?3 WHERE id=?1 AND nativeBindingRevision=?4 AND nativeThreadRef=?5 AND nativeGrantRevision=?6",
            rusqlite::params![session.id,turn,now_ms(),revision,native,grant,completed]).map_err(|_|"原生会话结算失败")?;
        if changed != 1 {
            return Err("原生会话修订已变化，结算未覆盖新绑定".into());
        }
        Ok(())
    };
    if cli == "dsh" {
        let binding =
            ledger::NativeBinding::from_directory(profile, native, compat, revision, grant)?;
        let ledger_turn = ledger::Turn {
            turn_id: turn,
            session_id: &session.id,
            attempt_id: attempt,
            generation: 1,
            instance_id: instance,
            binding: &binding,
        };
        if completed {
            let proof = ledger::VerifiedResolution::from_adapter(
                &ledger_turn,
                ledger::ResolutionKind::InputExecuted,
                None,
                true,
            )?;
            ledger::settle(conn, proof, now_ms(), persist)?;
        } else {
            // RPC错误/断线/取消均可能留下已入队输入；close成功也不解除提交不确定保护。
            ledger::observe(
                conn,
                &ledger_turn,
                ledger::Observation::DeliveryUncertain,
                now_ms(),
            )?;
            if stopped {
                ledger::observe(
                    conn,
                    &ledger_turn,
                    ledger::Observation::StopRequested,
                    now_ms(),
                )?;
                ledger::observe(
                    conn,
                    &ledger_turn,
                    ledger::Observation::CloseConfirmed,
                    now_ms(),
                )?;
            }
            let tx = rusqlite::Transaction::new_unchecked(
                conn,
                rusqlite::TransactionBehavior::Immediate,
            )
            .map_err(|_| "会话结算不可用")?;
            persist(&tx)?;
            tx.commit().map_err(|_| "会话结算无法保存")?;
        }
    } else {
        let tx =
            rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
                .map_err(|_| "会话结算不可用")?;
        persist(&tx)?;
        tx.commit().map_err(|_| "会话结算无法保存")?;
    }
    let blocked = cli == "dsh" && !completed;
    Ok(
        json!({"type":"done","turnId":turn,"nativeResumed":false,"freshContext":mode=="fresh","blocked":blocked,
        "reasonCode":if blocked {Some("DSH_SUBMISSION_UNRESOLVED")}else if stopped {Some("STOPPED")}else if !completed {Some("STREAM_FAILED")}else{None},
        "error":result.as_ref().err().map(|error|error.message.as_str()),"refFingerprint":crate::commands::chat_binding::fingerprint_ref(native)}),
    )
}
