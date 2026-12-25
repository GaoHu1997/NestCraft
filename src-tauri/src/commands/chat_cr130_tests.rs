use super::*;

fn fixture() -> rusqlite::Connection {
    let conn = super::tests::page_conn();
    conn.execute_batch(r#"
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
        INSERT INTO session(id,projectId,createdAt,updatedAt,runner,draft,permissionMode)
        VALUES('s','one',1,1,'platform','保留草稿','platform:readonly');
    "#).unwrap();
    conn
}

fn save(conn: &rusqlite::Connection, key: &str, value: &str) {
    conn.execute(
        "INSERT OR REPLACE INTO setting_default VALUES('global',?1,?2,1)",
        [key, value],
    )
    .unwrap();
}

#[test]
fn cr130_permissions_follow_destination_and_keep_legacy_platform_full_ambiguous() {
    let conn = fixture();
    assert_eq!(
        defaults::default_permission(&conn, "platform", None).unwrap(),
        "platform:limited"
    );
    assert_eq!(
        defaults::default_permission(&conn, "cli", Some("grok")).unwrap(),
        "default"
    );
    save(&conn, "chat.defaultPlatformPermission", "readonly");
    save(&conn, "cli.preferences.codex", r#"{"permission":"auto"}"#);
    save(&conn, "cli.preferences.grok", r#"{"permission":"auto"}"#);
    assert_eq!(
        defaults::default_permission(&conn, "platform", None).unwrap(),
        "platform:readonly"
    );
    assert_eq!(
        defaults::default_permission(&conn, "cli", Some("codex")).unwrap(),
        "auto"
    );
    assert_eq!(
        defaults::default_permission(&conn, "cli", Some("grok")).unwrap(),
        ""
    );
    save(&conn, "chat.defaultPlatformPermission", "plan");
    assert_eq!(
        defaults::default_permission(&conn, "platform", None).unwrap(),
        "platform:invalid"
    );
    assert_eq!(stored_platform_permission(Some("full")).unwrap(), None);
    assert_eq!(
        stored_platform_permission(Some("platform:full")).unwrap(),
        Some("full")
    );
    assert!(stored_platform_permission(Some("platform:invalid")).is_err());
}

#[test]
fn cr130_model_preferences_commit_atomically_and_resolve_stale_effort() {
    let conn = fixture();
    assert!(defaults::last_model(&conn).unwrap().is_none());
    let configure = |effort| {
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some("p".into()),
            Some("fixture-model".into()),
            Some(String::from(effort)),
        )
    };
    assert!(configure("unknown").is_err());
    assert!(defaults::last_model(&conn).unwrap().is_none());
    conn.execute_batch("CREATE TRIGGER reject_cfg BEFORE UPDATE ON session BEGIN SELECT RAISE(ABORT,'injected write failure'); END;").unwrap();
    assert!(configure("medium").is_err());
    assert!(defaults::last_model(&conn).unwrap().is_none());
    conn.execute_batch("DROP TRIGGER reject_cfg;").unwrap();
    assert_eq!(
        configure("medium").unwrap().effort.as_deref(),
        Some("medium")
    );
    let remembered = defaults::last_model(&conn).unwrap().unwrap();
    assert_eq!(remembered.effort.as_deref(), Some("medium"));
    assert_eq!(
        defaults::initialize_model(
            &defaults::candidates(&conn).unwrap(),
            "platform",
            None,
            Some(remembered.clone())
        ),
        Some(remembered.clone())
    );
    conn.execute(r#"UPDATE model SET effortsJson='{"low":"low"}'"#, [])
        .unwrap();
    let resolved = defaults::initialize_model(
        &defaults::candidates(&conn).unwrap(),
        "platform",
        None,
        Some(remembered.clone()),
    )
    .unwrap();
    assert_eq!(resolved.effort.as_deref(), Some("low"));
    assert_eq!(defaults::last_model(&conn).unwrap(), Some(remembered));
}

#[test]
fn cr130_switch_writes_one_snapshot_and_respects_reuse_and_binding() {
    let conn = fixture();
    save(&conn, "cli.preferences.codex", r#"{"permission":"agent"}"#);
    // Match the IPC command's lock scope: both session reads happen under RUNNING.
    let running_guard = RUNNING.lock().unwrap();
    let switched = configure_ordinary_session(
        &conn,
        "s",
        Some("cli".into()),
        Some("codex".into()),
        None,
        None,
        None,
    )
    .unwrap();
    drop(running_guard);
    assert_eq!(switched.permission_mode.as_deref(), Some("agent"));
    assert_eq!(switched.runner, "cli");
    assert_eq!(switched.draft, "保留草稿");
    // CR-200：普通项目新会话不再复用持久化空白草稿；这里仅确认配置更新未破坏原会话。
    let kept: (String, String) = conn
        .query_row("SELECT runner, draft FROM session WHERE id='s'", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(kept, ("cli".into(), "保留草稿".into()));
    save(&conn, "cli.preferences.codex", r#"{"permission":"plan"}"#);
    assert_eq!(
        configure_ordinary_session(
            &conn,
            "s",
            Some("cli".into()),
            Some("codex".into()),
            None,
            None,
            None
        )
        .unwrap()
        .permission_mode
        .as_deref(),
        Some("agent")
    );
    assert!(defaults::last_model(&conn).unwrap().is_none());
    conn.execute(
        "UPDATE session SET nativeConfirmedTurnId='binding' WHERE id='s'",
        [],
    )
    .unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        Some("platform".into()),
        None,
        None,
        None,
        None
    )
    .is_err());
}

#[test]
fn cr141_model_effort_restores_each_model_and_reselect_keeps_current_choice() {
    let conn = fixture();
    conn.execute("INSERT INTO model SELECT 'm2',providerId,'model-b','B',text,vision,imageGen,effortsJson,'low',contextWindow,maxTokens,sortOrder,createdAt FROM model WHERE id='m'", []).unwrap();
    let select = |model: &str, effort: Option<&str>| {
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some("p".into()),
            Some(model.into()),
            effort.map(String::from),
        )
        .unwrap()
    };
    assert_eq!(
        select("fixture-model", Some("high")).effort.as_deref(),
        Some("high")
    );
    assert_eq!(
        select("model-b", Some("low")).effort.as_deref(),
        Some("low")
    );
    assert_eq!(
        select("fixture-model", None).effort.as_deref(),
        Some("high")
    );
    assert_eq!(
        select("fixture-model", None).effort.as_deref(),
        Some("high")
    );
    assert_eq!(select("model-b", None).effort.as_deref(), Some("low"));
    // 此处只证明数据库重读，真实关闭连接后的恢复由下方文件数据库用例验证。
    let choice = defaults::ModelChoice {
        provider_id: "p".into(),
        model_id: "fixture-model".into(),
        effort: None,
    };
    assert_eq!(
        defaults::remembered_model(&conn, &choice)
            .unwrap()
            .unwrap()
            .effort
            .as_deref(),
        Some("high")
    );
}

#[test]
fn cr141_memory_upgrades_legacy_choice_and_isolates_provider_and_route_identity() {
    let conn = fixture();
    save(
        &conn,
        "chat.lastModel",
        r#"{"providerId":"old","modelId":"same","effort":"high"}"#,
    );
    let choice = |provider: &str, model: &str, effort: &str| defaults::ModelChoice {
        provider_id: provider.into(),
        model_id: model.into(),
        effort: Some(effort.into()),
    };
    defaults::remember_model(&conn, &choice("new", "same", "low")).unwrap();
    assert_eq!(
        defaults::remembered_model(&conn, &choice("old", "same", ""))
            .unwrap()
            .unwrap()
            .effort
            .as_deref(),
        Some("high")
    );
    assert_eq!(
        defaults::remembered_model(&conn, &choice("new", "same", ""))
            .unwrap()
            .unwrap()
            .effort
            .as_deref(),
        Some("low")
    );
    defaults::remember_model(
        &conn,
        &choice("__route_groups__", "route-one::openai", "high"),
    )
    .unwrap();
    assert_eq!(
        defaults::remembered_model(
            &conn,
            &choice("__route_groups__", "route-one::anthropic", "")
        )
        .unwrap()
        .unwrap()
        .effort
        .as_deref(),
        Some("high")
    );
    assert!(
        defaults::remembered_model(&conn, &choice("normal", "route-one::anthropic", ""))
            .unwrap()
            .is_none()
    );
    assert!(!defaults::same_model(
        &choice("normal", "m::openai", ""),
        &choice("normal", "m::anthropic", "")
    ));
}

#[test]
fn cr141_stale_effort_uses_valid_default_and_failed_save_rolls_back_all_memory() {
    let conn = fixture();
    configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("medium".into()),
    )
    .unwrap();
    let before: String = conn
        .query_row(
            "SELECT value FROM setting_default WHERE key='chat.modelEfforts.v1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    conn.execute(
        "UPDATE model SET effortsJson='{\"low\":\"low\"}' WHERE id='m'",
        [],
    )
    .unwrap();
    let updated = configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        None,
    )
    .unwrap();
    assert_eq!(updated.effort.as_deref(), Some("low"));
    conn.execute_batch("CREATE TRIGGER reject_cr141 BEFORE UPDATE ON session BEGIN SELECT RAISE(ABORT,'injected session failure'); END;").unwrap();
    let remembered_before: String = conn
        .query_row(
            "SELECT value FROM setting_default WHERE key='chat.modelEfforts.v1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("low".into())
    )
    .is_err());
    let remembered_after: String = conn
        .query_row(
            "SELECT value FROM setting_default WHERE key='chat.modelEfforts.v1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(remembered_before, remembered_after);
    assert!(before.contains("medium"));
}

#[test]
fn cr141_reading_and_permission_only_configuration_do_not_change_memory() {
    let conn = fixture();
    let selected = configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("medium".into()),
    )
    .unwrap();
    let before: Vec<(String, String, i64)> = conn
        .prepare("SELECT key,value,updatedAt FROM setting_default ORDER BY key")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    defaults::last_model(&conn).unwrap();
    defaults::remembered_model(
        &conn,
        &defaults::ModelChoice {
            provider_id: "p".into(),
            model_id: "fixture-model".into(),
            effort: None,
        },
    )
    .unwrap();
    let preserved = configure_ordinary_session(&conn, "s", None, None, None, None, None).unwrap();
    assert_eq!(selected.effort, preserved.effort);
    let after: Vec<(String, String, i64)> = conn
        .prepare("SELECT key,value,updatedAt FROM setting_default ORDER BY key")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(before, after);
}

