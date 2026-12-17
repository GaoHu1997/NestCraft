//! Trusted desktop host adapters. AI discovery is separately bound by FEAT025;
//! this module exposes no deserializable actor or arbitrary filesystem root.
use super::*;
use rusqlite::{params, Connection};
use serde::{de::DeserializeOwned, Deserialize};
use std::{path::PathBuf, sync::Mutex};
use tauri::ipc::{InvokeBody, Request};
static INITIALIZED: Mutex<bool> = Mutex::new(false);
fn connection(write: bool) -> PubResult<Connection> {
    let c = crate::db::knowledge_connection()?;
    if !write {
        c.execute_batch("PRAGMA query_only=ON")
            .map_err(|e| e.to_string())?
    }
    Ok(c)
}
fn root() -> PubResult<PathBuf> {
    Ok(crate::storage_layout::active_root()?.join("execution-artifacts"))
}
fn store(create: bool) -> PubResult<PublicationStore> {
    PublicationStore::open(&root()?, create)
}
pub(super) fn optional_store() -> PubResult<Option<PublicationStore>> {
    optional_store_at(&root()?)
}
pub(super) fn optional_store_at(r: &std::path::Path) -> PubResult<Option<PublicationStore>> {
    match std::fs::symlink_metadata(r) {
        Ok(_) => Ok(Some(PublicationStore::open(r, false)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("PUBLICATION_UNAVAILABLE".into()),
    }
}
pub(crate) fn initialize_host() -> PubResult<()> {
    let mut lock = INITIALIZED.lock().map_err(|_| "PUBLICATION_HOST_LOCK")?;
    if !*lock {
        let c = connection(true)?;
        ensure_schema(&c)?;
        recover_interrupted_publications(&c)?;
        *lock = true
    }
    Ok(())
}
/// Only a trusted desktop window can supply this binding. AI gets an existing
/// resource grant from its own Feature adapter, never a JSON project capability.
pub(crate) fn from_window(
    c: &Connection,
    w: &tauri::Window,
    project: &str,
) -> PubResult<BoundProject> {
    if w.label() != "main" {
        return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
    }
    let b = BoundProject {
        project_id: project.into(),
        window_instance: Some(crate::commands::fs::guard::instance(w.label())?),
    };
    super::service::bound(c, &b)?;
    Ok(b)
}
/// Worker-only binding: task must be in the exact host-selected project. No IPC
/// command exposes this constructor; FEAT019 obtains it after its host gate.
pub(crate) fn for_consumer(c: &Connection, project: &str, task: &str) -> PubResult<BoundProject> {
    let yes: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_task WHERE projectId=?1 AND id=?2)",
            params![project, task],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !yes {
        return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
    }
    let b = BoundProject {
        project_id: project.into(),
        window_instance: None,
    };
    super::service::bound(c, &b)?;
    Ok(b)
}
pub(crate) fn consumer_authorization(
    c: &Connection,
    b: &BoundProject,
    task: &str,
    plan: &str,
) -> PubResult<ConsumerAuthorization> {
    super::service::bound(c, b)?;
    let id:String=c.query_row("SELECT a.id FROM execution_plan_authorization a JOIN execution_plan p ON p.projectId=a.projectId AND p.planHash=a.planHash WHERE a.projectId=?1 AND p.taskId=?2 AND a.planHash=?3 AND a.revokedAt IS NULL ORDER BY a.createdAt DESC,a.rowid DESC LIMIT 1",params![b.project_id,task,plan],|r|r.get(0)).map_err(|_|"CONSUMER_PLAN_STALE")?;
    Ok(ConsumerAuthorization {
        authorization_id: id,
    })
}
#[cfg(test)]
pub(crate) fn test_decision(scope: &str, task: &str, key: &str) -> TrustedUserDecision {
    TrustedUserDecision {
        actor_ref: "isolated-user".into(),
        decision_ref: "isolated-decision".into(),
        scope_hash: scope.into(),
        task_id: task.into(),
        artifact_key: key.into(),
    }
}
fn input<T: DeserializeOwned>(body: &InvokeBody) -> PubResult<T> {
    let InvokeBody::Json(v) = body else {
        return Err("PUBLICATION_INVALID_INPUT".into());
    };
    T::deserialize(v).map_err(|_| "PUBLICATION_INVALID_INPUT".into())
}
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> PubResult<T> + Send + 'static,
) -> PubResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "PUBLICATION_OPERATION_UNKNOWN")?
}
macro_rules! dto {($name:ident{$($field:ident:$ty:ty),*$(,)?})=>{#[derive(Deserialize)]#[serde(rename_all="camelCase",deny_unknown_fields)]struct $name{$($field:$ty),*}}}
dto!(Preview {
    project_id: String,
    task_id: String,
    artifact_key: String
});
dto!(Candidates {
    project_id: String,
    task_id: String
});
dto!(Publish {
    project_id: String,
    task_id: String,
    artifact_key: String,
    preview_hash: String,
    expected_revision: String,
    request_id: String,
    decision: String
});
dto!(List {
    project_id: String,
    filter: PublicationFilter
});
dto!(Detail{project_id:String,publication_id:String,expected_publication_hash:String,cursor:Option<String>});
dto!(Read{project_id:String,publication_id:String,expected_publication_hash:String,expected_revision:String,file_id:String,offset:u64,length:Option<u64>});
dto!(ReadPreview{project_id:String,task_id:String,artifact_key:String,preview_hash:String,file_id:String,offset:u64,length:Option<u64>});
dto!(Status {
    project_id: String,
    request_id: String
});
dto!(Revoke {
    project_id: String,
    publication_id: String,
    expected_publication_hash: String,
    request_id: String,
    reason: String,
    decision: String
});
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CandidateView {
    artifact_key: String,
    preview: Option<PublicationPreview>,
    blockers: Vec<String>,
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CandidatesView {
    items: Vec<CandidateView>,
    operation: Option<PublicationOperation>,
}
#[tauri::command]
pub async fn artifact_publication_candidates(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<CandidatesView> {
    let i: Candidates = input(request.body())?;
    blocking(move||{
 let c=connection(false)?;let b=from_window(&c,&window,&i.project_id)?;let (story,feature):(String,String)=c.query_row("SELECT storyId,featureId FROM execution_task WHERE projectId=?1 AND id=?2",params![i.project_id,i.task_id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
 let m=crate::commands::projects::compile_feature_manifest(&crate::commands::execution::authority::project_root(&c,&i.project_id)?,&feature)?;
 if !m.complete{return Err("PUBLICATION_PROOF_INCOMPLETE".into())}let sources:Vec<_>=m.stories.iter().filter(|s|s.node.as_ref().is_some_and(|n|n.entity_id==story)).collect();if sources.len()!=1{return Err("PUBLICATION_PROOF_INCOMPLETE".into())}
 let keys:std::collections::BTreeSet<_>=sources[0].scenarios.iter().flat_map(|s|&s.artifact_outputs).map(|o|o.artifact_key.clone()).collect();let mut items=Vec::new();for key in keys{let (preview,blockers)=match preview_artifact_publication(&c,&b,&i.task_id,&key){Ok(p)=>(Some(p),Vec::new()),Err(e)=>(None,vec![e])};items.push(CandidateView{artifact_key:key,preview,blockers})}
 use rusqlite::OptionalExtension;let last:Option<String>=c.query_row("SELECT requestId FROM execution_artifact_publication_operation WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![i.project_id,i.task_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;let s=optional_store()?;let operation=last.map(|id|publication_operation_status(&c,s.as_ref(),&b,&id)).transpose()?;Ok(CandidatesView{items,operation})
 }).await
}
#[tauri::command]
pub async fn artifact_publication_preview(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<PublicationPreview> {
    let i: Preview = input(request.body())?;
    blocking(move || {
        let c = connection(false)?;
        let b = from_window(&c, &window, &i.project_id)?;
        preview_artifact_publication(&c, &b, &i.task_id, &i.artifact_key)
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_publish(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<PublicationOperation> {
    let i: Publish = input(request.body())?;
    blocking(move || {
        let c = connection(true)?;
        let b = from_window(&c, &window, &i.project_id)?;
        if i.decision != "approveExactSnapshot" {
            return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
        }
        let d = TrustedUserDecision {
            actor_ref: "trusted-main-user".into(),
            decision_ref: crate::models::new_id("publication-decision"),
            scope_hash: i.preview_hash.clone(),
            task_id: i.task_id,
            artifact_key: i.artifact_key,
        };
        publish_artifact_from_preview(
            &c,
            &store(true)?,
            &b,
            &i.preview_hash,
            &i.expected_revision,
            &i.request_id,
            &d,
        )
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_list(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<PublicationPage> {
    let i: List = input(request.body())?;
    blocking(move || {
        let c = connection(false)?;
        let b = from_window(&c, &window, &i.project_id)?;
        let s = optional_store()?;
        list_artifact_publications(&c, s.as_ref(), &b, &i.filter)
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_detail(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<PublicationDetail> {
    let i: Detail = input(request.body())?;
    blocking(move || {
        let c = connection(false)?;
        let b = from_window(&c, &window, &i.project_id)?;
        let s = optional_store()?;
        publication_detail(
            &c,
            s.as_ref(),
            &b,
            &i.publication_id,
            &i.expected_publication_hash,
            i.cursor.as_deref(),
        )
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_read(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<VerifiedChunk> {
    let i: Read = input(request.body())?;
    blocking(move || {
        let c = connection(false)?;
        let b = from_window(&c, &window, &i.project_id)?;
        read_published_artifact(
            &c,
            &store(false)?,
            &b,
            &i.publication_id,
            &i.expected_publication_hash,
            &i.expected_revision,
            &i.file_id,
            i.offset,
            i.length.unwrap_or(256 * 1024),
        )
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_read_preview(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<VerifiedChunk> {
    let i: ReadPreview = input(request.body())?;
    blocking(move || {
        let c = connection(false)?;
        let b = from_window(&c, &window, &i.project_id)?;
        read_publication_preview(
            &c,
            &b,
            &i.task_id,
            &i.artifact_key,
            &i.preview_hash,
            &i.file_id,
            i.offset,
            i.length.unwrap_or(256 * 1024),
        )
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_operation(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<PublicationOperation> {
    let i: Status = input(request.body())?;
    blocking(move || {
        let c = connection(false)?;
        let b = from_window(&c, &window, &i.project_id)?;
        let s = optional_store()?;
        publication_operation_status(&c, s.as_ref(), &b, &i.request_id)
    })
    .await
}
#[tauri::command]
pub async fn artifact_publication_revoke(
    window: tauri::Window,
    request: Request<'_>,
) -> PubResult<PublicationOperation> {
    let i: Revoke = input(request.body())?;
    blocking(move || {
        let c = connection(true)?;
        let b = from_window(&c, &window, &i.project_id)?;
        if i.decision != "revokeExactSnapshot" {
            return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
        }
        let d = TrustedUserDecision {
            actor_ref: "trusted-main-user".into(),
            decision_ref: crate::models::new_id("publication-decision"),
            scope_hash: i.expected_publication_hash.clone(),
            task_id: String::new(),
            artifact_key: String::new(),
        };
        revoke_artifact_publication(
            &c,
            &b,
            &i.publication_id,
            &i.expected_publication_hash,
            &i.request_id,
            &i.reason,
            &d,
        )
    })
    .await
}
