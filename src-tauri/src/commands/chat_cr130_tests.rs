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
        INSERT INTO model VALUES('m','p','fixture-model','Fixture model',1,0,0,'{"low":"low","medium":"medium"}','low',NULL,NULL,0,0);
        INSERT INTO session(id,projectId,createdAt,updatedAt,runner,draft,permissionMode)
        VALUES('s','one',1,1,'platform','保留草稿','platform:readonly');
    "#).unwrap();
    conn
}

fn save(conn: &rusqlite::Connection, key: &str, value: &str) {
    conn.execute("INSERT OR REPLACE INTO setting_default VALUES('global',?1,?2,1)", [key, value]).unwrap();
}

#[test]
fn cr130_permissions_follow_destination_and_keep_legacy_platform_full_ambiguous() {
    let conn = fixture();
    assert_eq!(defaults::default_permission(&conn, "platform", None).unwrap(), "platform:limited");
    assert_eq!(defaults::default_permission(&conn, "cli", Some("grok")).unwrap(), "default");
    save(&conn, "chat.defaultPlatformPermission", "readonly");
    save(&conn, "cli.preferences.codex", r#"{"permission":"auto"}"#);
    save(&conn, "cli.preferences.grok", r#"{"permission":"auto"}"#);
    assert_eq!(defaults::default_permission(&conn, "platform", None).unwrap(), "platform:readonly");
    assert_eq!(defaults::default_permission(&conn, "cli", Some("codex")).unwrap(), "auto");
    assert_eq!(defaults::default_permission(&conn, "cli", Some("grok")).unwrap(), "");
    save(&conn, "chat.defaultPlatformPermission", "plan");
    assert_eq!(defaults::default_permission(&conn, "platform", None).unwrap(), "platform:invalid");
    assert_eq!(stored_platform_permission(Some("full")).unwrap(), None);
    assert_eq!(stored_platform_permission(Some("platform:full")).unwrap(), Some("full"));
    assert!(stored_platform_permission(Some("platform:invalid")).is_err());
}

#[test]
fn cr130_model_preferences_commit_atomically_and_resolve_stale_effort() {
    let conn = fixture();
    assert!(defaults::last_model(&conn).unwrap().is_none());
    let configure = |effort| configure_ordinary_session(&conn, "s", None, None, Some("p".into()), Some("fixture-model".into()), Some(String::from(effort)));
    assert!(configure("unknown").is_err());
    assert!(defaults::last_model(&conn).unwrap().is_none());
    conn.execute_batch("CREATE TRIGGER reject_cfg BEFORE UPDATE ON session BEGIN SELECT RAISE(ABORT,'injected write failure'); END;").unwrap();
    assert!(configure("medium").is_err());
    assert!(defaults::last_model(&conn).unwrap().is_none());
    conn.execute_batch("DROP TRIGGER reject_cfg;").unwrap();
    assert_eq!(configure("medium").unwrap().effort.as_deref(), Some("medium"));
    let remembered = defaults::last_model(&conn).unwrap().unwrap();
    assert_eq!(remembered.effort.as_deref(), Some("medium"));
    assert_eq!(defaults::initialize_model(&defaults::candidates(&conn).unwrap(), "platform", None, Some(remembered.clone())), Some(remembered.clone()));
    conn.execute(r#"UPDATE model SET effortsJson='{"low":"low"}'"#, []).unwrap();
    let resolved = defaults::initialize_model(&defaults::candidates(&conn).unwrap(), "platform", None, Some(remembered.clone())).unwrap();
    assert_eq!(resolved.effort.as_deref(), Some("low"));
    assert_eq!(defaults::last_model(&conn).unwrap(), Some(remembered));
}

#[test]
fn cr130_switch_writes_one_snapshot_and_respects_reuse_and_binding() {
    let conn = fixture();
    save(&conn, "cli.preferences.codex", r#"{"permission":"agent"}"#);
    // Match the IPC command's lock scope: both session reads happen under RUNNING.
    let running_guard = RUNNING.lock().unwrap();
    let switched = configure_ordinary_session(&conn, "s", Some("cli".into()), Some("codex".into()), None, None, None).unwrap();
    drop(running_guard);
    assert_eq!(switched.permission_mode.as_deref(), Some("agent"));
    assert_eq!(switched.runner, "cli");
    assert_eq!(switched.draft, "保留草稿");
    assert_eq!(reusable_project_draft(&conn, "one").unwrap().as_deref(), Some("s"));
    save(&conn, "cli.preferences.codex", r#"{"permission":"plan"}"#);
    assert_eq!(configure_ordinary_session(&conn, "s", Some("cli".into()), Some("codex".into()), None, None, None).unwrap().permission_mode.as_deref(), Some("agent"));
    assert!(defaults::last_model(&conn).unwrap().is_none());
    conn.execute("UPDATE session SET nativeConfirmedTurnId='binding' WHERE id='s'", []).unwrap();
    assert!(configure_ordinary_session(&conn, "s", Some("platform".into()), None, None, None, None).is_err());
}
