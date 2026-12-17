//! BUG-016: incremental, bounded semantic work. Never takes db::conn().
use super::super::files;
use super::*;
use rusqlite::params;
use std::collections::BTreeSet;
use std::io::Read;

const PAGE: usize = 32;
const SOURCE_LIMIT: u64 = 8 * 1024 * 1024;
static REBUILD: Mutex<()> = Mutex::new(());
#[derive(Default)]
struct Queue {
    running: bool,
    pending: BTreeSet<String>,
}
static QUEUE: OnceLock<Mutex<Queue>> = OnceLock::new();

/// Coalesce saves; there is at most one worker and 128 pending library identities.
pub(crate) fn schedule_library(library: &str) {
    let Ok(mut q) = QUEUE.get_or_init(Default::default).lock() else {
        return;
    };
    if q.pending.len() >= 128 && !q.pending.contains(library) {
        eprintln!("[BUG-016] 语义队列已满；正文与关键词已保存，下次更新补齐");
        return;
    }
    q.pending.insert(library.to_string());
    if q.running {
        return;
    }
    q.running = true;
    std::thread::spawn(|| loop {
        let library = {
            let Ok(mut q) = QUEUE.get().unwrap().lock() else {
                return;
            };
            match q.pending.pop_first() {
                Some(id) => id,
                None => {
                    q.running = false;
                    return;
                }
            }
        };
        if !model_available() {
            continue;
        }
        let cancel = AtomicBool::new(false);
        // Retain ownership across transient contention. Backoff is bounded, and no
        // DB/session/mutation lock survives the rebuild call or this wait.
        let mut delay = 100u64;
        loop {
            match rebuild_library_embeddings(&library, &cancel, &|_, _| {}) {
                Err(e) if retryable(&e) => {
                    std::thread::sleep(std::time::Duration::from_millis(delay));
                    delay = (delay * 2).min(5000);
                }
                Err(e) => {
                    eprintln!("[BUG-016] 语义增量未完成：{e}");
                    break;
                }
                Ok(count) => {
                    eprintln!("[BUG-016] 语义增量完成：更新{count}篇");
                    break;
                }
            }
        }
    });
}

fn retryable(error: &str) -> bool {
    error == "SEMANTIC_REBUILD_BUSY"
        || error == "SEMANTIC_SOURCE_CHANGED"
        || error.contains("SEMANTIC_BUSY")
        || error.contains("SEMANTIC_SOURCE_BUSY")
        || error.starts_with("SEMANTIC_RETRY:")
        || error.contains("database is locked")
        || error.contains("database is busy")
}

