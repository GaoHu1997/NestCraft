//! CR-121 / FEAT-031：应用存活期间的流程编排；不承诺关闭应用后的调度。
#[cfg(test)]
mod acceptance_tests;
mod actions;
pub(super) use actions::capture_inputs;
pub mod cron;
pub mod engine;
pub mod files;
pub mod flow;
pub mod ledger;
pub mod planner;
mod reverse_default;
mod reverse_template;
pub mod review;
pub mod run;
pub mod runtime;
pub mod scheduler;
pub mod scope;
pub mod store;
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
    let installed: [bool; 3] =
        ["claude", "codex", "grok"].map(|c| runtime::ensure_cli(conn, c).is_ok());
    if !installed.iter().any(|v| *v) {
        reasons.push("CLI未安装或全部停用；请到设置→SDK与CLI配置".into());
    }
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let available = providers.iter().any(|provider| {
        provider.models.iter().any(|m| {
            ["claude", "codex", "grok"].iter().any(|cli| {
                crate::commands::model_route::resolve_for_cli(
                    &providers,
                    &provider.id,
                    cli,
                    &m.model_id,
                )
                .is_ok()
            })
        })
    });
    if !available {
        reasons.push("没有可用模型；请到设置→模型管理配置供应商、密钥与模型".into());
    }
    Ok(
        json!({"root":root,"scope":scope,"reasons":reasons,"reviewClis":["claude","codex"],"note":"仅在应用运行期间触发；评审限无工具通道（Codex需支持严格配置的版本）；原生Office导出未接入"}),
    )
}
#[tauri::command]
pub fn orchestration_capabilities(project_id: String) -> Result<Value, String> {
    with_conn(|c| capabilities(c, &project_id))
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
pub fn orchestration_flow_list(
    project_id: String,
    scope: String,
) -> Result<Vec<FlowSummary>, String> {
    with_conn(|c| flow::list(c, &project_id, &scope))
}
#[tauri::command]
pub fn orchestration_flow_get(project_id: String, flow_id: String) -> Result<FlowDetail, String> {
    with_conn(|c| flow::get(c, &project_id, &flow_id))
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
    with_conn(|c| scheduler::set_enabled(c, &project_id, &flow_id, enabled))
}
#[tauri::command]
pub fn orchestration_source_scope(
    project_id: String,
    direction: String,
) -> Result<SourceScope, String> {
    with_conn(|conn| {
        let root = store::project(conn, &project_id, None)?;
        scope::inventory(&root, &direction, direction == "reverse")
    })
}

fn reverse_executor(conn: &Connection, project_id: &str) -> Result<(Value, Value), String> {
    let project_choice: Option<(String, String, String)> = conn.query_row(
        "SELECT cliId,providerId,modelId FROM session WHERE projectId=?1 AND runner='cli'
         AND cliId IN ('claude','codex') AND coalesce(providerId,'')<>'' AND coalesce(modelId,'')<>''
         ORDER BY updatedAt DESC,id ASC LIMIT 1", [project_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).optional().map_err(|error| error.to_string())?;
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let select_cli = |provider: &str, model: &str, allowed: &[&str]| {
        allowed
            .iter()
            .find(|cli| {
                runtime::ensure_cli(conn, cli).is_ok()
                    && crate::commands::model_route::resolve_for_cli(
                        &providers, provider, cli, model,
                    )
                    .is_ok()
            })
            .map(|cli| (*cli).to_string())
    };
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
            let cli = select_cli(provider, model, &["claude", "codex"]).unwrap_or_default();
            (cli, provider.to_string(), model.to_string())
        }
    };
    let execution = json!({"cli":cli,"providerId":provider,"model":model,"permission":"plan","effort":"","timeoutSec":1800,"retries":0});
    let preferred = if cli == "codex" {
        ["claude", "codex"]
    } else {
        ["codex", "claude"]
    };
    let reviewer = select_cli(&provider, &model, &preferred).unwrap_or_default();
    let review = json!({"members":[
        {"id":"content-review","cli":reviewer,"providerId":provider,"model":model,"role":"内容正确性"},
        {"id":"coverage-review","cli":reviewer,"providerId":provider,"model":model,"role":"证据与覆盖"}
    ],"rounds":1,"rule":"all_pass","timeoutSec":300});
    Ok((execution, review))
}

