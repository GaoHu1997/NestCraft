//! FEAT-020 explicit stage evidence; no Task/Attempt/worker/acceptance writes.
use super::{authority, delivery};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
const VERSION: &str = "evidence-only-v1";
const READINESS: &str = "manual:specification-readiness-v1";
const EXPECTED: &str = "AC可观察；范围与验证方法具体；适用设计场景和状态覆盖；无未决阻断";
const MAX_BYTES: u64 = 16 * 1024 * 1024;
fn digest(b: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(b))
}
fn canonical<T: Serialize>(v: &T) -> Result<Vec<u8>, String> {
    serde_json::to_vec(&serde_json::to_value(v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}
fn fingerprint<T: Serialize>(v: &T) -> Result<String, String> {
    Ok(digest(&canonical(v)?))
}
fn safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 160
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        && s != "."
        && s != ".."
}
fn fail<T>(s: &str) -> Result<T, String> {
    Err(s.into())
}
/// Constructor is restricted to the trusted main window; never exposed to AI.
pub(crate) struct TrustedEvidenceActor {
    actor: String,
}
impl TrustedEvidenceActor {
    pub(crate) fn from_window(w: &tauri::Window) -> Result<Self, String> {
        if w.label() != "main" {
            return fail("EVIDENCE_TRUSTED_MAIN_REQUIRED");
        }
        Ok(Self {
            actor: "trusted-main-user".into(),
        })
    }
    #[cfg(test)]
    fn test() -> Self {
        Self {
            actor: "isolated-main-user".into(),
        }
    }
}
/// Read capability comes from an actual app window; it cannot authorize writes.
pub(crate) struct TrustedEvidenceReader {
    can_operate: bool,
}
impl TrustedEvidenceReader {
    pub(crate) fn from_window(w: &tauri::Window) -> Result<Self, String> {
        if w.label().is_empty() {
            return fail("EVIDENCE_TRUSTED_WINDOW_REQUIRED");
        }
        Ok(Self {
            can_operate: w.label() == "main",
        })
    }
    #[cfg(test)]
    fn test(can_operate: bool) -> Self {
        Self { can_operate }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Stage {
    DesignGate,
    ArtifactDelivery,
    IntegratedReview,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PrepareRequest {
    pub project_id: String,
    pub task_id: String,
    pub package_id: String,
    pub expected_package_revision: i64,
    pub expected_manifest_hash: String,
    pub stage: Stage,
    pub expires_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TaskGuard {
    pub revision: i64,
    pub attempt_id: Option<String>,
    pub fence: i64,
    pub status: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SourceBytes {
    pub relative_uri: String,
    pub source_hash: String,
    pub byte_hash: String,
    pub bytes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SourceObligation {
    pub id: String,
    pub owner: String,
    pub kind: String,
    pub source_hash: String,
    pub item_hash: String,
    pub applicability: String,
    pub basis_ref: Option<String>,
    pub behavior_method_ref: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StageCheck {
    pub id: String,
    pub obligation_id: String,
    pub purpose: String,
    pub method_ref: String,
    pub expected_ref: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Subject {
    RequirementDesignSnapshot {
        snapshot_hash: String,
    },
    SealedArtifactCandidate {
        context: delivery::DeliveryContext,
        artifacts: delivery::ArtifactManifest,
        worker_receipt_hash: String,
        delivery_binding_hash: String,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EvidenceOnlyPlan {
    pub schema_version: String,
    pub kind: String,
    pub request: PrepareRequest,
    pub feature_id: String,
    pub package_hash: String,
    pub task_guard: TaskGuard,
    pub sources: Vec<SourceBytes>,
    pub source_obligation_manifest: Vec<SourceObligation>,
    pub checks: Vec<StageCheck>,
    pub subject: Subject,
    pub stage_definition_hash: String,
    pub method_manifest_hash: String,
    pub input_binding_hash: String,
    pub business_write: bool,
    pub business_artifacts: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PreparedPlan {
    pub plan_hash: String,
    pub evidence_binding_hash: String,
    pub immutable_plan: EvidenceOnlyPlan,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProofInput {
    pub stage_check_id: String,
    pub method_ref: String,
    pub outcome: String,
    pub summary: String,
    pub decision_ref: String,
    pub open_findings: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Proof {
    input: ProofInput,
    reviewer_ref: String,
    input_binding_hash: String,
    inspected_sources: Vec<SourceBytes>,
    delivery_evidence_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunView {
    pub run_id: String,
    pub state: String,
    pub revision: i64,
}
/// Original durable request identity, without current execution/acceptance claims.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestProjection {
    pub project_id: String,
    pub task_id: String,
    pub plan_hash: String,
    pub authorization_id: String,
    pub request_id: String,
    pub run: Option<RunView>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CheckAssessment {
    pub id: String,
    pub source_obligation_id: String,
    pub outcome: String,
    pub proof_id: Option<String>,
    pub original_evidence_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvidenceAssessment {
    pub run: RunView,
    pub stage_conclusion: String,
    pub blockers: Vec<String>,
    pub stage_checks: Vec<CheckAssessment>,
    pub source_ac_verification: Vec<CheckAssessment>,
    pub technical_delivery_status: String,
    pub story_acceptance_status: String,
    pub release_status: String,
    pub usage: Option<u64>,
}

pub(crate) fn ensure_schema(c: &Connection) -> Result<(), String> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS execution_evidence_only_plan(planHash TEXT PRIMARY KEY,projectId TEXT NOT NULL,taskId TEXT NOT NULL,packageId TEXT NOT NULL,packageRevision INTEGER NOT NULL,stage TEXT NOT NULL,inputBindingHash TEXT NOT NULL,payloadUri TEXT NOT NULL,payloadHash TEXT NOT NULL,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS execution_evidence_only_authorization(id TEXT PRIMARY KEY,projectId TEXT NOT NULL,planHash TEXT NOT NULL REFERENCES execution_evidence_only_plan(planHash),actorRef TEXT NOT NULL,decisionRef TEXT NOT NULL,exactScopeHash TEXT NOT NULL,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,revokedAt INTEGER);
 CREATE TABLE IF NOT EXISTS execution_evidence_only_run(id TEXT PRIMARY KEY,projectId TEXT NOT NULL,taskId TEXT NOT NULL,planHash TEXT NOT NULL REFERENCES execution_evidence_only_plan(planHash),authorizationId TEXT NOT NULL REFERENCES execution_evidence_only_authorization(id),requestId TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('started','passed','failed','blocked','unknown','cancelled','invalidated')),runRevision INTEGER NOT NULL,inputBindingHash TEXT NOT NULL,stageBindingHash TEXT NOT NULL,startedAt INTEGER NOT NULL,endedAt INTEGER,outputUri TEXT,outputHash TEXT,terminalReason TEXT,UNIQUE(projectId,taskId,requestId));
 CREATE TABLE IF NOT EXISTS execution_evidence_only_proof(id TEXT PRIMARY KEY,runId TEXT NOT NULL REFERENCES execution_evidence_only_run(id),stageCheckId TEXT NOT NULL,methodRef TEXT NOT NULL,outcome TEXT NOT NULL,payloadUri TEXT NOT NULL,payloadHash TEXT NOT NULL,createdAt INTEGER NOT NULL,UNIQUE(runId,stageCheckId,payloadHash));
 CREATE TABLE IF NOT EXISTS execution_evidence_only_event(id TEXT PRIMARY KEY,runId TEXT NOT NULL,kind TEXT NOT NULL,reason TEXT NOT NULL,createdAt INTEGER NOT NULL);").map_err(|e|e.to_string())
}
fn schema(c: &Connection) -> Result<(), String> {
    for name in [
        "execution_evidence_only_plan",
        "execution_evidence_only_authorization",
        "execution_evidence_only_run",
        "execution_evidence_only_proof",
        "execution_evidence_only_event",
    ] {
        let yes: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [name],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !yes {
            return fail("EVIDENCE_ONLY_SCHEMA_UNAVAILABLE");
        }
    }
    Ok(())
}
fn ordinary(m: &fs::Metadata) -> bool {
    if m.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}
fn relative(s: &str) -> Result<(), String> {
    if s.is_empty() || s.len() > 4096 || s.contains(['\\', ':', '\0']) || Path::new(s).is_absolute()
    {
        return fail("EVIDENCE_PATH_INVALID");
    }
    for x in Path::new(s).components() {
        if !matches!(x, Component::Normal(_)) {
            return fail("EVIDENCE_PATH_INVALID");
        }
    }
    for p in s.split('/') {
        let n = p.split('.').next().unwrap_or("").to_ascii_uppercase();
        if p.is_empty()
            || p.ends_with([' ', '.'])
            || matches!(n.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (n.len() == 4
                && (n.starts_with("COM") || n.starts_with("LPT"))
                && n.as_bytes()[3].is_ascii_digit())
        {
            return fail("EVIDENCE_PATH_INVALID");
        }
    }
    Ok(())
}
fn checked(root: &Path, rel: &str) -> Result<PathBuf, String> {
    relative(rel)?;
    let mut p = root.to_path_buf();
    if !ordinary(&fs::symlink_metadata(&p).map_err(|e| e.to_string())?) {
        return fail("EVIDENCE_LINK_OR_REPARSE");
    }
    for x in rel.split('/') {
        p.push(x);
        if !ordinary(&fs::symlink_metadata(&p).map_err(|e| e.to_string())?) {
            return fail("EVIDENCE_LINK_OR_REPARSE");
        }
    }
    Ok(p)
}
fn bytes(root: &Path, rel: &str) -> Result<Vec<u8>, String> {
    let p = checked(root, rel)?;
    let scope = crate::commands::fs::guard::RootedPath::new(
        root.to_str().ok_or("EVIDENCE_PATH_ENCODING")?,
        p.to_str().ok_or("EVIDENCE_PATH_ENCODING")?,
        false,
    )?;
    let file = scope.read()?;
    reject_hardlinks(&file)?;
    let identity = crate::commands::fs::guard::identity(&file)?;
    let m = file.metadata().map_err(|e| e.to_string())?;
    if !m.is_file() || m.len() > MAX_BYTES {
        return fail("EVIDENCE_RESOURCE_BUDGET_OR_TYPE");
    }
    let mut data = Vec::new();
    (&file)
        .take(MAX_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() as u64 > MAX_BYTES {
        return fail("EVIDENCE_RESOURCE_BUDGET_OR_TYPE");
    }
    scope.verify()?;
    let current = scope.read()?;
    reject_hardlinks(&current)?;
    if crate::commands::fs::guard::identity(&current)? != identity {
        return fail("EVIDENCE_FILE_IDENTITY_CHANGED");
    }
    Ok(data)
}
pub(crate) fn reject_hardlinks(file: &fs::File) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Info {
            attributes: u32,
            created: [u32; 2],
            accessed: [u32; 2],
            written: [u32; 2],
            volume: u32,
            size_hi: u32,
            size_lo: u32,
            links: u32,
            index_hi: u32,
            index_lo: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut Info) -> i32;
        }
        let mut info: Info = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return fail("EVIDENCE_FILE_IDENTITY_UNAVAILABLE");
        }
        if info.links != 1 {
            return fail("EVIDENCE_HARDLINK_ALIAS_DENIED");
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata().map_err(|e| e.to_string())?.nlink() != 1 {
            return fail("EVIDENCE_HARDLINK_ALIAS_DENIED");
        }
    }
    Ok(())
}
/// Root is host-selected application storage, never a request URI. Reject a store
/// inside the business root so evidence seals cannot become business artifacts.
pub(crate) struct EvidenceStore {
    root: PathBuf,
}
impl EvidenceStore {
    /// Opens an existing namespace without creating directories or changing it.
    pub(crate) fn open_read_only(root: &Path, business_root: &Path) -> Result<Self, String> {
        if !root.is_absolute() || !root.is_dir() {
            return fail("EVIDENCE_ONLY_STORE_UNAVAILABLE");
        }
        for parent in root.ancestors() {
            if !ordinary(&fs::symlink_metadata(parent).map_err(|e| e.to_string())?) {
                return fail("EVIDENCE_LINK_OR_REPARSE");
            }
        }
        let r = fs::canonicalize(root).map_err(|e| e.to_string())?;
        let b = fs::canonicalize(business_root).map_err(|e| e.to_string())?;
        if r.starts_with(&b) {
            return fail("EVIDENCE_STORE_MUST_BE_INDEPENDENT");
        }
        Ok(Self { root: r })
    }
    pub(crate) fn open(root: &Path, business_root: &Path) -> Result<Self, String> {
        if !root.is_absolute() {
            return fail("EVIDENCE_STORE_ABSOLUTE_HOST_PATH_REQUIRED");
        }
        let business = fs::canonicalize(business_root).map_err(|e| e.to_string())?;
        let mut ancestor = root;
        while !ancestor.exists() {
            ancestor = ancestor.parent().ok_or("EVIDENCE_STORE_INVALID")?;
        }
        if fs::canonicalize(ancestor)
            .map_err(|e| e.to_string())?
            .starts_with(&business)
        {
            return fail("EVIDENCE_STORE_MUST_BE_INDEPENDENT");
        }
        for parent in ancestor.ancestors() {
            if !ordinary(&fs::symlink_metadata(parent).map_err(|e| e.to_string())?) {
                return fail("EVIDENCE_LINK_OR_REPARSE");
            }
        }
        fs::create_dir_all(root).map_err(|e| e.to_string())?;
        let r = fs::canonicalize(root).map_err(|e| e.to_string())?;
        let b = fs::canonicalize(business_root).map_err(|e| e.to_string())?;
        if r.starts_with(&b) || !ordinary(&fs::symlink_metadata(root).map_err(|e| e.to_string())?) {
            return fail("EVIDENCE_STORE_MUST_BE_INDEPENDENT");
        }
        Ok(Self { root: r })
    }
    fn seal(&self, rel: &str, data: &[u8]) -> Result<String, String> {
        relative(rel)?;
        if data.len() as u64 > MAX_BYTES {
            return fail("EVIDENCE_RESOURCE_BUDGET_OR_TYPE");
        }
        let mut p = self.root.clone();
        let parts: Vec<_> = rel.split('/').collect();
        for part in &parts[..parts.len() - 1] {
            p.push(part);
            if !p.exists() {
                fs::create_dir(&p).map_err(|e| e.to_string())?;
            }
            if !ordinary(&fs::symlink_metadata(&p).map_err(|e| e.to_string())?) {
                return fail("EVIDENCE_LINK_OR_REPARSE");
            }
        }
        let target = self.root.join(rel);
        if target.exists() {
            if bytes(&self.root, rel)? == data {
                return Ok(digest(data));
            }
            return fail("EVIDENCE_IMMUTABLE_FILE_CONFLICT");
        }
        let target_scope = crate::commands::fs::guard::RootedPath::new(
            self.root.to_str().ok_or("EVIDENCE_PATH_ENCODING")?,
            target.to_str().ok_or("EVIDENCE_PATH_ENCODING")?,
            true,
        )?;
        let temp = p.join(format!(".{}.tmp", crate::models::new_id("seal")));
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|e| e.to_string())?;
        file.write_all(data)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        if fs::read(&temp).map_err(|e| e.to_string())? != data {
            return fail("EVIDENCE_SEAL_READBACK_FAILED");
        } // hard_link atomically refuses an existing destination; no overwrite rename race.
        drop(file);
        target_scope.verify()?;
        fs::hard_link(&temp, &target).map_err(|e| format!("EVIDENCE_SEAL_CONFLICT:{e}"))?;
        fs::remove_file(temp).map_err(|e| e.to_string())?;
        target_scope.verify()?;
        if bytes(&self.root, rel)? != data {
            return fail("EVIDENCE_SEALED_FILE_CHANGED");
        }
        Ok(digest(data))
    }
    fn read<T: for<'a> Deserialize<'a>>(&self, rel: &str, hash: &str) -> Result<T, String> {
        let b = bytes(&self.root, rel)?;
        if digest(&b) != hash {
            return fail("EVIDENCE_FILE_HASH_CHANGED");
        }
        serde_json::from_slice(&b).map_err(|_| "EVIDENCE_FILE_PAYLOAD_INVALID".into())
    }
}
fn guard(c: &Connection, project: &str, task: &str) -> Result<(String, TaskGuard), String> {
    let (story,feature,rev,attempt,fence,status,stop):(String,Option<String>,i64,Option<String>,i64,String,bool)=c.query_row("SELECT storyId,featureId,revision,currentAttemptId,fencingToken,status,stopPending<>0 FROM execution_task WHERE projectId=?1 AND id=?2",params![project,task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).map_err(|_|"EVIDENCE_TASK_NOT_IN_PROJECT")?;
    if feature.is_none()
        || stop
        || matches!(
            status.as_str(),
            "preparing" | "running" | "integrating" | "cancelled" | "failed"
        )
    {
        return fail("EVIDENCE_TASK_WRITER_OR_STOP_PENDING");
    }
    let active:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM execution_attempt WHERE projectId=?1 AND taskId=?2 AND status IN ('claimed','running'))",params![project,task],|r|r.get(0)).map_err(|e|e.to_string())?;
    if let Some(attempt_id) = &attempt {
        let ended: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_attempt WHERE projectId=?1 AND taskId=?2 AND id=?3 AND taskFence=?4 AND status='ended')",
            params![project,task,attempt_id,fence], |r|r.get(0)).map_err(|e|e.to_string())?;
        if !ended {
            return fail("EVIDENCE_CURRENT_ATTEMPT_NOT_ENDED");
        }
    }
    let unknown:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND (unknownSideEffects<>0 OR state IN ('launching','spawning','running','stop_requested','unknown')))",params![project,task],|r|r.get(0)).map_err(|e|e.to_string())?;
    if active || unknown {
        return fail("EVIDENCE_TASK_WRITER_OR_EFFECTS_UNKNOWN");
    }
    Ok((
        story,
        TaskGuard {
            revision: rev,
            attempt_id: attempt,
            fence,
            status,
        },
    ))
}
/// Pure preview: no schema creation, files, Task changes or new Attempt.
pub(crate) fn prepare_evidence_only_plan(
    c: &Connection,
    r: &PrepareRequest,
) -> Result<PreparedPlan, String> {
    if r.stage == Stage::IntegratedReview {
        return fail("INTEGRATED_BASELINE_UNAVAILABLE");
    }
    if !safe_id(&r.project_id)
        || !safe_id(&r.task_id)
        || !safe_id(&r.package_id)
        || r.expected_package_revision < 1
        || r.expires_at <= crate::models::now_ms()
    {
        return fail("EVIDENCE_REQUEST_INVALID_OR_EXPIRED");
    }
    let root = authority::project_root(c, &r.project_id)?;
    let (story, g) = guard(c, &r.project_id, &r.task_id)?;
    let (feature,state,package_hash):(String,String,String)=c.query_row("SELECT featureId,state,packageHash FROM execution_work_package WHERE projectId=?1 AND id=?2 AND revision=?3",params![r.project_id,r.package_id,r.expected_package_revision],|x|Ok((x.get(0)?,x.get(1)?,x.get(2)?))).map_err(|_|"EVIDENCE_PACKAGE_MISSING")?;
    if state != "confirmed" {
        return fail("EVIDENCE_PACKAGE_NOT_CONFIRMED");
    }
    let live =
        authority::validate_package(c, &r.project_id, &r.package_id, r.expected_package_revision)?;
    if live.manifest_hash != r.expected_manifest_hash {
        return fail("EVIDENCE_SOURCE_MANIFEST_CHANGED");
    }
    let member:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM execution_work_package_story WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 AND storyId=?4 AND disposition='execute')",params![r.project_id,r.package_id,r.expected_package_revision,story],|x|x.get(0)).map_err(|e|e.to_string())?;
    let task_feature: String = c
        .query_row(
            "SELECT featureId FROM execution_task WHERE projectId=?1 AND id=?2",
            params![r.project_id, r.task_id],
            |x| x.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !member || task_feature != feature {
        return fail("EVIDENCE_TASK_PACKAGE_SCOPE_MISMATCH");
    }
    let candidates: i64 = c.query_row(
        "SELECT COUNT(*) FROM (SELECT p.id,p.revision FROM execution_work_package p JOIN execution_obligation_mapping m ON m.projectId=p.projectId AND m.packageId=p.id AND m.packageRevision=p.revision WHERE p.projectId=?1 AND m.taskId=?2 AND p.state IN ('prepared','confirmed') GROUP BY p.id,p.revision)",
        params![r.project_id,r.task_id], |x|x.get(0)).map_err(|e|e.to_string())?;
    if candidates != 1 {
        return fail("EVIDENCE_TASK_PACKAGE_AMBIGUOUS_OR_UNMAPPED");
    }
    let mut sources = Vec::new();
    let mut paths = BTreeSet::new();
    let mut total = 0;
    for s in &live.frozen_sources {
        if !paths.insert(s.relative_uri.clone()) {
            return fail("EVIDENCE_DUPLICATE_SOURCE");
        }
        let b = bytes(&root, &s.relative_uri)?;
        total += b.len() as u64;
        if total > 64 * 1024 * 1024 {
            return fail("EVIDENCE_SOURCE_BUDGET");
        }
        sources.push(SourceBytes {
            relative_uri: s.relative_uri.clone(),
            source_hash: s.source_hash.clone(),
            byte_hash: digest(&b),
            bytes: b.len() as u64,
        });
    }
    sources.sort_by(|a, b| a.relative_uri.cmp(&b.relative_uri));
    let mut stmt=c.prepare("SELECT obligationId,ownerStoryId,kind,sourceHash,manifestItemHash,applicability,applicabilityBasisRef,methodRef FROM execution_obligation WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 ORDER BY obligationId").map_err(|e|e.to_string())?;
    let all = stmt
        .query_map(
            params![r.project_id, r.package_id, r.expected_package_revision],
            |x| {
                Ok(SourceObligation {
                    id: x.get(0)?,
                    owner: x.get(1)?,
                    kind: x.get(2)?,
                    source_hash: x.get(3)?,
                    item_hash: x.get(4)?,
                    applicability: x.get(5)?,
                    basis_ref: x.get(6)?,
                    behavior_method_ref: x.get(7)?,
                })
            },
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut checks = Vec::new();
    for o in all.iter().filter(|o| o.owner == story) {
        if o.applicability != "required" {
            return fail("EVIDENCE_EXECUTE_DENOMINATOR_DOWNGRADED");
        }
        let mapped: bool = c.query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_obligation_mapping WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 AND taskId=?4 AND obligationId=?5 AND length(validationItemId)>0 AND length(mappingHash)>0)",
            params![r.project_id,r.package_id,r.expected_package_revision,r.task_id,o.id], |x|x.get(0)).map_err(|e|e.to_string())?;
        if !mapped {
            return fail("EVIDENCE_OBLIGATION_NOT_MAPPED_TO_TASK");
        }
        let method = if r.stage == Stage::DesignGate {
            READINESS.into()
        } else {
            o.behavior_method_ref
                .clone()
                .filter(|m| {
                    m.split(':').next().is_some_and(|k| {
                        matches!(
                            k,
                            "command" | "manual" | "review" | "visual" | "dynamicVisual"
                        )
                    })
                })
                .ok_or("EVIDENCE_STAGE_SPEC_INCOMPLETE")?
        };
        checks.push(StageCheck {
            id: format!("stage:{}", o.id),
            obligation_id: o.id.clone(),
            purpose: if r.stage == Stage::DesignGate {
                "specificationReadiness".into()
            } else {
                "behaviorVerification".into()
            },
            method_ref: method,
            expected_ref: if r.stage == Stage::DesignGate {
                EXPECTED.into()
            } else {
                o.item_hash.clone()
            },
        });
    }
    if checks.is_empty() {
        return fail("EVIDENCE_STAGE_SPEC_INCOMPLETE");
    }
    if r.stage == Stage::ArtifactDelivery {
        checks.push(StageCheck {
            id: format!("stage:{}", delivery::FINAL_REVIEW),
            obligation_id: delivery::FINAL_REVIEW.into(),
            purpose: "behaviorVerification".into(),
            method_ref: "review:final-diff".into(),
            expected_ref: "当前完整封存差异及未跟踪产物均已审查；无开放差异".into(),
        });
    }
    let subject = if r.stage == Stage::DesignGate {
        Subject::RequirementDesignSnapshot {
            snapshot_hash: fingerprint(&sources)?,
        }
    } else {
        let (context, artifacts) =
            delivery::checked_evidence_candidate(c, &r.project_id, &r.task_id)?;
        if context.package_id != r.package_id
            || context.package_revision != r.expected_package_revision
        {
            return fail("EVIDENCE_CANDIDATE_WRONG_PACKAGE");
        }
        let text:String=c.query_row("SELECT artifactJson FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND attemptId=?3 AND taskFence=?4 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![r.project_id,r.task_id,context.attempt_id,context.task_fence],|x|x.get(0)).map_err(|e|e.to_string())?;
        Subject::SealedArtifactCandidate {
            delivery_binding_hash: delivery::binding_hash(&context, &artifacts)?,
            worker_receipt_hash: fingerprint(&(context.clone(), text))?,
            context,
            artifacts,
        }
    };
    let definition = fingerprint(&(VERSION, &r.stage, EXPECTED))?;
    let methods = fingerprint(&checks)?;
    let binding = fingerprint(&(
        VERSION,
        r,
        &feature,
        &package_hash,
        &g,
        &sources,
        &all,
        &subject,
        &definition,
        &methods,
        false,
        false,
    ))?;
    let p = EvidenceOnlyPlan {
        schema_version: VERSION.into(),
        kind: "evidenceOnly".into(),
        request: r.clone(),
        feature_id: feature,
        package_hash,
        task_guard: g,
        sources,
        source_obligation_manifest: all,
        checks,
        subject,
        stage_definition_hash: definition,
        method_manifest_hash: methods,
        input_binding_hash: binding,
        business_write: false,
        business_artifacts: false,
    };
    let ph = fingerprint(&p)?;
    let eh = fingerprint(&(
        "evidence-binding-v1",
        &ph,
        &p.input_binding_hash,
        &p.stage_definition_hash,
        &p.method_manifest_hash,
        false,
        false,
    ))?;
    Ok(PreparedPlan {
        plan_hash: ph,
        evidence_binding_hash: eh,
        immutable_plan: p,
    })
}
fn current(c: &Connection, p: &PreparedPlan) -> Result<(), String> {
    let live = prepare_evidence_only_plan(c, &p.immutable_plan.request)?;
    if canonical(&live)? != canonical(p)? {
        return fail("EVIDENCE_INPUT_TASK_METHOD_OR_SOURCE_CHANGED");
    }
    Ok(())
}
fn plan(
    c: &Connection,
    store: &EvidenceStore,
    project: &str,
    hash: &str,
) -> Result<PreparedPlan, String> {
    schema(c)?;
    let(uri,h):(String,String)=c.query_row("SELECT payloadUri,payloadHash FROM execution_evidence_only_plan WHERE projectId=?1 AND planHash=?2",params![project,hash],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"EVIDENCE_PLAN_NOT_IN_PROJECT")?;
    let p: PreparedPlan = store.read(&uri, &h)?;
    if p.plan_hash != hash
        || fingerprint(&p.immutable_plan)? != hash
        || p.immutable_plan.request.project_id != project
        || p.immutable_plan.kind != "evidenceOnly"
        || p.immutable_plan.business_write
        || p.immutable_plan.business_artifacts
    {
        return fail("EVIDENCE_PLAN_TAMPERED");
    }
    Ok(p)
}
/// Lightweight index-only scope checks, including for revoked/stale histories.
pub(crate) fn validate_evidence_plan_task(
    c: &Connection,
    project: &str,
    task: &str,
    hash: &str,
) -> Result<(), String> {
    schema(c)?;
    let found: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM execution_evidence_only_plan WHERE projectId=?1 AND taskId=?2 AND planHash=?3)", params![project, task, hash], |r| r.get(0)).map_err(|e| e.to_string())?;
    if found {
        Ok(())
    } else {
        fail("EVIDENCE_PLAN_NOT_IN_TASK")
    }
}
pub(crate) fn validate_evidence_run_task(
    c: &Connection,
    project: &str,
    task: &str,
    id: &str,
) -> Result<(), String> {
    schema(c)?;
    let found: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM execution_evidence_only_run r JOIN execution_evidence_only_plan p ON p.planHash=r.planHash WHERE r.projectId=?1 AND r.taskId=?2 AND r.id=?3 AND p.projectId=?1 AND p.taskId=?2)", params![project, task, id], |r| r.get(0)).map_err(|e| e.to_string())?;
    if found {
        Ok(())
    } else {
        fail("EVIDENCE_RUN_NOT_IN_TASK")
    }
}
pub(crate) fn validate_evidence_authorization_task(
    c: &Connection,
    project: &str,
    task: &str,
    hash: &str,
    id: &str,
) -> Result<(), String> {
    schema(c)?;
    let found: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM execution_evidence_only_authorization a JOIN execution_evidence_only_plan p ON p.planHash=a.planHash WHERE a.projectId=?1 AND p.projectId=?1 AND p.taskId=?2 AND a.planHash=?3 AND a.id=?4)", params![project, task, hash, id], |r| r.get(0)).map_err(|e| e.to_string())?;
    if found {
        Ok(())
    } else {
        fail("EVIDENCE_AUTHORIZATION_NOT_IN_TASK")
    }
}
/// Caller supplies preview inputs plus hashes, never an arbitrary plan payload.
pub(crate) fn confirm_evidence_only_plan(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    r: &PrepareRequest,
    expected_plan_hash: &str,
    expected_binding: &str,
    expected_fence: i64,
    decision: &str,
) -> Result<String, String> {
    schema(c)?;
    if !c.is_autocommit() {
        return fail("EVIDENCE_OUTER_TRANSACTION_FORBIDDEN");
    }
    if decision.trim().is_empty() || decision.len() > 4096 {
        return fail("EVIDENCE_DECISION_REQUIRED");
    }
    let p = prepare_evidence_only_plan(c, r)?;
    if p.plan_hash != expected_plan_hash
        || p.evidence_binding_hash != expected_binding
        || p.immutable_plan.task_guard.fence != expected_fence
    {
        return fail("EVIDENCE_PREVIEW_CAS_CHANGED");
    }
    let root = authority::project_root(c, &r.project_id)?;
    let name = p.plan_hash.trim_start_matches("sha256:");
    let prefix = format!("{}/{}/{}", r.project_id, r.task_id, name);
    for s in &p.immutable_plan.sources {
        let b = bytes(&root, &s.relative_uri)?;
        if digest(&b) != s.byte_hash {
            return fail("EVIDENCE_SOURCE_CHANGED_DURING_SEAL");
        }
        store.seal(&format!("{prefix}/sources/{}", s.relative_uri), &b)?;
    }
    let uri = format!("{prefix}/plan.json");
    let h = store.seal(&uri, &canonical(&p)?)?;
    let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
    current(&tx, &p)?;
    tx.execute("INSERT OR IGNORE INTO execution_evidence_only_plan VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![p.plan_hash,r.project_id,r.task_id,r.package_id,r.expected_package_revision,format!("{:?}",r.stage),p.immutable_plan.input_binding_hash,uri,h,crate::models::now_ms(),r.expires_at]).map_err(|e|e.to_string())?;
    let saved = plan(&tx, store, &r.project_id, &p.plan_hash)?;
    if canonical(&saved)? != canonical(&p)? {
        return fail("EVIDENCE_PLAN_IMMUTABLE_CONFLICT");
    }
    let id = crate::models::new_id("evidence-auth");
    tx.execute(
        "INSERT INTO execution_evidence_only_authorization VALUES(?1,?2,?3,?4,?5,?6,?7,?8,NULL)",
        params![
            id,
            r.project_id,
            p.plan_hash,
            actor.actor,
            decision,
            p.evidence_binding_hash,
            crate::models::now_ms(),
            r.expires_at
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}
fn authorization(c: &Connection, p: &PreparedPlan, id: &str) -> Result<(), String> {
    let ok:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM execution_evidence_only_authorization WHERE id=?1 AND projectId=?2 AND planHash=?3 AND exactScopeHash=?4 AND revokedAt IS NULL AND expiresAt>?5 AND length(actorRef)>0 AND length(decisionRef)>0)",params![id,p.immutable_plan.request.project_id,p.plan_hash,p.evidence_binding_hash,crate::models::now_ms()],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !ok {
        return fail("EVIDENCE_AUTHORIZATION_REVOKED_EXPIRED_OR_WRONG_SCOPE");
    }
    Ok(())
}
pub(crate) fn start_evidence_only_run(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    hash: &str,
    auth: &str,
    request: &str,
    expected_binding: &str,
) -> Result<RunView, String> {
    schema(c)?;
    let _ = &actor.actor;
    if !c.is_autocommit() || !safe_id(request) {
        return fail("EVIDENCE_REQUEST_OR_TRANSACTION_INVALID");
    }
    let p = plan(c, store, project, hash)?;
    if p.evidence_binding_hash != expected_binding {
        return fail("EVIDENCE_BINDING_CAS_CHANGED");
    }
    let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
    let old:Option<(String,String,i64,String,String)>=tx.query_row("SELECT id,state,runRevision,planHash,authorizationId FROM execution_evidence_only_run WHERE projectId=?1 AND taskId=?2 AND requestId=?3",params![project,p.immutable_plan.request.task_id,request],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|e|e.to_string())?;
    if let Some((id, state, revision, ph, ah)) = old {
        if ph != hash || ah != auth {
            return fail("EVIDENCE_REQUEST_IDENTITY_CONFLICT");
        }
        return Ok(RunView {
            run_id: id,
            state,
            revision,
        });
    }
    current(&tx, &p)?;
    authorization(&tx, &p, auth)?;
    let occupied:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM execution_evidence_only_run WHERE projectId=?1 AND taskId=?2 AND state IN ('started','unknown'))",params![project,p.immutable_plan.request.task_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if occupied {
        return fail("EVIDENCE_STARTED_OR_UNKNOWN_NO_REPLAY");
    }
    let id = crate::models::new_id("evidence-run");
    tx.execute("INSERT INTO execution_evidence_only_run(id,projectId,taskId,planHash,authorizationId,requestId,state,runRevision,inputBindingHash,stageBindingHash,startedAt) VALUES(?1,?2,?3,?4,?5,?6,'started',1,?7,?8,?9)",params![id,project,p.immutable_plan.request.task_id,hash,auth,request,p.immutable_plan.input_binding_hash,p.evidence_binding_hash,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(RunView {
        run_id: id,
        state: "started".into(),
        revision: 1,
    })
}
fn run_plan(
    c: &Connection,
    store: &EvidenceStore,
    project: &str,
    id: &str,
) -> Result<(PreparedPlan, RunView, String), String> {
    schema(c)?;
    let(ph,state,rev,auth):(String,String,i64,String)=c.query_row("SELECT planHash,state,runRevision,authorizationId FROM execution_evidence_only_run WHERE projectId=?1 AND id=?2",params![project,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|"EVIDENCE_RUN_NOT_IN_PROJECT")?;
    Ok((
        plan(c, store, project, &ph)?,
        RunView {
            run_id: id.into(),
            state,
            revision: rev,
        },
        auth,
    ))
}
fn checked_run(
    c: &Connection,
    store: &EvidenceStore,
    project: &str,
    id: &str,
    expected: i64,
) -> Result<(PreparedPlan, RunView), String> {
    let (p, v, a) = run_plan(c, store, project, id)?;
    if v.state != "started" || v.revision != expected {
        return fail("EVIDENCE_STALE_OR_TERMINAL_RUN");
    }
    current(c, &p)?;
    authorization(c, &p, &a)?;
    Ok((p, v))
}
fn verify_seals(store: &EvidenceStore, p: &PreparedPlan) -> Result<(), String> {
    let r = &p.immutable_plan.request;
    let prefix = format!(
        "{}/{}/{}/sources",
        r.project_id,
        r.task_id,
        p.plan_hash.trim_start_matches("sha256:")
    );
    for s in &p.immutable_plan.sources {
        let b = bytes(&store.root, &format!("{prefix}/{}", s.relative_uri))?;
        if digest(&b) != s.byte_hash || b.len() as u64 != s.bytes {
            return fail("EVIDENCE_FROZEN_SOURCE_TAMPERED");
        }
    }
    Ok(())
}
/// A reviewer reads the exact sealed source, never a caller-selected system URI.
pub(crate) fn read_frozen_evidence_source(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    plan_hash: &str,
    authorization_id: &str,
    relative_uri: &str,
    expected_byte_hash: &str,
) -> Result<Vec<u8>, String> {
    let _ = &actor.actor;
    let p = plan(c, store, project, plan_hash)?;
    current(c, &p)?;
    authorization(c, &p, authorization_id)?;
    let source = p
        .immutable_plan
        .sources
        .iter()
        .find(|s| s.relative_uri == relative_uri && s.byte_hash == expected_byte_hash)
        .ok_or("EVIDENCE_SOURCE_NOT_IN_PLAN")?;
    let path = format!(
        "{}/{}/{}/sources/{}",
        project,
        p.immutable_plan.request.task_id,
        plan_hash.trim_start_matches("sha256:"),
        source.relative_uri
    );
    let data = bytes(&store.root, &path)?;
    if digest(&data) != source.byte_hash || data.len() as u64 != source.bytes {
        return fail("EVIDENCE_FROZEN_SOURCE_TAMPERED");
    }
    Ok(data)
}
fn append_proof(
    c: &Connection,
    store: &EvidenceStore,
    project: &str,
    id: &str,
    expected: i64,
    proof: &Proof,
) -> Result<(String, i64), String> {
    if !c.is_autocommit() {
        return fail("EVIDENCE_OUTER_TRANSACTION_FORBIDDEN");
    }
    let (p, _) = checked_run(c, store, project, id, expected)?;
    verify_seals(store, &p)?;
    let check = p
        .immutable_plan
        .checks
        .iter()
        .find(|x| x.id == proof.input.stage_check_id)
        .ok_or("EVIDENCE_STAGE_CHECK_NOT_IN_PLAN")?;
    if check.method_ref != proof.input.method_ref
        || proof.input.input_invalid()
        || proof.input_binding_hash != p.immutable_plan.input_binding_hash
        || proof.inspected_sources != p.immutable_plan.sources
    {
        return fail("EVIDENCE_PROOF_METHOD_OR_INPUT_INVALID");
    }
    let b = canonical(proof)?;
    let h = digest(&b);
    let uri = format!(
        "{}/{}/{}/proofs/{}.json",
        project,
        p.immutable_plan.request.task_id,
        id,
        h.trim_start_matches("sha256:")
    );
    store.seal(&uri, &b)?;
    let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
    let (current, _) = checked_run(&tx, store, project, id, expected)?;
    if current.plan_hash != p.plan_hash {
        return fail("EVIDENCE_PLAN_CHANGED");
    }
    verify_seals(store, &p)?;
    let old:Option<String>=tx.query_row("SELECT id FROM execution_evidence_only_proof WHERE runId=?1 AND stageCheckId=?2 AND payloadHash=?3",params![id,check.id,h],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(pid) = old {
        return Ok((pid, expected));
    }
    let pid = crate::models::new_id("stage-proof");
    tx.execute(
        "INSERT INTO execution_evidence_only_proof VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            pid,
            id,
            check.id,
            check.method_ref,
            proof.input.outcome,
            uri,
            h,
            crate::models::now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;
    let changed=tx.execute("UPDATE execution_evidence_only_run SET runRevision=runRevision+1 WHERE id=?1 AND projectId=?2 AND runRevision=?3 AND state='started'",params![id,project,expected]).map_err(|e|e.to_string())?;
    if changed != 1 {
        return fail("EVIDENCE_STALE_RUN_CAS");
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok((pid, expected + 1))
}
impl ProofInput {
    fn input_invalid(&self) -> bool {
        !matches!(
            self.outcome.as_str(),
            "passed" | "failed" | "not-run" | "unknown"
        ) || self.summary.trim().is_empty()
            || self.summary.len() > 16384
            || self.decision_ref.trim().is_empty()
            || self.decision_ref.len() > 4096
            || self.open_findings.len() > 128
            || (self.outcome == "passed" && !self.open_findings.is_empty())
    }
}
/// A human readiness decision signs only a stage check, never behavior evidence.
pub(crate) fn append_evidence_proof(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    id: &str,
    expected: i64,
    input: &ProofInput,
) -> Result<(String, i64), String> {
    let (p, _) = checked_run(c, store, project, id, expected)?;
    if p.immutable_plan.request.stage != Stage::DesignGate || input.method_ref != READINESS {
        return fail("EVIDENCE_HUMAN_JSON_CANNOT_SIGN_BEHAVIOR_COMMAND_OR_VISUAL");
    }
    append_proof(
        c,
        store,
        project,
        id,
        expected,
        &Proof {
            input: input.clone(),
            reviewer_ref: actor.actor.clone(),
            input_binding_hash: p.immutable_plan.input_binding_hash.clone(),
            inspected_sources: p.immutable_plan.sources.clone(),
            delivery_evidence_ids: vec![],
        },
    )
}
/// Import a settled original delivery proof. This is not a command launch or a
/// user-supplied passed flag; the trusted verifier is rechecked on every query.
pub(crate) fn import_candidate_evidence(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    id: &str,
    expected: i64,
    check_id: &str,
) -> Result<(String, i64), String> {
    let (p, _) = checked_run(c, store, project, id, expected)?;
    let _ = &actor.actor;
    let check = p
        .immutable_plan
        .checks
        .iter()
        .find(|x| x.id == check_id)
        .ok_or("EVIDENCE_STAGE_CHECK_NOT_IN_PLAN")?;
    let Subject::SealedArtifactCandidate {
        context, artifacts, ..
    } = &p.immutable_plan.subject
    else {
        return fail("EVIDENCE_ARTIFACT_SUBJECT_REQUIRED");
    };
    let (outcome, ids) = delivery::checked_evidence_reference(
        c,
        context,
        artifacts,
        &check.obligation_id,
        &check.method_ref,
    )?;
    append_proof(
        c,
        store,
        project,
        id,
        expected,
        &Proof {
            input: ProofInput {
                stage_check_id: check.id.clone(),
                method_ref: check.method_ref.clone(),
                outcome,
                summary: "复核原交付服务的当前可信证据".into(),
                decision_ref: format!("original-delivery:{}", ids.join(",")),
                open_findings: vec![],
            },
            reviewer_ref: "trusted-delivery-verifier".into(),
            input_binding_hash: p.immutable_plan.input_binding_hash.clone(),
            inspected_sources: p.immutable_plan.sources.clone(),
            delivery_evidence_ids: ids,
        },
    )
}
fn assessment(
    c: &Connection,
    store: &EvidenceStore,
    project: &str,
    id: &str,
) -> Result<EvidenceAssessment, String> {
    let (p, v, auth) = run_plan(c, store, project, id)?;
    let mut blockers = Vec::new();
    if let Err(e) = current(c, &p)
        .and_then(|_| authorization(c, &p, &auth))
        .and_then(|_| verify_seals(store, &p))
    {
        blockers.push(e);
    }
    let mut checks = Vec::new();
    for check in &p.immutable_plan.checks {
        let mut stmt=c.prepare("SELECT id,payloadUri,payloadHash,methodRef,outcome FROM execution_evidence_only_proof WHERE runId=?1 AND stageCheckId=?2 ORDER BY createdAt,rowid").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![id, check.id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let mut outcome = "not-run".to_string();
        let mut proof_id = None;
        let mut original_evidence_ids = Vec::new();
        for (pid, uri, h, method, stored_outcome) in rows {
            let validated: Result<Proof, String> = (|| {
                let proof: Proof = store.read(&uri, &h)?;
                if proof.input.stage_check_id != check.id
                    || proof.input.method_ref != check.method_ref
                    || method != check.method_ref
                    || stored_outcome != proof.input.outcome
                    || proof.input_binding_hash != p.immutable_plan.input_binding_hash
                    || proof.inspected_sources != p.immutable_plan.sources
                    || proof.input.input_invalid()
                {
                    return fail("EVIDENCE_PROOF_TAMPERED");
                }
                match &p.immutable_plan.subject {
                    Subject::RequirementDesignSnapshot { .. } => {
                        if !(proof.reviewer_ref == "trusted-main-user"
                            || (cfg!(test) && proof.reviewer_ref == "isolated-main-user"))
                            || proof.input.method_ref != READINESS
                            || !proof.delivery_evidence_ids.is_empty()
                        {
                            return fail("EVIDENCE_REVIEWER_NOT_TRUSTED");
                        }
                    }
                    Subject::SealedArtifactCandidate {
                        context, artifacts, ..
                    } => {
                        let (out, ids) = delivery::checked_evidence_reference(
                            c,
                            context,
                            artifacts,
                            &check.obligation_id,
                            &check.method_ref,
                        )?;
                        if proof.reviewer_ref != "trusted-delivery-verifier"
                            || out != proof.input.outcome
                            || ids != proof.delivery_evidence_ids
                        {
                            return fail("EVIDENCE_ORIGINAL_VERIFIER_PROOF_CHANGED");
                        }
                    }
                }
                Ok(proof)
            })();
            match validated {
                Ok(proof) => {
                    if proof.input.outcome != "passed" {
                        blockers.push(format!(
                            "EVIDENCE_STAGE_CHECK_NOT_PASSED:{}:{}",
                            check.id, proof.input.outcome
                        ));
                    }
                    outcome = proof.input.outcome;
                    original_evidence_ids = proof.delivery_evidence_ids;
                    proof_id = Some(pid);
                }
                Err(e) => {
                    blockers.push(format!("{e}:{}", check.id));
                    outcome = "invalidated".into();
                    proof_id = Some(pid);
                }
            }
        }
        if proof_id.is_none() {
            blockers.push(format!("EVIDENCE_STAGE_CHECK_NOT_RUN:{}", check.id));
        }
        checks.push(CheckAssessment {
            id: check.id.clone(),
            source_obligation_id: check.obligation_id.clone(),
            outcome,
            proof_id,
            original_evidence_ids,
        });
    }
    let mut source_ac = Vec::new();
    for o in p
        .immutable_plan
        .source_obligation_manifest
        .iter()
        .filter(|o| {
            o.kind == "ac"
                && p.immutable_plan
                    .checks
                    .iter()
                    .any(|x| x.obligation_id == o.id)
        })
    {
        let status = if p.immutable_plan.request.stage == Stage::DesignGate {
            "not-run".into()
        } else {
            checks
                .iter()
                .find(|x| x.source_obligation_id == o.id)
                .map(|x| x.outcome.clone())
                .unwrap_or("not-run".into())
        };
        source_ac.push(CheckAssessment {
            id: o.id.clone(),
            source_obligation_id: o.id.clone(),
            outcome: status,
            proof_id: if p.immutable_plan.request.stage == Stage::DesignGate {
                None
            } else {
                checks
                    .iter()
                    .find(|x| x.source_obligation_id == o.id)
                    .and_then(|x| x.proof_id.clone())
            },
            original_evidence_ids: if p.immutable_plan.request.stage == Stage::DesignGate {
                vec![]
            } else {
                checks
                    .iter()
                    .find(|x| x.source_obligation_id == o.id)
                    .map(|x| x.original_evidence_ids.clone())
                    .unwrap_or_default()
            },
        });
    }
    let technical = if let Subject::SealedArtifactCandidate { .. } = &p.immutable_plan.subject {
        match delivery::query_task_delivery(c, project, &p.immutable_plan.request.task_id) {
            Ok(a) if a.technical_ready => "待验收",
            _ => "blocked",
        }
    } else {
        "not-assessed"
    };
    if matches!(
        v.state.as_str(),
        "unknown" | "cancelled" | "invalidated" | "blocked" | "failed"
    ) {
        blockers.push(format!("EVIDENCE_RUN_TERMINAL:{}", v.state));
    }
    if v.state == "passed" {
        let output:Option<(String,String)>=c.query_row("SELECT outputUri,outputHash FROM execution_evidence_only_run WHERE id=?1 AND projectId=?2",params![id,project],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
        if let Some((uri, h)) = output {
            let checked: Result<(), String> = (|| {
                let output: serde_json::Value = store.read(&uri, &h)?;
                if output["runId"] != id
                    || output["planHash"] != p.plan_hash
                    || output["inputBindingHash"] != p.immutable_plan.input_binding_hash
                    || output["stageBindingHash"] != p.evidence_binding_hash
                    || output["stageChecks"]
                        != serde_json::to_value(&checks).map_err(|e| e.to_string())?
                    || output["settledFromRevision"].as_i64() != Some(v.revision - 1)
                {
                    return fail("EVIDENCE_SETTLED_OUTPUT_BINDING_CHANGED");
                }
                Ok(())
            })();
            if let Err(e) = checked {
                blockers.push(e);
            }
        } else {
            blockers.push("EVIDENCE_SETTLED_OUTPUT_MISSING".into());
        }
    }
    blockers.sort();
    blockers.dedup();
    let conclusion = if blockers.is_empty() {
        if v.state == "passed" {
            "passed"
        } else {
            "ready-to-settle"
        }
    } else if v.state == "unknown" {
        "unknown"
    } else if v.state == "failed" {
        "failed"
    } else if v.state == "cancelled" {
        "cancelled"
    } else if v.state == "invalidated" {
        "invalidated"
    } else if v.state == "passed" {
        "invalidated"
    } else {
        "blocked"
    };
    Ok(EvidenceAssessment {
        run: v,
        stage_conclusion: conclusion.into(),
        blockers,
        stage_checks: checks,
        source_ac_verification: source_ac,
        technical_delivery_status: technical.into(),
        story_acceptance_status: "not-accepted".into(),
        release_status: "not-released".into(),
        usage: None,
    })
}
/// Read-only projection: no schema creation, report inserts or invalidation writes.
/// Reconcile only the exact original request. No store/source/guard reads are
/// needed: expired or withdrawn authority still identifies the durable fact,
/// but this view does not grant permission to continue the stage.
pub(crate) fn query_evidence_only_request(
    c: &Connection,
    reader: &TrustedEvidenceReader,
    project: &str,
    task: &str,
    plan_hash: &str,
    authorization_id: &str,
    request_id: &str,
) -> Result<RequestProjection, String> {
    let _ = reader.can_operate;
    schema(c)?;
    if !safe_id(project)
        || !safe_id(task)
        || !safe_id(authorization_id)
        || !safe_id(request_id)
        || plan_hash.is_empty()
        || plan_hash.len() > 160
    {
        return fail("EVIDENCE_REQUEST_IDENTITY_INVALID");
    }
    // All scope and request facts come from one SQLite read snapshot. A run
    // with the same task/key but another plan or authorization is a conflict,
    // not an absent request and never grounds for a replacement launch.
    let row = c.query_row(
        "SELECT r.id,r.state,r.runRevision,r.planHash,r.authorizationId \
         FROM execution_task t \
         JOIN execution_evidence_only_plan p ON p.projectId=t.projectId AND p.taskId=t.id \
         JOIN execution_evidence_only_authorization a ON a.projectId=p.projectId AND a.planHash=p.planHash \
         LEFT JOIN execution_evidence_only_run r ON r.projectId=t.projectId AND r.taskId=t.id AND r.requestId=?5 \
         WHERE t.projectId=?1 AND t.id=?2 AND p.planHash=?3 AND a.id=?4",
        params![project, task, plan_hash, authorization_id, request_id],
        |r| Ok((
            r.get::<_, Option<String>>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<i64>>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, Option<String>>(4)?,
        )),
    ).optional().map_err(|e| e.to_string())?
        .ok_or("EVIDENCE_REQUEST_SCOPE_MISMATCH")?;
    let run = if let Some(run_id) = row.0 {
        if row.3.as_deref() != Some(plan_hash) || row.4.as_deref() != Some(authorization_id) {
            return fail("EVIDENCE_REQUEST_IDENTITY_CONFLICT");
        }
        Some(RunView {
            run_id,
            state: row.1.ok_or("EVIDENCE_REQUEST_RECORD_INVALID")?,
            revision: row.2.ok_or("EVIDENCE_REQUEST_RECORD_INVALID")?,
        })
    } else {
        None
    };
    Ok(RequestProjection {
        project_id: project.into(),
        task_id: task.into(),
        plan_hash: plan_hash.into(),
        authorization_id: authorization_id.into(),
        request_id: request_id.into(),
        run,
    })
}

/// Read-only assessment of current inputs and sealed proof resources.
pub(crate) fn query_evidence_only_assessment(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    id: &str,
) -> Result<EvidenceAssessment, String> {
    let _ = &actor.actor;
    schema(c)?;
    assessment(c, store, project, id)
}
/// Plan-oriented current projection plus bounded history; no hidden migration.
pub(crate) fn query_evidence_only_plan(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    plan_hash: &str,
    include_history: bool,
) -> Result<serde_json::Value, String> {
    let _ = &actor.actor;
    plan_projection(c, store, project, plan_hash, include_history)
}
fn plan_projection(
    c: &Connection,
    store: &EvidenceStore,
    project: &str,
    plan_hash: &str,
    include_history: bool,
) -> Result<serde_json::Value, String> {
    let p = plan(c, store, project, plan_hash)?;
    let mut blockers = Vec::new();
    if let Err(error) = current(c, &p).and_then(|_| verify_seals(store, &p)) {
        blockers.push(error);
    }
    let mut stmt=c.prepare("SELECT id FROM execution_evidence_only_run WHERE projectId=?1 AND planHash=?2 ORDER BY startedAt DESC,rowid DESC LIMIT ?3").map_err(|e|e.to_string())?;
    let ids = stmt
        .query_map(
            params![project, plan_hash, if include_history { 100 } else { 1 }],
            |r| r.get::<_, String>(0),
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let runs = ids
        .iter()
        .map(|id| assessment(c, store, project, id))
        .collect::<Result<Vec<_>, _>>()?;
    let mut auth_stmt = c.prepare("SELECT id,actorRef,decisionRef,exactScopeHash,createdAt,expiresAt,revokedAt FROM execution_evidence_only_authorization WHERE projectId=?1 AND planHash=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 101").map_err(|e|e.to_string())?;
    let mut authorizations = auth_stmt.query_map(params![project,plan_hash], |r| {
        let scope: String = r.get(3)?;
        let expires: i64 = r.get(5)?;
        let revoked: Option<i64> = r.get(6)?;
        Ok(serde_json::json!({"id":r.get::<_,String>(0)?,"actorRef":r.get::<_,String>(1)?,"decisionRef":r.get::<_,String>(2)?,"exactScopeHash":scope,"createdAt":r.get::<_,i64>(4)?,"expiresAt":expires,"revokedAt":revoked,"current":revoked.is_none() && expires>crate::models::now_ms() && scope==p.evidence_binding_hash && blockers.is_empty()}))
    }).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let authorization_history_truncated = authorizations.len() > 100;
    authorizations.truncate(100);
    let mut importable_proofs = Vec::new();
    if let Subject::SealedArtifactCandidate {
        context, artifacts, ..
    } = &p.immutable_plan.subject
    {
        for check in &p.immutable_plan.checks {
            let candidate = if blockers.is_empty() {
                match delivery::checked_evidence_reference(
                    c,
                    context,
                    artifacts,
                    &check.obligation_id,
                    &check.method_ref,
                ) {
                    Ok((outcome, ids)) => {
                        serde_json::json!({"stageCheckId":check.id,"obligationId":check.obligation_id,"methodRef":check.method_ref,"available":true,"outcome":outcome,"originalEvidenceIds":ids,"diagnostics":[]})
                    }
                    Err(error) => {
                        serde_json::json!({"stageCheckId":check.id,"obligationId":check.obligation_id,"methodRef":check.method_ref,"available":false,"outcome":"not-run","originalEvidenceIds":[],"diagnostics":[error]})
                    }
                }
            } else {
                serde_json::json!({"stageCheckId":check.id,"obligationId":check.obligation_id,"methodRef":check.method_ref,"available":false,"outcome":"invalidated","originalEvidenceIds":[],"diagnostics":blockers})
            };
            importable_proofs.push(candidate);
        }
    }
    let total_runs: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM execution_evidence_only_run WHERE projectId=?1 AND planHash=?2",
            params![project, plan_hash],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(
        serde_json::json!({"plan":p,"currentInputs":blockers.is_empty(),"blockers":blockers,"runs":runs,"authorizations":authorizations,"importableProofs":importable_proofs,"historyTruncated":include_history && total_runs>100,"authorizationHistoryTruncated":authorization_history_truncated}),
    )
}
/// Bounded, read-only metadata projection. No schema/store creation or recovery.
/// Non-main windows have a separate read capability and never receive write rights.
pub(crate) fn query_evidence_only_task(
    c: &Connection,
    store: Option<&EvidenceStore>,
    reader: &TrustedEvidenceReader,
    project: &str,
    task: &str,
    include_history: bool,
) -> Result<serde_json::Value, String> {
    let (story, feature): (String, String) = c
        .query_row(
            "SELECT storyId,featureId FROM execution_task WHERE projectId=?1 AND id=?2",
            params![project, task],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "EVIDENCE_TASK_NOT_IN_PROJECT")?;
    let mut blockers = Vec::new();
    if let Err(error) = guard(c, project, task) {
        blockers.push(error);
    }
    let mut stmt = c.prepare("SELECT p.id,p.revision,p.featureId,p.sourceManifestHash,p.packageHash FROM execution_work_package p JOIN execution_work_package_story s ON s.projectId=p.projectId AND s.packageId=p.id AND s.packageRevision=p.revision WHERE p.projectId=?1 AND p.featureId=?2 AND s.storyId=?3 AND s.disposition='execute' AND p.state='confirmed' ORDER BY p.createdAt DESC,p.rowid DESC LIMIT 26").map_err(|e|e.to_string())?;
    let package_rows = stmt
        .query_map(params![project, feature, story], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let packages_truncated = package_rows.len() > 25;
    let packages = package_rows.iter().take(25).map(|(id,revision,feature_id,manifest,hash)| {
        let current = authority::validate_package(c,project,id,*revision).map(|live|live.manifest_hash==*manifest);
        let diagnostics = match &current { Ok(true)=>vec![],Ok(false)=>vec!["EVIDENCE_SOURCE_MANIFEST_CHANGED".to_string()],Err(error)=>vec![error.clone()] };
        serde_json::json!({"id":id,"revision":revision,"featureId":feature_id,"sourceManifestHash":manifest,"packageHash":hash,"state":"confirmed","current":current.unwrap_or(false),"blockers":diagnostics})
    }).collect::<Vec<_>>();
    let schema_available = schema(c).is_ok();
    let mut plans = Vec::new();
    let mut history_truncated = false;
    if schema_available {
        let mut stmt=c.prepare("SELECT planHash FROM execution_evidence_only_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT ?3").map_err(|e|e.to_string())?;
        let hashes = stmt
            .query_map(
                params![project, task, if include_history { 101 } else { 1 }],
                |r| r.get::<_, String>(0),
            )
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        history_truncated = include_history && hashes.len() > 100;
        for hash in hashes.iter().take(100) {
            let projection = store
                .ok_or_else(|| "EVIDENCE_ONLY_STORE_UNAVAILABLE".to_string())
                .and_then(|s| plan_projection(c, s, project, hash, include_history));
            plans.push(match projection { Ok(value)=>value,Err(error)=>serde_json::json!({"planHash":hash,"currentInputs":false,"blockers":[error],"runs":[],"authorizations":[],"importableProofs":[]}) });
        }
    } else {
        blockers.push("EVIDENCE_ONLY_SCHEMA_UNAVAILABLE".into());
    }
    Ok(
        serde_json::json!({"projectId":project,"taskId":task,"storyId":story,"featureId":feature,"packages":packages,"plans":plans,"canOperate":reader.can_operate,"schemaAvailable":schema_available,"blockers":blockers,"packagesTruncated":packages_truncated,"historyTruncated":history_truncated,"unsupportedStages":{"integratedReview":"INTEGRATED_BASELINE_UNAVAILABLE"}}),
    )
}
pub(crate) fn settle_evidence_only_run(
    c: &Connection,
    store: &EvidenceStore,
    actor: &TrustedEvidenceActor,
    project: &str,
    id: &str,
    expected: i64,
    expected_input: &str,
) -> Result<EvidenceAssessment, String> {
    let _ = &actor.actor;
    if !c.is_autocommit() {
        return fail("EVIDENCE_OUTER_TRANSACTION_FORBIDDEN");
    }
    let (p, _) = checked_run(c, store, project, id, expected)?;
    if p.immutable_plan.input_binding_hash != expected_input {
        return fail("EVIDENCE_INPUT_BINDING_CAS_CHANGED");
    }
    let a = assessment(c, store, project, id)?;
    let state = if a
        .stage_checks
        .iter()
        .any(|check| check.outcome == "unknown")
    {
        "unknown"
    } else if a.stage_checks.iter().any(|check| check.outcome == "failed") {
        "failed"
    } else if a.blockers.is_empty() {
        "passed"
    } else {
        "blocked"
    };
    let output = canonical(&serde_json::json!({
        "runId": id,
        "planHash": p.plan_hash,
        "inputBindingHash": p.immutable_plan.input_binding_hash,
        "stageBindingHash": p.evidence_binding_hash,
        "settledFromRevision": expected,
        "stageChecks": a.stage_checks,
        "assessment": a,
    }))?;
    let h = digest(&output);
    let uri = format!(
        "{}/{}/{}/outputs/{}.json",
        project,
        p.immutable_plan.request.task_id,
        id,
        h.trim_start_matches("sha256:")
    );
    store.seal(&uri, &output)?;
    let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
    checked_run(&tx, store, project, id, expected)?;
    let rechecked = assessment(&tx, store, project, id)?;
    if canonical(&rechecked)? != canonical(&a)? {
        return fail("EVIDENCE_CHANGED_DURING_SETTLEMENT");
    }
    let n=tx.execute("UPDATE execution_evidence_only_run SET state=?1,runRevision=runRevision+1,endedAt=?2,outputUri=?3,outputHash=?4,terminalReason=?5 WHERE id=?6 AND projectId=?7 AND state='started' AND runRevision=?8",params![state,crate::models::now_ms(),uri,h,a.blockers.join(";"),id,project,expected]).map_err(|e|e.to_string())?;
    if n != 1 {
        return fail("EVIDENCE_STALE_RUN_CAS");
    }
    tx.commit().map_err(|e| e.to_string())?;
    assessment(c, store, project, id)
}
pub(crate) fn revoke_evidence_only_authorization(
    c: &Connection,
    actor: &TrustedEvidenceActor,
    project: &str,
    auth: &str,
    expected_plan: &str,
    decision: &str,
) -> Result<(), String> {
    schema(c)?;
    if !c.is_autocommit() || decision.trim().is_empty() {
        return fail("EVIDENCE_REVOCATION_INVALID");
    }
    let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
    let existing: Option<Option<i64>> = tx.query_row("SELECT a.revokedAt FROM execution_evidence_only_authorization a JOIN execution_evidence_only_plan p ON p.planHash=a.planHash WHERE a.id=?1 AND a.projectId=?2 AND a.planHash=?3 AND p.projectId=?2", params![auth,project,expected_plan], |r| r.get(0)).optional().map_err(|e|e.to_string())?;
    match existing {
        Some(Some(_)) => return Ok(()),
        Some(None) => {}
        None => return fail("EVIDENCE_AUTHORIZATION_STALE"),
    }
    let n=tx.execute("UPDATE execution_evidence_only_authorization SET revokedAt=?1 WHERE id=?2 AND projectId=?3 AND planHash=?4 AND revokedAt IS NULL",params![crate::models::now_ms(),auth,project,expected_plan]).map_err(|e|e.to_string())?;
    if n != 1 {
        return fail("EVIDENCE_AUTHORIZATION_STALE");
    }
    let reason = format!("{}:{decision}", actor.actor);
    let run_ids = {
        let mut stmt=tx.prepare("SELECT id FROM execution_evidence_only_run WHERE authorizationId=?1 AND projectId=?2").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![auth, project], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for run_id in run_ids {
        tx.execute(
            "INSERT INTO execution_evidence_only_event VALUES(?1,?2,'revoked',?3,?4)",
            params![
                crate::models::new_id("evidence-event"),
                run_id,
                reason,
                crate::models::now_ms()
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute("UPDATE execution_evidence_only_run SET state='cancelled',runRevision=runRevision+1,endedAt=?1,terminalReason='EVIDENCE_AUTHORIZATION_REVOKED' WHERE authorizationId=?2 AND projectId=?3 AND state='started'",params![crate::models::now_ms(),auth,project]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
/// Must be called by the owning startup supervisor, never a query. Since this
/// module starts no process, interrupted host decisions are conservatively unknown.
pub(crate) fn recover_interrupted_evidence(c: &Connection) -> Result<usize, String> {
    schema(c)?;
    if !c.is_autocommit() {
        return fail("EVIDENCE_OUTER_TRANSACTION_FORBIDDEN");
    }
    c.execute("UPDATE execution_evidence_only_run SET state='unknown',runRevision=runRevision+1,endedAt=?1,terminalReason='EVIDENCE_HOST_RESTART_REQUIRES_RECONCILIATION' WHERE state='started'",[crate::models::now_ms()]).map_err(|e|e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        c: Connection,
        root: PathBuf,
        store: EvidenceStore,
        r: PrepareRequest,
        actor: TrustedEvidenceActor,
        base: PathBuf,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    fn fixture() -> Fixture {
        let (c, root, mut input) = super::super::authority::tests::fixture();
        for obligation in &mut input.obligations {
            obligation.method_ref = Some("manual:fixture-v1".into());
        }
        input.package_hash = authority::package_hash(&input).unwrap();
        let pkg = super::super::create_package(&c, &input).unwrap();
        let batch = super::super::create_batch(
            &c,
            &super::super::CreateBatchInput {
                project_id: "p".into(),
                scope_kind: "story".into(),
                story_ids: vec!["STORY-001".into()],
                feature_id: Some("FEAT-001".into()),
                baseline_hash: "fixture-base".into(),
                idempotency_key: "fixture".into(),
                request_digest: "fixture".into(),
                dependencies: vec![],
            },
        )
        .unwrap();
        let task = batch.tasks[0].id.clone();
        for o in &input.obligations {
            super::super::map_obligation(
                &c,
                &super::super::MapObligationInput {
                    project_id: "p".into(),
                    package_id: pkg.id.clone(),
                    package_revision: pkg.revision,
                    obligation_id: o.obligation_id.clone(),
                    task_id: task.clone(),
                    validation_item_id: "fixture".into(),
                },
            )
            .unwrap();
        }
        super::super::confirm_package(&c, "p", &pkg.id, pkg.revision).unwrap();
        ensure_schema(&c).unwrap();
        let base = std::env::temp_dir().join(crate::models::new_id("evidence-only-fixture"));
        let store = EvidenceStore::open(&base, &root).unwrap();
        Fixture {
            c,
            root,
            store,
            r: PrepareRequest {
                project_id: "p".into(),
                task_id: task,
                package_id: pkg.id,
                expected_package_revision: pkg.revision,
                expected_manifest_hash: input.source_manifest_hash,
                stage: Stage::DesignGate,
                expires_at: crate::models::now_ms() + 600_000,
            },
            actor: TrustedEvidenceActor::test(),
            base,
        }
    }
    fn confirmed(f: &Fixture) -> (PreparedPlan, String) {
        let p = prepare_evidence_only_plan(&f.c, &f.r).unwrap();
        let a = confirm_evidence_only_plan(
            &f.c,
            &f.store,
            &f.actor,
            &f.r,
            &p.plan_hash,
            &p.evidence_binding_hash,
            p.immutable_plan.task_guard.fence,
            "human confirmed exact readiness scope",
        )
        .unwrap();
        (p, a)
    }
    fn started(f: &Fixture) -> (PreparedPlan, String, RunView) {
        let (p, a) = confirmed(f);
        let v = start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &a,
            "request-1",
            &p.evidence_binding_hash,
        )
        .unwrap();
        (p, a, v)
    }
    fn proof(check: &StageCheck) -> ProofInput {
        ProofInput {
            stage_check_id: check.id.clone(),
            method_ref: check.method_ref.clone(),
            outcome: "passed".into(),
            summary:
                "Inspected observable AC, concrete scope/method, design coverage and no blockers"
                    .into(),
            decision_ref: "human-decision-1".into(),
            open_findings: vec![],
        }
    }
    fn all_proofs(f: &Fixture, p: &PreparedPlan, v: &mut RunView) {
        for check in &p.immutable_plan.checks {
            v.revision = append_evidence_proof(
                &f.c,
                &f.store,
                &f.actor,
                "p",
                &v.run_id,
                v.revision,
                &proof(check),
            )
            .unwrap()
            .1;
        }
    }
    fn request_lookup(
        f: &Fixture,
        p: &PreparedPlan,
        auth: &str,
        request: &str,
    ) -> Result<RequestProjection, String> {
        query_evidence_only_request(
            &f.c,
            &TrustedEvidenceReader::test(false),
            "p",
            &f.r.task_id,
            &p.plan_hash,
            auth,
            request,
        )
    }
    #[test]
    fn request_recovery_exact_key_is_read_only_and_non_main_metadata() {
        let f = fixture();
        let (p, auth, original) = started(&f);
        f.c.execute_batch("PRAGMA query_only=ON").unwrap();
        let before = f.c.total_changes();
        let result = request_lookup(&f, &p, &auth, "request-1").unwrap();
        assert_eq!(result.project_id, "p");
        assert_eq!(result.task_id, f.r.task_id);
        assert_eq!(result.plan_hash, p.plan_hash);
        assert_eq!(result.authorization_id, auth);
        assert_eq!(result.request_id, "request-1");
        let run = result.run.unwrap();
        assert_eq!(run.run_id, original.run_id);
        assert_eq!(run.state, "started");
        assert_eq!(run.revision, original.revision);
        assert_eq!(f.c.total_changes(), before);
        let serialized =
            serde_json::to_value(request_lookup(&f, &p, &auth, "request-1").unwrap()).unwrap();
        assert_eq!(serialized.as_object().unwrap().len(), 6);
        assert!(serialized.get("payloadUri").is_none());
        assert!(serialized.get("sources").is_none());
        assert!(f
            .c
            .execute("UPDATE execution_evidence_only_run SET state='passed'", [])
            .is_err());
    }
    #[test]
    fn request_recovery_missing_key_is_null_without_launch_or_store_write() {
        let f = fixture();
        let (p, auth) = confirmed(&f);
        let before = f.c.total_changes();
        let paths = fs::read_dir(&f.base).unwrap().count();
        f.c.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(request_lookup(&f, &p, &auth, "never-started")
            .unwrap()
            .run
            .is_none());
        assert_eq!(f.c.total_changes(), before);
        assert_eq!(fs::read_dir(&f.base).unwrap().count(), paths);
        assert_eq!(
            f.c.query_row(
                "SELECT COUNT(*) FROM execution_evidence_only_run",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
    #[test]
    fn request_recovery_rejects_scope_and_existing_identity_conflict() {
        let f = fixture();
        let (p, auth, _) = started(&f);
        let reader = TrustedEvidenceReader::test(false);
        for (project, task, plan_hash, original_auth) in [
            (
                "foreign",
                f.r.task_id.as_str(),
                p.plan_hash.as_str(),
                auth.as_str(),
            ),
            ("p", "foreign-task", p.plan_hash.as_str(), auth.as_str()),
            ("p", f.r.task_id.as_str(), "foreign-plan", auth.as_str()),
            (
                "p",
                f.r.task_id.as_str(),
                p.plan_hash.as_str(),
                "foreign-auth",
            ),
        ] {
            assert_eq!(
                query_evidence_only_request(
                    &f.c,
                    &reader,
                    project,
                    task,
                    plan_hash,
                    original_auth,
                    "request-1"
                )
                .unwrap_err(),
                "EVIDENCE_REQUEST_SCOPE_MISMATCH"
            );
        }
        let mut second_request = f.r.clone();
        second_request.expires_at += 60_000;
        let second_plan = prepare_evidence_only_plan(&f.c, &second_request).unwrap();
        let second_auth = confirm_evidence_only_plan(
            &f.c,
            &f.store,
            &f.actor,
            &second_request,
            &second_plan.plan_hash,
            &second_plan.evidence_binding_hash,
            second_plan.immutable_plan.task_guard.fence,
            "second independent scope",
        )
        .unwrap();
        assert_eq!(
            request_lookup(&f, &second_plan, &second_auth, "request-1").unwrap_err(),
            "EVIDENCE_REQUEST_IDENTITY_CONFLICT"
        );
        f.c.execute("INSERT INTO execution_evidence_only_authorization SELECT 'other-auth',projectId,planHash,actorRef,decisionRef,exactScopeHash,createdAt,expiresAt,revokedAt FROM execution_evidence_only_authorization WHERE id=?1",[&auth]).unwrap();
        assert_eq!(
            request_lookup(&f, &p, "other-auth", "request-1").unwrap_err(),
            "EVIDENCE_REQUEST_IDENTITY_CONFLICT"
        );
        assert_eq!(
            f.c.query_row(
                "SELECT COUNT(*) FROM execution_evidence_only_run",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }
    #[test]
    fn request_recovery_stale_sources_and_missing_payload_keep_original_receipt() {
        let f = fixture();
        let (p, auth, run) = started(&f);
        fs::write(f.root.join("docs/LLD/fixture.md"), "source drift").unwrap();
        f.c.execute("UPDATE execution_task SET fencingToken=fencingToken+1", [])
            .unwrap();
        let uri: String =
            f.c.query_row(
                "SELECT payloadUri FROM execution_evidence_only_plan WHERE planHash=?1",
                [&p.plan_hash],
                |r| r.get(0),
            )
            .unwrap();
        fs::remove_file(f.base.join(uri)).unwrap();
        assert!(
            query_evidence_only_plan(&f.c, &f.store, &f.actor, "p", &p.plan_hash, false).is_err()
        );
        let before = f.c.total_changes();
        let result = request_lookup(&f, &p, &auth, "request-1")
            .unwrap()
            .run
            .unwrap();
        assert_eq!(result.run_id, run.run_id);
        assert_eq!(result.state, "started");
        assert_eq!(f.c.total_changes(), before);
    }
    #[test]
    fn request_recovery_expired_or_revoked_authorization_is_history_only() {
        for invalidate in ["expire", "revoke"] {
            let f = fixture();
            let (p, auth, run) = started(&f);
            if invalidate == "expire" {
                f.c.execute(
                    "UPDATE execution_evidence_only_authorization SET expiresAt=1 WHERE id=?1",
                    [&auth],
                )
                .unwrap();
            } else {
                revoke_evidence_only_authorization(
                    &f.c,
                    &f.actor,
                    "p",
                    &auth,
                    &p.plan_hash,
                    "withdraw independent scope",
                )
                .unwrap();
            }
            let before = f.c.total_changes();
            let result = request_lookup(&f, &p, &auth, "request-1")
                .unwrap()
                .run
                .unwrap();
            assert_eq!(result.run_id, run.run_id);
            assert_eq!(
                result.state,
                if invalidate == "revoke" {
                    "cancelled"
                } else {
                    "started"
                }
            );
            assert_eq!(f.c.total_changes(), before);
            assert!(read_frozen_evidence_source(
                &f.c,
                &f.store,
                &f.actor,
                "p",
                &p.plan_hash,
                &auth,
                &p.immutable_plan.sources[0].relative_uri,
                &p.immutable_plan.sources[0].byte_hash
            )
            .is_err());
        }
    }
    #[test]
    fn request_recovery_unknown_never_recovers_or_replays() {
        let f = fixture();
        let (p, auth, run) = started(&f);
        recover_interrupted_evidence(&f.c).unwrap();
        let before = f.c.total_changes();
        for _ in 0..2 {
            let result = request_lookup(&f, &p, &auth, "request-1")
                .unwrap()
                .run
                .unwrap();
            assert_eq!(result.run_id, run.run_id);
            assert_eq!(result.state, "unknown");
            assert_eq!(result.revision, run.revision + 1);
        }
        assert_eq!(f.c.total_changes(), before);
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &auth,
            "new-key",
            &p.evidence_binding_hash
        )
        .is_err());
    }
    #[test]
    fn request_recovery_old_schema_and_invalid_keys_fail_closed() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA query_only=ON").unwrap();
        assert_eq!(
            query_evidence_only_request(
                &c,
                &TrustedEvidenceReader::test(false),
                "p",
                "t",
                "plan",
                "a",
                "r"
            )
            .unwrap_err(),
            "EVIDENCE_ONLY_SCHEMA_UNAVAILABLE"
        );
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        let f = fixture();
        let (p, auth) = confirmed(&f);
        for key in ["", "../alias", "foreign:key"] {
            assert_eq!(
                request_lookup(&f, &p, &auth, key).unwrap_err(),
                "EVIDENCE_REQUEST_IDENTITY_INVALID"
            );
        }
    }
    #[test]
    fn eoc01_preview_is_read_only_and_snapshots_are_exact() {
        let f = fixture();
        let before = f.c.total_changes();
        let p = prepare_evidence_only_plan(&f.c, &f.r).unwrap();
        assert_eq!(f.c.total_changes(), before);
        assert_eq!(fs::read_dir(&f.base).unwrap().count(), 0);
        assert_eq!(
            p.immutable_plan.source_obligation_manifest.len(),
            f.c.query_row("SELECT COUNT(*) FROM execution_obligation", [], |r| r
                .get::<_, usize>(0))
                .unwrap()
        );
        let (_, a) = confirmed(&f);
        assert!(!a.is_empty());
        verify_seals(&f.store, &p).unwrap();
        for s in &p.immutable_plan.sources {
            assert_eq!(
                digest(&bytes(&f.root, &s.relative_uri).unwrap()),
                s.byte_hash
            );
            let sealed = read_frozen_evidence_source(
                &f.c,
                &f.store,
                &f.actor,
                "p",
                &p.plan_hash,
                &a,
                &s.relative_uri,
                &s.byte_hash,
            )
            .unwrap();
            assert_eq!(digest(&sealed), s.byte_hash);
        }
        assert!(read_frozen_evidence_source(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &a,
            "../arbitrary",
            "fake"
        )
        .is_err());
    }
    #[test]
    fn eoc02_stage_pass_does_not_sign_behavior_or_task() {
        let f = fixture();
        let (p, _, mut v) = started(&f);
        all_proofs(&f, &p, &mut v);
        let a = settle_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision,
            &p.immutable_plan.input_binding_hash,
        )
        .unwrap();
        assert_eq!(a.stage_conclusion, "passed");
        assert!(a
            .source_ac_verification
            .iter()
            .all(|a| a.outcome == "not-run"));
        assert_eq!(a.technical_delivery_status, "not-assessed");
        assert_eq!(a.story_acceptance_status, "not-accepted");
        assert_eq!(a.release_status, "not-released");
        assert!(a.usage.is_none());
        assert_eq!(
            f.c.query_row(
                "SELECT status FROM execution_task WHERE id=?1",
                [&f.r.task_id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "queued"
        );
        assert_eq!(
            f.c.query_row("SELECT COUNT(*) FROM execution_worker_receipt", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }
    #[test]
    fn eoc05_request_and_proof_idempotency_and_read_only_query() {
        let f = fixture();
        let (p, a, mut v) = started(&f);
        let twice = start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &a,
            "request-1",
            &p.evidence_binding_hash,
        )
        .unwrap();
        assert_eq!(twice.run_id, v.run_id);
        let input = proof(&p.immutable_plan.checks[0]);
        let (id, revision) =
            append_evidence_proof(&f.c, &f.store, &f.actor, "p", &v.run_id, v.revision, &input)
                .unwrap();
        v.revision = revision;
        let (again, revision2) =
            append_evidence_proof(&f.c, &f.store, &f.actor, "p", &v.run_id, v.revision, &input)
                .unwrap();
        assert_eq!(id, again);
        assert_eq!(revision, revision2);
        let before = f.c.total_changes();
        query_evidence_only_assessment(&f.c, &f.store, &f.actor, "p", &v.run_id).unwrap();
        let history =
            query_evidence_only_plan(&f.c, &f.store, &f.actor, "p", &p.plan_hash, true).unwrap();
        assert_eq!(history["runs"].as_array().unwrap().len(), 1);
        assert_eq!(before, f.c.total_changes());
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &a,
            "other-request",
            &p.evidence_binding_hash
        )
        .unwrap_err()
        .contains("NO_REPLAY"));
    }
    #[test]
    fn eoc06_source_change_invalidates_preserving_history() {
        let f = fixture();
        let (p, _, mut v) = started(&f);
        all_proofs(&f, &p, &mut v);
        settle_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision,
            &p.immutable_plan.input_binding_hash,
        )
        .unwrap();
        fs::write(f.root.join("docs/LLD/fixture.md"), "changed source").unwrap();
        let a = query_evidence_only_assessment(&f.c, &f.store, &f.actor, "p", &v.run_id).unwrap();
        assert_eq!(a.stage_conclusion, "invalidated");
        assert!(!a.blockers.is_empty());
        assert_eq!(a.run.state, "passed");
    }
    #[test]
    fn eoc_n01_n05_schema_and_subject_are_explicit() {
        let f = fixture();
        let p = prepare_evidence_only_plan(&f.c, &f.r).unwrap();
        let mut value = serde_json::to_value(&p.immutable_plan).unwrap();
        value["subject"]["consumedBaseline"] = serde_json::json!("fake");
        assert!(serde_json::from_value::<EvidenceOnlyPlan>(value).is_err());
        let mut r = f.r.clone();
        r.stage = Stage::IntegratedReview;
        assert_eq!(
            prepare_evidence_only_plan(&f.c, &r).unwrap_err(),
            "INTEGRATED_BASELINE_UNAVAILABLE"
        );
        assert!(matches!(
            p.immutable_plan.subject,
            Subject::RequirementDesignSnapshot { .. }
        ));
    }
    #[test]
    fn eoc_n02_n03_omission_and_downgrade_rejected() {
        let f = fixture();
        f.c.execute("DELETE FROM execution_obligation WHERE rowid=(SELECT MIN(rowid) FROM execution_obligation)",[]).unwrap();
        assert!(prepare_evidence_only_plan(&f.c, &f.r).is_err());
        let g = fixture();
        g.c.execute(
            "UPDATE execution_obligation SET applicability='optional'",
            [],
        )
        .unwrap();
        assert!(prepare_evidence_only_plan(&g.c, &g.r).is_err());
    }
    #[test]
    fn eoc_n04_revoked_expired_and_implementation_auth_cannot_start() {
        let f = fixture();
        let (p, a) = confirmed(&f);
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            "implementation-auth",
            "r-1",
            &p.evidence_binding_hash
        )
        .is_err());
        revoke_evidence_only_authorization(&f.c, &f.actor, "p", &a, &p.plan_hash, "revoked")
            .unwrap();
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &a,
            "r-1",
            &p.evidence_binding_hash
        )
        .is_err());
        let g = fixture();
        let (p, a) = confirmed(&g);
        g.c.execute(
            "UPDATE execution_evidence_only_authorization SET expiresAt=1",
            [],
        )
        .unwrap();
        assert!(start_evidence_only_run(
            &g.c,
            &g.store,
            &g.actor,
            "p",
            &p.plan_hash,
            &a,
            "r-1",
            &p.evidence_binding_hash
        )
        .is_err());
    }
    #[test]
    fn eoc_read01_current_source_requires_live_original_authorization_and_inputs() {
        for invalidation in ["revoke", "expire", "source", "fence", "project"] {
            let f = fixture();
            let (p, a) = confirmed(&f);
            let source = &p.immutable_plan.sources[0];
            assert!(read_frozen_evidence_source(
                &f.c,
                &f.store,
                &f.actor,
                "p",
                &p.plan_hash,
                &a,
                &source.relative_uri,
                &source.byte_hash
            )
            .is_ok());
            match invalidation {
                "revoke" => revoke_evidence_only_authorization(
                    &f.c,
                    &f.actor,
                    "p",
                    &a,
                    &p.plan_hash,
                    "withdraw stage access",
                )
                .unwrap(),
                "expire" => {
                    f.c.execute(
                        "UPDATE execution_evidence_only_authorization SET expiresAt=1",
                        [],
                    )
                    .unwrap();
                }
                "source" => fs::write(
                    f.root.join("docs/LLD/fixture.md"),
                    "changed authoritative design",
                )
                .unwrap(),
                "fence" => {
                    f.c.execute("UPDATE execution_task SET fencingToken=fencingToken+1", [])
                        .unwrap();
                }
                _ => {}
            }
            let project = if invalidation == "project" {
                "foreign"
            } else {
                "p"
            };
            assert!(
                read_frozen_evidence_source(
                    &f.c,
                    &f.store,
                    &f.actor,
                    project,
                    &p.plan_hash,
                    &a,
                    &source.relative_uri,
                    &source.byte_hash
                )
                .is_err(),
                "{invalidation}"
            );
        }
    }
    #[test]
    fn eoc_n06_candidate_needs_real_worker_and_no_active_writer() {
        let f = fixture();
        let mut r = f.r.clone();
        r.stage = Stage::ArtifactDelivery;
        assert!(prepare_evidence_only_plan(&f.c, &r)
            .unwrap_err()
            .contains("SNAPSHOT_MISSING"));
        f.c.execute("UPDATE execution_task SET status='running'", [])
            .unwrap();
        assert!(prepare_evidence_only_plan(&f.c, &f.r)
            .unwrap_err()
            .contains("WRITER"));
    }
    #[test]
    fn eoc_n08_n09_user_json_never_signs_command_or_visual() {
        let f = fixture();
        let (p, _, v) = started(&f);
        for method in ["command:sha256:fake", "visual:fake", "dynamicVisual:fake"] {
            let mut x = proof(&p.immutable_plan.checks[0]);
            x.method_ref = method.into();
            assert!(append_evidence_proof(
                &f.c, &f.store, &f.actor, "p", &v.run_id, v.revision, &x
            )
            .unwrap_err()
            .contains("CANNOT_SIGN"));
        }
        let mut x = proof(&p.immutable_plan.checks[0]);
        x.open_findings.push("missing visual judgment".into());
        assert!(
            append_evidence_proof(&f.c, &f.store, &f.actor, "p", &v.run_id, v.revision, &x)
                .is_err()
        );
    }
    #[test]
    fn eoc_n10_restart_unknown_cannot_replay_or_late_settle() {
        let f = fixture();
        let (p, a, v) = started(&f);
        assert_eq!(recover_interrupted_evidence(&f.c).unwrap(), 1);
        assert!(append_evidence_proof(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision,
            &proof(&p.immutable_plan.checks[0])
        )
        .is_err());
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &a,
            "different-request",
            &p.evidence_binding_hash
        )
        .unwrap_err()
        .contains("NO_REPLAY"));
        let q = query_evidence_only_assessment(&f.c, &f.store, &f.actor, "p", &v.run_id).unwrap();
        assert_eq!(q.stage_conclusion, "unknown");
    }
    #[test]
    fn eoc_n11_resource_tamper_and_orphan_never_pass() {
        let f = fixture();
        let (p, _, mut v) = started(&f);
        all_proofs(&f, &p, &mut v);
        let uri: String =
            f.c.query_row(
                "SELECT payloadUri FROM execution_evidence_only_proof LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        fs::write(f.store.root.join(uri), "tampered").unwrap();
        let a = query_evidence_only_assessment(&f.c, &f.store, &f.actor, "p", &v.run_id).unwrap();
        assert!(a.blockers.iter().any(|b| b.contains("HASH_CHANGED")));
        for path in [
            "../escape",
            "C:/escape",
            "a:stream",
            "CON.txt",
            "dir/../escape",
            "a\\b",
        ] {
            assert!(f.store.seal(path, b"bad").is_err());
        }
        assert!(EvidenceStore::open(&f.root.join("illegal"), &f.root).is_err());
    }
    #[test]
    fn eoc_n12_fence_and_cas_and_terminal_reject_updates() {
        let f = fixture();
        let (p, _, v) = started(&f);
        assert!(append_evidence_proof(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision + 1,
            &proof(&p.immutable_plan.checks[0])
        )
        .is_err());
        f.c.execute(
            "UPDATE execution_task SET fencingToken=fencingToken+1,revision=revision+1",
            [],
        )
        .unwrap();
        assert!(append_evidence_proof(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision,
            &proof(&p.immutable_plan.checks[0])
        )
        .is_err());
    }
    #[test]
    fn eoc_n13_project_scope_and_n14_old_schema_fail_closed() {
        let f = fixture();
        let (p, _, v) = started(&f);
        assert!(
            query_evidence_only_assessment(&f.c, &f.store, &f.actor, "other", &v.run_id).is_err()
        );
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "other",
            &p.plan_hash,
            "auth",
            "r",
            &p.evidence_binding_hash
        )
        .is_err());
        let c = Connection::open_in_memory().unwrap();
        let before = c.total_changes();
        assert_eq!(schema(&c).unwrap_err(), "EVIDENCE_ONLY_SCHEMA_UNAVAILABLE");
        assert_eq!(c.total_changes(), before);
    }
    #[test]
    fn eoc_missing_proof_failure_and_not_run_never_pass() {
        for outcome in ["failed", "not-run", "unknown"] {
            let f = fixture();
            let (p, _, mut v) = started(&f);
            all_proofs(&f, &p, &mut v);
            let mut x = proof(&p.immutable_plan.checks[0]);
            x.outcome = outcome.into();
            x.decision_ref = format!("negative-{outcome}");
            v.revision =
                append_evidence_proof(&f.c, &f.store, &f.actor, "p", &v.run_id, v.revision, &x)
                    .unwrap()
                    .1;
            let a = settle_evidence_only_run(
                &f.c,
                &f.store,
                &f.actor,
                "p",
                &v.run_id,
                v.revision,
                &p.immutable_plan.input_binding_hash,
            )
            .unwrap();
            assert_ne!(a.stage_conclusion, "passed");
            assert_eq!(
                a.run.state,
                match outcome {
                    "failed" => "failed",
                    "unknown" => "unknown",
                    _ => "blocked",
                }
            );
        }
    }
    #[test]
    fn eoc_n11_sealed_file_then_db_failure_does_not_commit_proof_or_pass() {
        let f = fixture();
        let (p, auth, v) = started(&f);
        f.c.execute_batch("CREATE TRIGGER reject_stage_proof BEFORE INSERT ON execution_evidence_only_proof BEGIN SELECT RAISE(ABORT,'injected proof index failure'); END;").unwrap();
        assert!(append_evidence_proof(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision,
            &proof(&p.immutable_plan.checks[0])
        )
        .is_err());
        assert_eq!(
            f.c.query_row(
                "SELECT COUNT(*) FROM execution_evidence_only_proof",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        let q = query_evidence_only_assessment(&f.c, &f.store, &f.actor, "p", &v.run_id).unwrap();
        assert_eq!(q.run.state, "started");
        assert!(q.stage_checks.iter().all(|x| x.outcome == "not-run"));
        assert!(start_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &p.plan_hash,
            &auth,
            "new-request-after-failure",
            &p.evidence_binding_hash
        )
        .unwrap_err()
        .contains("NO_REPLAY"));
        assert_eq!(recover_interrupted_evidence(&f.c).unwrap(), 1);
    }
    #[test]
    fn eoc_n12_terminal_late_proof_and_package_mapping_omission_rejected() {
        let f = fixture();
        let (p, _, mut v) = started(&f);
        all_proofs(&f, &p, &mut v);
        let q = settle_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            v.revision,
            &p.immutable_plan.input_binding_hash,
        )
        .unwrap();
        assert!(append_evidence_proof(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &v.run_id,
            q.run.revision,
            &proof(&p.immutable_plan.checks[0])
        )
        .unwrap_err()
        .contains("TERMINAL"));
        let g = fixture();
        g.c.execute("DELETE FROM execution_obligation_mapping WHERE rowid=(SELECT MIN(rowid) FROM execution_obligation_mapping)",[]).unwrap();
        assert!(prepare_evidence_only_plan(&g.c, &g.r).is_err());
    }
    #[test]
    fn eoc_host01_task_projection_is_read_only_scoped_and_keeps_original_denominator() {
        let f = fixture();
        let (p, auth, mut run) = started(&f);
        all_proofs(&f, &p, &mut run);
        settle_evidence_only_run(
            &f.c,
            &f.store,
            &f.actor,
            "p",
            &run.run_id,
            run.revision,
            &p.immutable_plan.input_binding_hash,
        )
        .unwrap();
        f.c.execute_batch("PRAGMA query_only=ON;").unwrap();
        let changes = f.c.total_changes();
        let reader = TrustedEvidenceReader::test(false);
        let value =
            query_evidence_only_task(&f.c, Some(&f.store), &reader, "p", &f.r.task_id, true)
                .unwrap();
        assert_eq!(value["canOperate"], false);
        assert_eq!(value["packages"][0]["current"], true);
        assert_eq!(value["plans"][0]["authorizations"][0]["id"], auth);
        assert_eq!(value["plans"][0]["runs"][0]["stageConclusion"], "passed");
        let original = &value["plans"][0]["plan"]["immutablePlan"]["sourceObligationManifest"];
        assert_eq!(
            original.as_array().unwrap().len(),
            p.immutable_plan.source_obligation_manifest.len()
        );
        assert!(value["plans"][0]["runs"][0]["sourceAcVerification"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["outcome"] == "not-run"));
        assert!(query_evidence_only_task(
            &f.c,
            Some(&f.store),
            &reader,
            "foreign",
            &f.r.task_id,
            true
        )
        .is_err());
        assert_eq!(f.c.total_changes(), changes);
    }
    #[test]
    fn eoc_host02_query_missing_schema_or_store_never_creates_or_recovers() {
        let f = fixture();
        let reader = TrustedEvidenceReader::test(true);
        let value = query_evidence_only_task(&f.c, None, &reader, "p", &f.r.task_id, true).unwrap();
        assert!(value["plans"].as_array().unwrap().is_empty());
        let never_created = f.base.join("no-directory");
        assert!(EvidenceStore::open_read_only(&never_created, &f.root).is_err());
        assert!(!never_created.exists());
        let (_, _, run) = started(&f);
        let before = f.c.total_changes();
        let value = query_evidence_only_task(&f.c, None, &reader, "p", &f.r.task_id, true).unwrap();
        assert_eq!(value["plans"][0]["currentInputs"], false);
        assert_eq!(
            value["plans"][0]["blockers"][0],
            "EVIDENCE_ONLY_STORE_UNAVAILABLE"
        );
        assert_eq!(
            run_plan(&f.c, &f.store, "p", &run.run_id).unwrap().1.state,
            "started"
        );
        f.c.execute_batch("DROP TABLE execution_evidence_only_event;DROP TABLE execution_evidence_only_proof;DROP TABLE execution_evidence_only_run;DROP TABLE execution_evidence_only_authorization;DROP TABLE execution_evidence_only_plan;").unwrap();
        let after_drop = f.c.total_changes();
        let value = query_evidence_only_task(&f.c, None, &reader, "p", &f.r.task_id, true).unwrap();
        assert_eq!(value["schemaAvailable"], false);
        assert_eq!(f.c.total_changes(), after_drop);
        assert_eq!(before, after_drop);
    }
    #[test]
    fn eoc_host03_revocation_is_idempotent_with_broken_files_and_stale_sources() {
        let f = fixture();
        let (p, auth, run) = started(&f);
        fs::write(f.root.join("docs/LLD/fixture.md"), "source changed").unwrap();
        let uri: String =
            f.c.query_row(
                "SELECT payloadUri FROM execution_evidence_only_plan",
                [],
                |r| r.get(0),
            )
            .unwrap();
        fs::write(f.store.root.join(uri), "broken plan").unwrap();
        revoke_evidence_only_authorization(&f.c, &f.actor, "p", &auth, &p.plan_hash, "stop now")
            .unwrap();
        let before = f.c.total_changes();
        let rev: i64 =
            f.c.query_row(
                "SELECT runRevision FROM execution_evidence_only_run WHERE id=?1",
                [&run.run_id],
                |r| r.get(0),
            )
            .unwrap();
        revoke_evidence_only_authorization(
            &f.c,
            &f.actor,
            "p",
            &auth,
            &p.plan_hash,
            "same withdrawal",
        )
        .unwrap();
        assert_eq!(f.c.total_changes(), before);
        assert_eq!(
            f.c.query_row(
                "SELECT runRevision FROM execution_evidence_only_run WHERE id=?1",
                [&run.run_id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            rev
        );
        assert_eq!(
            f.c.query_row(
                "SELECT COUNT(*) FROM execution_evidence_only_event",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert!(revoke_evidence_only_authorization(
            &f.c,
            &f.actor,
            "foreign",
            &auth,
            &p.plan_hash,
            "wrong scope"
        )
        .is_err());
        assert!(revoke_evidence_only_authorization(
            &f.c,
            &f.actor,
            "p",
            &auth,
            "wrong-plan",
            "wrong scope"
        )
        .is_err());
    }
    #[test]
    fn eoc_host04_scope_checks_are_lightweight_and_reject_cross_task() {
        let f = fixture();
        let (p, auth, run) = started(&f);
        validate_evidence_plan_task(&f.c, "p", &f.r.task_id, &p.plan_hash).unwrap();
        validate_evidence_run_task(&f.c, "p", &f.r.task_id, &run.run_id).unwrap();
        validate_evidence_authorization_task(&f.c, "p", &f.r.task_id, &p.plan_hash, &auth).unwrap();
        for (project, task) in [("foreign", f.r.task_id.as_str()), ("p", "other-task")] {
            assert!(validate_evidence_plan_task(&f.c, project, task, &p.plan_hash).is_err());
            assert!(validate_evidence_run_task(&f.c, project, task, &run.run_id).is_err());
            assert!(
                validate_evidence_authorization_task(&f.c, project, task, &p.plan_hash, &auth)
                    .is_err()
            );
        }
        f.c.execute(
            "UPDATE execution_evidence_only_authorization SET revokedAt=1",
            [],
        )
        .unwrap();
        fs::write(f.root.join("docs/LLD/fixture.md"), "source changed").unwrap();
        validate_evidence_authorization_task(&f.c, "p", &f.r.task_id, &p.plan_hash, &auth).unwrap();
    }
    #[test]
    fn eoc_host05_readonly_store_rejects_business_root_and_hardlink_aliases() {
        let f = fixture();
        assert!(EvidenceStore::open_read_only(&f.root, &f.root).is_err());
        let readonly = EvidenceStore::open_read_only(&f.base, &f.root).unwrap();
        readonly
            .seal("p/t/plain.bin", b"ordinary evidence")
            .unwrap();
        let alias = f.base.join("p/t/alias.bin");
        fs::hard_link(f.base.join("p/t/plain.bin"), &alias).unwrap();
        assert!(bytes(&f.base, "p/t/plain.bin")
            .unwrap_err()
            .contains("HARDLINK"));
        assert!(bytes(&f.base, "p/t/alias.bin")
            .unwrap_err()
            .contains("HARDLINK"));
        fs::remove_file(alias).unwrap();
        assert_eq!(
            bytes(&f.base, "p/t/plain.bin").unwrap(),
            b"ordinary evidence"
        );
    }
}

#[cfg(test)]
pub(crate) fn candidate_import_fixture_test(
    c: &Connection,
    root: &Path,
    context: &delivery::DeliveryContext,
    expected_outcome: &str,
) -> Result<(), String> {
    // Upgrade the historical delivery test's intentionally minimal tables with
    // real authority fields. No fake passing evidence or worker is inserted here.
    c.execute_batch(
        "ALTER TABLE execution_task ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE execution_work_package ADD COLUMN batchId TEXT;
 ALTER TABLE execution_work_package ADD COLUMN workLevel TEXT NOT NULL DEFAULT 'story';
 ALTER TABLE execution_work_package ADD COLUMN packageHash TEXT;
 ALTER TABLE execution_work_package_story ADD COLUMN sourceHash TEXT;
 ALTER TABLE execution_obligation ADD COLUMN sourceLocator TEXT;
 ALTER TABLE execution_worker_receipt ADD COLUMN state TEXT NOT NULL DEFAULT 'verifying';",
    )
    .map_err(|e| e.to_string())?;
    let live = crate::commands::projects::compile_feature_manifest(root, "FEAT-001")?;
    let mut obligations = Vec::new();
    for o in &live.obligations {
        let method: String = c
            .query_row(
                "SELECT methodRef FROM execution_obligation WHERE obligationId=?1",
                [&o.obligation_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let locator = format!("{}#L{}", o.source_uri, o.line);
        c.execute(
            "UPDATE execution_obligation SET sourceLocator=?1 WHERE obligationId=?2",
            params![locator, o.obligation_id],
        )
        .map_err(|e| e.to_string())?;
        obligations.push(super::ObligationInput {
            obligation_id: o.obligation_id.clone(),
            owner_story_id: o.owner_story_id.clone(),
            kind: if o.kind == "scenario" {
                "rule".into()
            } else {
                o.kind.clone()
            },
            source_locator: locator,
            source_hash: o.source_hash.clone(),
            applicability: "required".into(),
            applicability_basis_ref: None,
            method_ref: Some(method),
            manifest_item_hash: o.item_hash.clone(),
        });
    }
    let stories = live
        .stories
        .iter()
        .map(|s| super::PackageStoryInput {
            story_id: s.node.as_ref().unwrap().entity_id.clone(),
            feature_id: "FEAT-001".into(),
            source_hash: s.document_hash.clone().unwrap(),
            disposition: "execute".into(),
            reason_ref: None,
        })
        .collect::<Vec<_>>();
    for s in &stories {
        c.execute(
            "UPDATE execution_work_package_story SET sourceHash=?1 WHERE storyId=?2",
            params![s.source_hash, s.story_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let mut input = super::CreatePackageInput {
        project_id: context.project_id.clone(),
        batch_id: None,
        feature_id: "FEAT-001".into(),
        work_level: "story".into(),
        source_manifest_hash: live.manifest_hash.clone(),
        package_hash: String::new(),
        stories,
        obligations,
    };
    input.package_hash = authority::package_hash(&input)?;
    c.execute(
        "UPDATE execution_work_package SET packageHash=?1",
        [&input.package_hash],
    )
    .map_err(|e| e.to_string())?;
    ensure_schema(c)?;
    let folder = std::env::temp_dir().join(crate::models::new_id("candidate-evidence-fixture"));
    let store = EvidenceStore::open(&folder, root)?;
    let actor = TrustedEvidenceActor::test();
    let r = PrepareRequest {
        project_id: context.project_id.clone(),
        task_id: context.task_id.clone(),
        package_id: context.package_id.clone(),
        expected_package_revision: context.package_revision,
        expected_manifest_hash: live.manifest_hash,
        stage: Stage::ArtifactDelivery,
        expires_at: crate::models::now_ms() + 600_000,
    };
    let result = (|| {
        let p = prepare_evidence_only_plan(c, &r)?;
        let auth = confirm_evidence_only_plan(
            c,
            &store,
            &actor,
            &r,
            &p.plan_hash,
            &p.evidence_binding_hash,
            context.task_fence,
            "confirm current candidate verification only",
        )?;
        let mut run = start_evidence_only_run(
            c,
            &store,
            &actor,
            &r.project_id,
            &p.plan_hash,
            &auth,
            "candidate-check-1",
            &p.evidence_binding_hash,
        )?;
        let projection =
            query_evidence_only_plan(c, &store, &actor, &r.project_id, &p.plan_hash, true)?;
        let importable = projection["importableProofs"].as_array().unwrap();
        assert_eq!(importable.len(), p.immutable_plan.checks.len());
        assert!(importable
            .iter()
            .all(|v| v["available"] == true
                && !v["originalEvidenceIds"].as_array().unwrap().is_empty()));
        for check in &p.immutable_plan.checks {
            run.revision = import_candidate_evidence(
                c,
                &store,
                &actor,
                &r.project_id,
                &run.run_id,
                run.revision,
                &check.id,
            )?
            .1;
        }
        let a = settle_evidence_only_run(
            c,
            &store,
            &actor,
            &r.project_id,
            &run.run_id,
            run.revision,
            &p.immutable_plan.input_binding_hash,
        )?;
        if expected_outcome == "passed" {
            assert_eq!(a.stage_conclusion, "passed", "{:?}", a.blockers);
            assert_eq!(a.technical_delivery_status, "待验收");
            assert!(a
                .source_ac_verification
                .iter()
                .all(|x| x.outcome == "passed"));
            assert!(a
                .source_ac_verification
                .iter()
                .all(|x| x.proof_id.is_some() && !x.original_evidence_ids.is_empty()));
        } else {
            assert_ne!(a.stage_conclusion, "passed");
            assert_eq!(
                a.run.state,
                match expected_outcome {
                    "failed" => "failed",
                    "unknown" => "unknown",
                    _ => "blocked",
                }
            );
            assert!(a
                .stage_checks
                .iter()
                .any(|x| x.outcome == expected_outcome && x.proof_id.is_some()));
            assert!(a
                .source_ac_verification
                .iter()
                .any(|x| x.outcome == expected_outcome));
            assert!(a
                .source_ac_verification
                .iter()
                .filter(|x| x.outcome == expected_outcome)
                .all(|x| x.proof_id.is_some() && !x.original_evidence_ids.is_empty()));
        }
        assert_eq!(a.story_acceptance_status, "not-accepted");
        let Subject::SealedArtifactCandidate { artifacts, .. } = &p.immutable_plan.subject else {
            panic!("candidate required")
        };
        fs::write(
            Path::new(&artifacts.root_uri).join("artifact.txt"),
            "candidate modified after proof",
        )
        .map_err(|e| e.to_string())?;
        let changed =
            query_evidence_only_assessment(c, &store, &actor, &r.project_id, &run.run_id)?;
        assert_ne!(changed.stage_conclusion, "passed");
        assert!(!changed.blockers.is_empty());
        Ok(())
    })();
    let _ = fs::remove_dir_all(folder);
    result
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    #[test]
    fn eoc_n14_additive_schema_is_idempotent_and_preserves_old_rows() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE old_delivery(id TEXT PRIMARY KEY,value TEXT);INSERT INTO old_delivery VALUES('old','untouched');").unwrap();
        ensure_schema(&c).unwrap();
        ensure_schema(&c).unwrap();
        assert_eq!(
            c.query_row("SELECT value FROM old_delivery", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "untouched"
        );
        assert_eq!(
            c.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert_eq!(
            c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
    }
    #[test]
    fn immutable_seal_rejects_overwrite_and_broken_reference() {
        let base = std::env::temp_dir().join(crate::models::new_id("evidence-seal-test"));
        let project = base.join("project");
        let storage = base.join("storage");
        fs::create_dir_all(&project).unwrap();
        let store = EvidenceStore::open(&storage, &project).unwrap();
        let h = store
            .seal("p/t/plan/proof.json", br#"{"value":1}"#)
            .unwrap();
        assert_eq!(
            store
                .seal("p/t/plan/proof.json", br#"{"value":1}"#)
                .unwrap(),
            h
        );
        assert!(store
            .seal("p/t/plan/proof.json", br#"{"value":2}"#)
            .is_err());
        fs::remove_file(storage.join("p/t/plan/proof.json")).unwrap();
        assert!(store
            .read::<serde_json::Value>("p/t/plan/proof.json", &h)
            .is_err());
        assert!(EvidenceStore::open(&project.join("rejected"), &project).is_err());
        assert!(!project.join("rejected").exists());
        let _ = fs::remove_dir_all(base);
    }
}
