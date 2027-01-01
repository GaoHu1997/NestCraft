//! CR-200：项目新会话草稿存储、首条消息提升与旧空白会话备份迁移测试。
//! 仅内存 SQLite / 临时目录夹具，不访问真实用户数据库。

use super::cr200::{self, NewSessionDraft, PromoteDraftOptions};
use super::*;

fn fixture() -> rusqlite::Connection {
    let conn = super::tests::page_conn();
    conn.execute_batch(
        r#"
        CREATE TABLE setting_default(scope TEXT, key TEXT, value TEXT, updatedAt INTEGER, PRIMARY KEY(scope,key));
        CREATE TABLE cli_sdk(id TEXT, enabled INTEGER, installState TEXT);
        INSERT INTO cli_sdk VALUES('codex',1,'installed'),('claude',1,'installed'),('grok',1,'installed');
        CREATE TABLE provider(id TEXT, name TEXT, protocol TEXT, disabled INTEGER, headersJson TEXT, fingerprintJson TEXT, apiMode TEXT, sortOrder INTEGER, createdAt INTEGER);
        CREATE TABLE provider_key(id TEXT, providerId TEXT, alias TEXT, masked TEXT, enabled INTEGER, protocol TEXT, modelsJson TEXT, scopeSource TEXT, probedAt INTEGER, createdAt INTEGER);
        CREATE TABLE provider_endpoint(id TEXT, providerId TEXT, protocol TEXT, baseUrl TEXT, enabled INTEGER, createdAt INTEGER);
        CREATE TABLE model(id TEXT, providerId TEXT, modelId TEXT, displayName TEXT, text INTEGER, vision INTEGER, imageGen INTEGER, effortsJson TEXT, defaultEffort TEXT, contextWindow INTEGER, maxTokens INTEGER, sortOrder INTEGER, createdAt INTEGER);
        INSERT INTO provider VALUES('p','fixture','openai',0,NULL,NULL,'Chat',0,0);
        INSERT INTO provider_key VALUES('k','p','fixture','fixture',1,'',NULL,NULL,NULL,0);
        INSERT INTO provider_endpoint VALUES('ep','p','openai','http://127.0.0.1:1',1,0);
        INSERT INTO model VALUES('m','p','fixture-model','Fixture model',1,0,0,'{"low":"low","medium":"medium","high":"high"}','low',NULL,NULL,0,0);
        "#
    ).unwrap();
    conn
}

fn draft(text: &str) -> NewSessionDraft {
    NewSessionDraft {
        text: text.into(),
        refs: vec![serde_json::json!({"kind":"file","objectId":"README.md","display":"README.md"})],
        atts: vec![serde_json::json!({"name":"截图.png","mime":"image/png"})],
        runner: Some("platform".into()),
        provider_id: Some("p".into()),
        model_id: Some("fixture-model".into()),
        effort: Some("medium".into()),
        permission_id: Some("limited".into()),
        revision: 0,
        ..Default::default()
    }
}

fn session_count(conn: &rusqlite::Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM session", [], |row| row.get(0))
        .unwrap()
}

fn seed_old(
    conn: &rusqlite::Connection,
    id: &str,
    project: Option<&str>,
    title: &str,
    draft_text: &str,
    updated: i64,
) {
    conn.execute(
        "INSERT INTO session(id,projectId,title,draft,createdAt,updatedAt,runner,permissionMode) VALUES(?1,?2,?3,?4,?5,?5,'platform','platform:limited')",
        rusqlite::params![id, project, title, draft_text, updated],
    )
    .unwrap();
}

#[test]
fn cr200_draft_roundtrip_revision_cas_and_blank_clear() {
    let conn = fixture();
    let saved = cr200::save_project_draft(&conn, "p1", draft("未发送正文"), None)
        .unwrap()
        .unwrap();
    assert!(saved.revision > 0);
    let loaded = cr200::read_project_draft(&conn, "p1").unwrap().unwrap();
    assert_eq!(loaded.text, "未发送正文");
    assert_eq!(loaded.refs.len(), 1);
    assert_eq!(loaded.atts[0]["name"], "截图.png");
    assert_eq!(loaded.runner.as_deref(), Some("platform"));
    assert_eq!(loaded.model_id.as_deref(), Some("fixture-model"));
    assert_eq!(loaded.permission_id.as_deref(), Some("limited"));
    // 错误的 CAS 版本被拒绝，不覆盖草稿。
    let mut stale = loaded.clone();
    stale.text = "旧窗口写入".into();
    assert!(cr200::save_project_draft(&conn, "p1", stale, Some(loaded.revision - 1)).is_err());
    assert_eq!(
        cr200::read_project_draft(&conn, "p1")
            .unwrap()
            .unwrap()
            .text,
        "未发送正文"
    );
    // 正确版本可更新。
    let mut next = loaded.clone();
    next.text = "更新后的正文".into();
    let updated = cr200::save_project_draft(&conn, "p1", next, Some(loaded.revision))
        .unwrap()
        .unwrap();
    assert!(updated.revision > loaded.revision);
    // 空白内容即删除项目草稿行；读取为空。
    let cleared = cr200::save_project_draft(
        &conn,
        "p1",
        NewSessionDraft {
            text: "   ".into(),
            ..Default::default()
        },
        Some(updated.revision),
    )
    .unwrap();
    assert!(cleared.is_none());
    assert!(cr200::read_project_draft(&conn, "p1").unwrap().is_none());
    let row_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM setting_default WHERE scope='project-draft:p1' AND key='chat.newSession.v1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(row_count, 0);
    // 项目之间严格隔离。
    assert!(cr200::read_project_draft(&conn, "p2").unwrap().is_none());
}

