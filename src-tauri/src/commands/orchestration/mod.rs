//! CR-121 / FEAT-031：应用存活期间的流程编排；不承诺关闭应用后的调度。
#[cfg(test)]
mod acceptance_tests;
mod actions;
pub(crate) mod collaboration;
#[cfg(test)]
mod reverse_v6_e2e_tests;
#[cfg(test)]
mod template_tests;
pub(super) use actions::capture_inputs;
pub mod cron;
mod designer_execution;
pub(crate) mod designer_host_io;
pub(crate) mod designer_io;
pub mod engine;
mod execution_tools;
mod executors;
mod external_executor;
pub(crate) mod model_output_json;
pub(crate) mod platform_tools;
mod tool_approvals;
mod tool_policy_gateway;
/// File tools served by the node-scoped MCP adapter instead of the platform catalog.
pub(super) const EXECUTION_FILE_TOOLS: [&str; 5] =
    ["fs_read", "fs_glob", "fs_grep", "fs_write", "fs_edit"];
pub mod files;
pub mod flow;
pub mod ledger;
pub(crate) mod plan_patch;
pub mod planner;
mod refactor_report;
pub mod repomap;
mod reverse_augmentation;
mod reverse_coverage;
mod reverse_default;
mod reverse_facts;
pub(crate) mod reverse_reconcile;
mod reverse_reconcile_store;
// CR-208 / FEAT-005：逆向特性评分台账与来源台账（DB-CR208）；命令供宿主节点与需求树只读查询使用。
mod reverse_scan_batches;
mod reverse_scan_priority;
pub mod reverse_score;
mod reverse_synthesis;
mod reverse_template;
mod reverse_windows;
pub mod review;
pub mod review_artifact_transport;
pub mod review_artifacts;
pub mod run;
mod run_memory;
pub mod runtime;
pub mod scheduler;
pub mod scope;
pub mod store;
pub mod template;
#[cfg(test)]
mod tests;
pub mod types;
use rusqlite::Connection;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use types::*;
pub fn with_conn<T>(f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let guard = crate::db::conn()?;
    f(guard.as_ref().ok_or("数据库尚未初始化")?)
}

fn capabilities(conn: &Connection, pid: &str) -> Result<Value, String> {
    let root = store::project(conn, pid, None)?;
    let scope: String = conn
        .query_row("SELECT type FROM project WHERE id=?1", [pid], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let mut reasons: Vec<String> = vec![];
    if !std::path::Path::new(&root).is_dir() {
        reasons.push("项目目录不存在；请检查项目设置".into());
    }
    let executors = executors::snapshot(conn)?;
    if !executors.iter().any(|executor| executor.available) {
        reasons.push("CLI未安装或全部停用；请到设置→SDK与CLI配置".into());
    }
    let available = executors
        .iter()
        .any(|executor| executor.available && !executor.models.is_empty());
    if !available {
        reasons.push("没有可用模型；请到设置→模型管理配置供应商、密钥与模型".into());
    }
    let review_clis: Vec<_> = executors
        .iter()
        .filter(|executor| executor.available)
        .map(|executor| executor.id.clone())
        .collect();
    Ok(
        json!({"root":root,"scope":scope,"reasons":reasons,"executors":executors,"reviewClis":review_clis,
        "note":"仅在应用运行期间触发；执行器与模型沿用 AI 会话配置，评审只读取本次指定资料；原生Office导出未接入"}),
    )
}
/// CR-190：执行能力/流程列表/流程详情等只读查询移到后台线程，避免阻塞 WebView 主线程。
#[tauri::command]
pub async fn orchestration_capabilities(project_id: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || with_conn(|c| capabilities(c, &project_id)))
        .await
        .map_err(|error| format!("ORCHESTRATION_CAPABILITIES_WORKER_FAILED: {error}"))?
}

#[tauri::command]
pub async fn orchestration_tool_approvals(
    project_id: String,
    run_id: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|conn| {
            serde_json::to_value(tool_approvals::list(conn, &project_id, &run_id)?)
                .map_err(|_| "节点审批记录无法编码".into())
        })
    })
    .await
    .map_err(|error| format!("ORCHESTRATION_TOOL_APPROVALS_WORKER_FAILED: {error}"))?
}

