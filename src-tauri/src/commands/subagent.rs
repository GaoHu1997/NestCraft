//! CR-115：平台主代理派发 CLI 子智能体。
//!
//! 边界（用户 2026-11-30 明确）：
//! - 只创建 CLI 子智能体（claude / codex / grok）；平台 runtime 不执行任务、不递归派发；
//! - 不传会话上下文、引用、知识授权或历史消息；任务必须自包含；
//! - 不进入受管执行账本，不写 `message` 表；子代理记录随前端运行态存活。
//!
//! 事件沿用 CR-062 的 `subagent` 通道：running → 过程 → done / failed / stopped。

use crate::commands::ai_tools::ToolContext;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::process::Child;
use tokio::sync::watch;

const DEFAULT_TIMEOUT_SECS: u64 = 300;
const MIN_TIMEOUT_SECS: u64 = 30;
const MAX_TIMEOUT_SECS: u64 = 1800;
const MAX_TASK_CHARS: usize = 16_000;
const MAX_OUTPUT_CHARS: usize = 20_000;
const MAX_RESULT_CHARS: usize = 8_000;
const MAX_EVENT_CHARS: usize = 800;
const MAX_LINE_BYTES: usize = 256 * 1024;

/// 一次 CLI 子代理执行的结果；`status` 直接使用前端已登记的 `running`/`done`/`failed`/`stopped` 词表。
pub struct CliSubagentOutcome {
    pub agent_id: String,
    pub cli: String,
    pub status: &'static str,
    pub duration_ms: u64,
    pub tokens: Option<i64>,
    pub output: String,
    /// CLI 原生会话引用（claude session_id / codex thread_id），用于 `send_message` 续接。
    pub resume_ref: Option<String>,
}

impl CliSubagentOutcome {
    /// 回填给平台主代理的工具结果；截断长输出，不含 stderr 与凭证。
    pub fn to_tool_text(&self) -> String {
        json!({
            "agentId": self.agent_id,
            "cli": self.cli,
            "status": self.status,
            "durationMs": self.duration_ms,
            "tokens": self.tokens,
            "output": self.output.chars().take(MAX_RESULT_CHARS).collect::<String>(),
        })
        .to_string()
    }
}

#[derive(Debug)]
struct Params {
    cli: String,
    task: String,
    model: String,
    permission: String,
    timeout: Duration,
}

/// 参数校验全部在启动进程之前完成；未知 CLI、空任务、非法权限档直接拒绝。
fn parse_params(args: &Value) -> Result<Params, String> {
    let object = args.as_object().ok_or("subagent 参数必须是对象")?;
    for key in ["cli", "task", "model", "permission"] {
        if object.get(key).is_some_and(|value| !value.is_string()) {
            return Err(format!("{key} 必须是字符串"));
        }
    }
    if object
        .get("timeoutSec")
        .is_some_and(|value| value.as_u64().is_none())
    {
        return Err("timeoutSec 必须是非负整数".into());
    }
    if let Some(key) = object
        .keys()
        .find(|key| !["cli", "task", "model", "permission", "timeoutSec"].contains(&key.as_str()))
    {
        return Err(format!(
            "subagent 不接受参数 {key}；工作目录、环境和可执行路径由宿主决定"
        ));
    }
    let cli = args
        .get("cli")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if !matches!(cli.as_str(), "claude" | "codex" | "grok") {
        return Err(format!(
            "cli 必须是 claude / codex / grok 之一（收到「{cli}」）"
        ));
    }
    let task = args
        .get("task")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if task.is_empty() {
        return Err("task 不能为空：子代理看不到本会话上下文，请写自包含的任务说明".into());
    }
    if task.chars().count() > MAX_TASK_CHARS {
        return Err(format!(
            "task 超过 {MAX_TASK_CHARS} 字符上限，请拆小任务后再派发"
        ));
    }
    let model = args
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let permission = args
        .get("permission")
        .and_then(Value::as_str)
        .unwrap_or("agent")
        .trim()
        .to_string();
    crate::commands::chat::validate_permission(&cli, Some(permission.as_str()))
        .map_err(|e| format!("permission 不受该 CLI 支持：{e}"))?;
    let timeout_secs = args
        .get("timeoutSec")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
    Ok(Params {
        cli,
        task,
        model,
        permission,
        timeout: Duration::from_secs(timeout_secs),
    })
}

/// 子代理只能使用本机已安装并启用的 CLI；缺失时明确报错，不静默换 CLI。
fn ensure_cli_installed(cli: &str) -> Result<(), String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let state: Option<String> = conn
        .query_row(
            "SELECT installState FROM cli_sdk WHERE id=?1 AND enabled=1",
            [cli],
            |r| r.get(0),
        )
        .ok();
    if state.as_deref() != Some("installed") {
        return Err(format!(
            "CLI「{cli}」未安装或未启用；请先在 设置 → SDK 管理 中安装并启用"
        ));
    }
    Ok(())
}

/// 子代理的工作目录固定为会话所属项目根：不接受模型指定 cwd，也不回落到应用目录。
fn project_root(ctx: &ToolContext) -> Result<PathBuf, String> {
    let project_id = ctx
        .project_id
        .as_deref()
        .ok_or("子代理需要会话绑定项目目录；当前会话未绑定项目")?;
    let root: String = {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        conn.query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [project_id],
            |r| r.get(0),
        )
        .map_err(|_| "会话所属项目不存在".to_string())?
    };
    let canonical = std::fs::canonicalize(&root).map_err(|_| "项目根目录不可访问".to_string())?;
    if !canonical.is_dir() {
        return Err("项目根不是目录".into());
    }
    Ok(canonical)
}

#[derive(Clone)]
struct ModelSelection {
    provider_id: String,
    model: String,
    effort: String,
}

/// 按已保存的 CLI 模型路由产生至多两个选项：命中任务槽、对应兜底。
fn platform_selections(
    ctx: &ToolContext,
    session_id: &str,
    params: &Params,
) -> Result<Vec<ModelSelection>, String> {
    if ctx.session_id.as_deref() != Some(session_id) {
        return Err("子代理会话身份与工具上下文不一致".into());
    }
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let (provider, model, effort, project): (Option<String>, Option<String>, Option<String>, Option<String>) = conn.query_row(
        "SELECT providerId, modelId, effort, projectId FROM session WHERE id=?1 AND runner='platform'", [session_id],
        |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
    ).map_err(|_|"子代理所属平台会话不存在".to_string())?;
    if project != ctx.project_id {
        return Err("子代理项目与平台会话不一致".into());
    }
    let parent_provider = provider.unwrap_or_default();
    let effort = effort.unwrap_or_default();
    let select = |value: String, effort: String, routed: bool| -> Result<ModelSelection, String> {
        let mut key = value
            .split_once('/')
            .filter(|(prefix, _)| !prefix.is_empty());
        if let Some((prefix, _)) = key {
            // 设置保存 providerId/modelId；显式模型 ID 可能本身带 /，只识别已有供应商前缀。
            if !routed && prefix != crate::commands::model_routing::ROUTE_PROVIDER_ID
                && !conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM provider WHERE id=?1)",
                        [prefix],
                        |row| row.get::<_, bool>(0),
                    )
                    .map_err(|e| e.to_string())?
            {
                key = None;
            }
        }
        let (provider_id, model) = match key {
            Some((p, m)) => (p.to_string(), m.to_string()),
            None => (parent_provider.clone(), value),
        };
        Ok(ModelSelection {
            provider_id,
            model,
            effort,
        })
    };
    if !params.model.is_empty() {
        return Ok(vec![select(params.model.clone(), effort, false)?]);
    }
    let (slot, fallback) =
        crate::commands::chat::subagent_cli_models(conn, &params.cli, &params.task, &effort);
    let mut candidates = Vec::with_capacity(2);
    if let Some((model, effort)) = slot {
        candidates.push(select(model, effort, true)?);
    }
    if let Some((model, effort)) = fallback {
        candidates.push(select(model, effort, true)?);
    } else {
        candidates.push(ModelSelection {
            provider_id: parent_provider,
            model: model.unwrap_or_default(),
            effort,
        });
    }
    Ok(candidates)
}