#[test]
fn cr200_corrupt_draft_is_reported_not_silently_overwritten() {
    let conn = fixture();
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('project-draft:p1','chat.newSession.v1','{broken',1)",
        [],
    )
    .unwrap();
    assert!(cr200::read_project_draft(&conn, "p1").is_err());
    let stored: String = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='project-draft:p1' AND key='chat.newSession.v1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, "{broken");
}

#[test]
fn cr200_promote_creates_one_session_consumes_draft_and_uses_saved_config() {
    let conn = fixture();
    let saved = cr200::save_project_draft(&conn, "p1", draft("发送首条消息"), None)
        .unwrap()
        .unwrap();
    let id = cr200::promote_project_draft(
        &conn,
        PromoteDraftOptions {
            project_id: "p1",
            expected_revision: Some(saved.revision),
            runner: Some("platform"),
            cli_id: None,
            provider_id: Some("p"),
            model_id: Some("fixture-model"),
            effort: Some("medium"),
            permission_id: Some("limited"),
        },
    )
    .unwrap();
    let session: (String, Option<String>, String, Option<String>, Option<String>, Option<String>, Option<String>, String) = conn
        .query_row(
            "SELECT title,projectId,draft,providerId,modelId,effort,runner,permissionMode FROM session WHERE id=?1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?)),
        )
        .unwrap();
    assert_eq!(
        session,
        (
            "新会话".into(),
            Some("p1".into()),
            String::new(),
            Some("p".into()),
            Some("fixture-model".into()),
            Some("medium".into()),
            Some("platform".into()),
            "platform:limited".into()
        )
    );
    assert_eq!(session_count(&conn), 1);
    assert!(cr200::read_project_draft(&conn, "p1").unwrap().is_none());
    // 第二次提升（同 revision）失败且不再创建会话。
    assert!(cr200::promote_project_draft(
        &conn,
        PromoteDraftOptions {
            project_id: "p1",
            expected_revision: Some(saved.revision),
            ..Default::default()
        },
    )
    .is_err());
    assert_eq!(session_count(&conn), 1);
}

