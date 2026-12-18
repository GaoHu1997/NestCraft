use super::*;

#[test]
fn cr166_cli_parent_normal_end_and_new_turn_cannot_replay_child_lease() {
    let conn = scope_fixture();
    let session = format!("cr166-parent-{}",uuid::Uuid::new_v4());
    conn.execute("INSERT INTO session VALUES(?1,'project',NULL,'full','cli')",[&session]).unwrap();
    conn.execute("INSERT INTO setting_default VALUES('global','cli.preferences.codex','{\"permission\":\"full\"}')",[]).unwrap();
    let (running, _parent_signal) = super::super::chat::test_reserve_turn_on(&conn,&session).unwrap();
    let turn = super::super::chat::browser_turn(&session).unwrap();
    let parent = super::super::platform_agent::ParentPermissionSnapshot::capture(&conn,&session,Some("full")).unwrap();
    let token = format!("cr166-cli-{}",uuid::Uuid::new_v4());
    issue_with_authority_on(&conn,&token,&session,&turn,"child",1,"project",None,"full",crate::models::now_ms(),Some((&parent,Some("codex")))).unwrap();
    let ctx = context(PathBuf::new(),None);
    assert!(scope_for(&conn,&ctx,Some(&token),crate::models::now_ms()).is_ok());
    drop(running);
    assert!(!live_token(&token),"normal parent end must revoke at host without DB help");
    assert!(scope_for(&conn,&ctx,Some(&token),crate::models::now_ms()).is_err());
    let (next,_) = super::super::chat::test_reserve_turn_on(&conn,&session).unwrap();
    let next_turn = super::super::chat::browser_turn(&session).unwrap();
    conn.execute("UPDATE generated_image_scope SET turnId=?1",[&next_turn]).unwrap();
    assert!(scope_for(&conn,&ctx,Some(&token),crate::models::now_ms()).is_err());
    drop(next);
}

#[test]
fn cr166_db_scope_authority_tampering_cannot_erase_parent_revocation() {
    let conn = scope_fixture();
    let parent = super::super::platform_agent::ParentPermissionSnapshot::capture(&conn,"parent",Some("full")).unwrap();
    conn.execute("INSERT INTO setting_default VALUES('global','cli.preferences.codex','{\"permission\":\"full\"}')",[]).unwrap();
    let token = format!("cr166-immutable-{}",uuid::Uuid::new_v4());
    issue_with_authority_on(&conn,&token,"parent","turn","child",1,"project",None,"full",crate::models::now_ms(),Some((&parent,Some("codex")))).unwrap();
    let frozen = host_scopes().lock().unwrap()[&hash(token.as_bytes())].clone();
    assert_eq!(frozen.parent_permission,parent);
    assert_eq!(frozen.parent_cli.as_deref(),Some("codex"));
    let ctx = context(PathBuf::new(),None);
    assert!(scope_for(&conn,&ctx,Some(&token),crate::models::now_ms()).is_ok());
    conn.execute("UPDATE session SET permissionMode='platform:readonly' WHERE id='parent'",[]).unwrap();
    conn.execute("UPDATE generated_image_scope SET permissionSnapshot=?1",[json!({"version":1,"runner":"platform","stored":"platform:readonly","effective":"full","cli":"codex"}).to_string()]).unwrap();
    assert!(scope_for(&conn,&ctx,Some(&token),crate::models::now_ms()).is_err());
    conn.execute("UPDATE generated_image_scope SET childPermission='plan',generation=2",[]).unwrap();
    assert!(scope_for(&conn,&ctx,Some(&token),crate::models::now_ms()).is_err());
}

