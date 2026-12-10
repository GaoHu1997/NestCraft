//! 应用内节点监督：短锁领取/回写，长进程等待在锁外；停止回收整棵进程树。
use super::{files, ledger, reverse_default, review, run, scope, store, types::*, with_conn};
use crate::models::now_ms;
use rusqlite::params;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::Emitter;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt},
    sync::watch,
};

const MAX_CLI_RESULT_BYTES: usize = 16 * 1024 * 1024;
/// 节点内产物修正次数（首次生成不计）。与业务验收轮数、网络技术重试分开。
const DEFAULT_MAX_ARTIFACT_REPAIRS: u64 = 2;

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
    deadline: Option<tokio::time::Instant>,
    abort: &mut watch::Receiver<bool>,
) -> Result<Slot, String> {
    let mut waiting = None;
    loop {
        if *abort.borrow() {
            return Err("cancelled：已停止，未启动调用".into());
        }
        if deadline.is_some_and(|deadline| tokio::time::Instant::now() >= deadline) {
            return Err("timeout：节点执行截止时间已到，未取得并发槽".into());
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
                if node.kind == "review" {
                    let _ = run::interrupt_review_partitions(
                        conn,
                        &detail.summary.project_id,
                        &detail.summary.id,
                        &node.id,
                    );
                }
                // 验收技术失败必须在本次节点结束时结算 launch；否则 currentLaunch
                // 会一直停在 running，界面看不到真实失败。修复耗尽当次即 exhausted。
                let acceptance_node = reverse_default::is_default(&detail.definition)
                    && node.node_id == "r11_accept"
                    && cfg_str(&node.config, "reverseOutput", "") == run::ACCEPTANCE_PORT;
                if acceptance_node {
                    let repair_exhausted = error.starts_with("acceptance_report_repair_exhausted")
                        || error.starts_with("reverse_artifact_repair_exhausted");
                    if let Err(settle_error) = run::settle_acceptance_failure(
                        conn,
                        &detail.summary.project_id,
                        &detail.summary.id,
                        &node.id,
                        &error,
                        repair_exhausted,
                        cancelled,
                    ) {
                        let _ = store::event(
                            conn,
                            &detail.summary.project_id,
                            None,
                            Some(&detail.summary.id),
                            Some(&node.id),
                            "acceptance_settle_failed",
                            json!({"reason":settle_error}),
                        );
                    }
                }
                let (status, failure) = terminal_error(cancelled, &error);
                run::update_node(
                    conn,
                    &detail.summary.project_id,
                    &detail.summary.id,
                    &node.id,
                    status,
                    Some(&error),
                    failure,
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

/// 停止调用产生的错误属于取消回执，不作为节点执行故障分类。
fn terminal_error(cancelled: bool, error: &str) -> (&'static str, Option<&'static str>) {
    if cancelled {
        ("cancelled", None)
    } else {
        ("failed", Some(classify(error)))
    }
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
    effort.is_empty()
        || match cli {
            "codex" => matches!(
                effort,
                "off" | "minimal" | "low" | "medium" | "high" | "xhigh"
            ),
            "claude" => matches!(effort, "low" | "medium" | "high" | "xhigh" | "max"),
            "grok" => matches!(
                effort,
                "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ),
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
        return Err(format!(
            "permission_denied：{cli} 尚无已验证的无工具评审通道，请选Claude或Codex成员"
        ));
    }
    let provider = cfg_str(config, "providerId", "");
    let model = cfg_str(config, "model", "");
    let effort = cfg_str(config, "effort", "");
    let invalid_effort = "config_missing：当前 CLI 或模型不支持所选思考等级，请重新选择";
    if config
            .get("effort")
            .is_some_and(|value| !value.is_null() && !value.is_string())
            || !supports_native_effort(cli, effort)
    {
        return Err(invalid_effort.into());
    }
    if provider == crate::commands::model_routing::ROUTE_PROVIDER_ID {
        let protocol = crate::commands::model_route::cli_protocol(cli)?;
        crate::commands::model_routing::validate_selection(
            conn,
            model,
            protocol,
            Some(effort).filter(|level| !level.is_empty()),
        )
        .map_err(|error| format!("config_missing：{error}"))?;
    } else {
        crate::commands::model_route::resolve_for_cli(providers, provider, cli, model)
            .map_err(|error| format!("config_missing：{error}"))?;
        if !effort.is_empty()
            && !providers
                .iter()
                .find(|item| item.id == provider)
                .and_then(|item| item.models.iter().find(|item| item.model_id == model))
                .is_some_and(|item| item.efforts.contains_key(effort))
        {
            return Err(invalid_effort.into());
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "cr143_runtime_tests.rs"]
mod cr143_runtime_tests;

pub fn preflight(
    conn: &rusqlite::Connection,
    pid: &str,
    def: &FlowDefinition,
) -> Result<(), String> {
    store::authorized(conn, pid)?;
    preflight_current(conn, pid, def)
}
pub fn preflight_current(
    conn: &rusqlite::Connection,
    pid: &str,
    def: &FlowDefinition,
) -> Result<(), String> {
    let root = store::project(conn, pid, None)?;
    files::root(&root)?;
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
        if let Some(reason) = super::flow::result_action_blocker(&node.config) {
            return Err(format!("not_connected：节点「{}」：{reason}", node.title));
        }
        configured_input(&node.config, "")
            .map_err(|error| format!("节点「{}」：{error}", node.title))?;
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
            validate_executor(conn, &providers, config, node.kind == "review")
                .map_err(|error| format!("节点「{}」：{error}", node.title))?;
        }
    }
    Ok(())
}
fn exec_prompt_with_shard_instruction(
    official_reverse: bool,
    node: &NodeRun,
    upstream: &[NodeRun],
    mut prompt: String,
) -> String {
    if !official_reverse {
        return prompt;
    }
    if let Some(instruction) = reverse_default::shard_surface_id_instruction(node, upstream) {
        prompt.push_str("\n\n表面编号约束（宿主注入）\n");
        prompt.push_str(&instruction);
    }
    prompt
}

fn frozen_source_instruction(source_index: Option<&str>) -> String {
    let Some(source_index) = source_index else {
        return String::new();
    };
    format!(
        "\n\n宿主冻结源码索引\n只读文件：{source_index}。证据行号必须按 files[].totalLines 的真实值核对，行号从 1 起且含端点；禁止自动截行、越界或引用清单外路径。"
    )
}

/// 是否读取冻结源码由运行快照决定，与节点的原生权限档位无关。
/// 每次尝试独立投影，节点写入不会污染启动快照或其它尝试。
fn source_execution_root(node: &NodeRun, snapshots: &Value) -> Result<Option<Scratch>, String> {
    if node.kind == "review" || snapshots["__sourceScope"]["snapshotId"].as_str().is_none() {
        return Ok(None);
    }
    let scratch = Scratch::new("reverse-source")?;
    scope::project_snapshot(
        &snapshots["__sourceScope"],
        &snapshots["__reverseSources"],
        &scratch.0,
    )?;
    if reverse_default::writes_artifacts(&node.config) {
        files::ensure_directory(
            &scratch.0,
            std::path::Path::new(reverse_default::ARTIFACT_DIRECTORY),
        )?;
    }
    Ok(Some(scratch))
}

/// 配置说明与引用取自同一份不可变 NodeRun，保存到 inputText 后交给真实 CLI。
fn configured_node_input(node: &NodeRun, input: &str) -> Result<String, String> {
    configured_input(&node.config, input)
}

fn configured_input(config: &Value, input: &str) -> Result<String, String> {
    let mut sections = vec![];
    for (field, label) in [
        ("input", "输入资料说明"),
        ("reference", "参考信息"),
        ("outputLabel", "预期输出结果"),
    ] {
        match config.get(field) {
            Some(Value::String(value)) if !value.trim().is_empty() => {
                sections.push(format!("{label}：\n{value}"));
            }
            Some(Value::String(_)) | Some(Value::Null) | None => {}
            _ => return Err(format!("config_missing：节点{label}必须是文本")),
        }
    }
    if !input.is_empty() {
        sections.push(input.to_string());
    }
    let text = sections.join("\n\n");
    if text.len() > 512 * 1024 {
        return Err("config_missing：节点资料说明和引用合计超出512KiB，请缩小本节点输入".into());
    }
    Ok(text)
}

#[derive(Default)]
struct UsageAccumulator {
    total: Usage,
    seen: bool,
}

impl UsageAccumulator {
    fn add(&mut self, usage: &Usage) {
        if !self.seen {
            self.total = usage.clone();
            self.seen = true;
            return;
        }
        let add = |left: Option<u64>, right: Option<u64>| match (left, right) {
            (Some(left), Some(right)) => Some(left.saturating_add(right)),
            _ => None,
        };
        self.total.input_tokens = add(self.total.input_tokens, usage.input_tokens);
        self.total.output_tokens = add(self.total.output_tokens, usage.output_tokens);
        self.total.cache_tokens = add(self.total.cache_tokens, usage.cache_tokens);
        self.total.cost = match (self.total.cost, usage.cost) {
            (Some(left), Some(right)) => Some(left + right),
            _ => None,
        };
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RepairTerminal {
    Validated,
    Exhausted,
    Cancelled,
    Budget,
    Technical,
}

impl RepairTerminal {
    fn as_str(self) -> &'static str {
        match self {
            Self::Validated => "validated",
            Self::Exhausted => "exhausted",
            Self::Cancelled => "cancelled",
            Self::Budget => "budget_exhausted",
            Self::Technical => "technical_failure",
        }
    }
}

pub(super) struct RepairProduced {
    pub(super) files: Vec<(String, String)>,
    pub(super) originals: Vec<Value>,
    pub(super) usage: Usage,
    pub(super) process_failure: Option<String>,
}

#[derive(Clone)]
pub(super) struct RepairAttemptRecord {
    pub attempt: u64,
    pub kind: &'static str,
    pub status: &'static str,
    pub originals: Vec<Value>,
    pub diagnostics: Value,
    pub usage: Usage,
    pub process_failure: Option<String>,
    pub started_at: i64,
    pub ended_at: i64,
}

impl RepairAttemptRecord {
    fn value(&self) -> Value {
        json!({
            "attempt":self.attempt,
            "kind":self.kind,
            "status":self.status,
            "originals":self.originals,
            "diagnostics":self.diagnostics,
            "usage":self.usage,
            "processFailure":self.process_failure,
            "startedAt":self.started_at,
            "endedAt":self.ended_at
        })
    }
}

pub(super) struct RepairOutcome<T> {
    pub result: Result<T, String>,
    pub records: Vec<RepairAttemptRecord>,
    pub usage: Usage,
    pub repairs: u64,
    pub terminal: RepairTerminal,
    pub last_files: Vec<(String, String)>,
}

fn repair_stop_terminal(error: &str) -> RepairTerminal {
    if error.starts_with("cancelled") {
        RepairTerminal::Cancelled
    } else if error.starts_with("timeout") {
        RepairTerminal::Budget
    } else {
        RepairTerminal::Technical
    }
}

/// 只有可机器定位的产物错误才进入同节点内容修正。权限、取消、输入／快照漂移、
/// 运行预算、进程与读取失败、无报告都按技术失败处理，不伪装成业务问题。
pub(super) fn repairable_artifact_error(error: &str) -> bool {
    if error.starts_with("cancelled")
        || error.starts_with("timeout")
        || error.starts_with("permission_denied")
        || error.starts_with("config_missing")
        || error.starts_with("quota_or_model")
        || error.starts_with("exec_failed")
        || error.starts_with("review_rejected")
        || error.starts_with("reverse_artifact_missing")
        || error.starts_with("acceptance_report_missing")
        || error.contains("SOURCE_SCOPE_CHANGED")
        || error.contains("acceptance_snapshot_mismatch")
        || error.contains("acceptance_candidate_changed")
        || error.contains("acceptance_candidate_mismatch")
        || error.contains("acceptance_round_binding_mismatch")
        || error.contains("acceptance_round_limit_mismatch")
        || error.contains("acceptance_retry_exhausted")
        || error.contains("引用了其他源码快照")
        || error.contains("缺少同代冻结源码证据清单")
        || error.contains("超过 2 MiB")
    {
        return false;
    }
    error.starts_with("reverse_artifact_invalid") || error.starts_with("acceptance_report_invalid")
}

/// 可测试的异步产物修正状态机。produce 负责读取/调用并封存每次原件，validate
/// 只做严格校验，diagnose 生成一次汇总的精确诊断；主循环负责修正次数、累计
/// 用量、原始截止时间与取消边界。测试可直接注入真实校验逻辑，不依赖 Tauri。
pub(super) async fn run_artifact_repair<T, P, PF, V, D>(
    max_repairs: u64,
    abort: watch::Receiver<bool>,
    deadline: tokio::time::Instant,
    mut produce: P,
    mut validate: V,
    mut diagnose: D,
) -> RepairOutcome<T>
where
    P: FnMut(u64, &Value, &[Value]) -> PF,
    PF: std::future::Future<Output = Result<RepairProduced, String>>,
    V: FnMut(&[(String, String)]) -> Result<T, String>,
    D: FnMut(&[(String, String)], &str) -> Value,
{
    let mut records: Vec<RepairAttemptRecord> = Vec::new();
    let mut usage = UsageAccumulator::default();
    let mut repairs = 0u64;
    let mut attempt = 0u64;
    let mut last_diagnostics = Value::Null;
    let mut last_originals: Vec<Value> = Vec::new();
    let mut last_files: Vec<(String, String)> = Vec::new();
    loop {
        let started_at = now_ms();
        if *abort.borrow() {
            let error = "cancelled：产物修正已停止".to_string();
            records.push(RepairAttemptRecord {
                attempt,
                kind: if attempt == 0 { "initial" } else { "repair" },
                status: "cancelled",
                originals: last_originals.clone(),
                diagnostics: json!({"validationError":error}),
                usage: Usage::default(),
                process_failure: None,
                started_at,
                ended_at: now_ms(),
            });
            return RepairOutcome {
                result: Err(error),
                records,
                usage: usage.total,
                repairs,
                terminal: RepairTerminal::Cancelled,
                last_files,
            };
        }
        if tokio::time::Instant::now() >= deadline {
            let error = "timeout：节点执行截止时间已到，未继续产物修正".to_string();
            records.push(RepairAttemptRecord {
                attempt,
                kind: if attempt == 0 { "initial" } else { "repair" },
                status: "budget_exhausted",
                originals: last_originals.clone(),
                diagnostics: json!({"validationError":error}),
                usage: Usage::default(),
                process_failure: None,
                started_at,
                ended_at: now_ms(),
            });
            return RepairOutcome {
                result: Err(error),
                records,
                usage: usage.total,
                repairs,
                terminal: RepairTerminal::Budget,
                last_files,
            };
        }
        let produced = match produce(attempt, &last_diagnostics, &last_originals).await {
            Ok(produced) => produced,
            Err(error) => {
                let terminal = repair_stop_terminal(&error);
                records.push(RepairAttemptRecord {
                    attempt,
                    kind: if attempt == 0 { "initial" } else { "repair" },
                    status: terminal.as_str(),
                    originals: last_originals.clone(),
                    diagnostics: json!({"validationError":error}),
                    usage: Usage::default(),
                    process_failure: None,
                    started_at,
                    ended_at: now_ms(),
                });
                return RepairOutcome {
                    result: Err(error),
                    records,
                    usage: usage.total,
                    repairs,
                    terminal,
                    last_files,
                };
            }
        };
        usage.add(&produced.usage);
        last_originals = produced.originals.clone();
        last_files = produced.files.clone();
        match validate(&produced.files) {
            Ok(value) => {
                records.push(RepairAttemptRecord {
                    attempt,
                    kind: if attempt == 0 { "initial" } else { "repair" },
                    status: "validated",
                    originals: produced.originals,
                    diagnostics: Value::Null,
                    usage: produced.usage,
                    process_failure: produced.process_failure,
                    started_at,
                    ended_at: now_ms(),
                });
                return RepairOutcome {
                    result: Ok(value),
                    records,
                    usage: usage.total,
                    repairs,
                    terminal: RepairTerminal::Validated,
                    last_files,
                };
            }
            Err(error) => {
                let diagnostics = diagnose(&produced.files, &error);
                let repairable = repairable_artifact_error(&error);
                let exhausted = repairable && attempt >= max_repairs;
                records.push(RepairAttemptRecord {
                    attempt,
                    kind: if attempt == 0 { "initial" } else { "repair" },
                    status: if !repairable {
                        "technical_failure"
                    } else if exhausted {
                        "exhausted"
                    } else {
                        "validation_failed"
                    },
                    originals: produced.originals,
                    diagnostics: diagnostics.clone(),
                    usage: produced.usage,
                    process_failure: produced.process_failure,
                    started_at,
                    ended_at: now_ms(),
                });
                last_diagnostics = diagnostics;
                if !repairable {
                    return RepairOutcome {
                        result: Err(error),
                        records,
                        usage: usage.total,
                        repairs,
                        terminal: RepairTerminal::Technical,
                        last_files,
                    };
                }
                if exhausted {
                    return RepairOutcome {
                        result: Err(format!("artifact_repair_exhausted：{error}")),
                        records,
                        usage: usage.total,
                        repairs,
                        terminal: RepairTerminal::Exhausted,
                        last_files,
                    };
                }
                repairs += 1;
                attempt += 1;
            }
        }
    }
}

fn archive_artifact_attempt(
    project_root: &std::path::Path,
    workspace: &std::path::Path,
    run_id: &str,
    attempt: u64,
    files: &[(String, String)],
) -> Result<Vec<Value>, String> {
    let staged = files::stage_repair_originals(workspace, attempt, files)?;
    let staged_directory = staged["directory"].as_str().unwrap_or("");
    let mut originals = Vec::with_capacity(files.len());
    for (name, body) in files {
        let archived = files::handoff(project_root, run_id, body)?;
        originals.push(json!({
            "name":name,
            "handoff":archived,
            "byteLength":body.len(),
            "sha256":store::hash(body),
            "stagedDirectory":staged_directory
        }));
    }
    Ok(originals)
}

fn build_artifact_repair_prompt(
    task: &str,
    input: &str,
    attempt: u64,
    max_repairs: u64,
    diagnostics: &Value,
    diagnostics_path: &str,
    originals: &[Value],
    source_index: Option<&str>,
) -> String {
    let mut original_lines = Vec::with_capacity(originals.len());
    for original in originals {
        original_lines.push(format!(
            "- {} → {}/{}（sha256 {}）",
            original["name"].as_str().unwrap_or(""),
            original["stagedDirectory"].as_str().unwrap_or(""),
            original["name"].as_str().unwrap_or(""),
            original["sha256"].as_str().unwrap_or("")
        ));
    }
    let diagnostics_text =
        serde_json::to_string_pretty(diagnostics).unwrap_or_else(|_| diagnostics.to_string());
    let diagnostics_inline = if diagnostics_text.len() <= 96 * 1024 {
        diagnostics_text
    } else {
        format!(
            "完整诊断超过 96 KiB（{} 字节），未内联截断；必须读取 {diagnostics_path} 并逐项修正。",
            diagnostics_text.len()
        )
    };
    let input_section = if input.is_empty() {
        String::new()
    } else {
        format!("\n\n本节点资料引用（路径相对于当前工作目录）：\n{input}")
    };
    format!(
        "你正在执行同一节点的产物修正（第 {attempt}/{max_repairs} 次修正）。\n\
只修正本次输出；不要重新扫描全仓，不要改写冻结源码、上游候选、验收轮次绑定或输入引用；不得自动截行、扩大源码范围或降低校验标准。\n\n\
本次原件已封存为只读副本（仍可通过同一工作区核对）：\n{}\n\n\
精确校验诊断文件：{diagnostics_path}\n{}\n\n\
原任务：\n{task}{input_section}{}",
        original_lines.join("\n"),
        diagnostics_inline,
        frozen_source_instruction(source_index)
    )
}

struct PreparedFileOutput {
    text: String,
    report: Option<Value>,
}

fn prepare_file_output(
    node: &NodeRun,
    files: &[(String, String)],
    snapshots: &Value,
    detail: &RunDetail,
) -> Result<PreparedFileOutput, String> {
    if cfg_str(&node.config, "reverseOutput", "") == run::ACCEPTANCE_PORT {
        let (text, report) = run::acceptance_output(node, files, snapshots, detail)?;
        Ok(PreparedFileOutput {
            text,
            report: Some(report),
        })
    } else {
        let text =
            reverse_default::collect_workspace_output(node, files, snapshots, &detail.nodes)?;
        Ok(PreparedFileOutput { text, report: None })
    }
}

fn repair_projection<T>(outcome: &RepairOutcome<T>, deadline_at: i64) -> Value {
    let status = match outcome.terminal {
        RepairTerminal::Validated if outcome.repairs > 0 => "repaired",
        other => other.as_str(),
    };
    let last_diagnostics = outcome
        .records
        .iter()
        .rev()
        .find(|record| !record.diagnostics.is_null())
        .map(|record| record.diagnostics.clone())
        .unwrap_or(Value::Null);
    json!({
        "status":status,
        "attempt":outcome.repairs,
        "maxAttempts":DEFAULT_MAX_ARTIFACT_REPAIRS,
        "deadlineAt":deadline_at,
        "diagnostics":last_diagnostics,
        "originals":outcome.records.last().map(|record| record.originals.clone()).unwrap_or_default(),
        "usage":outcome.usage,
        "history":outcome.records.iter().map(RepairAttemptRecord::value).collect::<Vec<_>>()
    })
}

/// 一次汇总所有可解析产物的结构、路径与证据行范围错误。JSON 语法错误单独给出
/// 文件名、行列；证据错误给出文件、JSON 路径、实际值与允许范围。不做自动截行，
/// 也不从错误文本里正则抽取业务问题。
fn artifact_diagnostics(files: &[(String, String)], snapshots: &Value, error: &str) -> Value {
    let ledger = snapshots["__reverseSources"]
        .as_object()
        .or_else(|| snapshots["__sourceScope"]["evidenceFiles"].as_object());
    let has_result = files.iter().any(|(name, _)| name == "result.json");
    let has_pages = files.iter().any(|(name, _)| name.starts_with("page-"));
    let has_acceptance = files
        .iter()
        .any(|(name, _)| name.starts_with("acceptance-"));
    let mut layout = Vec::new();
    if has_result && files.len() > 1 {
        layout.push(json!({"reason":"single_and_paged_outputs_mixed","files":files.iter().map(|(name,_)|name.clone()).collect::<Vec<_>>()}));
    }
    if has_pages && has_acceptance {
        layout.push(json!({"reason":"requirement_and_acceptance_pages_mixed"}));
    }
    let expected_prefix = if has_acceptance {
        "acceptance"
    } else if has_pages {
        "page"
    } else {
        ""
    };
    if !expected_prefix.is_empty() {
        for (index, (name, _)) in files.iter().enumerate() {
            let expected = format!("{expected_prefix}-{:03}.json", index + 1);
            if name != &expected {
                layout.push(json!({
                    "file":name,
                    "expected":expected,
                    "reason":"page_sequence_gap_or_unexpected_name"
                }));
            }
        }
    } else if !has_result {
        layout.push(json!({
            "reason":"missing_result_json",
            "files":files.iter().map(|(name,_)|name.clone()).collect::<Vec<_>>()
        }));
    }
    let mut syntax = Vec::new();
    let mut parsed = Vec::new();
    for (name, body) in files {
        match serde_json::from_str::<Value>(body) {
            Ok(value) => parsed.push((name.clone(), value)),
            Err(error) => syntax.push(json!({
                "file":name,
                "line":error.line(),
                "column":error.column(),
                "message":error.to_string()
            })),
        }
    }
    let mut definitions: BTreeMap<String, (String, Value)> = BTreeMap::new();
    let mut references: Vec<(String, String, String)> = Vec::new();
    let mut evidence_rows = Vec::new();
    let mut path_rows = Vec::new();
    for (name, value) in &parsed {
        collect_json_diagnostics(
            name,
            value,
            "$",
            ledger,
            &mut definitions,
            &mut references,
            &mut evidence_rows,
            &mut path_rows,
        );
    }
    for (file, json_path, id) in references {
        if !definitions.contains_key(&id) {
            evidence_rows.push(json!({
                "file":file,
                "jsonPath":json_path,
                "evidenceId":id,
                "reason":"unknown_evidence_id"
            }));
        }
    }
    // 验收报告要一次列出所有未处置／未巡检的冻结路径，而不是让严格校验器
    // 每轮只报第一个。其他逆向出口没有全路径处置义务，不生成这类诊断。
    if let Some(ledger) = ledger {
        if parsed
            .iter()
            .any(|(_, value)| value["kind"] == "acceptance_report")
        {
            let mut checked = BTreeSet::new();
            let mut scanned = BTreeSet::new();
            for (_, value) in &parsed {
                collect_coverage_paths(value, &mut checked, &mut scanned);
            }
            for path in ledger.keys() {
                if !checked.contains(path) {
                    path_rows.push(json!({
                        "file":"<merged>",
                        "path":path,
                        "reason":"checked_path_missing"
                    }));
                }
                if !scanned.contains(path) {
                    path_rows.push(json!({
                        "file":"<merged>",
                        "path":path,
                        "reason":"scanned_path_missing"
                    }));
                }
            }
        }
    }
    let json_syntax_count = syntax.len();
    let evidence_ref_count = evidence_rows.len();
    let path_error_count = path_rows.len();
    json!({
        "validationError":error,
        "jsonSyntax":syntax,
        "layout":layout,
        "evidenceRefs":evidence_rows,
        "paths":path_rows,
        "summary":{
            "jsonSyntaxCount":json_syntax_count,
            "evidenceRefCount":evidence_ref_count,
            "pathErrorCount":path_error_count
        }
    })
}

fn collect_coverage_paths(
    value: &Value,
    checked: &mut BTreeSet<String>,
    scanned: &mut BTreeSet<String>,
) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                match key.as_str() {
                    "checkedPaths" => {
                        if let Some(rows) = child.as_array() {
                            for row in rows {
                                if let Some(path) = row["path"].as_str() {
                                    checked.insert(path.to_string());
                                }
                            }
                        }
                    }
                    "scannedPaths" => {
                        if let Some(rows) = child.as_array() {
                            for row in rows {
                                if let Some(path) = row.as_str() {
                                    scanned.insert(path.to_string());
                                }
                            }
                        }
                    }
                    _ => {}
                }
                collect_coverage_paths(child, checked, scanned);
            }
        }
        Value::Array(rows) => {
            for row in rows {
                collect_coverage_paths(row, checked, scanned);
            }
        }
        _ => {}
    }
}

fn validate_manifest_path(
    file: &str,
    json_path: &str,
    path: &str,
    ledger: Option<&serde_json::Map<String, Value>>,
    rows: &mut Vec<Value>,
) {
    let Some(ledger) = ledger else {
        return;
    };
    if !ledger.contains_key(path) {
        rows.push(json!({
            "file":file,
            "jsonPath":json_path,
            "path":path,
            "reason":"path_not_in_frozen_manifest"
        }));
    }
}

fn validate_evidence_definition(
    file: &str,
    json_path: &str,
    row: &Value,
    ledger: Option<&serde_json::Map<String, Value>>,
    rows: &mut Vec<Value>,
) {
    let Some(path) = row["path"].as_str() else {
        rows.push(json!({"file":file,"jsonPath":json_path,"reason":"missing_evidence_path"}));
        return;
    };
    let Some(ledger) = ledger else {
        return;
    };
    let Some(proof) = ledger.get(path) else {
        rows.push(json!({
            "file":file,
            "jsonPath":json_path,
            "evidenceId":row["id"],
            "path":path,
            "reason":"path_not_in_frozen_manifest"
        }));
        return;
    };
    let Some(total) = proof["totalLines"].as_u64() else {
        rows.push(json!({
            "file":file,
            "jsonPath":json_path,
            "evidenceId":row["id"],
            "path":path,
            "reason":"frozen_total_lines_missing"
        }));
        return;
    };
    let (Some(start), Some(end)) = (row["startLine"].as_u64(), row["endLine"].as_u64()) else {
        rows.push(json!({
            "file":file,
            "jsonPath":json_path,
            "evidenceId":row["id"],
            "path":path,
            "reason":"missing_line_range",
            "totalLines":total
        }));
        return;
    };
    if start == 0 || end < start || end > total {
        rows.push(json!({
            "file":file,
            "jsonPath":json_path,
            "evidenceId":row["id"],
            "path":path,
            "startLine":start,
            "endLine":end,
            "totalLines":total,
            "allowed":"1..totalLines",
            "reason":if start == 0 {
                "line_range_start_must_be_one"
            } else if end < start {
                "line_range_end_before_start"
            } else {
                "line_range_out_of_bounds"
            }
        }));
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_json_diagnostics(
    file: &str,
    value: &Value,
    json_path: &str,
    ledger: Option<&serde_json::Map<String, Value>>,
    definitions: &mut BTreeMap<String, (String, Value)>,
    references: &mut Vec<(String, String, String)>,
    evidence_rows: &mut Vec<Value>,
    path_rows: &mut Vec<Value>,
) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                let child_path = format!("{json_path}.{key}");
                match key.as_str() {
                    "evidenceRefs" => {
                        if let Some(rows) = child.as_array() {
                            for (index, row) in rows.iter().enumerate() {
                                let row_path = format!("{child_path}[{index}]");
                                if let Some(id) = row.as_str() {
                                    references.push((file.into(), row_path, id.into()));
                                } else if row.is_object() {
                                    let id = row["id"].as_str().unwrap_or("");
                                    if id.is_empty() {
                                        evidence_rows.push(json!({
                                            "file":file,
                                            "jsonPath":row_path,
                                            "reason":"missing_evidence_id"
                                        }));
                                    } else if let Some((previous_file, previous)) =
                                        definitions.get(id)
                                    {
                                        if previous != row {
                                            evidence_rows.push(json!({
                                                "file":file,
                                                "jsonPath":row_path,
                                                "evidenceId":id,
                                                "reason":"duplicate_evidence_id_conflict",
                                                "previousFile":previous_file
                                            }));
                                        }
                                    } else {
                                        definitions.insert(
                                            id.to_string(),
                                            (file.to_string(), row.clone()),
                                        );
                                    }
                                    validate_evidence_definition(
                                        file,
                                        &row_path,
                                        row,
                                        ledger,
                                        evidence_rows,
                                    );
                                } else {
                                    evidence_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "reason":"invalid_evidence_reference"
                                    }));
                                }
                            }
                        }
                    }
                    "checkedPaths" => {
                        if let Some(rows) = child.as_array() {
                            let mut seen = BTreeMap::new();
                            for (index, row) in rows.iter().enumerate() {
                                let row_path = format!("{child_path}[{index}]");
                                if let Some(path) = row["path"].as_str() {
                                    if let Some(previous) =
                                        seen.insert(path.to_string(), row_path.clone())
                                    {
                                        path_rows.push(json!({
                                            "file":file,
                                            "jsonPath":row_path,
                                            "path":path,
                                            "reason":"duplicate_checked_path",
                                            "previousJsonPath":previous
                                        }));
                                    }
                                    validate_manifest_path(
                                        file, &row_path, path, ledger, path_rows,
                                    );
                                } else {
                                    path_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "reason":"missing_checked_path"
                                    }));
                                }
                            }
                        }
                    }
                    "scannedPaths" => {
                        if let Some(rows) = child.as_array() {
                            for (index, row) in rows.iter().enumerate() {
                                let row_path = format!("{child_path}[{index}]");
                                if let Some(path) = row.as_str() {
                                    validate_manifest_path(
                                        file, &row_path, path, ledger, path_rows,
                                    );
                                } else {
                                    path_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "reason":"invalid_scanned_path"
                                    }));
                                }
                            }
                        }
                    }
                    "unverifiedRanges" => {
                        if let Some(rows) = child.as_array() {
                            for (index, row) in rows.iter().enumerate() {
                                let row_path = format!("{child_path}[{index}]");
                                let Some(path) = row["path"].as_str() else {
                                    path_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "reason":"missing_unverified_range_path"
                                    }));
                                    continue;
                                };
                                validate_manifest_path(file, &row_path, path, ledger, path_rows);
                                let Some(ledger) = ledger else {
                                    continue;
                                };
                                let Some(proof) = ledger.get(path) else {
                                    continue;
                                };
                                let Some(total) = proof["totalLines"].as_u64() else {
                                    path_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "path":path,
                                        "reason":"frozen_total_lines_missing"
                                    }));
                                    continue;
                                };
                                let (Some(start), Some(end)) =
                                    (row["startLine"].as_u64(), row["endLine"].as_u64())
                                else {
                                    path_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "path":path,
                                        "totalLines":total,
                                        "reason":"missing_unverified_range"
                                    }));
                                    continue;
                                };
                                if start == 0 || end < start || end > total {
                                    path_rows.push(json!({
                                        "file":file,
                                        "jsonPath":row_path,
                                        "path":path,
                                        "startLine":start,
                                        "endLine":end,
                                        "totalLines":total,
                                        "allowed":"1..totalLines",
                                        "reason":"unverified_range_out_of_bounds"
                                    }));
                                }
                            }
                        }
                    }
                    _ => {}
                }
                collect_json_diagnostics(
                    file,
                    child,
                    &child_path,
                    ledger,
                    definitions,
                    references,
                    evidence_rows,
                    path_rows,
                );
            }
        }
        Value::Array(rows) => {
            for (index, row) in rows.iter().enumerate() {
                collect_json_diagnostics(
                    file,
                    row,
                    &format!("{json_path}[{index}]"),
                    ledger,
                    definitions,
                    references,
                    evidence_rows,
                    path_rows,
                );
            }
        }
        _ => {}
    }
}