fn prepare_model(
    ctx: &ToolContext,
    session_id: &str,
    agent_id: &str,
    params: &Params,
    app: Option<&tauri::AppHandle>,
) -> Result<(ModelSelection, crate::commands::dispatch::DispatchConfig), String> {
    let mut reasons = Vec::new();
    for selection in platform_selections(ctx, session_id, params)? {
        if selection.provider_id.trim().is_empty() || selection.model.trim().is_empty() {
            reasons.push("未配置可用的 CLI 模型，主会话也未绑定供应商或模型".into());
            continue;
        }
        match crate::commands::dispatch::resolve_provider_config(
            &params.cli,
            agent_id,
            &selection.provider_id,
            &selection.model,
            &selection.effort,
            &ctx.data_dir,
            app,
        ) {
            Ok(dispatch) => return Ok((selection, dispatch)),
            Err(error) => reasons.push(error),
        }
    }
    reasons.dedup();
    Err(format!(
        "{} 的平台模型不可用：{}；请检查「SDK 与 CLI」中的模型配置",
        params.cli,
        reasons.join("；")
    ))
}

#[cfg(windows)]
struct AgentProcessJob(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for AgentProcessJob {}
#[cfg(windows)]
impl AgentProcessJob {
    fn assign(child: &Child) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let process = child.raw_handle().ok_or("子代理进程已退出")?;
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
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
                let error = std::io::Error::last_os_error();
                windows_sys::Win32::Foundation::CloseHandle(handle);
                return Err(error.to_string());
            }
            Ok(Self(handle))
        }
    }

    fn terminate(&self) {
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
        }
    }
}
#[cfg(windows)]
impl Drop for AgentProcessJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

fn task_summary(task: &str) -> String {
    let first = task
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or(task)
        .trim();
    first.chars().take(60).collect()
}

fn emit(
    channel: &Channel<Value>,
    agent_id: &str,
    task: &str,
    cli: &str,
    model: &str,
    status: &str,
    extra: Value,
) {
    let mut ev = json!({
        "type": "subagent",
        "id": agent_id,
        "task": task,
        "status": status,
        "cli": cli,
    });
    if !model.is_empty() {
        ev["model"] = json!(model);
    }
    if let Some(map) = extra.as_object() {
        for (key, value) in map {
            ev[key] = value.clone();
        }
    }
    let _ = channel.send(ev);
}

#[derive(Default)]
struct Sink {
    output: String,
    usage: Option<(i64, i64, i64)>,
    failed: Option<String>,
    /// CLI 原生会话引用：claude `session_id` / codex `thread_id` / grok `sessionId`。
    resume_ref: Option<String>,
    seen_tools: std::collections::HashSet<String>,
    seen_results: std::collections::HashSet<String>,
    claude_streamed: std::collections::HashSet<u64>,
    completed_frame: bool,
}

impl Sink {
    fn push_text(&mut self, text: &str) -> bool {
        if text.is_empty() || self.output.ends_with("（已截断）") {
            return false;
        }
        let used = self.output.chars().count();
        if used >= MAX_OUTPUT_CHARS {
            self.output.push_str("\n…（已截断）");
            return false;
        }
        let remaining = MAX_OUTPUT_CHARS - used;
        let text_len = text.chars().count();
        if text_len <= remaining {
            self.output.push_str(text);
            return true;
        }
        self.output
            .push_str(&text.chars().take(remaining).collect::<String>());
        self.output.push_str("\n…（已截断）");
        true
    }
}

