//! CR-196：会话归档 / 恢复 / 归档列表的后端单元测试。
//! 使用内存 SQLite，不访问真实用户数据库。

use super::*;

fn archive_conn(with_archive_table: bool) -> rusqlite::Connection {
    let c = rusqlite::Connection::open_in_memory().unwrap();
    c.execute_batch(
        "CREATE TABLE session (
            id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
            title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
            modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '', unread TEXT,
            createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
            featureId TEXT, featureTitle TEXT, featureSourceHash TEXT,
            sessionRole TEXT NOT NULL DEFAULT 'ordinary',
            nativeThreadRef TEXT, nativeBindingRevision INTEGER NOT NULL DEFAULT 0,
            nativeConfirmedTurnId TEXT,
            pinnedAt INTEGER NOT NULL DEFAULT 0,
            runner TEXT NOT NULL DEFAULT 'cli',
            permissionMode TEXT
         );
         CREATE TABLE message (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, metaJson TEXT, refsJson TEXT, gitContextJson TEXT, createdAt INTEGER NOT NULL);
         CREATE TABLE execution_session_turn (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, outcome TEXT, reasonCode TEXT, createdAt INTEGER NOT NULL);",
    )
    .unwrap();
    super::super::platform_context::migrate(&c).unwrap();
    if with_archive_table {
        super::ensure_session_archive_table(&c).unwrap();
    }
    c
}

fn seed_session(c: &rusqlite::Connection, id: &str, project: &str, title: &str, updated: i64) {
    c.execute(
        "INSERT INTO session (id, projectId, title, createdAt, updatedAt) VALUES (?1,?2,?3,?4,?4)",
        rusqlite::params![id, project, title, updated],
    )
    .unwrap();
    c.execute(
        "INSERT INTO message (id, sessionId, role, content, createdAt) VALUES (?1, ?2, 'user', 'hi', ?3)",
        rusqlite::params![format!("m-{id}"), id, updated],
    )
    .unwrap();
}

fn page_ids(c: &rusqlite::Connection, project: &str, keyword: Option<&str>) -> Vec<String> {
    sessions_page_query(c, Some(project), None, keyword, None, Some(50))
        .unwrap()
        .items
        .into_iter()
        .map(|s| s.id)
        .collect()
}

