//! FEAT005 GUI-only read projections. No schema initialization, job, claim, recovery or network.
use super::{reverse_analysis as analysis, reverse_contract::*, reverse_source};
use crate::commands::fs::guard::{self, Instance, RootedPath};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::sync::Arc;

fn error(code: &str) -> AnalysisError {
    AnalysisError::safe(code, AnalysisPhase::Read)
}
fn read_error(_: impl std::fmt::Display) -> AnalysisError {
    error("ANALYSIS_QUERY_READ_FAILED")
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct RequestQuery {
    pub project_id: String,
    pub request_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct MetadataQuery {
    pub project_id: String,
    pub snapshot_id: String,
    pub manifest_hash: String,
    pub file_id: String,
    pub start_line: u32,
    pub end_line: u32,
}
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(super) enum RequestLookup {
    Found { run: analysis::RunView },
    Missing,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SourceMetadata {
    pub snapshot: SourceSnapshotIdentity,
    pub file_id: String,
    pub relative_path: String,
    pub language: String,
    pub source_hash: String,
    pub view_hash: String,
    pub byte_length: u64,
    pub line_count: u32,
    pub redaction_count: u32,
    pub start_line: u32,
    pub end_line: u32,
}

// Not serializable/deserializable. The IPC request cannot manufacture actor/approved/binding.
pub(super) struct QueryAuthority {
    window: Arc<Instance>,
    project_id: String,
}
impl QueryAuthority {
    pub(super) fn from_window(
        window: &tauri::Window,
        project: &str,
    ) -> Result<Self, AnalysisError> {
        if window.label() != "main" {
            return Err(error("ANALYSIS_PERMISSION_DENIED"));
        }
        // A destroyed IPC window must not recreate an alive guard entry using its old label.
        // Visibility itself is not permission: hidden-but-live main windows remain valid.
        window
            .is_visible()
            .map_err(|_| error("ANALYSIS_PERMISSION_DENIED"))?;
        let instance =
            guard::instance(window.label()).map_err(|_| error("ANALYSIS_PERMISSION_DENIED"))?;
        window
            .is_visible()
            .map_err(|_| error("ANALYSIS_PERMISSION_DENIED"))?;
        let authority = Self {
            window: instance,
            project_id: project.into(),
        };
        authority.check_window(project)?;
        Ok(authority)
    }
    fn check_window(&self, project: &str) -> Result<(), AnalysisError> {
        if self.window.label != "main" || self.project_id != project || !identifier(project, 512) {
            return Err(error("ANALYSIS_PERMISSION_DENIED"));
        }
        guard::live(&self.window).map_err(|_| error("ANALYSIS_PERMISSION_DENIED"))
    }
    fn root(&self, conn: &Connection, project: &str) -> Result<RootedPath, AnalysisError> {
        self.check_window(project)?;
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT type,rootUri FROM project WHERE id=?1",
                [project],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(read_error)?;
        let (kind, root) = row.ok_or_else(|| error("ANALYSIS_PERMISSION_DENIED"))?;
        if kind != "code" || root.trim().is_empty() {
            return Err(error("ANALYSIS_PERMISSION_DENIED"));
        }
        RootedPath::new(&root, "", false).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))
    }
    fn finish(&self, project: &str, root: &RootedPath) -> Result<(), AnalysisError> {
        root.verify().map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
        self.check_window(project)
    }
}
fn identifier(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.trim() == value
        && !value.chars().any(char::is_control)
}
fn decode<T: DeserializeOwned>(raw: &str, max: usize) -> Result<T, AnalysisError> {
    if raw.len() > max {
        return Err(error("ANALYSIS_QUERY_READ_FAILED"));
    }
    serde_json::from_str(raw).map_err(read_error)
}

pub(super) fn query_request(
    conn: &Connection,
    authority: &QueryAuthority,
    input: &RequestQuery,
) -> Result<RequestLookup, AnalysisError> {
    if !identifier(&input.request_id, 256) {
        return Err(error("ANALYSIS_TARGET_INVALID"));
    }
    // A deferred read transaction gives one consistent run/request/snapshot projection.
    let tx = conn.unchecked_transaction().map_err(read_error)?;
    let root = authority.root(&tx, &input.project_id)?;
    let stored: Option<(String, String, String, String, String)> = tx.query_row(
        "SELECT id,intentJson,budgetJson,targetJson,inputDigest FROM reverse_analysis_run WHERE projectId=?1 AND requestId=?2",
        params![input.project_id,input.request_id],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).optional().map_err(read_error)?;
    let Some((id, intent_json, budget_json, target_json, input_digest)) = stored else {
        authority.finish(&input.project_id, &root)?;
        tx.commit().map_err(read_error)?;
        return Ok(RequestLookup::Missing);
    };
    let run = analysis::read_run(&tx, &input.project_id, &id).map_err(read_error)?;
    let intent: AnalysisIntent = decode(&intent_json, 16 * 1024)?;
    let budget: AnalysisBudget = decode(&budget_json, 4096)?;
    let target: analysis::RunTargetIdentity = decode(&target_json, 8192)?;
    budget.check().map_err(read_error)?;
    // draftId is also the mutable result pointer. Initial head revisions cannot be zero.
    let original_draft = if intent.expected_proposal_revision == 0 {
        None
    } else {
        Some(
            run.draft_id
                .as_deref()
                .ok_or_else(|| error("ANALYSIS_QUERY_READ_FAILED"))?,
        )
    };
    if run.id != id
        || run.project_id != input.project_id
        || run.request_id != input.request_id
        || intent.project_id != input.project_id
        || intent.request_id != input.request_id
        || intent.snapshot.project_id != input.project_id
        || intent.snapshot.snapshot_id != run.snapshot_id
        || intent.expected_proposal_revision != run.expected_proposal_revision
        || intent.target_config_hash != run.target_config_hash
        || intent.schema_version != 1
        || intent.output_contract_version != "semantic-v1"
        || intent.analysis_policy_version != "source-only-v1"
        || intent.output_schema_hash != super::reverse_semantic::schema_hash()?
        || !valid_hash(&run.target_config_hash)
        || !valid_hash(&intent.snapshot.manifest_hash)
        || !valid_hash(&input_digest)
        || intent_digest(&intent, &budget)? != run.intent_digest
        || analysis::run_input_digest(&intent, &budget, &target, original_draft)? != input_digest
        || [
            &target.provider_id,
            &target.model_row_id,
            &target.model_id,
            &target.endpoint_id,
        ]
        .iter()
        .any(|s| !identifier(s, 512))
        || !["openai", "anthropic"].contains(&target.protocol.as_str())
        || ![
            "queued",
            "analyzing",
            "validating",
            "awaiting_review",
            "partial",
            "cancelled",
            "failed",
            "unknown",
        ]
        .contains(&run.state.as_str())
    {
        return Err(error("ANALYSIS_QUERY_READ_FAILED"));
    }
    if run.result_revision.is_some() || run.result_hash.is_some() || run.state == "awaiting_review"
    {
        let (Some(draft), Some(revision), Some(hash)) =
            (&run.draft_id, run.result_revision, &run.result_hash)
        else {
            return Err(error("ANALYSIS_QUERY_READ_FAILED"));
        };
        if intent.expected_proposal_revision.checked_add(1) != Some(revision) || !valid_hash(hash) {
            return Err(error("ANALYSIS_QUERY_READ_FAILED"));
        }
        let valid: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM reverse_proposal_revision WHERE draftId=?1 AND projectId=?2 AND revision=?3 AND proposalHash=?4 AND snapshotId=?5 AND analysisContext='source-only' AND requestId=?6) AS valid",
            params![draft,input.project_id,revision,hash,run.snapshot_id,format!("run:{}",run.id)],
            |r|r.get(0),
        ).map_err(read_error)?;
        if !valid {
            return Err(error("ANALYSIS_QUERY_READ_FAILED"));
        }
    }
    let snapshot =
        reverse_source::read_snapshot_existing(&tx, &input.project_id, &run.snapshot_id)?;
    if snapshot.identity() != intent.snapshot {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    snapshot.verify_query_root(&root)?;
    authority.finish(&input.project_id, &root)?;
    tx.commit().map_err(read_error)?;
    Ok(RequestLookup::Found { run })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PathScope {
    snapshot: SourceSnapshotIdentity,
    paths: Vec<String>,
    omissions: Vec<SourceOmission>,
}

pub(super) fn path_scope(snapshot: &reverse_source::FrozenSourceSnapshot) -> PathScope {
    PathScope {
        snapshot: snapshot.identity(),
        paths: snapshot
            .files()
            .iter()
            .map(|file| file.summary.relative_path.clone())
            .collect(),
        omissions: snapshot.omissions().to_vec(),
    }
}

// Historical process belongs to the recorded project, even if its source directory moved.
fn check_run_project(
    conn: &Connection,
    authority: &QueryAuthority,
    project: &str,
) -> Result<(), AnalysisError> {
    authority.check_window(project)?;
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1 AND type='code')",
            [project],
            |row| row.get(0),
        )
        .map_err(read_error)?;
    if !exists {
        return Err(error("ANALYSIS_PERMISSION_DENIED"));
    }
    Ok(())
}