#[test]
fn cr166_child_capabilities_bind_turn_generation_and_live_host_lease() {
    let conn = scope_fixture();
    let token = format!("cr166-{}", uuid::Uuid::new_v4());
    let ctx = context(PathBuf::new(), None);
    let now = crate::models::now_ms();
    issue_on(&conn,&token,"parent","turn","child",1,"project",None,"full",now).unwrap();
    let search = json!({"parentSessionId":"parent","turnId":"turn","projectId":"project","featureId":null,"agentId":"child","generation":1,"permission":"full","roots":[]});
    let manifest = json!({"searchScope":search,"toolGroups":["files"],"permission":"full"});
    child_capabilities().lock().unwrap().insert(hash(token.as_bytes()),manifest.clone());
    assert_eq!(child_capabilities_with_token_on(&conn,&ctx,&token).unwrap(),Some(manifest.clone()));
    let mut forged = search.clone(); forged["turnId"] = json!("other-turn");
    assert!(verify_search_scope_with_token_on(&conn,&ctx,&forged,&token).is_err());
    forged = search.clone(); forged["generation"] = json!(2);
    assert!(verify_search_scope_with_token_on(&conn,&ctx,&forged,&token).is_err());
    conn.execute("UPDATE platform_turn_lifecycle SET state='interrupted' WHERE sessionId='parent'",[]).unwrap();
    assert!(child_capabilities_with_token_on(&conn,&ctx,&token).is_err());
    child_capabilities().lock().unwrap().remove(&hash(token.as_bytes()));
}

#[test]
fn cr141_relative_export_rejects_traversal_device_and_absolute_paths() {
    for value in [
        "../image.png",
        "images/../../secret.png",
        "/image.png",
        "C:/image.png",
        "images\\a.png",
        "images/CON.png",
        "images/a.png:stream",
        "images/a. ",
        "",
    ] {
        assert!(safe_relative(value).is_err(), "{value}");
    }
    assert!(safe_relative("images/generated-lake.png").is_ok());
}

fn scope_fixture() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,featureId TEXT,permissionMode TEXT,runner TEXT);
        CREATE TABLE platform_turn_lifecycle(sessionId TEXT,turnId TEXT,state TEXT,createdAt INTEGER,ownerEpoch TEXT);
        CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);
        CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));
        CREATE TABLE image_gen_config(id TEXT PRIMARY KEY,enabled INTEGER);
        INSERT INTO image_gen_config VALUES('default',1);
        INSERT INTO session VALUES('parent','project',NULL,'platform:full','platform');
        INSERT INTO session VALUES('other','project',NULL,'platform:full','platform');
        INSERT INTO platform_turn_lifecycle VALUES('parent','turn','accepted',1,'fixture');
        INSERT INTO platform_turn_lifecycle VALUES('other','turn-other','accepted',1,'fixture');").unwrap();
    conn.execute(
        "UPDATE platform_turn_lifecycle SET ownerEpoch=?1",
        [super::super::platform_turn_lifecycle::owner_epoch()],
    )
    .unwrap();
    ensure_schema(&conn).unwrap();
    conn
}
fn context(root: PathBuf, session: Option<&str>) -> ToolContext {
    ToolContext {
        project_id: Some("project".into()),
        data_dir: root,
        execution_feature_id: None,
        session_id: session.map(str::to_string),
    }
}

#[test]
fn cr141_schema_is_idempotent_and_scope_tokens_are_hashed() {
    let conn = scope_fixture();
    ensure_schema(&conn).unwrap();
    issue_on(
        &conn,
        "secret-token",
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    let stored: String = conn
        .query_row("SELECT tokenHash FROM generated_image_scope", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_ne!(stored, "secret-token");
    assert_eq!(stored, hash(b"secret-token"));
    assert!(scope_for(
        &conn,
        &context(PathBuf::new(), None),
        Some("secret-token"),
        11
    )
    .is_ok());
    assert!(scope_for(
        &conn,
        &context(PathBuf::new(), None),
        Some("wrong-token"),
        11
    )
    .is_err());
}

#[test]
fn cr141_scope_rechecks_project_feature_permission_expiry_and_parent_turn() {
    let conn = scope_fixture();
    let ctx = context(PathBuf::new(), None);
    issue_on(
        &conn, "token", "parent", "turn", "child", 1, "project", None, "full", 10,
    )
    .unwrap();
    let mut wrong = ctx.clone();
    wrong.project_id = Some("other-project".into());
    assert!(scope_for(&conn, &wrong, Some("token"), 11).is_err());
    wrong = ctx.clone();
    wrong.execution_feature_id = Some("FEAT-other".into());
    assert!(scope_for(&conn, &wrong, Some("token"), 11).is_err());
    wrong = ctx.clone();
    wrong.session_id = Some("other".into());
    assert!(scope_for(&conn, &wrong, Some("token"), 11).is_err());
    assert!(scope_for(&conn, &ctx, Some("token"), 10 + TTL_MS).is_err());
    conn.execute(
        "UPDATE session SET permissionMode='platform:readonly' WHERE id='parent'",
        [],
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, Some("token"), 11).is_err());
    conn.execute(
        "UPDATE session SET permissionMode='platform:full' WHERE id='parent'",
        [],
    )
    .unwrap();
    conn.execute(
        "UPDATE platform_turn_lifecycle SET state='interrupted' WHERE sessionId='parent'",
        [],
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, Some("token"), 11).is_err());
    assert!(scope_for(&conn, &context(PathBuf::new(), Some("parent")), None, 11).is_err());
}

