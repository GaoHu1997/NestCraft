//! FEAT-005 shared domain boundary. Intended module: commands::sync::reverse_contract.
//! Prepared source only: not mounted in the application until an exact source GO.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub const CONTRACT_VERSION: &str = "source-only-contract-v1";
pub const SOURCE_POLICY_VERSION: &str = "semantic-source-v1";
pub const LIVE_SOURCE_POLICY_VERSION: &str = "semantic-source-live-v1";
pub const NORMALIZER_VERSION: &str = "utf8-lf-redacted-v1";
pub const MAX_SOURCE_PAGE_BYTES: usize = 24 * 1024;
pub const MAX_SOURCE_PAGE_LINES: u32 = 200;
pub const MAX_PROPOSAL_BYTES: usize = 512 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceSnapshotIdentity {
    pub project_id: String,
    pub snapshot_id: String,
    pub manifest_hash: String,
    pub policy_version: String,
    pub normalizer_version: String,
    pub source_view_hash: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceFileSummary {
    pub file_id: String,
    pub relative_path: String,
    pub source_hash: String,
    pub line_count: u32,
    pub redaction_count: u32,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceOmission {
    pub path: String,
    pub reason: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManifestPage {
    pub snapshot: SourceSnapshotIdentity,
    pub files: Vec<SourceFileSummary>,
    pub excluded_summary: Vec<SourceOmission>,
    pub next_cursor: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceRedaction {
    pub start_line: u32,
    pub end_line: u32,
    pub reason: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceLines {
    pub snapshot: SourceSnapshotIdentity,
    pub file_id: String,
    pub source_hash: String,
    pub start_line: u32,
    pub end_line: u32,
    pub content: String,
    pub excerpt_hash: String,
    pub redactions: Vec<SourceRedaction>,
    pub next_start_line: Option<u32>,
}
pub trait FrozenSourceReader: Send + Sync {
    fn identity(&self) -> SourceSnapshotIdentity;
    fn manifest_page(
        &self,
        cursor: Option<&str>,
        limit: u32,
    ) -> Result<ManifestPage, AnalysisError>;
    fn source_lines(
        &self,
        file_id: &str,
        start_line: u32,
        end_line: u32,
    ) -> Result<SourceLines, AnalysisError> {
        if start_line == 0
            || end_line < start_line
            || end_line - start_line >= MAX_SOURCE_PAGE_LINES
        {
            return Err(AnalysisError::safe(
                "ANALYSIS_SOURCE_RANGE",
                AnalysisPhase::Read,
            ));
        }
        self.analysis_source_lines(file_id, start_line, end_line, MAX_SOURCE_PAGE_BYTES)
            .map_err(|error| {
                if error.code == "ANALYSIS_SOURCE_LINE_TOO_LARGE" {
                    AnalysisError::safe("ANALYSIS_SOURCE_RANGE", AnalysisPhase::Read)
                } else {
                    error
                }
            })
    }
    fn file_for_path(&self, _path: &str) -> Option<SourceFileSummary> {
        None
    }
    fn suggested_ranges(
        &self,
        _file: &SourceFileSummary,
    ) -> Result<Vec<(u32, u32)>, AnalysisError> {
        Ok(vec![(1, 48)])
    }
    fn validate_candidate(&self, _proposal: &SemanticProposal) -> Result<(), AnalysisError> {
        Ok(())
    }
    fn read_analysis_page(
        &self,
        summary: &SourceFileSummary,
        start: u32,
        end: u32,
        max_bytes: usize,
    ) -> Result<(SourceFileSummary, Option<SourceLines>), AnalysisError> {
        let page = if start > summary.line_count {
            None
        } else {
            Some(self.analysis_source_lines(
                &summary.file_id,
                start,
                end.min(summary.line_count),
                max_bytes,
            )?)
        };
        Ok((summary.clone(), page))
    }
    fn analysis_source_lines(
        &self,
        file_id: &str,
        start_line: u32,
        end_line: u32,
        max_bytes: usize,
    ) -> Result<SourceLines, AnalysisError>;
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvidenceRef {
    pub file_id: String,
    pub source_hash: String,
    pub start_line: u32,
    pub end_line: u32,
    pub excerpt_hash: String,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClaimKind {
    Input,
    Output,
    Validation,
    Permission,
    State,
    Error,
    Storage,
    Call,
    Unknown,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provenance {
    Observed,
    Inferred,
    Unknown,
    Conflicting,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Claim {
    pub id: String,
    pub kind: ClaimKind,
    pub text: String,
    pub provenance: Provenance,
    pub evidence: Vec<EvidenceRef>,
    pub limitations: Vec<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum NodeKind {
    Epic,
    Feature,
    Story,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScenarioBranch {
    Normal,
    Alternative,
    Error,
    Permission,
    Boundary,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AcceptanceCandidate {
    pub local_id: String,
    pub text: String,
    pub claim_ids: Vec<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScenarioCandidate {
    pub local_id: String,
    pub title: String,
    pub given: String,
    pub when: String,
    pub then: String,
    pub branch: ScenarioBranch,
    pub claim_ids: Vec<String>,
    pub acceptance: Vec<AcceptanceCandidate>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SemanticNode {
    pub local_id: String,
    pub kind: NodeKind,
    pub parent_local_id: Option<String>,
    pub title: String,
    pub value: String,
    pub scope: Vec<String>,
    pub excluded: Vec<String>,
    pub provenance: Provenance,
    pub claim_ids: Vec<String>,
    pub scenarios: Vec<ScenarioCandidate>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OmittedFile {
    pub file_id: String,
    pub reason: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProposalCoverage {
    pub analyzed_file_ids: Vec<String>,
    pub omitted: Vec<OmittedFile>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SemanticProposal {
    pub schema_version: u32,
    pub snapshot_id: String,
    pub manifest_hash: String,
    pub claims: Vec<Claim>,
    pub nodes: Vec<SemanticNode>,
    pub unknowns: Vec<String>,
    pub coverage: ProposalCoverage,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisBudget {
    pub context_window: u64,
    pub context_window_known: bool,
    pub max_output_tokens: u64,
    pub total_timeout_ms: u64,
    pub max_rounds: u32,
    pub max_tool_calls: u32,
    pub max_source_bytes: u64,
    pub max_proposal_bytes: u64,
}
impl AnalysisBudget {
    pub fn check(&self) -> Result<(), AnalysisError> {
        if self.context_window == 0
            || self.max_output_tokens == 0
            || self.max_output_tokens > self.context_window
            || self.total_timeout_ms == 0
            || self.total_timeout_ms > 900_000
            || self.max_rounds == 0
            || self.max_rounds > 32
            || self.max_tool_calls == 0
            || self.max_tool_calls > 256
            || self.max_source_bytes == 0
            || self.max_source_bytes > 16 * 1024 * 1024
            || self.max_proposal_bytes == 0
            || self.max_proposal_bytes > MAX_PROPOSAL_BYTES as u64
        {
            return Err(AnalysisError::safe(
                "ANALYSIS_BUDGET_EXCEEDED",
                AnalysisPhase::Preflight,
            ));
        }
        Ok(())
    }
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisIntent {
    pub schema_version: u32,
    pub project_id: String,
    pub request_id: String,
    pub snapshot: SourceSnapshotIdentity,
    pub expected_proposal_revision: u64,
    pub target_config_hash: String,
    pub output_contract_version: String,
    pub output_schema_hash: String,
    pub analysis_policy_version: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisRunFence {
    pub run_id: String,
    pub project_id: String,
    pub request_id: String,
    pub intent_digest: String,
    pub attempt: u32,
    pub fence: u64,
    pub expected_proposal_revision: u64,
}

/// Not Serialize, Deserialize, Clone or Debug. Only the trusted FEAT005 host may mint it.
pub struct AnalysisConsent {
    project_id: String,
    snapshot: SourceSnapshotIdentity,
    target_config_hash: String,
    budget: AnalysisBudget,
    intent_digest: String,
    actor: String,
    expires_at_ms: i64,
}
impl AnalysisConsent {
    pub(in crate::commands::sync) fn issue(
        intent: &AnalysisIntent,
        budget: AnalysisBudget,
        actor: String,
        expires_at_ms: i64,
    ) -> Result<Self, AnalysisError> {
        budget.check()?;
        if actor.trim().is_empty()
            || expires_at_ms <= 0
            || intent.project_id != intent.snapshot.project_id
        {
            return Err(AnalysisError::safe(
                "ANALYSIS_CONSENT_REQUIRED",
                AnalysisPhase::Preflight,
            ));
        }
        Ok(Self {
            project_id: intent.project_id.clone(),
            snapshot: intent.snapshot.clone(),
            target_config_hash: intent.target_config_hash.clone(),
            intent_digest: intent_digest(intent, &budget)?,
            budget,
            actor,
            expires_at_ms,
        })
    }
    pub(crate) fn check(
        &self,
        intent: &AnalysisIntent,
        run: &AnalysisRunFence,
        budget: &AnalysisBudget,
        now_ms: i64,
    ) -> Result<(), AnalysisError> {
        if self.actor.trim().is_empty()
            || now_ms >= self.expires_at_ms
            || self.project_id != intent.project_id
            || self.project_id != run.project_id
            || self.snapshot != intent.snapshot
            || &self.budget != budget
            || self.target_config_hash != intent.target_config_hash
            || self.intent_digest != run.intent_digest
            || self.intent_digest != intent_digest(intent, budget)?
            || intent.request_id != run.request_id
            || intent.expected_proposal_revision != run.expected_proposal_revision
            || intent.schema_version != 1
            || intent.output_contract_version != "semantic-v1"
            || intent.analysis_policy_version != "source-only-v1"
            || run.attempt == 0
            || run.run_id.is_empty()
        {
            return Err(AnalysisError::safe(
                "ANALYSIS_CONSENT_REQUIRED",
                AnalysisPhase::Preflight,
            ));
        }
        Ok(())
    }
}
pub trait AnalysisRunGate: Send + Sync {
    fn check(
        &self,
        run: &AnalysisRunFence,
        snapshot: &SourceSnapshotIdentity,
        target_config_hash: &str,
    ) -> Result<(), AnalysisError>;
    fn is_current(&self, run: &AnalysisRunFence) -> bool;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AnalysisPhase {
    Resolve,
    Preflight,
    Request,
    Read,
    Submit,
    Finalize,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteState {
    NotSent,
    PossiblySent,
    ResponseStarted,
    Completed,
    CancelledUnknown,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisError {
    pub code: String,
    pub phase: AnalysisPhase,
    pub retryable: bool,
    pub remote_state: RemoteState,
    pub diagnostic_id: String,
    pub safe_message: String,
    pub partial_coverage: Option<Vec<String>>,
}
impl AnalysisError {
    pub fn safe(code: &str, phase: AnalysisPhase) -> Self {
        Self {
            code: code.into(),
            phase,
            retryable: false,
            remote_state: RemoteState::NotSent,
            diagnostic_id: uuid::Uuid::new_v4().to_string(),
            safe_message: "源码分析未完成；请依据错误编号检查当前任务。".into(),
            partial_coverage: None,
        }
    }
}
impl std::fmt::Display for AnalysisError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.code, self.diagnostic_id)
    }
}
impl std::error::Error for AnalysisError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnalysisEventType {
    Preflight,
    Requesting,
    Retrying,
    Reading,
    Validating,
    Cancelled,
    Failed,
    Completed,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisEvent {
    pub schema_version: u32,
    pub run_id: String,
    pub fence: u64,
    pub sequence: u64,
    #[serde(rename = "type")]
    pub event_type: AnalysisEventType,
    pub request_ordinal: u32,
    pub attempt: u32,
    pub elapsed_ms: u64,
    pub file_id: Option<String>,
    pub read_bytes: u64,
    pub tool_calls: u32,
    pub error_code: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisReadReceipt {
    pub sequence: u64,
    pub tool_call_id: String,
    pub file_id: Option<String>,
    pub start_line: Option<u32>,
    pub end_line: Option<u32>,
    pub source_hash: Option<String>,
    pub excerpt_hash: Option<String>,
    pub returned_bytes: u64,
    pub sent_bytes: u64,
    pub truncated: bool,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisSourceSend {
    pub read_sequence: u64,
    pub serialized_bytes: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RequestReceiptPhase {
    Prepared,
    Started,
    Finished,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnalysisRequestReceipt {
    pub request_ordinal: u32,
    pub attempt: u32,
    pub phase: RequestReceiptPhase,
    pub request_digest: String,
    pub remote_state: RemoteState,
    pub started_at_ms: i64,
    pub ended_at_ms: Option<i64>,
    pub body_bytes: u64,
    pub source_sends: Vec<AnalysisSourceSend>,
}
/// Run-bound safe append-only writer, never a generic query/log/source writer.
/// append_read stores returned receipt with sentBytes=0 immediately after the read.
/// append_request(Started) persists the exact per-read wire attribution before I/O.
/// Terminal sentBytes are derived from those Started records, including retries/replays.
pub trait AnalysisEventSink: Send + Sync {
    fn emit(&self, run: &AnalysisRunFence, event: &AnalysisEvent) -> Result<(), AnalysisError>;
    fn append_read(
        &self,
        run: &AnalysisRunFence,
        receipt: &AnalysisReadReceipt,
    ) -> Result<(), AnalysisError>;
    fn append_request(
        &self,
        run: &AnalysisRunFence,
        receipt: &AnalysisRequestReceipt,
    ) -> Result<(), AnalysisError>;
    fn append_stage(
        &self,
        _run: &AnalysisRunFence,
        _stage: u32,
        _proposal: &SemanticProposal,
    ) -> Result<(), AnalysisError> {
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CoveredRange {
    pub file_id: String,
    pub start_line: u32,
    pub end_line: u32,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadCoverage {
    pub read_file_ids: Vec<String>,
    pub unread_file_ids: Vec<String>,
    pub covered_ranges: Vec<CoveredRange>,
    pub partial_reasons: Vec<String>,
}

pub fn bytes_hash(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}
pub fn valid_hash(value: &str) -> bool {
    value.len() == 71
        && value.starts_with("sha256:")
        && value[7..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub fn canonical_json(value: &Value) -> Result<Vec<u8>, AnalysisError> {
    fn sorted(value: &Value) -> Value {
        match value {
            Value::Object(m) => Value::Object(
                m.iter()
                    .map(|(k, v)| (k.clone(), sorted(v)))
                    .collect::<BTreeMap<_, _>>()
                    .into_iter()
                    .collect(),
            ),
            Value::Array(a) => Value::Array(a.iter().map(sorted).collect()),
            _ => value.clone(),
        }
    }
    serde_json::to_vec(&sorted(value))
        .map_err(|_| AnalysisError::safe("ANALYSIS_OUTPUT_CONTRACT", AnalysisPhase::Submit))
}
pub fn domain_hash<T: Serialize>(domain: &str, value: &T) -> Result<String, AnalysisError> {
    let value = serde_json::to_value(value)
        .map_err(|_| AnalysisError::safe("ANALYSIS_OUTPUT_CONTRACT", AnalysisPhase::Submit))?;
    let mut bytes = domain.as_bytes().to_vec();
    bytes.push(0);
    bytes.extend(canonical_json(&value)?);
    Ok(bytes_hash(&bytes))
}
pub fn intent_digest(
    intent: &AnalysisIntent,
    budget: &AnalysisBudget,
) -> Result<String, AnalysisError> {
    domain_hash(
        "nestcraft/source-analysis-intent/v1",
        &serde_json::json!({"intent":intent,"budget":budget}),
    )
}
pub fn materialize_reads(
    reads: &[AnalysisReadReceipt],
    requests: &[AnalysisRequestReceipt],
) -> Result<Vec<AnalysisReadReceipt>, AnalysisError> {
    let fail = || AnalysisError::safe("ANALYSIS_OUTPUT_CONTRACT", AnalysisPhase::Finalize);
    let mut map = BTreeMap::new();
    let mut last = 0;
    for read in reads {
        if read.sequence <= last || read.tool_call_id.is_empty() || read.sent_bytes != 0 {
            return Err(fail());
        }
        last = read.sequence;
        map.insert(read.sequence, read.clone());
    }
    let mut started = BTreeSet::new();
    for request in requests
        .iter()
        .filter(|r| r.phase == RequestReceiptPhase::Started)
    {
        if request.request_ordinal == 0
            || request.attempt == 0
            || !valid_hash(&request.request_digest)
            || !started.insert((request.request_ordinal, request.attempt))
        {
            return Err(fail());
        }
        let mut unique = BTreeSet::new();
        for sent in &request.source_sends {
            if !unique.insert(sent.read_sequence) {
                return Err(fail());
            }
            let read = map.get_mut(&sent.read_sequence).ok_or_else(fail)?;
            read.sent_bytes = read
                .sent_bytes
                .checked_add(sent.serialized_bytes)
                .ok_or_else(fail)?;
        }
    }
    Ok(map.into_values().collect())
}
pub fn read_receipt_hash(reads: &[AnalysisReadReceipt]) -> Result<String, AnalysisError> {
    if reads.windows(2).any(|w| w[0].sequence >= w[1].sequence) {
        return Err(AnalysisError::safe(
            "ANALYSIS_OUTPUT_CONTRACT",
            AnalysisPhase::Finalize,
        ));
    }
    domain_hash("nestcraft/source-analysis-reads/v1", &reads)
}

// FEAT005 owner/root only: append inside sync::reverse_contract, never production.
// Uses the existing restricted mint; does not duplicate shared DTO or expose secrets.
#[cfg(test)]
pub(crate) fn test_issue_analysis_consent(
    intent: &AnalysisIntent,
    budget: AnalysisBudget,
) -> AnalysisConsent {
    AnalysisConsent::issue(
        intent,
        budget,
        "isolated-local-test".into(),
        crate::models::now_ms() + 60_000,
    )
    .expect("test intent must be valid")
}
