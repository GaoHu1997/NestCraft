//! FEAT-031: review-only frozen inputs. These capabilities are not execution scopes.
use super::{files, run::NodeInput, store, types::NodeRun};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

pub const MODE: &str = "restricted_artifact_read";
const MAX_FILE: u64 = 128 * 1024 * 1024;
const MAX_TOTAL: usize = 256 * 1024 * 1024;
pub const MAX_CHUNK: u64 = 256 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactRef {
    pub artifact_id: String,
    pub relative_path: String,
    pub sha256: String,
    pub byte_length: u64,
    pub schema_version: u32,
    pub snapshot_id: Option<String>,
    pub producer_attempt: i64,
    pub revision: String,
    pub required: bool,
}

#[derive(Clone)]
struct FrozenEntry {
    reference: ArtifactRef,
    // Store the verified immutable payload in memory. The manifest is bounded
    // by MAX_TOTAL, and range reads must not reopen/re-hash the whole file for
    // every page (which made paginated reads O(file_size × page_count)).
    bytes: Arc<[u8]>,
    // UTF-8 validity is immutable after freeze. Cache it so each range only
    // validates its bounded chunk instead of scanning the entire artifact.
    is_utf8: bool,
}

/// Only the host builds this object. On-disk JSON is never an authority source.
#[derive(Clone)]
pub struct FrozenReviewManifest {
    project_id: String,
    run_id: String,
    node_run_id: String,
    attempt: i64,
    root: PathBuf,
    pub manifest_id: String,
    pub manifest_hash: String,
    entries: Vec<FrozenEntry>,
}

fn safe_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 160
        || !value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err("REVIEW_ARTIFACT_ID_INVALID".into());
    }
    Ok(())
}

impl FrozenReviewManifest {
    pub fn envelope(&self) -> Value {
        json!({"manifestId":self.manifest_id,"manifestHash":self.manifest_hash,
            "artifacts":self.entries.iter().filter(|entry| entry.reference.snapshot_id.is_none()).map(|entry| &entry.reference).collect::<Vec<_>>()})
    }
}

/// Snapshot all inputs before starting a review. Originals are not projected to CLI cwd.
/// Existing same-attempt inputs must be byte-identical; retries cannot silently change them.
pub(super) fn freeze(
    project_id: &str,
    run_id: &str,
    node: &NodeRun,
    root: &Path,
    snapshots: &Value,
    inputs: &[NodeInput],
) -> Result<Arc<FrozenReviewManifest>, String> {
    freeze_with_augmentation(project_id, run_id, node, root, snapshots, inputs, false)
}

pub(super) fn freeze_for_definition(
    project_id: &str,
    run_id: &str,
    node: &NodeRun,
    root: &Path,
    snapshots: &Value,
    inputs: &[NodeInput],
    definition: &super::types::FlowDefinition,
) -> Result<Arc<FrozenReviewManifest>, String> {
    let augment = super::reverse_augmentation::mode(definition)? == "augment-existing"
        && node.config["reviewInputMode"] == MODE;
    freeze_with_augmentation(project_id, run_id, node, root, snapshots, inputs, augment)
}

fn augmentation_materials(
    root: &Path,
    run_id: &str,
    snapshots: &Value,
    receipt: &Value,
) -> Result<Vec<(String, Vec<u8>, Option<String>, i64, String, bool)>, String> {
    let candidate = &receipt["candidate"];
    let plan = &receipt["augmentationPlan"];
    let mut consumed_snapshots = snapshots.clone();
    let reference = &receipt["baselineReference"];
    if reference["kind"] != "requirements_baseline_ref" {
        return Err("REVIEW_AUGMENTATION_BASELINE_REFERENCE_MISSING".into());
    }
    if reference
        .get("effectiveRunId")
        .is_some_and(|id| id != run_id)
    {
        return Err("REVIEW_AUGMENTATION_BASELINE_WRONG_RUN".into());
    }
    let original = &receipt["originalBaselineReference"];
    if !original.is_null() && *original != snapshots["__requirementsBaseline"] {
        return Err("REVIEW_AUGMENTATION_ORIGINAL_BASELINE_CHANGED".into());
    }
    consumed_snapshots["__requirementsBaseline"] = reference.clone();
    let baseline = super::reverse_augmentation::load_baseline(root, &consumed_snapshots)?;
    let candidate_hash = store::hash(candidate.to_string());
    let plan_text = plan.to_string();
    let plan_hash = store::hash(&plan_text);
    let augmentation = &receipt["augmentation"];
    if receipt["runId"] != run_id
        || receipt["augmentationPlanState"] != "sealed"
        || candidate["kind"] != "requirements_candidate"
        || plan["kind"] != "augmentation_plan"
        || plan["schemaVersion"] != 1
        || plan["mappingVersion"] != 1
        || plan["candidateHash"] != candidate_hash
        || plan["hostBoundCandidateHash"] != candidate_hash
        || plan["baselineHash"] != baseline["baselineHash"]
        || augmentation["candidateHash"] != candidate_hash
        || augmentation["baselineHash"] != baseline["baselineHash"]
        || augmentation["planHash"] != plan_hash
        || augmentation["plan"] != *plan
        || receipt["receipt"]["processed"] != true
        || receipt["receipt"]["readBack"] != true
    {
        return Err("REVIEW_AUGMENTATION_BINDING_INCOMPLETE".into());
    }
    let count = receipt["receipt"]["count"]
        .as_u64()
        .ok_or("REVIEW_AUGMENTATION_COUNT_MISSING")?;
    let created = augmentation["created"]
        .as_u64()
        .ok_or("REVIEW_AUGMENTATION_COUNT_MISSING")?;
    let reused = augmentation["reused"]
        .as_u64()
        .ok_or("REVIEW_AUGMENTATION_COUNT_MISSING")?;
    let suggestions = augmentation["needsReview"]
        .as_u64()
        .ok_or("REVIEW_AUGMENTATION_COUNT_MISSING")?;
    if created.checked_add(reused) != Some(count)
        || receipt["receipt"]["visible"] != json!(count > 0)
        || receipt["receipt"]["suggestionCount"] != suggestions
        || receipt["receipt"]["allCandidatesVisible"] != json!(suggestions == 0)
    {
        return Err("REVIEW_AUGMENTATION_COUNT_MISMATCH".into());
    }
    let mut candidate_keys = std::collections::BTreeSet::new();
    for field in ["epics", "features", "stories"] {
        for row in candidate[field]
            .as_array()
            .ok_or("REVIEW_AUGMENTATION_CANDIDATE_KEYS_MISSING")?
        {
            if !candidate_keys.insert(
                row["id"]
                    .as_str()
                    .ok_or("REVIEW_AUGMENTATION_CANDIDATE_KEYS_MISSING")?
                    .to_owned(),
            ) {
                return Err("REVIEW_AUGMENTATION_DUPLICATE_CANDIDATE_KEY".into());
            }
        }
    }
    let entries = plan["entries"]
        .as_array()
        .ok_or("REVIEW_AUGMENTATION_PLAN_ENTRIES_MISSING")?;
    let keys = entries
        .iter()
        .map(|row| {
            row["key"]
                .as_str()
                .ok_or("REVIEW_AUGMENTATION_PLAN_KEY_MISSING")
                .map(str::to_owned)
        })
        .collect::<Result<std::collections::BTreeSet<_>, _>>()?;
    if keys != candidate_keys
        || keys.len() != entries.len()
        || count.checked_add(suggestions) != Some(entries.len() as u64)
    {
        return Err("REVIEW_AUGMENTATION_PLAN_COVERAGE_MISMATCH".into());
    }
    let mut rows = vec![];
    for (label, field, text) in [
        (
            "augmentation/baseline",
            "baselineHandoff",
            baseline.to_string(),
        ),
        ("augmentation/plan", "augmentationPlanHandoff", plan_text),
        (
            "augmentation/candidate",
            "candidateHandoff",
            candidate.to_string(),
        ),
    ] {
        let handoff: files::Handoff = serde_json::from_value(receipt[field].clone())
            .map_err(|_| "REVIEW_AUGMENTATION_HANDOFF_MISSING")?;
        files::verify_handoff(root, run_id, &handoff, &text)?;
        rows.push((label.into(), text.into_bytes(), None, 0, handoff.hash, true));
    }
    Ok(rows)
}

