//! Immutable semantic revisions and trusted, append-only candidate acceptance.
//! Only host commands may mint ReviewDecision; AI can save assisted proposals only.
use super::{
    reverse_contract::*,
    reverse_semantic::{self, CandidateDocument, ProposalValidation},
    reverse_source::{self, FrozenSourceSnapshot},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

fn error(code: &str) -> AnalysisError {
    AnalysisError::safe(code, AnalysisPhase::Finalize)
}
fn db(_: rusqlite::Error) -> AnalysisError {
    error("ANALYSIS_UNKNOWN")
}
fn json<T: Serialize>(v: &T) -> Result<String, AnalysisError> {
    serde_json::to_string(v).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))
}
fn decode<T: serde::de::DeserializeOwned>(v: &str) -> Result<T, AnalysisError> {
    serde_json::from_str(v).map_err(|_| error("ANALYSIS_OUTPUT_CONTRACT"))
}
fn request_id(id: &str) -> Result<(), AnalysisError> {
    if id.is_empty() || id.len() > 256 || id.contains('\0') {
        Err(error("ANALYSIS_INTENT_CONFLICT"))
    } else {
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CoverageOmission {
    pub file_id: Option<String>,
    pub relative_path: String,
    pub reason: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewCoverage {
    pub analyzed_file_ids: Vec<String>,
    pub omitted: Vec<CoverageOmission>,
    pub partial: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RevisionView {
    pub draft_id: String,
    pub project_id: String,
    pub revision: u64,
    pub proposal_hash: String,
    pub analysis_context: String,
    pub proposal: SemanticProposal,
    pub coverage: ReviewCoverage,
    pub validation: ProposalValidation,
    pub selection: Vec<String>,
    pub accepted: Vec<String>,
    pub state: String,
    pub created_at: i64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveReview {
    pub project_id: String,
    pub draft_id: Option<String>,
    pub expected_revision: u64,
    pub request_id: String,
    pub proposal: SemanticProposal,
    pub selection: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrepareReview {
    pub project_id: String,
    pub draft_id: String,
    pub revision: u64,
    pub proposal_hash: String,
    pub manifest_hash: String,
    pub selection: Vec<String>,
    pub request_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewPlan {
    pub schema_version: u32,
    pub project_id: String,
    pub draft_id: String,
    pub revision: u64,
    pub proposal_hash: String,
    pub manifest_hash: String,
    pub snapshot_id: String,
    pub origin_run_id: Option<String>,
    pub source_inventory_revision: String,
    pub selection: Vec<String>,
    pub id_map: BTreeMap<String, String>,
    pub targets: Vec<CandidateDocument>,
    pub managed_link_updates: Vec<ManagedLinkUpdate>,
    pub renderer_version: String,
    pub expires_at: i64,
    pub plan_hash: String,
    pub state: String,
    pub batch_id: String,
}
// Complete before/after bodies and explicit effects are frozen into the trusted plan.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedLinkUpdate {
    pub local_id: String,
    pub relative_path: String,
    pub creator_plan_hash: String,
    pub base_hash: String,
    pub base_content: String,
    pub added_child_links: Vec<String>,
}
#[derive(Clone)]
struct OwnedDocument {
    document: CandidateDocument,
    creator_plan_hash: String,
    file_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitView {
    pub plan: ReviewPlan,
    pub written: Vec<String>,
    pub pending: Vec<String>,
    pub conflicts: Vec<String>,
    pub index_refresh_required: bool,
}

// Private, non-serializable decision; a client/AI decisionRef is never accepted as authority.
pub(super) struct ReviewDecision {
    project: String,
    plan_hash: String,
    actor: String,
    expires_at: i64,
}
impl ReviewDecision {
    pub(super) fn issue(
        project: &str,
        plan_hash: &str,
        actor: &str,
        expires_at: i64,
    ) -> Result<Self, AnalysisError> {
        if actor.is_empty()
            || actor.len() > 256
            || !valid_hash(plan_hash)
            || expires_at <= crate::models::now_ms()
        {
            return Err(error("ANALYSIS_CONSENT_REQUIRED"));
        }
        Ok(Self {
            project: project.into(),
            plan_hash: plan_hash.into(),
            actor: actor.into(),
            expires_at,
        })
    }
    fn check(&self, plan: &ReviewPlan) -> Result<(), AnalysisError> {
        if self.project != plan.project_id
            || self.plan_hash != plan.plan_hash
            || self.expires_at <= crate::models::now_ms()
        {
            return Err(error("ANALYSIS_CONSENT_REQUIRED"));
        }
        Ok(())
    }
}

pub(super) fn ensure_schema(c: &Connection) -> Result<(), AnalysisError> {
    reverse_source::ensure_schema(c)?;
    c.execute_batch("CREATE TABLE IF NOT EXISTS reverse_proposal_head(
        draftId TEXT PRIMARY KEY,projectId TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),
        acceptedJson TEXT NOT NULL DEFAULT '[]',rejectionRequestId TEXT,rejectionDigest TEXT,rejectionActor TEXT,state TEXT NOT NULL CHECK(state IN('awaiting_review','rejected','accepted_candidate')),
        UNIQUE(draftId,projectId));
    CREATE TABLE IF NOT EXISTS reverse_proposal_revision(
        id TEXT PRIMARY KEY,projectId TEXT NOT NULL,draftId TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=1),
        parentRevision INTEGER,snapshotId TEXT NOT NULL,analysisContext TEXT NOT NULL CHECK(analysisContext IN('source-only','assisted')),
        proposalJson TEXT NOT NULL,proposalHash TEXT NOT NULL,validationJson TEXT NOT NULL,selectionJson TEXT NOT NULL,
        requestId TEXT NOT NULL,inputDigest TEXT NOT NULL,createdAt INTEGER NOT NULL,
        UNIQUE(draftId,revision),UNIQUE(projectId,requestId),
        FOREIGN KEY(draftId,projectId) REFERENCES reverse_proposal_head(draftId,projectId) ON DELETE RESTRICT);
    CREATE TABLE IF NOT EXISTS reverse_review_plan(
        planHash TEXT PRIMARY KEY,projectId TEXT NOT NULL,draftId TEXT NOT NULL,proposalRevision INTEGER NOT NULL,
        planJson TEXT NOT NULL,batchId TEXT NOT NULL UNIQUE,requestId TEXT NOT NULL,inputDigest TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN('prepared','committing','partial','unknown','accepted_candidate','rejected','expired')),
        expiresAt INTEGER NOT NULL,decisionRef TEXT,commitRequestId TEXT,commitDigest TEXT,indexState TEXT NOT NULL DEFAULT 'pending',
        createdAt INTEGER NOT NULL,UNIQUE(projectId,requestId),UNIQUE(projectId,commitRequestId),
        FOREIGN KEY(draftId,proposalRevision) REFERENCES reverse_proposal_revision(draftId,revision) ON DELETE RESTRICT);
    CREATE INDEX IF NOT EXISTS idx_reverse_revision_project ON reverse_proposal_revision(projectId,draftId,revision);
    CREATE TABLE IF NOT EXISTS reverse_review_creation(
        batchId TEXT NOT NULL,targetId TEXT NOT NULL,fileId TEXT NOT NULL CHECK(length(fileId)>0),
        PRIMARY KEY(batchId,targetId),
        FOREIGN KEY(batchId,targetId) REFERENCES sync_target_journal(batchId,targetId) ON DELETE RESTRICT);") .map_err(db)
}
pub(super) fn head_revision(
    c: &Connection,
    project: &str,
    draft: &str,
) -> Result<u64, AnalysisError> {
    c.query_row(
        "SELECT revision FROM reverse_proposal_head WHERE draftId=?1 AND projectId=?2",
        params![draft, project],
        |r| r.get(0),
    )
    .optional()
    .map_err(db)?
    .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))
}
pub(super) fn read_revision(
    c: &Connection,
    project: &str,
    draft: &str,
    revision: Option<u64>,
) -> Result<RevisionView, AnalysisError> {
    let head = head_revision(c, project, draft)?;
    let revision = revision.unwrap_or(head);
    let (body,hash,context,validation,selection,at,snapshot_id):(String,String,String,String,String,i64,String)=c.query_row("SELECT proposalJson,proposalHash,analysisContext,validationJson,selectionJson,createdAt,snapshotId FROM reverse_proposal_revision WHERE projectId=?1 AND draftId=?2 AND revision=?3",params![project,draft,revision],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).optional().map_err(db)?.ok_or_else(||error("ANALYSIS_SCOPE_CHANGED"))?;
    let (accepted,state):(String,String)=c.query_row("SELECT acceptedJson,state FROM reverse_proposal_head WHERE projectId=?1 AND draftId=?2",params![project,draft],|r|Ok((r.get(0)?,r.get(1)?))).map_err(db)?;
    let proposal: SemanticProposal = decode(&body)?;
    if reverse_semantic::proposal_hash(&proposal)? != hash
        || proposal.snapshot_id != snapshot_id
    {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    let snapshot = reverse_source::read_snapshot_existing(c, project, &snapshot_id)?;
    let coverage = review_coverage(&snapshot, &proposal)?;
    Ok(RevisionView {
        draft_id: draft.into(),
        project_id: project.into(),
        revision,
        proposal_hash: hash,
        analysis_context: context,
        proposal,
        coverage,
        validation: decode(&validation)?,
        selection: decode(&selection)?,
        accepted: decode(&accepted)?,
        state,
        created_at: at,
    })
}
fn review_coverage(
    snapshot: &FrozenSourceSnapshot,
    proposal: &SemanticProposal,
) -> Result<ReviewCoverage, AnalysisError> {
    let files: BTreeMap<_, _> = snapshot
        .files()
        .iter()
        .map(|f| (f.summary.file_id.as_str(), f.summary.relative_path.as_str()))
        .collect();
    let mut omitted: Vec<CoverageOmission> = snapshot
        .omissions()
        .iter()
        .map(|o| CoverageOmission {
            file_id: None,
            relative_path: o.path.clone(),
            reason: o.reason.clone(),
        })
        .collect();
    for entry in &proposal.coverage.omitted {
        let relative_path = files
            .get(entry.file_id.as_str())
            .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        omitted.push(CoverageOmission {
            file_id: Some(entry.file_id.clone()),
            relative_path: (*relative_path).into(),
            reason: entry.reason.clone(),
        });
    }
    omitted.sort_by(|a, b| {
        (&a.relative_path, &a.reason, &a.file_id).cmp(&(&b.relative_path, &b.reason, &b.file_id))
    });
    Ok(ReviewCoverage {
        analyzed_file_ids: proposal.coverage.analyzed_file_ids.clone(),
        partial: !omitted.is_empty(),
        omitted,
    })
}
pub(super) fn list_revisions(
    c: &Connection,
    project: &str,
) -> Result<Vec<RevisionView>, AnalysisError> {
    let mut stmt = c
        .prepare("SELECT draftId FROM reverse_proposal_head WHERE projectId=?1 ORDER BY draftId")
        .map_err(db)?;
    let ids = stmt
        .query_map([project], |r| r.get::<_, String>(0))
        .map_err(db)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db)?;
    ids.iter()
        .map(|id| read_revision(c, project, id, None))
        .collect()
}
// Must run in caller's short transaction. The run-finalizer and candidate CAS share one commit.
fn save_inner(
    c: &Connection,
    input: &SaveReview,
    snapshot: &FrozenSourceSnapshot,
    context: &str,
) -> Result<RevisionView, AnalysisError> {
    request_id(&input.request_id)?;
    let validation = reverse_semantic::validate(&input.proposal, snapshot)?;
    let selection = if input.selection.is_empty() {
        vec![]
    } else {
        reverse_semantic::selection_closure(&input.proposal, &input.selection)?
    };
    let digest = domain_hash(
        "nestcraft/reverse-save/v1",
        &serde_json::json!({"input":input,"context":context}),
    )?;
    let old:Option<(String,u64,String)>=c.query_row("SELECT draftId,revision,inputDigest FROM reverse_proposal_revision WHERE projectId=?1 AND requestId=?2",params![input.project_id,input.request_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(db)?;
    if let Some((id, revision, hash)) = old {
        if hash != digest {
            return Err(error("ANALYSIS_INTENT_CONFLICT"));
        }
        return read_revision(c, &input.project_id, &id, Some(revision));
    }
    if let Some(id) = &input.draft_id {
        let pending:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM reverse_review_plan WHERE projectId=?1 AND draftId=?2 AND state IN('committing','partial','unknown'))",params![input.project_id,id],|r|r.get(0)).map_err(db)?;
        if pending {
            return Err(error("ANALYSIS_RECONCILE_REQUIRED"));
        }
    }
    let draft = match &input.draft_id {
        Some(id) => {
            let old = read_revision(c, &input.project_id, id, None)?;
            if old.revision != input.expected_revision
                || old.state == "rejected"
                || old.proposal.snapshot_id != input.proposal.snapshot_id
            {
                return Err(error("ANALYSIS_STALE_RESULT"));
            }
            // Accepted nodes and their claims stay immutable; unselected nodes remain editable.
            let accepted: BTreeSet<_> = old.accepted.iter().collect();
            for node in old
                .proposal
                .nodes
                .iter()
                .filter(|n| accepted.contains(&n.local_id))
            {
                if !input.proposal.nodes.contains(node) {
                    return Err(error("ANALYSIS_ACCEPTED_NODE_LOCKED"));
                }
            }
            if !old.accepted.is_empty() && old.proposal.claims != input.proposal.claims {
                return Err(error("ANALYSIS_ACCEPTED_NODE_LOCKED"));
            }
            if !old.accepted.is_empty()
                && context == "source-only"
                && input.request_id.starts_with("run:")
            {
                // A new model run cannot inherit the prior run's already-created parent documents.
                return Err(error("ANALYSIS_ACCEPTED_NODE_LOCKED"));
            }
            id.clone()
        }
        None => {
            if input.expected_revision != 0 {
                return Err(error("ANALYSIS_STALE_RESULT"));
            }
            crate::models::new_id("reverse-semantic")
        }
    };
    let revision = input
        .expected_revision
        .checked_add(1)
        .filter(|v| *v <= 9_007_199_254_740_991)
        .ok_or_else(|| error("ANALYSIS_BUDGET_EXCEEDED"))?;
    if input.draft_id.is_none(){c.execute("INSERT INTO reverse_proposal_head(draftId,projectId,revision,state) VALUES(?1,?2,?3,'awaiting_review')",params![draft,input.project_id,revision]).map_err(db)?;}
    else if c.execute("UPDATE reverse_proposal_head SET revision=?1,state='awaiting_review' WHERE projectId=?2 AND draftId=?3 AND revision=?4 AND state!='rejected'",params![revision,input.project_id,draft,input.expected_revision]).map_err(db)?!=1{return Err(error("ANALYSIS_STALE_RESULT"));}
    let hash = reverse_semantic::proposal_hash(&input.proposal)?;
    c.execute("INSERT INTO reverse_proposal_revision(id,projectId,draftId,revision,parentRevision,snapshotId,analysisContext,proposalJson,proposalHash,validationJson,selectionJson,requestId,inputDigest,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",params![crate::models::new_id("reverse-revision"),input.project_id,draft,revision,(input.expected_revision>0).then_some(input.expected_revision),input.proposal.snapshot_id,context,json(&input.proposal)?,hash,json(&validation)?,json(&selection)?,input.request_id,digest,crate::models::now_ms()]).map_err(db)?;
    read_revision(c, &input.project_id, &draft, Some(revision))
}
pub(super) fn save_review(
    c: &Connection,
    input: &SaveReview,
) -> Result<RevisionView, AnalysisError> {
    ensure_schema(c)?;
    let snapshot =
        reverse_source::read_snapshot(c, &input.project_id, &input.proposal.snapshot_id)?;
    let root = super::reverse::project_root(c, &input.project_id)
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    snapshot.verify_live(&root)?;
    // Human editing does not erase source-only provenance; ordinary AI submission is assisted.
    let context = match &input.draft_id {
        Some(id) => read_revision(c, &input.project_id, id, None)?.analysis_context,
        None => "assisted".into(),
    };
    let tx = c.unchecked_transaction().map_err(db)?;
    let result = save_inner(&tx, input, &snapshot, &context)?;
    tx.commit().map_err(db)?;
    Ok(result)
}
pub(super) fn propose_assisted(
    c: &Connection,
    input: &SaveReview,
) -> Result<RevisionView, AnalysisError> {
    ensure_schema(c)?;
    if let Some(id) = &input.draft_id {
        if read_revision(c, &input.project_id, id, None)?.analysis_context != "assisted" {
            return Err(error("ANALYSIS_PERMISSION_DENIED"));
        }
    }
    let snapshot =
        reverse_source::read_snapshot(c, &input.project_id, &input.proposal.snapshot_id)?;
    let root = super::reverse::project_root(c, &input.project_id)
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    snapshot.verify_live(&root)?;
    let tx = c.unchecked_transaction().map_err(db)?;
    let result = save_inner(&tx, input, &snapshot, "assisted")?;
    tx.commit().map_err(db)?;
    Ok(result)
}
pub(super) fn create_from_run(
    c: &Connection,
    project: &str,
    draft: Option<&str>,
    expected: u64,
    proposal: &SemanticProposal,
    snapshot: &FrozenSourceSnapshot,
    run_id: &str,
) -> Result<RevisionView, AnalysisError> {
    let input = SaveReview {
        project_id: project.into(),
        draft_id: draft.map(str::to_string),
        expected_revision: expected,
        request_id: format!("run:{run_id}"),
        proposal: proposal.clone(),
        selection: vec![],
    };
    save_inner(c, &input, snapshot, "source-only")
}

#[derive(Serialize)]
struct Inventory {
    entries: BTreeMap<String, String>,
    used: BTreeSet<String>,
}
fn inventory(
    root: &Path,
    ignore: &BTreeMap<String, String>,
    restore: &BTreeMap<String, String>,
) -> Result<Inventory, AnalysisError> {
    let plan = root.join("docs/Plan");
    // Check all ancestors even when Plan does not yet exist.
    checked_target(root, "docs/Plan/Epic/EPIC-000-逆向候选.md", false)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    let mut result = Inventory {
        entries: BTreeMap::new(),
        used: BTreeSet::new(),
    };
    if !plan.exists() {
        return Ok(result);
    }
    let complete = crate::commands::projects::collect_requirement_sources(root)
        .map_err(|_| error("ANALYSIS_REQUIREMENTS_INCOMPLETE"))?;
    if !complete.complete {
        return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
    }
    static RE_ID: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)^(EPIC|FEAT|STORY)-([0-9]+)(?:-|$)").expect("valid id regex")
    });
    static RE_FM: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"(?mi)^id:\s*["']?((?:EPIC|FEAT|STORY)-[0-9]+)["']?\s*$"#)
            .expect("valid frontmatter id regex")
    });
    let id = &*RE_ID;
    let fm = &*RE_FM;
    let mut count = 0;
    let mut total = 0usize;
    for entry in walkdir::WalkDir::new(&plan)
        .follow_links(false)
        .max_depth(64)
    {
        let entry = entry.map_err(|_| error("ANALYSIS_REQUIREMENTS_INCOMPLETE"))?;
        count += 1;
        if count > 8192 {
            return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
        }
        let meta = std::fs::symlink_metadata(entry.path())
            .map_err(|_| error("ANALYSIS_REQUIREMENTS_INCOMPLETE"))?;
        if crate::commands::fs::guard::reparse(&meta) {
            return Err(error("ANALYSIS_TARGET_CONFLICT"));
        }
        if entry.depth() == 64 && meta.is_dir() {
            return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
        }
        if !meta.is_file() {
            continue;
        }
        if !entry
            .path()
            .extension()
            .map(|e| {
                ["md", "markdown"]
                    .iter()
                    .any(|ext| e.to_string_lossy().eq_ignore_ascii_case(ext))
            })
            .unwrap_or(false)
        {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(root)
            .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?
            .to_string_lossy()
            .replace('\\', "/");
        let body = read_file(root, &relative)?;
        total = total
            .checked_add(body.len())
            .ok_or_else(|| error("ANALYSIS_REQUIREMENTS_INCOMPLETE"))?;
        if total > 64 * 1024 * 1024 {
            return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
        }
        let hash = bytes_hash(&body);
        if let Some(expected) = ignore.get(&relative) {
            if expected == &hash {
                continue;
            }
            return Err(error("ANALYSIS_TARGET_CONFLICT"));
        }
        if result
            .entries
            .insert(
                relative.to_lowercase(),
                restore.get(&relative).cloned().unwrap_or(hash),
            )
            .is_some()
        {
            return Err(error("ANALYSIS_TARGET_CONFLICT"));
        }
        if let Some(capture) = id.captures(&entry.file_name().to_string_lossy()) {
            insert_id(&mut result.used, &capture[1], &capture[2])?;
        }
        let text =
            std::str::from_utf8(&body).map_err(|_| error("ANALYSIS_REQUIREMENTS_INCOMPLETE"))?;
        for capture in fm.captures_iter(text) {
            if let Some((prefix, number)) = capture[1].split_once('-') {
                insert_id(&mut result.used, prefix, number)?;
            }
        }
    }
    // The authoritative parser may recognize identity forms beyond filename/front matter.
    for source in complete.sources {
        if ignore.contains_key(&source.relative_uri.replace('\\', "/")) {
            continue;
        }
        if let Some(node) = source.node {
            if let Some((prefix, number)) = node.entity_id.split_once('-') {
                if ["EPIC", "FEAT", "STORY"].contains(&prefix.to_uppercase().as_str()) {
                    insert_id(&mut result.used, prefix, number)?;
                }
            }
        }
    }
    Ok(result)
}
fn insert_id(used: &mut BTreeSet<String>, prefix: &str, number: &str) -> Result<(), AnalysisError> {
    let number: u64 = number
        .parse()
        .map_err(|_| error("ANALYSIS_REQUIREMENTS_INCOMPLETE"))?;
    if number > 999_999_999 {
        return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
    }
    used.insert(format!("{}-{number:03}", prefix.to_uppercase()));
    Ok(())
}
fn checked_target(root: &Path, relative: &str, create: bool) -> Result<PathBuf, AnalysisError> {
    let parts: Vec<_> = relative.split('/').collect();
    let valid = (parts.len() == 4
        && parts[0] == "docs"
        && parts[1] == "Plan"
        && ["Epic", "Feature", "Story"].contains(&parts[2]))
        || (parts.len() == 3 && parts[0] == "docs" && ["PRD", "LLD", "DB"].contains(&parts[1]));
    if !valid
        || parts
            .iter()
            .any(|p| p.is_empty() || p.starts_with('.') || p.contains(['\\', ':']))
        || !parts.last().unwrap_or(&"").ends_with("-逆向候选.md")
    {
        return Err(error("ANALYSIS_TARGET_CONFLICT"));
    }
    let mut current = root.to_path_buf();
    for part in &parts[..parts.len() - 1] {
        // Pin all existing ancestors while creating each missing child directory.
        let pin = crate::commands::fs::guard::RootedPath::new(
            root.to_str()
                .ok_or_else(|| error("ANALYSIS_TARGET_CONFLICT"))?,
            current
                .to_str()
                .ok_or_else(|| error("ANALYSIS_TARGET_CONFLICT"))?,
            false,
        )
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(m) if m.is_dir() && !crate::commands::fs::guard::reparse(&m) => (),
            Ok(_) => return Err(error("ANALYSIS_TARGET_CONFLICT")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if create {
                    std::fs::create_dir(&current).map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
                } else {
                    return Ok(root.join(relative));
                }
            }
            Err(_) => return Err(error("ANALYSIS_TARGET_CONFLICT")),
        }
        pin.verify()
            .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    }
    Ok(root.join(relative))
}
fn read_file(root: &Path, relative: &str) -> Result<Vec<u8>, AnalysisError> {
    read_file_identity(root, relative).map(|(body, _)| body)
}
fn read_file_identity(root: &Path, relative: &str) -> Result<(Vec<u8>, String), AnalysisError> {
    let guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_TARGET_CONFLICT"))?,
        relative,
        false,
    )
    .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    let mut file = guard
        .read()
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    let id = crate::commands::fs::guard::identity(&file)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    let mut body = Vec::new();
    if file
        .metadata()
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?
        .len()
        > 1024 * 1024
    {
        return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
    }
    Read::by_ref(&mut file)
        .take(1024 * 1024 + 1)
        .read_to_end(&mut body)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    guard
        .verify()
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    if body.len() > 1024 * 1024 {
        return Err(error("ANALYSIS_REQUIREMENTS_INCOMPLETE"));
    }
    if crate::commands::fs::guard::identity(&file).map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?
        != id
    {
        return Err(error("ANALYSIS_TARGET_CONFLICT"));
    }
    Ok((body, id))
}
fn plan_hash(plan: &ReviewPlan) -> Result<String, AnalysisError> {
    // Mutable execution state/batch identity never enter the frozen decision payload.
    domain_hash(
        "nestcraft/reverse-review-plan/v1",
        &serde_json::json!({"schemaVersion":plan.schema_version,"projectId":plan.project_id,"draftId":plan.draft_id,"revision":plan.revision,"proposalHash":plan.proposal_hash,"manifestHash":plan.manifest_hash,"snapshotId":plan.snapshot_id,"originRunId":plan.origin_run_id,"sourceInventoryRevision":plan.source_inventory_revision,"selection":plan.selection,"idMap":plan.id_map,"targets":plan.targets,"managedLinkUpdates":plan.managed_link_updates,"rendererVersion":plan.renderer_version,"expiresAt":plan.expires_at}),
    )
}
fn render_targets(
    proposal: &SemanticProposal,
    selection: &[String],
    ids: &BTreeMap<String, String>,
) -> Result<Vec<CandidateDocument>, AnalysisError> {
    let mut targets = reverse_semantic::render_documents(proposal, selection, ids)?;
    for node in proposal
        .nodes
        .iter()
        .filter(|n| n.kind == NodeKind::Feature && selection.contains(&n.local_id))
    {
        let id = ids
            .get(&node.local_id)
            .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        let mut stories = String::new();
        for story in proposal.nodes.iter().filter(|n| {
            n.parent_local_id.as_deref() == Some(node.local_id.as_str())
                && selection.contains(&n.local_id)
        }) {
            let sid = ids
                .get(&story.local_id)
                .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
            stories.push_str(&format!(
                "- [{sid}](../Plan/Story/{sid}-逆向候选.md)：以该Story的SC/AC候选为唯一明细。\n"
            ));
        }
        let mut facts = String::new();
        let relevant: BTreeSet<&str> = proposal
            .nodes
            .iter()
            .filter(|n| {
                selection.contains(&n.local_id)
                    && (n.local_id == node.local_id
                        || n.parent_local_id.as_deref() == Some(node.local_id.as_str()))
            })
            .flat_map(|n| {
                n.claim_ids.iter().chain(n.scenarios.iter().flat_map(|s| {
                    s.claim_ids
                        .iter()
                        .chain(s.acceptance.iter().flat_map(|a| a.claim_ids.iter()))
                }))
            })
            .map(String::as_str)
            .collect();
        for claim in proposal
            .claims
            .iter()
            .filter(|c| relevant.contains(c.id.as_str()))
        {
            facts.push_str(&format!(
                "- {} / {:?} / {:?}：{}\n",
                claim.id,
                claim.kind,
                claim.provenance,
                claim.text.replace(['\r', '\n'], " ")
            ));
            for e in &claim.evidence {
                facts.push_str(&format!(
                    "  - {}:{}–{}；source={}；excerpt={}\n",
                    e.file_id, e.start_line, e.end_line, e.source_hash, e.excerpt_hash
                ));
            }
        }
        let unknowns = proposal
            .unknowns
            .iter()
            .map(|s| format!("- {}\n", s.replace(['\r', '\n'], " ")))
            .collect::<String>();
        for kind in ["PRD", "LLD", "DB"] {
            let formal = format!("{kind}-{id}");
            let details=match kind{
                "PRD"=>format!("## 目标与范围候选\n\n{}\n\n## 场景与验收标准\n\n{}\n## 未知项\n\n{}",node.value,stories,unknowns),
                "LLD"=>format!("## 已编码行为证据与实现机制候选\n\n{}\n## 未确定的方案与质量约束\n\n{}\n源码未能证明的架构、接口承诺、性能和历史取舍均不得据此确认。",facts,unknowns),
                _=>format!("## 数据行为证据与待确认模型\n\n{}\n## 未知项\n\n{}\n字段类型、索引、关系、权限及迁移策略须逐项核对源码；不能据缺少证据推定无需数据库。本文不执行迁移。",facts,unknowns),
            };
            let body=format!("# {formal}：逆向资料候选\n\n- 状态：待澄清；未确认、未实现计划、未验收。\n- 唯一关联：[{id}](../Plan/Feature/{id}-逆向候选.md)。\n- 快照：{}；manifest：{}。\n- 本资料只记录源码证据与推断；不恢复历史原文或授予编码权限。\n\n{}\n",proposal.snapshot_id,proposal.manifest_hash,details);
            targets.push(CandidateDocument {
                local_id: format!("{}:{kind}", node.local_id),
                kind: kind.into(),
                relative_path: format!("docs/{kind}/{formal}-逆向候选.md"),
                formal_id: formal,
                content_hash: bytes_hash(body.as_bytes()),
                content: body,
            });
        }
    }
    for target in targets.iter_mut().filter(|t| t.kind == "Feature") {
        target.content.push_str(&format!("\n## 关联候选资料\n\n- [需求](../../PRD/PRD-{}-逆向候选.md)\n- [方案](../../LLD/LLD-{}-逆向候选.md)\n- [数据](../../DB/DB-{}-逆向候选.md)\n",target.formal_id,target.formal_id,target.formal_id));
        target.content_hash = bytes_hash(target.content.as_bytes());
    }
    for target in targets
        .iter_mut()
        .filter(|t| ["Epic", "Feature"].contains(&t.kind.as_str()))
    {
        if !target.content.contains("\n## 子项\n\n") {
            target.content = target.content.replacen(
                "\n## 场景与验收候选\n",
                "\n## 子项\n\n\n## 场景与验收候选\n",
                1,
            );
        }
        let start = target
            .content
            .find("\n## 子项\n\n")
            .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        let end = target.content[start..]
            .find("\n## 场景与验收候选\n")
            .map(|n| start + n)
            .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        let links = target.content[start + "\n## 子项\n\n".len()..end].to_string();
        target.content.replace_range(start..end, &format!("\n## 子项\n\n<!-- reverse-managed-children:v2 -->\n{}<!-- /reverse-managed-children:v2 -->\n",links));
        target.content_hash = bytes_hash(target.content.as_bytes());
    }
    // Stable output order is part of renderer_version and the plan hash.
    targets.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(targets)
}

