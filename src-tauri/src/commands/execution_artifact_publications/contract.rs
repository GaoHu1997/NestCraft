//! One authoritative DTO module, imported by FEAT019. No duplicate revision DTO.
pub(crate) use crate::commands::execution::delivery::VerifiedArtifactRevision;
#[cfg(test)]
pub(crate) use crate::commands::execution::delivery::{ArtifactEntry, DeliveryContext};
use serde::{Deserialize, Serialize};
pub(crate) type PubResult<T> = Result<T, String>;
pub(crate) const SINGLE_FILE_LIMIT: u64 = 64 * 1024 * 1024;
pub(crate) const TOTAL_BYTES_LIMIT: u64 = 256 * 1024 * 1024;
pub(crate) const FILE_LIMIT: usize = 2048;
pub(crate) const MAX_CHUNK: u64 = 512 * 1024;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PublicationStatus {
    Current,
    Historical,
    Revoked,
    Corrupt,
    Unavailable,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SourceCurrency {
    Current,
    Changed,
    Unverifiable,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ArchiveIntegrity {
    Verified,
    Corrupt,
    Unavailable,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ArchiveRole {
    Artifact,
    SourceProof,
    VerificationProof,
    FinalReview,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ArchiveEntry {
    pub file_id: String,
    pub role: ArchiveRole,
    pub relative_uri: String,
    pub sha256: String,
    pub bytes: u64,
    pub media_type: String,
}

// Used under flatten: its complete field set is checked by the owning outer DTO.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreviewIdentity {
    pub project_id: String,
    pub producer_feature_id: String,
    pub producer_batch_id: String,
    pub producer_story_id: String,
    pub producer_task_id: String,
    pub artifact_key: String,
    pub revision_id: String,
    pub attempt_id: String,
    pub fencing_token: i64,
    pub package_hash: String,
    pub plan_hash: String,
    pub source_manifest_hash: String,
    pub declaration_hash: String,
    pub delivery_binding_hash: String,
    pub archive_manifest_hash: String,
    pub verified_revision: VerifiedArtifactRevision,
    pub proof_set_hash: String,
    pub final_review_hash: String,
    pub source_snapshot_hash: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicationIdentity {
    pub publication_id: String,
    pub publication_hash: String,
    #[serde(flatten)]
    pub producer: PreviewIdentity,
    pub published_at: String,
}
impl std::ops::Deref for PublicationIdentity {
    type Target = PreviewIdentity;
    fn deref(&self) -> &Self::Target {
        &self.producer
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicationSummary {
    #[serde(flatten)]
    pub identity: PublicationIdentity,
    pub status: PublicationStatus,
    pub title: String,
    pub file_count: usize,
    pub artifact_bytes: u64,
    pub proof_count: usize,
    pub total_archive_bytes: u64,
    pub technical_grade: String,
    pub historical_reason: Option<String>,
    pub unavailable_reason: Option<String>,
    pub revoked_at: Option<String>,
    pub source_currency: SourceCurrency,
    pub archive_integrity: ArchiveIntegrity,
}
impl std::ops::Deref for PublicationSummary {
    type Target = PublicationIdentity;
    fn deref(&self) -> &Self::Target {
        &self.identity
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationBlocker {
    pub code: String,
    pub message: String,
    pub related_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationBudget {
    pub single_file_limit: u64,
    pub total_bytes_limit: u64,
    pub file_limit: usize,
    pub actual_bytes: u64,
    pub actual_files: usize,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationPreview {
    pub schema_version: u32,
    pub project_id: String,
    pub task_id: String,
    pub artifact_key: String,
    pub expected_revision: String,
    pub preview_hash: String,
    pub expires_at: String,
    pub identity: PreviewIdentity,
    pub entries: Vec<ArchiveEntry>,
    pub proof_references: Vec<String>,
    pub blockers: Vec<PublicationBlocker>,
    pub budget: PublicationBudget,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublishedInputSelection {
    pub successor_story_id: String,
    pub predecessor_story_id: String,
    pub artifact_key: String,
    pub publication_id: String,
    pub expected_publication_hash: String,
    pub expected_revision: String,
    pub historical_acknowledged: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FrozenPublishedInput {
    pub schema_version: u32,
    pub input_kind: String,
    pub project_id: String,
    pub consumer_task_id: String,
    pub consumer_feature_id: String,
    pub consumer_plan_hash: String,
    pub consumer_authorization_id: String,
    pub source_declaration_hash: String,
    pub selection: PublishedInputSelection,
    pub publication: PublicationIdentity,
    pub artifact_entries: Vec<ArchiveEntry>,
    pub frozen_input_hash: String,
    pub frozen_at: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct VerifiedChunk {
    pub publication_id: String,
    pub publication_hash: String,
    pub revision_id: String,
    pub archive_manifest_hash: String,
    pub file_id: String,
    pub file_sha256: String,
    pub file_bytes: u64,
    pub offset: u64,
    pub encoding: String,
    pub content: String,
    pub next_offset: Option<u64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationPage {
    pub schema_version: u32,
    pub items: Vec<PublicationSummary>,
    pub next_cursor: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationFilter {
    pub producer_story_id: Option<String>,
    pub artifact_key: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<usize>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationDetail {
    pub summary: PublicationSummary,
    pub entries: Vec<ArchiveEntry>,
    pub total_entries: usize,
    pub next_cursor: Option<String>,
    pub read_allowed: bool,
    pub blockers: Vec<PublicationBlocker>,
    pub consumer_task_ids: Vec<String>,
    pub events: Vec<PublicationEvent>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationEvent {
    pub event_id: String,
    pub kind: String,
    pub actor_ref: String,
    pub source: String,
    pub decision_ref: String,
    pub reason: String,
    pub created_at: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublicationOperation {
    pub operation_id: String,
    pub state: String,
    pub publication: Option<PublicationSummary>,
    pub error: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CurrentInputStatus {
    pub valid: bool,
    pub state: String,
    pub checked_at: String,
    pub blockers: Vec<PublicationBlocker>,
}

/// Host-owned current consumer facts. This is not an IPC input.
#[derive(Clone)]
pub(crate) struct ConsumerContext {
    pub project_id: String,
    pub consumer_task_id: String,
    pub consumer_feature_id: String,
    pub consumer_plan_hash: String,
    pub package_id: String,
    pub package_revision: i64,
    pub requirement_hash: String,
    pub source_manifest_hash: String,
    pub ac_hash: String,
    pub design_hash: String,
}
/// Opaque capabilities: private constructors live only in the trusted host module.
pub(crate) struct BoundProject {
    pub(super) project_id: String,
    pub(super) window_instance: Option<std::sync::Arc<crate::commands::fs::guard::Instance>>,
}
pub(crate) struct TrustedUserDecision {
    pub(super) actor_ref: String,
    pub(super) decision_ref: String,
    pub(super) scope_hash: String,
    pub(super) task_id: String,
    pub(super) artifact_key: String,
}
pub(crate) struct ConsumerAuthorization {
    pub(super) authorization_id: String,
}

pub(crate) fn valid_hash(s: &str) -> bool {
    s.strip_prefix("sha256:").is_some_and(|h| {
        h.len() == 64
            && h.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
pub(crate) fn validate_identity(i: &PreviewIdentity) -> PubResult<()> {
    let r = &i.verified_revision;
    let c = &r.context;
    if i.project_id != c.project_id
        || i.producer_task_id != c.task_id
        || i.attempt_id != c.attempt_id
        || i.fencing_token != c.task_fence
        || i.plan_hash != c.plan_hash
        || i.source_manifest_hash != c.source_manifest_hash
        || i.revision_id != r.revision_id
        || i.producer_story_id != r.producer_story_id
        || i.artifact_key != r.artifact_key
        || i.declaration_hash != r.declaration_hash
        || i.delivery_binding_hash != r.delivery_binding_hash
        || c.task_fence < 0
        || c.package_revision < 0
        || r.file.bytes > SINGLE_FILE_LIMIT
    {
        return Err("PUBLICATION_IDENTITY_MISMATCH".into());
    }
    for h in [
        &i.revision_id,
        &i.package_hash,
        &i.plan_hash,
        &i.source_manifest_hash,
        &i.declaration_hash,
        &i.delivery_binding_hash,
        &i.archive_manifest_hash,
        &i.proof_set_hash,
        &i.final_review_hash,
        &i.source_snapshot_hash,
        &c.requirement_hash,
        &c.ac_hash,
        &c.design_hash,
        &r.file.sha256,
    ] {
        if !valid_hash(h) {
            return Err("PUBLICATION_IDENTITY_HASH_INVALID".into());
        }
    }
    Ok(())
}