fn candidate_materials(
    root: &Path,
    run_id: &str,
    snapshots: &Value,
    sealed: &Value,
    augment: bool,
) -> Result<Vec<(String, Vec<u8>, Option<String>, i64, String, bool)>, String> {
    let candidate = &sealed["candidate"];
    if sealed["runId"] != run_id
        || sealed["candidateState"] != "awaiting_review"
        || sealed["resultAction"] != "review-requirements-candidate"
        || candidate["kind"] != "requirements_candidate"
    {
        return Err("REVIEW_CANDIDATE_SEAL_INVALID".into());
    }
    let candidate_text = candidate.to_string();
    let candidate_handoff: files::Handoff =
        serde_json::from_value(sealed["candidateHandoff"].clone())
            .map_err(|_| "REVIEW_CANDIDATE_HANDOFF_MISSING")?;
    files::verify_handoff(root, run_id, &candidate_handoff, &candidate_text)?;
    let mut rows = vec![(
        "candidate/requirements".into(),
        candidate_text.into_bytes(),
        None,
        0,
        candidate_handoff.hash,
        true,
    )];
    if !augment {
        if !sealed["augmentationPlan"].is_null() || !sealed["baselineReference"].is_null() {
            return Err("REVIEW_CANDIDATE_UNEXPECTED_BASELINE".into());
        }
        return Ok(rows);
    }

    let reference = &sealed["baselineReference"];
    if reference["kind"] != "requirements_baseline_ref"
        || reference
            .get("effectiveRunId")
            .is_some_and(|id| id != run_id)
        || (!sealed["originalBaselineReference"].is_null()
            && sealed["originalBaselineReference"] != snapshots["__requirementsBaseline"])
        || sealed["augmentationPlanState"] != "sealed"
    {
        return Err("REVIEW_CANDIDATE_BASELINE_REFERENCE_INVALID".into());
    }
    let mut baseline_snapshots = snapshots.clone();
    baseline_snapshots["__requirementsBaseline"] = reference.clone();
    let baseline = super::reverse_augmentation::load_baseline(root, &baseline_snapshots)?;
    let plan = &sealed["augmentationPlan"];
    let plan_text = plan.to_string();
    let candidate_hash = store::hash(candidate.to_string());
    if plan["kind"] != "augmentation_plan"
        || plan["schemaVersion"] != 1
        || plan["mappingVersion"] != 1
        || plan["candidateHash"] != candidate_hash
        || plan["hostBoundCandidateHash"] != candidate_hash
        || plan["baselineHash"] != baseline["baselineHash"]
        || plan["effectiveBaselineRef"] != *reference
    {
        return Err("REVIEW_CANDIDATE_PLAN_BINDING_INVALID".into());
    }
    let candidate_keys = ["epics", "features", "stories"]
        .into_iter()
        .flat_map(|field| candidate[field].as_array().into_iter().flatten())
        .map(|row| {
            row["id"]
                .as_str()
                .map(str::to_owned)
                .ok_or("REVIEW_CANDIDATE_KEY_MISSING")
        })
        .collect::<Result<std::collections::BTreeSet<_>, _>>()?;
    let entries = plan["entries"]
        .as_array()
        .ok_or("REVIEW_CANDIDATE_PLAN_ENTRIES_MISSING")?;
    let plan_keys = entries
        .iter()
        .map(|row| {
            row["key"]
                .as_str()
                .map(str::to_owned)
                .ok_or("REVIEW_CANDIDATE_PLAN_KEY_MISSING")
        })
        .collect::<Result<std::collections::BTreeSet<_>, _>>()?;
    if candidate_keys != plan_keys || entries.len() != plan_keys.len() {
        return Err("REVIEW_CANDIDATE_PLAN_COVERAGE_MISMATCH".into());
    }
    let plan_handoff: files::Handoff =
        serde_json::from_value(sealed["augmentationPlanHandoff"].clone())
            .map_err(|_| "REVIEW_CANDIDATE_PLAN_HANDOFF_MISSING")?;
    let baseline_text = baseline.to_string();
    let baseline_handoff: files::Handoff =
        serde_json::from_value(sealed["baselineHandoff"].clone())
            .map_err(|_| "REVIEW_CANDIDATE_BASELINE_HANDOFF_MISSING")?;
    files::verify_handoff(root, run_id, &plan_handoff, &plan_text)?;
    files::verify_handoff(root, run_id, &baseline_handoff, &baseline_text)?;
    rows.push((
        "augmentation/baseline".into(),
        baseline_text.into_bytes(),
        None,
        0,
        baseline_handoff.hash,
        true,
    ));
    rows.push((
        "augmentation/plan".into(),
        plan_text.into_bytes(),
        None,
        0,
        plan_handoff.hash,
        true,
    ));
    Ok(rows)
}