#[test]
fn cr141_unleased_platform_parent_cannot_borrow_a_previous_host_epoch() {
    let conn = scope_fixture();
    let ctx = context(PathBuf::new(), Some("parent"));
    assert!(scope_for(&conn, &ctx, None, 11).is_ok());
    conn.execute(
        "UPDATE platform_turn_lifecycle SET ownerEpoch='old-host' WHERE sessionId='parent'",
        [],
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, None, 11).is_err());
}

#[cfg(windows)]
#[test]
fn cr141_generation_cannot_be_registered_into_a_replacement_parent_turn() {
    let f = Fixture::new();
    let authorized = scope_for(&f.conn, &f.ctx, None, 10).unwrap();
    f.conn
        .execute(
            "UPDATE platform_turn_lifecycle SET turnId='replacement-turn' WHERE sessionId='parent'",
            [],
        )
        .unwrap();
    assert!(register_for_scope(
        &f.conn,
        &f.ctx,
        &[f.artifact.clone()],
        None,
        11,
        Some(&authorized)
    )
    .is_err());
    assert!(Path::new(&f.artifact.file_path).is_file());
    let registered: i64 = f
        .conn
        .query_row("SELECT COUNT(*) FROM generated_image_artifact", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(registered, 0);
}

#[cfg(windows)]
#[test]
fn cr141_rollback_deletes_only_the_exclusively_created_file() {
    let f = Fixture::new();
    let old = f.dir.join("project/images/existing.png");
    fs::write(&old, b"original").unwrap();
    let path = f.dir.join("project/images/incomplete.png");
    let mut output = guard::exclusive(&path, true).unwrap();
    output.write_all(b"incomplete").unwrap();
    discard_created(&output).unwrap();
    drop(output);
    assert!(!path.exists());
    assert_eq!(fs::read(old).unwrap(), b"original");
}

#[test]
fn cr141_new_child_generation_revokes_previous_scope_without_model_identity() {
    let conn = scope_fixture();
    let ctx = context(PathBuf::new(), None);
    issue_on(
        &conn, "first", "parent", "turn", "child", 1, "project", None, "full", 10,
    )
    .unwrap();
    issue_on(
        &conn, "second", "parent", "turn", "child", 2, "project", None, "full", 20,
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, Some("first"), 21).is_err());
    assert_eq!(
        scope_for(&conn, &ctx, Some("second"), 21)
            .unwrap()
            .generation,
        Some(2)
    );
    assert!(scope_for(&conn, &ctx, None, 21).is_err());
}