const CHILD_START: &str = "<!-- reverse-managed-children:v2 -->\n";
const CHILD_END: &str = "<!-- /reverse-managed-children:v2 -->";
fn child_range(body: &str) -> Result<std::ops::Range<usize>, AnalysisError> {
    if body.matches(CHILD_START).count() != 1 || body.matches(CHILD_END).count() != 1 {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    let start = body
        .find(CHILD_START)
        .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?
        + CHILD_START.len();
    let end = body
        .find(CHILD_END)
        .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
    if start > end {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    Ok(start..end)
}
fn link_delta(before: &str, after: &str) -> Result<Vec<String>, AnalysisError> {
    let a = child_range(before)?;
    let b = child_range(after)?;
    if before[..a.start] != after[..b.start] || before[a.end..] != after[b.end..] {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    let old: BTreeSet<_> = before[a].lines().collect();
    let new: BTreeSet<_> = after[b.clone()].lines().collect();
    if !old.is_subset(&new)
        || after[b.clone()].lines().count() != new.len()
        || new
            .iter()
            .any(|s| !s.starts_with("- [") || !s.ends_with("-逆向候选.md)"))
    {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    Ok(new.difference(&old).map(|s| s.to_string()).collect())
}
fn update_for<'a>(
    plan: &'a ReviewPlan,
    target: &CandidateDocument,
) -> Option<&'a ManagedLinkUpdate> {
    plan.managed_link_updates
        .iter()
        .find(|u| u.local_id == target.local_id && u.relative_path == target.relative_path)
}
// Reconstruct ownership from successful, exact journal entries. A filename or marker is no proof.
fn owned_documents(
    c: &Connection,
    project: &str,
    draft: &str,
    snapshot: &str,
    run: Option<&str>,
) -> Result<BTreeMap<String, OwnedDocument>, AnalysisError> {
    let mut statement=c.prepare("SELECT planHash FROM reverse_review_plan WHERE projectId=?1 AND draftId=?2 AND state='accepted_candidate' ORDER BY rowid").map_err(db)?;
    let hashes = statement
        .query_map(params![project, draft], |r| r.get::<_, String>(0))
        .map_err(db)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db)?;
    let mut owned: BTreeMap<String, OwnedDocument> = BTreeMap::new();
    for hash in hashes {
        let plan = read_plan(c, project, &hash)?;
        if plan.snapshot_id != snapshot || plan.origin_run_id.as_deref() != run {
            return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
        }
        for target in &plan.targets {
            if checked_journal(c, &plan, target)? != "applied" {
                return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
            }
            let (creator, file_id) = if let Some(update) = update_for(&plan, target) {
                let old = owned
                    .get(&target.local_id)
                    .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
                if old.creator_plan_hash != update.creator_plan_hash
                    || old.document.content_hash != update.base_hash
                    || old.document.content != update.base_content
                    || old.document.formal_id != target.formal_id
                    || old.document.relative_path != target.relative_path
                {
                    return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
                }
                (old.creator_plan_hash.clone(), old.file_id.clone())
            } else {
                if owned.contains_key(&target.local_id) {
                    return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
                }
                let id = creation_id(c, &plan, target)?
                    .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
                (hash.clone(), id)
            };
            owned.insert(
                target.local_id.clone(),
                OwnedDocument {
                    document: target.clone(),
                    creator_plan_hash: creator,
                    file_id,
                },
            );
        }
    }
    Ok(owned)
}
fn origin_run(c: &Connection, view: &RevisionView) -> Result<Option<String>, AnalysisError> {
    if view.analysis_context != "source-only" {
        return Ok(None);
    }
    let request:Option<String>=c.query_row("SELECT requestId FROM reverse_proposal_revision WHERE projectId=?1 AND draftId=?2 AND revision<=?3 AND requestId LIKE 'run:%' ORDER BY revision DESC LIMIT 1",params![view.project_id,view.draft_id,view.revision],|r|r.get(0)).optional().map_err(db)?;
    let run = request
        .and_then(|r| r.strip_prefix("run:").map(str::to_string))
        .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
    let valid:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM reverse_analysis_run WHERE id=?1 AND projectId=?2 AND draftId=?3 AND snapshotId=?4 AND state='awaiting_review')",params![run,view.project_id,view.draft_id,view.proposal.snapshot_id],|r|r.get(0)).map_err(db)?;
    if !valid {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    Ok(Some(run))
}
fn verify_managed_parent(root: &Path, old: &OwnedDocument) -> Result<(), AnalysisError> {
    if !["Epic", "Feature"].contains(&old.document.kind.as_str())
        || !read_file_identity(root, &old.document.relative_path)
            .map(|(body, id)| bytes_hash(&body) == old.document.content_hash && id == old.file_id)
            .unwrap_or(false)
    {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    Ok(())
}
pub(super) fn read_plan(
    c: &Connection,
    project: &str,
    hash: &str,
) -> Result<ReviewPlan, AnalysisError> {
    let (body, state): (String, String) = c
        .query_row(
            "SELECT planJson,state FROM reverse_review_plan WHERE projectId=?1 AND planHash=?2",
            params![project, hash],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db)?
        .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?;
    let mut plan: ReviewPlan = decode(&body)?;
    if plan.project_id != project || plan.plan_hash != hash || plan_hash(&plan)? != hash {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    if plan.schema_version != 2 || plan.renderer_version != "semantic-plan-v2-managed-links" {
        return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
    }
    for target in &plan.targets {
        if bytes_hash(target.content.as_bytes()) != target.content_hash {
            return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
        }
    }
    let mut paths = BTreeSet::new();
    for update in &plan.managed_link_updates {
        let target = plan
            .targets
            .iter()
            .find(|t| t.local_id == update.local_id && t.relative_path == update.relative_path)
            .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        if !paths.insert(&update.relative_path)
            || !["Epic", "Feature"].contains(&target.kind.as_str())
            || bytes_hash(update.base_content.as_bytes()) != update.base_hash
            || !valid_hash(&update.creator_plan_hash)
            || link_delta(&update.base_content, &target.content)? != update.added_child_links
        {
            return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
        }
    }
    plan.state = state;
    Ok(plan)
}
pub(super) fn prepare(c: &Connection, input: &PrepareReview) -> Result<ReviewPlan, AnalysisError> {
    ensure_schema(c)?;
    request_id(&input.request_id)?;
    let digest = domain_hash("nestcraft/reverse-prepare/v1", input)?;
    let old:Option<(String,String)>=c.query_row("SELECT planHash,inputDigest FROM reverse_review_plan WHERE projectId=?1 AND requestId=?2",params![input.project_id,input.request_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(db)?;
    if let Some((hash, old)) = old {
        if old != digest {
            return Err(error("ANALYSIS_INTENT_CONFLICT"));
        }
        return read_plan(c, &input.project_id, &hash);
    }
    let view = read_revision(c, &input.project_id, &input.draft_id, None)?;
    if view.revision != input.revision
        || view.proposal_hash != input.proposal_hash
        || view.proposal.manifest_hash != input.manifest_hash
        || view.state != "awaiting_review"
    {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    let selection = reverse_semantic::selection_closure(&view.proposal, &input.selection)?;
    if selection != view.selection
        || selection.iter().all(|id| view.accepted.contains(id))
        || view.proposal.nodes.iter().any(|n| {
            n.kind == NodeKind::Story
                && selection.contains(&n.local_id)
                && view.accepted.contains(&n.local_id)
        })
    {
        return Err(error("ANALYSIS_REVIEW_SELECTION_CHANGED"));
    }
    let pending:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM reverse_review_plan WHERE projectId=?1 AND draftId=?2 AND state IN('committing','partial','unknown'))",params![input.project_id,input.draft_id],|r|r.get(0)).map_err(db)?;
    if pending {
        return Err(error("ANALYSIS_RECONCILE_REQUIRED"));
    }
    let root = super::reverse::project_root(c, &input.project_id)
        .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let snapshot = reverse_source::read_snapshot(c, &input.project_id, &view.proposal.snapshot_id)?;
    snapshot.verify_proposal_sources(&root, &view.proposal)?;
    let inv = inventory(&root, &BTreeMap::new(), &BTreeMap::new())?;
    let inventory_hash = domain_hash("nestcraft/reverse-inventory/v1", &inv)?;
    let mut used = inv.used;
    let origin = origin_run(c, &view)?;
    let owned = owned_documents(
        c,
        &input.project_id,
        &input.draft_id,
        &view.proposal.snapshot_id,
        origin.as_deref(),
    )?;
    let mut ids: BTreeMap<String, String> = owned
        .iter()
        .map(|(id, o)| (id.clone(), o.document.formal_id.clone()))
        .collect();
    for id in &selection {
        if view.accepted.contains(id) {
            let old = owned
                .get(id)
                .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
            verify_managed_parent(&root, old)?;
            continue;
        }
        let node = view
            .proposal
            .nodes
            .iter()
            .find(|n| &n.local_id == id)
            .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?;
        let prefix = match node.kind {
            NodeKind::Epic => "EPIC",
            NodeKind::Feature => "FEAT",
            NodeKind::Story => "STORY",
        };
        let next = (1..=999_999u64)
            .map(|n| format!("{prefix}-{n:03}"))
            .find(|id| !used.contains(id))
            .ok_or_else(|| error("ANALYSIS_TARGET_CONFLICT"))?;
        used.insert(next.clone());
        ids.insert(id.clone(), next);
    }
    let combined: Vec<_> = selection
        .iter()
        .chain(view.accepted.iter())
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let rendered = render_targets(&view.proposal, &combined, &ids)?;
    let mut targets = Vec::new();
    let mut updates = Vec::new();
    let mut rendered_ids = BTreeSet::new();
    for mut target in rendered {
        if !rendered_ids.insert(target.local_id.clone()) {
            return Err(error("ANALYSIS_OUTPUT_CONTRACT"));
        }
        let base_local = if ["Epic", "Feature", "Story"].contains(&target.kind.as_str()) {
            target.local_id.as_str()
        } else {
            target
                .local_id
                .strip_suffix(&format!(":{}", target.kind))
                .ok_or_else(|| error("ANALYSIS_OUTPUT_CONTRACT"))?
        };
        if !selection.contains(&base_local.to_string()) {
            continue;
        }
        if view.accepted.contains(&base_local.to_string()) {
            if !["Epic", "Feature"].contains(&target.kind.as_str()) {
                continue;
            }
            let old = owned
                .get(&target.local_id)
                .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
            let old_range = child_range(&old.document.content)?;
            let new_range = child_range(&target.content)?;
            let mut body = old.document.content.clone();
            body.replace_range(old_range, &target.content[new_range]);
            target.content = body;
            target.content_hash = bytes_hash(target.content.as_bytes());
            let added = link_delta(&old.document.content, &target.content)?;
            if added.is_empty() {
                // Keep its stable ID in the closure without staging any write.
                continue;
            }
            updates.push(ManagedLinkUpdate {
                local_id: target.local_id.clone(),
                relative_path: target.relative_path.clone(),
                creator_plan_hash: old.creator_plan_hash.clone(),
                base_hash: old.document.content_hash.clone(),
                base_content: old.document.content.clone(),
                added_child_links: added,
            });
        }
        targets.push(target);
    }
    targets.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    updates.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    for target in &targets {
        let path = checked_target(&root, &target.relative_path, false)
            .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
        if !updates
            .iter()
            .any(|u| u.relative_path == target.relative_path)
            && path
                .try_exists()
                .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?
        {
            return Err(error("ANALYSIS_TARGET_CONFLICT"));
        }
    }
    let mut plan = ReviewPlan {
        schema_version: 2,
        project_id: input.project_id.clone(),
        draft_id: input.draft_id.clone(),
        revision: input.revision,
        proposal_hash: input.proposal_hash.clone(),
        manifest_hash: input.manifest_hash.clone(),
        snapshot_id: view.proposal.snapshot_id.clone(),
        origin_run_id: origin,
        source_inventory_revision: inventory_hash,
        selection,
        id_map: ids,
        targets,
        managed_link_updates: updates,
        renderer_version: "semantic-plan-v2-managed-links".into(),
        expires_at: crate::models::now_ms() + 900_000,
        plan_hash: String::new(),
        state: "prepared".into(),
        batch_id: crate::models::new_id("reverse-review-batch"),
    };
    plan.plan_hash = plan_hash(&plan)?;
    let tx = c.unchecked_transaction().map_err(db)?;
    if head_revision(&tx, &input.project_id, &input.draft_id)? != input.revision {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    tx.execute("INSERT INTO sync_batch(id,projectId,origin,causationId,idempotencyKey,inputManifestHash,proposalRef,proposalHash,state,createdAt,updatedAt) VALUES(?1,?2,'recovery',?3,?4,?5,?6,?7,'prepared',?8,?8)",params![plan.batch_id,plan.project_id,plan.draft_id,format!("semantic:{}",plan.plan_hash),plan.manifest_hash,format!("reverse-semantic:{}",plan.plan_hash),plan.proposal_hash,crate::models::now_ms()]).map_err(db)?;
    for target in &plan.targets {
        let base = update_for(&plan, target)
            .map(|u| u.base_hash.as_str())
            .unwrap_or("missing");
        tx.execute("INSERT INTO sync_target_journal(batchId,targetId,kind,baseHash,newHash,stagingRef,targetUri,applyState,updatedAt) VALUES(?1,?2,'document',?7,?3,?4,?5,'staged',?6)",params![plan.batch_id,target.formal_id,target.content_hash,plan.plan_hash,target.relative_path,crate::models::now_ms(),base]).map_err(db)?;
    }
    tx.execute("INSERT INTO reverse_review_plan(planHash,projectId,draftId,proposalRevision,planJson,batchId,requestId,inputDigest,state,expiresAt,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'prepared',?9,?10)",params![plan.plan_hash,plan.project_id,plan.draft_id,plan.revision,json(&plan)?,plan.batch_id,input.request_id,digest,plan.expires_at,crate::models::now_ms()]).map_err(db)?;
    tx.commit().map_err(db)?;
    Ok(plan)
}

// A pending intent is not evidence that create_new won. Bind every recovery read
// to the immutable plan, then require an identity recorded from the successful handle.
fn checked_journal(
    c: &Connection,
    plan: &ReviewPlan,
    target: &CandidateDocument,
) -> Result<String, AnalysisError> {
    let (kind,base,new,staging,uri,status):(String,String,String,Option<String>,Option<String>,String)=c.query_row(
        "SELECT kind,baseHash,newHash,stagingRef,targetUri,applyState FROM sync_target_journal WHERE batchId=?1 AND targetId=?2",
        params![plan.batch_id,target.formal_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(db)?;
    let expected_base = update_for(plan, target)
        .map(|u| u.base_hash.as_str())
        .unwrap_or("missing");
    if kind != "document"
        || base != expected_base
        || new != target.content_hash
        || staging.as_deref() != Some(plan.plan_hash.as_str())
        || uri.as_deref() != Some(target.relative_path.as_str())
        || !["staged", "pending", "applied", "conflict"].contains(&status.as_str())
    {
        return Err(error("ANALYSIS_TARGET_CONFLICT"));
    }
    Ok(status)
}
fn creation_id(
    c: &Connection,
    plan: &ReviewPlan,
    target: &CandidateDocument,
) -> Result<Option<String>, AnalysisError> {
    c.query_row(
        "SELECT fileId FROM reverse_review_creation WHERE batchId=?1 AND targetId=?2",
        params![plan.batch_id, target.formal_id],
        |r| r.get(0),
    )
    .optional()
    .map_err(db)
}
fn record_creation(
    c: &Connection,
    plan: &ReviewPlan,
    target: &CandidateDocument,
    file: &std::fs::File,
) -> Result<(), AnalysisError> {
    if update_for(plan, target).is_some() || checked_journal(c, plan, target)? != "pending" {
        return Err(error("ANALYSIS_TARGET_CONFLICT"));
    }
    let id = crate::commands::fs::guard::identity(file)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    c.execute(
        "INSERT INTO reverse_review_creation(batchId,targetId,fileId) VALUES(?1,?2,?3)",
        params![plan.batch_id, target.formal_id, id],
    )
    .map_err(db)?;
    Ok(())
}
fn target_identity(
    c: &Connection,
    plan: &ReviewPlan,
    target: &CandidateDocument,
) -> Result<Option<String>, AnalysisError> {
    if let Some(update) = update_for(plan, target) {
        let owned = owned_documents(
            c,
            &plan.project_id,
            &plan.draft_id,
            &plan.snapshot_id,
            plan.origin_run_id.as_deref(),
        )?;
        let old = owned
            .get(&target.local_id)
            .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
        if old.creator_plan_hash != update.creator_plan_hash {
            return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
        }
        Ok(Some(old.file_id.clone()))
    } else {
        creation_id(c, plan, target)
    }
}
fn journal(c: &Connection, plan: &ReviewPlan, id: &str, state: &str) -> Result<(), AnalysisError> {
    if c.execute("UPDATE sync_target_journal SET applyState=?1,updatedAt=?2 WHERE batchId=?3 AND targetId=?4 AND stagingRef=?5",params![state,crate::models::now_ms(),plan.batch_id,id,plan.plan_hash]).map_err(db)?!=1{return Err(error("ANALYSIS_UNKNOWN"));}
    Ok(())
}
fn state(c: &Connection, plan: &ReviewPlan, value: &str) -> Result<(), AnalysisError> {
    c.execute(
        "UPDATE reverse_review_plan SET state=?1 WHERE projectId=?2 AND planHash=?3",
        params![value, plan.project_id, plan.plan_hash],
    )
    .map_err(db)?;
    Ok(())
}
fn summary(c: &Connection, mut plan: ReviewPlan) -> Result<CommitView, AnalysisError> {
    plan = read_plan(c, &plan.project_id, &plan.plan_hash)?;
    let mut written = vec![];
    let mut pending = vec![];
    let mut conflicts = vec![];
    for target in &plan.targets {
        let s = checked_journal(c, &plan, target)?;
        match s.as_str() {
            "applied" => written.push(target.relative_path.clone()),
            "conflict" => conflicts.push(target.relative_path.clone()),
            _ => pending.push(target.relative_path.clone()),
        }
    }
    let index: String = c
        .query_row(
            "SELECT indexState FROM reverse_review_plan WHERE projectId=?1 AND planHash=?2",
            params![plan.project_id, plan.plan_hash],
            |r| r.get(0),
        )
        .map_err(db)?;
    Ok(CommitView {
        plan,
        written,
        pending,
        conflicts,
        index_refresh_required: index != "refreshed",
    })
}
fn check_plan(
    c: &Connection,
    root: &Path,
    plan: &ReviewPlan,
    resume: bool,
) -> Result<(), AnalysisError> {
    let view = read_revision(c, &plan.project_id, &plan.draft_id, None)?;
    if view.revision != plan.revision
        || view.proposal_hash != plan.proposal_hash
        || view.selection != plan.selection
        || view.state == "rejected"
        || crate::models::now_ms() >= plan.expires_at
    {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    reverse_source::read_snapshot(c, &plan.project_id, &plan.snapshot_id)?
        .verify_proposal_sources(root, &view.proposal)?;
    let mut ignore = BTreeMap::new();
    let mut restore = BTreeMap::new();
    if origin_run(c, &view)? != plan.origin_run_id {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    let owned = owned_documents(
        c,
        &plan.project_id,
        &plan.draft_id,
        &plan.snapshot_id,
        plan.origin_run_id.as_deref(),
    )?;
    // The inventory pins bytes, but only the creation chain pins file identity.
    // Older frozen plans include these parents as targets and take the checks below.
    for id in &plan.selection {
        if plan.targets.iter().any(|target| &target.local_id == id) {
            continue;
        }
        let old = owned
            .get(id)
            .filter(|old| plan.id_map.get(id) == Some(&old.document.formal_id))
            .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
        verify_managed_parent(root, old)?;
    }
    for target in &plan.targets {
        let s = checked_journal(c, plan, target)?;
        if let Some(update) = update_for(plan, target) {
            let old = owned
                .get(&target.local_id)
                .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?;
            if old.creator_plan_hash != update.creator_plan_hash
                || old.document.content_hash != update.base_hash
                || old.document.relative_path != target.relative_path
                || old.document.formal_id != target.formal_id
            {
                return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
            }
            let (body, id) = read_file_identity(root, &target.relative_path)?;
            if id != old.file_id {
                return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
            }
            let hash = bytes_hash(&body);
            if hash == update.base_hash && s != "applied" && s != "conflict" {
                continue;
            }
            if hash == target.content_hash && resume && ["pending", "applied"].contains(&s.as_str())
            {
                restore.insert(target.relative_path.clone(), update.base_hash.clone());
            } else {
                return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
            }
        } else if resume {
            if ["pending", "applied"].contains(&s.as_str()) {
                if let Some(expected_id) = creation_id(c, plan, target)? {
                    let (body, id) = read_file_identity(root, &target.relative_path)?;
                    if id != expected_id || bytes_hash(&body) != target.content_hash {
                        return Err(error("ANALYSIS_TARGET_CONFLICT"));
                    }
                    ignore.insert(target.relative_path.clone(), target.content_hash.clone());
                } else if s == "applied" {
                    return Err(error("ANALYSIS_TARGET_CONFLICT"));
                }
            }
        }
    }
    if domain_hash(
        "nestcraft/reverse-inventory/v1",
        &inventory(root, &ignore, &restore)?,
    )? != plan.source_inventory_revision
    {
        return Err(error("ANALYSIS_TARGET_CONFLICT"));
    }
    Ok(())
}
fn write_managed(
    c: &Connection,
    plan: &ReviewPlan,
    root: &Path,
    target: &CandidateDocument,
    update: &ManagedLinkUpdate,
) -> Result<(), AnalysisError> {
    if !["Epic", "Feature"].contains(&target.kind.as_str())
        || bytes_hash(update.base_content.as_bytes()) != update.base_hash
        || link_delta(&update.base_content, &target.content)? != update.added_child_links
    {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    checked_target(root, &target.relative_path, false)?;
    let guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_TARGET_CONFLICT"))?,
        &target.relative_path,
        false,
    )
    .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    // Windows share_mode(0), OPEN_REPARSE_POINT and pinned parents are retained through CAS+sync.
    // Never close the checked handle and rename a replacement over a potentially newer file.
    let mut file = guard
        .exclusive()
        .map_err(|_| error("ANALYSIS_TARGET_BUSY"))?;
    let id = crate::commands::fs::guard::identity(&file)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    if target_identity(c, plan, target)?.as_deref() != Some(id.as_str()) {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    let _permit =
        crate::commands::fs::guard::lock_file(&id).map_err(|_| error("ANALYSIS_TARGET_BUSY"))?;
    let mut before = Vec::new();
    Read::by_ref(&mut file)
        .take(1024 * 1024 + 1)
        .read_to_end(&mut before)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    if before.len() > 1024 * 1024
        || bytes_hash(&before) != update.base_hash
        || before != update.base_content.as_bytes()
    {
        return Err(error("ANALYSIS_MANAGED_PARENT_CONFLICT"));
    }
    guard
        .verify()
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    file.seek(SeekFrom::Start(0))
        .and_then(|_| file.write_all(target.content.as_bytes()))
        .and_then(|_| file.set_len(target.content.len() as u64))
        .and_then(|_| file.sync_all())
        .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
    let mut after = Vec::new();
    file.read_to_end(&mut after)
        .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
    if bytes_hash(&after) != target.content_hash
        || crate::commands::fs::guard::identity(&file)
            .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?
            != id
    {
        return Err(error("ANALYSIS_PARTIAL_WRITE"));
    }
    guard
        .verify()
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    Ok(())
}
fn write_target(
    c: &Connection,
    plan: &ReviewPlan,
    root: &Path,
    target: &CandidateDocument,
    update: Option<&ManagedLinkUpdate>,
) -> Result<(), AnalysisError> {
    match update {
        Some(u) => write_managed(c, plan, root, target, u),
        None => write_new(c, plan, root, target),
    }
}
fn write_new(
    c: &Connection,
    plan: &ReviewPlan,
    root: &Path,
    target: &CandidateDocument,
) -> Result<(), AnalysisError> {
    write_new_with_body(c, plan, root, target, &mut |file| {
        file.write_all(target.content.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))
    })
}
fn write_new_with_body(
    c: &Connection,
    plan: &ReviewPlan,
    root: &Path,
    target: &CandidateDocument,
    body: &mut impl FnMut(&mut std::fs::File) -> Result<(), AnalysisError>,
) -> Result<(), AnalysisError> {
    if creation_id(c, plan, target)?.is_some() {
        return Err(error("ANALYSIS_TARGET_CONFLICT"));
    }
    checked_target(root, &target.relative_path, true)
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    let guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_TARGET_CONFLICT"))?,
        &target.relative_path,
        true,
    )
    .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    // Reuse Windows pinned parents + exclusive, no-reparse, create_new handle.
    let mut file = crate::commands::fs::guard::exclusive(&guard.path, true)
        .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
    // Durable ownership is recorded while share_mode(0) still excludes replacement,
    // before any body bytes. Failure here leaves an unclaimed file; never adopt it later.
    record_creation(c, plan, target, &file)?;
    body(&mut file)?;
    file.seek(SeekFrom::Start(0))
        .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
    let mut after = Vec::new();
    file.read_to_end(&mut after)
        .map_err(|_| error("ANALYSIS_PARTIAL_WRITE"))?;
    if after != target.content.as_bytes() {
        return Err(error("ANALYSIS_PARTIAL_WRITE"));
    }
    guard
        .verify()
        .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
    Ok(())
}
pub(super) fn commit(
    c: &Connection,
    project: &str,
    hash: &str,
    request: &str,
    decision: &ReviewDecision,
) -> Result<CommitView, AnalysisError> {
    commit_with_writer(c, project, hash, request, decision, &mut write_target)
}
fn commit_with_writer(
    c: &Connection,
    project: &str,
    hash: &str,
    request: &str,
    decision: &ReviewDecision,
    writer: &mut impl FnMut(
        &Connection,
        &ReviewPlan,
        &Path,
        &CandidateDocument,
        Option<&ManagedLinkUpdate>,
    ) -> Result<(), AnalysisError>,
) -> Result<CommitView, AnalysisError> {
    request_id(request)?;
    let plan = read_plan(c, project, hash)?;
    decision.check(&plan)?;
    let digest = domain_hash(
        "nestcraft/reverse-commit/v1",
        &serde_json::json!({"projectId":project,"planHash":hash,"requestId":request,"actor":decision.actor}),
    )?;
    let root =
        super::reverse::project_root(c, project).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let root_guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?,
        "",
        false,
    )
    .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let _permit =
        crate::commands::fs::guard::lock_file(&format!("reverse-review:{}", root_guard.root_id))
            .map_err(|_| error("ANALYSIS_INTENT_CONFLICT"))?;
    let previous:Option<(String,String)>=c.query_row("SELECT commitRequestId,commitDigest FROM reverse_review_plan WHERE projectId=?1 AND planHash=?2 AND commitRequestId IS NOT NULL",params![project,hash],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(db)?;
    if let Some((old_request, old_digest)) = &previous {
        if old_request != request || old_digest != &digest {
            return Err(error("ANALYSIS_INTENT_CONFLICT"));
        }
    }
    if plan.state == "accepted_candidate" {
        return reconcile_locked(c, project, hash);
    }
    if !["prepared", "partial", "unknown", "committing"].contains(&plan.state.as_str()) {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    if !summary(c, plan.clone())?.conflicts.is_empty() {
        return summary(c, plan);
    }
    // No filesystem write occurs before a durable, exact request/decision binding.
    check_plan(c, &root, &plan, previous.is_some())?;
    let tx = c.unchecked_transaction().map_err(db)?;
    if head_revision(&tx, project, &plan.draft_id)? != plan.revision {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    if tx.execute("UPDATE reverse_review_plan SET state='committing',commitRequestId=?1,commitDigest=?2,decisionRef=?3 WHERE projectId=?4 AND planHash=?5 AND state IN('prepared','partial','unknown','committing')",params![request,digest,decision.actor,project,hash]).map_err(db)?!=1{return Err(error("ANALYSIS_STALE_RESULT"));}
    tx.execute("UPDATE sync_batch SET state='applied_pending_reconcile',requirementDecisionRef=?1,revision=revision+1,updatedAt=?2 WHERE id=?3",params![decision.actor,crate::models::now_ms(),plan.batch_id]).map_err(db)?;
    tx.commit().map_err(db)?;
    for target in &plan.targets {
        if let Err(e) = check_plan(c, &root, &plan, true) {
            state(c, &plan, "partial")?;
            return Err(e);
        }
        let path = checked_target(&root, &target.relative_path, false)
            .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
        let old = checked_journal(c, &plan, target)?;
        let expected_id = target_identity(c, &plan, target)?;
        if let Some(update) = update_for(&plan, target) {
            let current = read_file_identity(&root, &target.relative_path).and_then(|(b, id)| {
                if expected_id.as_deref() != Some(id.as_str()) {
                    return Err(error("ANALYSIS_TARGET_CONFLICT"));
                }
                Ok(bytes_hash(&b))
            });
            if current
                .as_ref()
                .map(|h| h == &target.content_hash)
                .unwrap_or(false)
                && (["pending", "applied"].contains(&old.as_str())
                    || (old == "staged" && update.base_hash == target.content_hash))
            {
                journal(c, &plan, &target.formal_id, "applied")?;
                continue;
            }
            if current
                .as_ref()
                .map(|h| h != &update.base_hash)
                .unwrap_or(true)
                || !["staged", "pending"].contains(&old.as_str())
            {
                journal(c, &plan, &target.formal_id, "conflict")?;
                state(c, &plan, "partial")?;
                return summary(c, plan);
            }
            journal(c, &plan, &target.formal_id, "pending")?;
            if writer(c, &plan, &root, target, Some(update)).is_err() {
                state(c, &plan, "partial")?;
                return summary(c, plan);
            }
            journal(c, &plan, &target.formal_id, "applied")?;
            continue;
        }
        match std::fs::symlink_metadata(&path) {
            Ok(_) => {
                if !["pending", "applied"].contains(&old.as_str())
                    || read_file_identity(&root, &target.relative_path)
                        .map(|(b, id)| {
                            bytes_hash(&b) != target.content_hash
                                || expected_id.as_deref() != Some(id.as_str())
                        })
                        .unwrap_or(true)
                {
                    journal(c, &plan, &target.formal_id, "conflict")?;
                    state(c, &plan, "partial")?;
                    return summary(c, plan);
                }
                journal(c, &plan, &target.formal_id, "applied")?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if old == "applied" || old == "conflict" || expected_id.is_some() {
                    journal(c, &plan, &target.formal_id, "conflict")?;
                    state(c, &plan, "partial")?;
                    return summary(c, plan);
                }
                // pending means this exact plan may create this one absent target.
                journal(c, &plan, &target.formal_id, "pending")?;
                if writer(c, &plan, &root, target, None).is_err() {
                    state(c, &plan, "partial")?;
                    return summary(c, plan);
                }
                journal(c, &plan, &target.formal_id, "applied")?;
            }
            Err(_) => {
                state(c, &plan, "unknown")?;
                return summary(c, plan);
            }
        }
    }
    // Recheck all exact objects and bytes, including PRD/LLD/DB outside Plan's
    // inventory, before advancing the accepted head. This never writes files.
    let verified = reconcile_locked(c, project, hash)?;
    if !verified.pending.is_empty() || !verified.conflicts.is_empty() {
        return Ok(verified);
    }
    let tx = c.unchecked_transaction().map_err(db)?;
    let view = read_revision(&tx, project, &plan.draft_id, None)?;
    if view.revision != plan.revision {
        return Err(error("ANALYSIS_STALE_RESULT"));
    }
    let accepted: BTreeSet<_> = view
        .accepted
        .into_iter()
        .chain(plan.selection.iter().cloned())
        .collect();
    let done = accepted.len() == view.proposal.nodes.len();
    tx.execute("UPDATE reverse_proposal_head SET acceptedJson=?1,state=?2 WHERE projectId=?3 AND draftId=?4 AND revision=?5",params![json(&accepted)?,if done{"accepted_candidate"}else{"awaiting_review"},project,plan.draft_id,plan.revision]).map_err(db)?;
    state(&tx, &plan, "accepted_candidate")?;
    tx.execute("UPDATE sync_batch SET state='reconciled',documentConsistency='consistent',revision=revision+1,updatedAt=?1 WHERE id=?2",params![crate::models::now_ms(),plan.batch_id]).map_err(db)?;
    tx.commit().map_err(db)?;
    summary(c, plan)
}
/// Read-only filesystem reconciliation except journal/status updates. Never rewrites bytes.
pub(super) fn reconcile(
    c: &Connection,
    project: &str,
    hash: &str,
) -> Result<CommitView, AnalysisError> {
    let root =
        super::reverse::project_root(c, project).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let guard = crate::commands::fs::guard::RootedPath::new(
        root.to_str()
            .ok_or_else(|| error("ANALYSIS_SCOPE_CHANGED"))?,
        "",
        false,
    )
    .map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let _permit =
        crate::commands::fs::guard::lock_file(&format!("reverse-review:{}", guard.root_id))
            .map_err(|_| error("ANALYSIS_INTENT_CONFLICT"))?;
    reconcile_locked(c, project, hash)
}
fn reconcile_locked(
    c: &Connection,
    project: &str,
    hash: &str,
) -> Result<CommitView, AnalysisError> {
    let plan = read_plan(c, project, hash)?;
    if !["committing", "partial", "unknown", "accepted_candidate"].contains(&plan.state.as_str()) {
        return summary(c, plan);
    }
    let root =
        super::reverse::project_root(c, project).map_err(|_| error("ANALYSIS_SCOPE_CHANGED"))?;
    let owned = owned_documents(
        c,
        project,
        &plan.draft_id,
        &plan.snapshot_id,
        plan.origin_run_id.as_deref(),
    )?;
    for target in &plan.targets {
        let old = checked_journal(c, &plan, target)?;
        if old == "staged" || old == "conflict" {
            continue;
        }
        // Use the ownership chain read before this pass; recording one conflict
        // must not prevent the remaining independent targets from being queried.
        let expected_id = if update_for(&plan, target).is_some() {
            Some(
                owned
                    .get(&target.local_id)
                    .ok_or_else(|| error("ANALYSIS_MANAGED_PARENT_CONFLICT"))?
                    .file_id
                    .clone(),
            )
        } else {
            creation_id(c, &plan, target)?
        };
        let path = checked_target(&root, &target.relative_path, false)
            .map_err(|_| error("ANALYSIS_TARGET_CONFLICT"))?;
        match std::fs::symlink_metadata(path) {
            Ok(_) => {
                let current =
                    read_file_identity(&root, &target.relative_path).and_then(|(b, id)| {
                        if expected_id.as_deref() != Some(id.as_str()) {
                            return Err(error("ANALYSIS_TARGET_CONFLICT"));
                        }
                        Ok(bytes_hash(&b))
                    });
                let expected = if plan.state == "accepted_candidate" {
                    owned
                        .get(&target.local_id)
                        .map(|o| o.document.content_hash.as_str())
                        .unwrap_or(target.content_hash.as_str())
                } else {
                    target.content_hash.as_str()
                };
                if current.as_ref().map(|h| h == expected).unwrap_or(false) {
                    journal(c, &plan, &target.formal_id, "applied")?;
                } else if old == "pending"
                    && update_for(&plan, target)
                        .map(|u| current.as_ref().map(|h| h == &u.base_hash).unwrap_or(false))
                        .unwrap_or(false)
                {
                    // An interrupted maintenance that has not changed the old bytes is still pending.
                } else {
                    journal(c, &plan, &target.formal_id, "conflict")?;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if old == "applied" || expected_id.is_some() {
                    journal(c, &plan, &target.formal_id, "conflict")?;
                }
            }
            Err(_) => {
                state(c, &plan, "unknown")?;
                return summary(c, plan);
            }
        }
    }
    let has_conflict:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM sync_target_journal WHERE batchId=?1 AND applyState='conflict')",[&plan.batch_id],|r|r.get(0)).map_err(db)?;
    if has_conflict {
        state(c, &plan, "partial")?;
        c.execute(
            "UPDATE sync_batch SET documentConsistency='conflict' WHERE id=?1",
            [&plan.batch_id],
        )
        .map_err(db)?;
    }
    // Only explicit exact-request commit may finalize an interrupted operation.
    if plan.state != "accepted_candidate" {
        state(c, &plan, "partial")?;
    }
    summary(c, plan)
}
pub(super) fn reject(
    c: &Connection,
    project: &str,
    draft: &str,
    expected: u64,
    request: &str,
    actor: &str,
) -> Result<RevisionView, AnalysisError> {
    request_id(request)?;
    if actor.is_empty() {
        return Err(error("ANALYSIS_CONSENT_REQUIRED"));
    }
    let digest = domain_hash(
        "nestcraft/reverse-reject/v1",
        &serde_json::json!({"projectId":project,"draftId":draft,"revision":expected,"requestId":request,"actor":actor}),
    )?;
    let tx = c.unchecked_transaction().map_err(db)?;
    let old:Option<(String,String)>=tx.query_row("SELECT rejectionRequestId,rejectionDigest FROM reverse_proposal_head WHERE projectId=?1 AND draftId=?2 AND rejectionRequestId IS NOT NULL",params![project,draft],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(db)?;
    if let Some((id, hash)) = old {
        if id != request || hash != digest {
            return Err(error("ANALYSIS_INTENT_CONFLICT"));
        }
        return read_revision(&tx, project, draft, None);
    }
    let pending:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM reverse_review_plan WHERE projectId=?1 AND draftId=?2 AND state IN('committing','partial','unknown'))",params![project,draft],|r|r.get(0)).map_err(db)?;
    if pending {
        return Err(error("ANALYSIS_RECONCILE_REQUIRED"));
    }
    if tx.execute("UPDATE reverse_proposal_head SET state='rejected',rejectionRequestId=?4,rejectionDigest=?5,rejectionActor=?6 WHERE projectId=?1 AND draftId=?2 AND revision=?3 AND state='awaiting_review'",params![project,draft,expected,request,digest,actor]).map_err(db)?!=1{return Err(error("ANALYSIS_STALE_RESULT"));}
    tx.execute("UPDATE sync_batch SET state='rejected',requirementDecisionRef=?1,revision=revision+1,updatedAt=?2 WHERE id IN(SELECT batchId FROM reverse_review_plan WHERE projectId=?3 AND draftId=?4 AND state='prepared') AND state='prepared'",params![actor,crate::models::now_ms(),project,draft]).map_err(db)?;
    tx.execute("UPDATE reverse_review_plan SET state='rejected',decisionRef=?3 WHERE projectId=?1 AND draftId=?2 AND state='prepared'",params![project,draft,actor]).map_err(db)?;
    let result = read_revision(&tx, project, draft, None)?;
    tx.commit().map_err(db)?;
    Ok(result)
}

pub(super) fn recover_interrupted(c: &Connection) -> Result<usize, AnalysisError> {
    ensure_schema(c)?;
    c.execute(
        "UPDATE reverse_review_plan SET state='unknown' WHERE state='committing'",
        [],
    )
    .map_err(db)
}
pub(super) fn mark_index_refreshed(
    c: &Connection,
    project: &str,
    hash: &str,
) -> Result<(), AnalysisError> {
    c.execute("UPDATE reverse_review_plan SET indexState='refreshed' WHERE projectId=?1 AND planHash=?2 AND state='accepted_candidate'",params![project,hash]).map_err(db)?;
    Ok(())
}

#[cfg(test)]
#[path = "reverse_review_tests.rs"]
mod tests;