#[tauri::command]
pub fn orchestration_tool_approval_decide(
    project_id: String,
    run_id: String,
    approval_id: String,
    expected_args_hash: String,
    decision: String,
) -> Result<Value, String> {
    let result = with_conn(|conn| {
        serde_json::to_value(tool_approvals::decide(
            conn,
            &project_id,
            &run_id,
            &approval_id,
            &expected_args_hash,
            &decision,
            crate::models::now_ms(),
        )?)
        .map_err(|_| "节点审批决定无法编码".into())
    })?;
    scheduler::notify();
    Ok(result)
}
#[tauri::command]
pub fn orchestration_authorize(
    project_id: String,
    enabled: bool,
    reason: String,
) -> Result<Value, String> {
    if reason.trim().is_empty() || reason.len() > 4000 {
        return Err("请填写1～4000字节的授权或撤销理由".into());
    }
    let result = with_conn(|c| {
        let root = store::project(c, &project_id, None)?;
        if enabled && !std::path::Path::new(&root).is_dir() {
            return Err("项目目录不存在，无法授权执行".into());
        }
        let now = crate::models::now_ms();
        c.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,createdAt,updatedAt,rootUri) VALUES(?1,?2,'local-user',?3,?4,?4,?5) ON CONFLICT(projectId) DO UPDATE SET enabled=excluded.enabled,reason=excluded.reason,actor=excluded.actor,updatedAt=excluded.updatedAt,rootUri=excluded.rootUri",params![project_id,enabled,reason.trim(),now,root]).map_err(|e|e.to_string())?;
        if !enabled {
            c.execute(
                "UPDATE orchestration_flow SET enabled=0 WHERE projectId=?1",
                [&project_id],
            )
            .map_err(|e| e.to_string())?;
        }
        store::event(
            c,
            &project_id,
            None,
            None,
            None,
            if enabled {
                "project_authorized"
            } else {
                "project_authorization_revoked"
            },
            json!({"actor":"local-user","reason":reason.trim(),"root":root}),
        )?;
        capabilities(c, &project_id)
    })?;
    if !enabled {
        runtime::stop(&project_id, None);
    }
    Ok(result)
}
#[tauri::command]
pub async fn orchestration_flow_list(
    project_id: String,
    scope: String,
) -> Result<Vec<FlowSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || with_conn(|c| flow::list(c, &project_id, &scope)))
        .await
        .map_err(|error| format!("ORCHESTRATION_FLOW_LIST_WORKER_FAILED: {error}"))?
}
#[tauri::command]
pub async fn orchestration_flow_get(
    project_id: String,
    flow_id: String,
) -> Result<FlowDetail, String> {
    tauri::async_runtime::spawn_blocking(move || with_conn(|c| flow::get(c, &project_id, &flow_id)))
        .await
        .map_err(|error| format!("ORCHESTRATION_FLOW_GET_WORKER_FAILED: {error}"))?
}
#[tauri::command]
pub fn orchestration_flow_validate(definition: FlowDefinition) -> Vec<ValidationIssue> {
    flow::validate(&definition)
}
#[tauri::command]
pub fn orchestration_flow_save(input: SaveFlowInput) -> Result<FlowDetail, String> {
    with_conn(|c| flow::save(c, &input))
}
#[tauri::command]
pub fn orchestration_flow_save_and_activate(
    input: SaveFlowInput,
    confirm_pause: bool,
) -> Result<FlowDetail, String> {
    let detail = with_conn(|conn| flow::save_and_activate(conn, &input, confirm_pause))?;
    if !detail.summary.enabled {
        scheduler::notify();
    }
    Ok(detail)
}
#[tauri::command]
pub fn orchestration_flow_publish(
    project_id: String,
    flow_id: String,
    revision: i64,
) -> Result<FlowDetail, String> {
    with_conn(|c| {
        let draft = flow::get(c, &project_id, &flow_id)?;
        runtime::preflight(c, &project_id, &draft.definition)?;
        flow::publish(c, &project_id, &flow_id, revision)
    })
}
#[tauri::command]
pub fn orchestration_flow_schedule(
    project_id: String,
    flow_id: String,
    enabled: bool,
) -> Result<FlowDetail, String> {
    let detail = with_conn(|c| scheduler::set_enabled(c, &project_id, &flow_id, enabled))?;
    if enabled {
        scheduler::notify();
    }
    Ok(detail)
}
/// CR-220：一次性初始化既有全局模板（正向开发/逆向整理/重构前重大问题分析）。
#[tauri::command]
pub fn orchestration_template_seed_defaults(
    defaults: Vec<template::DefaultTemplateInput>,
) -> Result<bool, String> {
    with_conn(|c| template::seed_defaults(c, &defaults))
}
/// CR-213：模板列表（当前项目可见的项目模板 + 全局模板）。
#[tauri::command]
pub fn orchestration_template_list(
    project_id: String,
) -> Result<Vec<template::TemplateSummary>, String> {
    with_conn(|c| template::list(c, &project_id))
}
#[tauri::command]
pub fn orchestration_template_get(
    project_id: String,
    template_id: String,
) -> Result<template::TemplateDetail, String> {
    with_conn(|c| template::get(c, &project_id, &template_id))
}
#[tauri::command]
pub fn orchestration_template_save(
    input: template::SaveTemplateInput,
) -> Result<template::TemplateDetail, String> {
    with_conn(|c| template::save(c, &input))
}
#[tauri::command]
pub fn orchestration_template_delete(
    project_id: String,
    template_id: String,
) -> Result<(), String> {
    with_conn(|c| template::delete(c, &project_id, &template_id))
}
#[tauri::command]
pub fn orchestration_template_confirm_preview(
    input: template::ConfirmTemplatePreviewInput,
) -> Result<template::TemplateDetail, String> {
    with_conn(|c| template::confirm_preview(c, &input))
}
#[tauri::command]
pub fn orchestration_flow_create_from_template(
    input: template::CreateFlowFromTemplateInput,
) -> Result<FlowDetail, String> {
    with_conn(|c| template::create_flow(c, &input))
}
#[tauri::command]
pub fn orchestration_flow_delete(project_id: String, flow_id: String) -> Result<(), String> {
    with_conn(|c| flow::delete(c, &project_id, &flow_id))
}
#[tauri::command]
pub fn orchestration_flow_duplicate(
    project_id: String,
    flow_id: String,
) -> Result<FlowDetail, String> {
    with_conn(|c| flow::duplicate(c, &project_id, &flow_id))
}
#[tauri::command]
pub async fn orchestration_source_scope(
    project_id: String,
    direction: String,
) -> Result<SourceScope, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = with_conn(|conn| store::project(conn, &project_id, None))?;
        scope::inventory(&root, &direction, direction == "reverse")
    })
    .await
    .map_err(|_| "源码范围盘点任务中断".to_string())?
}