#[test]
fn archive_hides_session_from_history_and_restore_returns_it() {
    let conn = archive_conn(true);
    seed_session(&conn, "s1", "p1", "旧会话", 10);
    seed_session(&conn, "s2", "p1", "归档目标 日志排查", 20);
    seed_session(&conn, "s3", "p1", "新会话", 30);
    seed_session(&conn, "other", "p2", "另一项目", 40);

    archive_session_on(&conn, "s2", 1_000).unwrap();
    assert_eq!(page_ids(&conn, "p1", None), vec!["s3", "s1"]);
    assert_eq!(
        page_ids(&conn, "p1", Some("归档目标")),
        Vec::<String>::new()
    );
    // 归档不删除消息、不改会话本体时间。
    let (updated, messages): (i64, i64) = conn
        .query_row(
            "SELECT (SELECT updatedAt FROM session WHERE id='s2'), (SELECT COUNT(*) FROM message WHERE sessionId='s2')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!((updated, messages), (20, 1));
    assert_eq!(page_ids(&conn, "p2", None), vec!["other"]);

    let archived = archived_sessions_query(&conn).unwrap();
    assert_eq!(archived.len(), 1);
    assert_eq!(archived[0].session.id, "s2");
    assert_eq!(archived[0].session.title, "归档目标 日志排查");
    assert_eq!(archived[0].archived_at, 1_000);
    assert_eq!(archived[0].session.message_count, 1);

    restore_session_on(&conn, "s2").unwrap();
    assert_eq!(page_ids(&conn, "p1", None), vec!["s3", "s2", "s1"]);
    assert!(archived_sessions_query(&conn).unwrap().is_empty());
}

#[test]
fn archived_list_orders_by_archived_time_and_ignores_legacy_fixtures_without_table() {
    let conn = archive_conn(false);
    seed_session(&conn, "a", "p1", "A", 10);
    seed_session(&conn, "b", "p1", "B", 20);
    // 旧夹具未建归档表：历史查询行为不变，归档列表为空，恢复为幂等空操作。
    assert_eq!(page_ids(&conn, "p1", None), vec!["b", "a"]);
    assert!(archived_sessions_query(&conn).unwrap().is_empty());
    restore_session_on(&conn, "a").unwrap();

    archive_session_on(&conn, "a", 500).unwrap();
    archive_session_on(&conn, "b", 900).unwrap();
    let archived = archived_sessions_query(&conn).unwrap();
    assert_eq!(
        archived
            .iter()
            .map(|s| s.session.id.as_str())
            .collect::<Vec<_>>(),
        vec!["b", "a"]
    );
    assert_eq!(archived[0].archived_at, 900);
    assert!(page_ids(&conn, "p1", None).is_empty());

    // 重复归档更新归档时刻仍只保留一条；恢复幂等。
    archive_session_on(&conn, "b", 950).unwrap();
    assert_eq!(archived_sessions_query(&conn).unwrap().len(), 2);
    assert_eq!(archived_sessions_query(&conn).unwrap()[0].archived_at, 950);
    restore_session_on(&conn, "b").unwrap();
    restore_session_on(&conn, "b").unwrap();
    assert_eq!(page_ids(&conn, "p1", None), vec!["b"]);
}

#[test]
fn archive_table_creation_is_idempotent() {
    let conn = archive_conn(false);
    ensure_session_archive_table(&conn).unwrap();
    ensure_session_archive_table(&conn).unwrap();
    assert!(has_session_archive_table(&conn).unwrap());
}

#[test]
fn archived_project_summary_counts_by_project_and_title_keyword() {
    use std::collections::BTreeMap;
    let conn = archive_conn(true);
    seed_session(&conn, "a1", "p1", "讨论会员积分", 10);
    seed_session(&conn, "a2", "p1", "排查旧版日志轮转", 20);
    seed_session(&conn, "b1", "p2", "统一周报口径", 30);
    seed_session(&conn, "c1", "p2", "旧日志归档", 40);
    conn.execute(
        "INSERT INTO session (id, projectId, title, createdAt, updatedAt) VALUES ('u1', NULL, '未归属会话日志', 50, 50)",
        [],
    )
    .unwrap();
    archive_session_on(&conn, "a1", 100).unwrap();
    archive_session_on(&conn, "a2", 300).unwrap();
    archive_session_on(&conn, "b1", 200).unwrap();
    archive_session_on(&conn, "c1", 250).unwrap();
    archive_session_on(&conn, "u1", 400).unwrap();

    let all: BTreeMap<Option<String>, i64> = archived_project_counts_query(&conn, None)
        .unwrap()
        .into_iter()
        .map(|c| (c.project_id, c.count))
        .collect();
    assert_eq!(all.get(&Some("p1".to_string())), Some(&2));
    assert_eq!(all.get(&Some("p2".to_string())), Some(&2));
    assert_eq!(all.get(&None), Some(&1));
    assert_eq!(all.len(), 3);

    let filtered: BTreeMap<Option<String>, i64> =
        archived_project_counts_query(&conn, Some(" 日志 "))
            .unwrap()
            .into_iter()
            .map(|c| (c.project_id, c.count))
            .collect();
    assert_eq!(filtered.get(&Some("p1".to_string())), Some(&1));
    assert_eq!(filtered.get(&Some("p2".to_string())), Some(&1));
    assert_eq!(filtered.get(&None), Some(&1));
    assert_eq!(filtered.len(), 3);

    // LIKE 通配符按字面匹配：% 不匹配所有标题。
    assert!(archived_project_counts_query(&conn, Some("%"))
        .unwrap()
        .is_empty());
    // 旧夹具未建归档表：汇总为空。
    assert!(archived_project_counts_query(&archive_conn(false), None)
        .unwrap()
        .is_empty());
}

#[test]
fn archived_sessions_page_filters_paginates_and_reports_has_more() {
    let conn = archive_conn(true);
    seed_session(&conn, "a1", "p1", "讨论会员积分", 10);
    seed_session(&conn, "a2", "p1", "排查旧版日志轮转", 20);
    seed_session(&conn, "b1", "p2", "统一周报口径", 30);
    seed_session(&conn, "c1", "p2", "旧日志归档", 40);
    conn.execute(
        "INSERT INTO session (id, projectId, title, createdAt, updatedAt) VALUES ('u1', NULL, '未归属会话日志', 50, 50)",
        [],
    )
    .unwrap();
    archive_session_on(&conn, "a1", 100).unwrap();
    archive_session_on(&conn, "a2", 300).unwrap();
    archive_session_on(&conn, "b1", 200).unwrap();
    archive_session_on(&conn, "c1", 250).unwrap();
    archive_session_on(&conn, "u1", 400).unwrap();

    let ids = |page: ArchivedSessionPage| -> Vec<String> {
        page.items.into_iter().map(|a| a.session.id).collect()
    };
    let all = archived_sessions_page_query(&conn, None, false, None, None, None).unwrap();
    assert_eq!(all.total, 5);
    assert!(!all.has_more);
    assert_eq!(
        all.items.iter().map(|a| a.archived_at).collect::<Vec<_>>(),
        vec![400, 300, 250, 200, 100]
    );

    let first =
        archived_sessions_page_query(&conn, Some("p1"), false, None, Some(0), Some(1)).unwrap();
    assert_eq!(first.total, 2);
    assert!(first.has_more);
    assert_eq!(ids(first), vec!["a2"]);
    let second =
        archived_sessions_page_query(&conn, Some("p1"), false, None, Some(1), Some(1)).unwrap();
    assert_eq!(second.total, 2);
    assert!(!second.has_more);
    assert_eq!(ids(second), vec!["a1"]);

    let unassigned = archived_sessions_page_query(&conn, None, true, None, None, None).unwrap();
    assert_eq!(unassigned.total, 1);
    assert_eq!(ids(unassigned), vec!["u1"]);

    let keyword =
        archived_sessions_page_query(&conn, None, false, Some(" 日志 "), None, None).unwrap();
    assert_eq!(keyword.total, 3);
    assert_eq!(
        keyword
            .items
            .iter()
            .map(|a| a.session.id.clone())
            .collect::<Vec<_>>(),
        vec!["u1", "a2", "c1"]
    );

    let beyond =
        archived_sessions_page_query(&conn, Some("p2"), false, None, Some(5), Some(20)).unwrap();
    assert_eq!(beyond.total, 2);
    assert!(!beyond.has_more);
    assert!(beyond.items.is_empty());

    let legacy =
        archived_sessions_page_query(&archive_conn(false), None, false, None, None, None).unwrap();
    assert_eq!(legacy.total, 0);
    assert!(!legacy.has_more);
    assert!(legacy.items.is_empty());
}
