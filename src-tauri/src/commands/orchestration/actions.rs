use super::{files, flow, run, runtime, scheduler, scope, store, types::*, with_conn};
use crate::models::now_ms;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};

struct Intent<'a> {
    project_id: &'a str,
    flow_id: &'a str,
    revision: i64,
    request_id: &'a str,
    action: &'static str,
}

impl Intent<'_> {
    fn replay(&self, conn: &Connection) -> Result<Option<Option<String>>, String> {
        if self.request_id.trim().is_empty() || self.request_id.len() > 200 {
            return Err("requestId须为1～200字节幂等标识".into());
        }
        let stored: Option<(String, i64, String, Option<String>)> = conn
            .query_row(
                "SELECT flowId,revision,action,runId FROM orchestration_action_request WHERE projectId=?1 AND requestId=?2",
                params![self.project_id, self.request_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        if let Some((flow_id, revision, action, run_id)) = stored {
            if flow_id != self.flow_id || revision != self.revision || action != self.action {
                return Err("IDEMPOTENCY_CONFLICT：请求号已经用于其他流程、版本或操作".into());
            }
            return Ok(Some(run_id));
        }
        let legacy: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM orchestration_request WHERE projectId=?1 AND requestId=?2)",
                params![self.project_id, self.request_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if legacy {
            return Err("IDEMPOTENCY_CONFLICT：请求号已用于历史运行接口".into());
        }
        Ok(None)
    }

    fn draft(&self, conn: &Connection) -> Result<FlowDetail, String> {
        let draft = flow::get(conn, self.project_id, self.flow_id)?;
        if draft.summary.revision != self.revision {
            return Err("REVISION_CONFLICT：草稿已更新，请重新载入最新版本".into());
        }
        Ok(draft)
    }

    fn save_receipt(
        &self,
        conn: &Connection,
        version_id: Option<&str>,
        run_id: Option<&str>,
    ) -> Result<(), String> {
        conn.execute(
            "INSERT INTO orchestration_action_request(projectId,requestId,flowId,revision,action,versionId,runId,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![self.project_id, self.request_id, self.flow_id, self.revision, self.action, version_id, run_id, now_ms()],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    }

    fn freeze(
        &self,
        conn: &Connection,
        root: &str,
        canonical_root: &str,
        captured_scope: Option<&SourceScope>,
    ) -> Result<FlowDetail, String> {
        self.verify_capture_root(conn, root, canonical_root)?;
        let current = self.draft(conn)?;
        crate::commands::requirement_orchestration::verify_definition_scope(
            conn,
            self.project_id,
            self.flow_id,
            &current.definition,
        )?;
        runtime::preflight_current(conn, self.project_id, &current.definition)?;
        let frozen = flow::freeze_current(conn, self.project_id, self.flow_id, self.revision)?;
        let paths_hash = captured_scope.map(store::source_paths_hash);
        conn.execute(
            "INSERT INTO orchestration_version_access(versionId,projectId,rootUri,sourcePathsHash,createdAt) VALUES(?1,?2,?3,?4,?5)",
            params![frozen.summary.published_version_id, self.project_id, canonical_root, paths_hash, now_ms()],
        ).map_err(|error| error.to_string())?;
        Ok(frozen)
    }

    fn verify_capture_root(
        &self,
        conn: &Connection,
        root: &str,
        canonical_root: &str,
    ) -> Result<(), String> {
        if store::project(conn, self.project_id, None)? != root
            || files::root(root)?.to_string_lossy() != canonical_root
        {
            return Err("REVISION_CONFLICT：读取资料期间项目目录已改变，请重试".into());
        }
        Ok(())
    }
}

fn draft_for_action(
    conn: &Connection,
    intent: &Intent<'_>,
    trigger: &str,
) -> Result<(String, FlowDetail), String> {
    draft_for_action_with_origin(conn, intent, trigger, None)
}

fn verify_rerun_source(
    conn: &Connection,
    intent: &Intent<'_>,
    rerun_of: Option<&str>,
) -> Result<(), String> {
    verify_rerun_access(conn, intent, rerun_of, true)
}

fn verify_rerun_access(
    conn: &Connection,
    intent: &Intent<'_>,
    rerun_of: Option<&str>,
    require_failed: bool,
) -> Result<(), String> {
    let Some(run_id) = rerun_of else {
        return Ok(());
    };
    if run_id.trim().is_empty() || run_id.len() > 200 {
        return Err("RERUN_SOURCE_INVALID：请提供有效的失败运行标识".into());
    }
    let original = run::get_light(conn, intent.project_id, run_id)?;
    if original.summary.flow_id != intent.flow_id
        || require_failed && original.summary.status != "failed"
    {
        return Err("RERUN_SOURCE_INVALID：只能重新运行当前任务所属的失败记录".into());
    }
    store::run_access(conn, intent.project_id, run_id)
}

fn replay_start(
    conn: &Connection,
    intent: &Intent<'_>,
    rerun_of: Option<&str>,
) -> Result<Option<RunDetail>, String> {
    let Some(run_id) = intent.replay(conn)? else {
        return Ok(None);
    };
    let run_id = run_id.ok_or("运行回执缺少记录")?;
    let stored: Option<String> = conn.query_row(
        "SELECT payloadJson FROM orchestration_event WHERE projectId=?1 AND flowId=?2 AND runId=?3 AND eventType='current_draft_started' ORDER BY seq LIMIT 1",
        params![intent.project_id, intent.flow_id, run_id], |row| row.get(0),
    ).optional().map_err(|error| error.to_string())?;
    let payload: Value = stored
        .map(|text| serde_json::from_str(&text))
        .transpose()
        .map_err(|_| "运行回执的来源记录无法读取")?
        .unwrap_or(Value::Null);
    let stored_origin = match payload.get("rerunOf") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => Some(value.as_str()),
        _ => return Err("运行回执的来源记录无效".into()),
    };
    if stored_origin != rerun_of {
        return Err("IDEMPOTENCY_CONFLICT：请求号已经用于其他失败来源或普通启动".into());
    }
    // 已提交请求只取回原结果；原失败运行后来显式节点重试不能使回执失效。
    verify_rerun_access(conn, intent, rerun_of, false)?;
    if rerun_of.is_some() {
        store::run_access(conn, intent.project_id, &run_id)?;
    }
    run::get_light(conn, intent.project_id, &run_id).map(Some)
}

fn draft_for_action_with_origin(
    conn: &Connection,
    intent: &Intent<'_>,
    trigger: &str,
    rerun_of: Option<&str>,
) -> Result<(String, FlowDetail), String> {
    verify_rerun_source(conn, intent, rerun_of)?;
    let draft = intent.draft(conn)?;
    let configured = start_config(&draft.definition);
    let configured_trigger = cfg_str(&configured, "trigger", "manual");
    if configured_trigger != trigger
        && !(rerun_of.is_some() && trigger == "manual" && configured_trigger == "cron")
    {
        return Err(if trigger == "cron" {
            "config_missing：请在开始节点选择有效定时规则"
        } else {
            "config_missing：定时流程请用启用定时操作"
        }
        .into());
    }
    let issues = flow::validate(&draft.definition);
    if !issues.is_empty() {
        return Err(serde_json::to_string(&issues).unwrap_or_default());
    }
    crate::commands::requirement_orchestration::verify_definition_scope(
        conn,
        intent.project_id,
        intent.flow_id,
        &draft.definition,
    )?;
    runtime::preflight_current(conn, intent.project_id, &draft.definition)?;
    Ok((store::project(conn, intent.project_id, None)?, draft))
}

/// Append only the reverse business baseline; never inventory or freeze source again.
/// Callers have already resolved and authorized the project root outside the DB lock.
pub(super) fn append_reverse_baseline(
    root: &str,
    definition: &FlowDefinition,
    snapshots: &mut Value,
    project_id: Option<&str>,
) -> Result<(), String> {
    match super::reverse_augmentation::mode(definition)? {
        "augment-existing" => {
            snapshots["__requirementsBaseline"] = if let Some(pid) = project_id {
                super::reverse_augmentation::capture_baseline_for_project(
                    std::path::Path::new(root),
                    pid,
                )?
            } else {
                super::reverse_augmentation::capture_baseline(std::path::Path::new(root))?
            };
            snapshots["__reverseMode"] = json!("augment-existing");
        }
        "source-only" => snapshots["__reverseMode"] = json!("source-only"),
        _ => (),
    }
    Ok(())
}

fn classify_requirement_doc_role(relative_uri: &str) -> &'static str {
    let lower = relative_uri.to_ascii_lowercase();
    if lower.starts_with("docs/plan/story/") {
        "story"
    } else if lower.starts_with("docs/plan/feature/") {
        "feature"
    } else if lower.starts_with("docs/plan/epic/") {
        "epic"
    } else if lower.starts_with("docs/plan/vision") {
        "vision"
    } else if lower.starts_with("docs/prd/") {
        "prd"
    } else if lower.starts_with("docs/lld/") {
        "lld"
    } else if lower.starts_with("docs/ui/") {
        "ui"
    } else if lower.starts_with("docs/db/") {
        "db"
    } else if lower.starts_with("docs/test/") {
        "test"
    } else if lower == "agents.md" {
        "rules"
    } else {
        "reference"
    }
}

fn summarize_requirement_doc(root: &std::path::Path, relative_uri: &str) -> Value {
    let role = classify_requirement_doc_role(relative_uri);
    let Ok(checked) = files::checked_path(root, relative_uri) else {
        return json!({"path": relative_uri, "role": role, "readable": false});
    };
    let Ok(content) = std::fs::read_to_string(&checked) else {
        return json!({"path": relative_uri, "role": role, "readable": false});
    };
    let title = content
        .lines()
        .find_map(|line| {
            let trimmed = line.trim();
            trimmed
                .strip_prefix("# ")
                .map(|t| t.trim().to_owned())
                .or_else(|| {
                    trimmed
                        .strip_prefix("title:")
                        .map(|t| t.trim().trim_matches(['"', '\'']).to_owned())
                })
        })
        .unwrap_or_default();
    let ac_ids: Vec<String> = crate::commands::projects::acceptance_criteria(&content)
        .into_iter()
        .map(|ac| ac.id)
        .take(32)
        .collect();
    let headings: Vec<String> = content
        .lines()
        .filter_map(|line| line.trim().strip_prefix("## ").map(|h| h.trim().to_owned()))
        .take(12)
        .collect();
    json!({
        "path": relative_uri,
        "role": role,
        "readable": true,
        "title": title,
        "bytes": content.len(),
        "lines": content.lines().count(),
        "acceptanceCriteriaIds": ac_ids,
        "sections": headings,
    })
}

/// Capture requirement & design document index outside the DB lock when a forward
/// flow carries `start.config["requirementSource"]["sources"]`.
pub(super) fn append_forward_requirement_context(
    root: &str,
    definition: &FlowDefinition,
    snapshots: &mut Value,
) -> Result<(), String> {
    if definition.is_reverse() {
        return Ok(());
    }
    let start = start_config(definition);
    let Some(req_source) = start.get("requirementSource").filter(|v| v.is_object()) else {
        return Ok(());
    };
    let Some(sources) = req_source.get("sources").and_then(Value::as_array) else {
        return Ok(());
    };
    if sources.is_empty() {
        return Ok(());
    }
    let canonical = files::root(root)?;
    let mut documents = Vec::with_capacity(sources.len());
    for item in sources {
        let Some(relative_uri) = item
            .get("relativeUri")
            .or_else(|| item.get("path"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        else {
            continue;
        };
        let mut summary = summarize_requirement_doc(&canonical, relative_uri);
        if let Some(hash) = item.get("hash").and_then(Value::as_str) {
            summary["expectedHash"] = json!(hash);
        }
        documents.push(summary);
    }
    if documents.is_empty() {
        return Ok(());
    }
    snapshots["__requirementContext"] = json!({
        "schemaVersion": 1,
        "scope": req_source.get("scope").cloned().unwrap_or(Value::Null),
        "scopeHash": req_source.get("scopeHash").cloned().unwrap_or(Value::Null),
        "title": req_source.get("title").cloned().unwrap_or(Value::Null),
        "storyIds": req_source.get("planningStoryIds").or_else(|| req_source.get("storyIds")).cloned().unwrap_or_else(|| json!([])),
        "eligibleStoryIds": req_source.get("eligibleStoryIds").cloned().unwrap_or_else(|| json!([])),
        "planningStoryTitles": req_source.get("planningStoryTitles").cloned().unwrap_or_else(|| json!([])),
        "documents": documents,
    });
    Ok(())
}

pub(super) fn materialize_requirement_context_file(
    root: &str,
    run_id: &str,
    snapshots: &Value,
) -> Result<Option<String>, String> {
    let Some(ctx) = snapshots
        .get("__requirementContext")
        .filter(|v| v.is_object())
    else {
        return Ok(None);
    };
    let canonical = files::root(root)?;
    let rel_dir = std::path::PathBuf::from(".nestcraft/orchestration-runs").join(run_id);
    let dir = files::ensure_directory(&canonical, &rel_dir)?;
    let target = dir.join("requirements-context.json");
    let mut payload = ctx.clone();
    payload["runId"] = json!(run_id);
    let pretty = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    super::run_memory::write_atomic(&target, &pretty)?;
    Ok(Some(format!(
        ".nestcraft/orchestration-runs/{run_id}/requirements-context.json"
    )))
}

/// Check T0 originals again immediately before persisting a manual run.
/// No DB access here: the caller holds its existing transaction/project checks.
pub(super) fn verify_reverse_baseline(root: &str, snapshots: &Value) -> Result<(), String> {
    if snapshots["__reverseMode"] != "augment-existing" {
        return Ok(());
    }
    let root = std::path::Path::new(root);
    let baseline = super::reverse_augmentation::load_baseline(root, snapshots)?;
    let sources = crate::commands::projects::collect_requirement_sources(root)?;
    if !sources.complete || json!(sources.manifest_hash) != baseline["sources"]["manifestHash"] {
        return Err("reverse_augmentation_invalid: baseline changed before run creation".into());
    }
    Ok(())
}

pub(crate) fn capture_inputs(
    root: &str,
    definition: &FlowDefinition,
) -> Result<(Value, Option<SourceScope>, Option<scope::FrozenScope>), String> {
    match capture_inputs_inner(root, definition) {
        Err(reason) if super::refactor_report::applies(definition) => {
            files::root(root)?;
            Ok((json!({"__assessmentInputFailure":reason}), None, None))
        }
        result => result,
    }
}

fn capture_inputs_inner(
    root: &str,
    definition: &FlowDefinition,
) -> Result<(Value, Option<SourceScope>, Option<scope::FrozenScope>), String> {
    let mut snapshots = files::snapshots(root, definition)?;
    append_reverse_baseline(root, definition, &mut snapshots, None)?;
    append_forward_requirement_context(root, definition, &mut snapshots)?;
    if !definition.uses_project_source() {
        return Ok((snapshots, None, None));
    }
    let source = scope::inventory(root, "reverse", true)?;
    if source.truncated || source.file_count == 0 {
        return Err("SOURCE_SCOPE_UNAVAILABLE：源码范围为空、不可读或超过盘点上限".into());
    }
    let frozen = scope::freeze(root, &source)?;
    snapshots["__sourceScope"] = json!({
        "manifestHash":source.manifest_hash, "fileCount":source.file_count,
        "totalBytes":source.total_bytes, "paths":source.paths, "excludedDirs":source.excluded_dirs,
        "excludedSources":source.excluded_sources,
        "generatedAt":source.generated_at, "snapshotId":frozen.id,
    });
    if runtime::uses_frozen_facts(definition) && snapshots["__reverseMode"] == "augment-existing" {
        snapshots["__sourceScope"]["branchBinding"] = json!(
            super::reverse_scan_priority::branch_binding(std::path::Path::new(root))
        );
    }
    snapshots["__reverseSources"] = frozen.evidence_files.clone();
    Ok((snapshots, Some(source), Some(frozen)))
}

pub(super) fn start(
    project_id: &str,
    flow_id: &str,
    revision: i64,
    request_id: &str,
) -> Result<RunDetail, String> {
    start_current(project_id, flow_id, revision, request_id, None)
}

pub(super) fn start_current(
    project_id: &str,
    flow_id: &str,
    revision: i64,
    request_id: &str,
    rerun_of: Option<&str>,
) -> Result<RunDetail, String> {
    let intent = Intent {
        project_id,
        flow_id,
        revision,
        request_id,
        action: "start",
    };
    let prepared = with_conn(|conn| {
        if let Some(detail) = replay_start(conn, &intent, rerun_of)? {
            return Ok(Launch::Existing(detail));
        }
        let (root, flow) = draft_for_action_with_origin(conn, &intent, "manual", rerun_of)?;
        Ok(Launch::Draft(root, flow.definition))
    })?;
    match prepared {
        Launch::Existing(detail) => Ok(detail),
        Launch::Draft(root, definition) => {
            let canonical_root = files::root(&root)?.to_string_lossy().into_owned();
            let (snapshots, _, frozen) = capture_inputs(&root, &definition)?;
            let snapshots_for_files = snapshots.clone();
            let (detail, created) = with_conn(|conn| {
                commit_start_with_origin(conn, &intent, &root, &canonical_root, snapshots, rerun_of)
            })?;
            if created {
                if let Some(frozen) = frozen {
                    frozen.retain();
                }
                let _ = materialize_requirement_context_file(
                    &root,
                    &detail.summary.id,
                    &snapshots_for_files,
                );
                scheduler::notify();
            }
            Ok(detail)
        }
    }
}

enum Launch {
    Existing(RunDetail),
    Draft(String, FlowDefinition),
}

/// 新旧启动命令共享请求号命名空间；旧客户端也必须识别新动作回执。
pub(super) fn legacy_run_receipt(
    conn: &Connection,
    project_id: &str,
    flow_id: &str,
    request_id: &str,
) -> Result<Option<String>, String> {
    let current: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM orchestration_action_request WHERE projectId=?1 AND requestId=?2)",
        params![project_id, request_id], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if current {
        return Err("IDEMPOTENCY_CONFLICT：请求号已用于当前草稿运行或定时操作".into());
    }
    let legacy: Option<(String, String)> = conn
        .query_row(
            "SELECT flowId,runId FROM orchestration_request WHERE projectId=?1 AND requestId=?2",
            params![project_id, request_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    match legacy {
        Some((stored_flow, run_id)) if stored_flow == flow_id => Ok(Some(run_id)),
        Some(_) => Err("IDEMPOTENCY_CONFLICT：同一请求号已用于其它流程".into()),
        None => Ok(None),
    }
}

fn commit_start(
    conn: &Connection,
    intent: &Intent<'_>,
    root: &str,
    canonical_root: &str,
    snapshots: Value,
) -> Result<(RunDetail, bool), String> {
    commit_start_with_origin(conn, intent, root, canonical_root, snapshots, None)
}

fn commit_start_with_origin(
    conn: &Connection,
    intent: &Intent<'_>,
    root: &str,
    canonical_root: &str,
    snapshots: Value,
    rerun_of: Option<&str>,
) -> Result<(RunDetail, bool), String> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let pid = intent.project_id;
    let flow_id = intent.flow_id;
    if let Some(detail) = replay_start(&tx, intent, rerun_of)? {
        return Ok((detail, false));
    }
    intent.verify_capture_root(&tx, root, canonical_root)?;
    let (_, draft) = draft_for_action_with_origin(&tx, intent, "manual", rerun_of)?;
    let schedule: Option<(Option<String>, bool, Option<i64>)> = if rerun_of.is_some()
        && cfg_str(&start_config(&draft.definition), "trigger", "manual") == "cron"
    {
        Some(tx.query_row(
            "SELECT publishedVersionId,enabled,nextPlannedAt FROM orchestration_flow WHERE projectId=?1 AND id=?2",
            params![pid, flow_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).map_err(|error| error.to_string())?)
    } else {
        None
    };
    if let Err(error) = run::initial_status(
        &tx,
        pid,
        flow_id,
        "manual",
        None,
        &start_config(&draft.definition),
    ) {
        if error.starts_with("RUN_DROPPED") {
            tx.commit().map_err(|error| error.to_string())?;
        }
        return Err(error);
    }
    let frozen = intent.freeze(&tx, root, canonical_root, None)?;
    let run_id = run::create_inner(&tx, pid, flow_id, "manual", None, snapshots)?;
    if let Some((version, enabled, next_planned)) = schedule {
        let restored = tx.execute(
            "UPDATE orchestration_flow SET publishedVersionId=?1,enabled=?2,nextPlannedAt=?3 WHERE projectId=?4 AND id=?5 AND draftRevision=?6",
            params![version, enabled, next_planned, pid, flow_id, intent.revision],
        ).map_err(|error| error.to_string())?;
        if restored != 1 {
            return Err("REVISION_CONFLICT：原定时计划无法恢复，未创建运行".into());
        }
    }
    intent.save_receipt(
        &tx,
        frozen.summary.published_version_id.as_deref(),
        Some(&run_id),
    )?;
    store::event(
        &tx,
        pid,
        Some(flow_id),
        Some(&run_id),
        None,
        "current_draft_started",
        json!({"revision":intent.revision,"requestId":intent.request_id,"rerunOf":rerun_of}),
    )?;
    let detail = run::get_light(&tx, pid, &run_id)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok((detail, true))
}

pub(super) fn schedule(
    project_id: &str,
    flow_id: &str,
    revision: i64,
    request_id: &str,
    enabled: bool,
) -> Result<FlowDetail, String> {
    let intent = Intent {
        project_id,
        flow_id,
        revision,
        request_id,
        action: if enabled {
            "schedule_enable"
        } else {
            "schedule_pause"
        },
    };
    if !enabled {
        return with_conn(|conn| commit_schedule(conn, &intent, None));
    }
    let prepared = with_conn(|conn| {
        if intent.replay(conn)?.is_some() {
            Ok(None)
        } else {
            draft_for_action(conn, &intent, "cron").map(Some)
        }
    })?;
    let Some((root, draft)) = prepared else {
        return with_conn(|conn| flow::get(conn, project_id, flow_id));
    };
    let canonical_root = files::root(&root)?.to_string_lossy().into_owned();
    files::snapshots(&root, &draft.definition)?;
    let source = if draft.definition.uses_project_source() {
        // 启用与到点执行必须采用同一纳入规则；二进制扩展名文件不能在后者才被排除。
        let scope = scope::inventory(&root, "reverse", true)?;
        if scope.truncated || scope.file_count == 0 {
            return Err("SOURCE_SCOPE_UNAVAILABLE：源码范围为空、不可读或超过盘点上限".into());
        }
        Some(scope)
    } else {
        None
    };
    let result = with_conn(|conn| {
        commit_schedule(
            conn,
            &intent,
            Some((&root, &canonical_root, source.as_ref())),
        )
    })?;
    scheduler::notify();
    Ok(result)
}

fn commit_schedule(
    conn: &Connection,
    intent: &Intent<'_>,
    enabling: Option<(&str, &str, Option<&SourceScope>)>,
) -> Result<FlowDetail, String> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let pid = intent.project_id;
    let flow_id = intent.flow_id;
    if intent.replay(&tx)?.is_some() {
        return flow::get(&tx, pid, flow_id);
    }
    intent.draft(&tx)?;
    if let Some((root, canonical_root, scope)) = enabling {
        intent.freeze(&tx, root, canonical_root, scope)?;
    }
    let detail = scheduler::set_enabled_inner(&tx, pid, flow_id, enabling.is_some())?;
    intent.save_receipt(&tx, detail.summary.published_version_id.as_deref(), None)?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(detail)
}

#[cfg(test)]
#[path = "cr143_action_tests.rs"]
mod cr143_action_tests;