#[cfg(windows)]
struct Fixture {
    dir: PathBuf,
    conn: Connection,
    ctx: ToolContext,
    artifact: super::super::image_gen::ImageArtifact,
}
#[cfg(windows)]
impl Fixture {
    fn new() -> Self {
        use base64::Engine;
        let dir = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("cr141-artifacts-{}", uuid::Uuid::new_v4().simple()));
        for path in ["data/generated-images", "project/images"] {
            fs::create_dir_all(dir.join(path)).unwrap();
        }
        let conn = scope_fixture();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,rootUri TEXT);
            CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceRef TEXT,sourceKind TEXT,enabled INTEGER);
            CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,writeAllowed INTEGER);").unwrap();
        conn.execute(
            "INSERT INTO project VALUES('project',?1)",
            [dir.join("project").to_string_lossy()],
        )
        .unwrap();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgLjgPAAHUAUv3HjZaAAAAAElFTkSuQmCC")
            .unwrap();
        let path = dir.join("data/generated-images/generated.png");
        fs::write(&path, bytes).unwrap();
        let artifact = super::super::image_gen::inspect_artifact(&path).unwrap();
        let ctx = context(dir.join("data"), Some("parent"));
        Self {
            dir,
            conn,
            ctx,
            artifact,
        }
    }
    fn register(&self) -> String {
        register_on(&self.conn, &self.ctx, &[self.artifact.clone()], None, 10).unwrap()[0]
            ["artifactRef"]
            .as_str()
            .unwrap()
            .into()
    }
}
#[cfg(windows)]
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[cfg(windows)]
#[test]
fn cr141_generated_reference_reads_actual_metadata_and_exports_without_overwrite() {
    let f = Fixture::new();
    let id = f.register();
    let read = read_on(&f.conn, &f.ctx, &json!({"artifactRef":id}), None, 11).unwrap();
    assert_eq!(read["width"], 1);
    assert_eq!(read["height"], 1);
    assert_eq!(read["sha256"], f.artifact.sha256);
    let args = json!({"artifactRef":id,"path":"images/result.png"});
    let exported = export_on(&f.conn, &f.ctx, &args, true, None, 11).unwrap();
    assert_eq!(exported["overwritten"], false);
    assert_eq!(
        fs::read(f.dir.join("project/images/result.png")).unwrap(),
        fs::read(&f.artifact.file_path).unwrap()
    );
    assert!(export_on(&f.conn, &f.ctx, &args, true, None, 12).is_err());
    assert_eq!(
        fs::read(f.dir.join("project/images/result.png")).unwrap(),
        fs::read(&f.artifact.file_path).unwrap()
    );
}

#[cfg(windows)]
#[test]
fn cr141_reference_cannot_cross_session_generation_or_expiry() {
    let f = Fixture::new();
    let id = f.register();
    let other = ToolContext {
        session_id: Some("other".into()),
        ..f.ctx.clone()
    };
    assert!(read_on(&f.conn, &other, &json!({"artifactRef":id}), None, 11).is_err());
    let expires_at: i64 = f
        .conn
        .query_row(
            "SELECT expiresAt FROM generated_image_artifact WHERE artifactRef=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    assert!(read_on(
        &f.conn,
        &f.ctx,
        &json!({"artifactRef":id}),
        None,
        expires_at
    )
    .is_err());
    assert!(read_on(
        &f.conn,
        &f.ctx,
        &json!({"artifactRef":"image-00000000000000000000000000000000"}),
        None,
        11
    )
    .is_err());
    issue_on(
        &f.conn,
        "child-token",
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    let child = ToolContext {
        session_id: None,
        ..f.ctx.clone()
    };
    let produced = register_on(
        &f.conn,
        &child,
        &[f.artifact.clone()],
        Some("child-token"),
        11,
    )
    .unwrap();
    let reference = produced[0]["artifactRef"].as_str().unwrap();
    assert!(
        read_on(&f.conn, &f.ctx, &json!({"artifactRef":reference}), None, 12).is_ok(),
        "parent can consume child result"
    );
    issue_on(
        &f.conn,
        "new-token",
        "parent",
        "turn",
        "child",
        2,
        "project",
        None,
        "full",
        12,
    )
    .unwrap();
    assert!(read_on(
        &f.conn,
        &child,
        &json!({"artifactRef":reference}),
        Some("child-token"),
        13
    )
    .is_err());
    assert!(read_on(
        &f.conn,
        &child,
        &json!({"artifactRef":reference}),
        Some("new-token"),
        13
    )
    .is_err());
}