fn memory_snapshot(conn: &rusqlite::Connection) -> Vec<(String, String, i64)> {
    conn.prepare("SELECT key,value,updatedAt FROM setting_default ORDER BY key")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

fn model_snapshot(
    conn: &rusqlite::Connection,
) -> (Option<String>, Option<String>, Option<String>, i64) {
    conn.query_row(
        "SELECT providerId,modelId,effort,updatedAt FROM session WHERE id='s'",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    )
    .unwrap()
}

#[test]
fn cr141_late_effort_request_cannot_write_a_choice_into_b() {
    let conn = fixture();
    conn.execute("INSERT INTO model SELECT 'm2',providerId,'model-b','B',text,vision,imageGen,effortsJson,'low',contextWindow,maxTokens,sortOrder,createdAt FROM model WHERE id='m'", []).unwrap();
    configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("high".into()),
    )
    .unwrap();
    configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("model-b".into()),
        Some("low".into()),
    )
    .unwrap();
    let memory_before = memory_snapshot(&conn);
    let session_before = model_snapshot(&conn);
    let failed = configure_ordinary_session_with_expected(
        &conn,
        "s",
        None,
        None,
        None,
        None,
        Some("high".into()),
        Some("p"),
        Some("fixture-model"),
    )
    .unwrap_err();
    assert!(failed.contains("模型已变更"));
    assert_eq!(memory_snapshot(&conn), memory_before);
    assert_eq!(model_snapshot(&conn), session_before);
    let current = configure_ordinary_session_with_expected(
        &conn,
        "s",
        None,
        None,
        None,
        None,
        Some("medium".into()),
        Some("p"),
        Some("model-b"),
    )
    .unwrap();
    assert_eq!(current.effort.as_deref(), Some("medium"));
    assert!(configure_ordinary_session_with_expected(
        &conn,
        "s",
        None,
        None,
        None,
        None,
        Some("high".into()),
        Some("p"),
        None,
    )
    .is_err());
}

