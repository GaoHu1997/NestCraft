//! FEAT005 desktop ownership. FEAT025 supplies the isolated network job, never a DB handle.
use super::{
    reverse_analysis as analysis, reverse_contract::*, reverse_query as query,
    reverse_review as review, reverse_source,
};
use rusqlite::Connection;
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::ipc::{InvokeBody, Request};
use tokio::sync::watch;

fn error(code: &str) -> AnalysisError {
    AnalysisError::safe(code, AnalysisPhase::Preflight)
}
fn with_conn<T>(
    f: impl FnOnce(&Connection) -> Result<T, AnalysisError>,
) -> Result<T, AnalysisError> {
    let guard = crate::db::conn().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    f(guard.as_ref().ok_or_else(|| error("ANALYSIS_UNKNOWN"))?)
}
fn main(window: &tauri::Window) -> Result<String, AnalysisError> {
    if window.label() != "main" {
        return Err(error("ANALYSIS_PERMISSION_DENIED"));
    }
    Ok("trusted-main-user".into())
}
fn read_window(window: &tauri::Window) -> Result<(), AnalysisError> {
    if window.label().is_empty() {
        Err(error("ANALYSIS_PERMISSION_DENIED"))
    } else {
        Ok(())
    }
}
fn input<T: DeserializeOwned>(request: &Request<'_>) -> Result<T, AnalysisError> {
    match request.body() {
        InvokeBody::Json(value) => {
            T::deserialize(value).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))
        }
        _ => Err(error("ANALYSIS_OUTPUT_CONTRACT")),
    }
}
fn value<T: serde::Serialize>(v: T) -> Result<Value, AnalysisError> {
    serde_json::to_value(v).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))
}
static INITIALIZED: Mutex<bool> = Mutex::new(false);
static JOBS: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();
fn jobs() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    JOBS.get_or_init(Default::default)
}
/// Desktop startup only, after the existing real host lock. Never called by query/tool paths.
pub(crate) fn initialize_host() -> Result<(), String> {
    let mut initialized = INITIALIZED.lock().map_err(|_| "ANALYSIS_HOST_LOCK")?;
    if *initialized {
        return Ok(());
    }
    with_conn(|c| {
        review::ensure_schema(c)?;
        analysis::ensure_schema(c)?;
        analysis::recover_interrupted(c)?;
        review::recover_interrupted(c)?;
        Ok(())
    })
    .map_err(|e| e.to_string())?;
    *initialized = true;
    Ok(())
}
/// Host-only completion projection. The adapter's public wire DTO remains FEAT025-owned.
pub(crate) struct AnalysisCompletion {
    pub proposal: SemanticProposal,
    pub read_receipts: Vec<AnalysisReadReceipt>,
    pub read_receipt_hash: String,
}
/// The callback receives exactly the source-only capabilities, no Connection/history/tool context.
pub(crate) struct AnalysisJobInput {
    pub consent: AnalysisConsent,
    pub intent: AnalysisIntent,
    pub run: AnalysisRunFence,
    pub reader: Arc<dyn FrozenSourceReader>,
    pub gate: Arc<dyn AnalysisRunGate>,
    pub abort: watch::Receiver<bool>,
    pub events: Arc<dyn AnalysisEventSink>,
}
/// Called by the trusted target-resolving IPC owner after explicit send confirmation.
/// `job` must move the already resolved opaque FEAT025 target into its isolated request API.
/// Replayed request IDs return the existing run and never evaluate the callback twice.
pub(crate) fn start_resolved<F, Fut>(
    window: &tauri::Window,
    intent: AnalysisIntent,
    budget: AnalysisBudget,
    target: analysis::RunTargetIdentity,
    draft: Option<String>,
    send_confirmed: bool,
    job: F,
) -> Result<analysis::RunView, AnalysisError>
where
    F: FnOnce(AnalysisJobInput) -> Fut + Send + 'static,
    Fut: Future<Output = Result<AnalysisCompletion, AnalysisError>> + Send + 'static,
{
    let actor = main(window)?;
    if !send_confirmed {
        return Err(error("ANALYSIS_CONSENT_REQUIRED"));
    }
    let (view, consent) = with_conn(|c| {
        analysis::create_run(
            c,
            &intent,
            &budget,
            &target,
            draft.as_deref(),
            actor,
            crate::models::now_ms() + 900_000,
        )
    })?;
    if view.state != "queued" {
        return Ok(view);
    }
    let claimed = with_conn(|c| {
        let fence = match analysis::claim_run(c, &intent.project_id, &view.id, view.revision) {
            Ok(fence) => fence,
            Err(e) => {
                let current = analysis::read_run(c, &intent.project_id, &view.id)?;
                if current.state != "queued" {
                    return Ok(None);
                }
                return Err(e);
            }
        };
        let snapshot = Arc::new(reverse_source::read_snapshot(
            c,
            &intent.project_id,
            &intent.snapshot.snapshot_id,
        )?);
        let gate = Arc::new(analysis::PersistentGate::new(
            c,
            fence.clone(),
            snapshot.clone(),
        )?);
        Ok(Some((fence, snapshot, gate)))
    })?;
    // A concurrent replay may lose the queued->analyzing CAS; it queries the same run.
    let Some((fence, snapshot, gate)) = claimed else {
        return with_conn(|c| analysis::read_run(c, &view.project_id, &view.id));
    };
    let (sender, receiver) = watch::channel(false);
    let mut active = jobs().lock().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    if active.insert(fence.run_id.clone(), sender).is_some() {
        return Err(error("ANALYSIS_INTENT_CONFLICT"));
    }
    drop(active);
    let sink = Arc::new(analysis::PersistentSink::new(
        fence.clone(),
        snapshot.clone(),
    ));
    let args = AnalysisJobInput {
        consent,
        intent: intent.clone(),
        run: fence.clone(),
        reader: snapshot,
        gate: gate.clone(),
        abort: receiver,
        events: sink,
    };
    tauri::async_runtime::spawn(async move {
        // Catch task panic/cancellation as a join error; no provider/source text enters logs.
        let result = tauri::async_runtime::spawn(async move { job(args).await }).await;
        let completed = match result {
            Ok(value) => value,
            Err(_) => Err(error("ANALYSIS_UNKNOWN")),
        };
        let outcome = completed.and_then(|reply| {
            gate.check(&fence, &intent.snapshot, &intent.target_config_hash)?;
            with_conn(|c| {
                analysis::finalize(
                    c,
                    &fence,
                    &reply.proposal,
                    &reply.read_receipts,
                    &reply.read_receipt_hash,
                )
            })
            .map(|_| ())
        });
        if let Err(e) = outcome {
            let _ = with_conn(|c| analysis::fail_run(c, &fence, &e).map(|_| ()));
        }
        if let Ok(mut active) = jobs().lock() {
            active.remove(&fence.run_id);
        }
    });
    with_conn(|c| analysis::read_run(c, &view.project_id, &view.id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProjectInput {
    project_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunInput {
    project_id: String,
    run_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StopInput {
    project_id: String,
    run_id: String,
    expected_revision: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevisionInput {
    project_id: String,
    draft_id: String,
    revision: Option<u64>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PlanInput {
    project_id: String,
    plan_hash: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CommitInput {
    project_id: String,
    plan_hash: String,
    request_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RejectInput {
    project_id: String,
    draft_id: String,
    expected_revision: u64,
    request_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SourceInput {
    project_id: String,
    snapshot_id: String,
    manifest_hash: String,
    file_id: String,
    start_line: u32,
    end_line: u32,
}

#[tauri::command]
pub fn reverse_analysis_query_request(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    let i: query::RequestQuery = input(&request)?;
    let authority = query::QueryAuthority::from_window(&window, &i.project_id)?;
    with_conn(|c| value(query::query_request(c, &authority, &i)?))
}
#[tauri::command]
pub fn reverse_review_source_metadata(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    let i: query::MetadataQuery = input(&request)?;
    let authority = query::QueryAuthority::from_window(&window, &i.project_id)?;
    with_conn(|c| value(query::source_metadata(c, &authority, &i)?))
}

#[tauri::command]
pub fn reverse_analysis_status(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    read_window(&window)?;
    let i: RunInput = input(&request)?;
    with_conn(|c| value(analysis::read_run(c, &i.project_id, &i.run_id)?))
}
#[tauri::command]
pub fn reverse_analysis_runs(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    let i: ProjectInput = input(&request)?;
    let authority = query::QueryAuthority::from_window(&window, &i.project_id)?;
    with_conn(|c| value(query::list_runs(c, &authority, &i.project_id)?))
}
#[tauri::command]
pub fn reverse_analysis_process(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    let i: RunInput = input(&request)?;
    let authority = query::QueryAuthority::from_window(&window, &i.project_id)?;
    with_conn(|c| value(query::run_process(c, &authority, &i.project_id, &i.run_id)?))
}
#[tauri::command]
pub fn reverse_analysis_stop(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: StopInput = input(&request)?;
    // Fence is durably invalidated before signalling cancellation to the network worker.
    let run = with_conn(|c| analysis::stop_run(c, &i.project_id, &i.run_id, i.expected_revision))?;
    if let Ok(active) = jobs().lock() {
        if let Some(sender) = active.get(&i.run_id) {
            let _ = sender.send(true);
        }
    }
    value(run)
}
#[tauri::command]
pub fn reverse_review_list(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    read_window(&window)?;
    let i: ProjectInput = input(&request)?;
    with_conn(|c| value(review::list_revisions(c, &i.project_id)?))
}
#[tauri::command]
pub fn reverse_review_get(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    read_window(&window)?;
    let i: RevisionInput = input(&request)?;
    with_conn(|c| {
        value(review::read_revision(
            c,
            &i.project_id,
            &i.draft_id,
            i.revision,
        )?)
    })
}
#[tauri::command]
pub fn reverse_review_save(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: review::SaveReview = input(&request)?;
    with_conn(|c| value(review::save_review(c, &i)?))
}
#[tauri::command]
pub fn reverse_review_source(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    read_window(&window)?;
    let i: SourceInput = input(&request)?;
    with_conn(|c| {
        let snapshot = reverse_source::read_snapshot(c, &i.project_id, &i.snapshot_id)?;
        if snapshot.identity().manifest_hash != i.manifest_hash {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        value(snapshot.source_lines(&i.file_id, i.start_line, i.end_line)?)
    })
}
#[tauri::command]
pub fn reverse_accept_prepare(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: review::PrepareReview = input(&request)?;
    with_conn(|c| value(review::prepare(c, &i)?))
}
#[tauri::command]
pub fn reverse_accept_plan(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    read_window(&window)?;
    let i: PlanInput = input(&request)?;
    with_conn(|c| value(review::read_plan(c, &i.project_id, &i.plan_hash)?))
}
#[tauri::command]
pub fn reverse_accept_commit(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    let actor = main(&window)?;
    let i: CommitInput = input(&request)?;
    let decision = review::ReviewDecision::issue(
        &i.project_id,
        &i.plan_hash,
        &actor,
        crate::models::now_ms() + 900_000,
    )?;
    let mut result =
        with_conn(|c| review::commit(c, &i.project_id, &i.plan_hash, &i.request_id, &decision))?;
    // Existing scanner owns the projection and takes its own DB lock. Never invoke under with_conn.
    if result.plan.state == "accepted_candidate" && result.index_refresh_required {
        let root = with_conn(|c| {
            super::reverse::project_root(c, &i.project_id)
                .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))
        })?;
        if crate::commands::projects::scan_requirements(&root, &i.project_id).is_ok() {
            with_conn(|c| review::mark_index_refreshed(c, &i.project_id, &i.plan_hash))?;
            result.index_refresh_required = false;
        }
    }
    value(result)
}
#[tauri::command]
pub fn reverse_review_reconcile(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: PlanInput = input(&request)?;
    with_conn(|c| value(review::reconcile(c, &i.project_id, &i.plan_hash)?))
}
#[tauri::command]
pub fn reverse_review_reject(
    window: tauri::Window,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    let actor = main(&window)?;
    let i: RejectInput = input(&request)?;
    with_conn(|c| {
        value(review::reject(
            c,
            &i.project_id,
            &i.draft_id,
            i.expected_revision,
            &i.request_id,
            &actor,
        )?)
    })
}

// FEAT023 adapters must derive trusted_project from the existing bound ToolContext,
// never forward an AI-supplied projectId. No accept/reject/commit adapter is provided.
pub(crate) fn ai_snapshot(
    c: &Connection,
    trusted_project: &str,
    cursor: Option<&str>,
    limit: u32,
) -> Result<ManifestPage, AnalysisError> {
    reverse_source::freeze_project(c, trusted_project)?.manifest_page(cursor, limit)
}
pub(crate) fn ai_source(
    c: &Connection,
    trusted_project: &str,
    snapshot_id: &str,
    manifest_hash: &str,
    file_id: &str,
    start: u32,
    end: u32,
) -> Result<SourceLines, AnalysisError> {
    let snapshot = reverse_source::read_snapshot(c, trusted_project, snapshot_id)?;
    if snapshot.identity().manifest_hash != manifest_hash {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    snapshot.source_lines(file_id, start, end)
}
pub(crate) fn ai_propose(
    c: &Connection,
    trusted_project: &str,
    mut proposal: review::SaveReview,
) -> Result<review::RevisionView, AnalysisError> {
    proposal.project_id = trusted_project.into();
    review::propose_assisted(c, &proposal)
}

pub(crate) fn ai_revision(
    c: &Connection,
    trusted_project: &str,
    draft: &str,
    revision: Option<u64>,
) -> Result<Value, AnalysisError> {
    value(review::read_revision(c, trusted_project, draft, revision)?)
}

// Concrete glue against FEAT025's actual proposed module; no copied HTTP/protocol stack.
use crate::commands::platform_agent::source_analysis as transport;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TargetInput {
    project_id: String,
    selection: transport::AnalysisSelection,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StartInput {
    project_id: String,
    selection: transport::AnalysisSelection,
    expected_config_hash: String,
    expected_plan_hash: String,
    request_id: String,
    draft_id: Option<String>,
    expected_proposal_revision: u64,
    send_confirmed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviewInput {
    project_id: String,
    selection: transport::AnalysisSelection,
    draft_id: Option<String>,
    expected_proposal_revision: u64,
}

fn target_identity(selection: &transport::AnalysisSelection) -> analysis::RunTargetIdentity {
    analysis::RunTargetIdentity {
        provider_id: selection.provider_id.clone(),
        model_row_id: selection.model_row_id.clone(),
        model_id: selection.model_id.clone(),
        protocol: selection.protocol.clone(),
        endpoint_id: selection.endpoint_id.clone(),
    }
}

fn planned_intent(
    snapshot: SourceSnapshotIdentity,
    request_id: String,
    expected_proposal_revision: u64,
    target_config_hash: String,
) -> Result<AnalysisIntent, AnalysisError> {
    Ok(AnalysisIntent {
        schema_version: 1,
        project_id: snapshot.project_id.clone(),
        request_id,
        snapshot,
        expected_proposal_revision,
        target_config_hash,
        output_contract_version: "semantic-v1".into(),
        output_schema_hash: super::reverse_semantic::schema_hash()?,
        analysis_policy_version: "source-only-v1".into(),
    })
}

#[tauri::command]
pub fn reverse_analysis_preview(
    window: tauri::Window,
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: PreviewInput = input(&request)?;
    with_conn(|c| {
        let host = transport::TrustedAnalysisHost { conn: c, app: &app };
        let project = transport::BoundProject::resolve(&host, &i.project_id)?;
        let target = transport::resolve_readonly_analysis_target(&host, &project, i.selection)?;
        if match i.draft_id.as_deref() {
            Some(id) => {
                review::head_revision(c, &i.project_id, id)? != i.expected_proposal_revision
            }
            None => i.expected_proposal_revision != 0,
        } {
            return Err(error("ANALYSIS_STALE_RESULT"));
        }
        let snapshot = reverse_source::preview_live_project(c, &i.project_id)?;
        let view = target.view();
        let intent = planned_intent(
            snapshot.identity(),
            String::new(),
            i.expected_proposal_revision,
            view.config_hash.clone(),
        )?;
        let plan_hash = analysis::run_plan_hash(
            &intent,
            &view.budget,
            &target_identity(&view.selection),
            i.draft_id.as_deref(),
        )?;
        value(serde_json::json!({
            "planHash": plan_hash,
            "target": view,
            "scope": query::path_scope(&snapshot),
            "expectedProposalRevision": i.expected_proposal_revision,
            "draftId": i.draft_id,
        }))
    })
}

#[tauri::command]
pub fn reverse_analysis_target(
    window: tauri::Window,
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: TargetInput = input(&request)?;
    with_conn(|c| {
        let host = transport::TrustedAnalysisHost { conn: c, app: &app };
        let project = transport::BoundProject::resolve(&host, &i.project_id)?;
        let target = transport::resolve_readonly_analysis_target(&host, &project, i.selection)?;
        value(target.view())
    })
}
#[tauri::command]
pub fn reverse_analysis_start(
    window: tauri::Window,
    app: tauri::AppHandle,
    request: Request<'_>,
) -> Result<Value, AnalysisError> {
    main(&window)?;
    let i: StartInput = input(&request)?;
    if !i.send_confirmed {
        return Err(error("ANALYSIS_CONSENT_REQUIRED"));
    }
    if !valid_hash(&i.expected_plan_hash) || !valid_hash(&i.expected_config_hash) {
        return Err(error("ANALYSIS_PLAN_REQUIRED"));
    }
    let identity = target_identity(&i.selection);
    let replay = with_conn(|c| {
        analysis::replay_confirmed_plan(
            c,
            &i.project_id,
            &i.request_id,
            &i.expected_plan_hash,
            &i.expected_config_hash,
            &identity,
            i.draft_id.as_deref(),
            i.expected_proposal_revision,
        )
    })?;
    if let Some(run) = replay {
        return value(run);
    }
    let target = with_conn(|c| {
        let host = transport::TrustedAnalysisHost { conn: c, app: &app };
        let project = transport::BoundProject::resolve(&host, &i.project_id)?;
        transport::resolve_readonly_analysis_target(&host, &project, i.selection)
            .map_err(|_| error("ANALYSIS_CONFIG_CHANGED"))
    })?;
    let view = target.view().clone();
    if view.config_hash != i.expected_config_hash {
        return Err(error("ANALYSIS_CONFIG_CHANGED"));
    }
    let intent = with_conn(|c| {
        let snapshot = reverse_source::preview_live_project(c, &i.project_id)
            .map_err(|_| error("ANALYSIS_PLAN_CHANGED"))?;
        let intent = planned_intent(
            snapshot.identity(),
            i.request_id,
            i.expected_proposal_revision,
            view.config_hash,
        )?;
        if analysis::run_plan_hash(&intent, &view.budget, &identity, i.draft_id.as_deref())?
            != i.expected_plan_hash
        {
            return Err(error("ANALYSIS_PLAN_CHANGED"));
        }
        reverse_source::store_snapshot(c, snapshot)?;
        Ok(intent)
    })?;
    value(start_resolved(
        &window,
        intent,
        view.budget,
        identity,
        i.draft_id,
        true,
        move |args| async move {
            let expected_run = args.run.clone();
            let expected_snapshot = args.intent.snapshot.clone();
            let expected_config = args.intent.target_config_hash.clone();
            let reply = transport::request_source_only_analysis(
                target,
                args.consent,
                args.intent,
                args.run,
                args.reader,
                args.gate,
                args.abort,
                args.events,
            )
            .await?;
            if reply.run != expected_run
                || reply.snapshot != expected_snapshot
                || reply.target_config_hash != expected_config
            {
                return Err(error("ANALYSIS_STALE_RESULT"));
            }
            // FEAT025 publishes audit through Serialize while its implementation fields are private.
            // Decode only the two shared typed projections; never reconstruct its opaque target.
            let audit = serde_json::to_value(&reply.audit)
                .map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
            if audit.get("analysisContext").and_then(Value::as_str) != Some("source-only") {
                return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
            }
            let reads = serde_json::from_value(
                audit
                    .get("reads")
                    .cloned()
                    .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?,
            )
            .map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
            let hash = audit
                .get("readReceiptHash")
                .and_then(Value::as_str)
                .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?
                .to_string();
            Ok(AnalysisCompletion {
                proposal: reply.proposal,
                read_receipts: reads,
                read_receipt_hash: hash,
            })
        },
    )?)
}
