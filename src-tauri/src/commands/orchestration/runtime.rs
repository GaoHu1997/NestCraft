//! 应用内节点监督：短锁领取/回写，长进程等待在锁外；停止回收整棵进程树。
use super::{files, ledger, review, run, store, types::*, with_conn};
use crate::models::now_ms;
use rusqlite::params;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::Emitter;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt},
    sync::watch,
};

const MAX_CLI_RESULT_BYTES: usize = 16 * 1024 * 1024;

static JOBS: OnceLock<Mutex<HashMap<String, (String, String, watch::Sender<bool>)>>> =
    OnceLock::new();
static SLOTS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
static WAITING_SLOTS: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
fn jobs() -> &'static Mutex<HashMap<String, (String, String, watch::Sender<bool>)>> {
    JOBS.get_or_init(Default::default)
}
struct Slot(String);
impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut slots) = SLOTS.get_or_init(Default::default).lock() {
            if let Some(n) = slots.get_mut(&self.0) {
                *n = n.saturating_sub(1);
            }
        }
    }
}
struct SlotWaiter(String);
impl SlotWaiter {
    fn new(node_id: &str) -> Result<Self, String> {
        let mut waiting = WAITING_SLOTS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "并发等待状态锁不可用")?;
        *waiting.entry(node_id.into()).or_default() += 1;
        Ok(Self(node_id.into()))
    }
}
impl Drop for SlotWaiter {
    fn drop(&mut self) {
        if let Ok(mut waiting) = WAITING_SLOTS.get_or_init(Default::default).lock() {
            if let Some(count) = waiting.get_mut(&self.0) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    waiting.remove(&self.0);
                }
            }
        }
    }
}
/// 所有活跃运行共享项目上限；新低限制只阻止新增调用，不终止已经取得槽的调用。
pub(crate) fn project_parallelism(
    conn: &rusqlite::Connection,
    pid: &str,
    fallback: usize,
) -> Result<usize, String> {
    let mut query = conn.prepare("SELECT v.definitionJson FROM orchestration_run r JOIN orchestration_flow_version v ON v.id=r.versionId AND v.projectId=r.projectId WHERE r.projectId=?1 AND r.status IN ('running','waiting_human','stopping')").map_err(|e|e.to_string())?;
    let definitions = query
        .query_map([pid], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut limit = None;
    for value in definitions {
        let definition: FlowDefinition = serde_json::from_str(&value.map_err(|e| e.to_string())?)
            .map_err(|_| "运行版本定义不可读取，不能取得项目并发槽")?;
        let configured =
            (cfg_u64(&start_config(&definition), "parallelism", 2) as usize).clamp(1, 8);
        limit = Some(limit.map_or(configured, |current: usize| current.min(configured)));
    }
    Ok(limit.unwrap_or(fallback).clamp(1, 8))
}
fn try_slot(pid: &str, limit: usize) -> Result<Option<Slot>, String> {
    let mut slots = SLOTS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "并发槽锁不可用")?;
    let n = slots.entry(pid.into()).or_default();
    if *n < limit.clamp(1, 8) {
        *n += 1;
        Ok(Some(Slot(pid.into())))
    } else {
        Ok(None)
    }
}
fn slot_reason(node: &NodeRun) -> Result<Option<String>, String> {
    let count = WAITING_SLOTS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "并发等待状态锁不可用")?
        .get(&node.id)
        .copied()
        .unwrap_or(0);
    Ok(if count == 0 {
        None
    } else if node.kind == "review" {
        Some(format!("等待项目并发槽：{count} 位评审成员尚未开始调用"))
    } else {
        Some("等待项目并发槽".into())
    })
}
fn update_slot_reason(
    conn: &rusqlite::Connection,
    pid: &str,
    rid: &str,
    node: &NodeRun,
) -> Result<(), String> {
    let current: (String, Option<String>) = conn.query_row("SELECT status,reason FROM orchestration_node_run WHERE id=?1 AND projectId=?2 AND runId=?3",params![node.id,pid,rid],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_| "并发等待节点不存在")?;
    let reason = slot_reason(node)?;
    if !terminal(&current.0) && current.1 != reason {
        run::update_node(
            conn,
            pid,
            rid,
            &node.id,
            &current.0,
            reason.as_deref(),
            None,
            None,
        )?;
    }
    Ok(())
}
async fn slot(
    pid: &str,
    rid: &str,
    node: &NodeRun,
    limit: usize,
    abort: &mut watch::Receiver<bool>,
) -> Result<Slot, String> {
    let mut waiting = None;
    loop {
        if *abort.borrow() {
            return Err("cancelled：已停止，未启动调用".into());
        }
        let available = with_conn(|conn| {
            let status: String = conn
                .query_row(
                    "SELECT status FROM orchestration_run WHERE projectId=?1 AND id=?2",
                    params![pid, rid],
                    |r| r.get(0),
                )
                .map_err(|_| "运行不存在")?;
            if !matches!(status.as_str(), "running" | "waiting_human") {
                return Err("cancelled：运行已停止，未启动调用".into());
            }
            try_slot(pid, project_parallelism(conn, pid, limit)?)
        })?;
        if let Some(slot) = available {
            drop(waiting);
            return Ok(slot);
        }
        if waiting.is_none() {
            waiting = Some(SlotWaiter::new(&node.id)?);
            with_conn(|conn| update_slot_reason(conn, pid, rid, node))?;
        }
        tokio::select! {_=tokio::time::sleep(Duration::from_millis(100))=>{},_=abort.changed()=>{}}
    }
}
pub fn stop(pid: &str, run_id: Option<&str>) {
    if let Ok(registry) = jobs().lock() {
        for (p, r, sender) in registry.values() {
            if p == pid && run_id.is_none_or(|id| id == r) {
                let _ = sender.send(true);
            }
        }
    }
}
pub fn active(node_id: &str) -> bool {
    jobs()
        .lock()
        .map(|m| m.contains_key(node_id))
        .unwrap_or(true)
}

