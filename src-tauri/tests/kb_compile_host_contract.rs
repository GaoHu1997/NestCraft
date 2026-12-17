//! Actual FEAT-029 host filesystem/journal contract on synthetic isolated data.
use agent_workbench_lib::commands::knowledge::{compile as core, compile_host as host, snapshot};
use core::{Publication, SourceVerifier};
use rusqlite::{params, Connection};
use std::{fs, path::PathBuf};
struct Authority;
impl SourceVerifier for Authority {
    fn authorize(&self, l: &str) -> Result<(), String> {
        if l == "lib" {
            Ok(())
        } else {
            Err("DENIED".into())
        }
    }
    fn authorize_write(&self, l: &str) -> Result<(), String> {
        self.authorize(l)
    }
    fn config(&self, _: &str) -> Result<core::Config, String> {
        unreachable!()
    }
    fn verify_source(&self, _: &core::SourceRef) -> Result<(), String> {
        Ok(())
    }
}
struct Fixture {
    db: Connection,
    root: PathBuf,
    staging: PathBuf,
    p: Publication,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("nestcraft-host-test-{}", uuid::Uuid::new_v4()));
        let staging =
            std::env::temp_dir().join(format!("nestcraft-host-staging-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&staging).unwrap();
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceRef TEXT,enabled INTEGER,sourceKind TEXT);").unwrap();
        db.execute(
            "INSERT INTO knowledge_library VALUES('lib',?1,1,'managed-directory')",
            [root.to_str().unwrap()],
        )
        .unwrap();
        snapshot::migrate(&db).unwrap();
        host::migrate(&db).unwrap();
        db.execute_batch("INSERT INTO kb_compile_task(libraryId,taskId,status,sourceManifestHash,configHash,sourcesJson,requestKey) VALUES('lib','task','ready','h','c','[]','r'); INSERT INTO kb_compile_candidate(libraryId,candidateId,taskId,kind,path,candidatePath,contentHash,status,generated,modelId,ruleVersion) VALUES('lib','candidate','task','concept','generated/concept/page.md','candidates/task/page.md','x','accepted',1,'synthetic','compile-review-v1'); INSERT INTO kb_compile_op(libraryId,opId,candidateId,action,requestDigest,idempotencyKey,status,actor,reason) VALUES('lib','operation','candidate','publish','d','k','pending','test-owner','checked');").unwrap();
        let p = Publication {
            candidate: core::Candidate {
                id: "candidate".into(),
                task_id: "task".into(),
                library_id: "lib".into(),
                kind: "concept".into(),
                path: "generated/concept/page.md".into(),
                candidate_path: "candidates/task/page.md".into(),
                base_hash: None,
                content_hash: "x".into(),
                status: "accepted".into(),
                generated: true,
                model_id: "synthetic".into(),
                rule_version: core::RULE.into(),
                sources: vec![],
            },
            content: "---\ngenerated: true\nstatus: draft\n---\n# 合成知识\n正文。".into(),
            operation_id: "operation".into(),
        };
        Self {
            db,
            root,
            staging,
            p,
        }
    }
    fn save(&self) -> host::PublicationState {
        host::save_accepted(&self.db, &Authority, "main", &self.staging, &self.p).unwrap()
    }
    fn indexed(&self) -> snapshot::IndexTask {
        let body = fs::read_to_string(self.root.join(&self.p.candidate.path)).unwrap();
        let fence: i64 = self
            .db
            .query_row(
                "SELECT sourceFence FROM kb_snap_control WHERE libraryId='lib'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        self.db.execute("INSERT INTO kb_snap_generation(id,libraryId,state,baseEpoch,baseFence,sourceRoot,taskId,tokenizerVersion,startedAt,completedAt) VALUES(1,'lib','active',0,?1,?2,'index-task','synthetic',1,2)",params![fence,self.root.to_str().unwrap()]).unwrap();
        self.db.execute_batch("UPDATE kb_snap_control SET activeGeneration=1,epoch=1 WHERE libraryId='lib'; UPDATE kb_compile_host_publication SET state='indexPending',indexTaskId='index-task';").unwrap();
        self.db.execute("INSERT INTO kb_snap_member(libraryId,generation,noteId,relativeUri,title,parseGeneration,sourceHash,legacyHash,sourceSize,statIdentity,coverage,chunkCount,parserVersion,chunkerVersion,encodingVersion,contextVersion,optionsHash) VALUES('lib',1,'note','generated/concept/page.md','page','p',?1,'legacy','1','stat','text',1,'v','v','v','v','v')",[core::hash(&body)]).unwrap();
        snapshot::IndexTask {
            id: "index-task".into(),
            library_id: "lib".into(),
            kind: "index".into(),
            phase: "completed".into(),
            processed_files: 1,
            processed_bytes: "1".into(),
            total_bytes: None,
            cancel_requested: false,
            error: None,
            coverage: "metadata_and_text".into(),
            snapshot_epoch: Some("1".into()),
            updated_at: 2,
            coordinated: true,
            link_count: Some(0),
            last_phase: "publish".into(),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        for path in [&self.root, &self.staging] {
            if path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("nestcraft-host-")
            {
                let _ = fs::remove_dir_all(path);
            }
        }
    }
}
#[test]
fn actual_host_saves_ordinary_markdown_and_replay_detects_manual_changes() {
    let f = Fixture::new();
    assert_eq!(f.save().state, "fileCommitted");
    assert_eq!(f.save().state, "fileCommitted");
    let path = f.root.join(&f.p.candidate.path);
    assert!(fs::read_to_string(&path)
        .unwrap()
        .contains("status: accepted"));
    assert!(!f.root.join("generated/.releases").exists());
    fs::write(&path, "manual").unwrap();
    assert_eq!(
        host::save_accepted(&f.db, &Authority, "main", &f.staging, &f.p).unwrap_err(),
        "COMPILE_TARGET_CONFLICT"
    );
    assert_eq!(fs::read_to_string(path).unwrap(), "manual");
}
#[test]
fn actual_host_requires_current_complete_snapshot_and_preserves_pending_until_reconciled() {
    let f = Fixture::new();
    f.save();
    let mut task = f.indexed();
    task.coverage = "metadata_only".into();
    assert_eq!(
        host::reconcile(&f.db, &Authority, "main", &f.p, &task).unwrap_err(),
        "COMPILE_INDEX_INCOMPLETE"
    );
    task.coverage = "metadata_and_text".into();
    assert_eq!(
        host::reconcile(&f.db, &Authority, "main", &f.p, &task)
            .unwrap()
            .state,
        "published"
    );
    snapshot::invalidate_source_tx(&f.db, "lib").unwrap();
    assert_eq!(
        host::reconcile(&f.db, &Authority, "main", &f.p, &task).unwrap_err(),
        "COMPILE_INDEX_NOT_CURRENT"
    );
}
#[test]
fn actual_host_failed_index_requires_recovery_without_marking_candidate_published() {
    let f = Fixture::new();
    f.save();
    let mut task = f.indexed();
    task.phase = "failed".into();
    assert_eq!(
        host::reconcile(&f.db, &Authority, "main", &f.p, &task)
            .unwrap()
            .state,
        "recoveryRequired"
    );
    assert_eq!(
        f.db.query_row("SELECT status FROM kb_compile_candidate", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "accepted"
    );
}
#[test]
fn actual_host_rejects_library_internal_staging_before_write() {
    let f = Fixture::new();
    let staging = f.root.join("staging");
    fs::create_dir(&staging).unwrap();
    assert_eq!(
        host::save_accepted(&f.db, &Authority, "main", &staging, &f.p).unwrap_err(),
        "COMPILE_STAGING_IN_LIBRARY"
    );
    assert!(!f.root.join(&f.p.candidate.path).exists());
}
