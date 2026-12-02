//! FEAT019 read-only reconciliation. No prepare/freeze/schema/CAS writes.
use super::execution_artifact_publications::{
    self as pubs, FrozenPublishedInput, PublicationStore, PublicationSummary,
    PublishedInputSelection,
};
use super::published_inputs::Installation;
use super::*;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;
const BUDGET: usize = 4 * 1024 * 1024;

pub(super) fn read_connection() -> Result<Connection, String> {
    let c = crate::db::knowledge_connection()?;
    c.execute_batch("PRAGMA query_only=ON")
        .map_err(|e| e.to_string())?;
    Ok(c)
}
fn main(w: &tauri::Window) -> Result<(), String> {
    if w.label() == "main" {
        Ok(())
    } else {
        Err("TRUSTED_MAIN_WINDOW_REQUIRED".into())
    }
}
fn bounded<T: Serialize>(v: &T) -> Result<(), String> {
    if serde_json::to_vec(v).map_err(|e| e.to_string())?.len() > BUDGET {
        Err("DEPENDENCY_MANIFEST_BUDGET".into())
    } else {
        Ok(())
    }
}
fn table(c: &Connection, name: &str) -> Result<bool, String> {
    c.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StatusInput {
    project_id: String,
    task_id: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedStatus {
    selections: Vec<PublishedInputSelection>,
    selection_hash: Option<String>,
    errors: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenStatus {
    plan_hash: Option<String>,
    inputs: Vec<FrozenPublishedInput>,
    errors: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallationStatus {
    state: String,
    receipt_id: Option<String>,
    installation: Option<Installation>,
    read_only: Option<bool>,
    errors: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicationStatus {
    selection: PublishedInputSelection,
    current: Option<PublicationSummary>,
    errors: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputsStatus {
    schema_version: u8,
    project_id: String,
    task_id: String,
    prepared: PreparedStatus,
    frozen: FrozenStatus,
    installation: InstallationStatus,
    publications: Vec<PublicationStatus>,
    errors: Vec<String>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadInput {
    project_id: String,
    task_id: String,
    receipt_id: String,
    attempt_id: String,
    task_fence: i64,
    plan_hash: String,
    manifest_hash: String,
    publication_id: String,
    file_id: String,
    offset: u64,
    length: u64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyChunk {
    #[serde(flatten)]
    chunk: pubs::VerifiedChunk,
    receipt_id: String,
    attempt_id: String,
    task_fence: i64,
    plan_hash: String,
    manifest_hash: String,
    relative_uri: String,
}

#[tauri::command]
pub async fn execution_task_published_inputs_status(
    window: tauri::Window,
    input: StatusInput,
) -> Result<InputsStatus, String> {
    main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let c = read_connection()?;
        let b = pubs::host::from_window(&c, &window, &input.project_id)?;
        let root = crate::storage_layout::active_root()?.join("execution-artifacts");
        let result = status_at(&c, &b, &input.project_id, &input.task_id, &root)?;
        pubs::host::from_window(&c, &window, &input.project_id)?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn execution_task_published_input_read(
    window: tauri::Window,
    input: ReadInput,
) -> Result<CopyChunk, String> {
    main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let c = read_connection()?;
        let b = pubs::host::from_window(&c, &window, &input.project_id)?;
        let root = crate::storage_layout::active_root()?.join("execution-artifacts");
        let result = read_at(&c, &b, &input, &root)?;
        pubs::host::from_window(&c, &window, &input.project_id)?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn task_in_project(c: &Connection, p: &str, t: &str) -> Result<TaskView, String> {
    read_task(c, p, t).map_err(|_| "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into())
}
fn frozen_at(
    c: &Connection,
    p: &str,
    t: &str,
    plan: Option<&str>,
) -> Result<Vec<FrozenPublishedInput>, String> {
    let Some(plan) = plan else { return Ok(vec![]) };
    if !table(c, "execution_published_artifact_consumption")? {
        return Ok(vec![]);
    }
    let mut st=c.prepare("SELECT payloadJson,frozenInputHash,publicationId,publicationHash,actualRevisionId,predecessorStoryId,artifactKey,consumerAuthorizationId,sourceDeclarationHash,historicalAcknowledged FROM execution_published_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 ORDER BY predecessorStoryId,artifactKey LIMIT 2049").map_err(|e|e.to_string())?;
    let mut rows = st.query(params![p, t, plan]).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    let mut bytes = 0usize;
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let text: String = r.get(0).map_err(|e| e.to_string())?;
        bytes = bytes
            .checked_add(text.len())
            .ok_or("DEPENDENCY_MANIFEST_BUDGET")?;
        if bytes > BUDGET || out.len() >= 2048 {
            return Err("DEPENDENCY_MANIFEST_BUDGET".into());
        }
        let f: FrozenPublishedInput =
            serde_json::from_str(&text).map_err(|_| "PUBLICATION_CORRUPT")?;
        let v: serde_json::Value =
            serde_json::from_str(&text).map_err(|_| "PUBLICATION_CORRUPT")?;
        if serde_json::to_value(&f).map_err(|e| e.to_string())? != v
            || f.project_id != p
            || f.consumer_task_id != t
            || f.consumer_plan_hash != plan
            || f.frozen_input_hash != r.get::<_, String>(1).map_err(|e| e.to_string())?
            || f.selection.publication_id != r.get::<_, String>(2).map_err(|e| e.to_string())?
            || f.selection.expected_publication_hash
                != r.get::<_, String>(3).map_err(|e| e.to_string())?
            || f.selection.expected_revision != r.get::<_, String>(4).map_err(|e| e.to_string())?
            || f.selection.predecessor_story_id
                != r.get::<_, String>(5).map_err(|e| e.to_string())?
            || f.selection.artifact_key != r.get::<_, String>(6).map_err(|e| e.to_string())?
            || f.consumer_authorization_id != r.get::<_, String>(7).map_err(|e| e.to_string())?
            || f.source_declaration_hash != r.get::<_, String>(8).map_err(|e| e.to_string())?
            || f.selection.historical_acknowledged as i64
                != r.get::<_, i64>(9).map_err(|e| e.to_string())?
        {
            return Err("PUBLICATION_CORRUPT".into());
        }
        out.push(f);
    }
    Ok(out)
}
type Receipt = (
    String,
    Option<String>,
    bool,
    bool,
    Option<String>,
    Option<i64>,
);
fn receipt(c: &Connection, task: &TaskView) -> Result<Option<Receipt>, String> {
    if !table(c, "execution_worker_receipt")? {
        return Ok(None);
    }
    c.query_row("SELECT id,dependencyJson,unknownSideEffects<>0,stopRequested<>0,attemptId,taskFence FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![task.project_id,task.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional().map_err(|e|e.to_string())
}
pub(super) fn status_at(
    c: &Connection,
    b: &pubs::BoundProject,
    p: &str,
    t: &str,
    root: &Path,
) -> Result<InputsStatus, String> {
    let task = task_in_project(c, p, t)?;
    // The IPC adapter validates the window capability before and after this
    // host-only projection. Do not enumerate unrelated publication history.
    let mut out = InputsStatus {
        schema_version: 2,
        project_id: p.into(),
        task_id: t.into(),
        prepared: PreparedStatus {
            selections: vec![],
            selection_hash: None,
            errors: vec![],
        },
        frozen: FrozenStatus {
            plan_hash: None,
            inputs: vec![],
            errors: vec![],
        },
        installation: InstallationStatus {
            state: "notInstalled".into(),
            receipt_id: None,
            installation: None,
            read_only: None,
            errors: vec![],
        },
        publications: vec![],
        errors: vec![],
    };
    match published_input_ledger::task_selections(c, p, t) {
        Ok(s) => out.prepared.selections = s,
        Err(e) => out.prepared.errors.push(e),
    }
    match published_input_ledger::task_binding(c, p, t) {
        Ok(s) => out.prepared.selection_hash = s,
        Err(e) => out.prepared.errors.push(e),
    }
    if out.prepared.selections.len() > 2048 {
        return Err("DEPENDENCY_MANIFEST_BUDGET".into());
    }
    bounded(&out.prepared)?;
    match worker::published_task_inputs(c, p, t) {
        Ok((required, selected)) => {
            let h = published_inputs::selection_hash(p, &selected)?;
            if !selected.is_empty() && out.prepared.selection_hash.as_deref() != Some(&h) {
                out.prepared
                    .errors
                    .push("PUBLISHED_SELECTION_SET_CHANGED".into());
            }
            if required.len() != selected.len() {
                out.prepared
                    .errors
                    .push("PUBLISHED_SELECTION_SET_CHANGED".into());
            }
        }
        Err(e) => out.prepared.errors.push(e),
    }
    let package:Option<(String,i64)>=c.query_row("SELECT w.id,w.revision FROM execution_work_package w WHERE w.projectId=?1 AND w.batchId=?2 ORDER BY w.revision DESC LIMIT 1",params![p,task.batch_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((id, revision)) = package {
        if let Err(e) = authority::validate_package(c, p, &id, revision) {
            out.prepared.errors.push(e)
        }
    }
    if table(c, "execution_plan")? {
        out.frozen.plan_hash=c.query_row("SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![p,t],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    }
    match frozen_at(c, p, t, out.frozen.plan_hash.as_deref()) {
        Ok(f) => out.frozen.inputs = f,
        Err(e) => out.frozen.errors.push(e),
    }
    let store = match std::fs::symlink_metadata(root) {
        Ok(_) => match PublicationStore::open(root, false) {
            Ok(s) => Some(s),
            Err(e) => {
                out.errors.push(e);
                None
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => {
            out.errors.push("PUBLICATION_UNAVAILABLE".into());
            None
        }
    };
    for f in &out.frozen.inputs {
        if !out.prepared.selections.contains(&f.selection) {
            out.frozen
                .errors
                .push("PUBLISHED_SELECTION_SET_CHANGED".into())
        }
        match store.as_ref() {
            Some(s) => match pubs::validate_published_consumption(
                c,
                s,
                b,
                t,
                &f.consumer_plan_hash,
                &f.frozen_input_hash,
            ) {
                Ok(v) => {
                    if !v.valid {
                        out.frozen
                            .errors
                            .extend(v.blockers.into_iter().map(|b| b.code))
                    }
                }
                Err(e) => out.frozen.errors.push(e),
            },
            None => out.frozen.errors.push("PUBLICATION_UNAVAILABLE".into()),
        }
    }
    for s in &out.prepared.selections {
        let (current, errors) = match pubs::publication_detail(
            c,
            store.as_ref(),
            b,
            &s.publication_id,
            &s.expected_publication_hash,
            None,
        ) {
            Ok(d) => (
                Some(d.summary),
                d.blockers.into_iter().map(|b| b.code).collect(),
            ),
            Err(e) => (None, vec![e]),
        };
        out.publications.push(PublicationStatus {
            selection: s.clone(),
            current,
            errors,
        });
        bounded(&out)?;
    }
    if let Some((id, text, unknown, stop, attempt, fence)) = receipt(c, &task)? {
        out.installation.receipt_id = Some(id.clone());
        if attempt != task.current_attempt_id || fence != Some(task.fencing_token) {
            out.installation
                .errors
                .push("DEPENDENCY_INSTALLATION_STALE".into());
        }
        if let Some(text) = text {
            if text.len() > BUDGET {
                return Err("DEPENDENCY_MANIFEST_BUDGET".into());
            }
            match serde_json::from_str::<Installation>(&text) {
                Ok(i) => {
                    bounded(&i)?;
                    out.installation.installation = Some(i)
                }
                Err(_) => out
                    .installation
                    .errors
                    .push("DEPENDENCY_INSTALLATION_INVALID".into()),
            }
        } else if !out.frozen.inputs.is_empty() {
            out.installation
                .errors
                .push("DEPENDENCY_INSTALLATION_MISSING".into())
        }
        if unknown || stop || task.stop_pending {
            out.installation.state = "unknown".into();
            out.installation
                .errors
                .push("WORKER_EFFECTS_UNKNOWN".into());
        } else if out.installation.installation.is_some() {
            match worker::load_v2_receipt_at(c, p, t, &id, root) {
                Ok(g) => {
                    match g.copies_readonly() {
                        Ok(v) => out.installation.read_only = Some(v),
                        Err(e) => out.installation.errors.push(e),
                    }
                    if out.installation.read_only == Some(false) {
                        out.installation
                            .errors
                            .push("DEPENDENCY_COPY_NOT_READONLY".into())
                    }
                }
                Err(e) => out.installation.errors.push(e),
            }
            out.installation.state = if out.installation.errors.is_empty() {
                "installed"
            } else {
                "invalid"
            }
            .into();
        } else if !out.installation.errors.is_empty() {
            out.installation.state = "invalid".into();
        }
    }
    out.errors.extend(out.prepared.errors.clone());
    out.errors.extend(out.frozen.errors.clone());
    out.errors.extend(out.installation.errors.clone());
    for p in &out.publications {
        out.errors.extend(p.errors.clone())
    }
    bounded(&out)?;
    Ok(out)
}
pub(super) fn read_at(
    c: &Connection,
    b: &pubs::BoundProject,
    i: &ReadInput,
    root: &Path,
) -> Result<CopyChunk, String> {
    if i.length == 0
        || i.length > 524288
        || !published_inputs::valid_hash(&i.plan_hash)
        || !published_inputs::valid_hash(&i.manifest_hash)
    {
        return Err("DEPENDENCY_READ_RANGE_INVALID".into());
    }
    let task = task_in_project(c, &i.project_id, &i.task_id)?;
    if task.current_attempt_id.as_deref() != Some(&i.attempt_id)
        || task.fencing_token != i.task_fence
        || task.stop_pending
    {
        return Err("DEPENDENCY_READ_IDENTITY_MISMATCH".into());
    }
    let Some((id, _, unknown, stop, attempt, fence)) = receipt(c, &task)? else {
        return Err("DEPENDENCY_INSTALLATION_MISSING".into());
    };
    if id != i.receipt_id
        || attempt.as_deref() != Some(&i.attempt_id)
        || fence != Some(i.task_fence)
    {
        return Err("DEPENDENCY_READ_IDENTITY_MISMATCH".into());
    }
    if unknown || stop {
        return Err("WORKER_EFFECTS_UNKNOWN".into());
    }
    let g = worker::load_v2_receipt_at(c, &i.project_id, &i.task_id, &id, root)?;
    if !g.copies_readonly()? {
        return Err("DEPENDENCY_COPY_NOT_READONLY".into());
    }
    if g.installation.manifest_hash != i.manifest_hash
        || g.installation.binding.plan_hash != i.plan_hash
    {
        return Err("DEPENDENCY_READ_IDENTITY_MISMATCH".into());
    }
    let s = g
        .installation
        .files
        .iter()
        .find_map(|f| match f {
            published_inputs::InstalledInput::Published { frozen, entry, .. }
                if frozen.publication.publication_id == i.publication_id
                    && entry.file_id == i.file_id =>
            {
                Some(&frozen.selection)
            }
            _ => None,
        })
        .ok_or("DEPENDENCY_READ_IDENTITY_MISMATCH")?;
    let store = PublicationStore::open(root, false)?;
    let current = pubs::publication_detail(
        c,
        Some(&store),
        b,
        &s.publication_id,
        &s.expected_publication_hash,
        None,
    )?;
    if !current.read_allowed {
        return Err(current
            .blockers
            .first()
            .map(|b| b.code.clone())
            .unwrap_or("PUBLICATION_UNAVAILABLE".into()));
    }
    let (chunk, relative_uri) = g.read_copy(&i.publication_id, &i.file_id, i.offset, i.length)?;
    // Retain g and its deny-write/delete handles through the second domain gate.
    let after = worker::load_v2_receipt_at(c, &i.project_id, &i.task_id, &id, root)?;
    if after.manifest != g.manifest {
        return Err("DEPENDENCY_MANIFEST_CHANGED".into());
    }
    let now = task_in_project(c, &i.project_id, &i.task_id)?;
    if now.stop_pending
        || now.current_attempt_id.as_deref() != Some(&i.attempt_id)
        || now.fencing_token != i.task_fence
    {
        return Err("DEPENDENCY_READ_IDENTITY_MISMATCH".into());
    }
    Ok(CopyChunk {
        chunk,
        receipt_id: id,
        attempt_id: i.attempt_id.clone(),
        task_fence: i.task_fence,
        plan_hash: i.plan_hash.clone(),
        manifest_hash: i.manifest_hash.clone(),
        relative_uri,
    })
}

#[cfg(test)]
#[path = "execution_published_input_queries_tests.rs"]
pub(super) mod tests;
