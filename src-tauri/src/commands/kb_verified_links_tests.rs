//! Isolated Markdown originals, actual SQLite and production knowledge gateway.
use super::*;
use serde_json::{json, Value};
use std::{cell::Cell, path::PathBuf, rc::Rc};

struct Fixture {
    conn: Connection,
    path: PathBuf,
    db: PathBuf,
    target: String,
    source: String,
}
impl Fixture {
    fn new() -> Self {
        let path = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(crate::models::new_id("kb-links-v4"));
        std::fs::create_dir(&path).unwrap();
        let db = path.join("fixture.sqlite");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT); INSERT INTO project VALUES('p','Project'),('other','Other');
            CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER);
            CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId),UNIQUE(libraryId,relativeUri));
            CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER);
            CREATE TABLE schema_version(version INTEGER PRIMARY KEY,appliedAt INTEGER);").unwrap();
        crate::commands::kb_index::migrate_cr030_knowledge_index(&conn).unwrap();
        super::super::snapshot::migrate(&conn).unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('kb','Test','managed-directory',?1,0,1,0)",
            [path.to_string_lossy().as_ref()],
        )
        .unwrap();
        conn.execute("INSERT INTO project_library_grant VALUES('p','kb',1,1)", [])
            .unwrap();
        let mut f = Self {
            conn,
            path,
            db,
            target: String::new(),
            source: String::new(),
        };
        f.target = f.publish("target.md", "# 目标文档\n[[missing#章节]]");
        f.source = f.publish(
            "source.md",
            "# 正确来源标题\n旧正文CANARY：请查看[[target#章节|目标别名]]后继续。",
        );
        f
    }
    fn publish(&self, path: &str, body: &str) -> String {
        std::fs::write(self.path.join(path), body).unwrap();
        super::super::publish_note(&self.conn, "kb", path, body).unwrap()
    }
    fn result(&self) -> Result<Value, String> {
        self.gateway("p", &json!({"noteId":self.target,"libraryId":"kb"}))
    }
    fn gateway(&self, project: &str, args: &Value) -> Result<Value, String> {
        super::super::ai::gateway_conn(&self.conn, project, "knowledge.links", args)
    }
    fn fence_sql(&self, sql: &str) {
        let db = self.db.clone();
        let sql = sql.to_owned();
        BEFORE_LINKS_HANDOFF.with(|h| {
            *h.borrow_mut() = Some(Box::new(move || {
                Connection::open(db).unwrap().execute_batch(&sql).unwrap()
            }))
        });
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        BEFORE_LINKS_HANDOFF.with(|h| h.borrow_mut().take());
        DURING_HASH.with(|h| h.borrow_mut().take());
        let conn = std::mem::replace(&mut self.conn, Connection::open_in_memory().unwrap());
        let _ = conn.close();
        let _ = std::fs::remove_dir_all(&self.path);
    }
}
fn rejects(result: Result<Value, String>, expected: &str) {
    let error = result.unwrap_err();
    assert!(error.contains(expected), "expected {expected}, got {error}");
    assert!(!error.contains("CANARY"));
}

