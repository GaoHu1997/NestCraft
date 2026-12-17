use super::*;

struct Fixture {
    path: PathBuf,
    conn: Connection,
}
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("cr142-register-{}.db", uuid::Uuid::new_v4()));
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE kb_snap_managed_entity(libraryId TEXT,generation INTEGER,entityId TEXT NOT NULL,PRIMARY KEY(libraryId,generation));CREATE TABLE writer(value INTEGER);INSERT INTO writer VALUES(0);").unwrap();
        conn.busy_timeout(Duration::from_millis(250)).unwrap();
        Self { path, conn }
    }
    fn timeout(&self) -> i64 {
        self.conn
            .query_row("PRAGMA busy_timeout", [], |r| r.get(0))
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let old = std::mem::replace(&mut self.conn, Connection::open_in_memory().unwrap());
        drop(old);
        let _ = fs::remove_file(&self.path);
        let _ = fs::remove_file(format!("{}-wal", self.path.display()));
        let _ = fs::remove_file(format!("{}-shm", self.path.display()));
    }
}
#[test]
fn register_once_waits_for_existing_short_writer() {
    let f = Fixture::new();
    let path = f.path.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || {
        let c = Connection::open(path).unwrap();
        c.execute_batch("BEGIN IMMEDIATE;UPDATE writer SET value=1;")
            .unwrap();
        tx.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        c.execute_batch("COMMIT").unwrap();
    });
    rx.recv().unwrap();
    assert!(f.conn.is_autocommit());
    let start = Instant::now();
    let result = register_created_entity(&f.conn, "library", 1, "created-entity");
    let elapsed = start.elapsed();
    writer.join().unwrap();
    println!(
        "REGISTER writer_hold_ms=600 elapsed_ms={} result={result:?} busy_timeout_restored={}",
        elapsed.as_millis(),
        f.timeout()
    );
    assert!(result.is_ok(), "{result:?}");
    assert_eq!(
        f.conn
            .query_row("SELECT COUNT(*) FROM kb_snap_managed_entity", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(f.timeout(), 250);
}
#[test]
fn registration_is_not_replayed_or_upserted() {
    let f = Fixture::new();
    register_created_entity(&f.conn, "library", 1, "first").unwrap();
    let error = register_created_entity(&f.conn, "library", 1, "different").unwrap_err();
    assert!(error.contains("UNIQUE"), "{error}");
    assert_eq!(
        f.conn
            .query_row("SELECT entityId FROM kb_snap_managed_entity", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
        "first"
    );
    assert_eq!(f.timeout(), 250);
}
#[test]
fn permanent_registration_failure_restores_custom_timeout() {
    let f = Fixture::new();
    f.conn.busy_timeout(Duration::from_millis(123)).unwrap();
    f.conn.execute_batch("CREATE TRIGGER permanent_fail BEFORE INSERT ON kb_snap_managed_entity BEGIN SELECT RAISE(ABORT,'injected permanent constraint');END;").unwrap();
    let error = register_created_entity(&f.conn, "library", 1, "entity").unwrap_err();
    assert!(error.contains("injected permanent"));
    assert_eq!(
        f.conn
            .query_row("SELECT COUNT(*) FROM kb_snap_managed_entity", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(f.timeout(), 123);
}
#[test]
fn registration_scope_restores_on_early_return() {
    let f = Fixture::new();
    f.conn.busy_timeout(Duration::from_millis(123)).unwrap();
    fn fail(conn: &Connection) -> Result<(), String> {
        let _scope = RegistrationBusyScope::enter(conn)?;
        Err("injected early return".into())
    }
    assert!(fail(&f.conn).is_err());
    assert_eq!(f.timeout(), 123);
}
#[test]
fn stale_read_upgrade_is_distinct_busy_snapshot_not_timeout() {
    let f = Fixture::new();
    let other = Connection::open(&f.path).unwrap();
    f.conn.execute_batch("BEGIN;SELECT * FROM writer;").unwrap();
    other.execute("UPDATE writer SET value=2", []).unwrap();
    f.conn.busy_timeout(Duration::from_millis(123)).unwrap();
    let start = Instant::now();
    let error = register_created_entity(&f.conn, "library", 1, "entity").unwrap_err();
    println!(
        "STALE_READ error={error} elapsed_ms={}",
        start.elapsed().as_millis()
    );
    assert!(error.contains("database is locked"));
    assert!(start.elapsed() < Duration::from_secs(1));
    assert_eq!(f.timeout(), 123);
    f.conn.execute_batch("ROLLBACK").unwrap();
}
#[test]
fn registration_wait_is_bounded_and_leaves_no_row() {
    let f = Fixture::new();
    let other = Connection::open(&f.path).unwrap();
    other
        .execute_batch("BEGIN IMMEDIATE;UPDATE writer SET value=3;")
        .unwrap();
    let start = Instant::now();
    let error = register_created_entity(&f.conn, "library", 1, "entity").unwrap_err();
    let elapsed = start.elapsed();
    println!("BOUND elapsed_ms={} error={error}", elapsed.as_millis());
    assert!(error.contains("database is locked"));
    assert!(elapsed >= Duration::from_secs(4) && elapsed < Duration::from_secs(7));
    assert_eq!(f.timeout(), 250);
    other.execute_batch("ROLLBACK").unwrap();
    assert_eq!(
        f.conn
            .query_row("SELECT COUNT(*) FROM kb_snap_managed_entity", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