#[cfg(windows)]
#[test]
fn cr141_source_mutation_and_capability_revocation_are_rejected() {
    let f = Fixture::new();
    let id = f.register();
    f.conn
        .execute(
            "INSERT INTO capability VALUES('tool','workbench.generate_image',0)",
            [],
        )
        .unwrap();
    assert!(read_on(&f.conn, &f.ctx, &json!({"artifactRef":id}), None, 11).is_err());
    f.conn
        .execute("UPDATE capability SET enabled=1", [])
        .unwrap();
    fs::write(&f.artifact.file_path, b"replacement").unwrap();
    assert!(
        read_on(&f.conn, &f.ctx, &json!({"artifactRef":id}), None, 11)
            .unwrap_err()
            .contains("SOURCE_CHANGED")
    );
    assert!(export_on(
        &f.conn,
        &f.ctx,
        &json!({"artifactRef":id,"path":"images/result.png"}),
        true,
        None,
        11
    )
    .is_err());
    assert!(!f.dir.join("project/images/result.png").exists());
}

#[cfg(windows)]
#[test]
fn cr141_exports_keep_private_data_knowledge_and_readonly_boundaries() {
    let f = Fixture::new();
    let id = f.register();
    assert!(export_on(
        &f.conn,
        &f.ctx,
        &json!({"artifactRef":id,"path":"../secret.png"}),
        true,
        None,
        11
    )
    .is_err());
    f.conn
        .execute(
            "INSERT INTO knowledge_library VALUES('kb',?1,'managed-directory',1)",
            [f.dir.join("project/images").to_string_lossy()],
        )
        .unwrap();
    assert!(export_on(
        &f.conn,
        &f.ctx,
        &json!({"artifactRef":id,"path":"images/result.png"}),
        true,
        None,
        11
    )
    .unwrap_err()
    .contains("KNOWLEDGE_WRITE_DENIED"));
    issue_on(
        &f.conn, "readonly", "parent", "turn", "child", 1, "project", None, "plan", 10,
    )
    .unwrap();
    let child = ToolContext {
        session_id: None,
        ..f.ctx.clone()
    };
    let values = register_on(&f.conn, &child, &[f.artifact.clone()], Some("readonly"), 11).unwrap();
    assert!(export_on(
        &f.conn,
        &child,
        &json!({"artifactRef":values[0]["artifactRef"],"path":"images/child.png"}),
        false,
        Some("readonly"),
        12
    )
    .unwrap_err()
    .contains("PERMISSION_MODE_DENIED"));
}

#[cfg(windows)]
#[test]
fn cr141_hardlinked_source_cannot_be_registered() {
    let f = Fixture::new();
    fs::hard_link(
        &f.artifact.file_path,
        f.dir.join("data/generated-images/alias.png"),
    )
    .unwrap();
    assert!(
        register_on(&f.conn, &f.ctx, &[f.artifact.clone()], None, 11)
            .unwrap_err()
            .contains("HARDLINK")
    );
}

#[cfg(windows)]
#[test]
fn cr141_cli_parent_lease_consumes_child_image_without_borrowing_child_generation() {
    let f = Fixture::new();
    f.conn
        .execute(
            "UPDATE session SET runner='cli',permissionMode='full' WHERE id='parent'",
            [],
        )
        .unwrap();
    assert!(
        scope_for(&f.conn, &f.ctx, None, 11).is_err(),
        "native parent must have a host-issued actual turn"
    );
    issue_on(
        &f.conn,
        "parent-lease",
        "parent",
        "native-turn",
        "",
        0,
        "project",
        None,
        "",
        10,
    )
    .unwrap();
    issue_on(
        &f.conn,
        "producer-lease",
        "parent",
        "native-turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    let child = ToolContext {
        session_id: None,
        ..f.ctx.clone()
    };
    let images = register_on(
        &f.conn,
        &child,
        &[f.artifact.clone()],
        Some("producer-lease"),
        11,
    )
    .unwrap();
    let reference = &images[0]["artifactRef"];
    assert!(read_on(
        &f.conn,
        &f.ctx,
        &json!({"artifactRef":reference}),
        Some("parent-lease"),
        12
    )
    .is_ok());
    let scope = scope_for(&f.conn, &f.ctx, Some("parent-lease"), 12).unwrap();
    assert_eq!(scope.agent, None);
    assert_eq!(scope.generation, None);
    live_leases()
        .lock()
        .unwrap()
        .remove(&hash(b"producer-lease"));
    assert!(read_on(
        &f.conn,
        &child,
        &json!({"artifactRef":reference}),
        Some("producer-lease"),
        12
    )
    .is_err());
    assert!(
        read_on(
            &f.conn,
            &f.ctx,
            &json!({"artifactRef":reference}),
            Some("parent-lease"),
            12
        )
        .is_ok(),
        "parent retains its own active lease"
    );
}

