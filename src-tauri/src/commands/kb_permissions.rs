//! BUG-021：所有者独立授权与项目绑定的知识写入/回收。无记录即拒绝。
use super::{db, files, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub(crate) fn migrate(conn: &Connection) -> Result<(), String> {
    let columns = {
        let mut stmt = conn
            .prepare("PRAGMA table_info(project_library_grant)")
            .map_err(|e| e.to_string())?;
        let result = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        result
    };
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for name in ["writeAllowed", "deleteAllowed"] {
        if !columns.iter().any(|c| c == name) {
            tx.execute_batch(&format!("ALTER TABLE project_library_grant ADD COLUMN {name} INTEGER NOT NULL DEFAULT 0 CHECK({name} IN (0,1));")).map_err(|e|e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}
pub(super) fn set(
    conn: &Connection,
    project: &str,
    library: &str,
    read: bool,
    write: Option<bool>,
    delete: Option<bool>,
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1)",
            [project],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("授权项目不存在，未更改权限".into());
    }
    let previous:Option<(bool,bool)>=tx.query_row("SELECT writeAllowed,deleteAllowed FROM project_library_grant WHERE projectId=?1 AND libraryId=?2",params![project,library],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    let (old_write, old_delete) = previous.unwrap_or((false, false));
    let write = write.unwrap_or(old_write);
    let delete = delete.unwrap_or(old_delete);
    if read || write || delete {
        super::enabled_root(&tx, library)?;
    }
    if write || delete {
        super::writable_diagram_root(&tx, library)?;
    }
    tx.execute("INSERT INTO project_library_grant(projectId,libraryId,readAllowed,writeAllowed,deleteAllowed,revision,updatedAt,actor) VALUES(?1,?2,?3,?4,?5,1,?6,'owner') ON CONFLICT(projectId,libraryId) DO UPDATE SET readAllowed=excluded.readAllowed,writeAllowed=excluded.writeAllowed,deleteAllowed=excluded.deleteAllowed,revision=revision+1,updatedAt=excluded.updatedAt,actor='owner'",params![project,library,read,write,delete,now_ms()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
#[derive(Clone, Copy)]
enum Operation {
    Write,
    Delete,
}
fn authorize(conn: &Connection, project: &str, library: &str, op: Operation) -> Result<(), String> {
    if project.trim().is_empty() {
        return Err("KNOWLEDGE_DENIED: 知识操作需要宿主绑定项目".into());
    }
    let column = match op {
        Operation::Write => "writeAllowed",
        Operation::Delete => "deleteAllowed",
    };
    let allowed:bool=conn.query_row(&format!("SELECT EXISTS(SELECT 1 FROM project_library_grant g JOIN knowledge_library l ON l.id=g.libraryId WHERE g.projectId=?1 AND g.libraryId=?2 AND g.{column}=1 AND l.enabled=1 AND l.sourceKind='managed-directory')"),params![project,library],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !allowed {
        return Err("KNOWLEDGE_DENIED: 当前项目没有此项知识操作权限".into());
    }
    Ok(())
}
fn arg<'a>(args: &'a Value, name: &str) -> Result<&'a str, String> {
    args.get(name)
        .and_then(Value::as_str)
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| format!("缺少参数：{name}"))
}
/// 主体必须由ai_tools宿主绑定取得；模型不能选择调用主体。
pub(crate) fn run(project: &str, tool: &str, args: &Value) -> Result<Value, String> {
    let _mutation = files::MUTATION.lock().map_err(|_| "知识操作锁不可用")?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let library = arg(args, "libraryId")?;
    let note = arg(args, "noteId")?;
    let expected = arg(args, "expectedHash")?;
    match tool {
        "knowledge_write" => write(
            conn,
            project,
            library,
            note,
            expected,
            args.get("content")
                .and_then(Value::as_str)
                .ok_or("缺少参数：content")?,
        ),
        "knowledge_delete" => delete(
            conn,
            project,
            library,
            note,
            expected,
            &super::recycle_store(conn)?,
        ),
        _ => Err("KNOWLEDGE_DENIED: 不支持的知识操作".into()),
    }
}
fn write(
    conn: &Connection,
    project: &str,
    library: &str,
    note: &str,
    expected: &str,
    content: &str,
) -> Result<Value, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    authorize(&tx, project, library, Operation::Write)?;
    super::ai::ensure_reconciled(&tx, project, library, None)?;
    let mut root = super::writable_diagram_root(&tx, library)?;
    let (rel, _) = super::resolve(&tx, &mut root, library, note)?;
    let hash = files::save_markdown(&mut root, &rel, expected, content)?;
    tx.commit()
        .map_err(|e| format!("文件已保存，授权锁释放失败：{e}"))?;
    let saved = super::saved_note(conn, library, &rel, content.into(), Some(note));
    Ok(
        json!({"libraryId":library,"noteId":note,"hash":hash,"saved":true,"indexError":saved.index_error}),
    )
}
fn delete(
    conn: &Connection,
    project: &str,
    library: &str,
    note: &str,
    expected: &str,
    store: &std::path::Path,
) -> Result<Value, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    authorize(&tx, project, library, Operation::Delete)?;
    super::ai::ensure_reconciled(&tx, project, library, None)?;
    let mut root = super::writable_diagram_root(&tx, library)?;
    let (rel, _) = super::resolve(&tx, &mut root, library, note)?;
    let item = files::recycle_checked(store, library, &mut root, &rel, expected)?;
    // 原件已移入回收站；旧快照先保持可读，自动同步会立即重建。
    let index_error = (|| -> Result<(), String> {
        tx.execute(
            "DELETE FROM knowledge_note_index WHERE libraryId=?1 AND noteId=?2",
            params![library, note],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE knowledge_library SET revision=revision+1 WHERE id=?1",
            [library],
        )
        .map_err(|e| e.to_string())?;
        super::fence_source_tx(&tx, library)?;
        tx.commit().map_err(|e| e.to_string())
    })();
    super::auto::schedule(library, "AI 删除知识正文");
    Ok(
        json!({"libraryId":library,"noteId":note,"recycleId":item.id,"deleted":true,"permanent":false,"indexUpdateRequired":false,"indexError":index_error.err()}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        conn: Connection,
        path: std::path::PathBuf,
        note: String,
    }
    impl Fixture {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("nestcraft-bug021-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            let conn = Connection::open_in_memory().unwrap();
            conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT);INSERT INTO project VALUES('p','fixture');CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceRef TEXT,sourceKind TEXT,enabled INTEGER,revision INTEGER);CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 0,updatedAt INTEGER,actor TEXT,PRIMARY KEY(projectId,libraryId));CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId),UNIQUE(libraryId,relativeUri));INSERT INTO project_library_grant VALUES('p','lib',1,4,0,'owner');").unwrap();
            conn.execute(
                "INSERT INTO knowledge_library VALUES('lib','fixture',?1,'managed-directory',1,0)",
                [path.to_str().unwrap()],
            )
            .unwrap();
            std::fs::write(path.join("test.md"), "# 原文\n").unwrap();
            let note = files::file_id("test.md");
            conn.execute(
                "INSERT INTO knowledge_note_index VALUES('lib',?1,'test','test.md','old',0)",
                [&note],
            )
            .unwrap();
            migrate(&conn).unwrap();
            super::super::ai::migrate(&conn).unwrap();
            Self { conn, path, note }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
    #[test]
    fn migration_preserves_read_and_never_grants_write_delete() {
        let f = Fixture::new();
        migrate(&f.conn).unwrap();
        assert_eq!(f.conn.query_row("SELECT readAllowed,writeAllowed,deleteAllowed,revision FROM project_library_grant",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?))).unwrap(),(1,0,0,4));
        assert!(f
            .conn
            .execute("UPDATE project_library_grant SET writeAllowed=2", [])
            .is_err());
    }
    #[test]
    fn independent_permission_matrix_and_revocation() {
        let f = Fixture::new();
        for flags in 0..8 {
            set(
                &f.conn,
                "p",
                "lib",
                flags & 1 != 0,
                Some(flags & 2 != 0),
                Some(flags & 4 != 0),
            )
            .unwrap();
            assert_eq!(
                super::super::authorized(&f.conn, Some("p"))
                    .unwrap()
                    .contains(&"lib".into()),
                flags & 1 != 0
            );
            assert_eq!(
                authorize(&f.conn, "p", "lib", Operation::Write).is_ok(),
                flags & 2 != 0
            );
            assert_eq!(
                authorize(&f.conn, "p", "lib", Operation::Delete).is_ok(),
                flags & 4 != 0
            );
            assert!(authorize(&f.conn, "other", "lib", Operation::Write).is_err());
        }
        set(&f.conn, "p", "lib", false, Some(false), Some(false)).unwrap();
        assert!(authorize(&f.conn, "p", "lib", Operation::Write).is_err());
        set(&f.conn, "p", "lib", true, Some(true), Some(true)).unwrap();
        f.conn
            .execute("UPDATE knowledge_library SET enabled=0", [])
            .unwrap();
        assert!(authorize(&f.conn, "p", "lib", Operation::Delete).is_err());
    }
    #[test]
    fn owner_legacy_read_change_does_not_change_other_permissions() {
        let f = Fixture::new();
        set(&f.conn, "p", "lib", true, Some(true), Some(false)).unwrap();
        set(&f.conn, "p", "lib", false, None, None).unwrap();
        assert!(authorize(&f.conn, "p", "lib", Operation::Write).is_ok());
        assert!(authorize(&f.conn, "p", "lib", Operation::Delete).is_err());
        assert!(set(&f.conn, "missing", "lib", true, Some(true), Some(true)).is_err());
    }
    #[cfg(windows)]
    #[test]
    fn sha256_read_revision_is_accepted_for_cas_and_recycle() {
        use sha2::{Digest, Sha256};
        let f = Fixture::new();
        set(&f.conn, "p", "lib", true, Some(true), Some(true)).unwrap();
        let digest = Sha256::digest("# 原文\n".as_bytes());
        let expected = format!(
            "sha256:{}",
            digest
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
        write(&f.conn, "p", "lib", &f.note, &expected, "").unwrap();
        let digest = Sha256::digest(b"");
        let expected = format!(
            "sha256:{}",
            digest
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
        let store = f.path.join("recycle");
        delete(&f.conn, "p", "lib", &f.note, &expected, &store).unwrap();
        assert!(!f.path.join("test.md").exists());
    }
    #[test]
    fn unauthorized_mutations_do_not_touch_original() {
        let f = Fixture::new();
        let expected = files::hash("# 原文\n".as_bytes());
        assert!(write(&f.conn, "p", "lib", &f.note, &expected, "modified").is_err());
        assert!(delete(
            &f.conn,
            "p",
            "lib",
            &f.note,
            &expected,
            &f.path.join("recycle")
        )
        .is_err());
        assert_eq!(
            std::fs::read_to_string(f.path.join("test.md")).unwrap(),
            "# 原文\n"
        );
    }
    #[test]
    fn legacy_write_and_delete_observe_the_managed_operation_hold() {
        let fixture = Fixture::new();
        set(&fixture.conn, "p", "lib", false, Some(true), Some(true)).unwrap();
        fixture.conn.execute(
            "INSERT INTO kb_ai_operation VALUES('p','lib','req','update','digest','executing',NULL,0,0)",
            [],
        ).unwrap();
        let original = "# 原文\n";
        let revision = files::hash(original.as_bytes());
        let write_error = write(
            &fixture.conn,
            "p",
            "lib",
            &fixture.note,
            &revision,
            "modified",
        )
        .unwrap_err();
        let delete_error = delete(
            &fixture.conn,
            "p",
            "lib",
            &fixture.note,
            &revision,
            &fixture.path.join("recycle"),
        )
        .unwrap_err();
        assert!(write_error.starts_with("OPERATION_UNKNOWN"));
        assert!(delete_error.starts_with("OPERATION_UNKNOWN"));
        assert_eq!(
            std::fs::read_to_string(fixture.path.join("test.md")).unwrap(),
            original
        );
    }
    #[cfg(windows)]
    #[test]
    fn authorized_write_requires_current_hash_and_delete_is_recoverable() {
        let f = Fixture::new();
        set(&f.conn, "p", "lib", false, Some(true), Some(true)).unwrap();
        let expected = files::hash("# 原文\n".as_bytes());
        assert!(write(&f.conn, "p", "lib", &f.note, "wrong", "bad").is_err());
        let result = write(&f.conn, "p", "lib", &f.note, &expected, "# 更新\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(f.path.join("test.md")).unwrap(),
            "# 更新\n"
        );
        let store = f
            .path
            .parent()
            .unwrap()
            .join(format!("nestcraft-bug021-recycle-{}", uuid::Uuid::new_v4()));
        assert!(delete(&f.conn, "p", "lib", &f.note, &expected, &store).is_err());
        let deleted = delete(
            &f.conn,
            "p",
            "lib",
            &f.note,
            result["hash"].as_str().unwrap(),
            &store,
        )
        .unwrap();
        assert!(!f.path.join("test.md").exists());
        let mut root = files::SafeRoot::new(&f.path).unwrap();
        files::recycle_restore(
            &store,
            "lib",
            &mut root,
            deleted["recycleId"].as_str().unwrap(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(f.path.join("test.md")).unwrap(),
            "# 更新\n"
        );
        let _ = std::fs::remove_dir_all(store);
    }
}