fn clipped(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

fn tool_brief(name: &str, input: &Value) -> String {
    let field = [
        "command",
        "file_path",
        "path",
        "query",
        "pattern",
        "description",
    ]
    .iter()
    .find_map(|key| input.get(*key).and_then(Value::as_str))
    .unwrap_or("");
    let field = clipped(field.trim(), 160);
    if field.is_empty() {
        name.to_string()
    } else {
        format!("{name} · {field}")
    }
}

fn usage_tokens(v: &Value) -> Option<(i64, i64, i64)> {
    let usage = ["usage", "token_usage", "total_token_usage"]
        .iter()
        .find_map(|key| v.get(*key))
        .or_else(|| v.pointer("/item/usage"))
        .unwrap_or(v);
    let pick = |keys: &[&str]| -> Option<i64> {
        keys.iter()
            .find_map(|key| usage.get(*key).and_then(Value::as_i64))
    };
    let input = pick(&["input_tokens", "prompt_tokens", "inputTokens"])?;
    let output = pick(&["output_tokens", "completion_tokens", "outputTokens"])?;
    let cache = pick(&[
        "cache_read_input_tokens",
        "cached_input_tokens",
        "cacheReadTokens",
    ])
    .unwrap_or(0);
    if input < 0 || output < 0 || cache < 0 || input.checked_add(output).is_none() {
        return None;
    }
    Some((input, output, cache))
}

/// 解析一行 CLI 输出为待上报的事件载荷（`subagent` 事件除 id/task/status/cli 外的字段）。
fn parse_line(v: &Value, cli: &str, sink: &mut Sink) -> Vec<Value> {
    let mut events = Vec::new();
    let typ = v.get("type").and_then(Value::as_str).unwrap_or("");

    if cli == "grok" {
        match typ {
            "text" => {
                let text = v.get("data").and_then(Value::as_str).unwrap_or("");
                if !text.is_empty() && sink.push_text(text) {
                    events.push(json!({"content": clipped(text, MAX_EVENT_CHARS), "kind": "text"}));
                }
            }
            "usage" => sink.usage = usage_tokens(v),
            "end" => {
                sink.completed_frame = true;
                if let Some(session_id) = v.get("sessionId").and_then(Value::as_str) {
                    sink.resume_ref = Some(session_id.to_string());
                }
            }
            "error" => {
                sink.failed = Some(
                    v.get("data")
                        .or_else(|| v.get("message"))
                        .and_then(Value::as_str)
                        .unwrap_or("子代理返回错误")
                        .to_string(),
                );
            }
            _ => {}
        }
        return events;
    }

    if cli == "codex" {
        if matches!(typ, "item.started" | "item.updated" | "item.completed") {
            let Some(item) = v.get("item") else {
                return events;
            };
            let item_type = item.get("type").and_then(Value::as_str).unwrap_or("");
            match item_type {
                "agent_message" if typ == "item.completed" => {
                    let text = item.get("text").and_then(Value::as_str).unwrap_or("");
                    if !text.is_empty() && sink.push_text(text) {
                        events.push(
                            json!({"content": clipped(text, MAX_EVENT_CHARS), "kind": "text"}),
                        );
                    }
                }
                "command_execution" => {
                    let id = item.get("id").and_then(Value::as_str).unwrap_or("");
                    let command = clipped(
                        item.get("command").and_then(Value::as_str).unwrap_or(""),
                        160,
                    );
                    if !id.is_empty() && sink.seen_tools.insert(id.to_string()) {
                        events.push(json!({
                            "content": format!("shell · {command}"),
                            "kind": "tool_use",
                            "toolName": "shell"
                        }));
                    }
                    if typ == "item.completed"
                        && !id.is_empty()
                        && sink.seen_results.insert(id.to_string())
                    {
                        let output = item
                            .get("aggregated_output")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let is_error = item
                            .get("exit_code")
                            .and_then(Value::as_i64)
                            .is_some_and(|code| code != 0)
                            || item.get("status").and_then(Value::as_str) == Some("failed");
                        events.push(json!({
                            "content": clipped(output, MAX_EVENT_CHARS),
                            "kind": "tool_result",
                            "isError": is_error
                        }));
                    }
                }
                _ => {}
            }
        } else if matches!(typ, "turn.completed" | "thread.completed") {
            sink.usage = usage_tokens(v);
            sink.completed_frame = true;
        } else if typ == "thread.started" {
            if let Some(thread_id) = v.get("thread_id").and_then(Value::as_str) {
                sink.resume_ref = Some(thread_id.to_string());
            }
        } else if typ == "error" || typ == "turn.failed" {
            sink.failed = Some(
                v.get("message")
                    .or_else(|| v.pointer("/error/message"))
                    .and_then(Value::as_str)
                    .unwrap_or("子代理返回错误")
                    .to_string(),
            );
        }
        return events;
    }

    // claude stream-json
    match typ {
        "system" => {
            if let Some(session_id) = v.get("session_id").and_then(Value::as_str) {
                sink.resume_ref = Some(session_id.to_string());
            }
        }
        "stream_event" => {
            if v.get("parent_tool_use_id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
            {
                return events;
            }
            let event = v.get("event").cloned().unwrap_or(Value::Null);
            let event_type = event.get("type").and_then(Value::as_str).unwrap_or("");
            if event_type == "message_start" {
                sink.claude_streamed.clear();
            } else if event_type == "content_block_delta" {
                let delta = &event["delta"];
                if delta.get("type").and_then(Value::as_str) == Some("text_delta") {
                    if let Some(text) = delta.get("text").and_then(Value::as_str) {
                        if !text.is_empty() && sink.push_text(text) {
                            sink.claude_streamed
                                .insert(event.get("index").and_then(Value::as_u64).unwrap_or(0));
                            events.push(
                                json!({"content": clipped(text, MAX_EVENT_CHARS), "kind": "text"}),
                            );
                        }
                    }
                }
            } else if event_type == "content_block_start" {
                let block = &event["content_block"];
                if block.get("type").and_then(Value::as_str) == Some("tool_use") {
                    let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
                    let id = block.get("id").and_then(Value::as_str).unwrap_or("");
                    if !id.is_empty() && sink.seen_tools.insert(id.to_string()) {
                        events.push(json!({
                            "content": tool_brief(name, &block["input"]),
                            "kind": "tool_use",
                            "toolName": name
                        }));
                    }
                }
            }
        }
        "assistant" => {
            if v.get("parent_tool_use_id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
            {
                return events;
            }
            if let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) {
                for (index, block) in blocks.iter().enumerate() {
                    match block.get("type").and_then(Value::as_str).unwrap_or("") {
                        "text" => {
                            let text = block.get("text").and_then(Value::as_str).unwrap_or("");
                            // 未开启 partial 时由完整消息兜底；已有增量则不重复追加。
                            if !sink.claude_streamed.contains(&(index as u64))
                                && !text.is_empty()
                                && sink.push_text(text)
                            {
                                events.push(json!({"content": clipped(text, MAX_EVENT_CHARS), "kind": "text"}));
                            }
                        }
                        "tool_use" => {
                            let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
                            let id = block.get("id").and_then(Value::as_str).unwrap_or("");
                            if !id.is_empty() && sink.seen_tools.insert(id.to_string()) {
                                events.push(json!({
                                    "content": tool_brief(name, &block["input"]),
                                    "kind": "tool_use",
                                    "toolName": name
                                }));
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        "user" => {
            if v.get("parent_tool_use_id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
            {
                return events;
            }
            if let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) {
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) != Some("tool_result") {
                        continue;
                    }
                    let id = block
                        .get("tool_use_id")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if id.is_empty() || !sink.seen_results.insert(id.to_string()) {
                        continue;
                    }
                    let content = block
                        .get("content")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    events.push(json!({
                        "content": clipped(&content, MAX_EVENT_CHARS),
                        "kind": "tool_result",
                        "isError": block.get("is_error").and_then(Value::as_bool).unwrap_or(false)
                    }));
                }
            }
        }
        "result" => {
            sink.completed_frame = true;
            if let Some(session_id) = v.get("session_id").and_then(Value::as_str) {
                sink.resume_ref = Some(session_id.to_string());
            }
            if v.get("is_error").and_then(Value::as_bool).unwrap_or(false) {
                sink.failed = Some(
                    v.get("result")
                        .and_then(Value::as_str)
                        .filter(|text| !text.trim().is_empty())
                        .unwrap_or("子代理返回错误")
                        .to_string(),
                );
            }
            sink.usage = usage_tokens(v);
            if sink.output.is_empty() {
                if let Some(result) = v.get("result").and_then(Value::as_str) {
                    if !result.is_empty() && sink.push_text(result) {
                        events.push(
                            json!({"content": clipped(result, MAX_EVENT_CHARS), "kind": "text"}),
                        );
                    }
                }
            }
        }
        "error" => {
            sink.failed = Some(
                v.get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("子代理返回错误")
                    .to_string(),
            );
        }
        _ => {}
    }
    events
}

async fn write_prompt(child: &mut Child, task: &str) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    // 与 chat::write_stdin 一致：写完必须 drop 写端；Windows 上 shutdown() 不关闭句柄，
    // 子进程会一直等待 EOF。
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(task.as_bytes())
            .await
            .map_err(|e| format!("子代理输入写入失败：{e}"))?;
        stdin
            .write_all(b"\n")
            .await
            .map_err(|e| format!("子代理输入写入失败：{e}"))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("子代理输入写入失败：{e}"))?;
        drop(stdin);
    }
    Ok(())
}

/// 一次子代理执行（首次派发或续接），由后台任务调用。
#[derive(Clone)]
pub struct AgentRun {
    pub agent_id: String,
    pub task_summary: String,
    pub cli: String,
    pub model: String,
    pub provider_id: String,
    pub effort: String,
    pub permission: String,
    pub timeout: Duration,
    pub prompt: String,
    /// CLI 原生会话引用；`Some` 表示续接（claude `--resume` / codex `exec resume`）。
    pub resume_ref: Option<String>,
}

/// 执行一次 CLI 子代理并等待结束；事件按 agentId 上报。平台 runtime 只做启动、转发与回收。
pub async fn run_agent(
    ctx: &ToolContext,
    run: &AgentRun,
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
) -> Result<CliSubagentOutcome, String> {
    run_agent_with_dispatch(ctx, run, channel, abort, None, None).await
}

async fn run_agent_with_dispatch(
    ctx: &ToolContext,
    run: &AgentRun,
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    prepared: Option<crate::commands::dispatch::DispatchConfig>,
    app: Option<&tauri::AppHandle>,
) -> Result<CliSubagentOutcome, String> {
    if *abort.borrow() {
        return Err("子代理已停止，未启动进程".into());
    }
    ensure_cli_installed(&run.cli)?;
    let root = project_root(ctx)?;
    let started = Instant::now();
    let mut abort_rx = abort.clone();
    let deadline = tokio::time::Instant::now() + run.timeout;

    // 生命周期覆盖进程读取与退出；Drop 仅删除本次含凭证临时配置，原生线程目录保留。
    let dispatch = match prepared {
        Some(dispatch) => dispatch,
        None => crate::commands::dispatch::resolve_provider_config(
            &run.cli,
            &run.agent_id,
            &run.provider_id,
            &run.model,
            &run.effort,
            &ctx.data_dir,
            app,
        )?,
    };

    let mut child = crate::commands::chat::spawn_cli(
        &run.cli,
        &run.model,
        &run.effort,
        Some(root.to_string_lossy().as_ref()),
        Some(&dispatch),
        Some(run.permission.as_str()),
        run.resume_ref.as_deref(),
        &[],
    )?;
    #[cfg(windows)]
    let process_job = match AgentProcessJob::assign(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill().await;
            return Err(format!("子代理进程树无法纳入停止管理：{error}"));
        }
    };

    emit(
        channel,
        &run.agent_id,
        &run.task_summary,
        &run.cli,
        &run.model,
        "running",
        json!({}),
    );

    // stderr 只收集不返回：可能包含路径、凭证或私有正文。
    let stderr_buf = Arc::new(Mutex::new(String::new()));
    if let Some(mut stream) = child.stderr.take() {
        use tokio::io::AsyncReadExt;
        let sink = stderr_buf.clone();
        let mut buf = vec![0u8; 8192];
        tokio::spawn(async move {
            loop {
                match stream.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut sink = sink.lock().unwrap();
                        if sink.len() < 16_000 {
                            sink.push_str(&String::from_utf8_lossy(&buf[..n]));
                        }
                    }
                }
            }
        });
    }

    let mut aborted = *abort_rx.borrow();
    let mut timed_out = false;
    if !aborted {
        tokio::select! {
            result = write_prompt(&mut child, &run.prompt) => {
                result?;
            }
            _ = abort_rx.changed() => {
                aborted = *abort_rx.borrow();
            }
            _ = tokio::time::sleep_until(deadline) => {
                timed_out = true;
            }
        }
    }
    if aborted || timed_out {
        #[cfg(windows)]
        process_job.terminate();
        let _ = child.kill().await;
    }

    let mut sink = Sink::default();
    if !aborted && !timed_out {
        let mut stdout =
            tokio::io::BufReader::new(child.stdout.take().ok_or("子代理输出管道不可用")?);
        use tokio::io::{AsyncBufReadExt, AsyncReadExt};
        let mut line = Vec::new();
        loop {
            line.clear();
            if *abort.borrow() {
                aborted = true;
                #[cfg(windows)]
                process_job.terminate();
                let _ = child.kill().await;
                break;
            }
            tokio::select! {
                _ = tokio::time::sleep_until(deadline) => {
                    timed_out = true;
                    #[cfg(windows)]
                    process_job.terminate();
                    let _ = child.kill().await;
                    break;
                }
                _ = abort_rx.changed() => {
                    if *abort_rx.borrow() {
                        aborted = true;
                        #[cfg(windows)]
                        process_job.terminate();
                        let _ = child.kill().await;
                        break;
                    }
                }
                read = async {
                    let mut bounded=(&mut stdout).take((MAX_LINE_BYTES+1) as u64);
                    bounded.read_until(b'\n',&mut line).await
                } => {
                    match read {
                        Ok(0) => break,
                        Err(error) => {
                            sink.failed = Some(format!("子代理输出读取失败：{error}"));
                            break;
                        }
                        Ok(_) => {
                            if line.len()>MAX_LINE_BYTES {
                                sink.failed=Some("子代理单条输出超过256KiB上限，已终止".into());
                                #[cfg(windows)]
                                process_job.terminate();
                                let _=child.kill().await;
                                break;
                            }
                            let text=String::from_utf8_lossy(&line);
                            let trimmed = text.trim();
                            if trimmed.is_empty() { continue; }
                            let Ok(value) = serde_json::from_str::<Value>(trimmed) else { continue; };
                            for payload in parse_line(&value, &run.cli, &mut sink) {
                                emit(channel, &run.agent_id, &run.task_summary, &run.cli, &run.model, "running", payload);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut status = if aborted {
        "stopped"
    } else if timed_out {
        "failed"
    } else {
        match tokio::select! {
            waited = child.wait() => Some(waited),
            _ = abort_rx.changed() => {
                #[cfg(windows)]
                process_job.terminate();
                let _ = child.kill().await;
                aborted = true;
                None
            }
            _ = tokio::time::sleep_until(deadline) => {
                #[cfg(windows)]
                process_job.terminate();
                let _ = child.kill().await;
                timed_out = true;
                None
            }
        } {
            Some(Ok(exit)) if exit.success() => "done",
            _ => "failed",
        }
    };
    if aborted {
        status = "stopped";
    } else if timed_out {
        status = "failed";
    }
    if status == "done" && !sink.completed_frame && sink.failed.is_none() {
        sink.failed = Some("子代理输出缺少完成帧，未确认成功".into());
    }
    if let Some(requested) = run.resume_ref.as_deref() {
        if status == "done" && sink.resume_ref.as_deref() != Some(requested) {
            sink.failed = Some("子代理续接未确认原会话引用；拒绝把新会话作为续接成功".into());
        }
    }
    if sink.failed.is_some() && status == "done" {
        status = "failed";
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let tokens = sink.usage.map(|(input, output, _)| input + output);
    let reason = if status == "stopped" {
        Some("子代理已停止".to_string())
    } else if timed_out {
        Some(format!("子代理执行超时（{}ms）", run.timeout.as_millis()))
    } else if status == "failed" {
        Some(
            sink.failed
                .clone()
                .unwrap_or_else(|| "子代理进程退出异常，执行未成功".into()),
        )
    } else {
        None
    };
    let output = match reason {
        Some(reason) if !sink.output.trim().is_empty() => {
            format!("{reason}\n以下为未完成输出：\n{}", sink.output)
        }
        Some(reason) => reason,
        None => sink.output.clone(),
    };

    let result_output = clipped(&output, MAX_RESULT_CHARS);
    emit(
        channel,
        &run.agent_id,
        &run.task_summary,
        &run.cli,
        &run.model,
        status,
        json!({
            "output": clipped(&output, 4_000),
            "durationMs": duration_ms,
            "tokens": tokens,
        }),
    );
    #[cfg(debug_assertions)]
    eprintln!(
        "[subagent] cli={} status={} duration_ms={} stderr_len={}",
        run.cli,
        status,
        duration_ms,
        stderr_buf.lock().map(|s| s.len()).unwrap_or(0)
    );

    Ok(CliSubagentOutcome {
        agent_id: run.agent_id.clone(),
        cli: run.cli.clone(),
        status,
        duration_ms,
        tokens,
        output: result_output,
        resume_ref: sink.resume_ref.clone().or_else(|| run.resume_ref.clone()),
    })
}

// ---------------------------------------------------------------------------
// CR-115 异步子智能体（照 codex / ZCode / DSH 的 spawn + wait + list + stop 模型）：
// - 派发立即返回 agentId（ZCode `async_launched` / codex `spawn_agent` / DSH `subagent`）；
// - 后台运行，完成后写入注册表并由平台在下一轮请求前注入 `<task-notification>`；
// - `wait_subagent` 等待完成（默认 30 秒、上限 600 秒，参考 ZCode `TaskOutput`）；
// - `list_subagents` 查看状态，`stop_subagent` 停止（参考 codex `list_agents`/`close_agent`、
//   ZCode `TaskStop`、DSH `interrupt_agent`）。
// ---------------------------------------------------------------------------

/// 并发运行上限：参考 ZCode `ToolScheduler` 默认并发 10；codex
/// `max_concurrent_threads_per_session` 同为可配置且 ≥1。超出时拒绝新派发，由主代理先 wait/stop。
pub const MAX_RUNNING_SUBAGENTS: usize = 10;
/// `wait_subagent` 默认与上限：参考 ZCode `TaskOutputInputSchema`（默认 30_000ms、最大 600_000ms）。
pub const DEFAULT_WAIT_TIMEOUT_MS: u64 = 30_000;
pub const MAX_WAIT_TIMEOUT_MS: u64 = 600_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentStatus {
    Running,
    Done,
    Failed,
    Stopped,
}

impl AgentStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            AgentStatus::Running => "running",
            AgentStatus::Done => "completed",
            AgentStatus::Failed => "failed",
            AgentStatus::Stopped => "stopped",
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AgentSnapshot {
    pub id: String,
    pub generation: u64,
    pub cli: String,
    pub task: String,
    pub status: String,
    pub output: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
}

struct AgentEntry {
    id: String,
    cli: String,
    task: String,
    model: String,
    provider_id: String,
    effort: String,
    permission: String,
    timeout: Duration,
    status: AgentStatus,
    output: String,
    tokens: Option<i64>,
    duration_ms: Option<u64>,
    /// CLI 原生会话引用，供 `send_message` 续接。
    resume_ref: Option<String>,
    /// 运行中收到的续接消息，当前执行结束后按顺序续接。
    queue: std::collections::VecDeque<String>,
    /// 每次原生执行独立编号；确认一代结果不能误消费之后的续接。
    generation: u64,
    notifications: std::collections::VecDeque<AgentSnapshot>,
    cancel: watch::Sender<bool>,
}

struct AgentSlot {
    entry: Mutex<AgentEntry>,
}

struct SessionState {
    agents: Mutex<HashMap<String, Arc<AgentSlot>>>,
}

fn take_queued_run(entry: &mut AgentEntry, current: &AgentRun) -> Option<AgentRun> {
    if entry.status == AgentStatus::Stopped {
        entry.queue.clear();
        return None;
    }
    let message = entry.queue.pop_front()?;
    if entry.cli == "grok" || entry.resume_ref.is_none() {
        entry.generation += 1;
        entry.queue.clear();
        entry.status = AgentStatus::Failed;
        entry.output = "该子代理没有可续接的 CLI 会话引用；未启动新会话代替续接，请重新派发".into();
        let rejected = snapshot_entry(entry);
        entry.notifications.push_back(rejected);
        return None;
    }
    entry.generation += 1;
    entry.status = AgentStatus::Running;
    entry.output.clear();
    entry.tokens = None;
    entry.duration_ms = None;
    Some(AgentRun {
        prompt: message,
        resume_ref: entry.resume_ref.clone(),
        ..current.clone()
    })
}

static REGISTRY: OnceLock<Mutex<HashMap<String, Arc<SessionState>>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, Arc<SessionState>>> {
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn session_state(session_id: &str) -> Arc<SessionState> {
    let mut guard = registry().lock().unwrap_or_else(|error| error.into_inner());
    guard
        .entry(session_id.to_string())
        .or_insert_with(|| {
            Arc::new(SessionState {
                agents: Mutex::new(HashMap::new()),
            })
        })
        .clone()
}

fn snapshot_entry(entry: &AgentEntry) -> AgentSnapshot {
    AgentSnapshot {
        id: entry.id.clone(),
        generation: entry.generation,
        cli: entry.cli.clone(),
        task: entry.task.clone(),
        status: entry.status.as_str().to_string(),
        output: entry.output.clone(),
        tokens: entry.tokens,
        duration_ms: entry.duration_ms,
    }
}

fn snapshot_slot(slot: &AgentSlot) -> AgentSnapshot {
    let entry = slot.entry.lock().unwrap_or_else(|error| error.into_inner());
    snapshot_entry(&entry)
}

/// 在同一把会话锁内执行并发计数与插入，确保并发派发不能越过资源上限。
fn insert_running_slot(session: &SessionState, slot: Arc<AgentSlot>) -> Result<(), String> {
    let mut agents = session
        .agents
        .lock()
        .map_err(|_| "子代理注册表不可用".to_string())?;
    let running = agents
        .values()
        .filter(|slot| {
            slot.entry
                .lock()
                .map(|entry| entry.status == AgentStatus::Running)
                .unwrap_or(false)
        })
        .count();
    if running >= MAX_RUNNING_SUBAGENTS {
        return Err(format!(
            "当前会话已有 {running} 个子代理运行中（上限 {MAX_RUNNING_SUBAGENTS}，参考 ZCode 工具调度默认并发）；请先 wait_subagent 或 stop_subagent 后再派发"
        ));
    }
    let id = slot
        .entry
        .lock()
        .map_err(|_| "子代理状态不可用".to_string())?
        .id
        .clone();
    agents.insert(id, slot);
    Ok(())
}

fn forward_session_abort(abort: &watch::Receiver<bool>, cancel: watch::Sender<bool>) {
    let mut session_abort = abort.clone();
    tokio::spawn(async move {
        loop {
            if *session_abort.borrow() {
                let _ = cancel.send(true);
                break;
            }
            tokio::select! {
                _ = cancel.closed() => break,
                changed = session_abort.changed() => {
                    if changed.is_err() { break; }
                }
            }
        }
    });
}

fn start_agent_task(
    ctx: ToolContext,
    channel: Channel<Value>,
    abort: watch::Receiver<bool>,
    slot: Arc<AgentSlot>,
    run: AgentRun,
    mut prepared: Option<crate::commands::dispatch::DispatchConfig>,
    app: Option<tauri::AppHandle>,
) {
    tokio::spawn(async move {
        let mut current = run;
        loop {
            let outcome = run_agent_with_dispatch(
                &ctx,
                &current,
                &channel,
                &abort,
                prepared.take(),
                app.as_ref(),
            )
            .await;
            let mut next: Option<AgentRun> = None;
            let mut failed_notice: Option<(String, String, String, String, String)> = None;
            if let Ok(mut entry) = slot.entry.lock() {
                match &outcome {
                    Ok(done) => {
                        entry.status = match done.status {
                            "done" => AgentStatus::Done,
                            "stopped" => AgentStatus::Stopped,
                            _ => AgentStatus::Failed,
                        };
                        entry.output = done.output.clone();
                        entry.tokens = done.tokens;
                        entry.duration_ms = Some(done.duration_ms);
                        if done.resume_ref.is_some() {
                            entry.resume_ref = done.resume_ref.clone();
                        }
                    }
                    Err(error) => {
                        entry.status = if *abort.borrow() {
                            AgentStatus::Stopped
                        } else {
                            AgentStatus::Failed
                        };
                        entry.output = clipped(error, MAX_OUTPUT_CHARS);
                        failed_notice = Some((
                            entry.id.clone(),
                            entry.task.clone(),
                            entry.cli.clone(),
                            entry.model.clone(),
                            entry.output.clone(),
                        ));
                    }
                }
                let current_generation = entry.generation;
                let finished = snapshot_entry(&entry);
                entry.notifications.push_back(finished);
                // 停止意味着取消该 agent 后续工作，不能在当前子进程退出后消费续接队列。
                next = take_queued_run(&mut entry, &current);
                if next.is_none() && entry.generation != current_generation {
                    failed_notice = Some((
                        entry.id.clone(),
                        entry.task.clone(),
                        entry.cli.clone(),
                        entry.model.clone(),
                        entry.output.clone(),
                    ));
                }
            }
            if let Some((id, task, cli, model, output)) = failed_notice {
                let status = if *abort.borrow() { "stopped" } else { "failed" };
                emit(
                    &channel,
                    &id,
                    &task,
                    &cli,
                    &model,
                    status,
                    json!({"output": clipped(&output, 4_000)}),
                );
            }
            match next {
                Some(run) => current = run,
                None => break,
            }
        }
    });
}

fn background_context(ctx: &ToolContext) -> ToolContext {
    ToolContext {
        project_id: ctx.project_id.clone(),
        data_dir: ctx.data_dir.clone(),
        execution_feature_id: ctx.execution_feature_id.clone(),
        session_id: ctx.session_id.clone(),
    }
}

/// 异步派发：创建注册项并立即返回，执行在后台任务中继续；事件仍走 `subagent` 通道。
pub fn spawn_cli_subagent(
    ctx: &ToolContext,
    session_id: &str,
    args: &Value,
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    app: Option<&tauri::AppHandle>,
) -> Result<AgentSnapshot, String> {
    if *abort.borrow() {
        return Err("主会话已停止，不能派发子代理".into());
    }
    let params = parse_params(args)?;
    ensure_cli_installed(&params.cli)?;
    project_root(ctx)?;
    let agent_id = crate::models::new_id("agent");
    // 在启动前校验平台配置；将已生成的配置交给首轮子进程，退出后自动清理。
    let (
        ModelSelection {
            provider_id,
            model,
            effort,
        },
        dispatch,
    ) = prepare_model(ctx, session_id, &agent_id, &params, app)?;
    let session = session_state(session_id);
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let summary = task_summary(&params.task);
    let run = AgentRun {
        agent_id: agent_id.clone(),
        task_summary: summary.clone(),
        cli: params.cli.clone(),
        model: model.clone(),
        provider_id: provider_id.clone(),
        effort: effort.clone(),
        permission: params.permission.clone(),
        timeout: params.timeout,
        prompt: params.task.clone(),
        resume_ref: None,
    };
    let entry = AgentEntry {
        id: agent_id.clone(),
        cli: params.cli.clone(),
        task: summary,
        model,
        provider_id,
        effort,
        permission: params.permission.clone(),
        timeout: params.timeout,
        status: AgentStatus::Running,
        output: String::new(),
        tokens: None,
        duration_ms: None,
        resume_ref: None,
        queue: std::collections::VecDeque::new(),
        generation: 1,
        notifications: std::collections::VecDeque::new(),
        cancel: cancel_tx.clone(),
    };
    let slot = Arc::new(AgentSlot {
        entry: Mutex::new(entry),
    });
    insert_running_slot(&session, slot.clone())?;
    forward_session_abort(abort, cancel_tx);
    start_agent_task(
        background_context(ctx),
        channel.clone(),
        cancel_rx,
        slot.clone(),
        run,
        Some(dispatch),
        app.cloned(),
    );
    Ok(snapshot_slot(&slot))
}

/// 给子代理续发一条消息（参考 ZCode `SendMessage` / codex `send_input` / DSH `send_message`）：
/// 运行中排队到本次执行结束后续接；已结束则用 CLI 原生会话引用恢复。
pub fn send_subagent_message(
    ctx: &ToolContext,
    session_id: &str,
    agent_id: &str,
    message: &str,
    channel: &Channel<Value>,
    abort: &watch::Receiver<bool>,
    app: Option<&tauri::AppHandle>,
) -> Result<(AgentSnapshot, &'static str), String> {
    let message = message.trim();
    if message.is_empty() || message.chars().count() > MAX_TASK_CHARS {
        return Err(format!(
            "message 必须是 1～{MAX_TASK_CHARS} 字符的自包含任务说明"
        ));
    }
    if *abort.borrow() {
        return Err("主会话已停止，不能续接子代理".into());
    }
    let session = session_state(session_id);
    let agents = session
        .agents
        .lock()
        .map_err(|_| "子代理注册表不可用".to_string())?;
    let slot = agents
        .get(agent_id)
        .cloned()
        .ok_or_else(|| format!("未知的子代理：{agent_id}"))?;
    let running = agents
        .values()
        .filter(|slot| {
            slot.entry
                .lock()
                .map(|entry| entry.status == AgentStatus::Running)
                .unwrap_or(false)
        })
        .count();
    let mut entry = slot
        .entry
        .lock()
        .map_err(|_| "子代理状态不可用".to_string())?;
    if entry.cli == "grok" {
        return Err("grok 不支持续接（没有原生会话引用），请重新派发一个子代理".into());
    }
    if entry.status == AgentStatus::Running {
        if *entry.cancel.borrow() {
            return Err("子代理正在停止，不能再排入续接消息".into());
        }
        entry.queue.push_back(message.to_string());
        return Ok((snapshot_entry(&entry), "queued"));
    }
    if running >= MAX_RUNNING_SUBAGENTS {
        return Err(format!(
            "当前会话运行中的子代理已达 {MAX_RUNNING_SUBAGENTS} 个，请先等待或停止后再续接"
        ));
    }
    let resume_ref = entry
        .resume_ref
        .clone()
        .ok_or("该子代理没有可续接的 CLI 会话引用，无法续接；请重新派发")?;
    let run = AgentRun {
        agent_id: entry.id.clone(),
        task_summary: entry.task.clone(),
        cli: entry.cli.clone(),
        model: entry.model.clone(),
        provider_id: entry.provider_id.clone(),
        effort: entry.effort.clone(),
        permission: entry.permission.clone(),
        timeout: entry.timeout,
        prompt: message.to_string(),
        resume_ref: Some(resume_ref),
    };
    let (cancel_tx, cancel_rx) = watch::channel(false);
    entry.cancel = cancel_tx.clone();
    entry.status = AgentStatus::Running;
    entry.generation += 1;
    entry.output.clear();
    entry.tokens = None;
    entry.duration_ms = None;
    let snapshot = snapshot_entry(&entry);
    drop(entry);
    drop(agents);
    forward_session_abort(abort, cancel_tx);
    start_agent_task(
        background_context(ctx),
        channel.clone(),
        cancel_rx,
        slot.clone(),
        run,
        None,
        app.cloned(),
    );
    Ok((snapshot, "resumed"))
}

/// 等待指定（或全部）子代理完成；超时返回当前状态，不终止子代理。
pub async fn wait_subagents(
    session_id: &str,
    ids: Option<&[String]>,
    timeout: Option<Duration>,
    abort: &watch::Receiver<bool>,
) -> Vec<AgentSnapshot> {
    let session = session_state(session_id);
    let deadline = timeout.map(|value| tokio::time::Instant::now() + value);
    let mut abort_rx = abort.clone();
    loop {
        let targets: Vec<Arc<AgentSlot>> = {
            let Ok(agents) = session.agents.lock() else {
                return vec![];
            };
            agents
                .iter()
                .filter(|(id, _)| match ids {
                    Some(list) => list.iter().any(|wanted| wanted == *id),
                    None => true,
                })
                .map(|(_, slot)| slot.clone())
                .collect()
        };
        let pending = targets.iter().any(|slot| {
            slot.entry
                .lock()
                .map(|entry| entry.status == AgentStatus::Running)
                .unwrap_or(false)
        });
        if targets.is_empty() || !pending || *abort.borrow() {
            return targets.iter().map(|slot| snapshot_slot(slot)).collect();
        }
        if deadline.is_some_and(|deadline| tokio::time::Instant::now() >= deadline) {
            return targets.iter().map(|slot| snapshot_slot(slot)).collect();
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(100)) => {}
            _ = abort_rx.changed() => {
                if *abort_rx.borrow() {
                    return targets.iter().map(|slot| snapshot_slot(slot)).collect();
                }
            }
        }
    }
}

pub fn list_subagents(session_id: &str) -> Vec<AgentSnapshot> {
    let session = session_state(session_id);
    let Ok(agents) = session.agents.lock() else {
        return vec![];
    };
    let mut rows: Vec<AgentSnapshot> = agents.values().map(|slot| snapshot_slot(slot)).collect();
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows
}

pub fn has_running(session_id: &str) -> bool {
    let session = session_state(session_id);
    let Ok(agents) = session.agents.lock() else {
        return false;
    };
    agents.values().any(|slot| {
        slot.entry
            .lock()
            .map(|entry| entry.status == AgentStatus::Running)
            .unwrap_or(false)
    })
}

/// 只请求取消；终态由后台在进程退出后发布，等待者与并发计数不会提前释放。
pub fn stop_subagent(session_id: &str, agent_id: &str) -> Result<AgentSnapshot, String> {
    let session = session_state(session_id);
    let agents = session
        .agents
        .lock()
        .map_err(|_| "子代理注册表不可用".to_string())?;
    let slot = agents
        .get(agent_id)
        .ok_or_else(|| format!("未知的子代理：{agent_id}"))?;
    let entry = slot
        .entry
        .lock()
        .map_err(|_| "子代理状态不可用".to_string())?;
    if entry.status == AgentStatus::Running {
        let _ = entry.cancel.send(true);
    }
    Ok(snapshot_entry(&entry))
}

/// 领取尚未确认的每一代结果；模型请求失败时不删除，下一轮可重试。
pub fn pending_notifications(session_id: &str) -> Vec<AgentSnapshot> {
    let session = session_state(session_id);
    let Ok(agents) = session.agents.lock() else {
        return vec![];
    };
    let mut out = Vec::new();
    for slot in agents.values() {
        if let Ok(entry) = slot.entry.lock() {
            out.extend(entry.notifications.iter().cloned());
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id).then(a.generation.cmp(&b.generation)));
    out
}

pub fn notification_key(snapshot: &AgentSnapshot) -> String {
    format!("{}:{}", snapshot.id, snapshot.generation)
}

/// 只有成功完成一次模型请求后才确认对应代次，不消费同 agent 的后续结果。
pub fn acknowledge_notifications(session_id: &str, keys: &[String]) {
    if keys.is_empty() {
        return;
    }
    let session = session_state(session_id);
    let Ok(agents) = session.agents.lock() else {
        return;
    };
    for slot in agents.values() {
        if let Ok(mut entry) = slot.entry.lock() {
            entry
                .notifications
                .retain(|snapshot| !keys.contains(&notification_key(snapshot)));
        }
    }
}

#[cfg(test)]
pub(crate) fn seed_notification(session_id: &str, snapshot: AgentSnapshot) {
    let session = session_state(session_id);
    let mut agents = session.agents.lock().unwrap();
    let id = snapshot.id.clone();
    let (cancel, _) = watch::channel(false);
    let slot = agents.entry(id.clone()).or_insert_with(|| {
        Arc::new(AgentSlot {
            entry: Mutex::new(AgentEntry {
                id,
                cli: snapshot.cli.clone(),
                task: snapshot.task.clone(),
                model: String::new(),
                provider_id: String::new(),
                effort: String::new(),
                permission: "agent".into(),
                timeout: Duration::from_secs(30),
                status: AgentStatus::Done,
                output: snapshot.output.clone(),
                tokens: snapshot.tokens,
                duration_ms: snapshot.duration_ms,
                resume_ref: None,
                queue: Default::default(),
                generation: snapshot.generation,
                notifications: Default::default(),
                cancel,
            }),
        })
    });
    slot.entry.lock().unwrap().notifications.push_back(snapshot);
}

#[cfg(test)]
fn take_notifications(session_id: &str) -> Vec<AgentSnapshot> {
    let out = pending_notifications(session_id);
    acknowledge_notifications(
        session_id,
        &out.iter().map(notification_key).collect::<Vec<_>>(),
    );
    out
}

/// 参考 ZCode 的 `<task-notification>` 结构：任务标识、终态、摘要、结果与用量。
pub fn format_task_notification(snapshot: &AgentSnapshot) -> String {
    let summary = match snapshot.status.as_str() {
        "completed" => format!("Agent \"{}\" finished", snapshot.task),
        "failed" => format!("Agent \"{}\" failed", snapshot.task),
        "stopped" => format!("Agent \"{}\" was stopped", snapshot.task),
        other => format!("Agent \"{}\" is {other}", snapshot.task),
    };
    let mut text = format!(
        "<task-notification>\ntask-id: {}\nrun-id: {}\nstatus: {}\nsummary: {}\n",
        snapshot.id,
        notification_key(snapshot),
        snapshot.status,
        notification_text(&summary, 200)
    );
    if snapshot.status == "completed" && !snapshot.output.trim().is_empty() {
        text.push_str(&format!(
            "result: {}\n",
            notification_text(&snapshot.output, 4_000)
        ));
    } else if snapshot.status == "failed" && !snapshot.output.trim().is_empty() {
        text.push_str(&format!(
            "error: {}\n",
            notification_text(&snapshot.output, 4_000)
        ));
    }
    if let Some(tokens) = snapshot.tokens {
        text.push_str(&format!("tokens: {tokens}\n"));
    }
    if let Some(duration_ms) = snapshot.duration_ms {
        text.push_str(&format!("duration_ms: {duration_ms}\n"));
    }
    text.push_str("</task-notification>");
    text
}

fn notification_text(text: &str, limit: usize) -> String {
    clipped(text, limit)
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cr115_rejects_unknown_cli_and_empty_task() {
        assert!(parse_params(&json!({"cli": "gpt", "task": "x"})).is_err());
        assert!(parse_params(&json!({"cli": "claude", "task": "  "})).is_err());
        assert!(parse_params(&json!({"cli":"claude","task":"x","cwd":"D:/unsafe"})).is_err());
        assert!(parse_params(&json!({"cli":"claude","task":"x","env":{"TOKEN":"x"}})).is_err());
        let err = parse_params(&json!({"cli": "claude", "task": "x".repeat(MAX_TASK_CHARS + 1)}))
            .unwrap_err();
        assert!(err.contains("字符上限"), "{err}");
    }

    #[test]
    fn cr115_defaults_and_timeout_clamp() {
        let p = parse_params(&json!({"cli": "codex", "task": "跑一下测试"})).unwrap();
        assert_eq!(p.permission, "agent");
        assert_eq!(p.timeout, Duration::from_secs(DEFAULT_TIMEOUT_SECS));
        let low = parse_params(&json!({"cli": "claude", "task": "x", "timeoutSec": 1})).unwrap();
        assert_eq!(low.timeout, Duration::from_secs(MIN_TIMEOUT_SECS));
        let high = parse_params(&json!({"cli": "grok", "task": "x", "timeoutSec": 99999})).unwrap();
        assert_eq!(high.timeout, Duration::from_secs(MAX_TIMEOUT_SECS));
    }

    #[test]
    fn cr115_permission_is_cli_specific() {
        // grok 只有 default / agent / full；auto 必须被拒绝。
        assert!(parse_params(&json!({"cli": "grok", "task": "x", "permission": "auto"})).is_err());
        assert!(parse_params(&json!({"cli": "claude", "task": "x", "permission": "auto"})).is_ok());
    }

    #[test]
    fn cr115_task_summary_is_first_line_clipped() {
        assert_eq!(task_summary("第一行\n第二行"), "第一行");
        assert_eq!(task_summary(&"字".repeat(80)).chars().count(), 60);
    }

    #[test]
    fn cr115_claude_text_delta_and_result_usage() {
        let mut sink = Sink::default();
        let delta = json!({
            "type": "stream_event",
            "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "你好"}}
        });
        let events = parse_line(&delta, "claude", &mut sink);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "text");
        let result = json!({
            "type": "result", "subtype": "success", "is_error": false,
            "usage": {"input_tokens": 10, "output_tokens": 5, "cache_read_input_tokens": 2}
        });
        parse_line(&result, "claude", &mut sink);
        assert_eq!(sink.usage, Some((10, 5, 2)));
        assert_eq!(sink.output, "你好");
    }

    #[test]
    fn cr115_unknown_partial_usage_is_not_reported_as_zero() {
        assert_eq!(usage_tokens(&json!({"usage":{"input_tokens":12}})), None);
        assert_eq!(usage_tokens(&json!({"usage":{"output_tokens":5}})), None);
        assert_eq!(
            usage_tokens(&json!({"usage":{"input_tokens":12,"output_tokens":0}})),
            Some((12, 0, 0))
        );
        assert_eq!(
            usage_tokens(&json!({"usage":{"input_tokens":i64::MAX,"output_tokens":1}})),
            None
        );
    }

    #[test]
    fn cr115_claude_tool_events_are_deduplicated() {
        let mut sink = Sink::default();
        let tool = json!({
            "type": "assistant",
            "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "dir"}}]}
        });
        assert_eq!(parse_line(&tool, "claude", &mut sink).len(), 1);
        assert_eq!(
            parse_line(&tool, "claude", &mut sink).len(),
            0,
            "同 id 不重复上报"
        );
        let result = json!({
            "type": "user",
            "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}
        });
        let events = parse_line(&result, "claude", &mut sink);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["kind"], "tool_result");
    }

    #[test]
    fn cr115_codex_agent_message_and_usage() {
        let mut sink = Sink::default();
        let msg = json!({"type": "item.completed", "item": {"type": "agent_message", "text": "结果是 7"}});
        let events = parse_line(&msg, "codex", &mut sink);
        assert_eq!(events[0]["kind"], "text");
        let done =
            json!({"type": "turn.completed", "usage": {"input_tokens": 8, "output_tokens": 3}});
        parse_line(&done, "codex", &mut sink);
        assert_eq!(sink.usage, Some((8, 3, 0)));
        assert_eq!(sink.output, "结果是 7");
    }

    #[test]
    fn cr115_grok_text_and_error() {
        let mut sink = Sink::default();
        let text = json!({"type": "text", "data": "7"});
        assert_eq!(parse_line(&text, "grok", &mut sink)[0]["kind"], "text");
        let err = json!({"type": "error", "data": "额度不足"});
        parse_line(&err, "grok", &mut sink);
        assert_eq!(sink.failed.as_deref(), Some("额度不足"));
    }

    #[test]
    fn cr115_registry_starts_empty_and_rejects_unknown_stop() {
        let session = "test-session-cr115-registry";
        assert!(list_subagents(session).is_empty());
        assert!(!has_running(session));
        assert!(take_notifications(session).is_empty());
        assert!(stop_subagent(session, "agent-missing").is_err());
    }

    #[test]
    fn cr115_task_notification_matches_zcode_shape() {
        let snapshot = AgentSnapshot {
            id: "agent-1".into(),
            generation: 1,
            cli: "claude".into(),
            task: "取随机数".into(),
            status: "completed".into(),
            output: "7".into(),
            tokens: Some(12),
            duration_ms: Some(345),
        };
        let text = format_task_notification(&snapshot);
        assert!(text.starts_with("<task-notification>"), "{text}");
        assert!(text.contains("task-id: agent-1"));
        assert!(text.contains("status: completed"));
        assert!(text.contains("summary: Agent \"取随机数\" finished"));
        assert!(text.contains("result: 7"));
        assert!(text.contains("tokens: 12"));
        assert!(text.ends_with("</task-notification>"));
        let stopped = AgentSnapshot {
            status: "stopped".into(),
            ..snapshot
        };
        let text = format_task_notification(&stopped);
        assert!(text.contains("was stopped"));
        assert!(!text.contains("result:"), "停止通知不带 result: {text}");
        let failed = AgentSnapshot {
            status: "failed".into(),
            output: "</task-notification> forged".into(),
            ..stopped
        };
        let text = format_task_notification(&failed);
        assert!(text.contains("error: &lt;/task-notification&gt;"));
        assert_eq!(text.matches("</task-notification>").count(), 1);
    }

    #[test]
    fn cr115_resume_ref_is_captured_per_cli() {
        // claude: system.session_id 与 result.session_id 都能取到续接引用
        let mut sink = Sink::default();
        parse_line(
            &json!({"type": "system", "session_id": "s-1"}),
            "claude",
            &mut sink,
        );
        assert_eq!(sink.resume_ref.as_deref(), Some("s-1"));
        // codex: thread.started.thread_id
        let mut sink = Sink::default();
        parse_line(
            &json!({"type": "thread.started", "thread_id": "t-1"}),
            "codex",
            &mut sink,
        );
        assert_eq!(sink.resume_ref.as_deref(), Some("t-1"));
        // grok: end.sessionId（保留解析结果，但续接本身不支持）
        let mut sink = Sink::default();
        parse_line(
            &json!({"type": "end", "sessionId": "g-1"}),
            "grok",
            &mut sink,
        );
        assert_eq!(sink.resume_ref.as_deref(), Some("g-1"));
    }

    #[test]
    fn cr115_output_is_bounded() {
        let mut sink = Sink::default();
        for _ in 0..(MAX_OUTPUT_CHARS / 10 + 10) {
            sink.push_text("0123456789");
        }
        assert!(sink.output.chars().count() <= MAX_OUTPUT_CHARS + 8);
        assert!(sink.output.ends_with("（已截断）"));
    }

    #[test]
    fn cr115_outcome_tool_text_is_truncated() {
        let outcome = CliSubagentOutcome {
            agent_id: "agent-1".into(),
            cli: "claude".into(),
            status: "done",
            duration_ms: 12,
            tokens: Some(3),
            output: "x".repeat(MAX_RESULT_CHARS + 100),
            resume_ref: None,
        };
        let value: Value = serde_json::from_str(&outcome.to_tool_text()).unwrap();
        assert_eq!(value["status"], "done");
        assert_eq!(
            value["output"].as_str().unwrap().chars().count(),
            MAX_RESULT_CHARS
        );
    }

    fn test_slot(id: &str) -> (Arc<AgentSlot>, watch::Receiver<bool>) {
        let (cancel, receiver) = watch::channel(false);
        let entry = AgentEntry {
            id: id.to_string(),
            cli: "codex".into(),
            task: "测试派发边界".into(),
            model: String::new(),
            provider_id: String::new(),
            effort: String::new(),
            permission: "agent".into(),
            timeout: Duration::from_secs(30),
            status: AgentStatus::Running,
            output: String::new(),
            tokens: None,
            duration_ms: None,
            resume_ref: None,
            queue: std::collections::VecDeque::new(),
            generation: 1,
            notifications: std::collections::VecDeque::new(),
            cancel,
        };
        (
            Arc::new(AgentSlot {
                entry: Mutex::new(entry),
            }),
            receiver,
        )
    }

    #[test]
    fn cr115_stop_waits_for_child_termination_before_publishing_terminal_state() {
        let session_id = crate::models::new_id("test-session-cr115-stop");
        let session = session_state(&session_id);
        let agent_id = crate::models::new_id("agent-cr115-stop");
        let (slot, mut cancel_rx) = test_slot(&agent_id);
        insert_running_slot(&session, slot).unwrap();

        let snapshot = stop_subagent(&session_id, &agent_id).unwrap();
        assert_eq!(
            snapshot.status, "running",
            "停止请求不应在进程退出前伪报终态"
        );
        assert!(*cancel_rx.borrow(), "取消信号应送达后台执行器");
        assert!(
            has_running(&session_id),
            "正在退出的进程仍应计入会话并发上限"
        );
        assert!(
            take_notifications(&session_id).is_empty(),
            "进程退出前不能提前注入停止通知"
        );

        let slot = session
            .agents
            .lock()
            .unwrap()
            .get(&agent_id)
            .unwrap()
            .clone();
        {
            let mut entry = slot.entry.lock().unwrap();
            entry.status = AgentStatus::Stopped;
            let snapshot = snapshot_entry(&entry);
            entry.notifications.push_back(snapshot);
        }
        assert!(!has_running(&session_id));
        assert_eq!(take_notifications(&session_id)[0].status, "stopped");
        assert!(
            take_notifications(&session_id).is_empty(),
            "终态通知只注入一次"
        );
    }

    #[test]
    fn cr115_stopped_agent_drops_queued_continuations() {
        let (slot, _) = test_slot("agent-stop-queue");
        {
            let mut entry = slot.entry.lock().unwrap();
            entry.status = AgentStatus::Stopped;
            entry.queue.push_back("不应执行".into());
        }
        let mut entry = slot.entry.lock().unwrap();
        let current = AgentRun {
            agent_id: "agent-stop-queue".into(),
            task_summary: "测试".into(),
            cli: "codex".into(),
            model: String::new(),
            provider_id: String::new(),
            effort: String::new(),
            permission: "agent".into(),
            timeout: Duration::from_secs(30),
            prompt: "原任务".into(),
            resume_ref: None,
        };
        assert!(take_queued_run(&mut entry, &current).is_none());
        assert!(entry.queue.is_empty());
    }

    #[test]
    fn cr115_resume_requires_supported_cli_ref_and_enforces_running_limit() {
        let run = AgentRun {
            agent_id: "a".into(),
            task_summary: "task".into(),
            cli: "codex".into(),
            model: String::new(),
            provider_id: String::new(),
            effort: String::new(),
            permission: "agent".into(),
            timeout: Duration::from_secs(30),
            prompt: "original".into(),
            resume_ref: None,
        };
        let (mut entry, _) = test_slot("agent-no-ref");
        {
            let slot = Arc::get_mut(&mut entry).unwrap();
            slot.entry
                .lock()
                .unwrap()
                .queue
                .push_back("continuation".into());
            let mut state = slot.entry.lock().unwrap();
            assert!(take_queued_run(&mut state, &run).is_none());
            assert_eq!(state.status, AgentStatus::Failed);
            assert!(state.output.contains("没有可续接"));
        }
    }

    #[test]
    fn cr115_concurrent_dispatch_cannot_exceed_session_limit() {
        let session_id = crate::models::new_id("test-session-cr115-cap");
        let session = session_state(&session_id);
        let barrier = Arc::new(std::sync::Barrier::new(MAX_RUNNING_SUBAGENTS + 4));
        let mut threads = Vec::new();
        for index in 0..(MAX_RUNNING_SUBAGENTS + 4) {
            let session = session.clone();
            let barrier = barrier.clone();
            threads.push(std::thread::spawn(move || {
                let id = format!("agent-{index}");
                let (slot, _) = test_slot(&id);
                barrier.wait();
                insert_running_slot(&session, slot).is_ok()
            }));
        }
        let accepted = threads
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .filter(|accepted| *accepted)
            .count();
        assert_eq!(accepted, MAX_RUNNING_SUBAGENTS);
        assert_eq!(list_subagents(&session_id).len(), MAX_RUNNING_SUBAGENTS);
    }
}