#[cfg(windows)]
#[test]
fn cr141_live_host_and_memory_revocation_fail_closed_without_database_update() {
    let conn = scope_fixture();
    let ctx = context(PathBuf::new(), None);
    issue_on(
        &conn,
        "memory-revocation",
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, Some("memory-revocation"), 11).is_ok());
    live_leases()
        .lock()
        .unwrap()
        .remove(&hash(b"memory-revocation"));
    let revoked: Option<i64> = conn
        .query_row("SELECT revokedAt FROM generated_image_scope", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(
        revoked, None,
        "the durable row deliberately remains unrevoked"
    );
    assert!(scope_for(&conn, &ctx, Some("memory-revocation"), 11).is_err());
    issue_on(
        &conn,
        "wrong-host-start",
        "parent",
        "turn",
        "child",
        2,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    conn.execute(
        "UPDATE generated_image_scope SET hostStarted=hostStarted+1 WHERE tokenHash=?1",
        [hash(b"wrong-host-start")],
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, Some("wrong-host-start"), 11).is_err());
    conn.execute(
        "UPDATE generated_image_scope SET hostPid=0 WHERE tokenHash=?1",
        [hash(b"wrong-host-start")],
    )
    .unwrap();
    assert!(scope_for(&conn, &ctx, Some("wrong-host-start"), 11).is_err());
}