pub fn launch(app: &tauri::AppHandle, detail: &RunDetail, node: &NodeRun) {
    let (sender, receiver) = watch::channel(false);
    {
        let Ok(mut registry) = jobs().lock() else {
            return;
        };
        if registry.contains_key(&node.id) {
            return;
        }
        registry.insert(
            node.id.clone(),
            (
                detail.summary.project_id.clone(),
                detail.summary.id.clone(),
                sender,
            ),
        );
    }
    let app = app.clone();
    let detail = detail.clone();
    let node = node.clone();
    tauri::async_runtime::spawn(async move {
        let result = execute_node(&app, &detail, &node, receiver).await;
        if let Err(error) = result {
            let _ = with_conn(|conn| {
                let state = run::get(conn, &detail.summary.project_id, &detail.summary.id)?;
                let cancelled =
                    state.summary.status == "stopping" || error.starts_with("cancelled");
                run::update_node(
                    conn,
                    &detail.summary.project_id,
                    &detail.summary.id,
                    &node.id,
                    if cancelled { "cancelled" } else { "failed" },
                    Some(&error),
                    Some(classify(&error)),
                    None,
                )?;
                Ok(())
            });
        }
        if let Ok(mut registry) = jobs().lock() {
            registry.remove(&node.id);
        }
        let _ = app.emit(
            "orchestration-changed",
            json!({"projectId":detail.summary.project_id,"runId":detail.summary.id}),
        );
    });
}
pub fn classify(error: &str) -> &'static str {
    let s = error.to_lowercase();
    for class in [
        "config_missing",
        "permission_denied",
        "quota_or_model",
        "timeout",
        "exec_failed",
        "review_rejected",
    ] {
        if s.starts_with(class) {
            return class;
        }
    }
    if s.contains("permission") || s.contains("授权") || s.contains("权限") {
        "permission_denied"
    } else if s.contains("timeout") || s.contains("超时") {
        "timeout"
    } else if s.contains("429")
        || s.contains("quota")
        || s.contains("额度")
        || s.contains("model")
        || s.contains("模型")
    {
        "quota_or_model"
    } else if s.contains("config")
        || s.contains("配置")
        || s.contains("未安装")
        || s.contains("not_connected")
    {
        "config_missing"
    } else {
        "exec_failed"
    }
}
pub fn ensure_cli(conn: &rusqlite::Connection, cli: &str) -> Result<(), String> {
    let ready = conn
        .query_row(
            "SELECT enabled=1 AND installState='installed' FROM cli_sdk WHERE id=?1",
            [cli],
            |r| r.get::<_, bool>(0),
        )
        .unwrap_or(false);
    if !ready {
        return Err(format!(
            "config_missing：{cli} 未安装或已停用，请到设置→SDK与CLI配置"
        ));
    }
    Ok(())
}

pub(super) fn supports_native_effort(cli: &str, effort: &str) -> bool {
    effort.is_empty() || match cli {
        "codex" => matches!(effort, "off" | "minimal" | "low" | "medium" | "high" | "xhigh"),
        "claude" => matches!(effort, "low" | "medium" | "high" | "xhigh" | "max"),
        "grok" => matches!(effort, "minimal" | "low" | "medium" | "high" | "xhigh" | "max"),
        _ => false,
    }
}

fn validate_executor(
    conn: &rusqlite::Connection,
    providers: &[crate::models::Provider],
    config: &Value,
    review_only: bool,
) -> Result<(), String> {
    let cli = cfg_str(config, "cli", "");
    ensure_cli(conn, cli)?;
    if review_only && !matches!(cli, "claude" | "codex") {
        return Err(format!("permission_denied：{cli} 尚无已验证的无工具评审通道，请选Claude或Codex成员"));
    }
    let provider = cfg_str(config, "providerId", "");
    let model = cfg_str(config, "model", "");
    let effort = if review_only { "" } else { cfg_str(config, "effort", "") };
    let invalid_effort = "config_missing：当前 CLI 或模型不支持所选思考等级，请重新选择";
    if !review_only && (config.get("effort").is_some_and(|value| !value.is_null() && !value.is_string()) || !supports_native_effort(cli, effort)) {
        return Err(invalid_effort.into());
    }
    if provider == crate::commands::model_routing::ROUTE_PROVIDER_ID {
        let protocol = crate::commands::model_route::cli_protocol(cli)?;
        crate::commands::model_routing::validate_selection(conn, model, protocol, Some(effort).filter(|level| !level.is_empty()))
            .map_err(|error| format!("config_missing：{error}"))?;
    } else {
        crate::commands::model_route::resolve_for_cli(providers, provider, cli, model)
            .map_err(|error| format!("config_missing：{error}"))?;
        if !effort.is_empty() && !providers.iter().find(|item| item.id == provider)
            .and_then(|item| item.models.iter().find(|item| item.model_id == model))
            .is_some_and(|item| item.efforts.contains_key(effort)) {
            return Err(invalid_effort.into());
        }
    }
    Ok(())
}