pub(super) fn list_runs(
    conn: &Connection,
    authority: &QueryAuthority,
    project: &str,
) -> Result<Vec<analysis::RunView>, AnalysisError> {
    check_run_project(conn, authority, project)?;
    let mut statement = conn.prepare(
        "SELECT id FROM reverse_analysis_run WHERE projectId=?1 ORDER BY startedAt DESC,id DESC",
    ).map_err(read_error)?;
    let ids = statement
        .query_map([project], |row| row.get::<_, String>(0))
        .map_err(read_error)?;
    let runs = ids
        .map(|id| analysis::read_run(conn, project, &id.map_err(read_error)?))
        .collect();
    authority.check_window(project)?;
    runs
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProcessEvent {
    pub created_at: i64,
    #[serde(flatten)]
    pub event: AnalysisEvent,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RequestAttempt {
    pub request_ordinal: u32,
    pub attempt: u32,
    pub phase: RequestReceiptPhase,
    pub remote_state: RemoteState,
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchivedPlan {
    pub plan_hash: String,
    pub scope: Option<PathScope>,
    pub snapshot: SourceSnapshotIdentity,
    pub target: analysis::RunTargetIdentity,
    pub budget: AnalysisBudget,
    pub expected_proposal_revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SourceReadSummary {
    pub sequence: u64,
    pub relative_path: Option<String>,
    pub source_read: bool,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub returned_bytes: u64,
    pub send_state: &'static str,
    pub truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AnalysisProcess {
    pub run: analysis::RunView,
    pub events: Vec<ProcessEvent>,
    pub attempts: Vec<RequestAttempt>,
    pub reads: Vec<SourceReadSummary>,
    pub plan: ArchivedPlan,
}

pub(super) fn run_process(
    conn: &Connection,
    authority: &QueryAuthority,
    project: &str,
    run_id: &str,
) -> Result<AnalysisProcess, AnalysisError> {
    if !identifier(run_id, 256) {
        return Err(error("ANALYSIS_TARGET_INVALID"));
    }
    let tx = conn.unchecked_transaction().map_err(read_error)?;
    check_run_project(&tx, authority, project)?;
    let run = analysis::read_run(&tx, project, run_id)?;
    let events = {
        let mut statement = tx.prepare(
            "SELECT createdAt,eventJson FROM reverse_analysis_event WHERE projectId=?1 AND runId=?2 ORDER BY sequence",
        ).map_err(read_error)?;
        let rows = statement
            .query_map(params![project, run_id], |row| {
                Ok((row.get(0)?, row.get::<_, String>(1)?))
            })
            .map_err(read_error)?;
        rows.map(|row| {
            let (created_at, raw) = row.map_err(read_error)?;
            let event: AnalysisEvent = decode(&raw, 16 * 1024)?;
            if event.run_id != run.id {
                return Err(error("ANALYSIS_QUERY_READ_FAILED"));
            }
            Ok(ProcessEvent { created_at, event })
        })
        .collect::<Result<_, AnalysisError>>()?
    };
    let (reads, request_receipts) = analysis::read_audit(&tx, project, run_id)?;
    let mut attempts: Vec<_> = request_receipts
        .iter()
        .map(|receipt| RequestAttempt {
            request_ordinal: receipt.request_ordinal,
            attempt: receipt.attempt,
            phase: receipt.phase,
            remote_state: receipt.remote_state,
            started_at_ms: receipt.started_at_ms,
            ended_at_ms: receipt.ended_at_ms,
        })
        .collect();
    attempts.sort_by_key(|receipt| {
        (
            receipt.request_ordinal,
            receipt.attempt,
            match receipt.phase {
                RequestReceiptPhase::Prepared => 0,
                RequestReceiptPhase::Started => 1,
                RequestReceiptPhase::Finished => 2,
            },
        )
    });
    let started = materialize_reads(&reads, &request_receipts)?;
    let confirmed: std::collections::BTreeSet<_> = request_receipts
        .iter()
        .filter(|receipt| {
            receipt.phase == RequestReceiptPhase::Finished
                && matches!(
                    receipt.remote_state,
                    RemoteState::ResponseStarted | RemoteState::Completed
                )
        })
        .flat_map(|receipt| receipt.source_sends.iter().map(|send| send.read_sequence))
        .collect();
    let (intent_json, budget_json, target_json, input_digest): (String, String, String, String) = tx.query_row(
        "SELECT intentJson,budgetJson,targetJson,inputDigest FROM reverse_analysis_run WHERE projectId=?1 AND id=?2",
        params![project, run_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    ).map_err(read_error)?;
    let intent: AnalysisIntent = decode(&intent_json, 16 * 1024)?;
    let budget: AnalysisBudget = decode(&budget_json, 4096)?;
    let target: analysis::RunTargetIdentity = decode(&target_json, 8192)?;
    let original_draft = if intent.expected_proposal_revision == 0 {
        None
    } else {
        run.draft_id.as_deref()
    };
    if intent.project_id != project
        || intent.request_id != run.request_id
        || intent.snapshot.project_id != project
        || intent.snapshot.snapshot_id != run.snapshot_id
        || intent.target_config_hash != run.target_config_hash
        || intent_digest(&intent, &budget)? != run.intent_digest
        || analysis::run_input_digest(&intent, &budget, &target, original_draft)? != input_digest
    {
        return Err(error("ANALYSIS_QUERY_READ_FAILED"));
    }
    let snapshot = reverse_source::read_snapshot_record(&tx, project, &run.snapshot_id)
        .ok()
        .filter(|snapshot| snapshot.identity() == intent.snapshot);
    let scope = snapshot.as_ref().map(path_scope);
    let paths: std::collections::BTreeMap<_, _> = snapshot
        .as_ref()
        .into_iter()
        .flat_map(|source| source.files())
        .map(|file| {
            (
                file.summary.file_id.as_str(),
                file.summary.relative_path.as_str(),
            )
        })
        .collect();
    let reads = started
        .into_iter()
        .filter(|read| read.file_id.is_some() || !read.tool_call_id.starts_with("__"))
        .map(|read| SourceReadSummary {
            sequence: read.sequence,
            relative_path: read
                .file_id
                .as_deref()
                .and_then(|id| paths.get(id).map(|path| (*path).to_string())),
            source_read: read.file_id.is_some(),
            start_line: read.start_line,
            end_line: read.end_line,
            returned_bytes: read.returned_bytes,
            send_state: if confirmed.contains(&read.sequence) {
                "response"
            } else if read.sent_bytes != 0 {
                "possiblySent"
            } else {
                "notSent"
            },
            truncated: read.truncated,
        })
        .collect();
    let plan = ArchivedPlan {
        plan_hash: analysis::run_plan_hash(&intent, &budget, &target, original_draft)?,
        scope,
        snapshot: intent.snapshot,
        target,
        budget,
        expected_proposal_revision: intent.expected_proposal_revision,
    };
    authority.check_window(project)?;
    tx.commit().map_err(read_error)?;
    Ok(AnalysisProcess {
        run,
        events,
        attempts,
        reads,
        plan,
    })
}

pub(super) fn source_metadata(
    conn: &Connection,
    authority: &QueryAuthority,
    input: &MetadataQuery,
) -> Result<SourceMetadata, AnalysisError> {
    if !valid_hash(&input.snapshot_id)
        || !valid_hash(&input.manifest_hash)
        || !valid_hash(&input.file_id)
    {
        return Err(error("ANALYSIS_SOURCE_RANGE"));
    }
    let tx = conn.unchecked_transaction().map_err(read_error)?;
    let root = authority.root(&tx, &input.project_id)?;
    let snapshot =
        reverse_source::read_snapshot_existing(&tx, &input.project_id, &input.snapshot_id)?;
    if snapshot.identity().manifest_hash != input.manifest_hash {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    snapshot.verify_query_root(&root)?;
    let file = snapshot.file_view(&input.file_id)?;
    let page = snapshot.review_page(&file, input.start_line, input.end_line)?;
    let metadata = SourceMetadata {
        snapshot: snapshot.identity(),
        file_id: file.summary.file_id.clone(),
        relative_path: file.summary.relative_path.clone(),
        language: file.language.clone(),
        source_hash: file.summary.source_hash.clone(),
        view_hash: file.view_hash.clone(),
        byte_length: file.byte_length,
        line_count: file.summary.line_count,
        redaction_count: file.summary.redaction_count,
        start_line: page.start_line,
        end_line: page.end_line,
    };
    authority.finish(&input.project_id, &root)?;
    tx.commit().map_err(read_error)?;
    Ok(metadata)
}

#[cfg(test)]
#[path = "reverse_query_tests.rs"]
mod tests;