#[test]
fn links_gateway_reextracts_current_chinese_snippet_and_preserves_structure() {
    let f = Fixture::new();
    f.conn
        .execute("UPDATE kb_link SET snippet='FORGED_INDEX_SNIPPET'", [])
        .unwrap();
    f.conn
        .execute(
            "UPDATE knowledge_note_index SET title='FORGED_INDEX_TITLE' WHERE noteId=?1",
            [&f.source],
        )
        .unwrap();
    let out = f.result().unwrap();
    assert_eq!(out["sourceVerified"], true);
    assert_eq!(out["resolutionSource"], "derived-index");
    assert_eq!(out["resolutionVerified"], false);
    assert!(out["sourceHash"].as_str().unwrap().starts_with("sha256:"));
    assert_eq!(out["outgoingCount"], 1);
    assert_eq!(out["backlinkCount"], 1);
    assert_eq!(out["outgoing"][0]["state"], "unresolved");
    assert_eq!(out["backlinks"][0]["sourceTitle"], "正确来源标题");
    assert_eq!(out["backlinks"][0]["rawTarget"], "[[target#章节|目标别名]]");
    assert!(out["backlinks"][0]["snippet"]
        .as_str()
        .unwrap()
        .contains("旧正文CANARY"));
    assert!(!out.to_string().contains("FORGED_INDEX"));
    assert!(serde_json::to_vec(&out).unwrap().len() <= 8192);
    assert_eq!(
        out["sourceHash"],
        format!(
            "sha256:{}",
            hex(&Sha256::digest(
                std::fs::read(f.path.join("target.md")).unwrap()
            ))
        )
    );
    assert_eq!(f.gateway("p", &json!({"noteId":f.target})).unwrap(), out);
}
#[test]
fn links_reject_external_source_change_and_missing_original() {
    let f = Fixture::new();
    let original = std::fs::read_to_string(f.path.join("source.md")).unwrap();
    let changed = original.replace("CANARY", "CHANGD");
    assert_eq!(original.len(), changed.len());
    std::fs::write(f.path.join("source.md"), changed).unwrap();
    rejects(f.result(), "SOURCE_CHANGED");
    std::fs::remove_file(f.path.join("source.md")).unwrap();
    assert!(f.result().is_err());
}
#[test]
fn links_reject_changed_selected_original_and_recycled_backlink_source() {
    let f = Fixture::new();
    std::fs::write(f.path.join("target.md"), "changed selected").unwrap();
    rejects(f.result(), "SOURCE_CHANGED");
    let f = Fixture::new();
    std::fs::create_dir(f.path.join("trash")).unwrap();
    std::fs::rename(f.path.join("source.md"), f.path.join("trash/source.md")).unwrap();
    assert!(f.result().is_err());
}
#[test]
fn links_honor_trusted_project_revoke_disable_and_library_filter() {
    let f = Fixture::new();
    rejects(
        f.gateway(
            "other",
            &json!({"projectId":"p","noteId":f.target,"libId":"kb"}),
        ),
        "KNOWLEDGE_DENIED",
    );
    rejects(
        f.gateway("p", &json!({"noteId":f.target,"libraryId":"other"})),
        "KNOWLEDGE_DENIED",
    );
    f.conn
        .execute(
            "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
            [],
        )
        .unwrap();
    rejects(f.result(), "KNOWLEDGE_DENIED");
    f.conn
        .execute(
            "UPDATE project_library_grant SET readAllowed=1,revision=revision+1",
            [],
        )
        .unwrap();
    f.conn
        .execute("UPDATE knowledge_library SET enabled=0", [])
        .unwrap();
    rejects(f.result(), "KNOWLEDGE_DENIED");
}
#[test]
fn links_reject_ambiguous_ids_across_authorized_libraries_without_guessing() {
    let f = Fixture::new();
    f.conn.execute("INSERT INTO knowledge_library SELECT 'kb2',name,sourceKind,sourceRef,revision,enabled,createdAt FROM knowledge_library WHERE id='kb'",[]).unwrap();
    f.conn
        .execute(
            "INSERT INTO project_library_grant VALUES('p','kb2',1,1)",
            [],
        )
        .unwrap();
    f.conn.execute("INSERT INTO knowledge_note_index SELECT 'kb2',noteId,title,relativeUri,contentHash,updatedAt FROM knowledge_note_index WHERE libraryId='kb' AND noteId=?1",[&f.target]).unwrap();
    rejects(
        f.gateway("p", &json!({"noteId":f.target})),
        "KNOWLEDGE_NOTE_UNAVAILABLE",
    );
    assert_eq!(f.result().unwrap()["libraryId"], "kb");
    rejects(
        f.gateway("absent", &json!({"noteId":f.target,"libraryId":"kb"})),
        "KNOWLEDGE_DENIED",
    );
}
#[test]
fn links_recheck_revocation_during_hash_and_before_final_handoff() {
    let f = Fixture::new();
    let db = f.db.clone();
    DURING_HASH.with(|h| {
        *h.borrow_mut() = Some(Box::new(move |_| {
            Connection::open(db)
                .unwrap()
                .execute(
                    "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
                    [],
                )
                .unwrap();
        }))
    });
    rejects(f.result(), "KNOWLEDGE_DENIED");
    let f = Fixture::new();
    f.fence_sql("UPDATE project_library_grant SET readAllowed=0,revision=revision+1");
    rejects(f.result(), "KNOWLEDGE_DENIED");
}
#[test]
fn links_recheck_library_root_disable_and_index_generation_at_handoff() {
    for sql in [
        "UPDATE knowledge_library SET enabled=0",
        "UPDATE knowledge_library SET sourceRef=sourceRef||'-moved'",
        "UPDATE kb_library_state SET indexEpoch=indexEpoch+1",
    ] {
        let f = Fixture::new();
        f.fence_sql(sql);
        assert!(f.result().is_err(), "handoff must reject {sql}");
    }
}
#[test]
fn links_reject_forged_link_revision_ordinal_and_raw_target() {
    for sql in [
        "UPDATE kb_link SET sourceRevision='fnv1a64:deadbeef' WHERE sourcePath='source.md'",
        "UPDATE kb_link SET ordinal=-1 WHERE sourcePath='source.md'",
        "UPDATE kb_link SET rawTarget='[[forged]]' WHERE sourcePath='source.md'",
        "UPDATE kb_link SET targetPath='wrong.md' WHERE sourcePath='source.md'",
    ] {
        let f = Fixture::new();
        f.conn.execute_batch(sql).unwrap();
        assert!(f.result().is_err(), "must reject {sql}");
    }
}
#[test]
fn links_recheck_candidate_rows_and_total_at_final_handoff() {
    let f = Fixture::new();
    f.fence_sql("UPDATE kb_link SET rawTarget='[[forged]]' WHERE sourcePath='source.md'");
    rejects(f.result(), "INDEX_CHANGED");
    let f = Fixture::new();
    f.fence_sql("DELETE FROM kb_link WHERE sourcePath='source.md'");
    rejects(f.result(), "INDEX_CHANGED");
}
#[test]
fn links_hold_original_file_locks_until_final_response() {
    let f = Fixture::new();
    let path = f.path.join("source.md");
    let blocked = Rc::new(Cell::new(false));
    let observed = blocked.clone();
    BEFORE_LINKS_HANDOFF.with(|h| {
        *h.borrow_mut() = Some(Box::new(move || {
            observed.set(std::fs::write(path, "late replacement").is_err());
        }))
    });
    f.result().unwrap();
    assert!(
        blocked.get(),
        "source lock must prevent late write before output"
    );
    std::fs::write(f.path.join("source.md"), "after response").unwrap();
    rejects(f.result(), "SOURCE_CHANGED");
}
#[test]
fn links_bound_complete_utf8_envelope_and_per_direction_count() {
    let f = Fixture::new();
    let body = (0..30)
        .map(|i| format!("{i} {} [[target#章节]]\n", "中文😀".repeat(40)))
        .collect::<String>();
    f.publish("source.md", &body);
    let out = f.result().unwrap();
    assert_eq!(out["backlinkCount"], 30);
    assert_eq!(out["incomplete"], true);
    assert_eq!(out["truncated"], true);
    let rows = out["backlinks"].as_array().unwrap();
    assert!(!rows.is_empty());
    assert!(rows.len() <= 20);
    assert!(serde_json::to_vec(&out).unwrap().len() <= 8192);
    for row in rows {
        assert_eq!(row["sourceVerified"], true);
        assert!(row["sourceHash"].as_str().unwrap().starts_with("sha256:"));
    }
}
#[test]
fn links_bound_total_original_read_budget_before_returning_any_old_snippet() {
    let f = Fixture::new();
    for i in 0..3 {
        let body = format!("[[target]]\n{}", "x".repeat(760 * 1024));
        f.publish(&format!("large{i}.md"), &body);
    }
    rejects(f.result(), "BUDGET_EXCEEDED");
}