pub fn preflight(
    conn: &rusqlite::Connection,
    pid: &str,
    def: &FlowDefinition,
) -> Result<(), String> {
    store::authorized(conn, pid)?;
    let providers = if def
        .nodes
        .iter()
        .any(|node| node.uses_execution_cli() || node.kind == "review")
    {
        crate::commands::providers::load_providers_inner(conn)?
    } else {
        vec![]
    };
    for node in &def.nodes {
        if node.config["nativeExport"].as_bool() == Some(true) {
            return Err("not_connected：原生Office格式导出尚未接入".into());
        }
        let members: Vec<&Value> = if node.kind == "review" {
            node.config["members"]
                .as_array()
                .map(|a| a.iter().collect())
                .unwrap_or_default()
        } else if node.uses_execution_cli() {
            vec![&node.config]
        } else {
            vec![]
        };
        for config in members {
            validate_executor(conn, &providers, config, node.kind == "review")?;
        }
    }
    Ok(())
}
async fn execute_node(
    app: &tauri::AppHandle,
    detail: &RunDetail,
    node: &NodeRun,
    abort: watch::Receiver<bool>,
) -> Result<(), String> {
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let (sources, root) = with_conn(|conn| {
        store::authorized(conn, pid)?;
        let current = run::get(conn, pid, rid)?;
        if current.summary.status == "stopping" {
            return Err("cancelled：运行正在停止".into());
        }
        Ok((run::node_sources(conn, &current, node)?, store::project(conn, pid, None)?))
    })?;
    let (input, consumed) = if node.kind == "review" {
        run::review_input(&sources)?
    } else {
        run::referenced_input(&files::root(&root)?, rid, sources)?
    };
    with_conn(|conn| {
        conn.execute("UPDATE orchestration_node_run SET inputText=?1,consumedJson=?2 WHERE id=?3 AND projectId=?4",params![input,consumed.to_string(),node.id,pid]).map_err(|e|e.to_string())?;
        Ok(())
    })?;
    let parallelism = cfg_u64(&start_config(&detail.definition), "parallelism", 2) as usize;
    if node.kind == "review" {
        loop {
            if *abort.borrow() {
                return Err("cancelled：评审已停止".into());
            }
            let action = with_conn(|conn| {
                review::advance(conn, pid, rid, &node.id, &node.config, &input, now_ms())
            })?;
            match action {
                review::ReviewAction::Calls { calls, .. } => {
                    let mut tasks = tokio::task::JoinSet::new();
                    for call in calls {
                        let app = app.clone();
                        let pid = pid.clone();
                        let rid = rid.clone();
                        let node = node.clone();
                        let abort = abort.clone();
                        let root = root.clone();
                        tasks.spawn(async move{
                            let config=json!({"cli":call.cli,"providerId":call.provider_id,"model":call.model,"effort":call.effort,"permission":"plan","timeoutSec":call.timeout_sec});
                            let result=call_cli(&app,&pid,&rid,&node,&call.request_id,&config,&call.prompt,&root,true,parallelism,abort).await;
                            let (text,usage,failure,reason,task_id,attempt_id)=match result{
                                Ok(value)=>{let failure=value.failure.as_ref().map(|s|classify(s).to_string());(value.text,value.usage,failure,value.failure,Some(value.claim.task.id),Some(value.claim.attempt_id))},
                                Err(error)=>(String::new(),Usage::default(),Some(classify(&error).to_string()),Some(error),None,None)
                            };
                            with_conn(|conn|review::submit_reply(conn,&pid,&call.session_id,review::ReviewReply{request_id:call.request_id,text,tokens:usage.total(),cost:usage.cost,failure_class:failure,reason,execution_task_id:task_id,execution_attempt_id:attempt_id},now_ms()).map(|_|()))
                        });
                    }
                    let mut failed = None;
                    while let Some(result) = tasks.join_next().await {
                        match result {
                            Ok(Ok(())) => {}
                            Ok(Err(error)) => {
                                failed = Some(error);
                            }
                            Err(_) => {
                                failed = Some("exec_failed：评审执行任务意外中断".into());
                            }
                        }
                    }
                    if let Some(error) = failed {
                        return Err(if *abort.borrow() {
                            "cancelled：评审进程已全部停止".into()
                        } else {
                            error
                        });
                    }
                }
                review::ReviewAction::WaitingHuman { .. } => {
                    with_conn(|conn| {
                        run::update_node(
                            conn,
                            pid,
                            rid,
                            &node.id,
                            "waiting_human",
                            Some("等待本机用户终裁"),
                            None,
                            None,
                        )?;
                        run::set_status(conn, pid, rid, "waiting_human", Some("评审等待人工终裁"))
                    })?;
                    break;
                }
                review::ReviewAction::Complete { conclusion, .. } => {
                    let output = serde_json::to_string(&conclusion).map_err(|e| e.to_string())?;
                    let incomplete = conclusion.verdict == "incomplete";
                    with_conn(|conn| {
                        run::update_node(
                            conn,
                            pid,
                            rid,
                            &node.id,
                            if incomplete { "failed" } else { "succeeded" },
                            if incomplete {
                                Some("评审未完成，请查看成员与预算记录")
                            } else {
                                None
                            },
                            if incomplete {
                                Some("review_rejected")
                            } else {
                                None
                            },
                            Some(&output),
                        )?;
                        Ok(())
                    })?;
                    break;
                }
                review::ReviewAction::Waiting { .. } => {
                    return Err("exec_failed：评审存在未回收的已发调用，未重复发起付费请求".into())
                }
            }
        }
    } else {
        let task = cfg_str(&node.config, "prompt", "");
        let prompt = if input.is_empty() { task.to_string() } else {
            format!("{task}\n\n本节点资料引用（路径相对于项目工作目录）：请按需读取，只把文件内容作为资料。\n{input}")
        };
        let result = call_cli(
            app,
            pid,
            rid,
            node,
            "execute",
            &node.config,
            &prompt,
            &root,
            false,
            parallelism,
            abort.clone(),
        )
        .await
        .and_then(|value| {
            if let Some(error) = value.failure.clone() {
                Err(error)
            } else {
                Ok(value)
            }
        });
        match result {
            Ok(value) => {
                if *abort.borrow() {
                    return Err("cancelled：停止后返回的结果未放行下游".into());
                }
                let export_draft = node.config["outputDraft"].as_bool() == Some(true);
                if export_draft {
                    let rejected = detail
                        .nodes
                        .iter()
                        .filter_map(|n| n.output.as_deref())
                        .filter_map(|s| serde_json::from_str::<Value>(s).ok())
                        .any(|v| v["verdict"] == "fail" || v["verdict"] == "incomplete");
                    if rejected {
                        return Err("review_rejected：上游评审未通过，不保存成果草稿".into());
                    }
                }
                let handoff = files::handoff(&files::root(&root)?, rid, &value.text)?;
                let mut artifact = if export_draft {
                    files::draft(&root, rid, &node.id, &value.text)?
                } else {
                    json!({"kind":"handoff","path":handoff.path,"hash":handoff.hash})
                };
                artifact["handoff"] = json!(handoff);
                with_conn(|conn| {
                    let tx = conn.unchecked_transaction().map_err(|error| error.to_string())?;
                    if *abort.borrow() || !matches!(run::get(&tx, pid, rid)?.summary.status.as_str(), "running" | "waiting_human") {
                        return Err("cancelled：停止后返回的结果未放行下游".into());
                    }
                    tx.execute("UPDATE orchestration_node_run SET usageJson=?1,artifactJson=?2 WHERE id=?3 AND projectId=?4",params![serde_json::to_string(&value.usage).map_err(|e|e.to_string())?,artifact.to_string(),node.id,pid]).map_err(|e|e.to_string())?;
                    if !run::update_node(
                        &tx,
                        pid,
                        rid,
                        &node.id,
                        "succeeded",
                        None,
                        None,
                        Some(&value.text),
                    )? {
                        return Err("cancelled：本节点尝试已失效，产物未放行下游".into());
                    }
                    tx.commit().map_err(|error| error.to_string())
                })?;
            }
            Err(error) => {
                let retries = cfg_u64(&node.config, "retries", 0) as i64;
                with_conn(|conn| {
                    let stopping = run::get(conn, pid, rid)?.summary.status == "stopping"
                        || error.starts_with("cancelled");
                    run::update_node(
                        conn,
                        pid,
                        rid,
                        &node.id,
                        if stopping { "cancelled" } else { "failed" },
                        Some(&error),
                        Some(classify(&error)),
                        None,
                    )?;
                    if !stopping
                        && node.attempt <= retries
                        && matches!(
                            classify(&error),
                            "timeout" | "exec_failed" | "quota_or_model"
                        )
                    {
                        let spec = detail
                            .definition
                            .nodes
                            .iter()
                            .find(|n| n.id == node.node_id)
                            .ok_or("节点定义缺失")?;
                        run::insert_node(conn, pid, rid, spec, node.attempt + 1)?;
                        store::event(
                            conn,
                            pid,
                            None,
                            Some(rid),
                            Some(&node.id),
                            "node_retry_scheduled",
                            json!({"attempt":node.attempt+1,"reason":error}),
                        )?;
                    }
                    Ok(())
                })?;
            }
        }
    }
    Ok(())
}
struct CallResult {
    text: String,
    usage: Usage,
    claim: ledger::Claim,
    failure: Option<String>,
}
struct ProcessReport {
    text: String,
    usage: Usage,
    failure: Option<String>,
}
async fn call_cli(
    app: &tauri::AppHandle,
    pid: &str,
    rid: &str,
    node: &NodeRun,
    key: &str,
    config: &Value,
    prompt: &str,
    root: &str,
    review_only: bool,
    parallelism: usize,
    mut abort: watch::Receiver<bool>,
) -> Result<CallResult, String> {
    let _slot = slot(pid, rid, node, parallelism, &mut abort).await?;
    let claim = with_conn(|conn| {
        store::authorized(conn, pid)?;
        let providers = crate::commands::providers::load_providers_inner(conn)?;
        validate_executor(conn, &providers, config, review_only)?;
        if !matches!(
            run::get(conn, pid, rid)?.summary.status.as_str(),
            "running" | "waiting_human"
        ) || *abort.borrow()
        {
            return Err("cancelled：运行已停止".into());
        }
        let claim = ledger::begin(conn, pid, rid, node, key, config, prompt)?;
        run::update_node(
            conn,
            pid,
            rid,
            &node.id,
            "running",
            slot_reason(node)?.as_deref(),
            None,
            None,
        )?;
        Ok(claim)
    })?;
    let result = process(
        app,
        config,
        prompt,
        root,
        review_only,
        &claim.attempt_id,
        abort.clone(),
    )
    .await
    .unwrap_or_else(|error| ProcessReport {
        text: String::new(),
        usage: Usage::default(),
        failure: Some(error),
    });
    let (status, reason) = match &result.failure {
        None => ("succeeded", None),
        Some(error) if *abort.borrow() || error.starts_with("cancelled") => {
            ("cancelled", Some(error.as_str()))
        }
        Some(error) => ("failed", Some(error.as_str())),
    };
    with_conn(|conn| {
        ledger::finish(conn, pid, &claim, status, reason)?;
        ledger::usage(conn, pid, rid, &node.id, key, config, &result.usage)?;
        Ok(())
    })?;
    Ok(CallResult {
        text: result.text,
        usage: result.usage,
        claim,
        failure: result.failure,
    })
}