fn freeze_with_augmentation(
    project_id: &str,
    run_id: &str,
    node: &NodeRun,
    root: &Path,
    snapshots: &Value,
    inputs: &[NodeInput],
    augment: bool,
) -> Result<Arc<FrozenReviewManifest>, String> {
    safe_id(run_id)?;
    safe_id(&node.id)?;
    let mut bodies = Vec::<(String, Vec<u8>, Option<String>, i64, String, bool)>::new();
    if inputs.is_empty() {
        return Err("REVIEW_REQUIRED_INPUT_MISSING".into());
    }
    let source_selection = match node.config.get("reviewRequiredSourcePaths") {
        None => None,
        Some(value) => Some(
            value
                .as_array()
                .ok_or("REVIEW_REQUIRED_SOURCE_PATHS_INVALID")?
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::to_owned)
                        .ok_or("REVIEW_REQUIRED_SOURCE_PATHS_INVALID")
                })
                .collect::<Result<std::collections::BTreeSet<_>, _>>()?,
        ),
    };
    if source_selection
        .as_ref()
        .is_some_and(|paths| paths.is_empty())
    {
        return Err("REVIEW_REQUIRED_SOURCE_PATHS_EMPTY".into());
    }
    let requirements_review = node.node_id == "requirements-review";
    let documents_review = node.node_id == "documents-review";
    if requirements_review || documents_review {
        if snapshots["__sourceScope"]["snapshotId"].as_str().is_none() {
            return Err("REVIEW_REQUIRED_SOURCE_SNAPSHOT_MISSING".into());
        }
        let parsed: Vec<Value> = inputs
            .iter()
            .filter_map(|input| serde_json::from_str(&input.text).ok())
            .collect();
        if augment {
            let candidates = parsed
                .iter()
                .filter(|value| {
                    value["candidateState"] == "awaiting_review"
                        && value["candidate"]["kind"] == "requirements_candidate"
                })
                .collect::<Vec<_>>();
            if candidates.len() == 1 {
                bodies.extend(candidate_materials(
                    root,
                    run_id,
                    snapshots,
                    candidates[0],
                    true,
                )?);
            } else if candidates.len() > 1 {
                return Err("REVIEW_REQUIRED_CANDIDATE_AMBIGUOUS".into());
            } else {
                let receipts = parsed
                    .iter()
                    .filter(|value| {
                        value["candidate"]["kind"] == "requirements_candidate"
                            && value["resultAction"] == "register-requirements"
                    })
                    .collect::<Vec<_>>();
                if receipts.len() != 1 {
                    return Err("REVIEW_REQUIRED_AUGMENTATION_RECEIPT_MISSING_OR_AMBIGUOUS".into());
                }
                bodies.extend(augmentation_materials(
                    root,
                    run_id,
                    snapshots,
                    receipts[0],
                )?);
            }
        } else if !parsed.iter().any(|value| {
            value["candidate"]["kind"] == "requirements_candidate"
                && value["resultAction"] == "register-requirements"
                && value["receipt"]["visible"] == true
        }) {
            let candidates = parsed
                .iter()
                .filter(|value| {
                    value["candidateState"] == "awaiting_review"
                        && value["candidate"]["kind"] == "requirements_candidate"
                })
                .collect::<Vec<_>>();
            if candidates.len() != 1 {
                return Err("REVIEW_REQUIRED_CANDIDATE_AND_RECEIPT_MISSING".into());
            }
            bodies.extend(candidate_materials(
                root,
                run_id,
                snapshots,
                candidates[0],
                false,
            )?);
        }
        if documents_review {
            for kind in ["prd", "lld", "db", "ui"] {
                if !parsed.iter().any(|value| {
                    value["resultAction"] == "write-design-documents"
                        && value["documentKind"] == kind
                        && (value["receipt"]["readBack"] == true
                            || value["notApplicable"]
                                .as_str()
                                .is_some_and(|reason| !reason.trim().is_empty()))
                }) {
                    return Err(format!("REVIEW_REQUIRED_DOCUMENT_MISSING:{kind}"));
                }
            }
        }
    }
    for (index, input) in inputs.iter().enumerate() {
        // start/branch/join/end 只承载起点与控制路由，不是需要封存产物的材料。
        // ancestors 收集总会带回 start，若在 augment 模式下也要求它带 handoff，
        // 所有 augment 评审都会在启动前被挡下，表现为 REVIEW_AUGMENTATION_UNSEALED_INPUT。
        let structural = matches!(
            input.record["nodeType"].as_str(),
            Some("start" | "branch" | "join" | "end")
        );
        if augment
            && !structural
            && (input.record["hash"].as_str() != Some(store::hash(input.text.as_bytes()).as_str())
                || input.handoff.is_none())
        {
            return Err("REVIEW_AUGMENTATION_UNSEALED_INPUT".into());
        }
        if input.record["hash"]
            .as_str()
            .is_some_and(|hash| hash != store::hash(input.text.as_bytes()))
        {
            return Err("REVIEW_ARTIFACT_INPUT_CHANGED".into());
        }
        if let Some(handoff) = &input.handoff {
            let handoff: files::Handoff = serde_json::from_value(handoff.clone())
                .map_err(|_| "REVIEW_ARTIFACT_HANDOFF_INVALID")?;
            files::verify_handoff(root, run_id, &handoff, &input.text)?;
        }
        let revision = input
            .record
            .get("handoff")
            .and_then(|v| v.get("hash"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let producer = input.record["nodeId"].as_str().unwrap_or("host");
        safe_id(producer)?;
        let label = format!(
            "input/{producer}/{}/input-{index:04}",
            input.record["attempt"].as_i64().unwrap_or(0)
        );
        bodies.push((
            label,
            input.text.as_bytes().to_vec(),
            None,
            input.record["attempt"].as_i64().unwrap_or(0),
            revision,
            true,
        ));
    }
    if let Some(snapshot) = snapshots["__sourceScope"]["snapshotId"].as_str() {
        let sources = snapshots["__reverseSources"]
            .as_object()
            .ok_or("REVIEW_SOURCE_MANIFEST_MISSING")?;
        if source_selection
            .as_ref()
            .is_some_and(|selected| selected.iter().any(|path| !sources.contains_key(path)))
        {
            return Err("REVIEW_REQUIRED_SOURCE_NOT_FROZEN".into());
        }
        if requirements_review
            && source_selection
                .as_ref()
                .is_some_and(|selected| selected.len() != sources.len())
        {
            return Err("REVIEW_REQUIREMENTS_NEEDS_ALL_FROZEN_SOURCE".into());
        }
        if (requirements_review || documents_review) && sources.is_empty() {
            return Err("REVIEW_REQUIRED_SOURCE_SNAPSHOT_EMPTY".into());
        }
        for (relative, proof) in sources {
            let bytes = super::scope::read_frozen_source(snapshot, relative, proof)?;
            // No partitioned source coverage exists in this first release: all source
            // is required unless the host definition explicitly fixes a source subset.
            let required = source_selection
                .as_ref()
                .is_none_or(|selected| selected.contains(relative));
            bodies.push((
                format!("source/{relative}"),
                bytes,
                Some(snapshot.into()),
                0,
                snapshots["__sourceScope"]["manifestHash"]
                    .as_str()
                    .unwrap_or(snapshot)
                    .into(),
                required,
            ));
        }
    }
    if bodies.is_empty() {
        return Err("REVIEW_ARTIFACT_INPUT_MISSING".into());
    }
    let relative = format!(
        ".nestcraft/orchestration-runs/{run_id}/memory/20-review/manifests/{}-{}",
        node.id, node.attempt
    );
    let dir = files::ensure_directory(root, Path::new(&relative))?;
    let mut entries = Vec::new();
    let mut total = 0usize;
    for (index, (label, bytes, snapshot_id, producer_attempt, revision, required)) in
        bodies.into_iter().enumerate()
    {
        total = total
            .checked_add(bytes.len())
            .ok_or("REVIEW_ARTIFACT_BUDGET")?;
        if bytes.len() as u64 > MAX_FILE || total > MAX_TOTAL {
            return Err("REVIEW_ARTIFACT_BUDGET".into());
        }
        let hash = store::hash(&bytes);
        let name = format!("{index:04}-{}.bin", hash.trim_start_matches("sha256:"));
        let path = dir.join(&name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(&bytes)
                    .map_err(|_| "REVIEW_ARTIFACT_FREEZE_FAILED")?;
                file.sync_all()
                    .map_err(|_| "REVIEW_ARTIFACT_FREEZE_FAILED")?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let checked = files::checked_path(&dir, &name)?;
                if checked != path
                    || store::hash(
                        std::fs::read(checked).map_err(|_| "REVIEW_ARTIFACT_UNAVAILABLE")?,
                    ) != hash
                {
                    return Err("REVIEW_ARTIFACT_CHANGED".into());
                }
            }
            Err(_) => return Err("REVIEW_ARTIFACT_FREEZE_FAILED".into()),
        }
        let revision = if revision.is_empty() {
            hash.clone()
        } else {
            revision
        };
        let byte_length = bytes.len() as u64;
        let is_utf8 = std::str::from_utf8(&bytes).is_ok();
        entries.push(FrozenEntry {
            bytes: Arc::<[u8]>::from(bytes),
            is_utf8,
            reference: ArtifactRef {
                artifact_id: format!("artifact-{index:04}"),
                relative_path: label,
                sha256: hash,
                byte_length,
                schema_version: 1,
                snapshot_id,
                producer_attempt,
                revision,
                required,
            },
        });
    }
    let refs: Vec<_> = entries.iter().map(|e| &e.reference).collect();
    let manifest = json!({"projectId":project_id,"runId":run_id,"nodeRunId":node.id,"attempt":node.attempt,"entries":refs});
    let text = serde_json::to_vec(&manifest).map_err(|e| e.to_string())?;
    let manifest_hash = store::hash(&text);
    let manifest_path = dir.join("manifest.json");
    match std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&manifest_path)
    {
        Ok(mut file) => file
            .write_all(&text)
            .map_err(|_| "REVIEW_MANIFEST_FREEZE_FAILED")?,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let checked = files::checked_path(&dir, "manifest.json")?;
            if std::fs::read(checked).map_err(|_| "REVIEW_MANIFEST_UNAVAILABLE")? != text {
                return Err("REVIEW_MANIFEST_CHANGED_REQUIRES_NEW_ATTEMPT".into());
            }
        }
        Err(_) => return Err("REVIEW_MANIFEST_FREEZE_FAILED".into()),
    }
    Ok(Arc::new(FrozenReviewManifest {
        project_id: project_id.into(),
        run_id: run_id.into(),
        node_run_id: node.id.clone(),
        attempt: node.attempt,
        root: root.into(),
        manifest_id: format!("review-manifest-{}-{}", node.id, node.attempt),
        manifest_hash,
        entries,
    }))
}