#[derive(Clone)]
struct Note {
    id: String,
    rel: String,
    hash: String,
}
fn check(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Acquire) {
        Err("CANCELLED".into())
    } else {
        Ok(())
    }
}
fn source(conn: &Connection, library: &str) -> Result<(String, i64), String> {
    conn.query_row("SELECT sourceRef,revision FROM knowledge_library WHERE id=?1 AND enabled=1 AND sourceKind IN ('managed-directory','personal-memory')",
        [library], |r| Ok((r.get(0)?,r.get(1)?))).map_err(|_|"SEMANTIC_SOURCE_CHANGED: 库已禁用或根不可用".into())
}
fn read_source(root: &mut files::SafeRoot, rel: &str) -> Result<(String, String, String), String> {
    let file = files::open_snapshot(root, rel)?;
    if file.metadata().map_err(|e| e.to_string())?.len() > SOURCE_LIMIT {
        return Err("SEMANTIC_SOURCE_TOO_LARGE: 语义原件超过8MiB，关键词仍可用".into());
    }
    let mut bytes = Vec::new();
    file.take(SOURCE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    root.verify()?;
    if bytes.len() as u64 > SOURCE_LIMIT {
        return Err("SEMANTIC_SOURCE_TOO_LARGE".into());
    }
    let hash = files::hash(&bytes);
    let semantic_revision = source_revision(&bytes);
    let text = String::from_utf8(bytes).map_err(|_| "SEMANTIC_SOURCE_ENCODING".to_string())?;
    if text.contains('\0') {
        return Err("SEMANTIC_SOURCE_ENCODING".into());
    }
    Ok((text, hash, semantic_revision))
}
fn current(
    conn: &Connection,
    library: &str,
    root: &str,
    epoch: i64,
    note: &Note,
) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM knowledge_library l JOIN knowledge_note_index n ON n.libraryId=l.id WHERE l.id=?1 AND l.enabled=1 AND l.sourceRef=?2 AND l.revision=?3 AND n.noteId=?4 AND n.relativeUri=?5 AND n.contentHash=?6)",
        params![library,root,epoch,note.id,note.rel,note.hash],|r|r.get(0)).map_err(|e|e.to_string())
}
fn invalidate(
    conn: &Connection,
    library: &str,
    root: &str,
    epoch: i64,
    note: &Note,
) -> Result<(), String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if current(&tx, library, root, epoch, note)? {
        tx.execute(
            "DELETE FROM kb_embed WHERE libraryId=?1 AND noteId=?2",
            params![library, note.id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}
fn complete(
    conn: &Connection,
    library: &str,
    note: &Note,
    semantic_revision: &str,
    chunks: &[(String, String)],
) -> Result<bool, String> {
    let mut stmt=conn.prepare("SELECT chunkKey,revision,modelId,modelVersion,dim,length(vector),sourcePath FROM kb_embed WHERE libraryId=?1 AND noteId=?2 ORDER BY chunkKey").map_err(|e|e.to_string())?;
    let mut rows = stmt
        .query(params![library, note.id])
        .map_err(|e| e.to_string())?;
    // Lookup by key instead of lexical ordering (b10000 sorts before b9999).
    let keys: BTreeSet<&str> = chunks.iter().map(|(k, _)| k.as_str()).collect();
    let mut count = 0;
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let key: String = r.get(0).map_err(|e| e.to_string())?;
        let valid = keys.contains(key.as_str())
            && r.get::<_, String>(1).map_err(|e| e.to_string())? == semantic_revision
            && r.get::<_, String>(2).map_err(|e| e.to_string())? == MODEL_ID
            && r.get::<_, String>(3).map_err(|e| e.to_string())? == MODEL_VERSION
            && r.get::<_, usize>(4).map_err(|e| e.to_string())? == EMBED_DIM
            && r.get::<_, usize>(5).map_err(|e| e.to_string())? == EMBED_DIM
            && r.get::<_, String>(6).map_err(|e| e.to_string())? == note.rel;
        if !valid {
            return Ok(false);
        }
        count += 1;
    }
    Ok(count == chunks.len())
}

/// Encoder is injectable for deterministic offline tests; production passes real ONNX.
pub(super) fn rebuild(
    conn: &Connection,
    library: &str,
    cancel: &AtomicBool,
    progress: &dyn Fn(usize, usize),
    encode: &mut dyn FnMut(&[String]) -> Result<Vec<Vec<i8>>, String>,
) -> Result<usize, String> {
    let _admission = REBUILD
        .try_lock()
        .map_err(|_| "SEMANTIC_REBUILD_BUSY".to_string())?;
    check(cancel)?;
    let (root_path, _) = source(conn, library)?;
    let mut root = files::SafeRoot::new(Path::new(&root_path))?;
    conn.execute_batch("PRAGMA temp_store=FILE; PRAGMA temp.cache_size=-2048; CREATE TEMP TABLE IF NOT EXISTS semantic_stage(chunkKey TEXT PRIMARY KEY, vector BLOB NOT NULL, preview TEXT NOT NULL); DELETE FROM semantic_stage;").map_err(|e|e.to_string())?;
    conn.execute("DELETE FROM kb_embed WHERE libraryId=?1 AND NOT EXISTS(SELECT 1 FROM knowledge_note_index n WHERE n.libraryId=kb_embed.libraryId AND n.noteId=kb_embed.noteId)",[library]).map_err(|e|e.to_string())?;
    let total: usize = conn
        .query_row(
            "SELECT COUNT(*) FROM knowledge_note_index WHERE libraryId=?1",
            [library],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut after = String::new();
    let mut scanned = 0;
    let mut updated = 0;
    let mut failed = 0;
    let mut needs_retry = false;
    loop {
        check(cancel)?;
        let notes: Vec<Note> = {
            let mut stmt=conn.prepare("SELECT noteId,relativeUri,COALESCE(contentHash,'') FROM knowledge_note_index WHERE libraryId=?1 AND noteId>?2 ORDER BY noteId LIMIT ?3").map_err(|e|e.to_string())?;
            let rows = stmt
                .query_map(params![library, after, PAGE], |r| {
                    Ok(Note {
                        id: r.get(0)?,
                        rel: r.get(1)?,
                        hash: r.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        if notes.is_empty() {
            break;
        }
        for note in notes {
            check(cancel)?;
            after = note.id.clone();
            let (now_root, epoch) = source(conn, library)?;
            if now_root != root_path {
                return Err("SEMANTIC_SOURCE_CHANGED".into());
            }
            let result = (|| -> Result<bool, String> {
                let (content, hash, semantic_revision) = match read_source(&mut root, &note.rel) {
                    Ok(v) => v,
                    Err(error) => {
                        // Unreadable/missing sources cannot retain a searchable stale vector.
                        invalidate(conn, library, &root_path, epoch, &note)?;
                        return Err(error);
                    }
                };
                if hash != note.hash {
                    // An external edit may not have reached note_index yet. Fail closed
                    // instead of leaving vectors for bytes that no longer exist on disk.
                    invalidate(conn, library, &root_path, epoch, &note)?;
                    return Err("SEMANTIC_SOURCE_CHANGED: 等待原件索引更新".into());
                }
                let chunks = chunk_text(&content);
                drop(content);
                if complete(conn, library, &note, &semantic_revision, &chunks)? {
                    return Ok(false);
                }
                conn.execute("DELETE FROM semantic_stage", [])
                    .map_err(|e| e.to_string())?;
                for batch in chunks.chunks(MAX_BATCH) {
                    check(cancel)?;
                    let texts: Vec<String> = batch.iter().map(|(_, t)| t.clone()).collect();
                    let vectors = encode(&texts)?;
                    if vectors.len() != batch.len() || vectors.iter().any(|v| v.len() != EMBED_DIM)
                    {
                        return Err(infer_failed("批量结果不完整"));
                    }
                    check(cancel)?;
                    for ((key, text), v) in batch.iter().zip(vectors) {
                        conn.execute(
                            "INSERT INTO semantic_stage VALUES(?1,?2,?3)",
                            params![key, vector_to_blob(&v), make_preview(text)],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
                check(cancel)?;
                // Save commands use MUTATION; don't wait while holding another resource.
                let _mutation = files::MUTATION
                    .try_lock()
                    .map_err(|_| "SEMANTIC_SOURCE_BUSY".to_string())?;
                let (_, fresh_hash, fresh_semantic_revision) = read_source(&mut root, &note.rel)?;
                if fresh_hash != note.hash || fresh_semantic_revision != semantic_revision {
                    return Err("SEMANTIC_SOURCE_CHANGED".into());
                }
                let tx = rusqlite::Transaction::new_unchecked(
                    conn,
                    rusqlite::TransactionBehavior::Immediate,
                )
                .map_err(|e| e.to_string())?;
                if !current(&tx, library, &root_path, epoch, &note)? {
                    return Err("SEMANTIC_SOURCE_CHANGED".into());
                }
                tx.execute(
                    "DELETE FROM kb_embed WHERE libraryId=?1 AND noteId=?2",
                    params![library, note.id],
                )
                .map_err(|e| e.to_string())?;
                tx.execute("INSERT INTO kb_embed(libraryId,noteId,chunkKey,sourcePath,revision,modelId,modelVersion,dim,vector,preview,updatedAt) SELECT ?1,?2,chunkKey,?3,?4,?5,?6,?7,vector,preview,?8 FROM semantic_stage",
                    params![library,note.id,note.rel,semantic_revision,MODEL_ID,MODEL_VERSION,EMBED_DIM,crate::models::now_ms()]).map_err(|e|e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
                Ok(true)
            })();
            match result {
                Ok(true) => updated += 1,
                Ok(false) => {}
                Err(error) if error == "CANCELLED" => return Err(error),
                Err(error) => {
                    failed += 1;
                    needs_retry |= retryable(&error);
                    eprintln!("[BUG-016] 语义笔记更新未完成：{error}");
                }
            }
            scanned += 1;
            progress(scanned, total);
        }
    }
    conn.execute("DELETE FROM semantic_stage", [])
        .map_err(|e| e.to_string())?;
    if needs_retry {
        Err(format!("SEMANTIC_RETRY: 已更新{updated}篇，临时竞争待重试"))
    } else if failed > 0 {
        Err(format!(
            "SEMANTIC_PARTIAL: 已更新{updated}篇，{failed}篇待重试"
        ))
    } else {
        Ok(updated)
    }
}

#[cfg(test)]
#[path = "kb_semantic_worker_tests.rs"]
mod tests;