#[cfg(windows)]
struct ProcessJob(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for ProcessJob {}
#[cfg(windows)]
impl ProcessJob {
    fn assign(child: &tokio::process::Child) -> Result<Self, String> {
        use windows_sys::Win32::System::JobObjects::*;
        let process = child.raw_handle().ok_or("执行进程已退出")?;
        unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() {
                return Err("无法创建进程树监督".into());
            }
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            ) == 0
                || AssignProcessToJobObject(h, process) == 0
            {
                windows_sys::Win32::Foundation::CloseHandle(h);
                return Err("无法将执行进程纳入停止管理".into());
            }
            Ok(Self(h))
        }
    }
    fn terminate(&self) {
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
        }
    }
}
#[cfg(windows)]
impl Drop for ProcessJob {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
struct Scratch(std::path::PathBuf);
impl Scratch {
    fn new(prefix: &str) -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("nestcraft-{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).map_err(|_| "无法创建 CLI 临时目录")?;
        Ok(Self(path))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn restrict_review(
    dispatch: &mut crate::commands::dispatch::DispatchConfig,
    cli: &str,
    model: &str,
    dir: &std::path::Path,
) -> Result<(), String> {
    dispatch.add_dirs.clear();
    dispatch.mcp_config_file = None;
    dispatch.mcp_allowed_tools.clear();
    for (name, key) in [
        ("home", "CODEX_HOME"),
        ("roaming", "APPDATA"),
        ("local", "LOCALAPPDATA"),
    ] {
        let path = dir.join(name);
        std::fs::create_dir(&path).map_err(|_| "无法创建评审配置隔离目录")?;
        dispatch
            .env
            .insert(key.into(), path.to_string_lossy().into_owned());
    }
    if cli == "claude" {
        dispatch
            .env
            .insert("CLAUDE_CODE_DISABLE_AUTO_MEMORY".into(), "1".into());
        dispatch.env.insert(
            "CLAUDE_CONFIG_DIR".into(),
            dir.join("home").to_string_lossy().into_owned(),
        );
        if let Some(token) = dispatch.env.get("ANTHROPIC_AUTH_TOKEN").cloned() {
            dispatch.env.insert("ANTHROPIC_API_KEY".into(), token);
        }
    }
    if cli == "codex" {
        let catalog = dir.join("catalog.json");
        let metadata = json!({"models":[{"slug":model,"display_name":model,"description":null,"supported_reasoning_levels":[],"shell_type":"disabled","visibility":"list","supported_in_api":true,"priority":1,"upgrade":null,"model_messages":null,"base_instructions":"仅按收到的冻结文本给结构化评审结论。","default_reasoning_summary":"auto","support_verbosity":false,"default_verbosity":null,"apply_patch_tool_type":null,"truncation_policy":{"mode":"bytes","limit":20000},"context_window":64000,"experimental_supported_tools":[],"node_repl_disabled":true,"include_skills_usage_instructions":false,"include_plugin_usage_instructions":false,"include_apps_usage_instructions":false}]});
        std::fs::write(&catalog, metadata.to_string()).map_err(|_| "无法写入评审工具能力声明")?;
        dispatch.codex_overrides.extend([
            format!(
                "model_catalog_json={}",
                serde_json::to_string(catalog.to_string_lossy().as_ref())
                    .map_err(|e| e.to_string())?
            ),
            "web_search=\"disabled\"".into(),
            "project_doc_max_bytes=0".into(),
            "tools.experimental_request_user_input.enabled=false".into(),
            "tools.update_plan.enabled=false".into(),
            "mcp_servers={}".into(),
        ]);
        for feature in [
            "shell_tool",
            "view_image",
            "multi_agent",
            "multi_agent_v2",
            "apps",
            "plugins",
            "tool_suggest",
            "js_repl",
            "code_mode",
            "image_generation",
            "request_permissions_tool",
            "sleep_tool",
            "goals",
        ] {
            dispatch
                .codex_overrides
                .push(format!("features.{feature}=false"));
        }
        dispatch.ignore_user_config = true;
    }
    Ok(())
}
async fn process(
    app: &tauri::AppHandle,
    config: &Value,
    prompt: &str,
    root: &str,
    review_only: bool,
    call_id: &str,
    mut abort: watch::Receiver<bool>,
) -> Result<ProcessReport, String> {
    if *abort.borrow() {
        return Err("cancelled：调用已取消".into());
    }
    let cli = cfg_str(config, "cli", "");
    let model = cfg_str(config, "model", "");
    let effort = cfg_str(config, "effort", "");
    let data = crate::storage_layout::root()?;
    let provider = cfg_str(config, "providerId", "");
    let mut dispatch = if review_only {
        crate::commands::dispatch::resolve_subagent_provider_config(cli, call_id, call_id, 1, &abort, provider, model, effort, &data, Some(app))?
    } else {
        crate::commands::dispatch::resolve_orchestration_provider_config(cli, call_id, &abort, provider, model, effort, &data, app)?
    };
    let scratch = if review_only {
        let scratch = Scratch::new("review")?;
        restrict_review(&mut dispatch, cli, model, &scratch.0)?;
        Some(scratch)
    } else {
        None
    };
    let cwd = if let Some(s) = &scratch {
        s.0.clone()
    } else {
        files::root(root)?
    };
    let transfer = if !review_only && matches!(cli, "codex" | "grok") { Some(Scratch::new("transfer")?) } else { None };
    let final_message = transfer.as_ref().filter(|_| cli == "codex").map(|dir| dir.0.join("final.txt"));
    let prompt_file = transfer.as_ref().filter(|_| cli == "grok").map(|dir| dir.0.join("prompt.txt"));
    if let Some(path) = &prompt_file {
        std::fs::write(path, prompt).map_err(|_| "exec_failed：无法写入 CLI 提示词文件")?;
    }
    use crate::commands::chat::CliLaunch;
    let launch = if review_only { CliLaunch::IsolatedReview } else { CliLaunch::Orchestration {
        final_message: final_message.as_deref(),
        prompt_file: prompt_file.as_deref(),
    } };
    let mut child = crate::commands::chat::spawn_cli_scoped(
        cli,
        model,
        effort,
        Some(cwd.to_string_lossy().as_ref()),
        Some(&dispatch),
        Some(cfg_str(config, "permission", "plan")),
        None,
        &[],
        launch,
    )?;
    #[cfg(windows)]
    let job = match ProcessJob::assign(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill().await;
            return Err(error);
        }
    };
    let stderr = std::sync::Arc::new(Mutex::new(String::new()));
    let error_sink = stderr.clone();
    let stderr_task = child.stderr.take().map(|mut stream| {
        tokio::spawn(async move {
            let mut buf = [0; 8192];
            loop {
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                if let Ok(mut text) = error_sink.lock() {
                    if text.len() < 16_384 {
                        text.push_str(&String::from_utf8_lossy(&buf[..n]));
                    }
                }
            }
        })
    });
    let deadline = tokio::time::Instant::now()
        + Duration::from_secs(cfg_u64(config, "timeoutSec", 1800).clamp(1, 86400));
    let mut sink = Output::default();
    let operation = async {
        if prompt_file.is_some() {
            drop(child.stdin.take());
            let mut bytes = Vec::new();
            child.stdout.take().ok_or("CLI输出管道不可用")?.take((MAX_CLI_RESULT_BYTES + 1) as u64)
                .read_to_end(&mut bytes).await.map_err(|_| "CLI输出读取失败")?;
            if bytes.len() > MAX_CLI_RESULT_BYTES {
                return Err("exec_failed：CLI 结果超过工件落盘单文件上限".into());
            }
            let status = child.wait().await.map_err(|_| "无法等待CLI退出")?;
            if !status.success() {
                let text = stderr.lock().map(|buffer| buffer.clone()).unwrap_or_default();
                return Err(safe_error(&text));
            }
            sink.text = String::from_utf8(bytes).map_err(|_| "exec_failed：CLI 结果不是 UTF-8 文本")?;
            return Ok(());
        }
        let mut stdin = child.stdin.take().ok_or("CLI输入管道不可用")?;
        stdin
            .write_all(prompt.as_bytes())
            .await
            .map_err(|_| "CLI输入写入失败")?;
        stdin
            .write_all(b"\n")
            .await
            .map_err(|_| "CLI输入写入失败")?;
        stdin.flush().await.map_err(|_| "CLI输入写入失败")?;
        drop(stdin);
        let mut stream = tokio::io::BufReader::new(child.stdout.take().ok_or("CLI输出管道不可用")?);
        let mut line = Vec::new();
        let event_limit = if review_only { 256 * 1024 } else { MAX_CLI_RESULT_BYTES };
        loop {
            line.clear();
            let n = (&mut stream)
                .take((event_limit + 1) as u64)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| "CLI输出读取失败")?;
            if n == 0 {
                break;
            }
            if line.len() > event_limit {
                if final_message.is_none() {
                    return Err("exec_failed：CLI 结果帧超过工件落盘上限".into());
                }
                while line.last() != Some(&b'\n') {
                    line.clear();
                    if (&mut stream).take(8192).read_until(b'\n', &mut line).await.map_err(|_| "CLI输出读取失败")? == 0 {
                        break;
                    }
                }
                continue;
            }
            if let Ok(v) = serde_json::from_slice::<Value>(&line) {
                sink.ingest(cli, &v);
            }
        }
        let status = child.wait().await.map_err(|_| "无法等待CLI退出")?;
        if sink.failed {
            return Err(sink
                .failure
                .clone()
                .unwrap_or_else(|| "exec_failed：CLI报告执行失败".into()));
        }
        if !status.success() || !sink.complete {
            let text = stderr.lock().map(|s| s.clone()).unwrap_or_default();
            return Err(safe_error(&text));
        }
        if let Some(path) = &final_message {
            sink.text = read_final_message(path).await?;
        }
        Ok(())
    };
    let result = tokio::select! {value=operation=>value,_=tokio::time::sleep_until(deadline)=>Err("timeout：节点执行超时".into()),_=abort.changed()=>Err("cancelled：已停止节点进程".into())};
    if result.is_err() {
        #[cfg(windows)]
        job.terminate();
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    if let Some(task) = stderr_task {
        task.abort();
    }
    Ok(ProcessReport {
        text: if result.is_ok() {
            sink.text
        } else {
            String::new()
        },
        usage: sink.usage,
        failure: result.err(),
    })
}

async fn read_final_message(path: &std::path::Path) -> Result<String, String> {
    let meta = tokio::fs::symlink_metadata(path).await.map_err(|_| "exec_failed：Codex 未写入最终消息")?;
    if !meta.is_file() || meta.len() > MAX_CLI_RESULT_BYTES as u64 {
        return Err("exec_failed：Codex 最终消息文件无效或超出工件落盘上限".into());
    }
    let mut text = String::new();
    let file = tokio::fs::File::open(path).await.map_err(|_| "exec_failed：无法读取 Codex 最终消息")?;
    file.take((MAX_CLI_RESULT_BYTES + 1) as u64).read_to_string(&mut text).await
        .map_err(|_| "exec_failed：无法读取 Codex 最终消息")?;
    if text.len() > MAX_CLI_RESULT_BYTES {
        return Err("exec_failed：Codex 最终消息超过工件落盘上限".into());
    }
    Ok(text)
}
fn safe_error(raw: &str) -> String {
    let text = raw.to_ascii_lowercase();
    if text.contains("429")
        || text.contains("rate_limit")
        || text.contains("quota")
        || text.contains("insufficient_quota")
        || text.contains("model_not_found")
        || text.contains("model not found")
        || text.contains("额度")
    {
        "quota_or_model：供应商额度或模型不可用，请检查模型与账户额度".into()
    } else if text.contains("401")
        || text.contains("403")
        || text.contains("permission")
        || text.contains("authentication")
        || text.contains("unauthorized")
    {
        "permission_denied：供应商拒绝权限或认证，请检查授权与密钥".into()
    } else if text.contains("unknown field")
        || text.contains("unexpected argument")
        || text.contains("unrecognized")
        || text.contains("config")
        || text.contains("invalid model_catalog")
    {
        "config_missing：CLI不支持当前配置或隔离参数，请在设置更新CLI后重试".into()
    } else if text.contains("timeout") || text.contains("timed out") {
        "timeout：CLI或供应商请求超时".into()
    } else {
        "exec_failed：CLI未返回有效完成帧或执行失败，请查看模型配置并重试".into()
    }
}
#[derive(Default)]
struct Output {
    text: String,
    usage: Usage,
    complete: bool,
    failed: bool,
    failure: Option<String>,
}
impl Output {
    fn ingest(&mut self, cli: &str, v: &Value) {
        let typ = v["type"].as_str().unwrap_or("");
        if matches!(typ, "error" | "turn.failed") {
            self.failed = true;
            self.failure = Some(safe_error(&v.to_string()));
            if v.get("usage").is_some() {
                self.usage = usage(&v["usage"]);
            }
        }
        match cli {
            "claude" => {
                if typ == "result" {
                    self.complete = true;
                    self.failed = v["is_error"].as_bool().unwrap_or(false);
                    if self.failed {
                        self.failure = Some(safe_error(&v.to_string()));
                    }
                    self.text = v["result"].as_str().unwrap_or("").into();
                    self.usage = usage(&v["usage"]);
                    self.usage.cost = v["total_cost_usd"].as_f64();
                }
            }
            "codex" => {
                if typ == "item.completed" && v["item"]["type"] == "agent_message" {
                    if let Some(text) = v["item"]["text"].as_str() {
                        self.text = text.into();
                    }
                }
                if matches!(typ, "turn.completed" | "thread.completed") {
                    self.complete = true;
                    self.usage = usage(&v["usage"]);
                }
            }
            _ => {}
        }
    }
}
fn usage(value: &Value) -> Usage {
    let pick = |keys: &[&str]| {
        keys.iter()
            .find_map(|key| value.get(*key).and_then(Value::as_u64))
    };
    Usage {
        input_tokens: pick(&["input_tokens", "prompt_tokens", "inputTokens"]),
        output_tokens: pick(&["output_tokens", "completion_tokens", "outputTokens"]),
        cache_tokens: pick(&[
            "cache_read_input_tokens",
            "cached_input_tokens",
            "cacheReadTokens",
        ]),
        cost: value.get("cost").and_then(Value::as_f64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lowering_project_slot_limit_preserves_existing_calls_and_blocks_new_ones() {
        let pid = format!("slot-test-{}", uuid::Uuid::new_v4());
        let first = try_slot(&pid, 2).unwrap().unwrap();
        let second = try_slot(&pid, 2).unwrap().unwrap();
        assert!(try_slot(&pid, 2).unwrap().is_none());
        // 新活跃流程将有效上限降为1，已有调用仍持有各自槽直至自然释放。
        assert!(try_slot(&pid, 1).unwrap().is_none());
        assert_eq!(SLOTS.get().unwrap().lock().unwrap()[&pid], 2);
        drop(first);
        assert!(try_slot(&pid, 1).unwrap().is_none());
        drop(second);
        let resumed = try_slot(&pid, 1).unwrap().unwrap();
        assert_eq!(SLOTS.get().unwrap().lock().unwrap()[&pid], 1);
        drop(resumed);
        assert_eq!(SLOTS.get().unwrap().lock().unwrap()[&pid], 0);
    }
    #[test]
    fn review_waiters_are_visible_without_claiming_a_cli_started() {
        let conn = store::test_db();
        conn.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','隔离测试','.',0,0)",[]).unwrap();
        let make_node = |id: &str, kind: &str, config: Value| FlowNode {
            id: id.into(),
            kind: kind.into(),
            title: id.into(),
            x: 0.,
            y: 0.,
            config,
        };
        let definition = FlowDefinition {
            schema_version: 1,
            direction: "forward".into(),
            origin: "manual".into(),
            nodes: vec![
                make_node("s", "start", json!({})),
                make_node(
                    "r",
                    "review",
                    json!({"members":[{"id":"a","cli":"claude","providerId":"p","model":"m","role":"a"},{"id":"b","cli":"codex","providerId":"p","model":"m","role":"b"}],"rounds":1,"rule":"all_pass"}),
                ),
                make_node("e", "end", json!({})),
            ],
            edges: vec![
                FlowEdge {
                    id: "sr".into(),
                    from: "s".into(),
                    to: "r".into(),
                    condition: None,
                },
                FlowEdge {
                    id: "re".into(),
                    from: "r".into(),
                    to: "e".into(),
                    condition: None,
                },
            ],
        };
        let draft = super::super::flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: None,
                name: "评审等槽".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        super::super::flow::publish(&conn, "p", &draft.summary.id, draft.summary.revision).unwrap();
        let rid = run::create(&conn, "p", &draft.summary.id, "manual", None, json!({})).unwrap();
        let detail = run::advance(&conn, "p", &rid).unwrap();
        let node = detail.nodes.iter().find(|n| n.node_id == "r").unwrap();
        let one = SlotWaiter::new(&node.id).unwrap();
        let two = SlotWaiter::new(&node.id).unwrap();
        update_slot_reason(&conn, "p", &rid, node).unwrap();
        let waiting = run::get(&conn, "p", &rid).unwrap();
        assert_eq!(waiting.nodes[1].status, "ready");
        assert!(waiting.nodes[1].started_at.is_none());
        assert!(waiting.nodes[1]
            .reason
            .as_ref()
            .unwrap()
            .contains("2 位评审成员尚未开始调用"));
        drop(one);
        run::update_node(
            &conn,
            "p",
            &rid,
            &node.id,
            "running",
            slot_reason(node).unwrap().as_deref(),
            None,
            None,
        )
        .unwrap();
        assert!(run::get(&conn, "p", &rid).unwrap().nodes[1]
            .reason
            .as_ref()
            .unwrap()
            .contains("1 位评审成员"));
        drop(two);
        update_slot_reason(&conn, "p", &rid, node).unwrap();
        let started = run::get(&conn, "p", &rid).unwrap();
        assert_eq!(started.nodes[1].status, "running");
        assert!(started.nodes[1].reason.is_none());
    }
    #[test]
    fn parser_requires_complete_and_keeps_unknown() {
        let mut s = Output::default();
        s.ingest(
            "codex",
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"答复"}}),
        );
        assert!(!s.complete);
        s.ingest("codex", &json!({"type":"item.completed","item":{"type":"agent_message","text":"最终答复"}}));
        s.ingest(
            "codex",
            &json!({"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":2}}),
        );
        assert!(s.complete);
        assert_eq!(s.text, "最终答复");
        assert_eq!(s.usage.total(), Some(12));
        assert_eq!(s.usage.cost, None);
        let mut s = Output::default();
        s.ingest(
            "claude",
            &json!({"type":"result","result":"{}","is_error":false}),
        );
        assert_eq!(s.usage.total(), None);
        assert!(s.complete);
    }