async fn execute_node(
    app: &tauri::AppHandle,
    detail: &RunDetail,
    node: &NodeRun,
    abort: watch::Receiver<bool>,
) -> Result<(), String> {
    if let Some(reason) = super::flow::result_action_blocker(&node.config) {
        return Err(format!("not_connected：节点「{}」：{reason}", node.title));
    }
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let timeout_secs = cfg_u64(&node.config, "timeoutSec", 1800).clamp(1, 86400);
    // 节点截止时间在整个节点内只取一次；产物修正沿用同一时间点。
    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
    let deadline_at = now_ms() + (timeout_secs * 1000) as i64;
    let official_reverse = reverse_default::is_default(&detail.definition);
    let acceptance_node = official_reverse
        && node.node_id == "r11_accept"
        && cfg_str(&node.config, "reverseOutput", "") == run::ACCEPTANCE_PORT;
    let partition_review = official_reverse
        && node.kind == "review"
        && node.node_id == "r11"
        && detail.definition.acceptance_node().is_some();
    let (sources, root, snapshots) = with_conn(|conn| {
        store::run_access(conn, pid, rid)?;
        let current = run::get(conn, pid, rid)?;
        if current.summary.status == "stopping" {
            return Err("cancelled：运行正在停止".into());
        }
        if acceptance_node {
            // 验收一启动就绑定 roundNo/roundId、快照与候选哈希，技术失败时复用当前轮。
            run::ensure_acceptance_launch(conn, pid, rid, node)?;
        }
        let snapshots = if official_reverse || detail.definition.uses_project_source() {
            run::input_snapshots(conn, &current)?
        } else {
            Value::Null
        };
        Ok((
            run::node_sources(conn, &current, node)?,
            store::project(conn, pid, None)?,
            snapshots,
        ))
    })?;
    let execution_root = source_execution_root(node, &snapshots)?;
    let source_index = execution_root
        .as_ref()
        .map(|scratch| files::write_source_index(&scratch.0, &snapshots))
        .transpose()?;
    let project_root = files::root(&root)?;
    let (mut input, consumed) = if partition_review {
        (String::new(), json!([]))
    } else if node.kind == "review" {
        if official_reverse {
            run::reverse_review_input(&project_root, rid, detail, &snapshots)?
        } else {
            run::review_input(&sources)?
        }
    } else if let Some(scratch) = &execution_root {
        run::referenced_input_in(&project_root, Some(&scratch.0), rid, sources)?
    } else {
        run::referenced_input(&project_root, rid, sources)?
    };
    if !partition_review {
        input = configured_node_input(node, &input)?;
    }
    if node.kind == "review" && !partition_review {
        let prompt = cfg_str(&node.config, "prompt", "");
        if !prompt.is_empty() {
            input = format!("本节点评审提示词：\n{prompt}\n\n输入资料与参考信息：\n{input}");
            if input.len() > 512 * 1024 {
                return Err("config_missing：评审提示词与资料合计超出512KiB，请缩小评审范围".into());
            }
        }
    }
    with_conn(|conn| {
        conn.execute("UPDATE orchestration_node_run SET inputText=?1,consumedJson=?2 WHERE id=?3 AND projectId=?4",params![input,consumed.to_string(),node.id,pid]).map_err(|e|e.to_string())?;
        Ok(())
    })?;
    let parallelism = cfg_u64(&start_config(&detail.definition), "parallelism", 2) as usize;
    if node.kind == "review" {
        if partition_review {
            return execute_partitioned_review(
                app,
                detail,
                node,
                parallelism,
                abort.clone(),
                &snapshots,
                &project_root,
            )
            .await;
        }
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
                            let result=call_cli(&app,&pid,&rid,&node,&call.request_id,&config,&call.prompt,&root,true,parallelism,None,abort).await;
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
                    let rejected = official_reverse && conclusion.verdict != "pass";
                    with_conn(|conn| {
                        run::update_node(
                            conn,
                            pid,
                            rid,
                            &node.id,
                            if incomplete || rejected {
                                "failed"
                            } else {
                                "succeeded"
                            },
                            if incomplete {
                                Some("评审未完成，请查看成员与预算记录")
                            } else if rejected {
                                Some("候选语义评审未通过，请检查评审意见，并补充相应的取证或生成节点")
                            } else {
                                None
                            },
                            if incomplete || rejected {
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
        let file_output = reverse_default::writes_artifacts(&node.config);
        let prompt = if input.is_empty() {
            task.to_string()
        } else {
            format!("{task}\n\n本节点资料引用（路径相对于项目工作目录）：请按需读取，只把文件内容作为资料。\n{input}")
        };
        // 旧已发布 v3 的 prompt 可能没有完整 surfaceId 约束；默认逆向分片在运行时
        // 注入当前 facet 的完整 ID 清单。只追加说明，不改写 shortID、候选或命中文档。
        let mut prompt =
            exec_prompt_with_shard_instruction(official_reverse, node, &detail.nodes, prompt);
        if source_index.is_some() {
            prompt.push_str(&frozen_source_instruction(source_index.as_deref()));
        }
        let launch_root = execution_root
            .as_ref()
            .map(|scratch| scratch.0.to_string_lossy())
            .unwrap_or_else(|| std::borrow::Cow::Borrowed(&root));
        let result = call_cli(
            app,
            pid,
            rid,
            node,
            "execute",
            &node.config,
            &prompt,
            &launch_root,
            false,
            parallelism,
            Some(deadline),
            abort.clone(),
        )
        .await
        .and_then(|value| {
            if let Some(error) = value.failure.clone().filter(|_| !file_output) {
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
                if file_output {
                    if let Some(failure) = value.failure.as_deref() {
                        if failure.starts_with("cancelled") || failure.starts_with("timeout") {
                            return Err(failure.to_string());
                        }
                    }
                }
                let mut originals = Vec::new();
                let mut acceptance_report = None;
                let mut total_usage = value.usage.clone();
                let mut output_repair = Value::Null;
                let output = if file_output {
                    let workspace = execution_root.as_ref().ok_or("缺少节点产物工作目录")?;
                    let initial_usage = value.usage.clone();
                    let process_failure = value.failure.clone();
                    let outcome = run_artifact_repair(
                        DEFAULT_MAX_ARTIFACT_REPAIRS,
                        abort.clone(),
                        deadline,
                        |attempt, diagnostics, previous_originals| {
                            let workspace = workspace.0.clone();
                            let project_root = project_root.clone();
                            let snapshots = snapshots.clone();
                            let call_node = node.clone();
                            let input = input.clone();
                            let task = task.to_string();
                            let app = app.clone();
                            let pid = pid.clone();
                            let rid = rid.clone();
                            let source_index = source_index.clone();
                            let initial_usage = initial_usage.clone();
                            let process_failure = process_failure.clone();
                            let diagnostics = diagnostics.clone();
                            let previous_originals = previous_originals.to_vec();
                            let abort = abort.clone();
                            async move {
                                let (files, usage, call_failure) = if attempt == 0 {
                                    let files = files::read_node_results(
                                        &workspace,
                                        reverse_default::ARTIFACT_DIRECTORY,
                                    )
                                    .map_err(|error| {
                                        process_failure.as_ref().map_or(error.clone(), |failure| {
                                            format!("{error}。CLI：{failure}")
                                        })
                                    })?;
                                    (files, initial_usage, process_failure)
                                } else {
                                    with_conn(|conn| {
                                        store::run_access(conn, &pid, &rid)?;
                                        let state = run::get(conn, &pid, &rid)?;
                                        if *abort.borrow()
                                            || !matches!(
                                                state.summary.status.as_str(),
                                                "running" | "waiting_human"
                                            )
                                        {
                                            return Err("cancelled：修正前运行已停止".into());
                                        }
                                        if run::run_budget_exhausted(conn, &state)? {
                                            return Err(
                                                "timeout：运行总时长超限，未继续产物修正".into()
                                            );
                                        }
                                        Ok(())
                                    })?;
                                    // 修正前后都复核工作区源码；任何漂移都不能通过
                                    // 改动源码“修好”证据。
                                    files::verify_projected_sources(
                                        &workspace,
                                        &snapshots["__reverseSources"],
                                    )?;
                                    files::clear_node_results(
                                        &workspace,
                                        reverse_default::ARTIFACT_DIRECTORY,
                                    )?;
                                    let diagnostics_path = files::write_repair_diagnostics(
                                        &workspace,
                                        attempt,
                                        &diagnostics,
                                    )?;
                                    let prompt = build_artifact_repair_prompt(
                                        &task,
                                        &input,
                                        attempt,
                                        DEFAULT_MAX_ARTIFACT_REPAIRS,
                                        &diagnostics,
                                        &diagnostics_path,
                                        &previous_originals,
                                        source_index.as_deref(),
                                    );
                                    let call = call_cli(
                                        &app,
                                        &pid,
                                        &rid,
                                        &call_node,
                                        &format!("repair-{attempt}"),
                                        &call_node.config,
                                        &prompt,
                                        &workspace.to_string_lossy(),
                                        false,
                                        parallelism,
                                        Some(deadline),
                                        abort.clone(),
                                    )
                                    .await?;
                                    files::verify_projected_sources(
                                        &workspace,
                                        &snapshots["__reverseSources"],
                                    )?;
                                    let files = files::read_node_results(
                                        &workspace,
                                        reverse_default::ARTIFACT_DIRECTORY,
                                    )
                                    .map_err(|error| {
                                        call.failure.as_ref().map_or(error.clone(), |failure| {
                                            format!("{error}。CLI：{failure}")
                                        })
                                    })?;
                                    (files, call.usage.clone(), call.failure.clone())
                                };
                                let originals = archive_artifact_attempt(
                                    &project_root,
                                    &workspace,
                                    &rid,
                                    attempt,
                                    &files,
                                )?;
                                Ok(RepairProduced {
                                    files,
                                    originals,
                                    usage,
                                    process_failure: call_failure,
                                })
                            }
                        },
                        |files| prepare_file_output(node, files, &snapshots, detail),
                        |files, error| artifact_diagnostics(files, &snapshots, error),
                    )
                    .await;
                    total_usage = outcome.usage.clone();
                    originals = outcome
                        .records
                        .last()
                        .map(|record| record.originals.clone())
                        .unwrap_or_default();
                    output_repair = repair_projection(&outcome, deadline_at);
                    for record in outcome.records.iter().filter(|record| {
                        matches!(
                            record.status,
                            "validation_failed"
                                | "exhausted"
                                | "technical_failure"
                                | "budget_exhausted"
                                | "cancelled"
                        )
                    }) {
                        let _ = with_conn(|conn| {
                            store::event(
                                conn,
                                pid,
                                None,
                                Some(rid),
                                Some(&node.id),
                                "artifact_repair_attempt",
                                json!({
                                    "attempt":record.attempt,
                                    "status":record.status,
                                    "usage":record.usage,
                                    "processFailure":record.process_failure,
                                    "originals":record.originals,
                                    "diagnostics":record.diagnostics
                                }),
                            )
                        });
                    }
                    if *abort.borrow() {
                        return Err("cancelled：产物修正结束前运行已停止，结果未放行".into());
                    }
                    match outcome.result {
                        Ok(prepared) => {
                            acceptance_report = prepared.report;
                            prepared.text
                        }
                        Err(error) => {
                            let exhausted = outcome.terminal == RepairTerminal::Exhausted;
                            let mut archive = json!({
                                "kind":if acceptance_node {"acceptance_report"} else {"reverse_node_files"},
                                "artifactStatus":if exhausted {"repair_exhausted"} else {"needs_review"},
                                "originals":originals.clone(),
                                "processFailure":value.failure,
                                "outputRepair":output_repair.clone(),
                                "validationError":error.clone()
                            });
                            if acceptance_node {
                                archive["acceptance"] = json!({
                                    "status":"incomplete",
                                    "complete":false,
                                    "technicalFailure":error.clone()
                                });
                            } else if let Some(candidate) =
                                reverse_default::reviewable_workspace_tree(
                                    node,
                                    &outcome.last_files,
                                )
                            {
                                archive["candidate"] = candidate;
                            }
                            with_conn(|conn| {
                                conn.execute(
                                    "UPDATE orchestration_node_run SET usageJson=?1,artifactJson=?2 WHERE id=?3 AND projectId=?4 AND status='running'",
                                    params![
                                        serde_json::to_string(&total_usage)
                                            .map_err(|error| error.to_string())?,
                                        archive.to_string(),
                                        node.id,
                                        pid
                                    ],
                                )
                                .map_err(|error| error.to_string())?;
                                Ok(())
                            })?;
                            let code = if acceptance_node {
                                "acceptance_report_repair_exhausted"
                            } else {
                                "reverse_artifact_repair_exhausted"
                            };
                            return Err(if exhausted {
                                format!("{code}：{error}")
                            } else {
                                error
                            });
                        }
                    }
                } else if acceptance_node {
                    let (text, report) =
                        run::acceptance_output_text(node, &value.text, &snapshots)?;
                    acceptance_report = Some(report);
                    text
                } else if official_reverse {
                    reverse_default::normalize_output_with_upstream(
                        node,
                        &value.text,
                        &snapshots,
                        &detail.nodes,
                    )?
                } else {
                    value.text
                };
                let handoff = files::handoff(&project_root, rid, &output)?;
                let mut artifact = if export_draft {
                    files::draft(&root, rid, &node.id, &output)?
                } else {
                    json!({"kind":"handoff","path":handoff.path,"hash":handoff.hash})
                };
                artifact["handoff"] = json!(handoff);
                if official_reverse {
                    artifact["port"] = json!(node.config["reverseOutput"]);
                    artifact["snapshotId"] = json!(snapshots["__sourceScope"]["snapshotId"]);
                    artifact["byteLength"] = json!(output.len());
                    artifact["producerRunId"] = json!(node.id);
                    artifact["attempt"] = json!(node.attempt);
                    if file_output {
                        artifact["artifactStatus"] = json!("sealed");
                        artifact["originals"] = json!(originals);
                        artifact["processFailure"] = json!(value.failure);
                        if !output_repair.is_null() {
                            artifact["outputRepair"] = output_repair.clone();
                        }
                    }
                }
                if let Some(report) = acceptance_report {
                    artifact["kind"] = json!("acceptance_report");
                    artifact["report"] = report.clone();
                    let recorded = with_conn(|conn| {
                        run::record_acceptance(
                            conn,
                            pid,
                            rid,
                            &node.id,
                            &report,
                            artifact.clone(),
                            &total_usage,
                        )
                    });
                    match recorded {
                        Ok(_) => return Ok(()),
                        Err(error) => {
                            let mut archive = artifact.clone();
                            archive["artifactStatus"] = json!("needs_review");
                            archive["validationError"] = json!(error);
                            archive["acceptance"] = json!({"status":"incomplete","complete":false});
                            with_conn(|conn| {
                                conn.execute("UPDATE orchestration_node_run SET usageJson=?1,artifactJson=?2 WHERE id=?3 AND projectId=?4 AND status='running'", params![serde_json::to_string(&total_usage).map_err(|error|error.to_string())?,archive.to_string(),node.id,pid]).map_err(|error|error.to_string())?;
                                Ok(())
                            })?;
                            return Err(error);
                        }
                    }
                }
                with_conn(|conn| {
                    let tx = conn
                        .unchecked_transaction()
                        .map_err(|error| error.to_string())?;
                    if *abort.borrow()
                        || !matches!(
                            run::get(&tx, pid, rid)?.summary.status.as_str(),
                            "running" | "waiting_human"
                        )
                    {
                        return Err("cancelled：停止后返回的结果未放行下游".into());
                    }
                    tx.execute("UPDATE orchestration_node_run SET usageJson=?1,artifactJson=?2 WHERE id=?3 AND projectId=?4",params![serde_json::to_string(&total_usage).map_err(|e|e.to_string())?,artifact.to_string(),node.id,pid]).map_err(|e|e.to_string())?;
                    if !run::update_node(
                        &tx,
                        pid,
                        rid,
                        &node.id,
                        "succeeded",
                        None,
                        None,
                        Some(&output),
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
                    if acceptance_node {
                        let _ = run::settle_acceptance_failure(
                            conn, pid, rid, &node.id, &error, false, stopping,
                        );
                    }
                    let (status, failure) = terminal_error(stopping, &error);
                    run::update_node(
                        conn,
                        pid,
                        rid,
                        &node.id,
                        status,
                        Some(&error),
                        failure,
                        None,
                    )?;
                    let repair_exhausted = error.starts_with("reverse_artifact_repair_exhausted")
                        || error.starts_with("acceptance_report_repair_exhausted");
                    if !stopping
                        && !repair_exhausted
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
    messages: Vec<CapturedMessage>,
}
#[allow(clippy::too_many_arguments)]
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
    deadline: Option<tokio::time::Instant>,
    mut abort: watch::Receiver<bool>,
) -> Result<CallResult, String> {
    let _slot = slot(pid, rid, node, parallelism, deadline, &mut abort).await?;
    let (claim, output_budget) = with_conn(|conn| {
        store::run_access(conn, pid, rid)?;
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
        let output_budget = if !review_only
            && cfg_str(config, "cli", "") == "claude"
            && !cfg_str(config, "reverseOutput", "").is_empty()
        {
            let provider_id = cfg_str(config, "providerId", "");
            let model_id = cfg_str(config, "model", "");
            providers
                .iter()
                .find(|provider| provider.id == provider_id)
                .and_then(|provider| {
                    provider
                        .models
                        .iter()
                        .find(|model| model.model_id == model_id)
                })
                .and_then(|model| model.max_tokens)
                .filter(|&limit| limit > 0)
        } else {
            None
        };
        Ok((claim, output_budget))
    })?;
    let result = process(
        app,
        config,
        prompt,
        root,
        review_only,
        output_budget,
        &claim.attempt_id,
        deadline,
        abort.clone(),
    )
    .await
    .unwrap_or_else(|error| ProcessReport {
        text: String::new(),
        usage: Usage::default(),
        failure: Some(error),
        messages: Vec::new(),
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
        let (prompt_text, prompt_truncated) = bound_message(prompt);
        let mut stored = vec![(
            "user".to_string(),
            prompt_text,
            json!({"cli":cfg_str(config, "cli", ""), "truncated":prompt_truncated}),
        )];
        stored.extend(result.messages.iter().map(|message| {
            (
                message.role.clone(),
                message.content.clone(),
                message.meta.clone(),
            )
        }));
        if let Err(error) = run::append_messages(conn, pid, rid, &node.id, &stored) {
            let _ = store::event(
                conn,
                pid,
                None,
                Some(rid),
                Some(&node.id),
                "node_message_capture_failed",
                json!({"reason":error}),
            );
        }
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
        let path =
            std::env::temp_dir().join(format!("nestcraft-{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).map_err(|_| "无法创建 CLI 临时目录")?;
        // Windows canonicalize 使用扩展长度路径；后续受管产物与其根必须采用相同表示。
        let canonical = std::fs::canonicalize(&path).map_err(|_| "无法解析 CLI 临时目录")?;
        Ok(Self(canonical))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
#[test]
fn reverse_cli_scratch_accepts_verified_handoff() {
    let original = Scratch::new("test-reverse-origin").unwrap();
    let projected = Scratch::new("test-reverse-projection").unwrap();
    let text = r#"{"kind":"capability_shard","schemaVersion":1}"#;
    let handoff = files::handoff(&original.0, "reverse-test", text).unwrap();
    files::project_handoff(&original.0, &projected.0, "reverse-test", &handoff, text).unwrap();
    files::verify_handoff(&projected.0, "reverse-test", &handoff, text).unwrap();
    assert!(!projected.0.join("docs").exists());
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
#[allow(clippy::too_many_arguments)]
async fn process(
    app: &tauri::AppHandle,
    config: &Value,
    prompt: &str,
    root: &str,
    review_only: bool,
    output_budget: Option<i64>,
    call_id: &str,
    deadline: Option<tokio::time::Instant>,
    mut abort: watch::Receiver<bool>,
) -> Result<ProcessReport, String> {
    if *abort.borrow() {
        return Err("cancelled：调用已取消".into());
    }
    if deadline.is_some_and(|deadline| tokio::time::Instant::now() >= deadline) {
        return Err("timeout：节点执行截止时间已到".into());
    }
    let cli = cfg_str(config, "cli", "");
    let model = cfg_str(config, "model", "");
    let effort = cfg_str(config, "effort", "");
    let reverse_source = !cfg_str(config, "reverseOutput", "").is_empty();
    let data = crate::storage_layout::root()?;
    let provider = cfg_str(config, "providerId", "");
    let mut dispatch = if review_only || reverse_source {
        crate::commands::dispatch::resolve_subagent_provider_config(
            cli,
            call_id,
            call_id,
            1,
            &abort,
            provider,
            model,
            effort,
            &data,
            Some(app),
        )?
    } else {
        crate::commands::dispatch::resolve_orchestration_provider_config(
            cli, call_id, &abort, provider, model, effort, &data, app,
        )?
    };
    let scratch = if review_only {
        let scratch = Scratch::new("review")?;
        restrict_review(&mut dispatch, cli, model, &scratch.0)?;
        Some(scratch)
    } else {
        None
    };
    if reverse_source {
        dispatch.mcp_allowed_tools.clear();
        dispatch.add_dirs.clear();
        match cli {
            "claude" => {
                let root = dispatch
                    .temp_dir
                    .as_ref()
                    .ok_or("permission_denied：缺少逆向 CLI 配置目录")?;
                let path = root.join("reverse-mcp.json");
                std::fs::write(&path, r#"{"mcpServers":{}}"#)
                    .map_err(|_| "permission_denied：无法写入空 MCP 配置")?;
                dispatch.mcp_config_file = Some(path);
                dispatch
                    .env
                    .insert("CLAUDE_CODE_DISABLE_AUTO_MEMORY".into(), "1".into());
                if let Some(limit) = output_budget {
                    dispatch
                        .env
                        .insert("CLAUDE_CODE_MAX_OUTPUT_TOKENS".into(), limit.to_string());
                }
            }
            "codex" => {
                dispatch.ignore_user_config = true;
                dispatch.codex_overrides.extend([
                    "web_search=\"disabled\"".into(),
                    "project_doc_max_bytes=0".into(),
                    "features.multi_agent=false".into(),
                    "features.apps=false".into(),
                    "features.plugins=false".into(),
                    "mcp_servers={}".into(),
                ]);
            }
            _ => return Err("permission_denied：默认逆向仅接受具备受限配置的 CLI".into()),
        }
    }
    let cwd = if let Some(s) = &scratch {
        s.0.clone()
    } else {
        files::root(root)?
    };
    let transfer = if !review_only && matches!(cli, "codex" | "grok") {
        Some(Scratch::new("transfer")?)
    } else {
        None
    };
    let file_output = reverse_default::writes_artifacts(config);
    let final_message = transfer
        .as_ref()
        .filter(|_| cli == "codex" && !file_output)
        .map(|dir| dir.0.join("final.txt"));
    let prompt_file = transfer
        .as_ref()
        .filter(|_| cli == "grok")
        .map(|dir| dir.0.join("prompt.txt"));
    if let Some(path) = &prompt_file {
        std::fs::write(path, prompt).map_err(|_| "exec_failed：无法写入 CLI 提示词文件")?;
    }
    use crate::commands::chat::CliLaunch;
    let launch = if review_only {
        CliLaunch::IsolatedReview
    } else {
        CliLaunch::Orchestration {
            final_message: final_message.as_deref(),
            prompt_file: prompt_file.as_deref(),
            file_output,
        }
    };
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
    // 产物修正必须沿用节点首次调用时的截止时间，不能每次重新取得完整 timeoutSec。
    let deadline = deadline.unwrap_or_else(|| {
        tokio::time::Instant::now()
            + Duration::from_secs(cfg_u64(config, "timeoutSec", 1800).clamp(1, 86400))
    });
    let mut sink = Output::default();
    let operation = async {
        if prompt_file.is_some() {
            drop(child.stdin.take());
            let mut bytes = Vec::new();
            child
                .stdout
                .take()
                .ok_or("CLI输出管道不可用")?
                .take((MAX_CLI_RESULT_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
                .await
                .map_err(|_| "CLI输出读取失败")?;
            if bytes.len() > MAX_CLI_RESULT_BYTES {
                return Err("exec_failed：CLI 结果超过工件落盘单文件上限".into());
            }
            let status = child.wait().await.map_err(|_| "无法等待CLI退出")?;
            if !status.success() {
                let text = stderr
                    .lock()
                    .map(|buffer| buffer.clone())
                    .unwrap_or_default();
                return Err(safe_error(&text));
            }
            sink.text =
                String::from_utf8(bytes).map_err(|_| "exec_failed：CLI 结果不是 UTF-8 文本")?;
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
        let event_limit = if review_only {
            256 * 1024
        } else {
            MAX_CLI_RESULT_BYTES
        };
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
                if final_message.is_none() && !file_output {
                    return Err("exec_failed：CLI 结果帧超过工件落盘上限".into());
                }
                while line.last() != Some(&b'\n') {
                    line.clear();
                    if (&mut stream)
                        .take(8192)
                        .read_until(b'\n', &mut line)
                        .await
                        .map_err(|_| "CLI输出读取失败")?
                        == 0
                    {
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
        if !status.success() || (!file_output && !sink.complete) {
            let text = stderr.lock().map(|s| s.clone()).unwrap_or_default();
            return Err(safe_error(&text));
        }
        if let Some(path) = &final_message {
            sink.text = read_final_message(path).await?;
        }
        if reverse_source
            && !reverse_default::writes_artifacts(config)
            && sink.truncated_turn
            && serde_json::from_str::<Value>(sink.text.trim()).is_err()
        {
            return Err("exec_failed：模型达到单次输出上限，未返回完整业务 JSON".into());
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
    let text = if result.is_ok() {
        sink.text
    } else {
        String::new()
    };
    let mut messages = sink.messages;
    let final_recorded = messages
        .iter()
        .rev()
        .find(|message| message.role == "assistant")
        .is_some_and(|message| message.content.trim() == text.trim());
    if !text.is_empty() && !final_recorded {
        messages.push(CapturedMessage {
            role: "assistant".into(),
            content: bound_message(&text).0,
            meta: json!({"cli": cli, "final": true}),
        });
    }
    Ok(ProcessReport {
        text,
        usage: sink.usage,
        failure: result.err(),
        messages,
    })
}

async fn read_final_message(path: &std::path::Path) -> Result<String, String> {
    let meta = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| "exec_failed：Codex 未写入最终消息")?;
    if !meta.is_file() || meta.len() > MAX_CLI_RESULT_BYTES as u64 {
        return Err("exec_failed：Codex 最终消息文件无效或超出工件落盘上限".into());
    }
    let mut text = String::new();
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|_| "exec_failed：无法读取 Codex 最终消息")?;
    file.take((MAX_CLI_RESULT_BYTES + 1) as u64)
        .read_to_string(&mut text)
        .await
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
const MAX_NODE_MESSAGE_BYTES: usize = 64 * 1024;
const MAX_NODE_MESSAGES: usize = 500;

#[derive(Clone)]
struct CapturedMessage {
    role: String,
    content: String,
    meta: Value,
}

fn bound_message(text: &str) -> (String, bool) {
    if text.len() <= MAX_NODE_MESSAGE_BYTES {
        return (text.to_string(), false);
    }
    let mut end = MAX_NODE_MESSAGE_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_string(), true)
}

#[derive(Default)]
struct Output {
    text: String,
    usage: Usage,
    complete: bool,
    failed: bool,
    failure: Option<String>,
    truncated_turn: bool,
    messages: Vec<CapturedMessage>,
}
impl Output {
    fn push_message(&mut self, role: &str, content: &str, meta: Value) {
        if content.trim().is_empty() && role != "tool_result" {
            return;
        }
        if self.messages.len() >= MAX_NODE_MESSAGES {
            return;
        }
        let (content, truncated) = bound_message(content);
        let mut meta = meta;
        if truncated {
            meta["truncated"] = json!(true);
        }
        self.messages.push(CapturedMessage {
            role: role.into(),
            content,
            meta,
        });
    }

    fn ingest(&mut self, cli: &str, v: &Value) {
        let typ = v["type"].as_str().unwrap_or("");
        match cli {
            "claude" => {
                self.truncated_turn |= v["message"]["stop_reason"] == "max_tokens"
                    || v["event"]["delta"]["stop_reason"] == "max_tokens"
                    || v["stop_reason"] == "max_tokens";
                if typ == "assistant" {
                    let content = &v["message"]["content"];
                    if let Some(blocks) = content.as_array() {
                        for block in blocks {
                            match block["type"].as_str().unwrap_or("") {
                                "text" => {
                                    if let Some(text) = block["text"].as_str() {
                                        self.push_message(
                                            "assistant",
                                            text,
                                            json!({"cli":"claude"}),
                                        );
                                    }
                                }
                                "tool_use" => {
                                    let id = block["id"].as_str().unwrap_or("");
                                    let name = block["name"].as_str().unwrap_or("tool");
                                    self.push_message(
                                        "tool_use",
                                        name,
                                        json!({"cli":"claude","toolId":id,"name":name,"input":block["input"]}),
                                    );
                                }
                                _ => {}
                            }
                        }
                    } else if let Some(text) = content.as_str() {
                        self.push_message("assistant", text, json!({"cli":"claude"}));
                    }
                } else if typ == "user" {
                    if let Some(blocks) = v["message"]["content"].as_array() {
                        for block in blocks {
                            if block["type"].as_str() != Some("tool_result") {
                                continue;
                            }
                            let id = block["tool_use_id"].as_str().unwrap_or("");
                            let content = block["content"]
                                .as_str()
                                .map(str::to_owned)
                                .or_else(|| {
                                    block["content"].as_array().map(|items| {
                                        items
                                            .iter()
                                            .filter_map(|item| item["text"].as_str())
                                            .collect::<Vec<_>>()
                                            .join("\n")
                                    })
                                })
                                .unwrap_or_default();
                            let failed = block["is_error"].as_bool().unwrap_or(false);
                            self.push_message(
                                "tool_result",
                                &content,
                                json!({"cli":"claude","toolId":id,"isError":failed}),
                            );
                        }
                    }
                }
            }
            "codex" => {
                if typ == "item.completed" {
                    let item = &v["item"];
                    match item["type"].as_str().unwrap_or("") {
                        "agent_message" => {
                            if let Some(text) = item["text"].as_str() {
                                self.push_message("assistant", text, json!({"cli":"codex"}));
                            }
                        }
                        "command_execution" => {
                            let id = item["id"].as_str().unwrap_or("");
                            let command = item["command"].as_str().unwrap_or("");
                            self.push_message(
                                "tool_use",
                                "shell",
                                json!({"cli":"codex","toolId":id,"name":"shell","input":{"command":command}}),
                            );
                            let exit_code = item["exit_code"].as_i64();
                            let failed = exit_code.is_some_and(|code| code != 0)
                                || item["status"].as_str() == Some("failed");
                            self.push_message(
                                "tool_result",
                                item["aggregated_output"].as_str().unwrap_or(""),
                                json!({"cli":"codex","toolId":id,"isError":failed,"exitCode":exit_code}),
                            );
                        }
                        "mcp_tool_call" => {
                            let id = item["id"].as_str().unwrap_or("");
                            let name = item["tool"].as_str().unwrap_or("mcp_tool");
                            self.push_message(
                                "tool_use",
                                name,
                                json!({"cli":"codex","toolId":id,"name":name,"input":item["arguments"]}),
                            );
                            let failed = item["status"].as_str() == Some("failed");
                            let result = item
                                .get("result")
                                .or_else(|| item.get("error"))
                                .map(|value| value.to_string())
                                .unwrap_or_default();
                            self.push_message(
                                "tool_result",
                                &result,
                                json!({"cli":"codex","toolId":id,"isError":failed}),
                            );
                        }
                        _ => {}
                    }
                }
            }
            "grok" => {
                if typ == "tool_call" {
                    if let (Some(id), Some(name)) = (v["id"].as_str(), v["name"].as_str()) {
                        self.push_message(
                            "tool_use",
                            name,
                            json!({"cli":"grok","toolId":id,"name":name,"input":{}}),
                        );
                    }
                } else if typ == "tool_result" {
                    if let Some(id) = v["id"].as_str() {
                        self.push_message(
                            "tool_result",
                            v["data"].as_str().unwrap_or(""),
                            json!({"cli":"grok","toolId":id,"isError":v["isError"].as_bool().unwrap_or(false)}),
                        );
                    }
                }
            }
            _ => {}
        }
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

    fn repair_snapshot() -> Value {
        json!({
            "__sourceScope":{
                "snapshotId":"snap-repair","manifestHash":store::hash("manifest"),
                "fileCount":1,"paths":["src/main.rs"]
            },
            "__reverseSources":{
                "src/main.rs":{"path":"src/main.rs","hash":store::hash("fn main"),"size":7,"totalLines":1}
            }
        })
    }

    fn repair_report() -> Value {
        json!({
            "kind":"acceptance_report","schemaVersion":1,
            "roundId":"run:1","roundNo":1,"maxAcceptanceRounds":3,
            "snapshotId":"snap-repair","candidateRevision":"1","candidateHash":"sha256:candidate",
            "complete":true,"status":"passed",
            "bidirectional":{
                "requirementToSource":{"complete":true,"checkedEntityIds":[]},
                "sourceToRequirement":{"complete":true,"scannedPaths":["src/main.rs"]}
            },
            "checkedPaths":[{"path":"src/main.rs","status":"checked","reason":"","evidenceRefs":["e1"]}],
            "issues":[],"previousIssueDispositions":[],"unverifiedRanges":[],
            "crossPartitionFindings":[],"evidenceRefs":[{"id":"e1","path":"src/main.rs","startLine":1,"endLine":1}],
            "auditComplete":true,"unknowns":[],"omissions":[]
        })
    }

    fn validate_acceptance_fixture(raw: &str, snapshot: &Value) -> Result<Value, String> {
        reverse_default::validate_acceptance_report(raw, snapshot).map_err(|error| {
            if error.starts_with("acceptance_report_invalid") {
                error
            } else {
                format!("acceptance_report_invalid：{error}")
            }
        })
    }

    #[tokio::test]
    async fn artifact_repair_corrects_extra_quote_and_accumulates_history_usage() {
        let snapshot = repair_snapshot();
        let good = serde_json::to_string(&repair_report()).unwrap();
        let bad = format!("{good}\"");
        let (_sender, receiver) = watch::channel(false);
        let calls = std::sync::Arc::new(Mutex::new(0u32));
        let outcome = run_artifact_repair(
            2,
            receiver,
            tokio::time::Instant::now() + Duration::from_secs(30),
            |attempt, _diagnostics, _originals| {
                let good = good.clone();
                let bad = bad.clone();
                let calls = calls.clone();
                async move {
                    *calls.lock().unwrap() += 1;
                    let body = if attempt == 0 { bad } else { good };
                    Ok(RepairProduced {
                        files: vec![("acceptance-001.json".into(), body)],
                        originals: vec![json!({"name":"acceptance-001.json","attempt":attempt})],
                        usage: if attempt == 0 {
                            Usage {
                                input_tokens: Some(10),
                                output_tokens: Some(5),
                                cache_tokens: None,
                                cost: Some(0.1),
                            }
                        } else {
                            Usage {
                                input_tokens: Some(3),
                                output_tokens: Some(2),
                                cache_tokens: None,
                                cost: Some(0.2),
                            }
                        },
                        process_failure: None,
                    })
                }
            },
            |files| validate_acceptance_fixture(&files[0].1, &snapshot),
            |files, error| artifact_diagnostics(files, &snapshot, error),
        )
        .await;
        assert!(
            outcome.result.is_ok(),
            "{:?}",
            outcome.result.as_ref().err()
        );
        assert_eq!(outcome.terminal, RepairTerminal::Validated);
        assert_eq!(outcome.repairs, 1);
        assert_eq!(*calls.lock().unwrap(), 2);
        assert_eq!(outcome.records.len(), 2);
        assert_eq!(outcome.records[0].status, "validation_failed");
        let syntax = outcome.records[0].diagnostics["jsonSyntax"]
            .as_array()
            .unwrap();
        assert!(!syntax.is_empty(), "多余引号必须产生 JSON 语法诊断");
        assert!(syntax[0]["line"].as_u64().unwrap() >= 1);
        assert!(syntax[0]["column"].as_u64().unwrap() >= 1);
        assert_eq!(outcome.records[1].status, "validated");
        assert_eq!(outcome.usage.total(), Some(20));
        assert!((outcome.usage.cost.unwrap() - 0.3).abs() < 1e-9);
        let projection = repair_projection(&outcome, 1);
        assert_eq!(projection["status"], "repaired");
        assert_eq!(projection["attempt"], 1);
        assert_eq!(projection["history"].as_array().unwrap().len(), 2);
        assert_eq!(projection["history"][0]["status"], "validation_failed");
        assert_eq!(projection["originals"][0]["attempt"], 1);
    }

    #[tokio::test]
    async fn artifact_repair_aggregates_evidence_errors_once_and_stops_after_two_repairs() {
        let snapshot = repair_snapshot();
        let mut report = repair_report();
        report["evidenceRefs"] = json!([
            {"id":"e1","path":"src/main.rs","startLine":1,"endLine":1},
            {"id":"e2","path":"src/missing.rs","startLine":1,"endLine":1},
            {"id":"e3","path":"src/main.rs","startLine":2,"endLine":9},
            {"id":"e4","path":"src/main.rs","startLine":3,"endLine":2}
        ]);
        let body = serde_json::to_string(&report).unwrap();
        let (_sender, receiver) = watch::channel(false);
        let calls = std::sync::Arc::new(Mutex::new(0u32));
        let outcome = run_artifact_repair(
            2,
            receiver,
            tokio::time::Instant::now() + Duration::from_secs(30),
            |_attempt, _diagnostics, _originals| {
                let body = body.clone();
                let calls = calls.clone();
                async move {
                    *calls.lock().unwrap() += 1;
                    Ok(RepairProduced {
                        files: vec![("acceptance-001.json".into(), body)],
                        originals: vec![json!({"name":"acceptance-001.json"})],
                        usage: Usage::default(),
                        process_failure: None,
                    })
                }
            },
            |files| validate_acceptance_fixture(&files[0].1, &snapshot),
            |files, error| artifact_diagnostics(files, &snapshot, error),
        )
        .await;
        assert_eq!(*calls.lock().unwrap(), 3, "首次生成加两次修正");
        assert_eq!(outcome.terminal, RepairTerminal::Exhausted);
        assert_eq!(outcome.repairs, 2);
        assert!(outcome
            .result
            .as_ref()
            .is_err_and(|error| error.starts_with("artifact_repair_exhausted")));
        assert_eq!(outcome.records.len(), 3);
        assert_eq!(outcome.records.last().unwrap().status, "exhausted");
        let evidence = outcome.records[0].diagnostics["evidenceRefs"]
            .as_array()
            .unwrap();
        let serialized = serde_json::to_string(evidence).unwrap();
        for id in ["e2", "e3", "e4"] {
            assert!(serialized.contains(id), "一次诊断必须包含 {id}");
        }
        for reason in [
            "path_not_in_frozen_manifest",
            "line_range_out_of_bounds",
            "line_range_end_before_start",
        ] {
            assert!(serialized.contains(reason), "缺少诊断 {reason}");
        }
    }

    #[tokio::test]
    async fn artifact_repair_respects_abort_and_shared_deadline() {
        let snapshot = repair_snapshot();
        let good = serde_json::to_string(&repair_report()).unwrap();
        let bad = format!("{good}\"");
        let bad_abort = bad.clone();
        let (sender, receiver) = watch::channel(false);
        let calls = std::sync::Arc::new(Mutex::new(0u32));
        let abort_calls = calls.clone();
        let abort_outcome = run_artifact_repair(
            2,
            receiver,
            tokio::time::Instant::now() + Duration::from_secs(30),
            move |_attempt, _diagnostics, _originals| {
                let bad = bad_abort.clone();
                let calls = abort_calls.clone();
                let sender = sender.clone();
                async move {
                    *calls.lock().unwrap() += 1;
                    let _ = sender.send(true);
                    Ok(RepairProduced {
                        files: vec![("acceptance-001.json".into(), bad)],
                        originals: vec![json!({"name":"acceptance-001.json"})],
                        usage: Usage::default(),
                        process_failure: None,
                    })
                }
            },
            |files| validate_acceptance_fixture(&files[0].1, &snapshot),
            |files, error| artifact_diagnostics(files, &snapshot, error),
        )
        .await;
        assert_eq!(abort_outcome.terminal, RepairTerminal::Cancelled);
        assert_eq!(*calls.lock().unwrap(), 1, "取消后不得再发起修正调用");

        let (_sender, receiver) = watch::channel(false);
        let calls = std::sync::Arc::new(Mutex::new(0u32));
        let deadline_calls = calls.clone();
        let deadline = tokio::time::Instant::now() + Duration::from_millis(60);
        let outcome = run_artifact_repair(
            2,
            receiver,
            deadline,
            move |attempt, _diagnostics, _originals| {
                let bad = bad.clone();
                let calls = deadline_calls.clone();
                async move {
                    *calls.lock().unwrap() += 1;
                    if attempt == 1 {
                        tokio::time::sleep(Duration::from_millis(120)).await;
                    }
                    Ok(RepairProduced {
                        files: vec![("acceptance-001.json".into(), bad)],
                        originals: vec![json!({"name":"acceptance-001.json"})],
                        usage: Usage::default(),
                        process_failure: None,
                    })
                }
            },
            |files| validate_acceptance_fixture(&files[0].1, &snapshot),
            |files, error| artifact_diagnostics(files, &snapshot, error),
        )
        .await;
        assert_eq!(outcome.terminal, RepairTerminal::Budget);
        assert_eq!(
            *calls.lock().unwrap(),
            2,
            "截止时间已到后不能再发起第三次调用"
        );
        assert!(outcome
            .result
            .as_ref()
            .is_err_and(|error| error.starts_with("timeout")));
    }

    fn prompt_test_node(node_id: &str, config: Value, output: Option<&str>) -> NodeRun {
        NodeRun {
            id: format!("run-{node_id}"),
            node_id: node_id.into(),
            title: node_id.into(),
            kind: "exec".into(),
            status: "succeeded".into(),
            attempt: 1,
            reason: None,
            failure_class: None,
            started_at: None,
            ended_at: None,
            execution_task_id: None,
            execution_attempt_id: None,
            output: output.map(str::to_string),
            input: None,
            consumed: json!([]),
            usage: Usage::default(),
            config,
            artifact: None,
            review: None,
        }
    }

    #[test]
    fn shard_surface_ids_are_injected_into_official_reverse_prompt_only() {
        let inventory = json!({
            "kind":"surface_inventory","schemaVersion":1,
            "surfaces":[
                {"id":"surface-01-app-shell","facet":"interaction"},
                {"id":"surface-12-execution-ledger-worker","facet":"service"}
            ],
            "unknowns":[],"omissions":[]
        });
        let upstream = vec![prompt_test_node(
            "r03",
            json!({}),
            Some(&inventory.to_string()),
        )];
        let shard = prompt_test_node("r04", json!({"reverseRequiredFacet":"interaction"}), None);
        let prompt = exec_prompt_with_shard_instruction(true, &shard, &upstream, "基础提示".into());
        assert!(prompt.contains("表面编号约束（宿主注入）"));
        assert!(prompt.contains("surface-01-app-shell"));
        assert!(prompt.contains("禁止缩写"));
        assert!(!prompt.contains("surface-12-execution-ledger-worker"));

        let plain = prompt_test_node("r07", json!({}), None);
        assert_eq!(
            exec_prompt_with_shard_instruction(true, &plain, &upstream, "基础提示".into()),
            "基础提示"
        );
        // 非默认逆向路径不受影响。
        assert_eq!(
            exec_prompt_with_shard_instruction(false, &shard, &upstream, "基础提示".into()),
            "基础提示"
        );
    }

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
                    kind: None,
                },
                FlowEdge {
                    id: "re".into(),
                    from: "r".into(),
                    to: "e".into(),
                    condition: None,
                    kind: None,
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
        s.ingest(
            "codex",
            &json!({"type":"item.completed","item":{"type":"agent_message","text":"最终答复"}}),
        );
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

    #[test]
    fn codex_messages_keep_intermediate_replies_and_tool_pairs() {
        let mut output = Output::default();
        output.ingest("codex", &json!({"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"先检查目录"}}));
        output.ingest("codex", &json!({"type":"item.completed","item":{"id":"c1","type":"command_execution","command":"rg --files","aggregated_output":"src/main.rs","exit_code":0,"status":"completed"}}));
        output.ingest("codex", &json!({"type":"item.completed","item":{"id":"m2","type":"agent_message","text":"最终答复"}}));
        assert_eq!(output.text, "最终答复");
        assert_eq!(output.messages.len(), 4);
        assert_eq!(output.messages[0].role, "assistant");
        assert_eq!(output.messages[0].content, "先检查目录");
        assert_eq!(output.messages[1].role, "tool_use");
        assert_eq!(output.messages[1].meta["toolId"], "c1");
        assert_eq!(output.messages[2].role, "tool_result");
        assert_eq!(output.messages[2].content, "src/main.rs");
        assert_eq!(output.messages[3].content, "最终答复");
    }

    #[test]
    fn claude_messages_pair_tool_use_and_result() {
        let mut output = Output::default();
        output.ingest("claude", &json!({"type":"assistant","message":{"content":[{"type":"text","text":"读取文件"},{"type":"tool_use","id":"t1","name":"Read","input":{"path":"a.rs"}}]}}));
        output.ingest("claude", &json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"fn main() {}"}]}]}}));
        assert_eq!(output.messages.len(), 3);
        assert_eq!(output.messages[0].content, "读取文件");
        assert_eq!(output.messages[1].role, "tool_use");
        assert_eq!(output.messages[1].meta["toolId"], "t1");
        assert_eq!(output.messages[2].role, "tool_result");
        assert_eq!(output.messages[2].content, "fn main() {}");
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

enum PartitionSessionOutcome {
    Passed {
        session: review::ReviewSession,
        conclusion: review::ReviewConclusion,
    },
    Failed {
        session: review::ReviewSession,
        conclusion: review::ReviewConclusion,
    },
    Incomplete {
        session: Option<review::ReviewSession>,
        reason: String,
    },
}

async fn run_partition_session(
    app: &tauri::AppHandle,
    pid: &str,
    rid: &str,
    node: &NodeRun,
    config: &Value,
    input: &str,
    parallelism: usize,
    abort: watch::Receiver<bool>,
    root: &str,
) -> Result<PartitionSessionOutcome, String> {
    loop {
        if *abort.borrow() {
            if let Ok(Some(session)) = with_conn(|conn| review::get(conn, pid, &node.id)) {
                let _ = with_conn(|conn| review::cancel(conn, pid, &session.id, now_ms()));
            }
            return Err("cancelled：分区评审已停止".into());
        }
        let action =
            with_conn(|conn| review::advance(conn, pid, rid, &node.id, config, input, now_ms()))?;
        match action {
            review::ReviewAction::Calls { calls, .. } => {
                let mut tasks = tokio::task::JoinSet::new();
                for call in calls {
                    let app = app.clone();
                    let pid = pid.to_string();
                    let rid = rid.to_string();
                    let node = node.clone();
                    let abort = abort.clone();
                    let root = root.to_string();
                    tasks.spawn(async move {
                        let call_config = json!({
                            "cli":call.cli,"providerId":call.provider_id,"model":call.model,
                            "effort":call.effort,"permission":"plan","timeoutSec":call.timeout_sec
                        });
                        let result = call_cli(
                            &app,
                            &pid,
                            &rid,
                            &node,
                            &call.request_id,
                            &call_config,
                            &call.prompt,
                            &root,
                            true,
                            parallelism,
                            None,
                            abort,
                        )
                        .await;
                        let (text, usage, failure, reason, task_id, attempt_id) = match result {
                            Ok(value) => {
                                let failure =
                                    value.failure.as_ref().map(|s| classify(s).to_string());
                                (
                                    value.text,
                                    value.usage,
                                    failure,
                                    value.failure,
                                    Some(value.claim.task.id),
                                    Some(value.claim.attempt_id),
                                )
                            }
                            Err(error) => (
                                String::new(),
                                Usage::default(),
                                Some(classify(&error).to_string()),
                                Some(error),
                                None,
                                None,
                            ),
                        };
                        with_conn(|conn| {
                            review::submit_reply(
                                conn,
                                &pid,
                                &call.session_id,
                                review::ReviewReply {
                                    request_id: call.request_id,
                                    text,
                                    tokens: usage.total(),
                                    cost: usage.cost,
                                    failure_class: failure,
                                    reason,
                                    execution_task_id: task_id,
                                    execution_attempt_id: attempt_id,
                                },
                                now_ms(),
                            )
                            .map(|_| ())
                        })
                    });
                }
                let mut failed = None;
                while let Some(result) = tasks.join_next().await {
                    match result {
                        Ok(Ok(())) => {}
                        Ok(Err(error)) => failed = Some(error),
                        Err(_) => failed = Some("exec_failed：分区评审任务意外中断".into()),
                    }
                }
                if let Some(error) = failed {
                    return Err(if *abort.borrow() {
                        "cancelled：分区评审进程已全部停止".into()
                    } else {
                        error
                    });
                }
            }
            review::ReviewAction::WaitingHuman { session } => {
                with_conn(|conn| {
                    run::update_node(
                        conn,
                        pid,
                        rid,
                        &node.id,
                        "failed",
                        Some("分区评审需要人工终裁，自动循环不能代替人工"),
                        Some("review_incomplete"),
                        None,
                    )
                })?;
                return Ok(PartitionSessionOutcome::Incomplete {
                    session: Some(session),
                    reason: "分区评审需要人工终裁".into(),
                });
            }
            review::ReviewAction::Complete {
                session,
                conclusion,
            } => {
                let passed = conclusion.verdict == "pass";
                let incomplete = conclusion.verdict == "incomplete";
                let output = serde_json::to_string(&conclusion).map_err(|e| e.to_string())?;
                with_conn(|conn| {
                    run::update_node(
                        conn,
                        pid,
                        rid,
                        &node.id,
                        if passed { "succeeded" } else { "failed" },
                        if incomplete {
                            Some("分区评审未完成")
                        } else if passed {
                            None
                        } else {
                            Some("分区评审未通过")
                        },
                        if passed {
                            None
                        } else {
                            Some("review_rejected")
                        },
                        Some(&output),
                    )
                })?;
                return if passed {
                    Ok(PartitionSessionOutcome::Passed {
                        session,
                        conclusion,
                    })
                } else if incomplete {
                    Ok(PartitionSessionOutcome::Incomplete {
                        session: Some(session),
                        reason: "分区评审结论不完整".into(),
                    })
                } else {
                    Ok(PartitionSessionOutcome::Failed {
                        session,
                        conclusion,
                    })
                };
            }
            review::ReviewAction::Waiting { .. } => {
                return Err("exec_failed：分区评审存在未回收的已发调用".into())
            }
        }
    }
}

fn partition_placeholder(partition: &run::ReviewPartition, status: &str, reason: &str) -> Value {
    json!({
        "partitionId":partition.partition_id,
        "kind":partition.kind,
        "status":status,
        "verdict":Value::Null,
        "summary":reason,
        "issues":[],
        "inputHash":partition.input_hash,
        "meta":partition.meta
    })
}

async fn execute_partitioned_review(
    app: &tauri::AppHandle,
    detail: &RunDetail,
    main_node: &NodeRun,
    parallelism: usize,
    abort: watch::Receiver<bool>,
    snapshots: &Value,
    project_root: &std::path::Path,
) -> Result<(), String> {
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let partitions = match run::build_review_partitions(detail, snapshots) {
        Ok(partitions) => partitions,
        Err(error) => {
            return finish_partitioned_review_failure(app, pid, rid, main_node, &error).await;
        }
    };
    let base_config: review::ReviewConfig = match serde_json::from_value(main_node.config.clone()) {
        Ok(config) => config,
        Err(error) => {
            return finish_partitioned_review_failure(
                app,
                pid,
                rid,
                main_node,
                &format!("评审配置无效：{error}"),
            )
            .await;
        }
    };
    let mut remaining_tokens = base_config.max_tokens;
    let mut remaining_cost = base_config.max_cost;
    let mut budget_unknown = false;
    let mut handoffs = Vec::with_capacity(partitions.len());
    for partition in &partitions {
        handoffs.push(files::handoff(project_root, rid, &partition.text)?);
    }
    let root_text = project_root.to_string_lossy().to_string();
    let mut results = Vec::new();
    let total = partitions.len();
    let mut index = 0;
    while index < total {
        let partition = &partitions[index];
        if *abort.borrow() {
            break;
        }
        let budget_exhausted = remaining_tokens == Some(0)
            || remaining_cost.is_some_and(|cost| cost <= 0.0)
            || budget_unknown;
        if budget_exhausted {
            break;
        }
        let node_id = format!(
            "{}{:03}_{:03}",
            run::REVIEW_PARTITION_NODE_PREFIX,
            main_node.attempt,
            index + 1
        );
        let spec = FlowNode {
            id: node_id.clone(),
            kind: "review".into(),
            title: partition.partition_id.clone(),
            x: 0.,
            y: 0.,
            config: main_node.config.clone(),
        };
        let hidden_id = with_conn(|conn| run::insert_node(conn, pid, rid, &spec, 1))?;
        let hidden_node = NodeRun {
            id: hidden_id.clone(),
            node_id: node_id,
            title: partition.partition_id.clone(),
            kind: "review".into(),
            status: "pending".into(),
            attempt: 1,
            reason: None,
            failure_class: None,
            started_at: None,
            ended_at: None,
            execution_task_id: None,
            execution_attempt_id: None,
            output: None,
            input: None,
            consumed: json!([]),
            usage: Usage::default(),
            config: main_node.config.clone(),
            artifact: None,
            review: None,
        };
        let partition_row = with_conn(|conn| {
            run::begin_review_partition(
                conn,
                pid,
                rid,
                &main_node.id,
                partition,
                &handoffs[index],
                &hidden_id,
                1,
            )
        })?;
        let mut session_config = base_config.clone();
        session_config.max_tokens = remaining_tokens;
        session_config.max_cost = remaining_cost;
        let config_value =
            serde_json::to_value(&session_config).map_err(|error| error.to_string())?;
        let outcome = run_partition_session(
            app,
            pid,
            rid,
            &hidden_node,
            &config_value,
            &partition.text,
            parallelism,
            abort.clone(),
            &root_text,
        )
        .await;
        let (status, verdict, summary, issues, conclusion, session, usage) = match outcome {
            Ok(PartitionSessionOutcome::Passed {
                session,
                conclusion,
            }) => (
                "passed",
                Some(conclusion.verdict.clone()),
                Some(conclusion.summary.clone()),
                conclusion.issues.clone(),
                Some(conclusion),
                Some(session.clone()),
                Some(session.usage.clone()),
            ),
            Ok(PartitionSessionOutcome::Failed {
                session,
                conclusion,
            }) => (
                "failed",
                Some(conclusion.verdict.clone()),
                Some(conclusion.summary.clone()),
                conclusion.issues.clone(),
                Some(conclusion),
                Some(session.clone()),
                Some(session.usage.clone()),
            ),
            Ok(PartitionSessionOutcome::Incomplete { session, reason }) => (
                "incomplete",
                session
                    .as_ref()
                    .and_then(|session| session.conclusion.as_ref())
                    .map(|conclusion| conclusion.verdict.clone()),
                Some(reason),
                session
                    .as_ref()
                    .and_then(|session| session.conclusion.as_ref())
                    .map(|conclusion| conclusion.issues.clone())
                    .unwrap_or_default(),
                session
                    .as_ref()
                    .and_then(|session| session.conclusion.clone()),
                session.clone(),
                session.map(|session| session.usage),
            ),
            Err(error) => (
                "incomplete",
                None,
                Some(error.clone()),
                Vec::new(),
                None,
                None,
                None,
            ),
        };
        let session_id = session.as_ref().map(|session| session.id.clone());
        let conclusion_value = conclusion
            .as_ref()
            .and_then(|conclusion| serde_json::to_value(conclusion).ok());
        let artifact = json!({
            "kind":"review_partition","artifactStatus":"sealed",
            "partitionId":partition.partition_id,"kindName":partition.kind,
            "input":handoffs[index],"inputHash":partition.input_hash,
            "byteLength":partition.text.len(),"meta":partition.meta,
            "execution":{
                "nodeRunId":hidden_id,"attempt":1,"sessionId":session_id,
                "usage":usage
            },
            "conclusion":conclusion_value
        });
        with_conn(|conn| {
            run::finish_review_partition(
                conn,
                pid,
                rid,
                &partition_row,
                status,
                verdict.as_deref(),
                summary.as_deref(),
                &issues,
                conclusion_value.as_ref(),
                session_id.as_deref(),
                &hidden_id,
                1,
                artifact.clone(),
            )
        })?;
        if status == "incomplete" && session.is_none() {
            let _ = with_conn(|conn| {
                run::update_node(
                    conn,
                    pid,
                    rid,
                    &hidden_id,
                    "failed",
                    summary.as_deref(),
                    Some("review_incomplete"),
                    None,
                )
            });
        }
        results.push(json!({
            "partitionId":partition.partition_id,
            "kind":partition.kind,
            "status":status,
            "verdict":verdict,
            "summary":summary,
            "issues":issues,
            "inputHash":partition.input_hash,
            "meta":partition.meta,
            "artifact":artifact
        }));
        if let Some(usage) = usage {
            if let Some(tokens) = remaining_tokens {
                if usage.unknown_tokens > 0 {
                    budget_unknown = true;
                    remaining_tokens = Some(0);
                } else {
                    remaining_tokens = Some(tokens.saturating_sub(usage.tokens));
                }
            }
            if let Some(cost) = remaining_cost {
                if usage.unknown_cost > 0 {
                    budget_unknown = true;
                    remaining_cost = Some(0.0);
                } else {
                    remaining_cost = Some((cost - usage.cost).max(0.0));
                }
            }
        }
        index += 1;
        if status != "passed" && !status.eq("failed") {
            // 不完整分区保留已收集结果；预算未知或取消时停止后续自动调用。
            if budget_unknown || *abort.borrow() {
                break;
            }
        }
    }
    let global_result;
    let stop_reason = if *abort.borrow() {
        "取消，未执行"
    } else if budget_unknown {
        "预算用量未知，停止后续调用，未执行"
    } else {
        "预算耗尽，未执行"
    };
    for pending in index..total {
        let partition = &partitions[pending];
        with_conn(|conn| {
            run::record_unrun_review_partition(
                conn,
                pid,
                rid,
                &main_node.id,
                &partition.partition_id,
                &partition.kind,
                &partition.input_hash,
                partition.text.len(),
                stop_reason,
                Some(&handoffs[pending]),
            )
        })?;
        results.push(partition_placeholder(partition, "incomplete", stop_reason));
    }
    let global_partition = run::build_global_cross_check(detail, snapshots, &results);
    match global_partition {
        Ok(partition) => {
            let budget_exhausted = remaining_tokens == Some(0)
                || remaining_cost.is_some_and(|cost| cost <= 0.0)
                || budget_unknown;
            if *abort.borrow() || budget_exhausted {
                let reason = if *abort.borrow() {
                    "取消，全局交叉检查未执行"
                } else {
                    "预算耗尽，全局交叉检查未执行"
                };
                let _ = with_conn(|conn| {
                    run::record_unrun_review_partition(
                        conn,
                        pid,
                        rid,
                        &main_node.id,
                        &partition.partition_id,
                        &partition.kind,
                        &partition.input_hash,
                        partition.text.len(),
                        reason,
                        None,
                    )
                });
                global_result = Some(partition_placeholder(&partition, "incomplete", reason));
            } else {
                let handoff = files::handoff(project_root, rid, &partition.text)?;
                let node_id = format!(
                    "{}{:03}_{:03}",
                    run::REVIEW_PARTITION_NODE_PREFIX,
                    main_node.attempt,
                    total + 1
                );
                let spec = FlowNode {
                    id: node_id.clone(),
                    kind: "review".into(),
                    title: partition.partition_id.clone(),
                    x: 0.,
                    y: 0.,
                    config: main_node.config.clone(),
                };
                let hidden_id = with_conn(|conn| run::insert_node(conn, pid, rid, &spec, 1))?;
                let hidden_node = NodeRun {
                    id: hidden_id.clone(),
                    node_id,
                    title: partition.partition_id.clone(),
                    kind: "review".into(),
                    status: "pending".into(),
                    attempt: 1,
                    reason: None,
                    failure_class: None,
                    started_at: None,
                    ended_at: None,
                    execution_task_id: None,
                    execution_attempt_id: None,
                    output: None,
                    input: None,
                    consumed: json!([]),
                    usage: Usage::default(),
                    config: main_node.config.clone(),
                    artifact: None,
                    review: None,
                };
                let partition_row = with_conn(|conn| {
                    run::begin_review_partition(
                        conn,
                        pid,
                        rid,
                        &main_node.id,
                        &partition,
                        &handoff,
                        &hidden_id,
                        1,
                    )
                })?;
                let mut session_config = base_config.clone();
                session_config.max_tokens = remaining_tokens;
                session_config.max_cost = remaining_cost;
                let config_value =
                    serde_json::to_value(&session_config).map_err(|error| error.to_string())?;
                let outcome = run_partition_session(
                    app,
                    pid,
                    rid,
                    &hidden_node,
                    &config_value,
                    &partition.text,
                    parallelism,
                    abort.clone(),
                    &root_text,
                )
                .await;
                let (status, verdict, summary, issues, conclusion, session) = match outcome {
                    Ok(PartitionSessionOutcome::Passed {
                        session,
                        conclusion,
                    }) => (
                        "passed",
                        Some(conclusion.verdict.clone()),
                        Some(conclusion.summary.clone()),
                        conclusion.issues.clone(),
                        Some(conclusion),
                        Some(session),
                    ),
                    Ok(PartitionSessionOutcome::Failed {
                        session,
                        conclusion,
                    }) => (
                        "failed",
                        Some(conclusion.verdict.clone()),
                        Some(conclusion.summary.clone()),
                        conclusion.issues.clone(),
                        Some(conclusion),
                        Some(session),
                    ),
                    Ok(PartitionSessionOutcome::Incomplete { session, reason }) => (
                        "incomplete",
                        session
                            .as_ref()
                            .and_then(|session| session.conclusion.as_ref())
                            .map(|conclusion| conclusion.verdict.clone()),
                        Some(reason),
                        session
                            .as_ref()
                            .and_then(|session| session.conclusion.as_ref())
                            .map(|conclusion| conclusion.issues.clone())
                            .unwrap_or_default(),
                        session
                            .as_ref()
                            .and_then(|session| session.conclusion.clone()),
                        session,
                    ),
                    Err(error) => ("incomplete", None, Some(error), Vec::new(), None, None),
                };
                let session_id = session.as_ref().map(|session| session.id.clone());
                let conclusion_value = conclusion
                    .as_ref()
                    .and_then(|conclusion| serde_json::to_value(conclusion).ok());
                let artifact = json!({
                    "kind":"review_partition","artifactStatus":"sealed",
                    "partitionId":partition.partition_id,"kindName":partition.kind,
                    "input":handoff,"inputHash":partition.input_hash,
                    "byteLength":partition.text.len(),"meta":partition.meta,
                    "execution":{
                        "nodeRunId":hidden_id,"attempt":1,"sessionId":session_id,
                        "usage":session.as_ref().map(|session| session.usage.clone())
                    },
                    "conclusion":conclusion_value
                });
                with_conn(|conn| {
                    run::finish_review_partition(
                        conn,
                        pid,
                        rid,
                        &partition_row,
                        status,
                        verdict.as_deref(),
                        summary.as_deref(),
                        &issues,
                        conclusion_value.as_ref(),
                        session_id.as_deref(),
                        &hidden_id,
                        1,
                        artifact.clone(),
                    )
                })?;
                if status == "incomplete" && session.is_none() {
                    let _ = with_conn(|conn| {
                        run::update_node(
                            conn,
                            pid,
                            rid,
                            &hidden_id,
                            "failed",
                            summary.as_deref(),
                            Some("review_incomplete"),
                            None,
                        )
                    });
                }
                global_result = Some(json!({
                    "partitionId":partition.partition_id,
                    "kind":partition.kind,
                    "status":status,
                    "verdict":verdict,
                    "summary":summary,
                    "issues":issues,
                    "inputHash":partition.input_hash,
                    "meta":partition.meta,
                    "artifact":artifact
                }));
            }
        }
        Err(error) => {
            let _ = with_conn(|conn| {
                run::record_unrun_review_partition(
                    conn,
                    pid,
                    rid,
                    &main_node.id,
                    "global:cross-check",
                    "global_cross_check",
                    "",
                    0,
                    &error,
                    None,
                )
            });
            global_result = Some(json!({
                "partitionId":"global:cross-check","kind":"global_cross_check",
                "status":"incomplete","verdict":null,"summary":error,"issues":[],
                "inputHash":"","meta":{}
            }));
        }
    }

    let (verdict, summary) = run::partitioned_review_verdict(&results, global_result.as_ref());
    let output = json!({
        "verdict":verdict,"rule":"partitioned_all_pass","summary":summary,
        "partitionCount":results.len(),"global":global_result.as_ref().map(|global| {
            json!({"status":global["status"],"verdict":global["verdict"],"summary":global["summary"]})
        })
    });
    let manifest = results
        .iter()
        .map(|partition| {
            json!({
                "partitionId":partition["partitionId"],"kind":partition["kind"],
                "inputHash":partition["inputHash"],"status":partition["status"],
                "verdict":partition["verdict"]
            })
        })
        .collect::<Vec<_>>();
    let artifact = json!({
        "kind":"partitioned_review","artifactStatus":"sealed",
        "verdict":verdict,"summary":summary,"partitions":results,
        "global":global_result,"manifest":manifest
    });
    with_conn(|conn| {
        let tx = conn
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        tx.execute(
            "UPDATE orchestration_node_run SET inputText=?1,artifactJson=?2 WHERE id=?3 AND projectId=?4",
            params![
                serde_json::to_string(&manifest).map_err(|error| error.to_string())?,
                artifact.to_string(),
                main_node.id,
                pid
            ],
        )
        .map_err(|error| error.to_string())?;
        let stopping = run::get(&tx, pid, rid)?.summary.status == "stopping" || *abort.borrow();
        let status = if stopping {
            "cancelled"
        } else if verdict == "pass" {
            "succeeded"
        } else {
            "failed"
        };
        let failure = if stopping {
            None
        } else {
            match verdict.as_str() {
                "incomplete" => Some("review_incomplete"),
                "fail" => Some("review_rejected"),
                _ => None,
            }
        };
        if !run::update_node(
            &tx,
            pid,
            rid,
            &main_node.id,
            status,
            Some(&summary),
            failure,
            Some(&output.to_string()),
        )? {
            return Err("cancelled：分区评审主尝试已失效".into());
        }
        tx.commit().map_err(|error| error.to_string())
    })?;
    Ok(())
}

async fn finish_partitioned_review_failure(
    _app: &tauri::AppHandle,
    pid: &str,
    rid: &str,
    main_node: &NodeRun,
    error: &str,
) -> Result<(), String> {
    let output = json!({
        "verdict":"incomplete","rule":"partitioned_all_pass","summary":error
    });
    let artifact = json!({
        "kind":"partitioned_review","artifactStatus":"failed","validationError":error
    });
    with_conn(|conn| {
        let tx = conn
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        tx.execute(
            "UPDATE orchestration_node_run SET artifactJson=?1 WHERE id=?2 AND projectId=?3",
            params![artifact.to_string(), main_node.id, pid],
        )
        .map_err(|error| error.to_string())?;
        if !run::update_node(
            &tx,
            pid,
            rid,
            &main_node.id,
            "failed",
            Some(error),
            Some("review_incomplete"),
            Some(&output.to_string()),
        )? {
            return Err("cancelled：分区评审主尝试已失效".into());
        }
        tx.commit().map_err(|error| error.to_string())
    })?;
    Ok(())
}
