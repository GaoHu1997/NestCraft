//! FEAT-029 real host adapter; register as knowledge::compile_host so the existing
//! SafeRoot/CAS writer remains the sole managed-file implementation. No alternate
//! body pointer, no private FTS/Tantivy writes, and no DB guard across snapshot await.
use super::compile::{self as core, Publication, SourceVerifier};
use super::{db, enabled_root, files, performance, snapshot};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
};
use tauri::Manager;

#[path = "kb_compile_ipc.rs"]
pub mod ipc;
pub use ipc::*;
#[path = "kb_compile_project.rs"]
pub mod project;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicationState {
    pub operation_id: String,
    pub candidate_id: String,
    pub state: String,
    pub index_task_id: Option<String>,
    pub receipt: Option<String>,
    pub error_code: Option<String>,
}
pub fn migrate(conn: &Connection) -> Result<(), String> {
    core::migrate(conn)?;
    project::migrate(conn)?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS kb_compile_host_config(libraryId TEXT PRIMARY KEY,configJson TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_compile_host_selection(libraryId TEXT NOT NULL,taskId TEXT NOT NULL,selectionJson TEXT NOT NULL,PRIMARY KEY(libraryId,taskId));
CREATE TABLE IF NOT EXISTS kb_compile_host_auto(libraryId TEXT NOT NULL,taskId TEXT NOT NULL,projectId TEXT NOT NULL,grantRevision INTEGER NOT NULL,state TEXT NOT NULL DEFAULT 'queued',errorCode TEXT,PRIMARY KEY(libraryId,taskId));
CREATE TABLE IF NOT EXISTS kb_compile_host_publication(libraryId TEXT NOT NULL,operationId TEXT NOT NULL,candidateId TEXT NOT NULL,ownerLabel TEXT NOT NULL,path TEXT NOT NULL,contentHash TEXT NOT NULL,state TEXT NOT NULL,indexTaskId TEXT,receipt TEXT,errorCode TEXT,PRIMARY KEY(libraryId,operationId));").map_err(|e|e.to_string())?;
    for (name, ddl) in [
        ("indexAttempt", "INTEGER NOT NULL DEFAULT 0"),
        ("indexRequestId", "TEXT"),
    ] {
        let exists:i64=conn.query_row("SELECT COUNT(*) FROM pragma_table_info('kb_compile_host_publication') WHERE name=?1",[name],|r|r.get(0)).map_err(|e|e.to_string())?;
        if exists == 0 {
            conn.execute_batch(&format!(
                "ALTER TABLE kb_compile_host_publication ADD COLUMN {name} {ddl}"
            ))
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
fn row(
    conn: &Connection,
    library: &str,
    op: &str,
    owner: &str,
) -> Result<PublicationState, String> {
    conn.query_row("SELECT operationId,candidateId,state,indexTaskId,receipt,errorCode FROM kb_compile_host_publication WHERE libraryId=?1 AND operationId=?2 AND ownerLabel=?3",params![library,op,owner],|r|Ok(PublicationState{operation_id:r.get(0)?,candidate_id:r.get(1)?,state:r.get(2)?,index_task_id:r.get(3)?,receipt:r.get(4)?,error_code:r.get(5)?})).map_err(|_|"COMPILE_PUBLICATION_NOT_FOUND".into())
}
fn verify(host: &impl SourceVerifier, p: &Publication) -> Result<(), String> {
    host.authorize_write(&p.candidate.library_id)?;
    if !["accepted", "published"].contains(&p.candidate.status.as_str()) {
        return Err("COMPILE_REVIEW_REQUIRED".into());
    }
    for source in &p.candidate.sources {
        host.verify_source(source)?;
    }
    Ok(())
}
fn target_content(p: &Publication) -> String {
    p.content
        .replacen("\nstatus: draft\n", "\nstatus: accepted\n", 1)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct AutomaticGrant {
    project: String,
    revision: i64,
}

impl AutomaticGrant {
    fn from_project(conn: &Connection, library: &str, project: &str) -> Result<Self, String> {
        let revision = conn
            .query_row(
                "SELECT g.revision FROM project_library_grant g
             JOIN project p ON p.id=g.projectId
             JOIN knowledge_library l ON l.id=g.libraryId
             WHERE g.projectId=?1 AND g.libraryId=?2 AND g.readAllowed=1 AND g.writeAllowed=1
               AND l.enabled=1 AND l.sourceKind='managed-directory'",
                params![project, library],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
            .ok_or("COMPILE_AUTO_PROJECT_DENIED")?;
        Ok(Self {
            project: project.to_string(),
            revision,
        })
    }

    fn recheck(&self, conn: &Connection, library: &str) -> Result<(), String> {
        if Self::from_project(conn, library, &self.project)? != *self {
            return Err("COMPILE_AUTO_GRANT_CHANGED".into());
        }
        Ok(())
    }
}

fn automatic_grant(
    conn: &Connection,
    library: &str,
    task: &str,
) -> Result<Option<AutomaticGrant>, String> {
    conn.query_row(
        "SELECT projectId,grantRevision FROM kb_compile_host_auto WHERE libraryId=?1 AND taskId=?2",
        params![library, task],
        |row| {
            Ok(AutomaticGrant {
                project: row.get(0)?,
                revision: row.get(1)?,
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}
/// Caller supplies host-owned staging root and owner identity; never expose this as
/// a raw model or project write tool. Existing MUTATION serializes all file writers.
pub fn save_accepted(
    conn: &Connection,
    host: &impl SourceVerifier,
    owner: &str,
    staging: &Path,
    p: &Publication,
) -> Result<PublicationState, String> {
    verify(host, p)?;
    migrate(conn)?;
    if owner.is_empty() {
        return Err("COMPILE_OWNER_REQUIRED".into());
    }
    let _mutation = files::MUTATION
        .lock()
        .map_err(|_| "COMPILE_MUTATION_LOCK")?;
    let library = &p.candidate.library_id;
    let source = performance::source_ref(conn, library)?;
    let mut root = enabled_root(conn, library)?;
    let staging = std::fs::canonicalize(staging).map_err(|_| "COMPILE_STAGING_ROOT")?;
    let library_root = std::fs::canonicalize(&root.path).map_err(|_| "COMPILE_ROOT")?;
    if staging.starts_with(&library_root) || library_root.starts_with(&staging) {
        return Err("COMPILE_STAGING_IN_LIBRARY".into());
    }
    let parts: Vec<_> = p.candidate.path.split('/').collect();
    if parts.len() != 3
        || parts[0] != "generated"
        || !parts[2].ends_with(".md")
        || ![
            "source-summary",
            "entity",
            "concept",
            "topic",
            "index",
            "query",
            "research",
        ]
        .contains(&parts[1])
    {
        return Err("COMPILE_PATH".into());
    }
    files::relative(&p.candidate.path)?;
    let content = target_content(p);
    let content_hash = core::hash(&content);
    let prior = row(conn, library, &p.operation_id, owner).ok();
    if let Some((cid,path,h,label))=conn.query_row("SELECT candidateId,path,contentHash,ownerLabel FROM kb_compile_host_publication WHERE libraryId=?1 AND operationId=?2",params![library,p.operation_id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))).optional().map_err(|e|e.to_string())?{
  if(cid,path,h,label)!=(p.candidate.id.clone(),p.candidate.path.clone(),content_hash.clone(),owner.to_string()){return Err("COMPILE_IDEMPOTENCY_CONFLICT".into());}
  // Replays must still inspect current bytes before acknowledging old publication.
 }else{
  conn.execute("INSERT INTO kb_compile_host_publication(libraryId,operationId,candidateId,ownerLabel,path,contentHash,state) VALUES(?1,?2,?3,?4,?5,?6,'saving')",params![library,p.operation_id,p.candidate.id,owner,p.candidate.path,content_hash]).map_err(|e|e.to_string())?;
 }
    let result = (|| {
        if root.parent("generated").is_err() {
            files::create_folder(&mut root, "", "generated")?;
        }
        let parent = format!("generated/{}", parts[1]);
        if root.parent(&parent).is_err() {
            files::create_folder(&mut root, "generated", parts[1])?;
        }
        let current = match root.file(&p.candidate.path) {
            Ok(_) => Some(files::read_text(&mut root, &p.candidate.path)?.0),
            Err(_) => {
                if library_root.join(&p.candidate.path).exists() {
                    return Err("COMPILE_TARGET_UNREADABLE".into());
                }
                None
            }
        };
        // Crash after CAS but before journal update: content equality is the receipt.
        if current.as_ref().map(|s| core::hash(s)) == Some(content_hash.clone()) {
            return Ok(());
        }
        if current.as_ref().map(|s| core::hash(s)) != p.candidate.base_hash {
            return Err("COMPILE_TARGET_CONFLICT".into());
        }
        verify(host, p)?;
        if performance::source_ref(conn, library)? != source {
            return Err("COMPILE_SOURCE_CHANGED".into());
        }
        let grant = automatic_grant(conn, library, &p.candidate.task_id)?;
        // The same transaction as the commit fence prevents a concurrent grant update
        // from passing between the final authorization check and the file CAS.
        let tx =
            rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?;
        if let Some(grant) = grant.as_ref() {
            grant.recheck(&tx, library)?;
            verify_automatic_config(&tx, library, &p.candidate.task_id)?;
        }
        // Invalidate current evidence BEFORE replacing bytes. A failed write can reduce
        // availability but cannot leave an old snapshot claiming the changed file current.
        snapshot::invalidate_source_tx(&tx, library)?;
        if let Some(current) = current {
            files::save_markdown(
                &mut root,
                &p.candidate.path,
                &files::hash(current.as_bytes()),
                &content,
            )?;
        } else {
            files::create_markdown(
                &mut root,
                &format!("generated/{}", parts[1]),
                parts[2],
                &content,
            )?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok::<(), String>(())
    })();
    match result {
        Ok(()) => {
            if !prior.as_ref().is_some_and(|s| {
                ["indexPending", "published", "indexStarting"].contains(&s.state.as_str())
            }) {
                conn.execute("UPDATE kb_compile_host_publication SET state='fileCommitted',errorCode=NULL WHERE libraryId=?1 AND operationId=?2",params![library,p.operation_id]).map_err(|e|e.to_string())?;
            }
        }
        Err(error) => {
            mark_recovery(
                conn,
                library,
                &p.operation_id,
                safe_error(&error, "COMPILE_FILE_SAVE_FAILED"),
            )?;
            return Err(error);
        }
    }
    row(conn, library, &p.operation_id, owner)
}

fn verify_automatic_config(conn: &Connection, library: &str, task: &str) -> Result<(), String> {
    let (recorded, raw): (String, String) = conn
        .query_row(
            "SELECT t.configHash, c.configJson FROM kb_compile_task t
         JOIN kb_compile_host_config c ON t.libraryId=c.libraryId
         WHERE t.libraryId=?1 AND t.taskId=?2",
            params![library, task],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "COMPILE_CONFIG_CHANGED")?;
    let config: core::Config = serde_json::from_str(&raw).map_err(|_| "COMPILE_CONFIG_INVALID")?;
    config.validate()?;
    if config.fingerprint() != recorded {
        return Err("COMPILE_CONFIG_CHANGED".into());
    }
    Ok(())
}

fn safe_error<'a>(raw: &'a str, fallback: &'a str) -> &'a str {
    if raw.starts_with("COMPILE_")
        && raw.len() <= 80
        && raw
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
    {
        raw
    } else {
        fallback
    }
}
fn mark_recovery(conn: &Connection, library: &str, op: &str, code: &str) -> Result<(), String> {
    conn.execute("UPDATE kb_compile_host_publication SET state='recoveryRequired',errorCode=?3 WHERE libraryId=?1 AND operationId=?2",params![library,op,code]).map_err(|e|e.to_string())?;
    Ok(())
}
/// Restart uses a new durable request only after an explicit owner retry. A crash
/// while starting reuses the same snapshot request rather than launching twice.
pub async fn start_index(
    window: tauri::WebviewWindow,
    library: String,
    op: String,
) -> Result<PublicationState, String> {
    let owner = window.label().to_string();
    let request = {
        let conn = db::knowledge_connection()?;
        let before = row(&conn, &library, &op, &owner)?;
        performance::source_ref(&conn, &library)?;
        if ["published", "indexPending"].contains(&before.state.as_str()) {
            return Ok(before);
        }
        if !["fileCommitted", "indexStarting"].contains(&before.state.as_str()) {
            return Err("COMPILE_FILE_NOT_COMMITTED".into());
        }
        let attempt:i64=conn.query_row("SELECT indexAttempt FROM kb_compile_host_publication WHERE libraryId=?1 AND operationId=?2",params![library,op],|r|r.get(0)).map_err(|e|e.to_string())?;
        let request = format!("compile-{op}-{attempt}");
        conn.execute("UPDATE kb_compile_host_publication SET state='indexStarting',indexRequestId=?3 WHERE libraryId=?1 AND operationId=?2",params![library,op,request]).map_err(|e|e.to_string())?;
        request
    };
    let result = snapshot::kb_index_start(window, library.clone(), request).await;
    let conn = db::knowledge_connection()?;
    match result {
        Ok(task) => {
            conn.execute("UPDATE kb_compile_host_publication SET state='indexPending',indexTaskId=?4,errorCode=NULL WHERE libraryId=?1 AND operationId=?2 AND ownerLabel=?3",params![library,op,owner,task.id]).map_err(|e|e.to_string())?;
        }
        Err(error) => {
            if !error.starts_with("BUSY_RETRY") {
                mark_recovery(&conn, &library, &op, "COMPILE_INDEX_START_FAILED")?;
            }
            return Err(error);
        }
    }
    row(&conn, &library, &op, &owner)
}
pub async fn index_status(
    window: tauri::WebviewWindow,
    library: String,
    op: String,
) -> Result<snapshot::IndexTask, String> {
    let owner = window.label().to_string();
    let task = {
        let conn = db::knowledge_connection()?;
        performance::source_ref(&conn, &library)?;
        row(&conn, &library, &op, &owner)?
            .index_task_id
            .ok_or("COMPILE_INDEX_NOT_STARTED")?
    };
    match snapshot::kb_index_status(window, library, Some(task)).await? {
        Some(snapshot::IndexStatusView::Task(task)) => Ok(task),
        _ => Err("COMPILE_INDEX_STATUS_UNKNOWN".into()),
    }
}
/// Owner service calls with fresh SourceVerifier after index_status. completed is
/// necessary, never sufficient: source refs and actual generated bytes are checked.
pub fn reconcile(
    conn: &Connection,
    host: &impl SourceVerifier,
    owner: &str,
    p: &Publication,
    task: &snapshot::IndexTask,
) -> Result<PublicationState, String> {
    host.authorize_write(&p.candidate.library_id)?;
    let library = &p.candidate.library_id;
    let before = row(conn, library, &p.operation_id, owner)?;
    if before.index_task_id.as_deref() != Some(task.id.as_str()) || task.library_id != *library {
        return Err("COMPILE_INDEX_IDENTITY".into());
    }
    if task.phase != "completed" {
        if ["failed", "cancelled", "interrupted"].contains(&task.phase.as_str()) {
            conn.execute("UPDATE kb_compile_host_publication SET state='recoveryRequired',errorCode='COMPILE_INDEX_FAILED' WHERE libraryId=?1 AND operationId=?2",params![library,p.operation_id]).map_err(|e|e.to_string())?;
        }
        return row(conn, library, &p.operation_id, owner);
    }
    verify(host, p)?;
    let mut root = enabled_root(conn, library)?;
    let body = files::read_text(&mut root, &p.candidate.path)?.0;
    if core::hash(&body) != core::hash(&target_content(p)) {
        return Err("COMPILE_PUBLISHED_CHANGED".into());
    }
    if task.coverage != "metadata_and_text" || !task.coordinated || task.snapshot_epoch.is_none() {
        return Err("COMPILE_INDEX_INCOMPLETE".into());
    }
    let receipt = serde_json::to_string(task).map_err(|e| e.to_string())?;
    let grant = automatic_grant(conn, library, &p.candidate.task_id)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if let Some(grant) = grant.as_ref() {
        grant.recheck(&tx, library)?;
        verify_automatic_config(&tx, library, &p.candidate.task_id)?;
    }
    // A completed historical task is insufficient: its active generation must still
    // cover these bytes, and no later source mutation may have crossed its fence.
    let covered:i64=tx.query_row("SELECT COUNT(*) FROM kb_snap_control c JOIN kb_snap_generation g ON g.id=c.activeGeneration AND g.libraryId=c.libraryId JOIN kb_snap_member m ON m.libraryId=c.libraryId AND m.generation=g.id WHERE c.libraryId=?1 AND g.taskId=?2 AND g.state='active' AND CAST(c.epoch AS TEXT)=?3 AND c.sourceFence=g.baseFence AND m.relativeUri=?4 AND m.sourceHash=?5 AND m.coverage='text' AND m.chunkCount>0",params![library,task.id,task.snapshot_epoch,p.candidate.path,core::hash(&body)],|r|r.get(0)).map_err(|e|e.to_string())?;
    if covered != 1 {
        return Err("COMPILE_INDEX_NOT_CURRENT".into());
    }
    tx.execute("UPDATE kb_compile_host_publication SET state='published',receipt=?3,errorCode=NULL WHERE libraryId=?1 AND operationId=?2",params![library,p.operation_id,receipt]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE kb_compile_candidate SET status='published',updatedAt=CURRENT_TIMESTAMP WHERE libraryId=?1 AND candidateId=?2",params![library,p.candidate.id]).map_err(|e|e.to_string())?;
    tx.execute(
        "UPDATE kb_compile_op SET status='done',resultJson=?3 WHERE libraryId=?1 AND opId=?2",
        params![library, p.operation_id, receipt],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    row(conn, library, &p.operation_id, owner)
}