fn reverse_executor(
    conn: &Connection,
    project_id: &str,
    restricted: bool,
) -> Result<(Value, Value), String> {
    let candidates = executors::snapshot(conn)?;
    let active: Vec<_> = candidates
        .iter()
        .filter(|executor| executor.available)
        .collect();
    let project_choice: Option<(String, String, String)> = conn
        .query_row(
            "SELECT cliId,providerId,modelId FROM session WHERE projectId=?1 AND runner='cli'
         AND coalesce(cliId,'')<>'' AND coalesce(providerId,'')<>'' AND coalesce(modelId,'')<>''
         ORDER BY updatedAt DESC,id ASC LIMIT 1",
            [project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let select_cli = |provider: &str, model: &str| {
        active
            .iter()
            .find(|executor| {
                executor.models.iter().any(|candidate| {
                    candidate.provider_id == provider && candidate.model_id == model
                })
            })
            .map(|executor| executor.id.clone())
    };
    let project_choice = project_choice.filter(|(cli, provider, model)| {
        active.iter().any(|executor| {
            executor.id == *cli
                && executor.models.iter().any(|candidate| {
                    candidate.provider_id == *provider && candidate.model_id == *model
                })
        })
    });
    let (cli, provider, model) = match project_choice {
        Some(choice) => choice,
        None => {
            let raw: Option<String> = conn.query_row(
                "SELECT value FROM setting_default WHERE scope='global' AND key='chat.lastModel' AND value IS NOT NULL",
                [], |row| row.get(0),
            ).optional().map_err(|error| error.to_string())?;
            let choice = raw
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .unwrap_or_default();
            let provider = cfg_str(&choice, "providerId", "");
            let model = cfg_str(&choice, "modelId", "");
            if let Some(cli) = select_cli(provider, model) {
                (cli, provider.to_string(), model.to_string())
            } else if let Some(executor) = active.first() {
                let model = executor.models.first().ok_or("没有可用的编排模型")?;
                (
                    executor.id.clone(),
                    model.provider_id.clone(),
                    model.model_id.clone(),
                )
            } else {
                (String::new(), String::new(), String::new())
            }
        }
    };
    let permission = candidates
        .iter()
        .find(|candidate| candidate.id == cli)
        .map(|candidate| candidate.default_permission.as_str())
        .unwrap_or("default");
    let effort = candidates
        .iter()
        .find(|candidate| candidate.id == cli)
        .and_then(|executor| {
            executor
                .models
                .iter()
                .find(|candidate| candidate.provider_id == provider && candidate.model_id == model)
        })
        .and_then(|candidate| {
            candidate.default_effort.as_deref().filter(|value| {
                crate::commands::chat::validate_execution_effort(candidate, Some(value)).is_ok()
            })
        })
        .unwrap_or("");
    let execution = json!({"cli":cli,"providerId":provider,"model":model,"permission":permission,"effort":effort,"timeoutSec":1800,"retries":0});
    let reviewer = active
        .iter()
        .find(|executor| {
            executor.id != cli
                && executor.models.iter().any(|candidate| {
                    candidate.provider_id == provider && candidate.model_id == model
                })
        })
        .map(|executor| executor.id.clone())
        .unwrap_or_else(|| cli.clone());
    let members = if reviewer.is_empty() {
        json!([])
    } else {
        json!([
            {"id":"content-review","cli":reviewer,"providerId":provider,"model":model,"role":"内容正确性"},
            {"id":"coverage-review","cli":reviewer,"providerId":provider,"model":model,"role":"证据与覆盖"}
        ])
    };
    let review = if restricted {
        json!({"members":members,"reviewInputMode":"restricted_artifact_read","rounds":1,"rule":"all_pass","timeoutSec":300})
    } else {
        json!({"members":[
        {"id":"content-review","cli":reviewer,"providerId":provider,"model":model,"role":"内容正确性"},
        {"id":"coverage-review","cli":reviewer,"providerId":provider,"model":model,"role":"证据与覆盖"}
    ],"rounds":1,"rule":"all_pass","timeoutSec":300})
    };
    Ok((execution, review))
}

#[tauri::command]
pub async fn orchestration_reverse_default(
    project_id: String,
    legacy: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (root, execution, review) = with_conn(|conn| {
            let root = store::project(conn, &project_id, Some("code"))?;
            let (execution, review) =
                reverse_executor(conn, &project_id, !legacy.unwrap_or(false))?;
            Ok((root, execution, review))
        })?;
        let source = scope::inventory(&root, "reverse", false)?;
        if source.file_count == 0 && !source.truncated {
            return Err("SOURCE_SCOPE_EMPTY：未发现产品源码".into());
        }
        let legacy = legacy.unwrap_or(false);
        let definition = if legacy {
            reverse_default::template(&source.paths, &execution, &review)
        } else {
            reverse_default::quality_template(&execution, &review)
        };
        let profile = start_config(&definition)["initialProfile"].clone();
        Ok(json!({
            "definition":definition,
            "profile":if profile.is_null() { json!({}) } else { profile },
            "sourceFileCount":source.file_count,
            "truncated":source.truncated,
            "templateVersion":if legacy { json!(3) } else { json!(9) }
        }))
    })
    .await
    .map_err(|_| "读取逆向模板任务中断".to_string())?
}
fn plan_executors(definition: &FlowDefinition) -> Vec<PlanExecutor> {
    let mut rows = vec![];
    for node in &definition.nodes {
        if node.uses_execution_cli() {
            rows.push(PlanExecutor {
                node_id: node.id.clone(),
                title: node.title.clone(),
                kind: node.kind.clone(),
                cli: cfg_str(&node.config, "cli", "").to_string(),
                provider_id: cfg_str(&node.config, "providerId", "").to_string(),
                model: cfg_str(&node.config, "model", "").to_string(),
                effort: cfg_str(&node.config, "effort", "").to_string(),
                permission: cfg_str(&node.config, "permission", "plan").to_string(),
            });
        } else if node.kind == "review" {
            for member in node
                .config
                .get("members")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                rows.push(PlanExecutor {
                    node_id: node.id.clone(),
                    title: node.title.clone(),
                    kind: "review".into(),
                    cli: cfg_str(member, "cli", "").to_string(),
                    provider_id: cfg_str(member, "providerId", "").to_string(),
                    model: cfg_str(member, "model", "").to_string(),
                    effort: cfg_str(member, "effort", "").to_string(),
                    permission: "plan".into(),
                });
            }
        }
    }
    rows
}
struct PreparedPlanSnapshot {
    direction: String,
    plan_hash: String,
    published_version_id: String,
    version_no: i64,
    executors: Vec<PlanExecutor>,
    blockers: Vec<String>,
    reverse_root: Option<String>,
}

fn prepare_plan_db_snapshot(
    conn: &Connection,
    project_id: &str,
    flow_id: &str,
) -> Result<PreparedPlanSnapshot, String> {
    let flow = flow::get(conn, project_id, flow_id)?;
    let definition = flow
        .published_definition
        .as_ref()
        .ok_or("请先发布流程，再确认执行计划")?;
    let version_id = flow
        .summary
        .published_version_id
        .clone()
        .ok_or("请先发布流程，再确认执行计划")?;
    let direction = definition.direction().to_string();
    let mut blockers = vec![];
    if let Err(error) = runtime::preflight(conn, project_id, definition) {
        blockers.push(error);
    }
    let capability = capabilities(conn, project_id)?;
    blockers.extend(
        capability
            .get("reasons")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_string),
    );
    blockers.sort();
    blockers.dedup();
    let reverse_root = if definition.is_reverse() {
        Some(store::project(conn, project_id, None)?)
    } else {
        None
    };
    Ok(PreparedPlanSnapshot {
        direction,
        plan_hash: flow
            .published_plan_hash
            .ok_or("已发布计划 hash 不可用，请重新发布")?,
        published_version_id: version_id,
        version_no: flow.summary.version_no.unwrap_or(0),
        executors: plan_executors(definition),
        blockers,
        reverse_root,
    })
}

fn finish_prepare_plan(
    project_id: String,
    flow_id: String,
    mut snap: PreparedPlanSnapshot,
) -> Result<PlanPrepare, String> {
    let source_scope = if let Some(root) = snap.reverse_root {
        let scope = scope::inventory(&root, "reverse", true)?;
        if scope.truncated {
            snap.blockers
                .push("源码范围超过盘点上限或部分文件不可读；不会允许逆向启动".into());
        }
        if scope.file_count == 0 {
            snap.blockers
                .push("没有可发送的源码文件；不会允许逆向启动".into());
        }
        Some(scope)
    } else {
        None
    };
    Ok(PlanPrepare {
        project_id,
        flow_id,
        direction: snap.direction,
        plan_hash: snap.plan_hash,
        published_version_id: snap.published_version_id,
        version_no: snap.version_no,
        executors: snap.executors,
        source_scope,
        blockers: snap.blockers,
    })
}
#[tauri::command]
pub async fn orchestration_plan_prepare(
    project_id: String,
    flow_id: String,
) -> Result<PlanPrepare, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = with_conn(|conn| prepare_plan_db_snapshot(conn, &project_id, &flow_id))?;
        finish_prepare_plan(project_id, flow_id, snapshot)
    })
    .await
    .map_err(|_| "执行计划准备任务中断".to_string())?
}
#[tauri::command]
pub async fn orchestration_ai_draft(
    app: tauri::AppHandle,
    input: AiDraftInput,
) -> Result<AiDraftResult, String> {
    tauri::async_runtime::spawn_blocking(move || planner::draft(&app, &input))
        .await
        .map_err(|_| "AI 编排规划任务中断")?
}
#[tauri::command]
pub fn orchestration_cron_preview(
    expression: String,
    after: Option<i64>,
    timezone: Option<String>,
) -> Result<Value, String> {
    cron::preview_in(
        &expression,
        timezone.as_deref().unwrap_or_default(),
        after.unwrap_or_else(crate::models::now_ms),
    )
}

#[tauri::command]
pub async fn orchestration_start(
    project_id: String,
    flow_id: String,
    expected_revision: i64,
    request_id: String,
    rerun_of: Option<String>,
) -> Result<RunDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        actions::start_current(
            &project_id,
            &flow_id,
            expected_revision,
            &request_id,
            rerun_of.as_deref(),
        )
        .map(run::lighten)
    })
    .await
    .map_err(|_| "运行创建任务中断")?
}