#[test]
fn cr141_all_invalid_efforts_reject_and_null_or_undeclared_remain_valid() {
    let conn = fixture();
    configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("high".into()),
    )
    .unwrap();
    conn.execute(
        "UPDATE model SET effortsJson='{\"low\":\"\",\"high\":\" \"}' WHERE id='m'",
        [],
    )
    .unwrap();
    let memory_before = memory_snapshot(&conn);
    let session_before = model_snapshot(&conn);
    let error = configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        None,
    )
    .unwrap_err();
    assert!(error.contains("没有合法思考档位"));
    assert_eq!(memory_snapshot(&conn), memory_before);
    assert_eq!(model_snapshot(&conn), session_before);
    let invalid = defaults::candidates(&conn).unwrap().remove(0);
    assert!(defaults::require_usable_efforts(&invalid).is_err());
    conn.execute(
        "UPDATE model SET effortsJson='{\"off\":null}', defaultEffort='off' WHERE id='m'",
        [],
    )
    .unwrap();
    assert_eq!(
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some("p".into()),
            Some("fixture-model".into()),
            None
        )
        .unwrap()
        .effort
        .as_deref(),
        Some("off")
    );
    conn.execute(
        "UPDATE model SET effortsJson='{}', defaultEffort=NULL WHERE id='m'",
        [],
    )
    .unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        None
    )
    .unwrap()
    .effort
    .is_none());
}

