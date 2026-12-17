use super::*;
static SERIAL: Mutex<()> = Mutex::new(());
struct Fixture {
    c: Connection,
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("nc-bug016-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceRef TEXT,revision INTEGER,enabled INTEGER,sourceKind TEXT);
            CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,relativeUri TEXT,contentHash TEXT);
            CREATE TABLE kb_embed(libraryId TEXT,noteId TEXT,chunkKey TEXT,sourcePath TEXT,revision TEXT,modelId TEXT,modelVersion TEXT,dim INTEGER,vector BLOB,preview TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId,chunkKey));").unwrap();
        c.execute(
            "INSERT INTO knowledge_library VALUES('l',?1,0,1,'managed-directory')",
            [root.to_str().unwrap()],
        )
        .unwrap();
        Self { c, root }
    }
    fn note(&self, id: &str, text: &str) {
        let rel = format!("{id}.md");
        std::fs::write(self.root.join(&rel), text).unwrap();
        self.c
            .execute("DELETE FROM knowledge_note_index WHERE noteId=?1", [id])
            .unwrap();
        self.c
            .execute(
                "INSERT INTO knowledge_note_index VALUES('l',?1,?2,?3)",
                params![id, rel, files::hash(text.as_bytes())],
            )
            .unwrap();
    }
    fn run(
        &self,
        encode: &mut dyn FnMut(&[String]) -> Result<Vec<Vec<i8>>, String>,
    ) -> Result<usize, String> {
        rebuild(&self.c, "l", &AtomicBool::new(false), &|_, _| {}, encode)
    }
    fn count(&self) -> i64 {
        self.c
            .query_row("SELECT COUNT(*) FROM kb_embed", [], |r| r.get(0))
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
fn fake(texts: &[String]) -> Result<Vec<Vec<i8>>, String> {
    Ok(texts.iter().map(|_| vec![1; EMBED_DIM]).collect())
}

#[test]
fn unchanged_restart_is_zero_inference_and_zero_writes() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", "退款流程说明");
    assert_eq!(f.run(&mut fake).unwrap(), 1);
    let before = f.c.total_changes();
    assert_eq!(
        f.run(&mut |_| panic!("unchanged source inferred")).unwrap(),
        0
    );
    // TEMP stage cleanup can increment changes only if rows remained from the first run.
    assert_eq!(f.c.total_changes(), before);
    let revision: String =
        f.c.query_row("SELECT revision FROM kb_embed", [], |r| r.get(0))
            .unwrap();
    assert_eq!(revision, source_revision("退款流程说明".as_bytes()));
}