#[tauri::command]
pub async fn orchestration_schedule_current(
    project_id: String,
    flow_id: String,
    expected_revision: i64,
    request_id: String,
    enabled: bool,
) -> Result<FlowDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        actions::schedule(
            &project_id,
            &flow_id,
            expected_revision,
            &request_id,
            enabled,
        )
    })
    .await
    .map_err(|_| "更新定时任务中断")?
}
fn verify_start_consent(
    flow: &FlowDetail,
    root: &str,
    plan_hash: Option<&str>,
    source_scope_hash: Option<&str>,
    source_consent: bool,
) -> Result<Option<SourceScope>, String> {
    let published = flow.published_definition.as_ref().ok_or("请先发布流程")?;
    let current_hash = flow
        .published_plan_hash
        .as_deref()
        .ok_or("已发布计划 hash 不可用，请重新发布")?;
    if plan_hash != Some(current_hash) {
        return Err("PLAN_NOT_CONFIRMED：计划已变化或尚未确认，请回到编排页重新确认".into());
    }
    if !published.is_reverse() {
        return Ok(None);
    }
    if !source_consent {
        return Err("SOURCE_CONSENT_REQUIRED：逆向运行必须单独勾选并向所示目标发送源码".into());
    }
    let expected =
        source_scope_hash.ok_or("SOURCE_SCOPE_REQUIRED：缺少源码范围 hash，请重新确认")?;
    scope::confirm_reverse(root, expected).map(Some)
}
fn verify_rerun_allowed(detail: &RunDetail) -> Result<(), String> {
    if detail.definition.is_reverse() {
        return Err(
            "RECONFIRM_REQUIRED：逆向整体重跑不能复用旧计划，请回到编排页重新确认计划与源码发送"
                .into(),
        );
    }
    Ok(())
}
pub fn manual(
    pid: &str,
    flow_id: &str,
    request_id: &str,
    plan_hash: Option<&str>,
    source_scope_hash: Option<&str>,
    source_consent: bool,
) -> Result<RunDetail, String> {
    if request_id.trim().is_empty() || request_id.len() > 200 {
        return Err("requestId须为1～200字节幂等标识".into());
    }
    if let Some(run_id) = with_conn(|c| actions::legacy_run_receipt(c, pid, flow_id, request_id))? {
        return with_conn(|c| run::get_light(c, pid, &run_id));
    }
    let (root, detail, confirmed_scope) = with_conn(|c| {
        let flow = flow::get(c, pid, flow_id)?;
        let root = store::project(c, pid, None)?;
        let confirmed_scope =
            verify_start_consent(&flow, &root, plan_hash, source_scope_hash, source_consent)?;
        runtime::preflight(c, pid, flow.published_definition.as_ref().unwrap())?;
        Ok((root, flow, confirmed_scope))
    })?;
    let definition = detail.published_definition.as_ref().unwrap();
    // 所有逆向流程都冻结源码；新模板不携带旧 templateId，但登记同样需要
    // __sourceScope.snapshotId 与 __reverseSources 证据清单。
    let frozen = if definition.is_reverse() {
        let source = confirmed_scope
            .as_ref()
            .ok_or("SOURCE_SCOPE_REQUIRED：缺少逆向源码清单")?;
        Some(scope::freeze(&root, source)?)
    } else {
        None
    };
    let mut snapshots = files::snapshots(&root, definition)?;
    if let Some(scope) = &confirmed_scope {
        if let Some(object) = snapshots.as_object_mut() {
            let mut captured = json!({
                "manifestHash":scope.manifest_hash,
                "fileCount":scope.file_count,
                "totalBytes":scope.total_bytes,
                "paths":scope.paths,
                "excludedDirs":scope.excluded_dirs,
                "excludedSources":scope.excluded_sources,
                "generatedAt":scope.generated_at,
                "note":scope.note
            });
            if let Some(frozen) = &frozen {
                captured["snapshotId"] = json!(frozen.id);
                if runtime::uses_frozen_facts(definition)
                    && reverse_augmentation::mode(definition)? == "augment-existing"
                {
                    captured["branchBinding"] = json!(reverse_scan_priority::branch_binding(
                        std::path::Path::new(&root)
                    ));
                }
                object.insert("__reverseSources".into(), frozen.evidence_files.clone());
            }
            object.insert("__sourceScope".into(), captured);
        }
    }
    actions::append_reverse_baseline(&root, definition, &mut snapshots, Some(pid))?;
    actions::append_forward_requirement_context(&root, definition, &mut snapshots)?;
    let snapshots_for_files = snapshots.clone();
    let executors = plan_executors(definition);
    #[cfg(test)]
    manual_run_now_tests::after_capture(&snapshots);
    let detail = with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
        if let Some(existing) = actions::legacy_run_receipt(&tx, pid, flow_id, request_id)? {
            return run::get_light(&tx, pid, &existing);
        }
        let current = flow::get(&tx, pid, flow_id)?;
        if current.summary.published_version_id != detail.summary.published_version_id
            || current.published_plan_hash.as_deref() != plan_hash
            || store::project(&tx, pid, None)? != root
        {
            return Err("REVISION_CONFLICT：读取快照期间发布版本或项目目录变化，请重试".into());
        }
        runtime::preflight(&tx, pid, current.published_definition.as_ref().unwrap())?;
        if let Some(scope) = &confirmed_scope {
            scope::confirm_reverse(&root, &scope.manifest_hash)?;
        }
        actions::verify_reverse_baseline(&root, &snapshots)?;
        store::event(
            &tx,
            pid,
            Some(flow_id),
            None,
            None,
            "plan_confirmed",
            json!({
                "planHash":plan_hash,
                "versionId":current.summary.published_version_id,
                "direction":current.definition.direction(),
                "executors":executors
            }),
        )?;
        if let Some(scope) = &confirmed_scope {
            store::event(
                &tx,
                pid,
                Some(flow_id),
                None,
                None,
                "source_send_consented",
                json!({
                    "planHash":plan_hash,
                    "sourceScopeHash":scope.manifest_hash,
                    "fileCount":scope.file_count,
                    "totalBytes":scope.total_bytes,
                    "excludedDirs":scope.excluded_dirs,
                    "excludedSources":scope.excluded_sources,
                    "executors":executors
                }),
            )?;
        }
        let result = run::create_inner(&tx, pid, flow_id, "manual", None, snapshots);
        if let Err(error) = result {
            if error.starts_with("RUN_DROPPED") {
                tx.commit().map_err(|e| e.to_string())?;
            }
            return Err(error);
        }
        let run_id = result.unwrap();
        tx.execute("INSERT INTO orchestration_request(projectId,requestId,flowId,runId,createdAt) VALUES(?1,?2,?3,?4,?5)",params![pid,request_id,flow_id,run_id,crate::models::now_ms()]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        if let Some(frozen) = frozen {
            frozen.retain();
        }
        run::get_light(c, pid, &run_id)
    })?;
    let _ = actions::materialize_requirement_context_file(
        &root,
        &detail.summary.id,
        &snapshots_for_files,
    );
    scheduler::notify();
    Ok(detail)
}
#[tauri::command]
pub async fn orchestration_run_now(
    project_id: String,
    flow_id: String,
    request_id: String,
    plan_hash: Option<String>,
    source_scope_hash: Option<String>,
    source_consent: Option<bool>,
) -> Result<RunDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        manual(
            &project_id,
            &flow_id,
            &request_id,
            plan_hash.as_deref(),
            source_scope_hash.as_deref(),
            source_consent.unwrap_or(false),
        )
    })
    .await
    .map_err(|_| "运行创建任务中断")?
}
#[tauri::command]
pub async fn orchestration_run_list(
    project_id: String,
    flow_id: Option<String>,
    status: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<RunSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|c| {
            run::list(
                c,
                &project_id,
                flow_id.as_deref(),
                status.as_deref(),
                limit.unwrap_or(50),
            )
        })
    })
    .await
    .map_err(|error| format!("ORCHESTRATION_RUN_LIST_WORKER_FAILED: {error}"))?
}
/// CR-227：只读查询改到后台线程并走只读连接池；`view="light"` 返回轻量首屏详情（缺省保持完整返回）。
#[tauri::command]
pub async fn orchestration_run_get(
    project_id: String,
    run_id: String,
    view: Option<String>,
) -> Result<RunDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let view = run::RunView::parse(view.as_deref());
        crate::db::with_read_conn(|c| run::get_view(c, &project_id, &run_id, view))
    })
    .await
    .map_err(|error| format!("ORCHESTRATION_RUN_GET_WORKER_FAILED: {error}"))?
}
/// CR-227：节点输出正文、产物与评审会话按节点尝试按需读取（轻量首屏不携带大字段）。
#[tauri::command]
pub async fn orchestration_collaboration_get(
    project_id: String,
    run_id: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|c| plan_patch::view(c, &project_id, &run_id))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn orchestration_plan_patch_decide(
    project_id: String,
    run_id: String,
    proposal_id: String,
    expected_revision: u64,
    approve: bool,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        with_conn(|c| {
            plan_patch::decide(
                c,
                &project_id,
                &run_id,
                &proposal_id,
                expected_revision,
                approve,
            )
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    scheduler::notify();
    Ok(result)
}
/// CR-227：节点输出正文、产物与评审会话按节点尝试按需读取（轻量首屏不携带大字段）。
#[tauri::command]
pub async fn orchestration_run_node_get(
    project_id: String,
    run_id: String,
    node_run_id: String,
) -> Result<NodeRun, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|c| run::node_get(c, &project_id, &run_id, &node_run_id))
    })
    .await
    .map_err(|error| format!("ORCHESTRATION_RUN_NODE_GET_WORKER_FAILED: {error}"))?
}