#[tauri::command]
pub async fn orchestration_reverse_default(project_id: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (root, execution, review) = with_conn(|conn| {
            let root = store::project(conn, &project_id, Some("code"))?;
            let (execution, review) = reverse_executor(conn, &project_id)?;
            Ok((root, execution, review))
        })?;
        let source = scope::inventory(&root, "reverse", false)?;
        if source.file_count == 0 && !source.truncated {
            return Err("SOURCE_SCOPE_EMPTY：未发现产品源码".into());
        }
        let definition = reverse_default::template(&source.paths, &execution, &review);
        let profile = start_config(&definition)["initialProfile"].clone();
        Ok(json!({
            "definition":definition,
            "profile":profile,
            "sourceFileCount":source.file_count,
            "truncated":source.truncated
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
fn prepare_plan(conn: &Connection, project_id: &str, flow_id: &str) -> Result<PlanPrepare, String> {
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
    let source_scope = if definition.is_reverse() {
        let root = store::project(conn, project_id, None)?;
        let scope = scope::inventory(&root, "reverse", true)?;
        if scope.truncated {
            blockers.push("源码范围超过盘点上限或部分文件不可读；不会允许逆向启动".into());
        }
        if scope.file_count == 0 {
            blockers.push("没有可发送的源码文件；不会允许逆向启动".into());
        }
        Some(scope)
    } else {
        None
    };
    Ok(PlanPrepare {
        project_id: project_id.into(),
        flow_id: flow_id.into(),
        direction,
        plan_hash: flow
            .published_plan_hash
            .ok_or("已发布计划 hash 不可用，请重新发布")?,
        published_version_id: version_id,
        version_no: flow.summary.version_no.unwrap_or(0),
        executors: plan_executors(definition),
        source_scope,
        blockers,
    })
}
#[tauri::command]
pub fn orchestration_plan_prepare(
    project_id: String,
    flow_id: String,
) -> Result<PlanPrepare, String> {
    with_conn(|conn| prepare_plan(conn, &project_id, &flow_id))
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
pub fn orchestration_cron_preview(expression: String, after: Option<i64>, timezone: Option<String>) -> Result<Value, String> {
    cron::preview_in(&expression, timezone.as_deref().unwrap_or_default(), after.unwrap_or_else(crate::models::now_ms))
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
    })
    .await
    .map_err(|_| "运行创建任务中断")?
}

#[tauri::command]
pub async fn orchestration_schedule_current(project_id: String, flow_id: String, expected_revision: i64, request_id: String, enabled: bool) -> Result<FlowDetail, String> {
    tauri::async_runtime::spawn_blocking(move || actions::schedule(&project_id, &flow_id, expected_revision, &request_id, enabled))
        .await.map_err(|_| "更新定时任务中断")?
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
        return with_conn(|c| run::get(c, pid, &run_id));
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
    let frozen = if reverse_default::is_default(definition) {
        let source = confirmed_scope
            .as_ref()
            .ok_or("SOURCE_SCOPE_REQUIRED：缺少默认逆向源码清单")?;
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
                "generatedAt":scope.generated_at,
                "note":scope.note
            });
            if let Some(frozen) = &frozen {
                captured["snapshotId"] = json!(frozen.id);
                object.insert("__reverseSources".into(), frozen.evidence_files.clone());
            }
            object.insert("__sourceScope".into(), captured);
        }
    }
    let executors = plan_executors(definition);
    with_conn(|c| {
        let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
        if let Some(existing) = actions::legacy_run_receipt(&tx, pid, flow_id, request_id)? {
            return run::get(&tx, pid, &existing);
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
        run::get(c, pid, &run_id)
    })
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
pub fn orchestration_run_list(
    project_id: String,
    flow_id: Option<String>,
    status: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<RunSummary>, String> {
    with_conn(|c| {
        run::list(
            c,
            &project_id,
            flow_id.as_deref(),
            status.as_deref(),
            limit.unwrap_or(50),
        )
    })
}
#[tauri::command]
pub fn orchestration_run_get(project_id: String, run_id: String) -> Result<RunDetail, String> {
    with_conn(|c| run::get(c, &project_id, &run_id))
}
#[tauri::command]
pub fn orchestration_reverse_candidates(
    project_id: String,
    run_id: Option<String>,
) -> Result<Vec<Value>, String> {
    with_conn(|c| run::reverse_candidates(c, &project_id, run_id.as_deref()))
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
pub fn orchestration_node_messages(
    project_id: String,
    run_id: String,
    node_run_id: String,
) -> Result<Vec<NodeMessage>, String> {
    with_conn(|c| run::messages(c, &project_id, &run_id, &node_run_id))
}
#[tauri::command]
pub fn orchestration_run_cancel(project_id: String, run_id: String) -> Result<RunDetail, String> {
    let result = with_conn(|c| run::cancel(c, &project_id, &run_id))?;
    runtime::stop(&project_id, Some(&run_id));
    Ok(result)
}
#[tauri::command]
pub async fn orchestration_run_retry(
    project_id: String,
    run_id: String,
    node_id: String,
    mode: String,
) -> Result<RunDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if mode == "rerun" {
            let original = with_conn(|c| run::get(c, &project_id, &run_id))?;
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
        with_conn(|c| {
            let original = run::get(c, &project_id, &run_id)?;
            store::run_access(c, &project_id, &run_id)?;
            runtime::preflight_current(c, &project_id, &original.definition)?;
            let id = run::retry(c, &project_id, &run_id, &node_id, &mode)?;
            run::get(c, &project_id, &id)
        })
    })
    .await
    .map_err(|_| "重跑任务中断")?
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
    Ok(result)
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
    Ok(result)
}
#[tauri::command]
pub async fn orchestration_files(project_id: String) -> Result<Value, String> {
    let root = with_conn(|c| store::project(c, &project_id, None))?;
    tauri::async_runtime::spawn_blocking(move || files::list(&root))
        .await
        .map_err(|_| "文件读取任务中断")?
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