#[test]
fn cr141_removed_or_disabled_models_preserve_saved_identity_and_memory() {
    let conn = fixture();
    configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("high".into()),
    )
    .unwrap();
    let memory_before = memory_snapshot(&conn);
    let session_before = model_snapshot(&conn);
    conn.execute("UPDATE provider SET disabled=1 WHERE id='p'", [])
        .unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        None
    )
    .is_err());
    assert_eq!(memory_snapshot(&conn), memory_before);
    assert_eq!(model_snapshot(&conn), session_before);
    conn.execute("UPDATE provider SET disabled=0 WHERE id='p'", [])
        .unwrap();
    conn.execute("DELETE FROM model WHERE id='m'", []).unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        None
    )
    .is_err());
    assert_eq!(memory_snapshot(&conn), memory_before);
    assert_eq!(model_snapshot(&conn), session_before);
}

#[test]
fn cr141_second_preference_write_and_commit_failure_roll_back_everything() {
    let conn = fixture();
    configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("high".into()),
    )
    .unwrap();
    let memory_before = memory_snapshot(&conn);
    let session_before = model_snapshot(&conn);
    conn.execute_batch("CREATE TRIGGER reject_last_model BEFORE INSERT ON setting_default WHEN NEW.key='chat.lastModel' BEGIN SELECT RAISE(ABORT,'injected second preference failure'); END;").unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("low".into())
    )
    .is_err());
    assert_eq!(memory_snapshot(&conn), memory_before);
    assert_eq!(model_snapshot(&conn), session_before);
    conn.execute_batch("DROP TRIGGER reject_last_model; PRAGMA foreign_keys=ON;
        CREATE TABLE cr141_parent(id INTEGER PRIMARY KEY);
        CREATE TABLE cr141_child(parentId INTEGER REFERENCES cr141_parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER reject_commit AFTER UPDATE ON session BEGIN INSERT INTO cr141_child VALUES(999); END;").unwrap();
    assert!(configure_ordinary_session(
        &conn,
        "s",
        None,
        None,
        Some("p".into()),
        Some("fixture-model".into()),
        Some("low".into())
    )
    .is_err());
    assert_eq!(memory_snapshot(&conn), memory_before);
    assert_eq!(model_snapshot(&conn), session_before);
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM cr141_child", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[test]
fn cr141_same_named_providers_and_route_protocols_restore_through_configuration() {
    let conn = fixture();
    conn.execute_batch("INSERT INTO provider SELECT 'p2','same name',protocol,disabled,headersJson,fingerprintJson,apiMode,sortOrder,createdAt FROM provider WHERE id='p';
        INSERT INTO provider_key SELECT 'k2','p2',alias,masked,enabled,protocol,modelsJson,scopeSource,probedAt,createdAt FROM provider_key WHERE id='k';
        INSERT INTO provider_endpoint SELECT 'ep2','p2',protocol,baseUrl,enabled,createdAt FROM provider_endpoint WHERE id='ep';
        INSERT INTO provider_endpoint VALUES('ep-anth','p','anthropic','http://127.0.0.1:1',1,0);
        INSERT INTO model SELECT 'm2','p2',modelId,displayName,text,vision,imageGen,effortsJson,defaultEffort,contextWindow,maxTokens,sortOrder,createdAt FROM model WHERE id='m';").unwrap();
    let choose = |provider: &str, model: &str, effort: Option<&str>| {
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some(provider.into()),
            Some(model.into()),
            effort.map(String::from),
        )
        .unwrap()
    };
    choose("p", "fixture-model", Some("high"));
    choose("p2", "fixture-model", Some("low"));
    assert_eq!(
        choose("p", "fixture-model", None).effort.as_deref(),
        Some("high")
    );
    assert_eq!(
        choose("p2", "fixture-model", None).effort.as_deref(),
        Some("low")
    );
    save(
        &conn,
        "model.routing.v1",
        r#"{"version":1,"groups":[{"id":"route-fixture","name":"Fixture route","enabled":true,"strategy":"order","members":[{"providerId":"p","modelId":"fixture-model"}]}]}"#,
    );
    choose("__route_groups__", "route-fixture::openai", Some("high"));
    choose("p2", "fixture-model", None);
    assert_eq!(
        choose("__route_groups__", "route-fixture::anthropic", None)
            .effort
            .as_deref(),
        Some("high")
    );
    assert_eq!(
        configure_ordinary_session_with_expected(
            &conn,
            "s",
            None,
            None,
            None,
            None,
            Some("medium".into()),
            Some("__route_groups__"),
            Some("route-fixture::openai"),
        )
        .unwrap()
        .effort
        .as_deref(),
        Some("medium")
    );
}

#[test]
fn cr141_file_database_reopen_and_new_project_restore_independent_memories() {
    let root = std::env::temp_dir().join(format!("cr141-model-memory-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let database = root.join("fixture.db");
    {
        let conn = fixture();
        conn.execute("INSERT INTO model SELECT 'm2',providerId,'model-b','B',text,vision,imageGen,effortsJson,'low',contextWindow,maxTokens,sortOrder,createdAt FROM model WHERE id='m'", []).unwrap();
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some("p".into()),
            Some("fixture-model".into()),
            Some("high".into()),
        )
        .unwrap();
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some("p".into()),
            Some("model-b".into()),
            Some("low".into()),
        )
        .unwrap();
        conn.execute("VACUUM INTO ?1", [database.to_string_lossy().as_ref()])
            .unwrap();
    }
    {
        let conn = rusqlite::Connection::open(&database).unwrap();
        let selected = defaults::initialize_model(
            &defaults::candidates(&conn).unwrap(),
            "platform",
            None,
            defaults::last_model(&conn).unwrap(),
        )
        .unwrap();
        assert_eq!(
            (selected.model_id.as_str(), selected.effort.as_deref()),
            ("model-b", Some("low"))
        );
        conn.execute("INSERT INTO session(id,projectId,createdAt,updatedAt,runner,permissionMode) VALUES('new-project','two',1,1,'platform','platform:readonly')", []).unwrap();
        let restored = configure_ordinary_session(
            &conn,
            "new-project",
            None,
            None,
            Some("p".into()),
            Some("fixture-model".into()),
            None,
        )
        .unwrap();
        assert_eq!(restored.effort.as_deref(), Some("high"));
        assert_eq!(
            configure_ordinary_session(
                &conn,
                "s",
                None,
                None,
                Some("p".into()),
                Some("model-b".into()),
                None
            )
            .unwrap()
            .effort
            .as_deref(),
            Some("low")
        );
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn cr141_automatic_default_does_not_become_a_permanent_explicit_memory() {
    let conn = fixture();
    conn.execute("INSERT INTO model SELECT 'm2',providerId,'model-b','B',text,vision,imageGen,effortsJson,'low',contextWindow,maxTokens,sortOrder,createdAt FROM model WHERE id='m'", []).unwrap();
    let choose = |name: &str, effort: Option<&str>| {
        configure_ordinary_session(
            &conn,
            "s",
            None,
            None,
            Some("p".into()),
            Some(name.into()),
            effort.map(String::from),
        )
        .unwrap()
    };
    assert_eq!(choose("fixture-model", None).effort.as_deref(), Some("low"));
    let choice = defaults::ModelChoice {
        provider_id: "p".into(),
        model_id: "fixture-model".into(),
        effort: None,
    };
    assert!(defaults::remembered_model(&conn, &choice)
        .unwrap()
        .is_none());
    assert!(defaults::last_model(&conn)
        .unwrap()
        .unwrap()
        .effort
        .is_none());
    conn.execute("UPDATE model SET defaultEffort='medium' WHERE id='m'", [])
        .unwrap();
    let next = defaults::initialize_model(
        &defaults::candidates(&conn).unwrap(),
        "platform",
        None,
        defaults::last_model(&conn).unwrap(),
    )
    .unwrap();
    assert_eq!(next.effort.as_deref(), Some("medium"));
    choose("model-b", None);
    assert_eq!(
        choose("fixture-model", None).effort.as_deref(),
        Some("medium")
    );
    choose("fixture-model", Some("high"));
    conn.execute("UPDATE model SET defaultEffort='low' WHERE id='m'", [])
        .unwrap();
    choose("model-b", None);
    assert_eq!(
        choose("fixture-model", None).effort.as_deref(),
        Some("high")
    );
}