#[test]
fn cr200_promote_cli_draft_keeps_cli_and_permission() {
    let conn = fixture();
    let mut cli_draft = draft("CLI 草稿");
    cli_draft.runner = Some("cli".into());
    cli_draft.cli_id = Some("codex".into());
    cli_draft.permission_id = Some("plan".into());
    cli_draft.effort = None;
    let saved = cr200::save_project_draft(&conn, "p1", cli_draft, None)
        .unwrap()
        .unwrap();
    let id = cr200::promote_project_draft(
        &conn,
        PromoteDraftOptions {
            project_id: "p1",
            expected_revision: Some(saved.revision),
            runner: Some("cli"),
            cli_id: Some("codex"),
            provider_id: Some("p"),
            model_id: Some("fixture-model"),
            effort: None,
            permission_id: Some("plan"),
        },
    )
    .unwrap();
    let (runner, cli, permission): (String, Option<String>, String) = conn
        .query_row(
            "SELECT runner,cliId,permissionMode FROM session WHERE id=?1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(runner, "cli");
    assert_eq!(cli.as_deref(), Some("codex"));
    assert_eq!(permission, "plan");
}

#[test]
fn cr200_promote_conflict_leaves_draft_and_creates_no_session() {
    let conn = fixture();
    let saved = cr200::save_project_draft(&conn, "p1", draft("并发草稿"), None)
        .unwrap()
        .unwrap();
    let error = cr200::promote_project_draft(
        &conn,
        PromoteDraftOptions {
            project_id: "p1",
            expected_revision: Some(saved.revision - 1),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert!(error.contains("new_draft_conflict"), "{error}");
    assert_eq!(session_count(&conn), 0);
    assert_eq!(
        cr200::read_project_draft(&conn, "p1")
            .unwrap()
            .unwrap()
            .text,
        "并发草稿"
    );
}

#[test]
fn cr200_promote_two_concurrent_revisions_only_one_wins() {
    let file = std::env::temp_dir().join(format!("cr200-{}.db", uuid::Uuid::new_v4()));
    {
        let source = fixture();
        cr200::save_project_draft(&source, "p1", draft("并发提升"), None)
            .unwrap()
            .unwrap();
        source
            .execute("VACUUM INTO ?1", [file.to_string_lossy().as_ref()])
            .unwrap();
    }
    // 读取当前 revision 后，两个连接都尝试提升同一版本；只允许一个成功。
    let revision: i64 = {
        let c = rusqlite::Connection::open(&file).unwrap();
        cr200::read_project_draft(&c, "p1")
            .unwrap()
            .unwrap()
            .revision
    };
    let workers: Vec<_> = (0..4)
        .map(|_| {
            let path = file.clone();
            std::thread::spawn(move || {
                let c = rusqlite::Connection::open(path).unwrap();
                c.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
                cr200::promote_project_draft(
                    &c,
                    PromoteDraftOptions {
                        project_id: "p1",
                        expected_revision: Some(revision),
                        runner: Some("platform"),
                        provider_id: Some("p"),
                        model_id: Some("fixture-model"),
                        ..Default::default()
                    },
                )
                .is_ok()
            })
        })
        .collect();
    let wins = workers
        .into_iter()
        .map(|w| w.join().unwrap())
        .filter(|ok| *ok)
        .count();
    assert_eq!(wins, 1);
    let c = rusqlite::Connection::open(&file).unwrap();
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM session", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(cr200::read_project_draft(&c, "p1").unwrap().is_none());
    drop(c);
    let _ = std::fs::remove_file(file);
}

#[test]
fn cr200_migration_cleans_blank_migrates_latest_draft_backs_up_and_is_idempotent() {
    let conn = fixture();
    let dir = std::env::temp_dir().join(format!("cr200-mig-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    // 待清理：空白旧会话 + 两个带草稿旧会话（最新 d-new 迁移为项目草稿）。
    seed_old(&conn, "b1", Some("p1"), "新会话", "", 10);
    seed_old(&conn, "b2", Some("p1"), "待生成任务标题", "   ", 11);
    seed_old(&conn, "d-old", Some("p1"), "新会话", "较旧草稿", 5);
    seed_old(&conn, "d-new", Some("p1"), "新会话", "最新旧草稿", 20);
    // 保留：有消息、执行身份、自定义标题、置顶、服务端、其它项目空白。
    seed_old(&conn, "keep-msg", Some("p1"), "新会话", "", 30);
    conn.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES('m1','keep-msg','user','hi',30)", []).unwrap();
    seed_old(&conn, "keep-exec", Some("p1"), "执行 FEAT-001", "", 31);
    conn.execute(
        "UPDATE session SET sessionRole='executor',featureId='FEAT-001' WHERE id='keep-exec'",
        [],
    )
    .unwrap();
    seed_old(&conn, "keep-title", Some("p1"), "用户命名空会话", "", 32);
    seed_old(&conn, "keep-pin", Some("p1"), "新会话", "", 33);
    conn.execute("UPDATE session SET pinnedAt=99 WHERE id='keep-pin'", [])
        .unwrap();
    seed_old(&conn, "keep-server", Some("p1"), "新会话", "", 34);
    conn.execute(
        "UPDATE session SET serverId='host1' WHERE id='keep-server'",
        [],
    )
    .unwrap();
    seed_old(&conn, "p2-blank", Some("p2"), "新会话", "", 40);

    let (removed_blank, migrated_draft, skipped, backup) =
        cr200::migrate_cr200(&conn, &dir).unwrap();
    assert_eq!((removed_blank, migrated_draft, skipped), (3, 1, 0));
    let backup = backup.unwrap();
    assert!(backup.exists());
    let backup_json: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&backup).unwrap()).unwrap();
    assert_eq!(backup_json["sessions"].as_array().unwrap().len(), 5);
    // 清理后保留的会话完整，旧空白/旧草稿行被移除。
    let ids: Vec<String> = conn
        .prepare("SELECT id FROM session ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|item| item.unwrap())
        .collect();
    assert_eq!(
        ids,
        vec![
            "keep-exec",
            "keep-msg",
            "keep-pin",
            "keep-server",
            "keep-title"
        ]
    );
    // p1 最新带草稿旧会话迁移为项目草稿；p2 无草稿；内容可恢复。
    let p1_draft = cr200::read_project_draft(&conn, "p1").unwrap().unwrap();
    assert_eq!(p1_draft.text, "最新旧草稿");
    assert_eq!(p1_draft.runner.as_deref(), Some("platform"));
    assert_eq!(p1_draft.permission_id.as_deref(), Some("platform:limited"));
    assert!(cr200::read_project_draft(&conn, "p2").unwrap().is_none());
    // 幂等：第二次运行不重复备份/删除。
    let again = cr200::migrate_cr200(&conn, &dir).unwrap();
    assert_eq!((again.0, again.1, again.2), (0, 0, 0));
    // 可按备份恢复（保持迁移标记，避免恢复后被再次清理）；重复恢复冲突且不覆盖现有数据。
    let restored = cr200::restore_cr200_backup(&conn, &backup).unwrap();
    assert_eq!(restored, 5);
    assert_eq!(session_count(&conn), 10);
    assert!(cr200::restore_cr200_backup(&conn, &backup).is_err());
    assert_eq!(session_count(&conn), 10);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cr200_migration_backup_failure_keeps_data_and_does_not_mark_done() {
    let conn = fixture();
    seed_old(&conn, "blank", Some("p1"), "新会话", "", 10);
    // 将数据目录指向普通文件，backups 目录无法创建 -> 备份失败。
    let file = std::env::temp_dir().join(format!("cr200-not-dir-{}", uuid::Uuid::new_v4()));
    std::fs::write(&file, b"x").unwrap();
    let error = cr200::migrate_cr200(&conn, &file).unwrap_err();
    assert!(error.contains("备份") || error.contains("目录"), "{error}");
    assert_eq!(session_count(&conn), 1);
    assert!(!cr200::migration_done(&conn).unwrap());
    let _ = std::fs::remove_file(file);
}

#[test]
fn cr200_migration_skips_when_already_marked_done() {
    let conn = fixture();
    seed_old(&conn, "blank", Some("p1"), "新会话", "", 10);
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','migration.cr200.v2','{\"done\":true}',1)",
        [],
    )
    .unwrap();
    let result = cr200::migrate_cr200(&conn, &std::env::temp_dir()).unwrap();
    assert_eq!((result.0, result.1), (0, 0));
    assert_eq!(session_count(&conn), 1);
}

#[test]
fn cr209_v2_migration_cleans_residual_blank_sessions_after_v1_done() {
    let conn = fixture();
    let dir = std::env::temp_dir().join(format!("cr209-mig-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    // 旧版 CR-200 迁移已完成，但默认项目/办公项目上的旧路径后又产生空白「新会话」。
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global','migration.cr200.v1','{\"done\":true}',1)",
        [],
    )
    .unwrap();
    seed_old(&conn, "default-blank", Some("default"), "新会话", "", 10);
    seed_old(&conn, "work-blank", Some("proj-work"), "新会话", "", 11);
    seed_old(&conn, "keep-msg", Some("default"), "新会话", "", 12);
    conn.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES('m-keep','keep-msg','user','hi',12)", []).unwrap();

    let (removed_blank, migrated_draft, skipped, backup) =
        cr200::migrate_cr200(&conn, &dir).unwrap();
    assert_eq!((removed_blank, migrated_draft, skipped), (2, 0, 0));
    let backup = backup.unwrap();
    assert!(backup.exists());
    assert!(cr200::migration_done(&conn).unwrap());
    let ids: Vec<String> = conn
        .prepare("SELECT id FROM session ORDER BY id")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|item| item.unwrap())
        .collect();
    assert_eq!(ids, vec!["keep-msg"]);
    // 已有 v2 标记后再次启动跳过，不重复备份/清理。
    let again = cr200::migrate_cr200(&conn, &dir).unwrap();
    assert_eq!((again.0, again.1, again.2), (0, 0, 0));
    assert_eq!(session_count(&conn), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cr200_legacy_blank_session_is_not_reused_by_create() {
    let conn = fixture();
    seed_old(&conn, "legacy-blank", Some("p1"), "新会话", "", 10);
    let id = create_or_reuse_session(
        &conn,
        SessionCreateOptions {
            project_id: Some("p1"),
            runner: Some("platform"),
            provider_id: Some("p"),
            model_id: Some("fixture-model"),
            ..Default::default()
        },
    )
    .unwrap();
    assert_ne!(id, "legacy-blank");
    assert_eq!(session_count(&conn), 2);
}