#[derive(Clone)]
pub(super) struct ReviewBinding {
    pub manifest: Arc<FrozenReviewManifest>,
    session_id: String,
    request_id: String,
}

pub(super) fn bind_call(
    conn: &Connection,
    session: &super::review::ReviewSession,
    call: &super::review::ReviewCall,
    manifest: Arc<FrozenReviewManifest>,
) -> Result<ReviewBinding, String> {
    if session.project_id != manifest.project_id
        || session.run_id != manifest.run_id
        || session.node_run_id != manifest.node_run_id
        || call.session_id != session.id
    {
        return Err("REVIEW_BINDING_DENIED".into());
    }
    let binding = ReviewBinding {
        manifest,
        session_id: session.id.clone(),
        request_id: call.request_id.clone(),
    };
    binding.authorize(conn)?;
    Ok(binding)
}

impl ReviewBinding {
    pub(super) fn audit_delivery(&self, conn: &Connection, payload: Value) -> Result<(), String> {
        self.authorize(conn)?;
        store::event(
            conn,
            &self.manifest.project_id,
            None,
            Some(&self.manifest.run_id),
            Some(&self.manifest.node_run_id),
            "review_artifact_http_delivery",
            json!({"reviewSessionId":self.session_id,"requestId":self.request_id,
            "manifestId":self.manifest.manifest_id,"manifestHash":self.manifest.manifest_hash,
            "attempt":self.manifest.attempt,"deliveryGuarantee":"host-http-write-completed; bounded aggregate audit persisted after member call","delivery":payload}),
        )
    }
    pub(super) fn authorize(&self, conn: &Connection) -> Result<(), String> {
        let manifest = &self.manifest;
        store::run_access(conn, &manifest.project_id, &manifest.run_id)?;
        // version_access does not check explicit revocation: always check it here too.
        store::authorized(conn, &manifest.project_id)?;
        let active: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_run r JOIN orchestration_node_run n ON n.runId=r.id AND n.projectId=r.projectId WHERE r.id=?1 AND r.projectId=?2 AND n.id=?3 AND n.attempt=?4 AND r.status='running' AND n.status='running')",
            params![manifest.run_id, manifest.project_id, manifest.node_run_id, manifest.attempt], |r| r.get(0)).map_err(|e|e.to_string())?;
        if !active {
            return Err("REVIEW_ATTEMPT_NOT_ACTIVE".into());
        }
        let text: Option<String> = conn.query_row(
            "SELECT stateJson FROM orchestration_review_session WHERE id=?1 AND projectId=?2 AND runId=?3 AND nodeRunId=?4",
            params![self.session_id,manifest.project_id,manifest.run_id,manifest.node_run_id], |r|r.get(0)).optional().map_err(|e|e.to_string())?;
        let session: super::review::ReviewSession =
            serde_json::from_str(&text.ok_or("REVIEW_SESSION_DENIED")?)
                .map_err(|_| "REVIEW_SESSION_DENIED")?;
        if !matches!(session.phase.as_str(), "gathering" | "discussing")
            || session.config.review_input_mode != MODE
            || !session
                .pending_calls
                .iter()
                .any(|c| c.request_id == self.request_id)
        {
            return Err("REVIEW_SESSION_DENIED".into());
        }
        if !session.input_snapshot.contains(&manifest.manifest_hash) {
            return Err("REVIEW_MANIFEST_BINDING_CHANGED".into());
        }
        // The root itself and the entire relative chain must still be ordinary directories.
        if files::root(store::project(conn, &manifest.project_id, None)?.as_str())? != manifest.root
        {
            return Err("REVIEW_ROOT_CHANGED".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ListRequest {
    pub expected_manifest_hash: String,
    pub cursor: Option<usize>,
    pub limit: Option<usize>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReadRequest {
    pub artifact_id: String,
    pub expected_sha256: String,
    pub expected_revision: String,
    pub offset: u64,
    pub length: Option<u64>,
}

#[derive(Default)]
pub(super) struct ReadAudit {
    pub catalog_seen: bool,
    pub(super) listed_ranges: Vec<(usize, usize)>,
    ranges: BTreeMap<String, Vec<(u64, u64)>>,
    delivery_failures: Vec<String>,
}
impl ReadAudit {
    pub(super) fn complete(&self, manifest: &FrozenReviewManifest) -> bool {
        self.catalog_seen
            && covered_prefix_usize(&self.listed_ranges) >= manifest.entries.len()
            && manifest
                .entries
                .iter()
                .any(|entry| entry.reference.required && entry.reference.snapshot_id.is_none())
            && manifest
                .entries
                .iter()
                .filter(|e| e.reference.required)
                .all(|entry| {
                    // Empty artifacts still require a successful read.
                    ranges_cover(
                        self.ranges
                            .get(&entry.reference.artifact_id)
                            .map(Vec::as_slice)
                            .unwrap_or_default(),
                        entry.reference.byte_length,
                    ) && self.ranges.contains_key(&entry.reference.artifact_id)
                })
    }

    pub(super) fn note_delivery_failure(&mut self, error: &str) {
        // Keep bounded, sanitized diagnostics only. A transient failure must
        // not permanently poison the audit if the member later retries and
        // successfully receives all required ranges.
        let safe: String = error
            .chars()
            .filter(|ch| !ch.is_control())
            .take(160)
            .collect();
        if self.delivery_failures.len() < 8 {
            self.delivery_failures.push(safe);
        }
    }

    pub(super) fn summary(&self, manifest: &FrozenReviewManifest) -> Value {
        let required = manifest
            .entries
            .iter()
            .filter(|entry| entry.reference.required)
            .collect::<Vec<_>>();
        let read = required
            .iter()
            .filter(|entry| {
                self.ranges
                    .get(&entry.reference.artifact_id)
                    .is_some_and(|ranges| ranges_cover(ranges, entry.reference.byte_length))
            })
            .count();
        let required_bytes = required
            .iter()
            .map(|entry| entry.reference.byte_length)
            .sum::<u64>();
        let covered_bytes = required
            .iter()
            .map(|entry| {
                self.ranges
                    .get(&entry.reference.artifact_id)
                    .map(|ranges| covered_prefix(ranges))
                    .unwrap_or(0)
                    .min(entry.reference.byte_length)
            })
            .sum::<u64>();
        let missing = required
            .iter()
            .filter(|entry| {
                !self
                    .ranges
                    .get(&entry.reference.artifact_id)
                    .is_some_and(|ranges| ranges_cover(ranges, entry.reference.byte_length))
            })
            .take(16)
            .map(|entry| entry.reference.artifact_id.clone())
            .collect::<Vec<_>>();
        json!({
            "catalogDelivered": self.catalog_seen,
            "listedEntries": covered_prefix_usize(&self.listed_ranges),
            "manifestEntries": manifest.entries.len(),
            "requiredArtifactsRead": read,
            "requiredArtifacts": required.len(),
            "requiredBytes": required_bytes,
            "coveredBytes": covered_bytes,
            "missingRequiredArtifactIds": missing,
            "deliveryFailureCount": self.delivery_failures.len(),
            "deliveryFailures": &self.delivery_failures,
        })
    }

    pub(super) fn incomplete_reason(&self, manifest: &FrozenReviewManifest) -> String {
        let summary = self.summary(manifest);
        format!(
            "review_incomplete：评审必需资料未完整读取（catalog={}，manifest={}/{}，required={}/{}，bytes={}/{}，deliveryFailures={}）",
            summary["catalogDelivered"].as_bool().unwrap_or(false),
            summary["listedEntries"].as_u64().unwrap_or(0),
            summary["manifestEntries"].as_u64().unwrap_or(0),
            summary["requiredArtifactsRead"].as_u64().unwrap_or(0),
            summary["requiredArtifacts"].as_u64().unwrap_or(0),
            summary["coveredBytes"].as_u64().unwrap_or(0),
            summary["requiredBytes"].as_u64().unwrap_or(0),
            summary["deliveryFailureCount"].as_u64().unwrap_or(0),
        )
    }
}

fn ranges_cover(ranges: &[(u64, u64)], length: u64) -> bool {
    covered_prefix(ranges) >= length
}

fn utf8_boundary(bytes: &[u8], index: usize) -> bool {
    index <= bytes.len()
        && (index == 0 || index == bytes.len() || bytes[index] & 0b1100_0000 != 0b1000_0000)
}

fn covered_prefix(ranges: &[(u64, u64)]) -> u64 {
    let mut ranges = ranges.to_vec();
    ranges.sort_unstable();
    let mut end = 0;
    for (first, last) in ranges {
        if first > end {
            break;
        }
        end = end.max(last);
    }
    end
}

fn covered_prefix_usize(ranges: &[(usize, usize)]) -> usize {
    let ranges = ranges
        .iter()
        .map(|(first, last)| (*first as u64, *last as u64))
        .collect::<Vec<_>>();
    covered_prefix(&ranges) as usize
}
pub(super) type SharedAudit = Arc<Mutex<ReadAudit>>;

pub(super) fn list(manifest: &FrozenReviewManifest, request: ListRequest) -> Result<Value, String> {
    if request.expected_manifest_hash != manifest.manifest_hash {
        return Err("REVIEW_MANIFEST_HASH_MISMATCH".into());
    }
    let first = request.cursor.unwrap_or(0);
    let limit = request.limit.unwrap_or(100);
    if !(1..=100).contains(&limit) || first > manifest.entries.len() {
        return Err("REVIEW_ARTIFACT_RANGE".into());
    }
    let end = first.saturating_add(limit).min(manifest.entries.len());
    Ok(
        json!({"manifestId":manifest.manifest_id,"manifestHash":manifest.manifest_hash,
        "items":manifest.entries[first..end].iter().map(|e|&e.reference).collect::<Vec<_>>(),
        "nextCursor":if end < manifest.entries.len() {Some(end)} else {None}}),
    )
}

pub(super) fn read(
    manifest: &FrozenReviewManifest,
    request: &ReadRequest,
) -> Result<(Value, u64), String> {
    let entry = manifest
        .entries
        .iter()
        .find(|e| e.reference.artifact_id == request.artifact_id)
        .ok_or("REVIEW_ARTIFACT_NOT_ALLOWED")?;
    let reference = &entry.reference;
    if request.expected_sha256 != reference.sha256
        || request.expected_revision != reference.revision
    {
        return Err("REVIEW_ARTIFACT_IDENTITY_MISMATCH".into());
    }
    let length = request.length.unwrap_or(MAX_CHUNK);
    if !(1..=MAX_CHUNK).contains(&length) || request.offset > reference.byte_length {
        return Err("REVIEW_ARTIFACT_RANGE".into());
    }
    let bytes = entry.bytes.as_ref();
    if bytes.len() as u64 != reference.byte_length {
        return Err("REVIEW_ARTIFACT_CHANGED".into());
    }
    let start = request.offset as usize;
    let mut end = start.saturating_add(length as usize).min(bytes.len());
    let (encoding, content) = if entry.is_utf8 {
        if !utf8_boundary(bytes, start) {
            return Err("REVIEW_ARTIFACT_UTF8_OFFSET".into());
        }
        while !utf8_boundary(bytes, end) {
            end -= 1;
        }
        if end == start && start != bytes.len() {
            return Err("REVIEW_ARTIFACT_UTF8_LENGTH".into());
        }
        let text =
            std::str::from_utf8(&bytes[start..end]).map_err(|_| "REVIEW_ARTIFACT_CHANGED")?;
        ("utf8", text.to_string())
    } else {
        use base64::Engine;
        (
            "base64",
            base64::engine::general_purpose::STANDARD.encode(&bytes[start..end]),
        )
    };
    Ok((
        json!({"artifactId":reference.artifact_id,"sha256":reference.sha256,"revision":reference.revision,
        "byteLength":reference.byte_length,"offset":request.offset,"encoding":encoding,"content":content,
        "nextOffset":if end < bytes.len() { Some(end as u64) } else { None }}),
        end as u64,
    ))
}

pub(super) fn record_list(audit: &SharedAudit, first: usize, end: usize) -> Result<(), String> {
    audit
        .lock()
        .map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?
        .listed_ranges
        .push((first, end));
    Ok(())
}

pub(super) fn record_delivery_failure(audit: &SharedAudit, error: &str) -> Result<(), String> {
    audit
        .lock()
        .map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?
        .note_delivery_failure(error);
    Ok(())
}

pub(super) fn record_read(
    audit: &SharedAudit,
    id: &str,
    first: u64,
    end: u64,
) -> Result<(), String> {
    audit
        .lock()
        .map_err(|_| "REVIEW_AUDIT_UNAVAILABLE")?
        .ranges
        .entry(id.into())
        .or_default()
        .push((first, end));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, FrozenReviewManifest) {
        let root =
            std::env::temp_dir().join(format!("nc-review-artifact-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let bytes: Arc<[u8]> = Arc::from("你好 review".as_bytes());
        let path = root.join("input.bin");
        std::fs::write(&path, bytes.as_ref()).unwrap();
        let hash = store::hash(bytes.as_ref());
        let manifest = FrozenReviewManifest {
            project_id: "p".into(),
            run_id: "r".into(),
            node_run_id: "n".into(),
            attempt: 1,
            root: root.clone(),
            manifest_id: "m".into(),
            manifest_hash: store::hash("manifest"),
            entries: vec![FrozenEntry {
                bytes,
                is_utf8: true,
                reference: ArtifactRef {
                    artifact_id: "a".into(),
                    relative_path: "candidate.json".into(),
                    sha256: hash.clone(),
                    byte_length: "你好 review".len() as u64,
                    schema_version: 1,
                    snapshot_id: None,
                    producer_attempt: 1,
                    revision: hash,
                    required: true,
                },
            }],
        };
        (root, manifest)
    }
    #[test]
    fn read_identity_ranges_integrity_and_consumption() {
        let (root, m) = fixture();
        let r = &m.entries[0].reference;
        let mut req = ReadRequest {
            artifact_id: "a".into(),
            expected_sha256: r.sha256.clone(),
            expected_revision: r.revision.clone(),
            offset: 0,
            length: Some(6),
        };
        let (value, end) = read(&m, &req).unwrap();
        assert_eq!(value["content"], "你好");
        assert_eq!(end, 6);
        let audit = Arc::new(Mutex::new(ReadAudit::default()));
        audit.lock().unwrap().catalog_seen = true;
        record_list(&audit, 0, m.entries.len()).unwrap();
        record_read(&audit, "a", 0, end).unwrap();
        assert!(!audit.lock().unwrap().complete(&m));
        req.offset = 6;
        req.length = None;
        let (_, end) = read(&m, &req).unwrap();
        record_read(&audit, "a", 6, end).unwrap();
        assert!(audit.lock().unwrap().complete(&m));
        req.offset = 1;
        assert!(read(&m, &req).is_err());
        req.offset = 0;
        req.expected_sha256 = "wrong".into();
        assert!(read(&m, &req).is_err());
        req.expected_sha256 = r.sha256.clone();
        req.expected_revision = "other-run".into();
        assert!(read(&m, &req).is_err());
        req.expected_revision = r.revision.clone();
        req.artifact_id = "../other".into();
        assert!(read(&m, &req).is_err());
        req.artifact_id = "a".into();
        std::fs::write(root.join("input.bin"), "tampered").unwrap();
        let (value, _) = read(&m, &req).unwrap();
        assert_eq!(value["content"], "你好 review");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn list_requires_complete_manifest_coverage_before_review_is_complete() {
        let (root, mut manifest) = fixture();
        let mut second = manifest.entries[0].clone();
        second.reference.artifact_id = "b".into();
        second.reference.relative_path = "second.json".into();
        manifest.entries.push(second);

        let audit = Arc::new(Mutex::new(ReadAudit::default()));
        audit.lock().unwrap().catalog_seen = true;
        record_list(&audit, 0, 1).unwrap();
        let bytes = manifest.entries[0].reference.byte_length;
        record_read(&audit, "a", 0, bytes).unwrap();
        record_read(&audit, "b", 0, bytes).unwrap();
        assert!(!audit.lock().unwrap().complete(&manifest));

        record_list(&audit, 1, 2).unwrap();
        assert!(audit.lock().unwrap().complete(&manifest));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn omitted_read_length_uses_the_advertised_maximum_chunk() {
        let (root, mut manifest) = fixture();
        let payload = vec![b'x'; MAX_CHUNK as usize + 1];
        let hash = store::hash(&payload);
        manifest.entries[0].bytes = Arc::from(payload);
        manifest.entries[0].is_utf8 = true;
        manifest.entries[0].reference.sha256 = hash.clone();
        manifest.entries[0].reference.revision = hash.clone();
        manifest.entries[0].reference.byte_length = MAX_CHUNK + 1;
        let request = ReadRequest {
            artifact_id: "a".into(),
            expected_sha256: hash.clone(),
            expected_revision: hash,
            offset: 0,
            length: None,
        };
        let (value, end) = read(&manifest, &request).unwrap();
        assert_eq!(end, MAX_CHUNK);
        assert_eq!(value["content"].as_str().unwrap().len(), MAX_CHUNK as usize);
        assert_eq!(value["nextOffset"], json!(MAX_CHUNK));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn trusted_binding_rechecks_run_attempt_pending_request_and_revocation() {
        let (root, mut manifest) = fixture();
        manifest.project_id = "p".into();
        manifest.run_id = "r".into();
        manifest.node_run_id = "n".into();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT,type TEXT,rootUri TEXT);
            CREATE TABLE orchestration_run(id TEXT,projectId TEXT,versionId TEXT,status TEXT);
            CREATE TABLE orchestration_node_run(id TEXT,projectId TEXT,runId TEXT,attempt INTEGER,status TEXT);
            CREATE TABLE orchestration_version_access(projectId TEXT,versionId TEXT,rootUri TEXT);
            CREATE TABLE orchestration_authorization(projectId TEXT,enabled INTEGER,rootUri TEXT);
            CREATE TABLE orchestration_review_session(id TEXT,projectId TEXT,runId TEXT,nodeRunId TEXT,stateJson TEXT);
            INSERT INTO orchestration_run VALUES('r','p','v','running');INSERT INTO orchestration_node_run VALUES('n','p','r',1,'running');").unwrap();
        conn.execute(
            "INSERT INTO project VALUES('p','code',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orchestration_version_access VALUES('p','v',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orchestration_authorization VALUES('p',1,?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        let call:super::super::review::ReviewCall=serde_json::from_value(json!({"requestId":"q","sessionId":"s","memberId":"a","round":0,"stage":"independent","cli":"claude","model":"m","providerId":"provider","effort":"","prompt":"refs","timeoutSec":30})).unwrap();
        let mut session:super::super::review::ReviewSession=serde_json::from_value(json!({"id":"s","projectId":"p","runId":"r","nodeRunId":"n","phase":"gathering",
            "config":{"reviewInputMode":MODE,"members":[],"rule":"all_pass"},"currentRound":0,"inputSnapshot":manifest.envelope().to_string(),"messages":[],"pendingCalls":[call],"absentMembers":[],"usage":super::super::review::ReviewUsage::default(),"revision":0,"createdAt":0,"updatedAt":0})).unwrap();
        conn.execute(
            "INSERT INTO orchestration_review_session VALUES('s','p','r','n',?1)",
            [serde_json::to_string(&session).unwrap()],
        )
        .unwrap();
        let binding = bind_call(&conn, &session, &call, Arc::new(manifest)).unwrap();
        conn.execute("UPDATE orchestration_authorization SET enabled=0", [])
            .unwrap();
        assert!(binding.authorize(&conn).is_err());
        conn.execute("UPDATE orchestration_authorization SET enabled=1", [])
            .unwrap();
        assert!(binding.authorize(&conn).is_ok());
        conn.execute("UPDATE orchestration_node_run SET attempt=2", [])
            .unwrap();
        assert!(binding.authorize(&conn).is_err());
        conn.execute(
            "UPDATE orchestration_node_run SET attempt=1,runId='other-run'",
            [],
        )
        .unwrap();
        assert!(binding.authorize(&conn).is_err());
        conn.execute("UPDATE orchestration_node_run SET runId='r'", [])
            .unwrap();
        conn.execute("UPDATE orchestration_run SET status='stopping'", [])
            .unwrap();
        assert!(binding.authorize(&conn).is_err());
        conn.execute("UPDATE orchestration_run SET status='running'", [])
            .unwrap();
        session.pending_calls.clear();
        conn.execute(
            "UPDATE orchestration_review_session SET stateJson=?1",
            [serde_json::to_string(&session).unwrap()],
        )
        .unwrap();
        assert!(binding.authorize(&conn).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_source_or_candidate_and_failed_delivery_cannot_complete() {
        let (root, mut m) = fixture();
        let audit = Arc::new(Mutex::new(ReadAudit::default()));
        audit.lock().unwrap().catalog_seen = true;
        record_list(&audit, 0, m.entries.len()).unwrap();
        let bytes = m.entries[0].reference.byte_length;
        record_read(&audit, "a", 0, bytes).unwrap();
        let mut source = m.entries[0].clone();
        source.reference.artifact_id = "source".into();
        source.reference.snapshot_id = Some("snapshot".into());
        m.entries.push(source);
        assert!(
            !audit.lock().unwrap().complete(&m),
            "candidate alone must not satisfy source review"
        );
        record_list(&audit, 1, 2).unwrap();
        record_read(&audit, "source", 0, bytes).unwrap();
        assert!(audit.lock().unwrap().complete(&m));
        record_delivery_failure(&audit, "temporary transport failure").unwrap();
        assert!(
            audit.lock().unwrap().complete(&m),
            "a failed attempt must not poison successful reads"
        );
        m.entries.remove(0);
        assert!(
            !audit.lock().unwrap().complete(&m),
            "source alone is no candidate"
        );
        m.entries.clear();
        assert!(!audit.lock().unwrap().complete(&m));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn candidate_only_seal_is_reviewable_without_registration_receipt() {
        let root =
            std::env::temp_dir().join(format!("nc-review-candidate-only-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let candidate = json!({"kind":"requirements_candidate","schemaVersion":1,"epics":[],"features":[],"stories":[],"acceptanceCriteria":[]});
        let text = candidate.to_string();
        let sealed = json!({"kind":"requirements_candidate","resultAction":"review-requirements-candidate","runId":"r",
            "candidate":candidate,"candidateHandoff":files::handoff(&root,"r",&text).unwrap(),"candidateState":"awaiting_review"});
        let rows = candidate_materials(&root, "r", &Value::Null, &sealed, false).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "candidate/requirements");
        assert_eq!(rows[0].1, text.as_bytes());
        let mut invalid = sealed.clone();
        invalid["candidateState"] = json!("registered");
        assert!(candidate_materials(&root, "r", &Value::Null, &invalid, false).is_err());
        let mut invalid = sealed;
        invalid["runId"] = json!("other-run");
        assert!(candidate_materials(&root, "r", &Value::Null, &invalid, false).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn freeze_is_reentrant_and_changed_same_attempt_cannot_replace_manifest() {
        let root = std::env::temp_dir().join(format!("nc-review-freeze-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let mut node:NodeRun=serde_json::from_value(json!({"id":"n","nodeId":"review","title":"review","type":"review","status":"running","attempt":1,"config":{},"consumed":[],"usage":{}})).unwrap();
        let input = |text: &str| NodeInput {
            label: "candidate".into(),
            text: text.into(),
            record: json!({"nodeId":"producer","attempt":1,"hash":store::hash(text)}),
            handoff: None,
        };
        let first = freeze("p", "r", &node, &root, &Value::Null, &[input("candidate")]).unwrap();
        let second = freeze("p", "r", &node, &root, &Value::Null, &[input("candidate")]).unwrap();
        assert_eq!(first.manifest_hash, second.manifest_hash);
        assert!(freeze("p", "r", &node, &root, &Value::Null, &[input("changed")]).is_err());
        node.config["reviewRequiredSourcePaths"] = json!([]);
        assert!(freeze("p", "r", &node, &root, &Value::Null, &[input("candidate")]).is_err());
        node.config = json!({});
        node.node_id = "requirements-review".into();
        assert!(freeze("p", "r", &node, &root, &Value::Null, &[input("candidate")]).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn augmentation_pending_requires_sealed_baseline_plan_receipt_and_all_reads() {
        let root =
            std::env::temp_dir().join(format!("nc-review-augmentation-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        let root = root.canonicalize().unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        let inventory =
            super::super::scope::inventory(root.to_str().unwrap(), "reverse", true).unwrap();
        let frozen = super::super::scope::freeze(root.to_str().unwrap(), &inventory).unwrap();
        let mut scope = serde_json::to_value(&inventory).unwrap();
        scope["snapshotId"] = json!(frozen.id);
        scope["evidenceFiles"] = frozen.evidence_files.clone();
        let mut baseline = json!({"kind":"requirements_baseline","schemaVersion":1,"rootUri":root,"tree":[],"sources":{"complete":true,"sources":[]},"documents":[]});
        baseline["baselineHash"] = json!(store::hash(baseline.to_string()));
        let text = baseline.to_string();
        let hash = store::hash(&text);
        let path = format!(
            ".nestcraft/orchestration-baselines/{}.json",
            hash.trim_start_matches("sha256:")
        );
        super::super::reverse_augmentation::immutable(&root, &path, &text).unwrap();
        let reference = json!({"kind":"requirements_baseline_ref","schemaVersion":1,"rootUri":root,"path":path,"hash":hash,"byteLength":text.len(),"baselineHash":baseline["baselineHash"]});
        let snapshots = json!({"__sourceScope":scope,"__reverseSources":frozen.evidence_files,"__requirementsBaseline":reference});
        let candidate = json!({"kind":"requirements_candidate","schemaVersion":1,"epics":[{"id":"E1"}],"features":[],"stories":[],"snapshotId":frozen.id});
        let candidate_hash = store::hash(candidate.to_string());
        let plan = json!({"kind":"augmentation_plan","schemaVersion":1,"mappingVersion":1,"baselineHash":baseline["baselineHash"],"candidateHash":candidate_hash,"hostBoundCandidateHash":candidate_hash,"entries":[{"key":"E1","action":"needs_review"}]});
        let plan_hash = store::hash(plan.to_string());
        let mut receipt = json!({"runId":"r","resultAction":"register-requirements","candidate":candidate,"augmentationPlan":plan,"augmentationPlanState":"sealed","baselineReference":reference,"originalBaselineReference":reference,
            "augmentation":{"planHash":plan_hash,"candidateHash":candidate_hash,"baselineHash":baseline["baselineHash"],"plan":plan,"created":0,"reused":0,"needsReview":1},
            "receipt":{"visible":false,"count":0,"suggestionCount":1,"allCandidatesVisible":false,"processed":true,"readBack":true}});
        for (field, body) in [
            ("candidateHandoff", candidate.to_string()),
            ("augmentationPlanHandoff", plan.to_string()),
            ("baselineHandoff", baseline.to_string()),
        ] {
            receipt[field] = json!(files::handoff(&root, "r", &body).unwrap());
        }
        let node:NodeRun=serde_json::from_value(json!({"id":"n","nodeId":"requirements-review","title":"review","type":"review","status":"running","attempt":1,"config":{"reviewInputMode":MODE},"consumed":[],"usage":{}})).unwrap();
        let input = |value: &Value| {
            let text = value.to_string();
            NodeInput {
                label: "candidate".into(),
                record: json!({"nodeId":"extract","attempt":1,"hash":store::hash(&text)}),
                handoff: Some(json!(files::handoff(&root, "r", &text).unwrap())),
                text,
            }
        };
        let manifest =
            freeze_with_augmentation("p", "r", &node, &root, &snapshots, &[input(&receipt)], true)
                .unwrap();
        assert!(
            freeze("p", "r", &node, &root, &snapshots, &[input(&receipt)]).is_err(),
            "legacy must not accept pending-only augmentation"
        );
        let audit = Arc::new(Mutex::new(ReadAudit::default()));
        audit.lock().unwrap().catalog_seen = true;
        record_list(&audit, 0, manifest.entries.len()).unwrap();
        for entry in &manifest.entries {
            if entry.reference.relative_path == "augmentation/baseline" {
                continue;
            }
            let r = &entry.reference;
            let (_, end) = read(
                &manifest,
                &ReadRequest {
                    artifact_id: r.artifact_id.clone(),
                    expected_sha256: r.sha256.clone(),
                    expected_revision: r.revision.clone(),
                    offset: 0,
                    length: Some(MAX_CHUNK),
                },
            )
            .unwrap();
            record_read(&audit, &r.artifact_id, 0, end).unwrap();
        }
        assert!(!audit.lock().unwrap().complete(&manifest));
        let r = &manifest
            .entries
            .iter()
            .find(|entry| entry.reference.relative_path == "augmentation/baseline")
            .unwrap()
            .reference;
        let (_, end) = read(
            &manifest,
            &ReadRequest {
                artifact_id: r.artifact_id.clone(),
                expected_sha256: r.sha256.clone(),
                expected_revision: r.revision.clone(),
                offset: 0,
                length: Some(MAX_CHUNK),
            },
        )
        .unwrap();
        record_read(&audit, &r.artifact_id, 0, end).unwrap();
        assert!(audit.lock().unwrap().complete(&manifest));
        for field in [
            "baselineHandoff",
            "augmentationPlanHandoff",
            "candidateHandoff",
        ] {
            let mut bad = receipt.clone();
            bad.as_object_mut().unwrap().remove(field);
            assert!(augmentation_materials(&root, "r", &snapshots, &bad).is_err());
        }
        for field in ["processed", "readBack"] {
            let mut bad = receipt.clone();
            bad["receipt"][field] = json!(false);
            assert!(augmentation_materials(&root, "r", &snapshots, &bad).is_err());
        }
        let mut bad = receipt.clone();
        bad["receipt"]["count"] = json!(1);
        assert!(augmentation_materials(&root, "r", &snapshots, &bad).is_err());
        let mut bad = receipt.clone();
        bad["augmentationPlan"]["candidateHash"] = json!(store::hash("other"));
        assert!(augmentation_materials(&root, "r", &snapshots, &bad).is_err());
        assert!(augmentation_materials(&root, "other-run", &snapshots, &receipt).is_err());
        let mut effective_reference = reference.clone();
        effective_reference["originalBaselineHash"] = baseline["baselineHash"].clone();
        effective_reference["effectiveRunId"] = json!("r");
        let mut sealed_plan = plan.clone();
        sealed_plan["effectiveBaselineRef"] = effective_reference.clone();
        let candidate_only = json!({"kind":"requirements_candidate","resultAction":"review-requirements-candidate","runId":"r","candidateState":"awaiting_review",
            "candidate":candidate,"candidateHandoff":files::handoff(&root,"r",&candidate.to_string()).unwrap(),
            "augmentationPlan":sealed_plan,"augmentationPlanHandoff":files::handoff(&root,"r",&sealed_plan.to_string()).unwrap(),"augmentationPlanState":"sealed",
            "baselineReference":effective_reference,"originalBaselineReference":reference,
            "baselineHandoff":files::handoff(&root,"r",&baseline.to_string()).unwrap()});
        let materials = candidate_materials(&root, "r", &snapshots, &candidate_only, true).unwrap();
        assert_eq!(materials.len(), 3);
        let mut bad_candidate = candidate_only.clone();
        bad_candidate["augmentationPlan"]["hostBoundCandidateHash"] =
            json!(store::hash("tampered"));
        assert!(candidate_materials(&root, "r", &snapshots, &bad_candidate, true).is_err());
        drop(manifest);
        drop(frozen);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn freeze_without_required_inputs_fails_closed() {
        let root = std::env::temp_dir().join(format!("nc-review-empty-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let node:NodeRun=serde_json::from_value(json!({"id":"n","nodeId":"review","title":"review","type":"review","status":"running","attempt":1,"config":{},"consumed":[],"usage":{}})).unwrap();
        assert!(freeze("p", "r", &node, &root, &Value::Null, &[]).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn augmentation_review_tolerates_structural_ancestors_without_handoff() {
        let root =
            std::env::temp_dir().join(format!("nc-review-structural-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let node:NodeRun=serde_json::from_value(json!({"id":"n","nodeId":"review","title":"review","type":"review","status":"running","attempt":1,"config":{},"consumed":[],"usage":{}})).unwrap();
        // start 没有产物与 handoff，却是 ancestors 收集的固定成员；它不能挡住 augment 评审。
        let structural = NodeInput {
            label: "开始（尝试1）".into(),
            text: "{}".into(),
            record: json!({"nodeId":"start","nodeType":"start","attempt":1,"hash":store::hash("{}")}),
            handoff: None,
        };
        freeze_with_augmentation("p", "r", &node, &root, &Value::Null, &[structural], true)
            .unwrap();
        // 执行型上游仍必须封存；新尝试避免复用上一份清单。
        let second:NodeRun=serde_json::from_value(json!({"id":"n2","nodeId":"review","title":"review","type":"review","status":"running","attempt":2,"config":{},"consumed":[],"usage":{}})).unwrap();
        let exec = NodeInput {
            label: "上游 scan（尝试1）".into(),
            text: "{}".into(),
            record: json!({"nodeId":"scan","nodeType":"exec","attempt":1,"hash":store::hash("{}")}),
            handoff: None,
        };
        assert_eq!(
            freeze_with_augmentation("p", "r", &second, &root, &Value::Null, &[exec], true)
                .err()
                .unwrap(),
            "REVIEW_AUGMENTATION_UNSEALED_INPUT"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn request_cannot_supply_authority_or_path() {
        for extra in ["path", "projectId", "runId", "reviewSessionId", "manifest"] {
            let mut value =
                json!({"artifactId":"a","expectedSha256":"h","expectedRevision":"r","offset":0});
            value[extra] = json!("spoof");
            assert!(serde_json::from_value::<ReadRequest>(value).is_err());
        }
        let (root, m) = fixture();
        assert!(list(
            &m,
            ListRequest {
                expected_manifest_hash: "other-run".into(),
                cursor: None,
                limit: None
            }
        )
        .is_err());
        assert!(list(
            &m,
            ListRequest {
                expected_manifest_hash: m.manifest_hash.clone(),
                cursor: Some(99),
                limit: None
            }
        )
        .is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
