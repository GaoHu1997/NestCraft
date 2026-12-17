//! CR-129: project-bound single-page publication, built outside the live library.
use super::super::{db, files, snapshot};
use super::{core, AutomaticGrant};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::MutexGuard};

pub fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS kb_compile_project(libraryId TEXT NOT NULL,operationId TEXT PRIMARY KEY,projectId TEXT NOT NULL,grantRevision INTEGER NOT NULL,digest TEXT NOT NULL,path TEXT NOT NULL,stagedPath TEXT NOT NULL,contentHash TEXT NOT NULL,sourcesJson TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'queued',taskId TEXT,errorCode TEXT,receipt TEXT,UNIQUE(projectId,libraryId,digest));").map_err(|e|e.to_string())
}

pub(crate) fn submit(project: &str, args: &Value) -> Result<Value, String> {
    let conn = db::knowledge_connection()?;
    migrate(&conn)?;
    submit_conn(
        &conn,
        project,
        args,
        &crate::storage_layout::category("index")?.join("compile-project"),
    )
}
pub(crate) fn submit_conn(
    conn: &Connection,
    project: &str,
    args: &Value,
    staging: &std::path::Path,
) -> Result<Value, String> {
    migrate(conn)?;
    if let Some(operation) = args["operationId"].as_str() {
        return status(&conn, project, operation);
    }
    let library = args["libraryId"]
        .as_str()
        .ok_or("COMPILE_LIBRARY_REQUIRED")?;
    let grant = AutomaticGrant::from_project(&conn, library, project)?;
    let title = args["title"]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.len() <= 500)
        .ok_or("COMPILE_TITLE_REQUIRED")?;
    let body = args["content"]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.len() <= 256 * 1024)
        .ok_or("COMPILE_BODY_REQUIRED")?;
    let selection = args["sources"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 32)
        .ok_or("COMPILE_SOURCE_REQUIRED")?;
    let mut sources = Vec::new();
    for item in selection {
        let note = item["noteId"].as_str().ok_or("COMPILE_SOURCE_REQUIRED")?;
        let ordinal = item["ordinal"]
            .as_u64()
            .and_then(|v| usize::try_from(v).ok())
            .ok_or("COMPILE_SOURCE_REQUIRED")?;
        let key = super::super::canonical_chunk_key_by_ordinal(&conn, library, note, ordinal)?;
        let input = super::super::canonical_source_input(&conn, Some(project), library, note, key)?;
        if item["sourceHash"].as_str() != Some(input.reference.source_hash.as_str()) {
            return Err("COMPILE_SOURCE_CHANGED".into());
        }
        if input.generated {
            return Err("COMPILE_GENERATED_SOURCE_DENIED".into());
        }
        sources.push(input.reference);
    }
    let digest = core::hash(&json!([project, library, title, body, sources]).to_string());
    if let Some(op)=conn.query_row("SELECT operationId FROM kb_compile_project WHERE projectId=?1 AND libraryId=?2 AND digest=?3",params![project,library,digest],|r|r.get::<_,String>(0)).optional().map_err(|e|e.to_string())?{return status(&conn,project,&op);}
    let op = uuid::Uuid::new_v4().to_string();
    let path = format!("generated/topic/{op}.md");
    std::fs::create_dir_all(staging).map_err(|e| e.to_string())?;
    let source_root = std::fs::canonicalize(super::super::enabled_root(conn, library)?.path)
        .map_err(|_| "COMPILE_ROOT")?;
    let staging = std::fs::canonicalize(staging).map_err(|_| "COMPILE_STAGING_ROOT")?;
    if staging.starts_with(&source_root) || source_root.starts_with(&staging) {
        return Err("COMPILE_STAGING_IN_LIBRARY".into());
    }
    let staged = staging.join(format!("{op}.md"));
    let content = format!(
        "---\ngenerated: true\ntitle: {}\nstatus: generated\nsourceRefs: {}\n---\n\n{}\n",
        json!(title),
        serde_json::to_string(&sources).map_err(|e| e.to_string())?,
        body
    );
    {
        use std::io::Write;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)
            .map_err(|e| e.to_string())?;
        file.write_all(content.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
    }
    let tx = rusqlite::Transaction::new_unchecked(&conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    grant.recheck(&tx, library)?;
    tx.execute("INSERT INTO kb_compile_project(libraryId,operationId,projectId,grantRevision,digest,path,stagedPath,contentHash,sourcesJson) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![library,op,project,grant.revision,digest,path,staged.to_string_lossy(),core::hash(&content),serde_json::to_string(&sources).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    status(&conn, project, &op)
}
pub(crate) fn status(conn: &Connection, project: &str, op: &str) -> Result<Value, String> {
    let (library,state,path,error,receipt):(String,String,String,Option<String>,Option<String>)=conn.query_row("SELECT libraryId,state,path,errorCode,receipt FROM kb_compile_project WHERE operationId=?1 AND projectId=?2",params![op,project],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).map_err(|_|"COMPILE_PUBLICATION_NOT_FOUND")?;
    AutomaticGrant::from_project(conn, &library, project)?;
    Ok(
        json!({"operationId":op,"libraryId":library,"state":state,"path":path,"errorCode":error,"receipt":receipt}),
    )
}
pub(crate) fn pump(app: &tauri::AppHandle) {
    let result = (|| -> Result<(), String> {
        let conn = db::knowledge_connection()?;
        migrate(&conn)?;
        recover(&conn)?;
        let pending=conn.query_row("SELECT operationId,libraryId FROM kb_compile_project WHERE state='queued' ORDER BY rowid LIMIT 1",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(|e|e.to_string())?;
        if let Some((op, library)) = pending {
            match tauri::async_runtime::block_on(snapshot::start_project_publication(
                app.clone(),
                library.clone(),
                op.clone(),
            )) {
                Ok(_) => {}
                Err(e) if e.starts_with("BUSY_RETRY") => {}
                Err(_) => {
                    conn.execute("UPDATE kb_compile_project SET state='failed',errorCode='COMPILE_INDEX_START_FAILED' WHERE operationId=?1",[op]).map_err(|e|e.to_string())?;
                }
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        eprintln!("[CR129] publication queue: {e}");
    }
}
pub(crate) fn recover(conn: &Connection) -> Result<(), String> {
    let abandoned = {
        let mut statement=conn.prepare("SELECT p.operationId,p.libraryId,p.path,p.contentHash,j.error FROM kb_compile_project p JOIN kb_snap_job j ON j.id=p.taskId WHERE p.state='building' AND j.phase IN ('failed','cancelled','interrupted')").map_err(|e|e.to_string())?;
        let rows = statement
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    for (op, library, path, hash, error) in abandoned {
        let _mutation = files::MUTATION
            .lock()
            .map_err(|_| "COMPILE_MUTATION_LOCK")?;
        let mut root = super::super::enabled_root(conn, &library)?;
        if let Ok(file) = root.file(&path) {
            if std::fs::read_to_string(&file).is_ok_and(|v| core::hash(&v) == hash) {
                std::fs::remove_file(file).map_err(|e| e.to_string())?;
            }
        }
        root.verify()?;
        let code = error
            .as_deref()
            .filter(|v| v.starts_with("COMPILE_") && v.len() < 80)
            .unwrap_or("COMPILE_INDEX_FAILED");
        conn.execute("UPDATE kb_compile_project SET state='failed',errorCode=?2 WHERE operationId=?1 AND state='building'",params![op,code]).map_err(|e|e.to_string())?;
    }
    Ok(())
}
pub(crate) fn bind(conn: &Connection, library: &str, op: &str, task: &str) -> Result<(), String> {
    let changed=conn.execute("UPDATE kb_compile_project SET state='building',taskId=?3 WHERE operationId=?1 AND libraryId=?2 AND state='queued'",params![op,library,task]).map_err(|e|e.to_string())?;
    if changed != 1 {
        return Err("COMPILE_PUBLICATION_STATE".into());
    }
    Ok(())
}
pub(crate) fn overlay(conn: &Connection, task: &str) -> Result<Option<(String, PathBuf)>, String> {
    let row:Option<(String,String,String)>=conn.query_row("SELECT path,stagedPath,contentHash FROM kb_compile_project WHERE taskId=?1 AND state='building'",[task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
    row.map(|(path, staged, hash)| {
        let file = PathBuf::from(staged);
        let text = std::fs::read_to_string(&file).map_err(|_| "COMPILE_STAGING_CHANGED")?;
        if core::hash(&text) != hash {
            return Err("COMPILE_STAGING_CHANGED".into());
        }
        Ok((path, file))
    })
    .transpose()
}
pub struct CommitFile {
    path: PathBuf,
    hash: String,
    committed: bool,
    _mutation: MutexGuard<'static, ()>,
    _source_handles: Vec<std::fs::File>,
}
impl CommitFile {
    pub(crate) fn committed(mut self) {
        self.committed = true;
    }
}
impl Drop for CommitFile {
    fn drop(&mut self) {
        if !self.committed
            && std::fs::read_to_string(&self.path).is_ok_and(|v| core::hash(&v) == self.hash)
        {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}
pub(crate) fn commit_file(
    conn: &Connection,
    task: &str,
    mutation: Option<MutexGuard<'static, ()>>,
) -> Result<Option<CommitFile>, String> {
    let row:Option<(String,String,i64,String,String,String,String)>=conn.query_row("SELECT libraryId,projectId,grantRevision,path,stagedPath,contentHash,sourcesJson FROM kb_compile_project WHERE taskId=?1 AND state='building'",[task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).optional().map_err(|e|e.to_string())?;
    let Some((library, project, revision, path, staged, hash, sources)) = row else {
        return Ok(None);
    };
    let mutation = mutation.ok_or("COMPILE_MUTATION_LOCK")?;
    AutomaticGrant {
        project: project.clone(),
        revision,
    }
    .recheck(conn, &library)?;
    let sources: Vec<core::SourceRef> =
        serde_json::from_str(&sources).map_err(|_| "COMPILE_SOURCE_INVALID")?;
    // Canonical quote/locator proof is checked before opening the activation
    // transaction. Here hash live bytes again while the authorization write lock
    // and ordinary writer lock are held, without nesting canonical transactions.
    let mut source_handles = Vec::new();
    for source in &sources {
        let relative:String=conn.query_row("SELECT m.relativeUri FROM kb_snap_member m JOIN kb_snap_control c ON c.libraryId=m.libraryId AND c.activeGeneration=m.generation WHERE m.libraryId=?1 AND m.noteId=?2 AND m.sourceHash=?3",params![library,source.note_id,source.source_hash],|r|r.get(0)).map_err(|_|"COMPILE_SOURCE_CHANGED")?;
        let mut source_root = super::super::enabled_root(conn, &library)?;
        let mut file = files::open_snapshot(&mut source_root, &relative)?;
        use sha2::{Digest, Sha256};
        use std::io::Read;
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 65536];
        loop {
            let n = file
                .read(&mut buffer)
                .map_err(|_| "COMPILE_SOURCE_CHANGED")?;
            if n == 0 {
                break;
            }
            digest.update(&buffer[..n]);
        }
        if format!("sha256:{:x}", digest.finalize()) != source.source_hash {
            return Err("COMPILE_SOURCE_CHANGED".into());
        }
        source_handles.push(file);
    }
    let mut root = super::super::enabled_root(conn, &library)?;
    if root.path.join(&path).exists() {
        return Err("COMPILE_TARGET_CONFLICT".into());
    }
    let content = std::fs::read_to_string(staged).map_err(|_| "COMPILE_STAGING_CHANGED")?;
    if core::hash(&content) != hash {
        return Err("COMPILE_STAGING_CHANGED".into());
    }
    let indexed:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM kb_snap_member m JOIN kb_snap_job j ON j.libraryId=m.libraryId AND j.generation=m.generation WHERE j.id=?1 AND m.relativeUri=?2 AND m.sourceHash=?3 AND m.coverage='text' AND m.chunkCount>0)",params![task,path,hash],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !indexed {
        return Err("COMPILE_INDEX_CONTENT_MISMATCH".into());
    }
    if root.parent("generated").is_err() {
        files::create_folder(&mut root, "", "generated")?;
    }
    if root.parent("generated/topic").is_err() {
        files::create_folder(&mut root, "generated", "topic")?;
    }
    files::create_markdown(
        &mut root,
        "generated/topic",
        path.rsplit('/').next().ok_or("COMPILE_PATH")?,
        &content,
    )?;
    let guard = CommitFile {
        path: root.path.join(&path),
        hash,
        committed: false,
        _mutation: mutation,
        _source_handles: source_handles,
    };
    conn.execute("UPDATE kb_snap_member SET statIdentity=?3 WHERE libraryId=?1 AND generation=(SELECT generation FROM kb_snap_job WHERE id=?2) AND relativeUri=?4",params![library,task,snapshot::stat_token(&std::fs::metadata(&guard.path).map_err(|e|e.to_string())?),path]).map_err(|e|e.to_string())?;
    conn.execute("UPDATE kb_compile_project SET state='published',receipt=?2,errorCode=NULL WHERE taskId=?1 AND state='building'",params![task,json!({"taskId":task,"path":path}).to_string()]).map_err(|e|e.to_string())?;
    Ok(Some(guard))
}
pub(crate) fn verify_precommit(conn: &Connection, task: &str) -> Result<(), String> {
    let row:Option<(String,String)>=conn.query_row("SELECT projectId,sourcesJson FROM kb_compile_project WHERE taskId=?1 AND state='building'",[task],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((project, raw)) = row {
        let sources: Vec<core::SourceRef> =
            serde_json::from_str(&raw).map_err(|_| "COMPILE_SOURCE_INVALID")?;
        for source in sources {
            super::super::verify_canonical_source(conn, Some(&project), &source)?;
        }
    }
    Ok(())
}
