//! CR142 graph projection admission regression. Calls production cards functions.
use super::*;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
struct Disk {
    root: PathBuf,
    db: PathBuf,
    file: PathBuf,
    conn: Connection,
}
impl Disk {
    fn new() -> Self {
        let root = std::env::temp_dir().join(new_id("cr142-graph-busy"));
        fs::create_dir_all(root.join(CARD_DIR)).unwrap();
        let db = root.join("test.db");
        let conn = Connection::open(&db).unwrap();
        conn.busy_timeout(Duration::from_millis(250)).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceKind TEXT,sourceRef TEXT,enabled INTEGER);CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT);CREATE TABLE kb_chunk(libraryId TEXT,noteId TEXT,sourceHash TEXT,parseGeneration TEXT,ordinal INTEGER,kind TEXT,startByte INTEGER,text TEXT,heading TEXT);").unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('lib','managed-directory',?1,1)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        let file = root.join(CARD_DIR).join("c.card.md");
        fs::write(&file, Self::text("Old")).unwrap();
        graph(&conn, "lib", None).unwrap();
        Self {
            root,
            db,
            file,
            conn,
        }
    }
    fn text(title: &str) -> String {
        format!("---\nid: c\ntype: claim\ntitle: {title}\norigin: owner\nstatus: active\nsources:\n---\n\nExact owner body survives.\n")
    }
    fn writer(
        &self,
        hold_ms: u64,
        publish: bool,
        change_owner: bool,
    ) -> (mpsc::Receiver<()>, thread::JoinHandle<()>) {
        let db = self.db.clone();
        let file = self.file.clone();
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            let c = Connection::open(db).unwrap();
            c.busy_timeout(Duration::from_millis(250)).unwrap();
            c.execute_batch("BEGIN IMMEDIATE").unwrap();
            c.execute(
                "UPDATE kb_card SET updatedAt=updatedAt WHERE cardId='c'",
                [],
            )
            .unwrap();
            if publish {
                let text = Disk::text("Producer");
                fs::write(&file, &text).unwrap();
                c.execute("UPDATE kb_card SET title='Producer' WHERE cardId='c'", [])
                    .unwrap();
                c.execute(
                    "UPDATE kb_card_file_projection SET fileHash=?1 WHERE cardId='c'",
                    [digest(&[&text])],
                )
                .unwrap();
            }
            tx.send(()).unwrap();
            if change_owner {
                thread::sleep(Duration::from_millis(80));
                fs::write(&file, Disk::text("Late owner edit")).unwrap();
            }
            thread::sleep(Duration::from_millis(hold_ms));
            c.execute_batch("COMMIT").unwrap();
        });
        (rx, handle)
    }
}
impl Drop for Disk {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
#[test]
fn unchanged_graph_does_not_request_writer() {
    let d = Disk::new();
    let (ready, handle) = d.writer(600, false, false);
    ready.recv().unwrap();
    let started = Instant::now();
    let value = graph(&d.conn, "lib", None).unwrap();
    assert_eq!(value.cards.len(), 1);
    assert!(started.elapsed() < Duration::from_millis(250));
    handle.join().unwrap();
}
#[test]
fn graph_rechecks_projection_after_producer_commit_without_revision_write() {
    let d = Disk::new();
    let before: i64 = d
        .conn
        .query_row("SELECT revision FROM kb_card WHERE cardId='c'", [], |r| {
            r.get(0)
        })
        .unwrap();
    let (ready, handle) = d.writer(600, true, false);
    ready.recv().unwrap();
    let result = graph(&d.conn, "lib", None);
    handle.join().unwrap();
    assert_eq!(
        result
            .expect("bounded graph admission must recheck producer projection")
            .cards[0]
            .title,
        "Producer"
    );
    let after: i64 = d
        .conn
        .query_row("SELECT revision FROM kb_card WHERE cardId='c'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(before, after);
    assert_eq!(fs::read_to_string(&d.file).unwrap(), Disk::text("Producer"));
}
#[test]
fn graph_wait_rejects_late_owner_file_change_without_sql_or_file_overwrite() {
    let d = Disk::new();
    fs::write(&d.file, Disk::text("Initial owner edit")).unwrap();
    let before: String = d
        .conn
        .query_row(
            "SELECT fileHash FROM kb_card_file_projection WHERE cardId='c'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let (ready, handle) = d.writer(600, false, true);
    ready.recv().unwrap();
    let result = graph(&d.conn, "lib", None);
    handle.join().unwrap();
    assert!(result.unwrap_err().contains("KB_CARD_FILE_CONFLICT"));
    assert_eq!(
        fs::read_to_string(&d.file).unwrap(),
        Disk::text("Late owner edit")
    );
    let after: String = d
        .conn
        .query_row(
            "SELECT fileHash FROM kb_card_file_projection WHERE cardId='c'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(before, after);
}
#[test]
fn graph_busy_budget_leaves_projection_and_owner_bytes_unchanged() {
    let d = Disk::new();
    fs::write(&d.file, Disk::text("Owner external edit")).unwrap();
    let (ready, handle) = d.writer(2200, false, false);
    ready.recv().unwrap();
    let started = Instant::now();
    let result = graph(&d.conn, "lib", None);
    let elapsed = started.elapsed();
    handle.join().unwrap();
    let error = result.unwrap_err();
    assert!(error.contains("locked") || error.contains("BUSY"));
    assert!(elapsed < Duration::from_millis(1900));
    assert_eq!(
        fs::read_to_string(&d.file).unwrap(),
        Disk::text("Owner external edit")
    );
    let title: String = d
        .conn
        .query_row("SELECT title FROM kb_card WHERE cardId='c'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(title, "Old");
}
#[test]
fn permanent_projection_constraint_error_does_not_retry_or_write() {
    let d = Disk::new();
    fs::write(&d.file, Disk::text("Owner external edit")).unwrap();
    d.conn.execute_batch("CREATE TRIGGER reject_projection BEFORE UPDATE ON kb_card BEGIN SELECT RAISE(ABORT,'fixture-permanent'); END;").unwrap();
    let started = Instant::now();
    let error = graph(&d.conn, "lib", None).unwrap_err();
    assert!(error.contains("fixture-permanent"));
    assert!(started.elapsed() < Duration::from_millis(250));
    assert_eq!(
        fs::read_to_string(&d.file).unwrap(),
        Disk::text("Owner external edit")
    );
    let title: String = d
        .conn
        .query_row("SELECT title FROM kb_card WHERE cardId='c'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(title, "Old");
}