#[test]
fn legacy_vector_is_rebuilt_for_verified_ai_candidates() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    let content = "退款流程说明";
    f.note("a", content);
    assert_eq!(f.run(&mut fake).unwrap(), 1);
    f.c.execute(
        "UPDATE kb_embed SET revision=?1",
        [files::hash(content.as_bytes())],
    )
    .unwrap();
    let query = [1; EMBED_DIM];
    let stale = rank_verified_candidates(&f.c, "l", &query, 10).unwrap();
    assert!(stale.rejected_rows && stale.hits.is_empty());

    assert_eq!(f.run(&mut fake).unwrap(), 1);
    let rebuilt = rank_verified_candidates(&f.c, "l", &query, 10).unwrap();
    assert!(!rebuilt.rejected_rows);
    assert_eq!(rebuilt.hits.len(), 1);
    assert_eq!(rebuilt.hits[0].note_id, "a");
    assert_eq!(rebuilt.hits[0].source_path, "a.md");
    assert_eq!(
        rebuilt.hits[0].revision,
        source_revision(content.as_bytes())
    );
}
#[test]
fn changed_partial_old_model_empty_and_deleted_sources() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", &"语义测试".repeat(150));
    f.run(&mut fake).unwrap();
    assert!(f.count() > 1);
    f.c.execute("DELETE FROM kb_embed WHERE chunkKey='b0000'", [])
        .unwrap();
    assert_eq!(f.run(&mut fake).unwrap(), 1);
    f.c.execute("UPDATE kb_embed SET modelVersion='old'", [])
        .unwrap();
    assert_eq!(f.run(&mut fake).unwrap(), 1);
    f.note("a", "改变后的内容");
    assert_eq!(f.run(&mut fake).unwrap(), 1);
    assert_eq!(f.count(), 1);
    f.note("a", "");
    assert_eq!(f.run(&mut |_| panic!("empty source inferred")).unwrap(), 1);
    assert_eq!(f.count(), 0);
    f.note("a", "新的内容");
    f.run(&mut fake).unwrap();
    f.c.execute("DELETE FROM knowledge_note_index", []).unwrap();
    f.run(&mut |_| panic!("deleted source inferred")).unwrap();
    assert_eq!(f.count(), 0);
}
#[test]
fn stale_publication_is_rejected_for_db_and_external_file_changes() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", "旧内容");
    f.run(&mut fake).unwrap();
    f.note("a", "新内容");
    let mut changed = false;
    assert!(f
        .run(&mut |t| {
            if !changed {
                f.note("a", "又变化了");
                changed = true;
            }
            fake(t)
        })
        .is_err());
    let revision: String =
        f.c.query_row("SELECT revision FROM kb_embed", [], |r| r.get(0))
            .unwrap();
    assert_eq!(revision, source_revision("旧内容".as_bytes()));
    assert!(f
        .run(&mut |t| {
            std::fs::write(f.root.join("a.md"), "外部新内容").unwrap();
            fake(t)
        })
        .is_err());
    assert_eq!(f.count(), 1);
}
#[test]
fn failed_inference_and_cancellation_never_publish_partial_note() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", "原文");
    f.run(&mut fake).unwrap();
    f.note("a", &"多批长文本".repeat(700));
    let mut batches = 0;
    assert!(f
        .run(&mut |t| {
            batches += 1;
            if batches == 2 {
                Err("injected".into())
            } else {
                fake(t)
            }
        })
        .is_err());
    assert_eq!(batches, 2);
    assert_eq!(f.count(), 1);
    let cancel = AtomicBool::new(false);
    let result = rebuild(&f.c, "l", &cancel, &|_, _| {}, &mut |t| {
        cancel.store(true, Ordering::Release);
        fake(t)
    });
    assert_eq!(result.unwrap_err(), "CANCELLED");
    assert_eq!(f.count(), 1);
    assert_eq!(f.run(&mut fake).unwrap(), 1);
}
#[test]
fn page_and_batch_limits_and_shared_db_remain_available() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    for n in 0..(PAGE + 3) {
        f.note(&format!("n{n:03}"), &"说明".repeat(1000));
    }
    let mut max_batch = 0;
    assert_eq!(
        f.run(&mut |t| {
            max_batch = max_batch.max(t.len());
            // An independent UI-like command can acquire the global business guard
            // while inference is suspended, even though this worker is processing a note.
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _guard = crate::db::conn().unwrap();
                tx.send(()).unwrap();
            });
            rx.recv_timeout(std::time::Duration::from_secs(1))
                .expect("shared DB blocked by inference");
            fake(t)
        })
        .unwrap(),
        PAGE + 3
    );
    assert_eq!(max_batch, MAX_BATCH);
    assert!(max_batch <= 4);
}
#[test]
fn unreadable_missing_oversized_and_unindexed_external_changes_fail_closed() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", "内容");
    f.run(&mut fake).unwrap();
    std::fs::remove_file(f.root.join("a.md")).unwrap();
    assert!(f.run(&mut fake).is_err());
    assert_eq!(f.count(), 0);
    f.note("a", "内容");
    std::fs::write(f.root.join("a.md"), vec![b'a'; SOURCE_LIMIT as usize + 1]).unwrap();
    assert!(f.run(&mut |_| panic!("oversized source inferred")).is_err());
    f.note("a", "已登记的内容");
    std::fs::write(f.root.join("a.md"), "未登记的变化").unwrap();
    assert!(f.run(&mut |_| panic!("unindexed source inferred")).is_err());
}
#[cfg(windows)]
fn process_memory() -> (usize, usize) {
    #[repr(C)]
    struct Counters {
        cb: u32,
        faults: u32,
        peak_ws: usize,
        ws: usize,
        peak_paged: usize,
        paged: usize,
        peak_nonpaged: usize,
        nonpaged: usize,
        pagefile: usize,
        peak_pagefile: usize,
        private: usize,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn K32GetProcessMemoryInfo(p: *mut std::ffi::c_void, c: *mut Counters, n: u32) -> i32;
    }
    let mut c: Counters = unsafe { std::mem::zeroed() };
    c.cb = std::mem::size_of::<Counters>() as u32;
    assert_ne!(
        unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) },
        0
    );
    (c.private, c.peak_pagefile)
}
#[test]
#[ignore = "explicit real-model resource/idle probe; no download, synthetic text only"]
fn real_worker_resource_probe() {
    let _serial = SERIAL.lock().unwrap();
    assert!(
        ensure_model().is_ok(),
        "explicit resource probe requires prepared model"
    );
    let f = Fixture::new();
    f.note("long", &"知识库语义检索与退款流程说明。".repeat(1800));
    let start = std::time::Instant::now();
    let mut batches = 0;
    assert_eq!(
        f.run(&mut |t| {
            batches += 1;
            embed_texts(t)
        })
        .unwrap(),
        1
    );
    println!(
        "BUG016_REAL batches={batches} chunks={} elapsed_ms={}",
        f.count(),
        start.elapsed().as_millis()
    );
    assert!(batches > 1);
    assert_eq!(
        f.run(&mut |_| panic!("restart inferred unchanged source"))
            .unwrap(),
        0
    );
    #[cfg(windows)]
    {
        let (private, peak) = process_memory();
        println!("BUG016_MEMORY active_private={private} peak_commit={peak}");
        assert!(peak < 768 * 1024 * 1024);
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(40);
    while ENGINE.lock().unwrap().is_some() && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(ENGINE.lock().unwrap().is_none(), "idle engine not released");
    #[cfg(windows)]
    {
        let (private, peak) = process_memory();
        println!("BUG016_MEMORY idle_private={private} peak_commit={peak}");
        assert!(private < 256 * 1024 * 1024);
    }
    // A released session must be recoverable in the same process.
    let vectors = embed_texts(&["退款流程".into(), "如何申请退款".into()]).unwrap();
    assert_eq!(vectors.len(), 2);
    release_engine().unwrap();
}
#[test]
fn transient_busy_is_retained_and_next_attempt_completes() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", "新内容");
    let error = f
        .run(&mut |_| Err(infer_failed("SEMANTIC_BUSY")))
        .unwrap_err();
    assert!(retryable(&error));
    assert_eq!(f.count(), 0);
    assert_eq!(f.run(&mut fake).unwrap(), 1);
    let permanent = f.run(&mut fake).unwrap();
    assert_eq!(permanent, 0);
    assert!(!retryable("SEMANTIC_PARTIAL: 原件不存在"));
    assert!(retryable("SEMANTIC_SOURCE_BUSY"));
    assert!(retryable("database is locked"));
}
#[test]
fn invalidation_cannot_delete_a_new_source_revision() {
    let _serial = SERIAL.lock().unwrap();
    let f = Fixture::new();
    f.note("a", "旧内容");
    let old = Note {
        id: "a".into(),
        rel: "a.md".into(),
        hash: files::hash("旧内容".as_bytes()),
    };
    f.note("a", "新内容");
    f.run(&mut fake).unwrap();
    invalidate(&f.c, "l", f.root.to_str().unwrap(), 0, &old).unwrap();
    assert_eq!(f.count(), 1);
    let revision: String =
        f.c.query_row("SELECT revision FROM kb_embed", [], |r| r.get(0))
            .unwrap();
    assert_eq!(revision, source_revision("新内容".as_bytes()));
}
#[test]
fn busy_inference_fails_fast_without_loading_model() {
    let _serial = SERIAL.lock().unwrap();
    let _held = INFERENCE.lock().unwrap();
    let start = std::time::Instant::now();
    let err = embed_texts(&["test".into()]).unwrap_err();
    assert!(err.contains("SEMANTIC_BUSY"));
    assert!(start.elapsed() < std::time::Duration::from_millis(100));
}
