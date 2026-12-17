//! FEAT005 run/fence/CAS and safe append-only audit. Transport belongs to FEAT025.
use super::{
    reverse_contract::*,
    reverse_source::{self, FrozenSourceSnapshot},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::PathBuf, sync::Arc};

fn error(code: &str) -> AnalysisError {
    AnalysisError::safe(code, AnalysisPhase::Finalize)
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunTargetIdentity {
    pub provider_id: String,
    pub model_row_id: String,
    pub model_id: String,
    pub protocol: String,
    pub endpoint_id: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunView {
    pub id: String,
    pub project_id: String,
    pub snapshot_id: String,
    pub state: String,
    pub revision: u64,
    pub fence: u64,
    pub request_id: String,
    pub intent_digest: String,
    pub target_config_hash: String,
    pub expected_proposal_revision: u64,
    pub draft_id: Option<String>,
    pub result_revision: Option<u64>,
    pub result_hash: Option<String>,
    pub error_code: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub read_receipt_hash: Option<String>,
}
pub(super) fn ensure_schema(conn: &Connection) -> Result<(), AnalysisError> {
    reverse_source::ensure_schema(conn)?;
    conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_reverse_snapshot_identity ON reverse_source_snapshot(id,projectId);
    CREATE TABLE IF NOT EXISTS reverse_analysis_run(
        id TEXT PRIMARY KEY,projectId TEXT NOT NULL,snapshotId TEXT NOT NULL,requestId TEXT NOT NULL,intentDigest TEXT NOT NULL,inputDigest TEXT NOT NULL,
        intentJson TEXT NOT NULL,budgetJson TEXT NOT NULL,targetJson TEXT NOT NULL,targetConfigHash TEXT NOT NULL,
        expectedProposalRevision INTEGER NOT NULL CHECK(expectedProposalRevision>=0),draftId TEXT,
        state TEXT NOT NULL CHECK(state IN('queued','analyzing','validating','awaiting_review','partial','cancelled','failed','unknown')),
        revision INTEGER NOT NULL CHECK(revision>=0),fence INTEGER NOT NULL CHECK(fence>=0),attempt INTEGER NOT NULL CHECK(attempt>=1),
        resultRevision INTEGER,resultHash TEXT,readReceiptHash TEXT,errorCode TEXT,eventSequence INTEGER NOT NULL DEFAULT 0,
        startedAt INTEGER NOT NULL,endedAt INTEGER,UNIQUE(projectId,requestId),UNIQUE(id,projectId),
        FOREIGN KEY(snapshotId,projectId) REFERENCES reverse_source_snapshot(id,projectId) ON DELETE RESTRICT);
    CREATE INDEX IF NOT EXISTS idx_reverse_run_project ON reverse_analysis_run(projectId,startedAt DESC);
    CREATE TABLE IF NOT EXISTS reverse_source_receipt(
        projectId TEXT NOT NULL,runId TEXT NOT NULL,sequence INTEGER NOT NULL CHECK(sequence>=1),snapshotId TEXT NOT NULL,toolCallId TEXT NOT NULL,
        fileId TEXT,startLine INTEGER,endLine INTEGER,sourceHash TEXT,excerptHash TEXT,returnedBytes INTEGER NOT NULL CHECK(returnedBytes>=0),
        sentBytes INTEGER NOT NULL DEFAULT 0 CHECK(sentBytes=0),truncated INTEGER NOT NULL CHECK(truncated IN(0,1)),receiptJson TEXT NOT NULL,readAt INTEGER NOT NULL,
        PRIMARY KEY(runId,sequence),UNIQUE(runId,toolCallId),FOREIGN KEY(runId,projectId) REFERENCES reverse_analysis_run(id,projectId) ON DELETE RESTRICT);
    CREATE TABLE IF NOT EXISTS reverse_analysis_request_receipt(
        projectId TEXT NOT NULL,runId TEXT NOT NULL,fence INTEGER NOT NULL,requestOrdinal INTEGER NOT NULL CHECK(requestOrdinal>=1),
        attempt INTEGER NOT NULL CHECK(attempt>=1),phase TEXT NOT NULL CHECK(phase IN('prepared','started','finished')),requestDigest TEXT NOT NULL,
        remoteState TEXT NOT NULL,startedAtMs INTEGER NOT NULL,endedAtMs INTEGER,bodyBytes INTEGER NOT NULL CHECK(bodyBytes>=0),sourceSendsJson TEXT NOT NULL,receiptJson TEXT NOT NULL,
        PRIMARY KEY(runId,requestOrdinal,attempt,phase),FOREIGN KEY(runId,projectId) REFERENCES reverse_analysis_run(id,projectId) ON DELETE RESTRICT);
    CREATE TABLE IF NOT EXISTS reverse_analysis_event(
        projectId TEXT NOT NULL,runId TEXT NOT NULL,fence INTEGER NOT NULL,sequence INTEGER NOT NULL,eventJson TEXT NOT NULL,createdAt INTEGER NOT NULL,
        PRIMARY KEY(runId,sequence),FOREIGN KEY(runId,projectId) REFERENCES reverse_analysis_run(id,projectId) ON DELETE RESTRICT);
    CREATE TABLE IF NOT EXISTS reverse_analysis_stage(
        projectId TEXT NOT NULL, runId TEXT NOT NULL, stage INTEGER NOT NULL CHECK(stage>=1),
        proposalJson TEXT NOT NULL CHECK(json_valid(proposalJson)), proposalHash TEXT NOT NULL, createdAt INTEGER NOT NULL,
        PRIMARY KEY(runId,stage), FOREIGN KEY(runId,projectId) REFERENCES reverse_analysis_run(id,projectId) ON DELETE RESTRICT);")
        .map_err(|_|error("ANALYSIS_UNKNOWN"))
}
pub(super) fn read_run(
    conn: &Connection,
    project: &str,
    run_id: &str,
) -> Result<RunView, AnalysisError> {
    conn.query_row("SELECT id,projectId,snapshotId,state,revision,fence,requestId,intentDigest,targetConfigHash,expectedProposalRevision,draftId,resultRevision,resultHash,errorCode,startedAt,endedAt,readReceiptHash FROM reverse_analysis_run WHERE id=?1 AND projectId=?2",params![run_id,project],|r|Ok(RunView{
        id:r.get(0)?,project_id:r.get(1)?,snapshot_id:r.get(2)?,state:r.get(3)?,revision:r.get(4)?,fence:r.get(5)?,request_id:r.get(6)?,intent_digest:r.get(7)?,target_config_hash:r.get(8)?,expected_proposal_revision:r.get(9)?,draft_id:r.get(10)?,result_revision:r.get(11)?,result_hash:r.get(12)?,error_code:r.get(13)?,started_at:r.get(14)?,ended_at:r.get(15)?,read_receipt_hash:r.get(16)?
    })).optional().map_err(|_|error("ANALYSIS_UNKNOWN"))?.ok_or_else(||error("ANALYSIS_SCOPE_CHANGED"))
}
pub(super) fn create_run(
    conn: &Connection,
    intent: &AnalysisIntent,
    budget: &AnalysisBudget,
    target: &RunTargetIdentity,
    draft_id: Option<&str>,
    actor: String,
    consent_expires_at_ms: i64,
) -> Result<(RunView, AnalysisConsent), AnalysisError> {
    ensure_schema(conn)?;
    budget.check()?;
    if [
        &target.provider_id,
        &target.model_row_id,
        &target.model_id,
        &target.endpoint_id,
    ]
    .iter()
    .any(|s| s.is_empty() || s.len() > 512)
        || !["openai", "anthropic"].contains(&target.protocol.as_str())
        || !valid_hash(&intent.target_config_hash)
        || intent.output_schema_hash != super::reverse_semantic::schema_hash()?
        || intent.schema_version != 1
        || intent.analysis_policy_version != "source-only-v1"
        || intent.output_contract_version != "semantic-v1"
        || intent.project_id != intent.snapshot.project_id
        || intent.request_id.is_empty()
        || intent.request_id.len() > 256
    {
        return Err(error("ANALYSIS_TARGET_INVALID"));
    }
    let snapshot =
        reverse_source::read_snapshot(conn, &intent.project_id, &intent.snapshot.snapshot_id)?;
    if snapshot.identity() != intent.snapshot {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    let consent = AnalysisConsent::issue(intent, budget.clone(), actor, consent_expires_at_ms)?;
    let digest = intent_digest(intent, budget)?;
    let input = run_input_digest(intent, budget, target, draft_id)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let existing: Option<(String, String)> = tx
        .query_row(
            "SELECT id,inputDigest FROM reverse_analysis_run WHERE projectId=?1 AND requestId=?2",
            params![intent.project_id, intent.request_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    if let Some((id, old)) = existing {
        if old != input {
            return Err(error("ANALYSIS_INTENT_CONFLICT"));
        }
        let view = read_run(&tx, &intent.project_id, &id)?;
        tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
        return Ok((view, consent));
    }
    if let Some(id) = draft_id {
        if super::reverse_review::head_revision(&tx, &intent.project_id, id)?
            != intent.expected_proposal_revision
        {
            return Err(error("ANALYSIS_STALE_RESULT"));
        }
    } else if intent.expected_proposal_revision != 0 {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    let id = crate::models::new_id("system");
    tx.execute("INSERT INTO reverse_analysis_run(id,projectId,snapshotId,requestId,intentDigest,inputDigest,intentJson,budgetJson,targetJson,targetConfigHash,expectedProposalRevision,draftId,state,revision,fence,attempt,startedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'queued',0,0,1,?13)",
        params![id,intent.project_id,intent.snapshot.snapshot_id,intent.request_id,digest,input,serde_json::to_string(intent).map_err(|_|error("ANALYSIS_OUTPUT_CONTRACT"))?,serde_json::to_string(budget).map_err(|_|error("ANALYSIS_OUTPUT_CONTRACT"))?,serde_json::to_string(target).map_err(|_|error("ANALYSIS_OUTPUT_CONTRACT"))?,intent.target_config_hash,intent.expected_proposal_revision,draft_id,crate::models::now_ms()]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    let view = read_run(&tx, &intent.project_id, &id)?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok((view, consent))
}
/// The original idempotency domain, shared with read-only request reconciliation.
pub(super) fn run_input_digest(
    intent: &AnalysisIntent,
    budget: &AnalysisBudget,
    target: &RunTargetIdentity,
    draft_id: Option<&str>,
) -> Result<String, AnalysisError> {
    domain_hash(
        "nestcraft/reverse-run-create/v1",
        &serde_json::json!({"intent":intent,"budget":budget,"target":target,"draftId":draft_id}),
    )
}

pub(super) fn run_plan_hash(
    intent: &AnalysisIntent,
    budget: &AnalysisBudget,
    target: &RunTargetIdentity,
    draft_id: Option<&str>,
) -> Result<String, AnalysisError> {
    let mut plan = intent.clone();
    plan.request_id.clear();
    domain_hash(
        "nestcraft/reverse-run-plan/v1",
        &serde_json::json!({"intent":plan,"budget":budget,"target":target,"draftId":draft_id}),
    )
}

pub(super) fn replay_confirmed_plan(
    conn: &Connection,
    project: &str,
    request_id: &str,
    plan_hash: &str,
    config_hash: &str,
    target: &RunTargetIdentity,
    draft_id: Option<&str>,
    revision: u64,
) -> Result<Option<RunView>, AnalysisError> {
    let row = conn.query_row(
        "SELECT id,intentJson,budgetJson,targetJson,inputDigest FROM reverse_analysis_run WHERE projectId=?1 AND requestId=?2",
        params![project, request_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?)),
    ).optional().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let Some((id, intent_json, budget_json, target_json, input_digest)) = row else {
        return Ok(None);
    };
    let intent: AnalysisIntent =
        serde_json::from_str(&intent_json).map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let budget: AnalysisBudget =
        serde_json::from_str(&budget_json).map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let original_target: RunTargetIdentity =
        serde_json::from_str(&target_json).map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    if intent.project_id != project
        || intent.request_id != request_id
        || intent.target_config_hash != config_hash
        || intent.expected_proposal_revision != revision
        || original_target != *target
        || run_input_digest(&intent, &budget, &original_target, draft_id)? != input_digest
        || run_plan_hash(&intent, &budget, &original_target, draft_id)? != plan_hash
    {
        return Err(error("ANALYSIS_INTENT_CONFLICT"));
    }
    read_run(conn, project, &id).map(Some)
}
pub(super) fn claim_run(
    conn: &Connection,
    project: &str,
    run_id: &str,
    expected_revision: u64,
) -> Result<AnalysisRunFence, AnalysisError> {
    let changed=conn.execute("UPDATE reverse_analysis_run SET state='analyzing',revision=revision+1 WHERE id=?1 AND projectId=?2 AND state='queued' AND revision=?3",params![run_id,project,expected_revision]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    if changed != 1 {
        return Err(error("ANALYSIS_INTENT_CONFLICT"));
    }
    let run = read_run(conn, project, run_id)?;
    Ok(AnalysisRunFence {
        run_id: run.id,
        project_id: run.project_id,
        request_id: run.request_id,
        intent_digest: run.intent_digest,
        attempt: 1,
        fence: run.fence,
        expected_proposal_revision: run.expected_proposal_revision,
    })
}
fn check_fence(conn: &Connection, run: &AnalysisRunFence) -> Result<RunView, AnalysisError> {
    let current = read_run(conn, &run.project_id, &run.run_id)?;
    if current.fence != run.fence
        || current.intent_digest != run.intent_digest
        || current.request_id != run.request_id
        || current.expected_proposal_revision != run.expected_proposal_revision
        || run.attempt != 1
        || !["analyzing", "validating"].contains(&current.state.as_str())
    {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    Ok(current)
}
pub(super) fn stop_run(
    conn: &Connection,
    project: &str,
    run_id: &str,
    expected_revision: u64,
) -> Result<RunView, AnalysisError> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let conn = &*tx;
    let current = read_run(conn, project, run_id)?;
    if current.revision != expected_revision {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    if !["queued", "analyzing", "validating"].contains(&current.state.as_str()) {
        return Ok(current);
    }
    persist_audit_hash(conn, project, run_id)?;
    let count=conn.execute("UPDATE reverse_analysis_run SET state='cancelled',fence=fence+1,revision=revision+1,errorCode='ANALYSIS_CANCELLED',endedAt=?1 WHERE id=?2 AND projectId=?3 AND revision=?4 AND state IN('queued','analyzing','validating')",params![crate::models::now_ms(),run_id,project,expected_revision]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    if count != 1 {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    let result = read_run(conn, project, run_id)?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok(result)
}
pub(super) fn fail_run(
    conn: &Connection,
    run: &AnalysisRunFence,
    safe_error: &AnalysisError,
) -> Result<RunView, AnalysisError> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let conn = &*tx;
    check_fence(conn, run)?;
    persist_audit_hash(conn, &run.project_id, &run.run_id)?;
    // Only registered codes are persisted; no remote/raw arbitrary message.
    let code = if safe_error.code.starts_with("ANALYSIS_")
        && safe_error.code.len() <= 80
        && safe_error
            .code
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b == b'_')
    {
        safe_error.code.as_str()
    } else {
        "ANALYSIS_UNKNOWN"
    };
    let state = if safe_error.remote_state == RemoteState::CancelledUnknown
        || safe_error.code == "ANALYSIS_UNKNOWN"
    {
        "unknown"
    } else if safe_error.partial_coverage.is_some() {
        "partial"
    } else {
        "failed"
    };
    let count=conn.execute("UPDATE reverse_analysis_run SET state=?1,fence=fence+1,revision=revision+1,errorCode=?2,endedAt=?3 WHERE id=?4 AND projectId=?5 AND fence=?6 AND state IN('analyzing','validating')",params![state,code,crate::models::now_ms(),run.run_id,run.project_id,run.fence]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    if count != 1 {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    let result = read_run(conn, &run.project_id, &run.run_id)?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok(result)
}
/// Startup only, before new runs are accepted; never a retry/resume operation.
pub(super) fn recover_interrupted(conn: &Connection) -> Result<usize, AnalysisError> {
    ensure_schema(conn)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let ids = {
        let mut stmt=tx.prepare("SELECT projectId,id FROM reverse_analysis_run WHERE state IN('queued','analyzing','validating')").map_err(|_|error("ANALYSIS_UNKNOWN"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|_| error("ANALYSIS_UNKNOWN"))?
    };
    for (project, id) in &ids {
        persist_audit_hash(&tx, project, id)?;
    }
    let count=tx.execute("UPDATE reverse_analysis_run SET state='unknown',fence=fence+1,revision=revision+1,errorCode='ANALYSIS_UNKNOWN',endedAt=?1 WHERE state IN('queued','analyzing','validating')",[crate::models::now_ms()]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok(count)
}

pub(super) struct PersistentGate {
    run: AnalysisRunFence,
    snapshot: Arc<FrozenSourceSnapshot>,
    root: PathBuf,
}
impl PersistentGate {
    pub(super) fn new(
        conn: &Connection,
        run: AnalysisRunFence,
        snapshot: Arc<FrozenSourceSnapshot>,
    ) -> Result<Self, AnalysisError> {
        let current = check_fence(conn, &run)?;
        if current.snapshot_id != snapshot.identity().snapshot_id {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        let root = super::reverse::project_root(conn, &run.project_id)
            .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
        Ok(Self {
            run,
            snapshot,
            root,
        })
    }
    fn database<T>(
        &self,
        callback: impl FnOnce(&Connection) -> Result<T, AnalysisError>,
    ) -> Result<T, AnalysisError> {
        let guard = crate::db::conn().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
        let conn = guard.as_ref().ok_or_else(|| error("ANALYSIS_UNKNOWN"))?;
        callback(conn)
    }
}
impl AnalysisRunGate for PersistentGate {
    fn check(
        &self,
        run: &AnalysisRunFence,
        snapshot: &SourceSnapshotIdentity,
        target_config_hash: &str,
    ) -> Result<(), AnalysisError> {
        if run != &self.run || snapshot != &self.snapshot.identity() {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        self.database(|conn| {
            let current = check_fence(conn, run)?;
            let root = super::reverse::project_root(conn, &run.project_id)
                .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
            if root != self.root || current.target_config_hash != target_config_hash {
                return Err(error("ANALYSIS_SCOPE_CHANGED"));
            }
            Ok(())
        })?;
        self.snapshot.verify_live(&self.root)
    }
    fn is_current(&self, run: &AnalysisRunFence) -> bool {
        run == &self.run
            && self
                .database(|conn| check_fence(conn, run).map(|_| ()))
                .is_ok()
    }
}

fn append_read_inner(
    conn: &Connection,
    run: &AnalysisRunFence,
    snapshot: &FrozenSourceSnapshot,
    receipt: &AnalysisReadReceipt,
) -> Result<(), AnalysisError> {
    let current = check_fence(conn, run)?;
    if current.snapshot_id != snapshot.identity().snapshot_id {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    if receipt.sequence == 0
        || receipt.tool_call_id.is_empty()
        || receipt.tool_call_id.len() > 256
        || receipt.sent_bytes != 0
        || receipt.returned_bytes > 1024 * 1024
    {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    match &receipt.file_id {
        None => {
            if receipt.start_line.is_some()
                || receipt.end_line.is_some()
                || receipt.source_hash.is_some()
                || receipt.excerpt_hash.is_some()
            {
                return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
            }
        }
        Some(file) => {
            let page = snapshot.analysis_source_lines(
                file,
                receipt
                    .start_line
                    .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?,
                receipt
                    .end_line
                    .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?,
                MAX_SOURCE_PAGE_BYTES,
            )?;
            if Some(&page.source_hash) != receipt.source_hash.as_ref()
                || Some(&page.excerpt_hash) != receipt.excerpt_hash.as_ref()
                || Some(page.end_line) != receipt.end_line
                || page.content.len() as u64 != receipt.returned_bytes
            {
                return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
            }
        }
    }
    let json = serde_json::to_string(receipt).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT receiptJson FROM reverse_source_receipt WHERE runId=?1 AND sequence=?2",
            params![run.run_id, receipt.sequence],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    if let Some(old) = existing {
        return if old == json {
            Ok(())
        } else {
            Err(error("ANALYSIS_INTENT_CONFLICT"))
        };
    }
    let last: u64 = conn
        .query_row(
            "SELECT COALESCE(MAX(sequence),0) FROM reverse_source_receipt WHERE runId=?1",
            [&run.run_id],
            |r| r.get(0),
        )
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    if receipt.sequence != last + 1 || receipt.sequence > 4096 {
        return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
    }
    conn.execute("INSERT INTO reverse_source_receipt(projectId,runId,sequence,snapshotId,toolCallId,fileId,startLine,endLine,sourceHash,excerptHash,returnedBytes,sentBytes,truncated,receiptJson,readAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,0,?12,?13,?14)",
        params![run.project_id,run.run_id,receipt.sequence,snapshot.identity().snapshot_id,receipt.tool_call_id,receipt.file_id,receipt.start_line,receipt.end_line,receipt.source_hash,receipt.excerpt_hash,receipt.returned_bytes,receipt.truncated as u8,json,crate::models::now_ms()]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    Ok(())
}
fn phase_name(phase: RequestReceiptPhase) -> &'static str {
    match phase {
        RequestReceiptPhase::Prepared => "prepared",
        RequestReceiptPhase::Started => "started",
        RequestReceiptPhase::Finished => "finished",
    }
}
fn append_request_inner(
    conn: &Connection,
    run: &AnalysisRunFence,
    receipt: &AnalysisRequestReceipt,
) -> Result<(), AnalysisError> {
    check_fence(conn, run)?;
    if receipt.request_ordinal == 0
        || receipt.request_ordinal > 32
        || receipt.attempt == 0
        || receipt.attempt > 3
        || !valid_hash(&receipt.request_digest)
        || receipt.body_bytes > 16 * 1024 * 1024
        || receipt.source_sends.len() > 4096
    {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    let json = serde_json::to_string(receipt).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
    let phase = phase_name(receipt.phase);
    let existing:Option<String>=conn.query_row("SELECT receiptJson FROM reverse_analysis_request_receipt WHERE runId=?1 AND requestOrdinal=?2 AND attempt=?3 AND phase=?4",params![run.run_id,receipt.request_ordinal,receipt.attempt,phase],|r|r.get(0)).optional().map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    if let Some(old) = existing {
        return if old == json {
            Ok(())
        } else {
            Err(error("ANALYSIS_INTENT_CONFLICT"))
        };
    }
    if receipt.phase != RequestReceiptPhase::Prepared {
        let previous = if receipt.phase == RequestReceiptPhase::Started {
            "prepared"
        } else {
            "started"
        };
        let old:Option<String>=conn.query_row("SELECT receiptJson FROM reverse_analysis_request_receipt WHERE runId=?1 AND requestOrdinal=?2 AND attempt=?3 AND phase=?4",params![run.run_id,receipt.request_ordinal,receipt.attempt,previous],|r|r.get(0)).optional().map_err(|_|error("ANALYSIS_UNKNOWN"))?;
        let old: AnalysisRequestReceipt =
            serde_json::from_str(&old.ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?)
                .map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        if old.request_digest != receipt.request_digest
            || old.body_bytes != receipt.body_bytes
            || old.source_sends != receipt.source_sends
        {
            return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
        }
    }
    let mut seen = BTreeSet::new();
    let mut total = 0u64;
    for sent in &receipt.source_sends {
        if !seen.insert(sent.read_sequence) {
            return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
        }
        let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM reverse_source_receipt WHERE runId=?1 AND sequence=?2)",params![run.run_id,sent.read_sequence],|r|r.get(0)).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
        if !exists {
            return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
        }
        total = total
            .checked_add(sent.serialized_bytes)
            .ok_or_else(|| error("ANALYSIS_BUDGET_EXCEEDED"))?;
    }
    if total > receipt.body_bytes {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    if receipt.phase == RequestReceiptPhase::Started {
        let (reads, mut requests) = read_audit(conn, &run.project_id, &run.run_id)?;
        requests.push(receipt.clone());
        let sent: u64 = materialize_reads(&reads, &requests)?
            .iter()
            .try_fold(0u64, |sum, r| {
                sum.checked_add(r.sent_bytes)
                    .ok_or_else(|| error("ANALYSIS_BUDGET_EXCEEDED"))
            })?;
        let budget_json: String = conn
            .query_row(
                "SELECT budgetJson FROM reverse_analysis_run WHERE id=?1 AND projectId=?2",
                params![run.run_id, run.project_id],
                |r| r.get(0),
            )
            .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
        let budget: AnalysisBudget =
            serde_json::from_str(&budget_json).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        if sent > budget.max_source_bytes || receipt.request_ordinal > budget.max_rounds {
            return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
        }
    }
    conn.execute("INSERT INTO reverse_analysis_request_receipt(projectId,runId,fence,requestOrdinal,attempt,phase,requestDigest,remoteState,startedAtMs,endedAtMs,bodyBytes,sourceSendsJson,receiptJson) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",params![run.project_id,run.run_id,run.fence,receipt.request_ordinal,receipt.attempt,phase,receipt.request_digest,serde_json::to_string(&receipt.remote_state).map_err(|_|error("ANALYSIS_OUTPUT_CONTRACT"))?,receipt.started_at_ms,receipt.ended_at_ms,receipt.body_bytes,serde_json::to_string(&receipt.source_sends).map_err(|_|error("ANALYSIS_OUTPUT_CONTRACT"))?,json]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    Ok(())
}
pub(super) fn emit(
    conn: &Connection,
    run: &AnalysisRunFence,
    event: &AnalysisEvent,
) -> Result<(), AnalysisError> {
    check_fence(conn, run)?;
    if event.run_id != run.run_id
        || event.fence != run.fence
        || event.sequence == 0
        || event.sequence > 4096
        || event.schema_version != 1
        || event
            .error_code
            .as_ref()
            .map(|v| v.len() > 80 || !v.bytes().all(|b| b.is_ascii_uppercase() || b == b'_'))
            .unwrap_or(false)
    {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let count=tx.execute("UPDATE reverse_analysis_run SET eventSequence=?1 WHERE id=?2 AND projectId=?3 AND fence=?4 AND eventSequence=?5 AND state IN('analyzing','validating')",params![event.sequence,run.run_id,run.project_id,run.fence,event.sequence-1]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    if count != 1 {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    tx.execute("INSERT INTO reverse_analysis_event(projectId,runId,fence,sequence,eventJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6)",params![run.project_id,run.run_id,run.fence,event.sequence,serde_json::to_string(event).map_err(|_|error("ANALYSIS_OUTPUT_CONTRACT"))?,crate::models::now_ms()]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok(())
}
pub(super) struct PersistentSink {
    run: AnalysisRunFence,
    snapshot: Arc<FrozenSourceSnapshot>,
}
pub(super) fn append_stage(
    conn: &Connection,
    run: &AnalysisRunFence,
    snapshot: &FrozenSourceSnapshot,
    stage: u32,
    proposal: &SemanticProposal,
) -> Result<(), AnalysisError> {
    check_fence(conn, run)?;
    if stage == 0
        || stage > 32
        || proposal.schema_version != 1
        || proposal.snapshot_id != snapshot.identity().snapshot_id
        || proposal.manifest_hash != snapshot.identity().manifest_hash
        || !super::reverse_semantic::structure_issues(
            &serde_json::to_value(proposal).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?,
        )
        .is_empty()
    {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    let content = serde_json::to_string(proposal).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?;
    if content.len() > MAX_PROPOSAL_BYTES {
        return Err(error("ANALYSIS_BUDGET_EXCEEDED"));
    }
    let hash = bytes_hash(content.as_bytes());
    let existing: Option<(String, String)> = conn.query_row(
        "SELECT proposalJson,proposalHash FROM reverse_analysis_stage WHERE projectId=?1 AND runId=?2 AND stage=?3",
        params![run.project_id,run.run_id,stage], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    if let Some((previous, previous_hash)) = existing {
        return if previous == content && previous_hash == hash {
            Ok(())
        } else {
            Err(error("ANALYSIS_STAGE_CONFLICT"))
        };
    }
    conn.execute("INSERT INTO reverse_analysis_stage(projectId,runId,stage,proposalJson,proposalHash,createdAt) VALUES(?1,?2,?3,?4,?5,?6)", params![run.project_id,run.run_id,stage,content,hash,crate::models::now_ms()]).map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok(())
}
impl PersistentSink {
    pub(super) fn new(run: AnalysisRunFence, snapshot: Arc<FrozenSourceSnapshot>) -> Self {
        Self { run, snapshot }
    }
    fn database<T>(
        &self,
        run: &AnalysisRunFence,
        f: impl FnOnce(&Connection) -> Result<T, AnalysisError>,
    ) -> Result<T, AnalysisError> {
        if run != &self.run {
            return Err(error("ANALYSIS_SCOPE_CHANGED"));
        }
        let guard = crate::db::conn().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
        f(guard.as_ref().ok_or_else(|| error("ANALYSIS_UNKNOWN"))?)
    }
}
impl AnalysisEventSink for PersistentSink {
    fn append_stage(
        &self,
        run: &AnalysisRunFence,
        stage: u32,
        proposal: &SemanticProposal,
    ) -> Result<(), AnalysisError> {
        self.database(run, |conn| {
            append_stage(conn, run, &self.snapshot, stage, proposal)
        })
    }
    fn emit(&self, run: &AnalysisRunFence, event: &AnalysisEvent) -> Result<(), AnalysisError> {
        self.database(run, |conn| emit(conn, run, event))
    }
    fn append_read(
        &self,
        run: &AnalysisRunFence,
        receipt: &AnalysisReadReceipt,
    ) -> Result<(), AnalysisError> {
        self.database(run, |conn| append_read(conn, run, &self.snapshot, receipt))
    }
    fn append_request(
        &self,
        run: &AnalysisRunFence,
        receipt: &AnalysisRequestReceipt,
    ) -> Result<(), AnalysisError> {
        self.database(run, |conn| append_request(conn, run, receipt))
    }
}
pub(super) fn read_audit(
    conn: &Connection,
    project: &str,
    run_id: &str,
) -> Result<(Vec<AnalysisReadReceipt>, Vec<AnalysisRequestReceipt>), AnalysisError> {
    read_run(conn, project, run_id)?;
    let mut statement=conn.prepare("SELECT receiptJson FROM reverse_source_receipt WHERE projectId=?1 AND runId=?2 ORDER BY sequence").map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    let values = statement
        .query_map(params![project, run_id], |r| r.get::<_, String>(0))
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let mut reads = Vec::new();
    for value in values {
        reads.push(
            serde_json::from_str(&value.map_err(|_| error("ANALYSIS_UNKNOWN"))?)
                .map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?,
        );
    }
    let mut statement=conn.prepare("SELECT receiptJson FROM reverse_analysis_request_receipt WHERE projectId=?1 AND runId=?2 ORDER BY requestOrdinal,attempt,phase").map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    let values = statement
        .query_map(params![project, run_id], |r| r.get::<_, String>(0))
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    let mut requests = Vec::new();
    for value in values {
        requests.push(
            serde_json::from_str(&value.map_err(|_| error("ANALYSIS_UNKNOWN"))?)
                .map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))?,
        );
    }
    Ok((reads, requests))
}
fn covered(reads: &[AnalysisReadReceipt], file: &str, start: u32, end: u32) -> bool {
    let mut ranges: Vec<_> = reads
        .iter()
        .filter(|r| r.file_id.as_deref() == Some(file) && r.sent_bytes > 0)
        .filter_map(|r| Some((r.start_line?, r.end_line?)))
        .collect();
    ranges.sort();
    let mut next = start;
    for (a, b) in ranges {
        if a > next {
            break;
        }
        if b >= next {
            next = b.saturating_add(1);
        }
        if next > end {
            return true;
        }
    }
    false
}
pub(super) fn finalize(
    conn: &Connection,
    run: &AnalysisRunFence,
    proposal: &SemanticProposal,
    adapter_reads: &[AnalysisReadReceipt],
    adapter_read_hash: &str,
) -> Result<super::reverse_review::RevisionView, AnalysisError> {
    let current = check_fence(conn, run)?;
    let snapshot = reverse_source::read_snapshot(conn, &run.project_id, &current.snapshot_id)?;
    let root = super::reverse::project_root(conn, &run.project_id)
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    snapshot.verify_live(&root)?;
    super::reverse_semantic::validate(proposal, &snapshot)?;
    let (reads, requests) = read_audit(conn, &run.project_id, &run.run_id)?;
    let reads = materialize_reads(&reads, &requests)?;
    let hash = read_receipt_hash(&reads)?;
    if reads != adapter_reads || hash != adapter_read_hash {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    for claim in &proposal.claims {
        for reference in &claim.evidence {
            if !covered(
                &reads,
                &reference.file_id,
                reference.start_line,
                reference.end_line,
            ) {
                return Err(error("ANALYSIS_EVIDENCE_INVALID"));
            }
        }
    }
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    check_fence(&tx, run)?;
    let result = super::reverse_review::create_from_run(
        &tx,
        &run.project_id,
        current.draft_id.as_deref(),
        run.expected_proposal_revision,
        proposal,
        &snapshot,
        &run.run_id,
    )?;
    let count=tx.execute("UPDATE reverse_analysis_run SET state='awaiting_review',revision=revision+1,draftId=?1,resultRevision=?2,resultHash=?3,readReceiptHash=?4,endedAt=?5 WHERE id=?6 AND projectId=?7 AND fence=?8 AND state IN('analyzing','validating')",params![result.draft_id,result.revision,result.proposal_hash,hash,crate::models::now_ms(),run.run_id,run.project_id,run.fence]).map_err(|_|error("ANALYSIS_UNKNOWN"))?;
    if count != 1 {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    Ok(result)
}

// Audit mutations serialize fence validation and ledger insertion in one SQLite transaction.
pub(super) fn append_read(
    conn: &Connection,
    run: &AnalysisRunFence,
    snapshot: &FrozenSourceSnapshot,
    receipt: &AnalysisReadReceipt,
) -> Result<(), AnalysisError> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    append_read_inner(&tx, run, snapshot, receipt)?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))
}
pub(super) fn append_request(
    conn: &Connection,
    run: &AnalysisRunFence,
    receipt: &AnalysisRequestReceipt,
) -> Result<(), AnalysisError> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?;
    append_request_inner(&tx, run, receipt)?;
    tx.commit().map_err(|_| error("ANALYSIS_UNKNOWN"))
}
fn persist_audit_hash(conn: &Connection, project: &str, run_id: &str) -> Result<(), AnalysisError> {
    let (reads, requests) = read_audit(conn, project, run_id)?;
    let hash = read_receipt_hash(&materialize_reads(&reads, &requests)?)?;
    if conn
        .execute(
            "UPDATE reverse_analysis_run SET readReceiptHash=?1 WHERE projectId=?2 AND id=?3",
            params![hash, project, run_id],
        )
        .map_err(|_| error("ANALYSIS_UNKNOWN"))?
        != 1
    {
        return Err(error("ANALYSIS_SCOPE_CHANGED"));
    }
    Ok(())
}