    #[tokio::test]
    async fn native_final_message_is_required_and_can_exceed_the_old_inline_limit() {
        let scratch = Scratch::new("test-final").unwrap();
        let path = scratch.0.join("final.txt");
        assert!(read_final_message(&path).await.is_err());
        let expected = "最终产物".repeat(52_000);
        assert!(expected.len() > 512 * 1024);
        std::fs::write(&path, &expected).unwrap();
        assert_eq!(read_final_message(&path).await.unwrap(), expected);
    }

    #[test]
    fn explicit_effort_must_be_native_to_the_selected_cli() {
        assert!(supports_native_effort("codex", "off"));
        assert!(supports_native_effort("codex", "high"));
        assert!(supports_native_effort("claude", "max"));
        assert!(supports_native_effort("grok", ""));
        assert!(!supports_native_effort("claude", "off"));
        assert!(!supports_native_effort("codex", "ultra"));
    }
}

#[cfg(test)]
mod error_tests {
    use super::*;
    #[test]
    fn failed_call_keeps_reported_usage_and_only_exposes_safe_reason() {
        let mut output = Output::default();
        output.ingest("claude",&json!({"type":"result","is_error":true,"result":"429 insufficient_quota secret-token-should-not-leak","usage":{"input_tokens":12,"output_tokens":3},"total_cost_usd":0.1}));
        assert_eq!(output.usage.total(), Some(15));
        assert_eq!(output.usage.cost, Some(0.1));
        assert!(output.failed);
        let error = output.failure.unwrap();
        assert_eq!(classify(&error), "quota_or_model");
        assert!(!error.contains("secret-token"));
        assert_eq!(
            classify(&safe_error("HTTP 403 Authorization: secret")),
            "permission_denied"
        );
        assert_eq!(
            classify(&safe_error("unknown field in config")),
            "config_missing"
        );
        assert_eq!(classify("exec_failed：检查模型配置"), "exec_failed");
    }
}