#[tauri::command]
pub async fn orchestration_assessment_report(
    project_id: String,
    run_id: String,
    node_run_id: String,
    save: bool,
) -> Result<NodeRun, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if save {
            refactor_report::publish(&project_id, &run_id, Some(&node_run_id), true)
        } else {
            refactor_report::load(&project_id, &run_id, &node_run_id)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub fn orchestration_reverse_candidates(
    project_id: String,
    run_id: Option<String>,
) -> Result<Vec<Value>, String> {
    with_conn(|c| run::reverse_candidates(c, &project_id, run_id.as_deref()))
}
#[tauri::command]
pub fn orchestration_reverse_reconcile_compare(
    window: tauri::WebviewWindow,
    project_id: String,
    run_id: String,
) -> Result<Value, String> {
    require_reverse_reconcile_main(&window)?;
    with_conn(|conn| reverse_reconcile_store::compare(conn, &project_id, &run_id))
}
#[tauri::command]
pub fn orchestration_reverse_reconcile_save(
    window: tauri::WebviewWindow,
    project_id: String,
    run_id: String,
    review_hash: String,
    decisions: Vec<reverse_reconcile_store::ReviewDecisionInput>,
) -> Result<Value, String> {
    require_reverse_reconcile_main(&window)?;
    with_conn(|conn| {
        reverse_reconcile_store::save(conn, &project_id, &run_id, &review_hash, decisions)
    })
}
#[tauri::command]
pub fn orchestration_reverse_reconcile_prepare(
    window: tauri::WebviewWindow,
    project_id: String,
    run_id: String,
    review_hash: String,
    decisions: Vec<reverse_reconcile_store::ReviewDecisionInput>,
) -> Result<Value, String> {
    require_reverse_reconcile_main(&window)?;
    with_conn(|conn| {
        reverse_reconcile_store::prepare(conn, &project_id, &run_id, &review_hash, decisions)
    })
}
#[tauri::command]
pub fn orchestration_reverse_reconcile_apply(
    window: tauri::WebviewWindow,
    project_id: String,
    plan_id: String,
    expected_plan_hash: String,
) -> Result<Value, String> {
    require_reverse_reconcile_main(&window)?;
    with_conn(|conn| {
        reverse_reconcile_store::apply(conn, &project_id, &plan_id, &expected_plan_hash)
    })
}
#[tauri::command]
pub fn orchestration_reverse_reconcile_reconcile(
    window: tauri::WebviewWindow,
    project_id: String,
    plan_id: String,
    expected_plan_hash: String,
) -> Result<Value, String> {
    require_reverse_reconcile_main(&window)?;
    with_conn(|conn| {
        reverse_reconcile_store::reconcile(conn, &project_id, &plan_id, &expected_plan_hash)
    })
}

fn require_reverse_reconcile_main(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("TRUSTED_MAIN_WINDOW_REQUIRED".into())
    }
}
/// CR-136：历史候选显式分页；total/hasMore 由 SQL 计数，不静默截断。
/// 需要在 lib.rs 的 invoke_handler 中登记（本工作包未获得 lib.rs 所有权）。
#[tauri::command]
pub fn orchestration_reverse_candidates_page(
    project_id: String,
    run_id: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<Value, String> {
    with_conn(|c| {
        run::reverse_candidates_page(
            c,
            &project_id,
            run_id.as_deref(),
            offset.unwrap_or(0),
            limit,
        )
    })
}
/// CR-136：按 run 查询整轮验收状态、全部报告回执与返工计划。
#[tauri::command]
pub fn orchestration_reverse_acceptance(
    project_id: String,
    run_id: String,
) -> Result<Value, String> {
    with_conn(|c| run::acceptance_report(c, &project_id, &run_id))
}
#[tauri::command]
pub async fn orchestration_node_messages(
    project_id: String,
    run_id: String,
    node_run_id: String,
) -> Result<Vec<NodeMessage>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|c| run::messages(c, &project_id, &run_id, &node_run_id))
    })
    .await
    .map_err(|error| format!("ORCHESTRATION_NODE_MESSAGES_WORKER_FAILED: {error}"))?
}
#[tauri::command]
pub fn orchestration_run_cancel(project_id: String, run_id: String) -> Result<RunDetail, String> {
    let result = with_conn(|c| run::cancel(c, &project_id, &run_id))?;
    runtime::stop(&project_id, Some(&run_id));
    scheduler::notify();
    Ok(run::lighten(result))
}
#[tauri::command]
pub async fn orchestration_run_retry(
    project_id: String,
    run_id: String,
    node_id: String,
    mode: String,
    overrides: Option<Vec<NodeExecutorOverride>>,
) -> Result<RunDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if mode == "rerun" {
            let original = with_conn(|c| run::get_light(c, &project_id, &run_id))?;
            verify_rerun_allowed(&original)?;
            let plan_hash = with_conn(|c| {
                flow::get(c, &project_id, &original.summary.flow_id)?
                    .published_plan_hash
                    .ok_or("当前发布计划 hash 不可用，请重新发布".to_string())
            })?;
            return manual(
                &project_id,
                &original.summary.flow_id,
                &format!("rerun-{}", uuid::Uuid::new_v4()),
                Some(&plan_hash),
                None,
                false,
            );
        }
        if !matches!(mode.as_str(), "retry" | "resume" | "rework") {
            return Err("重跑模式无效".into());
        }
        let overrides = overrides.unwrap_or_default();
        let detail = with_conn(|c| {
            let original = run::get(c, &project_id, &run_id)?;
            store::run_access(c, &project_id, &run_id)?;
            // CR-222：只校验本次将重新执行的节点（应用已有覆盖与本次改配），不再校验不参与重跑的旧配置。
            let reset = run::retry_plan(c, &project_id, &run_id, &original, &node_id, &mode)?;
            run::validate_retry_overrides(c, &original, &reset, &overrides)?;
            runtime::preflight_retry(c, &project_id, &original, &reset, &overrides)?;
            let id = run::retry(c, &project_id, &run_id, &node_id, &mode, &overrides)?;
            run::get_light(c, &project_id, &id)
        })?;
        scheduler::notify();
        Ok(detail)
    })
    .await
    .map_err(|_| "重跑任务中断")?
}
#[tauri::command]
pub async fn orchestration_run_continue(
    project_id: String,
    run_id: String,
    overrides: Option<Vec<NodeExecutorOverride>>,
) -> Result<RunDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let overrides = overrides.unwrap_or_default();
        let detail = with_conn(|c| {
            let original = run::get(c, &project_id, &run_id)?;
            store::run_access(c, &project_id, &run_id)?;
            // CR-222：只校验本次续跑将重新执行的节点（应用已有覆盖与本次改配）。
            let reset = run::continue_reset_set(&original)?;
            run::validate_retry_overrides(c, &original, &reset, &overrides)?;
            runtime::preflight_retry(c, &project_id, &original, &reset, &overrides)?;
            let id = run::continue_run(c, &project_id, &run_id, &overrides)?;
            run::get_light(c, &project_id, &id)
        })?;
        scheduler::notify();
        Ok(detail)
    })
    .await
    .map_err(|_| "续跑任务中断")?
}
#[tauri::command]
pub fn orchestration_review_decide(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    node_run_id: String,
    verdict: String,
    reason: String,
) -> Result<RunDetail, String> {
    let result =
        with_conn(|c| decide_review(c, &project_id, &run_id, &node_run_id, &verdict, &reason))?;
    emit_decision_update(&app, &result);
    scheduler::notify();
    Ok(run::lighten(result))
}
fn decide_review(
    conn: &Connection,
    project_id: &str,
    run_id: &str,
    node_run_id: &str,
    verdict: &str,
    reason: &str,
) -> Result<RunDetail, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    store::run_access(&tx, project_id, run_id)?;
    let detail = run::get(&tx, project_id, run_id)?;
    if detail.summary.status != "waiting_human" {
        return Err("该运行当前不在等待人工终裁，可能已经停止".into());
    }
    let node = detail
        .nodes
        .iter()
        .find(|n| n.id == node_run_id)
        .ok_or("该节点尝试不属于当前运行")?;
    if node.kind != "review" || node.status != "waiting_human" {
        return Err("该节点当前不在等待人工终裁".into());
    }
    let session = review::decide(
        &tx,
        project_id,
        node_run_id,
        verdict,
        reason,
        "local-user",
        crate::models::now_ms(),
    )?;
    let conclusion = session.conclusion.ok_or("人工结论未生成")?;
    let output = serde_json::to_string(&conclusion).map_err(|e| e.to_string())?;
    if !run::update_node(
        &tx,
        project_id,
        run_id,
        node_run_id,
        "succeeded",
        None,
        None,
        Some(&output),
    )? {
        return Err("该评审尝试已有更新，请刷新查看".into());
    }
    run::set_status(&tx, project_id, run_id, "running", Some("人工终裁已记录"))?;
    let result = run::advance(&tx, project_id, run_id)?;
    if matches!(result.summary.status.as_str(), "succeeded" | "failed") {
        run::notification_available(&tx, project_id, run_id, &result.summary.status)?;
    }
    let result = run::get(&tx, project_id, run_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
fn emit_decision_update(app: &tauri::AppHandle, result: &RunDetail) {
    use tauri::Emitter;
    let _ = app.emit(
        "orchestration-changed",
        json!({"projectId":result.summary.project_id,"runId":result.summary.id}),
    );
    // 成功写入的新提示必为本次事务最后事件；未新增时不重复emit旧提示。
    if result.events.last().is_some_and(|event| {
        event["type"] == "notification_available"
            && event["payload"]["status"] == result.summary.status
    }) {
        let _=app.emit("orchestration-notification",json!({"projectId":result.summary.project_id,"runId":result.summary.id,"name":result.summary.name,"status":result.summary.status}));
    }
}
#[tauri::command]
pub fn orchestration_end_decide(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    node_run_id: String,
    status: String,
    reason: String,
) -> Result<RunDetail, String> {
    let result =
        with_conn(|c| run::decide_end(c, &project_id, &run_id, &node_run_id, &status, &reason))?;
    emit_decision_update(&app, &result);
    scheduler::notify();
    Ok(run::lighten(result))
}
#[tauri::command]
pub async fn orchestration_files(project_id: String) -> Result<Value, String> {
    let root = with_conn(|c| store::project(c, &project_id, None))?;
    tauri::async_runtime::spawn_blocking(move || files::list(&root))
        .await
        .map_err(|_| "文件读取任务中断")?
}
#[tauri::command]
pub async fn orchestration_designer_import_file(
    app: tauri::AppHandle,
    project_id: String,
) -> Result<Option<designer_io::ImportedFile>, String> {
    tauri::async_runtime::spawn_blocking(move || designer_io::import_file(&app, &project_id))
        .await
        .map_err(|_| "本机文件导入任务中断".to_string())?
}
#[tauri::command]
pub fn orchestration_artifacts(project_id: String) -> Result<Vec<Value>, String> {
    with_conn(|c| {
        store::project(c, &project_id, None)?;
        let mut q=c.prepare("SELECT runId,id,artifactJson,endedAt FROM orchestration_node_run WHERE projectId=?1 AND status='succeeded' AND CASE WHEN json_valid(artifactJson) THEN json_extract(artifactJson,'$.kind') END='draft' ORDER BY endedAt DESC LIMIT 500").map_err(|e|e.to_string())?;
        let out = q
            .query_map([&project_id], |r| {
                let text: String = r.get(2)?;
                let mut artifact: Value = serde_json::from_str(&text).unwrap_or(json!({}));
                artifact["runId"] = json!(r.get::<_, String>(0)?);
                artifact["nodeRunId"] = json!(r.get::<_, String>(1)?);
                artifact["createdAt"] = json!(r.get::<_, Option<i64>>(3)?);
                Ok(artifact)
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(out)
    })
}

#[cfg(test)]
mod manual_run_now_tests {
    use super::*;
    use std::{
        cell::RefCell,
        collections::BTreeSet,
        path::PathBuf,
        sync::{Mutex, MutexGuard},
    };

    static SERIAL: Mutex<()> = Mutex::new(());
    thread_local! {
        static AFTER_CAPTURE: RefCell<Option<Box<dyn FnOnce(&Value)>>> = RefCell::new(None);
    }
    pub(super) fn after_capture(snapshots: &Value) {
        let hook = AFTER_CAPTURE.with(|slot| slot.borrow_mut().take());
        if let Some(hook) = hook {
            hook(snapshots);
        }
    }
    fn hook(f: impl FnOnce(&Value) + 'static) {
        AFTER_CAPTURE.with(|slot| *slot.borrow_mut() = Some(Box::new(f)));
    }
    fn source_ids() -> BTreeSet<String> {
        let parent = crate::storage_layout::root()
            .unwrap()
            .join("reverse-run-sources");
        std::fs::read_dir(parent)
            .into_iter()
            .flatten()
            .map(|row| row.unwrap().file_name().to_string_lossy().into_owned())
            .collect()
    }
    struct Fixture {
        _serial: MutexGuard<'static, ()>,
        previous: Option<Connection>,
        root: PathBuf,
        flow: FlowDetail,
        source: SourceScope,
        sources_before: BTreeSet<String>,
        events_before: i64,
    }
    impl Fixture {
        fn new(config: Value) -> Self {
            let serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
            let root =
                std::env::temp_dir().join(format!("manual-run-now-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(root.join("src")).unwrap();
            std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
            for (kind, id, parent) in [
                ("Epic", "EPIC-001", ""),
                ("Feature", "FEAT-001", "EPIC-001"),
                ("Story", "STORY-001", "FEAT-001"),
            ] {
                std::fs::create_dir_all(root.join(format!("docs/Plan/{kind}"))).unwrap();
                std::fs::write(root.join(format!("docs/Plan/{kind}/{id}.md")), format!(
                    "---\nid: {id}\ntype: {}\ntitle: Original {id}\nparent: {parent}\nstatus: draft\n---\n# Original {id}\nHuman original bytes\n- AC-01: preserve me\n", kind.to_lowercase()
                )).unwrap();
            }
            let conn = store::test_db();
            conn.execute_batch("CREATE TABLE requirement_index(projectId TEXT,entityId TEXT,type TEXT,parentId TEXT,title TEXT,status TEXT,owner TEXT,sourceUri TEXT,contentHash TEXT,indexedAt INTEGER,PRIMARY KEY(projectId,entityId));").unwrap();
            conn.execute(
                "UPDATE project SET rootUri=?1 WHERE id='p'",
                [root.to_str().unwrap()],
            )
            .unwrap();
            // A lexically earlier alias sharing the root must NOT be selected for capture.
            conn.execute(
                "INSERT INTO project VALUES('a','code',?1)",
                [root.to_str().unwrap()],
            )
            .unwrap();
            conn.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','isolated fixture',?1,0,0)", [root.to_str().unwrap()]).unwrap();
            let definition: FlowDefinition = serde_json::from_value(json!({
                "schemaVersion":1,"direction":"reverse","origin":"manual",
                "nodes":[{"id":"start","type":"start","title":"Start","x":0,"y":0,"config":config},
                    {"id":"end","type":"end","title":"End","x":0,"y":0,"config":{}}],
                "edges":[{"id":"se","from":"start","to":"end"}]
            }))
            .unwrap();
            let saved = flow::save(
                &conn,
                &SaveFlowInput {
                    project_id: "p".into(),
                    scope: "code".into(),
                    id: None,
                    name: "manual production entry".into(),
                    description: String::new(),
                    revision: 0,
                    definition,
                },
            )
            .unwrap();
            let flow =
                flow::publish(&conn, "p", &saved.summary.id, saved.summary.revision).unwrap();
            let events_before = conn
                .query_row("SELECT COUNT(*) FROM orchestration_event", [], |row| {
                    row.get(0)
                })
                .unwrap();
            let previous = crate::db::conn().unwrap().replace(conn);
            let source = scope::inventory(root.to_str().unwrap(), "reverse", true).unwrap();
            Self {
                _serial: serial,
                previous,
                root,
                flow,
                source,
                sources_before: source_ids(),
                events_before,
            }
        }
        fn config(mode: &str) -> Value {
            json!({"templateRef":"reverse","templateVersion":4,"reverseAugmentationVersion":1,"reverseMode":mode})
        }
        fn launch(&self, request: &str) -> Result<RunDetail, String> {
            manual(
                "p",
                &self.flow.summary.id,
                request,
                self.flow.published_plan_hash.as_deref(),
                Some(&self.source.manifest_hash),
                true,
            )
        }
        fn snapshots(&self, detail: &RunDetail) -> Value {
            with_conn(|conn| run::input_snapshots(conn, detail)).unwrap()
        }
        fn assert_no_run(&self) {
            for table in [
                "orchestration_run",
                "orchestration_node_run",
                "orchestration_request",
                "orchestration_event",
            ] {
                let count: i64 = with_conn(|conn| {
                    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })
                    .map_err(|e| e.to_string())
                })
                .unwrap();
                assert_eq!(
                    count,
                    if table == "orchestration_event" {
                        self.events_before
                    } else {
                        0
                    },
                    "partial write to {table}"
                );
            }
            assert_eq!(
                source_ids(),
                self.sources_before,
                "failed capture retained source generation"
            );
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            AFTER_CAPTURE.with(|slot| slot.borrow_mut().take());
            *crate::db::conn().unwrap() = self.previous.take();
            for id in source_ids().difference(&self.sources_before) {
                let _ = std::fs::remove_dir_all(
                    crate::storage_layout::root()
                        .unwrap()
                        .join("reverse-run-sources")
                        .join(id),
                );
            }
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn public_run_now_persists_complete_baseline_and_exactly_one_source_generation() {
        let fixture = Fixture::new(Fixture::config("augment-existing"));
        let original = std::fs::read(fixture.root.join("docs/Plan/Story/STORY-001.md")).unwrap();
        let detail = tauri::async_runtime::block_on(orchestration_run_now(
            "p".into(),
            fixture.flow.summary.id.clone(),
            "public".into(),
            fixture.flow.published_plan_hash.clone(),
            Some(fixture.source.manifest_hash.clone()),
            Some(true),
        ))
        .unwrap();
        let snapshots = fixture.snapshots(&detail);
        assert_eq!(snapshots["__reverseMode"], "augment-existing");
        assert_eq!(
            snapshots["__sourceScope"]["manifestHash"],
            fixture.source.manifest_hash
        );
        assert_eq!(
            snapshots["__reverseSources"]["src/main.rs"]["hash"],
            store::hash("fn main() {}\n")
        );
        let fresh: Vec<_> = source_ids()
            .difference(&fixture.sources_before)
            .cloned()
            .collect();
        assert_eq!(
            fresh,
            vec![snapshots["__sourceScope"]["snapshotId"]
                .as_str()
                .unwrap()
                .to_string()]
        );
        let baseline = reverse_augmentation::load_baseline(&fixture.root, &snapshots).unwrap();
        assert_eq!(baseline["documents"].as_array().unwrap().len(), 3);
        assert_eq!(baseline["tree"][0]["entityId"], "EPIC-001");
        assert_eq!(baseline["tree"][0]["children"][0]["entityId"], "FEAT-001");
        assert_eq!(
            baseline["tree"][0]["children"][0]["children"][0]["entityId"],
            "STORY-001"
        );
        let story = baseline["documents"]
            .as_array()
            .unwrap()
            .iter()
            .find(|doc| doc["relativeUri"] == "docs/Plan/Story/STORY-001.md")
            .unwrap();
        assert_eq!(story["content"].as_str().unwrap().as_bytes(), original);
        assert_eq!(story["documentHash"], store::hash(&original));
        let path = snapshots["__requirementsBaseline"]["path"]
            .as_str()
            .unwrap();
        assert_eq!(
            snapshots["__requirementsBaseline"]["hash"],
            store::hash(std::fs::read(fixture.root.join(path)).unwrap())
        );
        let alias_count: i64 = with_conn(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM requirement_index WHERE projectId='a'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
        assert_eq!(
            alias_count, 0,
            "capture must scan requested pid, not same-root alias"
        );
        std::fs::write(
            fixture.root.join("docs/Plan/Story/STORY-001.md"),
            "changed after run",
        )
        .unwrap();
        assert_eq!(
            reverse_augmentation::load_baseline(&fixture.root, &snapshots).unwrap(),
            baseline
        );
        assert_eq!(
            fixture.snapshots(&fixture.launch("public").unwrap()),
            snapshots,
            "idempotent receipt must not recapture T0"
        );
        assert_eq!(source_ids().difference(&fixture.sources_before).count(), 1);
    }

    #[test]
    fn manual_source_only_and_legacy_versions_do_not_capture_baseline() {
        for config in [
            Fixture::config("source-only"),
            json!({"templateRef":"reverse","templateVersion":3}),
            json!({"templateRef":"reverse","templateVersion":2}),
            json!({}),
        ] {
            let fixture = Fixture::new(config.clone());
            let detail = fixture.launch("compatible").unwrap();
            let snapshots = fixture.snapshots(&detail);
            assert!(snapshots.get("__requirementsBaseline").is_none());
            assert!(!fixture
                .root
                .join(".nestcraft/orchestration-baselines")
                .exists());
            if config["reverseMode"] == "source-only" {
                assert_eq!(snapshots["__reverseMode"], "source-only");
            } else {
                assert!(snapshots.get("__reverseMode").is_none());
            }
            assert_eq!(source_ids().difference(&fixture.sources_before).count(), 1);
        }
    }

    #[test]
    fn manual_v4_missing_mode_and_corrupt_baseline_fail_before_any_run_write() {
        let mut config = Fixture::config("augment-existing");
        config.as_object_mut().unwrap().remove("reverseMode");
        {
            let fixture = Fixture::new(config);
            assert!(fixture
                .launch("missing-mode")
                .unwrap_err()
                .contains("reverse_augmentation_invalid"));
            fixture.assert_no_run();
        }
        let fixture = Fixture::new(Fixture::config("augment-existing"));
        let root = fixture.root.clone();
        hook(move |snapshots| {
            std::fs::write(
                root.join(
                    snapshots["__requirementsBaseline"]["path"]
                        .as_str()
                        .unwrap(),
                ),
                "corrupt hash",
            )
            .unwrap();
        });
        assert!(fixture
            .launch("bad-hash")
            .unwrap_err()
            .contains("baseline file changed"));
        fixture.assert_no_run();
    }

    #[test]
    fn manual_rechecks_original_source_hash_and_t0_documents_without_refreezing() {
        for source_change in [true, false] {
            let fixture = Fixture::new(Fixture::config("augment-existing"));
            let root = fixture.root.clone();
            let before = fixture.sources_before.clone();
            hook(move |_| {
                assert_eq!(source_ids().difference(&before).count(), 1);
                let path = if source_change {
                    "src/main.rs"
                } else {
                    "docs/Plan/Story/STORY-001.md"
                };
                let mut content = std::fs::read_to_string(root.join(path)).unwrap();
                content.push_str("\nchanged during capture\n");
                std::fs::write(root.join(path), content).unwrap();
            });
            let error = fixture.launch("drift").unwrap_err();
            assert!(
                error.contains(if source_change {
                    "SOURCE_SCOPE_CHANGED"
                } else {
                    "baseline changed before run creation"
                }),
                "{error}"
            );
            fixture.assert_no_run();
        }
    }

    #[test]
    fn manual_preserves_plan_consent_permission_and_concurrent_version_gates() {
        let fixture = Fixture::new(Fixture::config("augment-existing"));
        let plan = fixture.flow.published_plan_hash.as_deref();
        for (hash, consent, expected) in [
            (Some("stale"), true, "PLAN_NOT_CONFIRMED"),
            (plan, false, "SOURCE_CONSENT_REQUIRED"),
        ] {
            assert!(manual(
                "p",
                &fixture.flow.summary.id,
                "denied",
                hash,
                Some(&fixture.source.manifest_hash),
                consent
            )
            .unwrap_err()
            .contains(expected));
            fixture.assert_no_run();
        }
        hook(|_| {
            with_conn(|conn| {
                conn.execute(
                    "UPDATE orchestration_authorization SET enabled=0 WHERE projectId='p'",
                    [],
                )
                .map(|_| ())
                .map_err(|e| e.to_string())
            })
            .unwrap();
        });
        assert!(fixture
            .launch("revoked")
            .unwrap_err()
            .contains("permission_denied"));
        fixture.assert_no_run();
        with_conn(|conn| {
            conn.execute(
                "UPDATE orchestration_authorization SET enabled=1 WHERE projectId='p'",
                [],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
        })
        .unwrap();
        let flow_id = fixture.flow.summary.id.clone();
        hook(move |_| {
            with_conn(|conn| {
                conn.execute(
                    "UPDATE orchestration_flow SET publishedVersionId=NULL WHERE id=?1",
                    [&flow_id],
                )
                .map(|_| ())
                .map_err(|e| e.to_string())
            })
            .unwrap();
        });
        assert!(fixture
            .launch("version-race")
            .unwrap_err()
            .contains("REVISION_CONFLICT"));
        fixture.assert_no_run();
    }
}