#[cfg(windows)]
#[test]
fn cr141_stop_revokes_live_lease_before_drop_or_database_update() {
    let file =
        std::env::temp_dir().join(format!("cr141-image-{}.db", uuid::Uuid::new_v4().simple()));
    let f = Fixture::new();
    let (stop, signal) = tokio::sync::watch::channel(false);
    issue_on(
        &f.conn,
        "stop-before-drop",
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    let lease = ChildScopeLease {
        token: "stop-before-drop".into(),
        database: file,
    };
    lease.bind_cancel(signal).unwrap();
    let child = ToolContext {
        session_id: None,
        ..f.ctx.clone()
    };
    let images = register_on(
        &f.conn,
        &child,
        &[f.artifact.clone()],
        Some("stop-before-drop"),
        10,
    )
    .unwrap();
    assert!(read_on(
        &f.conn,
        &child,
        &json!({"artifactRef":images[0]["artifactRef"]}),
        Some("stop-before-drop"),
        10
    )
    .is_ok());
    stop.send(true).unwrap();
    assert!(read_on(
        &f.conn,
        &child,
        &json!({"artifactRef":images[0]["artifactRef"]}),
        Some("stop-before-drop"),
        10
    )
    .is_err());
    assert!(export_on(
        &f.conn,
        &child,
        &json!({"artifactRef":images[0]["artifactRef"],"path":"images/stopped.png"}),
        false,
        Some("stop-before-drop"),
        10
    )
    .is_err());
    assert!(!f.dir.join("project/images/stopped.png").exists());
    let revoked: Option<i64> = f
        .conn
        .query_row("SELECT revokedAt FROM generated_image_scope", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(revoked.is_none());
    drop(lease);
}

#[cfg(windows)]
#[test]
fn cr141_export_does_not_treat_unknown_knowledge_source_as_project_write() {
    let f = Fixture::new();
    let reference = f.register();
    f.conn
        .execute(
            "INSERT INTO knowledge_library VALUES('kb',?1,'personal-memory',1)",
            [f.dir.join("project/images").to_string_lossy()],
        )
        .unwrap();
    f.conn
        .execute(
            "INSERT INTO project_library_grant VALUES('project','kb',1)",
            [],
        )
        .unwrap();
    let args = json!({"artifactRef":reference,"path":"images/file.png"});
    assert!(export_on(&f.conn, &f.ctx, &args, true, None, 11)
        .unwrap_err()
        .contains("KNOWLEDGE_WRITE_DENIED"));
    f.conn
        .execute(
            "UPDATE knowledge_library SET sourceKind='managed-directory'",
            [],
        )
        .unwrap();
    assert!(export_on(&f.conn, &f.ctx, &args, true, None, 11).is_ok());
}

#[cfg(windows)]
#[test]
fn cr141_export_requires_intersection_of_parent_and_child_authorities() {
    let f = Fixture::new();
    let child = ToolContext {
        session_id: None,
        ..f.ctx.clone()
    };
    for (parent, child_mode, trusted, expected) in [
        ("platform:readonly", "full", true, "PERMISSION_MODE_DENIED"),
        (
            "platform:limited",
            "full",
            false,
            "PERMISSION_APPROVAL_REQUIRED",
        ),
        (
            "platform:limited",
            "default",
            false,
            "PERMISSION_APPROVAL_REQUIRED",
        ),
        ("platform:full", "plan", true, "PERMISSION_MODE_DENIED"),
        ("platform:full", "readonly", true, "PERMISSION_MODE_DENIED"),
    ] {
        f.conn
            .execute(
                "UPDATE session SET permissionMode=?1 WHERE id='parent'",
                [parent],
            )
            .unwrap();
        let token = uuid::Uuid::new_v4().simple().to_string();
        issue_on(
            &f.conn, &token, "parent", "turn", "child", 1, "project", None, child_mode, 10,
        )
        .unwrap();
        let scope = scope_for(&f.conn, &child, Some(&token), 11).unwrap();
        assert!(
            ensure_export_allowed(&f.conn, &scope, trusted)
                .unwrap_err()
                .contains(expected),
            "{parent}/{child_mode}"
        );
    }
    f.conn
        .execute(
            "UPDATE session SET permissionMode='platform:full' WHERE id='parent'",
            [],
        )
        .unwrap();
    issue_on(
        &f.conn,
        "valid-child-full",
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    let scope = scope_for(&f.conn, &child, Some("valid-child-full"), 11).unwrap();
    assert!(ensure_export_allowed(&f.conn, &scope, false).is_ok());
}

#[cfg(windows)]
#[test]
fn cr141_mcp_preview_rechecks_source_master_and_individual_capability() {
    use base64::Engine;
    let f = Fixture::new();
    let id = f.register();
    let value = json!({"artifactRef":id, "filePath":"C:/untrusted/secret.png", "verified":true});
    let content = mcp_content_on(&f.conn, &f.ctx, &value, None, 11).unwrap();
    assert_eq!(content[1]["type"], "image");
    assert_eq!(content[1]["mimeType"], "image/png");
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(content[1]["data"].as_str().unwrap())
            .unwrap(),
        fs::read(&f.artifact.file_path).unwrap()
    );
    f.conn
        .execute(
            "INSERT INTO setting_default VALUES('global','aiTools.enabled','0')",
            [],
        )
        .unwrap();
    assert!(mcp_content_on(&f.conn, &f.ctx, &value, None, 11).is_err());
    f.conn
        .execute("UPDATE setting_default SET value='1'", [])
        .unwrap();
    f.conn
        .execute(
            "INSERT INTO capability VALUES('tool','workbench.image_artifact_read',0)",
            [],
        )
        .unwrap();
    assert!(mcp_content_on(&f.conn, &f.ctx, &value, None, 11).is_err());
    f.conn
        .execute("UPDATE capability SET enabled=1", [])
        .unwrap();
    f.conn
        .execute("UPDATE image_gen_config SET enabled=0", [])
        .unwrap();
    assert!(mcp_content_on(&f.conn, &f.ctx, &value, None, 11).is_err());
}

#[cfg(windows)]
#[test]
fn cr141_scope_expiring_during_live_check_does_not_return_image() {
    let f = Fixture::new();
    issue_on(
        &f.conn,
        "expiring-in-flight",
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
    )
    .unwrap();
    let child = ToolContext {
        session_id: None,
        ..f.ctx.clone()
    };
    let images = register_on(
        &f.conn,
        &child,
        &[f.artifact.clone()],
        Some("expiring-in-flight"),
        10,
    )
    .unwrap();
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let port = server.server_addr().to_ip().unwrap().port();
    f.conn
        .execute(
            "UPDATE generated_image_scope SET expiresAt=11,hostPort=?2 WHERE tokenHash=?1",
            params![hash(b"expiring-in-flight"), port],
        )
        .unwrap();
    let responder = std::thread::spawn(move || {
        if let Some(request) = server.recv_timeout(Duration::from_secs(2)).unwrap() {
            std::thread::sleep(Duration::from_millis(40));
            request.respond(tiny_http::Response::empty(204)).unwrap();
        }
    });
    assert!(read_on(
        &f.conn,
        &child,
        &json!({"artifactRef":images[0]["artifactRef"]}),
        Some("expiring-in-flight"),
        10
    )
    .is_err());
    responder.join().unwrap();
}

#[test]
fn cr141_stdio_child_tool_gate_intersects_modes_and_rechecks_even_reads() {
    for (index, (parent_mode, child_mode, write, proposal, allowed)) in [
        ("platform:full", "full", false, false, true),
        ("platform:readonly", "full", false, false, true),
        ("platform:readonly", "full", true, false, false),
        ("platform:readonly", "full", true, true, false),
        ("platform:full", "readonly", true, true, false),
        ("platform:full", "plan", true, false, false),
        ("platform:limited", "full", true, false, false),
        ("platform:limited", "full", true, true, true),
        ("platform:full", "limited", true, false, false),
        ("platform:full", "limited", true, true, true),
        ("platform:full", "full", true, false, true),
        ("future-mode", "full", true, true, false),
        ("platform:full", "future-mode", true, true, false),
    ]
    .into_iter()
    .enumerate()
    {
        let conn = scope_fixture();
        conn.execute(
            "UPDATE session SET permissionMode=?1 WHERE id='parent'",
            [parent_mode],
        )
        .unwrap();
        let token = format!("stdio-child-{index}");
        issue_on(
            &conn, &token, "parent", "turn", "child", 1, "project", None, child_mode, 10,
        )
        .unwrap();
        let ctx = context(PathBuf::new(), None);
        assert_eq!(
            authorize_stdio_tool_on(&conn, &ctx, &token, write, proposal, 11).is_ok(),
            allowed,
            "{parent_mode}/{child_mode}/write={write}/proposal={proposal}"
        );
        assert!(authorize_stdio_tool_on(&conn, &ctx, &token, false, false, 10 + TTL_MS).is_err());
        live_leases()
            .lock()
            .unwrap()
            .remove(&hash(token.as_bytes()));
        assert!(authorize_stdio_tool_on(&conn, &ctx, &token, false, false, 11).is_err());
    }
}

#[test]
fn cr144_child_scope_uses_turn_mode_and_rechecks_raw_mode_and_current_cli_setting() {
    use super::super::platform_agent::ParentPermissionSnapshot;
    let conn = scope_fixture();
    conn.execute(
        "UPDATE session SET permissionMode=NULL WHERE id='parent'",
        [],
    )
    .unwrap();
    conn.execute("INSERT INTO setting_default VALUES('global','cli.preferences.codex','{\"permission\":\"full\"}')", []).unwrap();
    let parent = ParentPermissionSnapshot::capture(&conn, "parent", Some("full")).unwrap();
    let ctx = context(PathBuf::new(), None);
    let token = "cr144-frozen-full";
    issue_with_authority_on(
        &conn,
        token,
        "parent",
        "turn",
        "child",
        1,
        "project",
        None,
        "full",
        10,
        Some((&parent, Some("codex"))),
    )
    .unwrap();
    assert!(authorize_stdio_tool_on(&conn, &ctx, token, true, false, 11).is_ok());

    conn.execute(
        "UPDATE session SET permissionMode='full' WHERE id='parent'",
        [],
    )
    .unwrap();
    assert!(authorize_stdio_tool_on(&conn, &ctx, token, false, false, 11).is_err());
    conn.execute(
        "UPDATE session SET permissionMode=NULL WHERE id='parent'",
        [],
    )
    .unwrap();
    conn.execute("UPDATE setting_default SET value='{\"permission\":\"plan\"}' WHERE key='cli.preferences.codex'", []).unwrap();
    assert!(authorize_stdio_tool_on(&conn, &ctx, token, false, false, 11).is_err());
}
