//! FEAT-020: delivery evidence is bound to the current authority, attempt and actual files.
//! Writers are internal trusted-host services. AI can query but cannot sign acceptance.
use crate::commands::projects::ScenarioArtifactOutput;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_TOTAL: u64 = 256 * 1024 * 1024;
const MAX_LOG: usize = 32 * 1024 * 1024;
const MAX_ARTIFACT_FILES: usize = 2048;
const CHANGES_PATCH: &str = ".nestcraft-evidence/changes.patch";
// The current worker only freezes a worktree implementation plan. Other phases
// have no proven business output contract and cannot use this fallback.
const WORKTREE_PLAN_VERSION: &str = "cr107-managed-plan-v1";
pub const FINAL_REVIEW: &str = "final-diff-review";
#[path = "execution_managed_command.rs"]
pub(crate) mod managed_command;
#[path = "execution_verifier.rs"]
pub(crate) mod verifier;
fn hash(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}
fn json_hash<T: Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_vec(value)
        .map(|bytes| hash(&bytes))
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactEntry {
    pub relative_uri: String,
    pub sha256: String,
    pub bytes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactManifest {
    pub root_uri: String,
    pub manifest_hash: String,
    pub workspace_revision_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_revision: Option<WorkspaceRevision>,
    pub files: Vec<ArtifactEntry>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceRevision {
    baseline: String,
    tracked_patch_hash: String,
    changes: Vec<WorkspaceChange>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkspaceChange {
    relative_uri: String,
    untracked: bool,
    // None records a versioned deletion; Git patch reviews its removed content.
    file: Option<ArtifactEntry>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeliveryContext {
    pub project_id: String,
    pub task_id: String,
    pub attempt_id: String,
    pub task_fence: i64,
    pub package_id: String,
    pub package_revision: i64,
    pub plan_hash: String,
    pub requirement_hash: String,
    pub source_manifest_hash: String,
    pub ac_hash: String,
    pub design_hash: String,
    pub consumed_baseline: String,
    pub environment_fingerprint: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObligationAssessment {
    pub obligation_id: String,
    pub kind: String,
    pub applicability: String,
    pub method_ref: Option<String>,
    pub outcome: String,
    pub evidence_ids: Vec<String>,
    pub blockers: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryAssessment {
    pub binding_hash: String,
    pub artifact_manifest_hash: String,
    pub technical_ready: bool,
    pub story_status: String,
    pub blockers: Vec<String>,
    pub obligations: Vec<ObligationAssessment>,
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS execution_delivery_evidence (
        id TEXT PRIMARY KEY,projectId TEXT NOT NULL,taskId TEXT NOT NULL,attemptId TEXT NOT NULL,
        taskFence INTEGER NOT NULL,bindingHash TEXT NOT NULL,obligationId TEXT NOT NULL,
        methodRef TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('passed','failed','not-run','unknown')),
        evidenceHash TEXT NOT NULL,summary TEXT NOT NULL,logUri TEXT,logHash TEXT,payloadJson TEXT NOT NULL,createdAt INTEGER NOT NULL,
        UNIQUE(projectId,taskId,bindingHash,obligationId,evidenceHash));
      CREATE INDEX IF NOT EXISTS idx_delivery_evidence_binding ON execution_delivery_evidence(projectId,taskId,bindingHash,obligationId,createdAt);
      CREATE TABLE IF NOT EXISTS execution_delivery_report (
        id TEXT PRIMARY KEY,projectId TEXT NOT NULL,taskId TEXT NOT NULL,bindingHash TEXT NOT NULL,
        reportHash TEXT NOT NULL,reportJson TEXT NOT NULL,createdAt INTEGER NOT NULL,
        UNIQUE(projectId,taskId,bindingHash,reportHash));
      CREATE TABLE IF NOT EXISTS execution_delivery_command (
        projectId TEXT NOT NULL,taskId TEXT NOT NULL,bindingHash TEXT NOT NULL,obligationId TEXT NOT NULL,
        methodRef TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('started','passed','failed','unknown')),
        evidenceId TEXT,error TEXT,createdAt INTEGER NOT NULL,
        PRIMARY KEY(projectId,taskId,bindingHash,obligationId,methodRef));
      CREATE TABLE IF NOT EXISTS execution_artifact_revision (
        revisionId TEXT PRIMARY KEY,projectId TEXT NOT NULL,producerTaskId TEXT NOT NULL,
        producerStoryId TEXT NOT NULL,artifactKey TEXT NOT NULL,bindingHash TEXT NOT NULL,
        payloadJson TEXT NOT NULL,createdAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS execution_artifact_consumption (
        projectId TEXT NOT NULL,consumerTaskId TEXT NOT NULL,consumerPlanHash TEXT NOT NULL,
        predecessorTaskId TEXT NOT NULL,artifactKey TEXT NOT NULL,expectedRevision TEXT,
        actualRevisionId TEXT NOT NULL REFERENCES execution_artifact_revision(revisionId),
        payloadJson TEXT NOT NULL,createdAt INTEGER NOT NULL,
        PRIMARY KEY(projectId,consumerTaskId,consumerPlanHash,predecessorTaskId,artifactKey));").map_err(|e|e.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VerifiedArtifactRevision {
    pub revision_id: String,
    pub producer_story_id: String,
    pub artifact_key: String,
    pub declaration_hash: String,
    pub file: ArtifactEntry,
    pub context: DeliveryContext,
    pub delivery_binding_hash: String,
}
fn valid_artifact_key(key: &str) -> bool {
    static KEY: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$").unwrap()
    });
    key.len() <= 128 && KEY.is_match(key)
}
fn valid_revision(revision: &str) -> bool {
    revision.strip_prefix("sha256:").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
/// Only compiler-owned scenario fields supply output declarations. Missing fields
/// are an explicit empty declaration; caller JSON and filenames never supply keys.
fn declared_outputs(
    conn: &Connection,
    c: &DeliveryContext,
) -> Result<(String, BTreeMap<String, ScenarioArtifactOutput>), String> {
    let (story, feature, root): (String, String, String) = conn.query_row(
        "SELECT t.storyId,t.featureId,p.rootUri FROM execution_task t JOIN project p ON p.id=t.projectId WHERE t.projectId=?1 AND t.id=?2",
        params![c.project_id,c.task_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).map_err(|_| "ARTIFACT_PRODUCER_NOT_IN_PROJECT")?;
    let live = crate::commands::projects::compile_feature_manifest(Path::new(&root), &feature)?;
    if !live.complete || !live.ready || live.manifest_hash != c.source_manifest_hash {
        return Err("ARTIFACT_DECLARATION_SOURCE_CHANGED_OR_INCOMPLETE".into());
    }
    let source = live
        .stories
        .iter()
        .find(|source| source.node.as_ref().is_some_and(|n| n.entity_id == story))
        .ok_or("ARTIFACT_PRODUCER_SOURCE_MISSING")?;
    let mut outputs = BTreeMap::new();
    let mut paths = BTreeSet::new();
    for scenario in &source.scenarios {
        for output in &scenario.artifact_outputs {
            if !valid_artifact_key(&output.artifact_key)
                || parts(&output.relative_uri).is_err()
                || host_file(&output.relative_uri)
            {
                return Err("ARTIFACT_OUTPUT_DECLARATION_INVALID".into());
            }
            let canonical = if cfg!(windows) {
                output.relative_uri.to_lowercase()
            } else {
                output.relative_uri.clone()
            };
            if !paths.insert(canonical)
                || outputs
                    .insert(output.artifact_key.clone(), output.clone())
                    .is_some()
            {
                return Err("ARTIFACT_OUTPUT_DECLARATION_AMBIGUOUS".into());
            }
        }
    }
    Ok((story, outputs))
}
fn declared_file(
    a: &ArtifactManifest,
    output: &ScenarioArtifactOutput,
) -> Result<ArtifactEntry, String> {
    let files: Vec<_> = a
        .files
        .iter()
        .filter(|f| f.relative_uri == output.relative_uri)
        .collect();
    if files.len() != 1 {
        return Err(format!(
            "ARTIFACT_OUTPUT_NOT_UNIQUELY_SEALED:{}",
            output.artifact_key
        ));
    }
    if !a.workspace_revision.as_ref().is_some_and(|revision| {
        revision.changes.iter().any(|change| {
            change.relative_uri == output.relative_uri && change.file.as_ref() == Some(files[0])
        })
    }) {
        return Err(format!(
            "ARTIFACT_OUTPUT_NOT_IN_CURRENT_CHANGE:{}",
            output.artifact_key
        ));
    }
    let actual = file_entry(Path::new(&a.root_uri), &output.relative_uri)?;
    if actual != *files[0] || (!output.allow_empty && actual.bytes == 0) {
        return Err(format!(
            "ARTIFACT_OUTPUT_CHANGED_OR_EMPTY:{}",
            output.artifact_key
        ));
    }
    Ok(actual)
}
fn ordinary(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}
fn checked_root(root: &Path) -> Result<PathBuf, String> {
    let meta = fs::symlink_metadata(root).map_err(|e| format!("ARTIFACT_ROOT_UNAVAILABLE:{e}"))?;
    if !ordinary(&meta) || !meta.is_dir() {
        return Err("ARTIFACT_ROOT_NOT_ORDINARY_DIRECTORY".into());
    }
    fs::canonicalize(root).map_err(|e| e.to_string())
}
fn parts(relative: &str) -> Result<Vec<&str>, String> {
    if relative.is_empty()
        || relative.len() > 4096
        || relative.chars().any(|c| c.is_control())
        || relative.contains('\\')
        || relative.contains(':')
        || relative.starts_with('/')
    {
        return Err("ARTIFACT_PATH_INVALID".into());
    }
    let result: Vec<_> = relative.split('/').collect();
    if result
        .iter()
        .any(|p| p.is_empty() || *p == "." || *p == ".." || p.ends_with(' ') || p.ends_with('.'))
        || Path::new(relative)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("ARTIFACT_PATH_INVALID".into());
    }
    #[cfg(windows)]
    for part in &result {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.as_bytes()[3].is_ascii_digit())
        {
            return Err("ARTIFACT_PATH_WINDOWS_DEVICE".into());
        }
    }
    Ok(result)
}
fn checked_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let root = checked_root(root)?;
    let mut path = root.clone();
    for part in parts(relative)? {
        path.push(part);
        let meta =
            fs::symlink_metadata(&path).map_err(|e| format!("ARTIFACT_MISSING:{relative}:{e}"))?;
        if !ordinary(&meta) {
            return Err(format!("ARTIFACT_LINK_FORBIDDEN:{relative}"));
        }
    }
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !path.starts_with(root) || !fs::metadata(&path).map_err(|e| e.to_string())?.is_file() {
        return Err("ARTIFACT_NOT_ORDINARY_FILE".into());
    }
    Ok(path)
}
fn file_entry(root: &Path, relative: &str) -> Result<ArtifactEntry, String> {
    let path = checked_path(root, relative)?;
    let mut file = fs::File::open(&path).map_err(|e| e.to_string())?;
    let before = file.metadata().map_err(|e| e.to_string())?;
    if before.len() > MAX_FILE {
        return Err("ARTIFACT_FILE_BUDGET_EXCEEDED".into());
    }
    let mut digest = Sha256::new();
    let mut bytes = 0u64;
    let mut buffer = [0u8; 32768];
    loop {
        let size = file
            .read(&mut buffer)
            .map_err(|e| format!("ARTIFACT_READ_INCOMPLETE:{e}"))?;
        if size == 0 {
            break;
        }
        bytes += size as u64;
        if bytes > MAX_FILE {
            return Err("ARTIFACT_FILE_BUDGET_EXCEEDED".into());
        }
        digest.update(&buffer[..size]);
    }
    let after = file.metadata().map_err(|e| e.to_string())?;
    if before.len() != bytes
        || after.len() != bytes
        || before.modified().ok() != after.modified().ok()
        || checked_path(root, relative)? != path
    {
        return Err("ARTIFACT_CHANGED_DURING_READ".into());
    }
    Ok(ArtifactEntry {
        relative_uri: relative.into(),
        sha256: format!("sha256:{:x}", digest.finalize()),
        bytes,
    })
}

pub(super) fn read_sealed_artifact(
    root: &Path,
    manifest: &ArtifactManifest,
    relative: &str,
    limit: u64,
) -> Result<Vec<u8>, String> {
    if json_hash(&manifest.files)? != manifest.manifest_hash
        || checked_root(root)? != checked_root(Path::new(&manifest.root_uri))?
    {
        return Err("ARTIFACT_MANIFEST_MISMATCH".into());
    }
    let entry = manifest
        .files
        .iter()
        .find(|entry| entry.relative_uri == relative)
        .ok_or("ARTIFACT_NOT_SEALED")?;
    if entry.bytes > limit {
        return Err("ARTIFACT_FILE_BUDGET_EXCEEDED".into());
    }
    let path = checked_path(root, relative)?;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 != entry.bytes || hash(&bytes) != entry.sha256 {
        return Err("ARTIFACT_VERSION_CHANGED_OR_MANIFEST_TAMPERED".into());
    }
    Ok(bytes)
}

pub fn snapshot_artifacts(
    root: &Path,
    relative_paths: &[String],
) -> Result<ArtifactManifest, String> {
    if relative_paths.len() > MAX_ARTIFACT_FILES {
        return Err("ARTIFACT_FILE_COUNT_EXCEEDED".into());
    }
    let root = checked_root(root)?;
    let mut names = BTreeSet::new();
    #[cfg(windows)]
    let mut folded = BTreeSet::new();
    for name in relative_paths {
        parts(name)?;
        if !names.insert(name.clone()) {
            return Err("ARTIFACT_DUPLICATE_PATH".into());
        }
        #[cfg(windows)]
        if !folded.insert(name.to_lowercase()) {
            return Err("ARTIFACT_DUPLICATE_CASE_PATH".into());
        }
    }
    let mut files = vec![];
    let mut total = 0u64;
    for name in names {
        let entry = file_entry(&root, &name)?;
        total = total
            .checked_add(entry.bytes)
            .ok_or("ARTIFACT_TOTAL_BUDGET_EXCEEDED")?;
        if total > MAX_TOTAL {
            return Err("ARTIFACT_TOTAL_BUDGET_EXCEEDED".into());
        }
        files.push(entry);
    }
    let workspace_revision = workspace_revision(&root)?;
    Ok(ArtifactManifest {
        root_uri: root.to_string_lossy().into(),
        manifest_hash: json_hash(&files)?,
        workspace_revision_hash: workspace_revision.as_ref().map(json_hash).transpose()?,
        workspace_revision,
        files,
    })
}
fn host_file(relative: &str) -> bool {
    let namespace = relative.split('/').next().unwrap_or("");
    [
        ".git",
        ".nestcraft-evidence",
        ".nestcraft-verification",
        ".nestcraft-dependencies",
    ]
    .iter()
    .any(|value| namespace.eq_ignore_ascii_case(value))
}
fn tracked_patch_hash(root: &Path) -> Result<String, String> {
    use std::process::{Command, Stdio};
    let mut child = Command::new("git")
        .args([
            "-c",
            "core.fsmonitor=false",
            "--no-optional-locks",
            "diff",
            "--binary",
            "--no-ext-diff",
            "--no-textconv",
            "HEAD",
            "--",
            ".",
            ":(top,icase,exclude).nestcraft-dependencies/**",
        ])
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("ARTIFACT_GIT_UNAVAILABLE:{e}"))?;
    let result: Result<String, String> = (|| {
        let mut reader = child
            .stdout
            .take()
            .ok_or("ARTIFACT_GIT_PATCH_UNAVAILABLE")?;
        let mut digest = Sha256::new();
        let mut bytes = 0;
        let mut buffer = [0u8; 32768];
        loop {
            let size = reader
                .read(&mut buffer)
                .map_err(|e| format!("ARTIFACT_GIT_PATCH_UNAVAILABLE:{e}"))?;
            if size == 0 {
                break;
            }
            bytes += size as u64;
            if bytes > MAX_FILE {
                return Err("ARTIFACT_GIT_PATCH_BUDGET_EXCEEDED".into());
            }
            digest.update(&buffer[..size]);
        }
        Ok(format!("sha256:{:x}", digest.finalize()))
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child
        .wait()
        .map_err(|e| format!("ARTIFACT_GIT_PATCH_UNAVAILABLE:{e}"))?;
    let digest = result?;
    if !status.success() {
        return Err("ARTIFACT_GIT_PATCH_UNAVAILABLE".into());
    }
    Ok(digest)
}
/// Independently enumerate the business change set, including deletions and untracked files.
fn workspace_revision(root: &Path) -> Result<Option<WorkspaceRevision>, String> {
    if !root.join(".git").exists() {
        return Ok(None);
    }
    let git = |args: &[&str]| -> Result<Vec<u8>, String> {
        let output = std::process::Command::new("git")
            .args(["-c", "core.fsmonitor=false", "--no-optional-locks"])
            .args(args)
            .current_dir(root)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output()
            .map_err(|e| format!("ARTIFACT_GIT_UNAVAILABLE:{e}"))?;
        if !output.status.success() || output.stdout.len() > 2 * 1024 * 1024 {
            return Err("ARTIFACT_GIT_REVISION_UNAVAILABLE_OR_BUDGET".into());
        }
        Ok(output.stdout)
    };
    let head = git(&["rev-parse", "--verify", "HEAD"])?;
    let baseline = std::str::from_utf8(&head)
        .map_err(|_| "ARTIFACT_GIT_HEAD_INVALID")?
        .trim()
        .to_string();
    let changed = git(&[
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--name-only",
        "-z",
        "HEAD",
        "--",
    ])?;
    let untracked = git(&["ls-files", "--others", "--exclude-standard", "-z"])?;
    let mut names = BTreeMap::new();
    for (is_untracked, paths) in [(false, changed), (true, untracked)] {
        for name in paths.split(|b| *b == 0).filter(|name| !name.is_empty()) {
            let name = std::str::from_utf8(name).map_err(|_| "ARTIFACT_GIT_PATH_NOT_UTF8")?;
            if host_file(name) {
                continue;
            }
            parts(name)?;
            if names.insert(name.to_string(), is_untracked).is_some() {
                return Err("ARTIFACT_WORKSPACE_CHANGE_AMBIGUOUS".into());
            }
        }
    }
    if names.len() > MAX_ARTIFACT_FILES {
        return Err("ARTIFACT_GIT_FILE_COUNT_EXCEEDED".into());
    }
    let mut revision = vec![];
    let mut total = 0u64;
    for (name, untracked) in names {
        let file = match fs::symlink_metadata(root.join(&name)) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && !untracked => None,
            Err(error) => return Err(error.to_string()),
            Ok(_) => {
                let entry = file_entry(root, &name)?;
                total = total
                    .checked_add(entry.bytes)
                    .ok_or("ARTIFACT_GIT_TOTAL_BUDGET")?;
                if total > MAX_TOTAL {
                    return Err("ARTIFACT_GIT_TOTAL_BUDGET".into());
                }
                Some(entry)
            }
        };
        revision.push(WorkspaceChange {
            relative_uri: name,
            untracked,
            file,
        });
    }
    Ok(Some(WorkspaceRevision {
        baseline,
        tracked_patch_hash: tracked_patch_hash(root)?,
        changes: revision,
    }))
}
fn validate_artifacts(artifacts: &ArtifactManifest) -> Result<(), String> {
    let current = snapshot_artifacts(
        Path::new(&artifacts.root_uri),
        &artifacts
            .files
            .iter()
            .map(|f| f.relative_uri.clone())
            .collect::<Vec<_>>(),
    )?;
    if current != *artifacts {
        return Err("ARTIFACT_VERSION_CHANGED_OR_MANIFEST_TAMPERED".into());
    }
    if artifacts.files.is_empty() {
        return Err("ARTIFACTS_EMPTY".into());
    }
    Ok(())
}
fn validate_delivery_target(
    conn: &Connection,
    c: &DeliveryContext,
    artifact: &ArtifactManifest,
    phase: &str,
    rule: &str,
) -> Result<(), String> {
    if phase != "implement" || rule != WORKTREE_PLAN_VERSION {
        return Err("DELIVERY_ARTIFACT_CONTRACT_UNKNOWN:当前计划未冻结受支持的产物类型".into());
    }
    let mut statement = conn
        .prepare(
            "SELECT DISTINCT requiredArtifactKey FROM execution_dependency
        WHERE projectId=?1 AND predecessorTaskId=?2 ORDER BY requiredArtifactKey",
        )
        .map_err(|_| "DELIVERY_ARTIFACT_CONTRACT_UNKNOWN:无法核实任务的下游产物要求")?;
    let required = statement
        .query_map(params![c.project_id, c.task_id], |r| r.get::<_, String>(0))
        .map_err(|_| "DELIVERY_ARTIFACT_CONTRACT_UNKNOWN:无法读取下游产物键")?;
    let keys = required
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let (_, outputs) = declared_outputs(conn, c)?;
    for key in keys {
        outputs
            .get(&key)
            .ok_or_else(|| format!("DELIVERY_REQUIRED_ARTIFACT_UNRESOLVED:{key}"))?;
    }
    for output in outputs.values() {
        declared_file(artifact, output)?;
    }
    let revision = artifact
        .workspace_revision
        .as_ref()
        .ok_or("DELIVERY_WORKSPACE_REVISION_MISSING:须由当前受管执行封存基线和完整变更")?;
    if revision.baseline != c.consumed_baseline {
        return Err("DELIVERY_WORKSPACE_BASELINE_CHANGED".into());
    }
    if revision.changes.is_empty() {
        return Err("DELIVERY_BUSINESS_ARTIFACT_MISSING:只有宿主诊断或没有业务变更".into());
    }
    let sealed: BTreeMap<_, _> = artifact
        .files
        .iter()
        .map(|f| (f.relative_uri.as_str(), f))
        .collect();
    for change in &revision.changes {
        if let Some(file) = &change.file {
            if sealed.get(change.relative_uri.as_str()).copied() != Some(file) {
                return Err(format!(
                    "DELIVERY_WORKSPACE_CHANGE_NOT_SEALED:{}",
                    change.relative_uri
                ));
            }
        }
    }
    if !sealed
        .get(CHANGES_PATCH)
        .is_some_and(|file| file.sha256 == revision.tracked_patch_hash)
    {
        return Err("DELIVERY_TRACKED_PATCH_NOT_CURRENT_OR_SEALED".into());
    }
    Ok(())
}
pub fn binding_hash(
    context: &DeliveryContext,
    artifacts: &ArtifactManifest,
) -> Result<String, String> {
    json_hash(&(
        "delivery-binding-v2",
        context,
        &artifacts.root_uri,
        &artifacts.manifest_hash,
        &artifacts.workspace_revision_hash,
    ))
}
#[derive(Debug)]
struct Obligation {
    id: String,
    owner: String,
    kind: String,
    applicability: String,
    basis: Option<String>,
    method: Option<String>,
    source_hash: String,
    item_hash: String,
}
fn obligations(conn: &Connection, c: &DeliveryContext) -> Result<Vec<Obligation>, String> {
    let mut statement=conn.prepare("SELECT obligationId,ownerStoryId,kind,applicability,applicabilityBasisRef,methodRef,sourceHash,manifestItemHash
        FROM execution_obligation WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 ORDER BY obligationId").map_err(|e|e.to_string())?;
    let rows = statement
        .query_map(
            params![c.project_id, c.package_id, c.package_revision],
            |r| {
                Ok(Obligation {
                    id: r.get(0)?,
                    owner: r.get(1)?,
                    kind: r.get(2)?,
                    applicability: r.get(3)?,
                    basis: r.get(4)?,
                    method: r.get(5)?,
                    source_hash: r.get(6)?,
                    item_hash: r.get(7)?,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
/// Recompile the authority independently: caller JSON never supplies the denominator.
fn validate_current(
    conn: &Connection,
    c: &DeliveryContext,
    artifacts: &ArtifactManifest,
) -> Result<Vec<Obligation>, String> {
    if c.task_fence < 1 || c.package_revision < 1 {
        return Err("DELIVERY_IDENTITY_INVALID".into());
    }
    if artifacts.workspace_revision.is_none() {
        return Err(
            "DELIVERY_WORKSPACE_REVISION_MISSING:须由当前受管执行封存基线和完整变更".into(),
        );
    }
    validate_artifacts(artifacts)?;
    let(story,feature,attempt,fence,state,stop):(String,Option<String>,Option<String>,i64,String,bool)=conn.query_row(
        "SELECT storyId,featureId,currentAttemptId,fencingToken,status,stopPending<>0 FROM execution_task WHERE projectId=?1 AND id=?2",
        params![c.project_id,c.task_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(|_|"DELIVERY_TASK_NOT_IN_PROJECT")?;
    if attempt.as_deref() != Some(c.attempt_id.as_str()) || fence != c.task_fence {
        return Err("DELIVERY_STALE_ATTEMPT_OR_FENCE".into());
    }
    if stop || !matches!(state.as_str(), "verifying" | "integrating" | "succeeded") {
        return Err("DELIVERY_TASK_NOT_SETTLED_FOR_VERIFICATION".into());
    }
    validate_dependency_graph(conn, &c.project_id, &c.task_id)?;
    crate::commands::execution::worker::validate_task_dependency_files(
        conn,
        &c.project_id,
        &c.task_id,
    )?;
    let ended:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_attempt WHERE projectId=?1 AND taskId=?2 AND id=?3 AND taskFence=?4 AND status='ended')",
        params![c.project_id,c.task_id,c.attempt_id,c.task_fence],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !ended {
        return Err("DELIVERY_ATTEMPT_NOT_ENDED".into());
    }
    let package:(String,String,String)=conn.query_row("SELECT featureId,state,sourceManifestHash FROM execution_work_package WHERE projectId=?1 AND id=?2 AND revision=?3",
        params![c.project_id,c.package_id,c.package_revision],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"DELIVERY_PACKAGE_MISSING")?;
    if package.1 != "confirmed"
        || feature.as_deref() != Some(package.0.as_str())
        || package.2 != c.source_manifest_hash
    {
        return Err("DELIVERY_PACKAGE_NOT_CURRENT_CONFIRMED".into());
    }
    let member:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_work_package_story WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3
        AND storyId=?4 AND featureId=?5 AND disposition='execute')",params![c.project_id,c.package_id,c.package_revision,story,package.0],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !member {
        return Err("DELIVERY_STORY_NOT_EXECUTABLE_MEMBER".into());
    }
    let plan: (String, String, String, String, String, String, String) = conn
        .query_row(
            "SELECT id,requirementHash,acHash,designHash,capabilityManifestHash,phase,hashRuleVersion FROM execution_plan
        WHERE projectId=?1 AND taskId=?2 AND planHash=?3",
            params![c.project_id, c.task_id, c.plan_hash],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
        )
        .map_err(|_| "DELIVERY_PLAN_NOT_IN_SCOPE")?;
    let latest: String = conn.query_row(
        "SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
        params![c.project_id,c.task_id], |r| r.get(0),
    ).map_err(|_| "DELIVERY_PLAN_NOT_IN_SCOPE")?;
    if latest != c.plan_hash {
        return Err("DELIVERY_PLAN_BINDING_CHANGED".into());
    }
    if plan.1 != c.requirement_hash
        || c.requirement_hash != c.source_manifest_hash
        || plan.2 != c.ac_hash
        || plan.3 != c.design_hash
        || plan.4 != c.environment_fingerprint
    {
        return Err("DELIVERY_PLAN_BINDING_CHANGED".into());
    }
    let authorized:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_plan_authorization WHERE projectId=?1 AND planHash=?2 AND revokedAt IS NULL
        AND (expiresAt IS NULL OR expiresAt>?3) AND length(actorRef)>0 AND length(source)>0 AND length(scope)>0)",params![c.project_id,c.plan_hash,crate::models::now_ms()],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !authorized {
        return Err("DELIVERY_AUTHORIZATION_REVOKED_OR_EXPIRED".into());
    }
    let runtime:(String,String)=conn.query_row("SELECT baseline,capabilityHash FROM execution_runtime_binding WHERE projectId=?1 AND planId=?2",params![c.project_id,plan.0],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"DELIVERY_RUNTIME_BINDING_MISSING")?;
    if runtime.0 != c.consumed_baseline || runtime.1 != c.environment_fingerprint {
        return Err("DELIVERY_ENVIRONMENT_CHANGED".into());
    }
    let receipt:(String,String,i64,String,String,String,bool,Option<i32>,String)=conn.query_row("SELECT worktree,packageId,packageRevision,planHash,sourceManifestHash,baseline,unknownSideEffects<>0,exitCode,artifactJson
        FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND attemptId=?3 AND taskFence=?4 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
        params![c.project_id,c.task_id,c.attempt_id,c.task_fence],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?))).map_err(|_|"DELIVERY_TRUSTED_WORKER_RECEIPT_MISSING")?;
    if checked_root(Path::new(&receipt.0))? != PathBuf::from(&artifacts.root_uri)
        || receipt.1 != c.package_id
        || receipt.2 != c.package_revision
        || receipt.3 != c.plan_hash
        || receipt.4 != c.source_manifest_hash
        || receipt.5 != c.consumed_baseline
        || receipt.6
        || receipt.7 != Some(0)
    {
        return Err("DELIVERY_RECEIPT_CHANGED_OR_EFFECTS_UNKNOWN".into());
    }
    let receipt_artifacts: ArtifactManifest = serde_json::from_str(&receipt.8)
        .map_err(|_| "DELIVERY_TRUSTED_ARTIFACT_SNAPSHOT_INVALID")?;
    if receipt_artifacts != *artifacts {
        return Err("DELIVERY_ARTIFACTS_NOT_FROM_CURRENT_WORKER_RECEIPT".into());
    }
    validate_delivery_target(conn, c, artifacts, &plan.5, &plan.6)?;
    let (root, kind): (String, String) = conn
        .query_row(
            "SELECT rootUri,type FROM project WHERE id=?1",
            [&c.project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "DELIVERY_PROJECT_MISSING")?;
    if kind != "code" {
        return Err("DELIVERY_REQUIRES_CODE_PROJECT".into());
    }
    let live = crate::commands::projects::compile_feature_manifest(Path::new(&root), &package.0)?;
    if !live.complete || !live.ready || live.manifest_hash != c.source_manifest_hash {
        return Err("DELIVERY_AUTHORITY_SOURCE_CHANGED_OR_INCOMPLETE".into());
    }
    let all = obligations(conn, c)?;
    let by_id: BTreeMap<_, _> = all.iter().map(|o| (o.id.as_str(), o)).collect();
    for required in &live.obligations {
        let stored = by_id
            .get(required.obligation_id.as_str())
            .ok_or("DELIVERY_AUTHORITY_OBLIGATION_MISSING")?;
        let kind = if required.kind == "scenario" {
            "rule"
        } else {
            required.kind.as_str()
        };
        if stored.owner != required.owner_story_id
            || stored.kind != kind
            || stored.source_hash != required.source_hash
            || stored.item_hash != required.item_hash
        {
            return Err("DELIVERY_AUTHORITY_OBLIGATION_CHANGED_OR_DOWNGRADED".into());
        }
        let disposition: (String, Option<String>) = conn
            .query_row(
                "SELECT disposition,reasonRef FROM execution_work_package_story
            WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3 AND storyId=?4",
                params![c.project_id, c.package_id, c.package_revision, stored.owner],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| "DELIVERY_AUTHORITY_OWNER_NOT_IN_PACKAGE")?;
        if (disposition.0 == "execute" && stored.applicability != "required")
            || (disposition.0 != "execute"
                && (stored.applicability != "notApplicable"
                    || disposition.1.as_deref().is_none_or(|r| r.trim().is_empty())
                    || stored.basis != disposition.1))
        {
            return Err("DELIVERY_AUTHORITY_OBLIGATION_CHANGED_OR_DOWNGRADED".into());
        }
    }
    let own: Vec<_> = all.into_iter().filter(|o| o.owner == story).collect();
    if own.is_empty()
        || !own
            .iter()
            .any(|o| o.kind == "ac" && o.applicability == "required")
    {
        return Err("DELIVERY_REQUIRED_AC_EMPTY".into());
    }
    for o in own.iter().filter(|o| o.applicability == "required") {
        let mapped:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_obligation_mapping WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3
            AND obligationId=?4 AND taskId=?5 AND length(validationItemId)>0 AND length(mappingHash)>0)",params![c.project_id,c.package_id,c.package_revision,o.id,c.task_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !mapped {
            return Err(format!("DELIVERY_OBLIGATION_NOT_MAPPED:{}", o.id));
        }
    }
    Ok(own)
}

/// Bound the current task's live ancestors before worker input validation can
/// recurse into producer delivery. Published revisions are sealed causal leaves
/// and have no execution_dependency edge. Never scan project task history here.
fn validate_dependency_graph(conn: &Connection, project: &str, task: &str) -> Result<(), String> {
    const MAX_TASKS: usize = 2048;
    const MAX_EDGES: usize = 8192;
    const MAX_DEPTH: usize = 64;
    const CHUNK: usize = 128;
    const SCOPE: &str = "DELIVERY_DEPENDENCY_GRAPH_SCOPE_OR_ENDPOINT_INVALID";
    let root: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT projectId,batchId FROM execution_task WHERE id=?1",
            [task],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if !root.is_some_and(|(owner, batch)| owner == project && batch.is_some()) {
        return Err(SCOPE.into());
    }
    let mut nodes = BTreeSet::from([task.to_owned()]);
    let mut frontier = vec![task.to_owned()];
    let mut edges = Vec::new();
    while !frontier.is_empty() {
        let mut next = Vec::new();
        for chunk in frontier.chunks(CHUNK) {
            let slots = std::iter::repeat_n("?", chunk.len())
                .collect::<Vec<_>>()
                .join(",");
            // A valid outgoing edge does not make its consumer an ancestor.
            // Still reject malformed touching outgoing rows: filtering by edge
            // owner or using INNER JOIN here would hide precisely these errors.
            let sql = format!(
                "SELECT 1 FROM execution_dependency d
                LEFT JOIN execution_task p ON p.id=d.predecessorTaskId
                LEFT JOIN execution_task s ON s.id=d.successorTaskId
                WHERE d.predecessorTaskId IN ({slots}) AND
                (d.projectId IS NOT ? OR p.projectId IS NOT ? OR s.projectId IS NOT ?
                 OR p.batchId IS NULL OR s.batchId IS NULL OR p.batchId<>s.batchId) LIMIT 1"
            );
            let mut args: Vec<&str> = chunk.iter().map(String::as_str).collect();
            args.extend([project, project, project]);
            let invalid = conn
                .prepare(&sql)
                .map_err(|e| e.to_string())?
                .exists(rusqlite::params_from_iter(args))
                .map_err(|e| e.to_string())?;
            if invalid {
                return Err(SCOPE.into());
            }
            // Every incoming row counts, including duplicate artifact edges.
            // LIMIT remaining+1 proves exhaustion instead of truncating a graph.
            let remaining = MAX_EDGES - edges.len();
            let sql = format!(
                "SELECT d.projectId,d.predecessorTaskId,d.successorTaskId,
                p.projectId,p.batchId,s.projectId,s.batchId FROM execution_dependency d
                LEFT JOIN execution_task p ON p.id=d.predecessorTaskId
                LEFT JOIN execution_task s ON s.id=d.successorTaskId
                WHERE d.successorTaskId IN ({slots}) LIMIT {}",
                remaining + 1
            );
            let mut statement = conn.prepare(&sql).map_err(|e| e.to_string())?;
            let mut rows = statement
                .query(rusqlite::params_from_iter(chunk))
                .map_err(|e| e.to_string())?;
            while let Some(row) = rows.next().map_err(|e| e.to_string())? {
                let owner: Option<String> = row.get(0).map_err(|e| e.to_string())?;
                let predecessor: Option<String> = row.get(1).map_err(|e| e.to_string())?;
                let successor: Option<String> = row.get(2).map_err(|e| e.to_string())?;
                let p_owner: Option<String> = row.get(3).map_err(|e| e.to_string())?;
                let p_batch: Option<String> = row.get(4).map_err(|e| e.to_string())?;
                let s_owner: Option<String> = row.get(5).map_err(|e| e.to_string())?;
                let s_batch: Option<String> = row.get(6).map_err(|e| e.to_string())?;
                if owner.as_deref() != Some(project)
                    || p_owner.as_deref() != Some(project)
                    || s_owner.as_deref() != Some(project)
                    || p_batch.is_none()
                    || p_batch != s_batch
                {
                    return Err(SCOPE.into());
                }
                let predecessor = predecessor.ok_or(SCOPE)?;
                let successor = successor.ok_or(SCOPE)?;
                if edges.len() == MAX_EDGES {
                    return Err("DELIVERY_DEPENDENCY_GRAPH_BUDGET".into());
                }
                if nodes.insert(predecessor.clone()) {
                    if nodes.len() > MAX_TASKS {
                        return Err("DELIVERY_DEPENDENCY_GRAPH_BUDGET".into());
                    }
                    next.push(predecessor.clone());
                }
                edges.push((predecessor, successor));
            }
        }
        frontier = next;
    }
    let mut degree: BTreeMap<_, usize> = nodes.iter().map(|node| (node.as_str(), 0)).collect();
    let mut children: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (predecessor, successor) in &edges {
        *degree.get_mut(successor.as_str()).ok_or(SCOPE)? += 1;
        children.entry(predecessor).or_default().push(successor);
    }
    let mut pending: Vec<_> = degree
        .iter()
        .filter(|(_, d)| **d == 0)
        .map(|(n, _)| *n)
        .collect();
    let mut depth: BTreeMap<&str, usize> = BTreeMap::new();
    let mut visited = 0;
    while let Some(node) = pending.pop() {
        visited += 1;
        let next_depth = depth.get(node).copied().unwrap_or(0) + 1;
        if next_depth > MAX_DEPTH {
            return Err("DELIVERY_DEPENDENCY_GRAPH_DEPTH_BUDGET".into());
        }
        for &child in children.get(node).into_iter().flatten() {
            let value = depth.entry(child).or_default();
            *value = (*value).max(next_depth);
            let degree = degree.get_mut(child).ok_or(SCOPE)?;
            *degree -= 1;
            if *degree == 0 {
                pending.push(child);
            }
        }
    }
    if visited != nodes.len() {
        return Err("DELIVERY_DEPENDENCY_GRAPH_CYCLE".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VisualConditions {
    pub width: u32,
    pub height: u32,
    pub scale_milli: u32,
    pub theme: String,
    pub fixture_hash: String,
    pub scenario_id: String,
    pub environment_fingerprint: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewInput {
    pub obligation_id: String,
    pub method_ref: String,
    pub outcome: String,
    pub summary: String,
    pub decision_ref: String,
    pub evidence_files: Vec<String>,
    pub design_files: Vec<String>,
    pub software_files: Vec<String>,
    pub design_conditions: Option<VisualConditions>,
    pub software_conditions: Option<VisualConditions>,
    pub open_differences: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EvidencePayload {
    binding_hash: String,
    obligation_id: String,
    method_ref: String,
    outcome: String,
    summary: String,
    origin: String,
    decision_ref: String,
    files: Vec<ArtifactEntry>,
    design_files: Vec<ArtifactEntry>,
    software_files: Vec<ArtifactEntry>,
    design_conditions: Option<VisualConditions>,
    software_conditions: Option<VisualConditions>,
    open_differences: Vec<String>,
    command: Option<CommandProof>,
}
fn method_kind(method: &str) -> Option<&str> {
    match method.split(':').next().unwrap_or("") {
        "command" => Some("command"),
        "visual" => Some("visual"),
        "dynamicVisual" => Some("dynamicVisual"),
        "manual" => Some("manual"),
        "review" => Some("review"),
        _ => None,
    }
}
fn validate_payload(payload: &EvidencePayload, artifacts: &ArtifactManifest) -> Result<(), String> {
    if !matches!(
        payload.outcome.as_str(),
        "passed" | "failed" | "not-run" | "unknown"
    ) || payload.summary.trim().is_empty()
        || payload.summary.len() > 16384
        || payload.open_differences.len() > 128
    {
        return Err("EVIDENCE_RECORD_INVALID".into());
    }
    let kind = method_kind(&payload.method_ref).ok_or("EVIDENCE_METHOD_UNSUPPORTED")?;
    for entry in payload
        .files
        .iter()
        .chain(&payload.design_files)
        .chain(&payload.software_files)
    {
        if file_entry(Path::new(&artifacts.root_uri), &entry.relative_uri)? != *entry {
            return Err("EVIDENCE_FILE_CHANGED".into());
        }
    }
    if payload.outcome != "passed" {
        return Ok(());
    }
    if !payload.open_differences.is_empty() {
        return Err("EVIDENCE_OPEN_DIFFERENCES".into());
    }
    match kind {
        "command" => {
            if payload.origin != "trusted-worker-command" {
                return Err("EVIDENCE_COMMAND_NOT_EXECUTED_BY_TRUSTED_RUNNER".into());
            }
            let command = payload
                .command
                .as_ref()
                .ok_or("EVIDENCE_COMMAND_RECEIPT_MISSING")?;
            if command.verifier_plan_hash.is_none() && !cfg!(test) {
                return Err("EVIDENCE_LEGACY_COMMAND_HAS_NO_INDEPENDENT_VERIFIER_PROOF".into());
            }
            if command_method_ref(&command.spec)? != payload.method_ref
                || command.exit_code != Some(command.spec.expected_exit_code)
                || !command.output_complete
                || !command.tree_stopped
                || command.timed_out
                || command.unknown_side_effects
                || payload.files.len() != 2
            {
                return Err("EVIDENCE_COMMAND_NOT_COMPLETE_SUCCESS".into());
            }
        }
        "visual" | "dynamicVisual" => {
            if payload.origin != "trusted-main-user" || payload.decision_ref.trim().is_empty() {
                return Err("EVIDENCE_VISUAL_REVIEW_NOT_TRUSTED".into());
            }
            let design = payload
                .design_conditions
                .as_ref()
                .ok_or("EVIDENCE_VISUAL_CONDITIONS_MISSING")?;
            if Some(design) != payload.software_conditions.as_ref()
                || design.width == 0
                || design.height == 0
                || design.scale_milli == 0
                || !matches!(design.theme.as_str(), "light" | "dark")
                || design.fixture_hash.is_empty()
                || design.scenario_id.is_empty()
                || design.environment_fingerprint.is_empty()
            {
                return Err("EVIDENCE_VISUAL_CONDITIONS_DIFFER".into());
            }
            let required = if kind == "dynamicVisual" { 3 } else { 1 };
            if payload.design_files.len() < required
                || payload.design_files.len() != payload.software_files.len()
            {
                return Err("EVIDENCE_VISUAL_PAIR_OR_DYNAMIC_SEQUENCE_MISSING".into());
            }
            let mut identities = BTreeSet::new();
            for entry in payload.design_files.iter().chain(&payload.software_files) {
                if entry.bytes == 0 || !identities.insert(entry.relative_uri.as_str()) {
                    return Err("EVIDENCE_VISUAL_PAIR_INVALID".into());
                }
                let extension = Path::new(&entry.relative_uri)
                    .extension()
                    .and_then(|v| v.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "webp") {
                    return Err("EVIDENCE_VISUAL_RESOURCE_NOT_IMAGE".into());
                }
            }
        }
        "manual" | "review" => {
            if payload.origin != "trusted-main-user"
                || payload.decision_ref.trim().is_empty()
                || payload.files.is_empty()
            {
                return Err("EVIDENCE_TRUSTED_REVIEW_OR_FILES_MISSING".into());
            }
            if payload.obligation_id == FINAL_REVIEW {
                let revision = artifacts
                    .workspace_revision
                    .as_ref()
                    .ok_or("EVIDENCE_FINAL_REVIEW_REQUIRES_WORKSPACE_REVISION")?;
                let reviewed: BTreeMap<_, _> = payload
                    .files
                    .iter()
                    .map(|f| (f.relative_uri.as_str(), f))
                    .collect();
                if !reviewed
                    .get(CHANGES_PATCH)
                    .is_some_and(|entry| entry.sha256 == revision.tracked_patch_hash)
                {
                    return Err("EVIDENCE_FINAL_REVIEW_REQUIRES_SEALED_DIFF".into());
                }
                for change in revision.changes.iter().filter(|c| c.untracked) {
                    if reviewed.get(change.relative_uri.as_str()).copied() != change.file.as_ref() {
                        return Err(format!(
                            "EVIDENCE_FINAL_REVIEW_UNTRACKED_FILE_MISSING:{}",
                            change.relative_uri
                        ));
                    }
                }
            }
        }
        _ => return Err("EVIDENCE_METHOD_UNSUPPORTED".into()),
    }
    Ok(())
}
fn expected_method(own: &[Obligation], id: &str) -> Result<String, String> {
    if id == FINAL_REVIEW {
        return Ok("review:final-diff".into());
    }
    own.iter()
        .find(|o| o.id == id && o.applicability == "required")
        .and_then(|o| o.method.clone())
        .filter(|method| id != "UI-SCROLL-001" || method_kind(method) == Some("dynamicVisual"))
        .ok_or_else(|| "EVIDENCE_OBLIGATION_OR_METHOD_NOT_IN_CONFIRMED_SCOPE".into())
}
fn append_evidence(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    payload: &EvidencePayload,
) -> Result<String, String> {
    ensure_schema(conn)?;
    let own = validate_current(conn, c, a)?;
    if expected_method(&own, &payload.obligation_id)? != payload.method_ref
        || payload.binding_hash != binding_hash(c, a)?
    {
        return Err("EVIDENCE_BINDING_OR_METHOD_MISMATCH".into());
    }
    validate_payload(payload, a)?;
    if method_kind(&payload.method_ref).is_some_and(|k| matches!(k, "visual" | "dynamicVisual"))
        && payload
            .design_conditions
            .as_ref()
            .map(|v| v.environment_fingerprint.as_str())
            != Some(c.environment_fingerprint.as_str())
    {
        return Err("EVIDENCE_VISUAL_ENVIRONMENT_CHANGED".into());
    }
    let text = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let digest = hash(text.as_bytes());
    let old:Option<String>=conn.query_row("SELECT id FROM execution_delivery_evidence WHERE projectId=?1 AND taskId=?2 AND bindingHash=?3 AND obligationId=?4 AND evidenceHash=?5",
        params![c.project_id,c.task_id,payload.binding_hash,payload.obligation_id,digest],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(id) = old {
        return Ok(id);
    }
    let id = crate::models::new_id("delivery-evidence");
    conn.execute("INSERT INTO execution_delivery_evidence(id,projectId,taskId,attemptId,taskFence,bindingHash,obligationId,methodRef,outcome,evidenceHash,summary,logUri,logHash,payloadJson,createdAt)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",params![id,c.project_id,c.task_id,c.attempt_id,c.task_fence,payload.binding_hash,payload.obligation_id,payload.method_ref,payload.outcome,digest,payload.summary,payload.files.first().map(|f|&f.relative_uri),payload.files.first().map(|f|&f.sha256),text,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    Ok(id)
}
/// Only the trusted host calls this service; it is never an AI tool.
pub(crate) fn record_review(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    input: &ReviewInput,
) -> Result<String, String> {
    if method_kind(&input.method_ref) == Some("command") {
        return Err("USER_JSON_CANNOT_SIGN_COMMAND_EXECUTION".into());
    }
    let read = |names: &[String]| -> Result<Vec<ArtifactEntry>, String> {
        if names.len() > 64 {
            return Err("EVIDENCE_FILE_COUNT_EXCEEDED".into());
        }
        names
            .iter()
            .map(|n| file_entry(Path::new(&a.root_uri), n))
            .collect()
    };
    let files = if input.obligation_id == FINAL_REVIEW && input.outcome == "passed" {
        let sealed: BTreeMap<_, _> = a
            .files
            .iter()
            .map(|f| (f.relative_uri.as_str(), f))
            .collect();
        let mut paths = BTreeSet::new();
        input
            .evidence_files
            .iter()
            .map(|name| {
                if !paths.insert(name.as_str()) {
                    return Err("EVIDENCE_DUPLICATE_REVIEW_FILE".into());
                }
                sealed
                    .get(name.as_str())
                    .map(|entry| (*entry).clone())
                    .ok_or_else(|| "EVIDENCE_FINAL_REVIEW_FILE_NOT_SEALED".into())
            })
            .collect::<Result<Vec<_>, String>>()?
    } else {
        read(&input.evidence_files)?
    };
    append_evidence(
        conn,
        c,
        a,
        &EvidencePayload {
            binding_hash: binding_hash(c, a)?,
            obligation_id: input.obligation_id.clone(),
            method_ref: input.method_ref.clone(),
            outcome: input.outcome.clone(),
            summary: input.summary.clone(),
            origin: "trusted-main-user".into(),
            decision_ref: input.decision_ref.clone(),
            files,
            design_files: read(&input.design_files)?,
            software_files: read(&input.software_files)?,
            design_conditions: input.design_conditions.clone(),
            software_conditions: input.software_conditions.clone(),
            open_differences: input.open_differences.clone(),
            command: None,
        },
    )
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommandSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd_relative: String,
    pub timeout_ms: u64,
    pub expected_exit_code: i32,
}
pub fn command_method_ref(spec: &CommandSpec) -> Result<String, String> {
    Ok(format!("command:{}", json_hash(spec)?))
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CommandProof {
    spec: CommandSpec,
    exit_code: Option<i32>,
    output_complete: bool,
    tree_stopped: bool,
    timed_out: bool,
    unknown_side_effects: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    verifier_plan_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supervision: Option<CommandSupervision>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CommandSupervision {
    pub started_at: i64,
    pub workload_started_at: i64,
    pub tree_stopped_at: i64,
    pub tree_stop_elapsed_ms: u64,
}
pub(crate) struct CommandCapture {
    pub exit_code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub output_complete: bool,
    pub tree_stopped: bool,
    pub timed_out: bool,
    pub unknown_side_effects: bool,
    pub supervision: Option<CommandSupervision>,
}
/// Implemented by the already authorized sandbox host, never by model JSON.
#[cfg(test)]
pub(crate) trait CheckedCommandExecutor {
    fn run(&mut self, root: &Path, spec: &CommandSpec) -> Result<CommandCapture, String>;
}
fn write_log(root: &Path, relative: &str, bytes: &[u8]) -> Result<ArtifactEntry, String> {
    let root = checked_root(root)?;
    let directory = root.join(".nestcraft-verification");
    match fs::create_dir(&directory) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.to_string()),
    }
    let meta = fs::symlink_metadata(&directory).map_err(|e| e.to_string())?;
    if !ordinary(&meta) || !meta.is_dir() {
        return Err("EVIDENCE_LOG_DIRECTORY_NOT_ORDINARY".into());
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join(relative))
        .map_err(|e| e.to_string())?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    file_entry(&root, relative)
}
#[cfg(test)]
fn claim_command(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    id: &str,
    spec: &CommandSpec,
) -> Result<Option<String>, String> {
    // The claim must be durable before dispatch. A caller's enclosing transaction
    // could roll it back after the command ran, allowing an unsafe replay.
    if !conn.is_autocommit() {
        return Err("COMMAND_REQUIRES_AUTOCOMMIT_CONNECTION".into());
    }
    ensure_schema(conn)?;
    let own = validate_current(conn, c, a)?;
    let method = command_method_ref(spec)?;
    if expected_method(&own, id)? != method {
        return Err("COMMAND_NOT_CONFIRMED_METHOD".into());
    }
    if spec.program.trim().is_empty()
        || spec.program.contains('\0')
        || spec.args.len() > 128
        || spec.args.iter().any(|v| v.contains('\0'))
        || spec.timeout_ms == 0
        || spec.timeout_ms > 1800000
    {
        return Err("COMMAND_SPEC_INVALID".into());
    }
    if !spec.cwd_relative.is_empty() {
        let mut current = checked_root(Path::new(&a.root_uri))?;
        for part in parts(&spec.cwd_relative)? {
            current.push(part);
            let meta = fs::symlink_metadata(&current).map_err(|e| e.to_string())?;
            if !ordinary(&meta) || !meta.is_dir() {
                return Err("COMMAND_CWD_ESCAPE_OR_LINK".into());
            }
        }
    }
    let binding = binding_hash(c, a)?;
    let claimed=conn.execute("INSERT OR IGNORE INTO execution_delivery_command(projectId,taskId,bindingHash,obligationId,methodRef,state,createdAt)
        SELECT ?1,?2,?3,?4,?5,'started',?6 WHERE NOT EXISTS (SELECT 1 FROM execution_delivery_command
            WHERE projectId=?1 AND taskId=?2 AND state IN ('started','unknown'))",params![c.project_id,c.task_id,binding,id,method,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    if claimed != 1 {
        let existing:Option<(String,Option<String>)>=conn.query_row("SELECT state,evidenceId FROM execution_delivery_command
            WHERE projectId=?1 AND taskId=?2 AND bindingHash=?3 AND obligationId=?4 AND methodRef=?5",params![c.project_id,c.task_id,binding,id,method],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
        if let Some((state, evidence)) = existing {
            if matches!(state.as_str(), "passed" | "failed") {
                return evidence
                    .map(Some)
                    .ok_or_else(|| "COMMAND_RECEIPT_INCOMPLETE_NO_REPLAY".into());
            }
        }
        return Err("COMMAND_RESULT_UNKNOWN_NO_REPLAY".into());
    }
    Ok(None)
}

#[cfg(test)]
pub(crate) fn run_command_evidence(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    id: &str,
    spec: &CommandSpec,
    executor: &mut dyn CheckedCommandExecutor,
) -> Result<String, String> {
    if let Some(evidence) = claim_command(conn, c, a, id, spec)? {
        return Ok(evidence);
    }
    let binding = binding_hash(c, a)?;
    let method = command_method_ref(spec)?;
    let capture = match executor.run(Path::new(&a.root_uri), spec) {
        Ok(capture) => capture,
        Err(error) => {
            conn.execute("UPDATE execution_delivery_command SET state='unknown',error=?6 WHERE projectId=?1 AND taskId=?2 AND bindingHash=?3 AND obligationId=?4 AND methodRef=?5",
                params![c.project_id,c.task_id,binding,id,method,error]).map_err(|e|e.to_string())?;
            return Err(format!("COMMAND_EXECUTION_UNKNOWN_NO_REPLAY:{error}"));
        }
    };
    let settlement =
        rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
    let evidence = settle_command_in(&settlement, c, a, id, spec, &capture, None)?;
    settlement.commit().map_err(|e| e.to_string())?;
    Ok(evidence)
}
fn settle_command_in(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    id: &str,
    spec: &CommandSpec,
    capture: &CommandCapture,
    verifier_plan_hash: Option<&str>,
) -> Result<String, String> {
    if capture.stdout.len() > MAX_LOG || capture.stderr.len() > MAX_LOG {
        return Err("COMMAND_OUTPUT_BUDGET_EXCEEDED_NOT_COMPLETE".into());
    }
    let log_id = crate::models::new_id("verification");
    let files = vec![
        write_log(
            Path::new(&a.root_uri),
            &format!(".nestcraft-verification/{log_id}.stdout.log"),
            &capture.stdout,
        )?,
        write_log(
            Path::new(&a.root_uri),
            &format!(".nestcraft-verification/{log_id}.stderr.log"),
            &capture.stderr,
        )?,
    ];
    let outcome = if capture.unknown_side_effects || !capture.tree_stopped {
        "unknown"
    } else if capture.output_complete
        && !capture.timed_out
        && capture.exit_code == Some(spec.expected_exit_code)
    {
        "passed"
    } else {
        "failed"
    };
    let binding = binding_hash(c, a)?;
    let method = command_method_ref(spec)?;
    let evidence = append_evidence(
        conn,
        c,
        a,
        &EvidencePayload {
            binding_hash: binding.clone(),
            obligation_id: id.into(),
            method_ref: method.clone(),
            outcome: outcome.into(),
            summary: format!(
                "实际退出 {:?}，完整输出={}，整树停止={}",
                capture.exit_code, capture.output_complete, capture.tree_stopped
            ),
            origin: "trusted-worker-command".into(),
            decision_ref: String::new(),
            files,
            design_files: vec![],
            software_files: vec![],
            design_conditions: None,
            software_conditions: None,
            open_differences: vec![],
            command: Some(CommandProof {
                spec: spec.clone(),
                exit_code: capture.exit_code,
                output_complete: capture.output_complete,
                tree_stopped: capture.tree_stopped,
                timed_out: capture.timed_out,
                unknown_side_effects: capture.unknown_side_effects,
                verifier_plan_hash: verifier_plan_hash.map(str::to_owned),
                supervision: capture.supervision.clone(),
            }),
        },
    )?;
    if let Some(plan_hash) = verifier_plan_hash {
        let valid:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_verifier_launch WHERE planHash=?1 AND state='started')",[plan_hash],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !valid {
            return Err("VERIFIER_SETTLEMENT_CLAIM_MISSING".into());
        }
    } else {
        let settled=conn.execute("UPDATE execution_delivery_command SET state=?6,evidenceId=?7 WHERE projectId=?1 AND taskId=?2 AND bindingHash=?3 AND obligationId=?4 AND methodRef=?5 AND state='started'",
        params![c.project_id,c.task_id,binding,id,method,outcome,evidence]).map_err(|e|e.to_string())?;
        if settled != 1 {
            return Err("COMMAND_SETTLEMENT_CLAIM_MISSING".into());
        }
    }
    Ok(evidence)
}

fn evidence_for(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    id: &str,
    method: &str,
) -> Result<(String, Vec<String>, Vec<String>), String> {
    let binding = binding_hash(c, a)?;
    let mut statement=conn.prepare("SELECT id,methodRef,outcome,evidenceHash,payloadJson FROM execution_delivery_evidence
        WHERE projectId=?1 AND taskId=?2 AND bindingHash=?3 AND obligationId=?4 AND attemptId=?5 AND taskFence=?6 ORDER BY createdAt DESC,rowid DESC LIMIT 1").map_err(|e|e.to_string())?;
    let row: Option<(String, String, String, String, String)> = statement
        .query_row(
            params![
                c.project_id,
                c.task_id,
                binding,
                id,
                c.attempt_id,
                c.task_fence
            ],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((eid, stored_method, outcome, digest, text)) = row else {
        return Ok((
            "not-run".into(),
            vec![],
            vec![format!("EVIDENCE_MISSING:{id}")],
        ));
    };
    let checked: Result<(), String> = (|| {
        if hash(text.as_bytes()) != digest || stored_method != method {
            return Err("EVIDENCE_RECORD_TAMPERED_OR_METHOD_CHANGED".into());
        }
        let payload: EvidencePayload =
            serde_json::from_str(&text).map_err(|_| "EVIDENCE_PAYLOAD_INVALID")?;
        if payload.binding_hash != binding
            || payload.obligation_id != id
            || payload.method_ref != method
            || payload.outcome != outcome
        {
            return Err("EVIDENCE_RECORD_IDENTITY_MISMATCH".into());
        }
        validate_payload(&payload, a)?;
        if method_kind(method) == Some("command") {
            if let Some(plan_hash) = payload
                .command
                .as_ref()
                .and_then(|p| p.verifier_plan_hash.as_deref())
            {
                verifier::validate_settled_proof(conn, plan_hash, &eid, c, &binding)?;
            } else {
                let settled: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM execution_delivery_command WHERE projectId=?1 AND taskId=?2
                    AND bindingHash=?3 AND obligationId=?4 AND methodRef=?5 AND evidenceId=?6
                    AND state=?7 AND state IN ('passed','failed','unknown'))",
                    params![c.project_id, c.task_id, binding, id, method, eid, outcome],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
                if !settled {
                    return Err("EVIDENCE_COMMAND_SETTLEMENT_MISSING_OR_MISMATCHED".into());
                }
            }
        }
        if method_kind(method).is_some_and(|k| matches!(k, "visual" | "dynamicVisual"))
            && payload
                .design_conditions
                .as_ref()
                .map(|v| v.environment_fingerprint.as_str())
                != Some(c.environment_fingerprint.as_str())
        {
            return Err("EVIDENCE_VISUAL_ENVIRONMENT_CHANGED".into());
        }
        Ok(())
    })();
    if let Err(error) = checked {
        return Ok(("invalid".into(), vec![eid], vec![format!("{error}:{id}")]));
    }
    let blockers = if outcome == "passed" {
        vec![]
    } else {
        vec![format!("EVIDENCE_NOT_PASSED:{id}:{outcome}")]
    };
    Ok((outcome, vec![eid], blockers))
}
pub fn assess_task_delivery(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    process_exit_code: Option<i32>,
    unknown_side_effects: bool,
) -> Result<DeliveryAssessment, String> {
    ensure_schema(conn)?;
    let report = assess_current(conn, c, a, process_exit_code, unknown_side_effects)?;
    let text = serde_json::to_string(&report).map_err(|e| e.to_string())?;
    conn.execute("INSERT OR IGNORE INTO execution_delivery_report(id,projectId,taskId,bindingHash,reportHash,reportJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![crate::models::new_id("delivery-report"),c.project_id,c.task_id,report.binding_hash,hash(text.as_bytes()),text,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    Ok(report)
}
fn assess_current(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
    process_exit_code: Option<i32>,
    unknown_side_effects: bool,
) -> Result<DeliveryAssessment, String> {
    let mut report = DeliveryAssessment {
        binding_hash: binding_hash(c, a)?,
        artifact_manifest_hash: a.manifest_hash.clone(),
        technical_ready: false,
        story_status: "验证中".into(),
        blockers: vec![],
        obligations: vec![],
    };
    if process_exit_code != Some(0) {
        report.blockers.push("PROCESS_NOT_SUCCESSFUL".into());
    }
    if unknown_side_effects {
        report.blockers.push("SIDE_EFFECTS_UNKNOWN".into());
    }
    let unresolved: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_delivery_command
        WHERE projectId=?1 AND taskId=?2 AND state IN ('started','unknown'))",
            params![c.project_id, c.task_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if unresolved {
        report
            .blockers
            .push("COMMAND_RESULT_UNKNOWN_NO_REPLAY".into());
    }
    if verifier::table_present(conn, "execution_verifier_launch")? {
        let unresolved:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_verifier_launch l JOIN execution_verifier_plan p ON p.planHash=l.planHash WHERE p.projectId=?1 AND p.taskId=?2 AND l.state IN ('started','unknown'))",params![c.project_id,c.task_id],|row|row.get(0)).map_err(|e|e.to_string())?;
        if unresolved {
            report
                .blockers
                .push("VERIFIER_RESULT_UNKNOWN_NO_REPLAY".into());
        }
    }
    match validate_current(conn, c, a) {
        Err(error) => report.blockers.push(error),
        Ok(own) => {
            for o in own {
                let mut item = ObligationAssessment {
                    obligation_id: o.id.clone(),
                    kind: o.kind,
                    applicability: o.applicability.clone(),
                    method_ref: o.method.clone(),
                    outcome: "not-run".into(),
                    evidence_ids: vec![],
                    blockers: vec![],
                };
                match o.applicability.as_str() {
                    "notApplicable" if o.basis.as_deref().is_some_and(|b| !b.trim().is_empty()) => {
                        item.outcome = "not-applicable".into()
                    }
                    "optional" => item.outcome = "optional-not-gated".into(),
                    "required" => match o.method {
                        Some(method)
                            if method_kind(&method).is_some()
                                && (o.id != "UI-SCROLL-001"
                                    || method_kind(&method) == Some("dynamicVisual")) =>
                        {
                            let (outcome, ids, blockers) =
                                evidence_for(conn, c, a, &o.id, &method)?;
                            item.outcome = outcome;
                            item.evidence_ids = ids;
                            item.blockers = blockers;
                        }
                        _ => item
                            .blockers
                            .push(format!("EVIDENCE_METHOD_MISSING_OR_UNSUPPORTED:{}", o.id)),
                    },
                    _ => item
                        .blockers
                        .push(format!("OBLIGATION_APPLICABILITY_INVALID:{}", o.id)),
                }
                report.blockers.extend(item.blockers.clone());
                report.obligations.push(item);
            }
            let (_, _, blockers) = evidence_for(conn, c, a, FINAL_REVIEW, "review:final-diff")?;
            report.blockers.extend(blockers);
        }
    }
    report.blockers.sort();
    report.blockers.dedup();
    report.technical_ready = report.blockers.is_empty();
    if report.technical_ready {
        report.story_status = "待验收".into();
    }
    Ok(report)
}
pub(crate) fn current_snapshot(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<(DeliveryContext, ArtifactManifest, Option<i32>, bool), String> {
    let row:(String,i64,String,i64,String,String,String,String,Option<i32>,bool)=conn.query_row("SELECT r.attemptId,r.taskFence,r.packageId,r.packageRevision,r.planHash,r.sourceManifestHash,r.baseline,r.artifactJson,r.exitCode,r.unknownSideEffects<>0
        FROM execution_worker_receipt r JOIN execution_task t ON t.id=r.taskId AND t.projectId=r.projectId AND t.currentAttemptId=r.attemptId AND t.fencingToken=r.taskFence
        WHERE r.projectId=?1 AND r.taskId=?2 ORDER BY r.createdAt DESC,r.rowid DESC LIMIT 1",params![project,task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?))).map_err(|_|"DELIVERY_CURRENT_ARTIFACT_SNAPSHOT_MISSING")?;
    let plan:(String,String,String,String)=conn.query_row("SELECT requirementHash,acHash,designHash,capabilityManifestHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 AND planHash=?3",params![project,task,row.4],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|"DELIVERY_CURRENT_PLAN_MISSING")?;
    let context = DeliveryContext {
        project_id: project.into(),
        task_id: task.into(),
        attempt_id: row.0,
        task_fence: row.1,
        package_id: row.2,
        package_revision: row.3,
        plan_hash: row.4,
        source_manifest_hash: row.5,
        consumed_baseline: row.6,
        requirement_hash: plan.0,
        ac_hash: plan.1,
        design_hash: plan.2,
        environment_fingerprint: plan.3,
    };
    let artifacts: ArtifactManifest =
        serde_json::from_str(&row.7).map_err(|_| "DELIVERY_ARTIFACT_SNAPSHOT_INVALID")?;
    Ok((context, artifacts, row.8, row.9))
}
/// Reassessment is live; a persisted successful report is never a current authorization.
pub(crate) fn checked_evidence_candidate(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<(DeliveryContext, ArtifactManifest), String> {
    let (context, artifacts, exit, unknown) = current_snapshot(conn, project, task)?;
    if exit != Some(0) || unknown {
        return Err("EVIDENCE_CANDIDATE_WORKER_NOT_SETTLED".into());
    }
    validate_current(conn, &context, &artifacts)?;
    Ok((context, artifacts))
}

/// Import only evidence that the original delivery/verifier can validate now.
pub(crate) fn checked_evidence_reference(
    conn: &Connection,
    context: &DeliveryContext,
    artifacts: &ArtifactManifest,
    obligation: &str,
    method: &str,
) -> Result<(String, Vec<String>), String> {
    validate_current(conn, context, artifacts)?;
    let (outcome, ids, blockers) = evidence_for(conn, context, artifacts, obligation, method)?;
    if ids.is_empty()
        || !matches!(
            outcome.as_str(),
            "passed" | "failed" | "not-run" | "unknown"
        )
    {
        return Err(blockers.join(";"));
    }
    Ok((outcome, ids))
}

pub fn query_task_delivery(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<DeliveryAssessment, String> {
    let (c, a, exit, unknown) = current_snapshot(conn, project, task)?;
    assess_current(conn, &c, &a, exit, unknown)
}

/// Host-only service: a status flag or caller-supplied revision never signs an artifact.
pub fn resolve_verified_artifact(
    conn: &Connection,
    project: &str,
    producer_task: &str,
    artifact_key: &str,
    expected_revision: Option<&str>,
) -> Result<VerifiedArtifactRevision, String> {
    if !valid_artifact_key(artifact_key) || expected_revision.is_some_and(|v| !valid_revision(v)) {
        return Err("ARTIFACT_KEY_OR_EXPECTED_REVISION_INVALID".into());
    }
    ensure_schema(conn)?;
    let succeeded: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_task WHERE projectId=?1 AND id=?2 AND status='succeeded' AND stopPending=0)",
        params![project,producer_task], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    if !succeeded {
        return Err("ARTIFACT_PREDECESSOR_NOT_SUCCEEDED".into());
    }
    let (c, a, exit, unknown) = current_snapshot(conn, project, producer_task)?;
    let assessment = assess_current(conn, &c, &a, exit, unknown)?;
    if !assessment.technical_ready {
        return Err(format!(
            "ARTIFACT_PREDECESSOR_NOT_VERIFIED:{}",
            assessment.blockers.join(",")
        ));
    }
    let (story, outputs) = declared_outputs(conn, &c)?;
    let declaration = outputs
        .get(artifact_key)
        .ok_or("ARTIFACT_KEY_NOT_DECLARED")?;
    let mut revision = VerifiedArtifactRevision {
        revision_id: String::new(),
        producer_story_id: story,
        artifact_key: artifact_key.into(),
        declaration_hash: json_hash(declaration)?,
        file: declared_file(&a, declaration)?,
        context: c,
        delivery_binding_hash: assessment.binding_hash,
    };
    revision.revision_id = json_hash(&("logical-artifact-revision-v1", &revision))?;
    if expected_revision.is_some_and(|v| v != revision.revision_id) {
        return Err("ARTIFACT_EXPECTED_REVISION_CHANGED".into());
    }
    let payload = serde_json::to_string(&revision).map_err(|e| e.to_string())?;
    let prior: Option<String> = conn
        .query_row(
            "SELECT payloadJson FROM execution_artifact_revision WHERE revisionId=?1",
            [&revision.revision_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(prior) = prior {
        if prior != payload {
            return Err("ARTIFACT_REVISION_RECORD_CONFLICT".into());
        }
    }
    Ok(revision)
}

/// Registration belongs to an explicit consumption freeze. Delayed validation
/// and read-only task queries may resolve a current revision without writing it.
fn register_artifact_revision(
    conn: &Connection,
    revision: &VerifiedArtifactRevision,
) -> Result<(), String> {
    let payload = serde_json::to_string(revision).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR IGNORE INTO execution_artifact_revision VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            revision.revision_id,
            revision.context.project_id,
            revision.context.task_id,
            revision.producer_story_id,
            revision.artifact_key,
            revision.delivery_binding_hash,
            payload,
            crate::models::now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;
    let prior: String = conn
        .query_row(
            "SELECT payloadJson FROM execution_artifact_revision WHERE revisionId=?1",
            [&revision.revision_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if prior != payload {
        return Err("ARTIFACT_REVISION_RECORD_CONFLICT".into());
    }
    Ok(())
}

/// Freeze metadata for a real dependency. FEAT-019 must still install/consume the
/// exact file revision and recheck this service at its execution boundaries.
pub fn freeze_artifact_consumption(
    conn: &Connection,
    project: &str,
    consumer_task: &str,
    consumer_plan_hash: &str,
    producer_task: &str,
    artifact_key: &str,
    expected_revision: Option<&str>,
) -> Result<VerifiedArtifactRevision, String> {
    if producer_task == consumer_task {
        return Err("ARTIFACT_SELF_CONSUMPTION_FORBIDDEN".into());
    }
    let latest: Option<String> = conn.query_row(
        "SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
        params![project,consumer_task], |r| r.get(0),
    ).optional().map_err(|e| e.to_string())?;
    if latest.as_deref() != Some(consumer_plan_hash) {
        return Err("ARTIFACT_CONSUMER_PLAN_UNAUTHORIZED_OR_STALE".into());
    }
    let authorized: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_task t
         JOIN execution_plan p ON p.projectId=t.projectId AND p.taskId=t.id
         JOIN execution_plan_authorization a ON a.projectId=p.projectId AND a.planHash=p.planHash
         JOIN execution_work_package_story ws ON ws.projectId=t.projectId AND ws.storyId=t.storyId AND ws.featureId=t.featureId
         JOIN execution_work_package w ON w.projectId=ws.projectId AND w.id=ws.packageId AND w.revision=ws.packageRevision AND w.featureId=ws.featureId
         WHERE t.projectId=?1 AND t.id=?2 AND p.planHash=?3 AND p.requirementHash=w.sourceManifestHash
         AND ws.disposition='execute' AND w.state='confirmed' AND t.stopPending=0
         AND t.status IN ('queued','waiting_dependency','preparing','running')
         AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt>?4)
         AND length(a.actorRef)>0 AND length(a.source)>0 AND length(a.scope)>0)",
        params![project,consumer_task,consumer_plan_hash,crate::models::now_ms()], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    if !authorized {
        return Err("ARTIFACT_CONSUMER_PLAN_UNAUTHORIZED_OR_STALE".into());
    }
    let edge: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_dependency WHERE projectId=?1 AND predecessorTaskId=?2 AND successorTaskId=?3 AND requiredArtifactKey=?4)",
        params![project,producer_task,consumer_task,artifact_key], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    if !edge {
        return Err("ARTIFACT_CONSUMER_DEPENDENCY_MISSING".into());
    }
    let revision = resolve_verified_artifact(
        conn,
        project,
        producer_task,
        artifact_key,
        expected_revision,
    )?;
    let (story, feature, root, source_hash): (String,String,String,String) = conn.query_row(
        "SELECT t.storyId,t.featureId,p.rootUri,e.requirementHash FROM execution_task t JOIN project p ON p.id=t.projectId JOIN execution_plan e ON e.projectId=t.projectId AND e.taskId=t.id WHERE t.projectId=?1 AND t.id=?2 AND e.planHash=?3",
        params![project,consumer_task,consumer_plan_hash], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).map_err(|_| "ARTIFACT_CONSUMER_SOURCE_MISSING")?;
    let live = crate::commands::projects::compile_feature_manifest(Path::new(&root), &feature)?;
    if !live.complete || !live.ready || live.manifest_hash != source_hash {
        return Err("ARTIFACT_CONSUMER_SOURCE_CHANGED_OR_INCOMPLETE".into());
    }
    let source = live
        .stories
        .iter()
        .find(|s| s.node.as_ref().is_some_and(|n| n.entity_id == story))
        .ok_or("ARTIFACT_CONSUMER_SOURCE_MISSING")?;
    let declared: Vec<_> = source
        .scenarios
        .iter()
        .flat_map(|s| &s.artifact_dependencies)
        .filter(|d| {
            d.predecessor_story_id == revision.producer_story_id && d.artifact_key == artifact_key
        })
        .collect();
    if declared.is_empty()
        || declared
            .iter()
            .any(|d| d.expected_revision.as_deref() != expected_revision)
    {
        return Err("ARTIFACT_CONSUMER_DEPENDENCY_NOT_IN_CURRENT_SOURCE".into());
    }
    register_artifact_revision(conn, &revision)?;
    let payload = serde_json::to_string(&revision).map_err(|e| e.to_string())?;
    let prior: Option<(Option<String>,String,String)> = conn.query_row(
        "SELECT expectedRevision,actualRevisionId,payloadJson FROM execution_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 AND predecessorTaskId=?4 AND artifactKey=?5",
        params![project,consumer_task,consumer_plan_hash,producer_task,artifact_key], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional().map_err(|e| e.to_string())?;
    if let Some((expected, actual, prior)) = prior {
        if expected.as_deref() != expected_revision
            || actual != revision.revision_id
            || prior != payload
        {
            return Err("ARTIFACT_CONSUMPTION_IMMUTABLE_NEW_PLAN_REQUIRED".into());
        }
    } else {
        conn.execute(
            "INSERT INTO execution_artifact_consumption VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                project,
                consumer_task,
                consumer_plan_hash,
                producer_task,
                artifact_key,
                expected_revision,
                revision.revision_id,
                payload,
                crate::models::now_ms()
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(revision)
}
#[tauri::command]
pub fn execution_delivery_get(
    project_id: String,
    task_id: String,
) -> Result<DeliveryAssessment, String> {
    let guard = crate::db::conn()?;
    query_task_delivery(
        guard.as_ref().ok_or("db not initialized")?,
        &project_id,
        &task_id,
    )
}
/// Trusted main-window IPC, not an AI tool; no new UI is implemented in this package.
#[tauri::command]
pub fn execution_delivery_review(
    window: tauri::WebviewWindow,
    project_id: String,
    task_id: String,
    expected_binding_hash: String,
    input: ReviewInput,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("DELIVERY_REVIEW_REQUIRES_TRUSTED_MAIN_WINDOW".into());
    }
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let (c, a, _, unknown) = current_snapshot(conn, &project_id, &task_id)?;
    if unknown || binding_hash(&c, &a)? != expected_binding_hash {
        return Err("DELIVERY_REVIEW_STALE_BINDING_OR_UNKNOWN_EFFECTS".into());
    }
    record_review(conn, &c, &a, &input)
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) struct Fixture {
        pub(super) conn: Connection,
        pub(super) root: PathBuf,
        pub(super) worktree: PathBuf,
        pub(super) c: DeliveryContext,
        pub(super) a: ArtifactManifest,
        pub(super) ids: Vec<String>,
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.root.parent().unwrap());
        }
    }
    fn fixture_git(root: &Path, args: &[&str]) -> Vec<u8> {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    }
    fn write_patch(root: &Path) {
        fs::write(
            root.join(CHANGES_PATCH),
            fixture_git(root, &["diff", "--binary", "HEAD"]),
        )
        .unwrap();
    }
    fn reseal(f: &mut Fixture, paths: &[&str]) {
        f.a = snapshot_artifacts(
            &f.worktree,
            &paths.iter().map(|p| (*p).to_string()).collect::<Vec<_>>(),
        )
        .unwrap();
        f.conn
            .execute(
                "UPDATE execution_worker_receipt SET artifactJson=?1",
                [serde_json::to_string(&f.a).unwrap()],
            )
            .unwrap();
    }
    pub(super) fn fixture() -> Fixture {
        fixture_declared(false)
    }
    pub(super) fn fixture_declared(declared: bool) -> Fixture {
        let base = std::env::temp_dir().join(crate::models::new_id("delivery-test"));
        let root = base.join("project");
        let worktree = base.join("worker");
        for directory in [
            "docs/Plan/Epic",
            "docs/Plan/Feature",
            "docs/Plan/Story",
            "docs/LLD",
        ] {
            fs::create_dir_all(root.join(directory)).unwrap();
        }
        fs::create_dir_all(&worktree).unwrap();
        fs::write(root.join("AGENTS.md"), "# Test execution rules\n").unwrap();
        fs::write(
            root.join("docs/LLD/fixture.md"),
            "# Frozen service design\n",
        )
        .unwrap();
        fs::write(
            root.join("docs/Plan/Epic/EPIC-001.md"),
            "---\nid: EPIC-001\ntype: epic\n---\n# Goal\n",
        )
        .unwrap();
        fs::write(
            root.join("docs/Plan/Feature/FEAT-001.md"),
            "---\nid: FEAT-001\ntype: feature\nparent: EPIC-001\n---\n# Capability\n",
        )
        .unwrap();
        let story = r#"---
id: STORY-001
type: story
parent: FEAT-001
status: 待确认
---
# Story
AC-STORY-001-01: observable result
```requirement-scenarios
[{"id":"SC-STORY-001-01","title":"normal","kind":"normal","given":"valid scope","when":"verify","then":"bound evidence","acceptanceCriteria":["AC-STORY-001-01"],"design":{"ui":{"refs":[],"notApplicable":"backend only"},"lld":{"refs":["docs/LLD/fixture.md"],"notApplicable":null},"db":{"refs":[],"notApplicable":"reuse schema"}},"implementationRefs":[],"verification":{"method":"isolated test","status":"not-run","evidenceRefs":[]},"provenance":"explicit"}]
```
"#;
        let story = if declared {
            story.replace("\"implementationRefs\":[]", "\"artifactOutputs\":[{\"artifactKey\":\"report.final\",\"relativeUri\":\"artifact.txt\",\"allowEmpty\":false},{\"artifactKey\":\"report.second\",\"relativeUri\":\"second.txt\",\"allowEmpty\":false}],\"implementationRefs\":[]")
        } else {
            story.into()
        };
        fs::write(root.join("docs/Plan/Story/STORY-001.md"), &story).unwrap();
        if declared {
            let consumer = story.replace("STORY-001", "STORY-002")
                .replace("\"artifactOutputs\":[{\"artifactKey\":\"report.final\",\"relativeUri\":\"artifact.txt\",\"allowEmpty\":false},{\"artifactKey\":\"report.second\",\"relativeUri\":\"second.txt\",\"allowEmpty\":false}]",
                    "\"artifactDependencies\":[{\"predecessorStoryId\":\"STORY-001\",\"artifactKey\":\"report.final\"},{\"predecessorStoryId\":\"STORY-001\",\"artifactKey\":\"report.second\"}]");
            fs::write(root.join("docs/Plan/Story/STORY-002.md"), consumer).unwrap();
        }
        fixture_git(&worktree, &["init", "-q"]);
        fs::write(worktree.join("tracked.txt"), "before").unwrap();
        fixture_git(&worktree, &["add", "tracked.txt"]);
        fixture_git(
            &worktree,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=.git/fixture-none",
                "commit",
                "-qm",
                "fixture",
            ],
        );
        fs::write(worktree.join("artifact.txt"), "actual immutable artifact").unwrap();
        fs::create_dir(worktree.join(".nestcraft-evidence")).unwrap();
        write_patch(&worktree);
        let a =
            snapshot_artifacts(&worktree, &["artifact.txt".into(), CHANGES_PATCH.into()]).unwrap();
        let a = if declared {
            fs::write(worktree.join("second.txt"), "second actual output").unwrap();
            snapshot_artifacts(
                &worktree,
                &[
                    "artifact.txt".into(),
                    "second.txt".into(),
                    CHANGES_PATCH.into(),
                ],
            )
            .unwrap()
        } else {
            a
        };
        let live = crate::commands::projects::compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(live.ready, "{:?}", live.blocking_issues);
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT,type TEXT,rootUri TEXT);
          CREATE TABLE execution_batch(id TEXT,projectId TEXT,requestDigest TEXT,dependencyManifestJson TEXT);
          INSERT INTO execution_batch VALUES('batch','p','legacy-fixture',NULL);
          CREATE TABLE execution_task(id TEXT,projectId TEXT,storyId TEXT,featureId TEXT,currentAttemptId TEXT,fencingToken INTEGER,status TEXT,stopPending INTEGER,batchId TEXT);
          CREATE TABLE execution_attempt(id TEXT,projectId TEXT,taskId TEXT,taskFence INTEGER,status TEXT);
          CREATE TABLE execution_work_package(id TEXT,revision INTEGER,projectId TEXT,featureId TEXT,state TEXT,sourceManifestHash TEXT);
          CREATE TABLE execution_work_package_story(projectId TEXT,packageId TEXT,packageRevision INTEGER,storyId TEXT,featureId TEXT,disposition TEXT,reasonRef TEXT);
          CREATE TABLE execution_plan(id TEXT,projectId TEXT,taskId TEXT,planHash TEXT,requirementHash TEXT,acHash TEXT,designHash TEXT,capabilityManifestHash TEXT,phase TEXT,hashRuleVersion TEXT,createdAt INTEGER);
          CREATE TABLE execution_plan_authorization(projectId TEXT,planHash TEXT,revokedAt INTEGER,expiresAt INTEGER,actorRef TEXT,source TEXT,scope TEXT);
          CREATE TABLE execution_runtime_binding(projectId TEXT,planId TEXT,baseline TEXT,capabilityHash TEXT);
          CREATE TABLE execution_worker_receipt(projectId TEXT,taskId TEXT,attemptId TEXT,taskFence INTEGER,worktree TEXT,packageId TEXT,packageRevision INTEGER,planHash TEXT,sourceManifestHash TEXT,baseline TEXT,unknownSideEffects INTEGER,createdAt INTEGER,artifactJson TEXT,exitCode INTEGER);
          CREATE TABLE execution_dependency(projectId TEXT,predecessorTaskId TEXT,successorTaskId TEXT,requiredArtifactKey TEXT);
          CREATE TABLE execution_obligation(projectId TEXT,packageId TEXT,packageRevision INTEGER,obligationId TEXT,ownerStoryId TEXT,kind TEXT,applicability TEXT,applicabilityBasisRef TEXT,methodRef TEXT,sourceHash TEXT,manifestItemHash TEXT);
          CREATE TABLE execution_obligation_mapping(projectId TEXT,packageId TEXT,packageRevision INTEGER,obligationId TEXT,taskId TEXT,validationItemId TEXT,mappingHash TEXT);").unwrap();
        ensure_schema(&conn).unwrap();
        let c = DeliveryContext {
            project_id: "p".into(),
            task_id: "t".into(),
            attempt_id: "a".into(),
            task_fence: 7,
            package_id: "w".into(),
            package_revision: 1,
            plan_hash: "plan".into(),
            requirement_hash: live.manifest_hash.clone(),
            source_manifest_hash: live.manifest_hash.clone(),
            ac_hash: "ac".into(),
            design_hash: "design".into(),
            consumed_baseline: a.workspace_revision.as_ref().unwrap().baseline.clone(),
            environment_fingerprint: "env".into(),
        };
        conn.execute(
            "INSERT INTO project VALUES('p','code',?1)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        conn.execute_batch("INSERT INTO execution_task VALUES('t','p','STORY-001','FEAT-001','a',7,'verifying',0,'batch');
          INSERT INTO execution_attempt VALUES('a','p','t',7,'ended');
          INSERT INTO execution_work_package_story VALUES('p','w',1,'STORY-001','FEAT-001','execute',NULL);
          INSERT INTO execution_plan_authorization VALUES('p','plan',NULL,NULL,'user','trusted-test','task');").unwrap();
        conn.execute(
            "INSERT INTO execution_runtime_binding VALUES('p','plan-id',?1,'env')",
            [&c.consumed_baseline],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO execution_work_package VALUES('w',1,'p','FEAT-001','confirmed',?1)",
            [&c.source_manifest_hash],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO execution_plan VALUES('plan-id','p','t','plan',?1,'ac','design','env','implement',?2,1)",
            params![c.requirement_hash, WORKTREE_PLAN_VERSION],
        )
        .unwrap();
        conn.execute("INSERT INTO execution_worker_receipt VALUES('p','t','a',7,?1,'w',1,'plan',?2,?3,0,1,?4,0)",params![a.root_uri,c.source_manifest_hash,c.consumed_baseline,serde_json::to_string(&a).unwrap()]).unwrap();
        if declared {
            conn.execute_batch("INSERT INTO execution_task VALUES('consumer','p','STORY-002','FEAT-001',NULL,0,'queued',0,'batch');
              INSERT INTO execution_work_package_story VALUES('p','w',1,'STORY-002','FEAT-001','execute',NULL);
              INSERT INTO execution_plan_authorization VALUES('p','consumer-plan',NULL,NULL,'user','trusted-test','task');
              INSERT INTO execution_dependency VALUES('p','t','consumer','report.final');
              INSERT INTO execution_dependency VALUES('p','t','consumer','report.second');").unwrap();
            conn.execute("INSERT INTO execution_plan VALUES('consumer-plan-id','p','consumer','consumer-plan',?1,'ac','design','env','implement',?2,1)", params![c.source_manifest_hash,WORKTREE_PLAN_VERSION]).unwrap();
        }
        let mut ids = vec![];
        for o in live.obligations {
            let kind = if o.kind == "scenario" {
                "rule"
            } else {
                &o.kind
            };
            conn.execute("INSERT INTO execution_obligation VALUES('p','w',1,?1,?2,?3,'required',NULL,'manual:observed',?4,?5)",params![o.obligation_id,o.owner_story_id,kind,o.source_hash,o.item_hash]).unwrap();
            conn.execute("INSERT INTO execution_obligation_mapping VALUES('p','w',1,?1,'t','validation','mapped')",[&o.obligation_id]).unwrap();
            if o.owner_story_id == "STORY-001" {
                ids.push(o.obligation_id);
            }
        }
        Fixture {
            conn,
            root,
            worktree,
            c,
            a,
            ids,
        }
    }
    fn review(id: &str, method: &str, outcome: &str) -> ReviewInput {
        ReviewInput {
            obligation_id: id.into(),
            method_ref: method.into(),
            outcome: outcome.into(),
            summary: "Reviewed actual behavior and artifact diff".into(),
            decision_ref: "trusted-test-review-1".into(),
            evidence_files: if id == FINAL_REVIEW {
                vec![CHANGES_PATCH.into(), "artifact.txt".into()]
            } else {
                vec!["artifact.txt".into()]
            },
            design_files: vec![],
            software_files: vec![],
            design_conditions: None,
            software_conditions: None,
            open_differences: vec![],
        }
    }
    pub(super) fn complete(f: &Fixture) {
        for id in &f.ids {
            record_review(
                &f.conn,
                &f.c,
                &f.a,
                &review(id, "manual:observed", "passed"),
            )
            .unwrap();
        }
        let mut final_review = review(FINAL_REVIEW, "review:final-diff", "passed");
        if f.a
            .files
            .iter()
            .any(|file| file.relative_uri == "second.txt")
        {
            final_review.evidence_files.push("second.txt".into());
        }
        record_review(&f.conn, &f.c, &f.a, &final_review).unwrap();
    }
    #[test]
    fn exit_zero_is_not_delivery_and_complete_is_only_pending_acceptance() {
        let f = fixture();
        let report = assess_task_delivery(&f.conn, &f.c, &f.a, Some(0), false).unwrap();
        assert!(!report.technical_ready);
        assert_eq!(report.obligations.len(), f.ids.len());
        complete(&f);
        let report = query_task_delivery(&f.conn, "p", "t").unwrap();
        assert!(report.technical_ready, "{:?}", report.blockers);
        assert_eq!(report.story_status, "待验收");
    }
    #[test]
    fn evidence_only_import_reuses_real_candidate_and_current_delivery_proofs() {
        let f = fixture();
        complete(&f);
        super::super::evidence::candidate_import_fixture_test(&f.conn, &f.root, &f.c, "passed")
            .unwrap();
    }
    #[test]
    fn evidence_only_import_preserves_failed_not_run_and_unknown_original_proofs() {
        for outcome in ["failed", "not-run", "unknown"] {
            let f = fixture();
            complete(&f);
            let ac = f.ids.iter().find(|id| id.starts_with("AC-")).unwrap();
            record_review(&f.conn, &f.c, &f.a, &review(ac, "manual:observed", outcome)).unwrap();
            super::super::evidence::candidate_import_fixture_test(&f.conn, &f.root, &f.c, outcome)
                .unwrap();
        }
    }
    #[test]
    fn current_delivery_rejects_corrupt_dependency_graphs_before_recursing() {
        let f = fixture();
        f.conn
            .execute(
                "INSERT INTO execution_dependency VALUES('p','t','t',NULL)",
                [],
            )
            .unwrap();
        let report = query_task_delivery(&f.conn, "p", "t").unwrap();
        assert!(!report.technical_ready);
        assert!(report
            .blockers
            .iter()
            .any(|blocker| blocker == "DELIVERY_DEPENDENCY_GRAPH_CYCLE"));
        f.conn
            .execute("DELETE FROM execution_dependency", [])
            .unwrap();
        f.conn
            .execute(
                "INSERT INTO execution_dependency VALUES('other','missing','t',NULL)",
                [],
            )
            .unwrap();
        let report = query_task_delivery(&f.conn, "p", "t").unwrap();
        assert!(report
            .blockers
            .iter()
            .any(|blocker| blocker == "DELIVERY_DEPENDENCY_GRAPH_SCOPE_OR_ENDPOINT_INVALID"));
    }
    #[test]
    fn dependency_graph_depth_is_bounded_and_inputs_are_not_business_changes() {
        let graph = Connection::open_in_memory().unwrap();
        graph.execute_batch("CREATE TABLE execution_task(id TEXT,projectId TEXT,batchId TEXT);CREATE TABLE execution_dependency(projectId TEXT,predecessorTaskId TEXT,successorTaskId TEXT);").unwrap();
        for index in 0..66 {
            graph
                .execute(
                    "INSERT INTO execution_task VALUES(?1,'p','batch')",
                    [format!("t{index}")],
                )
                .unwrap();
            if index > 0 {
                graph
                    .execute(
                        "INSERT INTO execution_dependency VALUES('p',?1,?2)",
                        params![format!("t{}", index - 1), format!("t{index}")],
                    )
                    .unwrap();
            }
        }
        assert_eq!(
            validate_dependency_graph(&graph, "p", "t65").unwrap_err(),
            "DELIVERY_DEPENDENCY_GRAPH_DEPTH_BUDGET"
        );
        graph
            .execute(
                "DELETE FROM execution_dependency WHERE successorTaskId='t63'",
                [],
            )
            .unwrap();
        validate_dependency_graph(&graph, "p", "t65").unwrap();
        let f = fixture();
        let path = f.worktree.join(".nestcraft-dependencies/input.txt");
        fs::create_dir(path.parent().unwrap()).unwrap();
        fs::write(&path, "input only").unwrap();
        assert_eq!(
            workspace_revision(&f.worktree).unwrap(),
            f.a.workspace_revision
        );
        fixture_git(
            &f.worktree,
            &["add", "-f", ".nestcraft-dependencies/input.txt"],
        );
        assert_eq!(
            workspace_revision(&f.worktree).unwrap(),
            f.a.workspace_revision
        );
        fs::write(path, "changed input only").unwrap();
        assert_eq!(
            workspace_revision(&f.worktree).unwrap(),
            f.a.workspace_revision
        );
    }
    #[test]
    fn logical_revision_requires_real_declared_file_and_current_delivery() {
        let f = fixture_declared(true);
        assert_eq!(
            resolve_verified_artifact(&f.conn, "p", "t", "report.final", None).unwrap_err(),
            "ARTIFACT_PREDECESSOR_NOT_SUCCEEDED"
        );
        f.conn
            .execute(
                "UPDATE execution_task SET status='succeeded' WHERE id='t'",
                [],
            )
            .unwrap();
        assert!(
            resolve_verified_artifact(&f.conn, "p", "t", "report.final", None)
                .unwrap_err()
                .contains("NOT_VERIFIED")
        );
        complete(&f);
        let first = resolve_verified_artifact(&f.conn, "p", "t", "report.final", None).unwrap();
        let second = resolve_verified_artifact(&f.conn, "p", "t", "report.second", None).unwrap();
        assert_ne!(first.revision_id, second.revision_id);
        assert_eq!(first.file.relative_uri, "artifact.txt");
        assert_eq!(
            first.file.bytes,
            fs::metadata(f.worktree.join("artifact.txt")).unwrap().len()
        );
        assert!(valid_revision(&first.revision_id));
        assert_eq!(
            resolve_verified_artifact(&f.conn, "p", "t", "report.final", Some(&first.revision_id))
                .unwrap(),
            first
        );
        assert_eq!(
            resolve_verified_artifact(&f.conn, "p", "t", "report.final", Some(&second.revision_id))
                .unwrap_err(),
            "ARTIFACT_EXPECTED_REVISION_CHANGED"
        );
        for invalid in ["report/final", "Report.Final", "report..final", ""] {
            assert_eq!(
                resolve_verified_artifact(&f.conn, "p", "t", invalid, None).unwrap_err(),
                "ARTIFACT_KEY_OR_EXPECTED_REVISION_INVALID"
            );
        }
        assert_eq!(
            resolve_verified_artifact(&f.conn, "p", "t", "undeclared", None).unwrap_err(),
            "ARTIFACT_KEY_NOT_DECLARED"
        );
        assert!(resolve_verified_artifact(&f.conn, "other", "t", "report.final", None).is_err());
        fs::write(f.worktree.join("artifact.txt"), "changed contents").unwrap();
        assert!(resolve_verified_artifact(
            &f.conn,
            "p",
            "t",
            "report.final",
            Some(&first.revision_id)
        )
        .is_err());
        assert_eq!(
            f.conn
                .query_row(
                    "SELECT count(*) FROM execution_artifact_revision",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
    }
    #[test]
    fn consumption_is_authorized_source_bound_and_immutable() {
        let f = fixture_declared(true);
        complete(&f);
        f.conn
            .execute(
                "UPDATE execution_task SET status='succeeded' WHERE id='t'",
                [],
            )
            .unwrap();
        let first = freeze_artifact_consumption(
            &f.conn,
            "p",
            "consumer",
            "consumer-plan",
            "t",
            "report.final",
            None,
        )
        .unwrap();
        let second = freeze_artifact_consumption(
            &f.conn,
            "p",
            "consumer",
            "consumer-plan",
            "t",
            "report.second",
            None,
        )
        .unwrap();
        assert_ne!(first.revision_id, second.revision_id);
        assert_eq!(
            freeze_artifact_consumption(
                &f.conn,
                "p",
                "consumer",
                "consumer-plan",
                "t",
                "report.final",
                None
            )
            .unwrap(),
            first
        );
        assert_eq!(
            f.conn
                .query_row(
                    "SELECT count(*) FROM execution_artifact_consumption",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            2
        );
        assert_eq!(
            freeze_artifact_consumption(
                &f.conn,
                "p",
                "consumer",
                "old-plan",
                "t",
                "report.final",
                None
            )
            .unwrap_err(),
            "ARTIFACT_CONSUMER_PLAN_UNAUTHORIZED_OR_STALE"
        );
        f.conn.execute("UPDATE execution_artifact_consumption SET payloadJson='corrupt' WHERE artifactKey='report.final'",[]).unwrap();
        assert_eq!(
            freeze_artifact_consumption(
                &f.conn,
                "p",
                "consumer",
                "consumer-plan",
                "t",
                "report.final",
                None
            )
            .unwrap_err(),
            "ARTIFACT_CONSUMPTION_IMMUTABLE_NEW_PLAN_REQUIRED"
        );
        f.conn.execute("UPDATE execution_plan_authorization SET revokedAt=1 WHERE planHash='consumer-plan'",[]).unwrap();
        assert_eq!(
            freeze_artifact_consumption(
                &f.conn,
                "p",
                "consumer",
                "consumer-plan",
                "t",
                "report.second",
                None
            )
            .unwrap_err(),
            "ARTIFACT_CONSUMER_PLAN_UNAUTHORIZED_OR_STALE"
        );
    }
    #[test]
    fn output_seal_empty_stale_attempt_and_unknown_are_never_verified() {
        let mut f = fixture_declared(true);
        fs::write(f.worktree.join("second.txt"), "").unwrap();
        reseal(&mut f, &[CHANGES_PATCH, "artifact.txt", "second.txt"]);
        assert!(validate_current(&f.conn, &f.c, &f.a)
            .unwrap_err()
            .contains("OUTPUT_CHANGED_OR_EMPTY"));
        fs::write(f.worktree.join("second.txt"), "second actual output").unwrap();
        reseal(&mut f, &[CHANGES_PATCH, "artifact.txt"]);
        assert!(validate_current(&f.conn, &f.c, &f.a)
            .unwrap_err()
            .contains("OUTPUT_NOT_UNIQUELY_SEALED"));
        reseal(&mut f, &[CHANGES_PATCH, "artifact.txt", "second.txt"]);
        complete(&f);
        f.conn
            .execute(
                "UPDATE execution_task SET status='succeeded' WHERE id='t'",
                [],
            )
            .unwrap();
        let verified = resolve_verified_artifact(&f.conn, "p", "t", "report.final", None).unwrap();
        f.conn
            .execute(
                "UPDATE execution_worker_receipt SET unknownSideEffects=1",
                [],
            )
            .unwrap();
        assert!(resolve_verified_artifact(
            &f.conn,
            "p",
            "t",
            "report.final",
            Some(&verified.revision_id)
        )
        .is_err());
        f.conn
            .execute(
                "UPDATE execution_worker_receipt SET unknownSideEffects=0",
                [],
            )
            .unwrap();
        f.conn
            .execute(
                "UPDATE execution_task SET currentAttemptId='new' WHERE id='t'",
                [],
            )
            .unwrap();
        assert!(resolve_verified_artifact(&f.conn, "p", "t", "report.final", None).is_err());
    }
    fn blockers(f: &Fixture) -> Vec<String> {
        let report = query_task_delivery(&f.conn, "p", "t").unwrap();
        assert!(!report.technical_ready);
        report.blockers
    }
    #[test]
    fn host_metadata_and_legacy_snapshots_cannot_be_business_artifacts() {
        let mut f = fixture();
        fs::remove_file(f.worktree.join("artifact.txt")).unwrap();
        fs::write(f.worktree.join(".nestcraft-evidence/stdout.log"), "exit 0").unwrap();
        fs::create_dir(f.worktree.join(".nestcraft-verification")).unwrap();
        fs::write(
            f.worktree.join(".nestcraft-verification/test.log"),
            "verified",
        )
        .unwrap();
        reseal(
            &mut f,
            &[
                CHANGES_PATCH,
                ".nestcraft-evidence/stdout.log",
                ".nestcraft-verification/test.log",
            ],
        );
        assert!(blockers(&f)[0].contains("DELIVERY_BUSINESS_ARTIFACT_MISSING"));

        let mut legacy = serde_json::to_value(&f.a).unwrap();
        legacy.as_object_mut().unwrap().remove("workspaceRevision");
        f.conn
            .execute(
                "UPDATE execution_worker_receipt SET artifactJson=?1",
                [legacy.to_string()],
            )
            .unwrap();
        assert!(blockers(&f)[0].contains("DELIVERY_WORKSPACE_REVISION_MISSING"));
    }
    #[test]
    fn logical_requirements_are_not_satisfied_by_unrelated_or_same_named_files() {
        let f = fixture();
        complete(&f);
        f.conn.execute("INSERT INTO execution_task VALUES('successor','p','STORY-002','FEAT-001',NULL,0,'queued',0,'batch')",[]).unwrap();
        f.conn
            .execute(
                "INSERT INTO execution_dependency VALUES('p','t','successor','dist/target.zip')",
                [],
            )
            .unwrap();
        assert_eq!(
            blockers(&f),
            ["DELIVERY_REQUIRED_ARTIFACT_UNRESOLVED:dist/target.zip"]
        );
        f.conn
            .execute(
                "UPDATE execution_dependency SET requiredArtifactKey='artifact.txt'",
                [],
            )
            .unwrap();
        assert_eq!(
            blockers(&f),
            ["DELIVERY_REQUIRED_ARTIFACT_UNRESOLVED:artifact.txt"]
        );

        f.conn
            .execute("DELETE FROM execution_dependency", [])
            .unwrap();
        f.conn
            .execute("UPDATE execution_plan SET phase='verify'", [])
            .unwrap();
        assert!(blockers(&f)[0].contains("DELIVERY_ARTIFACT_CONTRACT_UNKNOWN"));
    }
    #[test]
    fn review_rejects_unsealed_or_unreviewed_untracked_artifact() {
        let mut f = fixture();
        fs::write(f.worktree.join("new.md"), "new business output").unwrap();
        reseal(&mut f, &[CHANGES_PATCH, "artifact.txt"]);
        assert_eq!(
            blockers(&f),
            ["DELIVERY_WORKSPACE_CHANGE_NOT_SEALED:new.md"]
        );
        reseal(&mut f, &[CHANGES_PATCH, "artifact.txt", "new.md"]);
        let mut input = review(FINAL_REVIEW, "review:final-diff", "passed");
        assert_eq!(
            record_review(&f.conn, &f.c, &f.a, &input).unwrap_err(),
            "EVIDENCE_FINAL_REVIEW_UNTRACKED_FILE_MISSING:new.md"
        );
        input.evidence_files.push("new.md".into());
        record_review(&f.conn, &f.c, &f.a, &input).unwrap();
        assert!(!blockers(&f).iter().any(|b| b.contains(FINAL_REVIEW)));
    }
    #[test]
    fn versioned_deletion_is_delivery_only_with_its_actual_patch() {
        let mut f = fixture();
        fs::remove_file(f.worktree.join("artifact.txt")).unwrap();
        fs::remove_file(f.worktree.join("tracked.txt")).unwrap();
        reseal(&mut f, &[CHANGES_PATCH]);
        assert_eq!(
            blockers(&f),
            ["DELIVERY_TRACKED_PATCH_NOT_CURRENT_OR_SEALED"]
        );
        write_patch(&f.worktree);
        reseal(&mut f, &[CHANGES_PATCH]);
        let mut review = review(FINAL_REVIEW, "review:final-diff", "passed");
        review.evidence_files = vec![CHANGES_PATCH.into()];
        record_review(&f.conn, &f.c, &f.a, &review).unwrap();
        assert!(!blockers(&f).iter().any(|b| b.contains(FINAL_REVIEW)));
    }
    #[test]
    fn source_artifact_fence_and_authorization_changes_invalidate_old_success() {
        let f = fixture();
        complete(&f);
        assert!(
            query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        fs::write(f.worktree.join("artifact.txt"), "changed").unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        fs::write(f.worktree.join("artifact.txt"), "actual immutable artifact").unwrap();
        f.conn
            .execute("UPDATE execution_task SET fencingToken=8", [])
            .unwrap();
        assert!(query_task_delivery(&f.conn, "p", "t").is_err());
        f.conn
            .execute("UPDATE execution_task SET fencingToken=7", [])
            .unwrap();
        f.conn
            .execute("UPDATE execution_plan_authorization SET revokedAt=2", [])
            .unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        f.conn
            .execute("UPDATE execution_plan_authorization SET revokedAt=NULL", [])
            .unwrap();
        fs::write(f.root.join("AGENTS.md"), "# Changed constraints").unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
    }
    #[test]
    fn missing_or_downgraded_authority_and_mappings_cannot_shrink_denominator() {
        let f = fixture();
        f.conn
            .execute(
                "DELETE FROM execution_obligation WHERE obligationId=?1",
                [&f.ids[0]],
            )
            .unwrap();
        let r = assess_task_delivery(&f.conn, &f.c, &f.a, Some(0), false).unwrap();
        assert!(r.blockers.iter().any(|b| b.contains("OBLIGATION_MISSING")));
        let f = fixture();
        f.conn
            .execute(
                "UPDATE execution_obligation SET applicability='optional'",
                [],
            )
            .unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        let f = fixture();
        f.conn
            .execute("DELETE FROM execution_obligation_mapping", [])
            .unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
    }
    #[test]
    fn failed_latest_evidence_unknown_receipt_and_corrupt_record_block() {
        let f = fixture();
        complete(&f);
        record_review(
            &f.conn,
            &f.c,
            &f.a,
            &review(&f.ids[0], "manual:observed", "failed"),
        )
        .unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        let f = fixture();
        complete(&f);
        f.conn
            .execute(
                "UPDATE execution_delivery_evidence SET payloadJson='{}'",
                [],
            )
            .unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        let f = fixture();
        complete(&f);
        f.conn
            .execute(
                "UPDATE execution_worker_receipt SET unknownSideEffects=1",
                [],
            )
            .unwrap();
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
        assert!(
            !assess_task_delivery(&f.conn, &f.c, &f.a, Some(0), true)
                .unwrap()
                .technical_ready
        );
    }
    #[test]
    fn evidence_is_idempotent_and_cross_project_is_rejected() {
        let f = fixture();
        let input = review(&f.ids[0], "manual:observed", "passed");
        let a = record_review(&f.conn, &f.c, &f.a, &input).unwrap();
        assert_eq!(a, record_review(&f.conn, &f.c, &f.a, &input).unwrap());
        assert_eq!(
            f.conn
                .query_row(
                    "SELECT COUNT(*) FROM execution_delivery_evidence",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        let mut other = f.c.clone();
        other.project_id = "other".into();
        assert!(record_review(&f.conn, &other, &f.a, &input).is_err());
        assert!(query_task_delivery(&f.conn, "other", "t").is_err());
    }
    #[test]
    fn visual_requires_trusted_same_condition_pairs_and_dynamic_sequence() {
        let f = fixture();
        let mut input = review(&f.ids[0], "dynamicVisual:scroll", "passed");
        f.conn.execute("UPDATE execution_obligation SET methodRef='dynamicVisual:scroll' WHERE obligationId=?1",[&f.ids[0]]).unwrap();
        assert!(record_review(&f.conn, &f.c, &f.a, &input).is_err());
        let conditions = VisualConditions {
            width: 1280,
            height: 720,
            scale_milli: 1000,
            theme: "light".into(),
            fixture_hash: "fixture".into(),
            scenario_id: "scroll".into(),
            environment_fingerprint: "env".into(),
        };
        input.design_conditions = Some(conditions.clone());
        input.software_conditions = Some(conditions);
        fs::create_dir(f.worktree.join(".nestcraft-verification")).unwrap();
        for i in 0..3 {
            let d = format!(".nestcraft-verification/design-{i}.png");
            let s = format!(".nestcraft-verification/software-{i}.png");
            fs::write(f.worktree.join(&d), [137, 80, 78, 71, 13, 10, 26, 10, i]).unwrap();
            fs::write(
                f.worktree.join(&s),
                [137, 80, 78, 71, 13, 10, 26, 10, i + 3],
            )
            .unwrap();
            input.design_files.push(d);
            input.software_files.push(s);
        }
        record_review(&f.conn, &f.c, &f.a, &input).unwrap();
        input.software_conditions.as_mut().unwrap().theme = "dark".into();
        assert!(record_review(&f.conn, &f.c, &f.a, &input).is_err());
        input.software_conditions = input.design_conditions.clone();
        input.open_differences.push("unresolved width".into());
        assert!(record_review(&f.conn, &f.c, &f.a, &input).is_err());
        let fake = review(&f.ids[0], "command:made-up", "passed");
        assert!(record_review(&f.conn, &f.c, &f.a, &fake).is_err());
    }
    struct LocalExecutor {
        calls: usize,
        incomplete: bool,
    }
    impl CheckedCommandExecutor for LocalExecutor {
        fn run(&mut self, root: &Path, spec: &CommandSpec) -> Result<CommandCapture, String> {
            self.calls += 1;
            let output = std::process::Command::new(&spec.program)
                .args(&spec.args)
                .current_dir(root)
                .output()
                .map_err(|e| e.to_string())?;
            Ok(CommandCapture {
                exit_code: output.status.code(),
                stdout: output.stdout,
                stderr: output.stderr,
                output_complete: !self.incomplete,
                tree_stopped: true,
                timed_out: false,
                unknown_side_effects: false,
                supervision: None,
            })
        }
    }
    #[test]
    fn exact_confirmed_command_executes_and_incomplete_or_changed_logs_fail() {
        let f = fixture();
        #[cfg(windows)]
        let spec = CommandSpec {
            program: "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe".into(),
            args: vec![
                "-NoProfile".into(),
                "-NonInteractive".into(),
                "-Command".into(),
                "Write-Output 'delivery-fixture'; exit 0".into(),
            ],
            cwd_relative: String::new(),
            timeout_ms: 5000,
            expected_exit_code: 0,
        };
        #[cfg(not(windows))]
        let spec = CommandSpec {
            program: "/bin/echo".into(),
            args: vec!["delivery-fixture".into()],
            cwd_relative: String::new(),
            timeout_ms: 5000,
            expected_exit_code: 0,
        };
        let method = command_method_ref(&spec).unwrap();
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, f.ids[0]],
            )
            .unwrap();
        let mut executor = LocalExecutor {
            calls: 0,
            incomplete: false,
        };
        run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[0], &spec, &mut executor).unwrap();
        assert_eq!(executor.calls, 1);
        let (outcome, _, blockers) = evidence_for(&f.conn, &f.c, &f.a, &f.ids[0], &method).unwrap();
        assert_eq!(outcome,"passed","{blockers:?}; {:?}",f.conn.query_row("SELECT payloadJson FROM execution_delivery_evidence ORDER BY rowid DESC LIMIT 1",[],|r|r.get::<_,String>(0)).unwrap());
        let mut changed = spec.clone();
        changed.args.push("different".into());
        assert!(
            run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[0], &changed, &mut executor).is_err()
        );
        assert_eq!(executor.calls, 1);
        run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[0], &spec, &mut executor).unwrap();
        assert_eq!(executor.calls, 1, "相同绑定的命令不重复执行");
        let f = fixture();
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, f.ids[0]],
            )
            .unwrap();
        executor.incomplete = true;
        run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[0], &spec, &mut executor).unwrap();
        assert_eq!(
            evidence_for(&f.conn, &f.c, &f.a, &f.ids[0], &method)
                .unwrap()
                .0,
            "failed"
        );
        let log: String = f
            .conn
            .query_row(
                "SELECT logUri FROM execution_delivery_evidence ORDER BY rowid DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        fs::write(f.worktree.join(log), "tampered log").unwrap();
        assert_eq!(
            evidence_for(&f.conn, &f.c, &f.a, &f.ids[0], &method)
                .unwrap()
                .0,
            "invalid"
        );
    }

    #[test]
    fn command_settlement_is_atomic_and_requires_matching_receipt() {
        #[derive(Default)]
        struct Completed {
            calls: usize,
        }
        impl CheckedCommandExecutor for Completed {
            fn run(&mut self, _: &Path, _: &CommandSpec) -> Result<CommandCapture, String> {
                self.calls += 1;
                Ok(CommandCapture {
                    exit_code: Some(0),
                    stdout: b"fixture".to_vec(),
                    stderr: vec![],
                    output_complete: true,
                    tree_stopped: true,
                    timed_out: false,
                    unknown_side_effects: false,
                    supervision: None,
                })
            }
        }

        let f = fixture();
        let id = &f.ids[0];
        let spec = CommandSpec {
            program: "trusted-fixture".into(),
            args: vec![],
            cwd_relative: String::new(),
            timeout_ms: 1000,
            expected_exit_code: 0,
        };
        let method = command_method_ref(&spec).unwrap();
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, id],
            )
            .unwrap();
        f.conn
            .execute_batch(
                "CREATE TRIGGER fail_command_settlement BEFORE UPDATE ON execution_delivery_command
            BEGIN SELECT RAISE(ABORT, 'fixture settlement write failed'); END;",
            )
            .unwrap();
        let mut executor = Completed::default();
        assert!(
            run_command_evidence(&f.conn, &f.c, &f.a, id, &spec, &mut executor)
                .unwrap_err()
                .contains("fixture settlement write failed")
        );
        assert_eq!(
            evidence_for(&f.conn, &f.c, &f.a, id, &method).unwrap().0,
            "not-run"
        );
        f.conn
            .execute_batch("DROP TRIGGER fail_command_settlement;")
            .unwrap();
        assert!(
            run_command_evidence(&f.conn, &f.c, &f.a, id, &spec, &mut executor)
                .unwrap_err()
                .contains("NO_REPLAY")
        );
        assert_eq!(executor.calls, 1);

        let f = fixture();
        let id = &f.ids[0];
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, id],
            )
            .unwrap();
        let tx = f.conn.unchecked_transaction().unwrap();
        assert_eq!(
            run_command_evidence(&tx, &f.c, &f.a, id, &spec, &mut executor).unwrap_err(),
            "COMMAND_REQUIRES_AUTOCOMMIT_CONNECTION"
        );
        tx.rollback().unwrap();
        assert_eq!(executor.calls, 1);
        run_command_evidence(&f.conn, &f.c, &f.a, id, &spec, &mut executor).unwrap();
        assert_eq!(
            evidence_for(&f.conn, &f.c, &f.a, id, &method).unwrap().0,
            "passed"
        );
        f.conn
            .execute(
                "UPDATE execution_delivery_command SET evidenceId='unrelated-evidence'",
                [],
            )
            .unwrap();
        let (outcome, _, blockers) = evidence_for(&f.conn, &f.c, &f.a, id, &method).unwrap();
        assert_eq!(outcome, "invalid");
        assert!(blockers
            .iter()
            .any(|b| b.starts_with("EVIDENCE_COMMAND_SETTLEMENT_MISSING_OR_MISMATCHED")));
        let assessment = assess_task_delivery(&f.conn, &f.c, &f.a, Some(0), false).unwrap();
        assert!(!assessment.technical_ready);
        assert!(assessment
            .blockers
            .iter()
            .any(|b| b.starts_with("EVIDENCE_COMMAND_SETTLEMENT_MISSING_OR_MISMATCHED")));
    }

    #[test]
    fn paths_and_manifest_tampering_are_rejected() {
        let f = fixture();
        for path in [
            "../escape",
            "/absolute",
            "a/../artifact.txt",
            "a\\b",
            "NUL.txt",
            "artifact.txt:stream",
            "artifact.txt.",
        ] {
            assert!(
                snapshot_artifacts(&f.worktree, &[path.into()]).is_err(),
                "{path}"
            );
        }
        let mut a = f.a.clone();
        a.files[0].sha256 = "invented".into();
        assert!(
            !assess_task_delivery(&f.conn, &f.c, &a, Some(0), false)
                .unwrap()
                .technical_ready
        );
        assert!(
            snapshot_artifacts(&f.worktree, &["artifact.txt".into(), "artifact.txt".into()])
                .is_err()
        );
    }
    #[test]
    fn command_started_or_executor_error_never_replays() {
        struct Broken {
            calls: usize,
        }
        impl CheckedCommandExecutor for Broken {
            fn run(&mut self, _: &Path, _: &CommandSpec) -> Result<CommandCapture, String> {
                self.calls += 1;
                Err("transport lost after command may have started".into())
            }
        }
        let f = fixture();
        let spec = CommandSpec {
            program: "trusted-fixture".into(),
            args: vec![],
            cwd_relative: String::new(),
            timeout_ms: 1000,
            expected_exit_code: 0,
        };
        let method = command_method_ref(&spec).unwrap();
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, f.ids[0]],
            )
            .unwrap();
        let mut executor = Broken { calls: 0 };
        assert!(
            run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[0], &spec, &mut executor)
                .unwrap_err()
                .contains("UNKNOWN")
        );
        assert!(
            run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[0], &spec, &mut executor)
                .unwrap_err()
                .contains("NO_REPLAY")
        );
        assert_eq!(executor.calls, 1);
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, f.ids[1]],
            )
            .unwrap();
        assert!(
            run_command_evidence(&f.conn, &f.c, &f.a, &f.ids[1], &spec, &mut executor)
                .unwrap_err()
                .contains("NO_REPLAY")
        );
        assert_eq!(executor.calls, 1);
        assert_eq!(
            f.conn
                .query_row("SELECT state FROM execution_delivery_command", [], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
            "unknown"
        );
        assert!(
            !query_task_delivery(&f.conn, "p", "t")
                .unwrap()
                .technical_ready
        );
    }
    #[test]
    fn git_snapshot_detects_added_deleted_and_changed_files_outside_initial_list() {
        let f = fixture();
        let a = snapshot_artifacts(&f.worktree, &["artifact.txt".into()]).unwrap();
        assert!(a.workspace_revision_hash.is_some());
        fs::write(f.worktree.join("added.txt"), "extra").unwrap();
        assert!(validate_artifacts(&a).is_err());
        fs::remove_file(f.worktree.join("added.txt")).unwrap();
        assert!(validate_artifacts(&a).is_ok());
        fs::write(f.worktree.join("tracked.txt"), "changed").unwrap();
        assert!(validate_artifacts(&a).is_err());
        fs::remove_file(f.worktree.join("tracked.txt")).unwrap();
        assert!(validate_artifacts(&a).is_err());
    }
}
/// Runtime-safe package authority. Reuses the execution owner's resolver and
/// coverage/source validator; the queued-only confirmation UI is not a gate
/// for a running consumer. No execution.rs target change is required.
pub(crate) fn publication_consumer_package(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<(String, i64), String> {
    let task = super::read_task(conn, project, task)?;
    if task.stop_pending || task.final_blocked {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let package =
        super::current_confirmed_task_package(conn, &task).map_err(|_| "CONSUMER_PLAN_STALE")?;
    super::authority::validate_package(conn, project, &package.id, package.revision)
        .map_err(|_| "CONSUMER_SOURCE_CHANGED")?;
    Ok((package.id, package.revision))
}

pub(crate) fn publication_commit_fence(
    conn: &Connection,
    r: &VerifiedArtifactRevision,
) -> Result<(), String> {
    let (context, _, exit, unknown) =
        current_snapshot(conn, &r.context.project_id, &r.context.task_id)?;
    if context != r.context || exit != Some(0) || unknown {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    let valid:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_task t JOIN execution_plan p ON p.projectId=t.projectId AND p.taskId=t.id JOIN execution_plan_authorization a ON a.projectId=p.projectId AND a.planHash=p.planHash WHERE t.projectId=?1 AND t.id=?2 AND t.currentAttemptId=?3 AND t.fencingToken=?4 AND t.status='succeeded' AND t.stopPending=0 AND p.planHash=?5 AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt>?6) AND length(a.actorRef)>0 AND length(a.source)>0 AND length(a.scope)>0 AND p.planHash=(SELECT planHash FROM execution_plan WHERE projectId=t.projectId AND taskId=t.id ORDER BY createdAt DESC,rowid DESC LIMIT 1))",params![context.project_id,context.task_id,context.attempt_id,context.task_fence,context.plan_hash,crate::models::now_ms()],|row|row.get(0)).map_err(|e|e.to_string())?;
    if !valid {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    Ok(())
}

/// FEAT020 publication export. Invoked only by publication service after a
/// trusted binding. All proof roles come from the current assessed denominator.
pub(crate) fn publication_source_bundle(
    conn: &Connection,
    project: &str,
    task: &str,
    key: &str,
) -> Result<
    (
        VerifiedArtifactRevision,
        String,
        String,
        String,
        Vec<(
            crate::commands::execution_artifact_publications::ArchiveRole,
            String,
            Vec<u8>,
        )>,
        Vec<String>,
    ),
    String,
> {
    use crate::commands::execution_artifact_publications::{source_bytes, ArchiveRole};
    let revision = resolve_verified_artifact(conn, project, task, key, None)?;
    let (context, artifacts, exit, unknown) = current_snapshot(conn, project, task)?;
    let assessment = assess_current(conn, &context, &artifacts, exit, unknown)?;
    if !assessment.technical_ready {
        return Err("PUBLICATION_PROOF_INCOMPLETE".into());
    }
    let (feature, batch): (String, String) = conn
        .query_row(
            "SELECT featureId,batchId FROM execution_task WHERE projectId=?1 AND id=?2",
            params![project, task],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    let package_hash:String=conn.query_row("SELECT packageHash FROM execution_work_package WHERE projectId=?1 AND id=?2 AND revision=?3",params![project,context.package_id,context.package_revision],|r|r.get(0)).map_err(|e|e.to_string())?;
    let root = super::authority::project_root(conn, project)?;
    let live = crate::commands::projects::compile_feature_manifest(&root, &feature)?;
    if !live.complete || !live.ready || live.manifest_hash != context.source_manifest_hash {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    let mut files = Vec::new();
    let mut total = 0u64;
    let mut push = |role: ArchiveRole, uri: String, bytes: Vec<u8>| -> Result<(), String> {
        total = total
            .checked_add(bytes.len() as u64)
            .ok_or("PUBLICATION_RESOURCE_BUDGET")?;
        if bytes.len() as u64 > MAX_FILE || total > MAX_TOTAL || files.len() >= MAX_ARTIFACT_FILES {
            return Err("PUBLICATION_RESOURCE_BUDGET".into());
        }
        files.push((role, uri, bytes));
        Ok(())
    };
    let bytes = source_bytes(Path::new(&artifacts.root_uri), &revision.file.relative_uri)?;
    if hash(&bytes) != revision.file.sha256 || bytes.len() as u64 != revision.file.bytes {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    push(
        ArchiveRole::Artifact,
        revision.file.relative_uri.clone(),
        bytes,
    )?;
    for source in &live.frozen_sources {
        let bytes = source_bytes(&root, &source.relative_uri)?;
        if crate::commands::projects::document_hash(
            std::str::from_utf8(&bytes).map_err(|_| "PUBLICATION_SOURCE_ENCODING")?,
        ) != source.source_hash
        {
            return Err("PUBLICATION_PREVIEW_CHANGED".into());
        }
        push(
            ArchiveRole::SourceProof,
            format!(".publication/source/{}", source.relative_uri),
            bytes,
        )?;
    }
    push(
        ArchiveRole::SourceProof,
        ".publication/source/manifest.json".into(),
        serde_json::to_vec(&live).map_err(|e| e.to_string())?,
    )?;
    let mut evidence_ids = std::collections::BTreeSet::new();
    for obligation in &assessment.obligations {
        if obligation.applicability == "required" {
            for id in &obligation.evidence_ids {
                evidence_ids.insert(id.clone());
            }
        }
    }
    let (outcome, review_ids, blockers) = evidence_for(
        conn,
        &context,
        &artifacts,
        FINAL_REVIEW,
        "review:final-diff",
    )?;
    if outcome != "passed" || review_ids.is_empty() || !blockers.is_empty() {
        return Err("PUBLICATION_PROOF_INCOMPLETE".into());
    }
    for id in &review_ids {
        evidence_ids.insert(id.clone());
    }
    let mut references = Vec::new();
    for id in evidence_ids {
        let text:String=conn.query_row("SELECT payloadJson FROM execution_delivery_evidence WHERE projectId=?1 AND taskId=?2 AND bindingHash=?3 AND id=?4 AND outcome='passed'",params![project,task,assessment.binding_hash,id],|r|r.get(0)).map_err(|_|"PUBLICATION_PROOF_INCOMPLETE")?;
        let proof: EvidencePayload =
            serde_json::from_str(&text).map_err(|_| "PUBLICATION_PROOF_INCOMPLETE")?;
        validate_payload(&proof, &artifacts)?;
        let role = if review_ids.contains(&id) {
            ArchiveRole::FinalReview
        } else {
            ArchiveRole::VerificationProof
        };
        let mut count = 0usize;
        for f in proof
            .files
            .iter()
            .chain(&proof.design_files)
            .chain(&proof.software_files)
        {
            let bytes = source_bytes(Path::new(&artifacts.root_uri), &f.relative_uri)?;
            if hash(&bytes) != f.sha256 || bytes.len() as u64 != f.bytes {
                return Err("PUBLICATION_PROOF_INCOMPLETE".into());
            }
            push(
                role,
                format!(
                    ".publication/proof/{}/{count}/{}",
                    hash(id.as_bytes()).trim_start_matches("sha256:"),
                    f.relative_uri
                ),
                bytes,
            )?;
            count += 1;
        }
        push(
            role,
            format!(
                ".publication/proof/{}/receipt.json",
                hash(id.as_bytes()).trim_start_matches("sha256:")
            ),
            text.into_bytes(),
        )?;
        references.push(id);
    }
    push(
        ArchiveRole::VerificationProof,
        ".publication/proof/assessment.json".into(),
        serde_json::to_vec(&assessment).map_err(|e| e.to_string())?,
    )?;
    // Complete diff belongs to final review and is required independently of a
    // reviewer's short summary; never publish only the favorable proof subset.
    let patch = source_bytes(Path::new(&artifacts.root_uri), CHANGES_PATCH)?;
    if artifacts
        .workspace_revision
        .as_ref()
        .is_none_or(|w| w.tracked_patch_hash != hash(&patch))
    {
        return Err("PUBLICATION_PROOF_INCOMPLETE".into());
    }
    push(
        ArchiveRole::FinalReview,
        ".publication/review/changes.patch".into(),
        patch,
    )?;
    let fresh = resolve_verified_artifact(conn, project, task, key, Some(&revision.revision_id))?;
    if fresh != revision {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    Ok((revision, feature, batch, package_hash, files, references))
}

#[cfg(test)]
#[path = "execution_publication_delivery_tests.rs"]
mod publication_integration_tests;

#[cfg(test)]
#[path = "execution_delivery_reachable_tests.rs"]
mod reachable_graph_tests;
