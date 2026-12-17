//! Real SQLite tests for the approval ledger; execution evidence lives in v3 logs.
use super::*;

fn fixture() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch(r#"PRAGMA foreign_keys=ON;
      CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,permissionMode TEXT,sessionRole TEXT NOT NULL DEFAULT 'ordinary');
      INSERT INTO session VALUES('s','p','h','limited','ordinary');
      CREATE TABLE project(id TEXT PRIMARY KEY); INSERT INTO project VALUES('p');
      CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);
      CREATE TABLE tool_approval(id TEXT PRIMARY KEY,projectId TEXT,sessionId TEXT,hostId TEXT,status TEXT,decision TEXT,executorEpoch TEXT,completedAt INTEGER,note TEXT,dispatchedAt INTEGER,operationJson TEXT,targetHash TEXT,createdAt INTEGER,decidedAt INTEGER);
      INSERT INTO tool_approval(id,projectId,sessionId,hostId,status,decision,executorEpoch,completedAt,note,dispatchedAt,operationJson) VALUES('a','p','s','h','executing','approved','e',NULL,NULL,1,'{"manifest":{"spec":{"kind":"software-deployment"}}}');
      CREATE TABLE server_deployment_job(job_id TEXT PRIMARY KEY,remote_run_id TEXT UNIQUE,approval_id TEXT UNIQUE,plan_id TEXT UNIQUE,
        project_id TEXT,session_id TEXT,host_id TEXT,target_hash TEXT,manifest_hash TEXT,state TEXT);"#).unwrap();
    c.execute("UPDATE tool_approval SET targetHash=?1", ["b".repeat(64)])
        .unwrap();
    migrate(&c).unwrap();
    c
}
fn reserve(c: &Connection, deadline: i64) {
    c.execute("INSERT INTO server_deployment_approval_dispatch(approvalId,planId,projectId,sessionId,hostId,manifestHash,targetHash,planRevision,executorEpoch,phase,jobId,remoteRunId,issuedAt,deadlineAt)
      VALUES('a','plan','p','s','h',?1,?2,1,'e','reserved','job','run',1,?3)",params!["a".repeat(64),"b".repeat(64),deadline]).unwrap();
    c.execute("INSERT INTO server_deployment_job VALUES('job','run','a','plan','p','s','h',?1,?2,'installing')",params!["b".repeat(64),"a".repeat(64)]).unwrap();
}
fn receipt() -> Value {
    json!({"planId":"plan","jobId":"job","remoteRunId":"run","manifestHash":"a".repeat(64),
  "status":"dispatched","completed":false,"deploymentStatus":"starting","ackVerified":true})
}
fn status(c: &Connection) -> String {
    c.query_row("SELECT status FROM tool_approval WHERE id='a'", [], |r| {
        r.get(0)
    })
    .unwrap()
}

#[test]
fn schema_additive_and_idempotent() {
    let c = fixture();
    migrate(&c).unwrap();
    assert_eq!(status(&c), "executing");
}
#[test]
fn one_approval_one_plan_one_job() {
    let c = fixture();
    reserve(&c, 20000);
    assert!(c.execute("INSERT INTO server_deployment_approval_dispatch SELECT * FROM server_deployment_approval_dispatch",[]).is_err());
    assert!(c
        .execute(
            "UPDATE server_deployment_approval_dispatch SET jobId=NULL",
            []
        )
        .is_err());
}
#[test]
fn receipt_rejects_business_completion_unknown_fields_and_wrong_ack() {
    for (key, value) in [
        ("completed", json!(true)),
        ("extra", json!(true)),
        ("status", json!("succeeded")),
        ("ackVerified", json!(false)),
    ] {
        let mut r = receipt();
        r[key] = value;
        assert!(decode_receipt(&r).is_err(), "{key}");
    }
}
#[test]
fn unknown_ack_is_not_verified() {
    let mut r = receipt();
    r["status"] = json!("unknown");
    r["deploymentStatus"] = json!("unknown");
    assert!(decode_receipt(&r).is_err());
    r["ackVerified"] = json!(false);
    assert!(decode_receipt(&r).is_ok());
}
#[test]
fn settle_requires_existing_exact_job_and_never_mints_link() {
    let c = fixture();
    reserve(&c, 20000);
    let mut r = receipt();
    r["jobId"] = json!("another");
    assert!(settle(&c, "a", "e", &r, 10).is_err());
    c.execute("DELETE FROM server_deployment_job", []).unwrap();
    assert!(settle(&c, "a", "e", &receipt(), 10).is_err());
    assert_eq!(status(&c), "executing");
}
#[test]
fn settle_rejects_cross_manifest_plan_run_and_epoch() {
    for key in ["manifestHash", "planId", "remoteRunId"] {
        let c = fixture();
        reserve(&c, 20000);
        let mut r = receipt();
        r[key] = json!("wrong");
        assert!(settle(&c, "a", "e", &r, 10).is_err());
    }
    let c = fixture();
    reserve(&c, 20000);
    assert!(settle(&c, "a", "other", &receipt(), 10).is_err());
}
#[test]
fn dispatched_does_not_mean_success_even_after_sixty_seconds() {
    let c = fixture();
    reserve(&c, 20000);
    settle(&c, "a", "e", &receipt(), 10).unwrap();
    recover_expired(&c, 180000).unwrap();
    assert_eq!(status(&c), "dispatched");
    let v = view(&c, "a").unwrap().unwrap();
    assert_eq!(v["completed"], false);
    assert_eq!(v["jobState"], "installing");
    c.execute("UPDATE server_deployment_job SET state='succeeded'", [])
        .unwrap();
    assert_eq!(view(&c, "a").unwrap().unwrap()["jobState"], "succeeded");
    assert_eq!(status(&c), "dispatched");
}
#[test]
fn twenty_second_expiry_unknown_late_ack_cannot_overwrite() {
    let c = fixture();
    reserve(&c, 20000);
    recover_expired(&c, 20000).unwrap();
    assert_eq!(status(&c), "unknown");
    assert!(settle(&c, "a", "e", &receipt(), 20001).is_err());
    assert_eq!(view(&c, "a").unwrap().unwrap()["jobId"], "job");
}
#[test]
fn revoked_approval_closes_ledger_but_dispatched_is_preserved() {
    let c = fixture();
    reserve(&c, 20000);
    c.execute("UPDATE tool_approval SET status='invalidated'", [])
        .unwrap();
    recover_expired(&c, 100).unwrap();
    let phase: String = c
        .query_row(
            "SELECT phase FROM server_deployment_approval_dispatch",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(phase, "unknown");
    let c = fixture();
    reserve(&c, 20000);
    settle(&c, "a", "e", &receipt(), 10).unwrap();
    close_unknown(&c, "a", "e", 11).unwrap();
    assert_eq!(status(&c), "dispatched");
}
#[test]
fn cross_scope_and_readonly_cannot_dispatch() {
    let c = fixture();
    assert!(require_write_scope(&c, "a").is_ok());
    c.execute("UPDATE session SET permissionMode='readonly'", [])
        .unwrap();
    assert!(require_write_scope(&c, "a").is_err());
    c.execute(
        "UPDATE session SET permissionMode='full',projectId='other'",
        [],
    )
    .unwrap();
    assert!(require_write_scope(&c, "a").is_err());
}
#[test]
fn view_is_scope_checked_and_does_not_export_epoch() {
    let c = fixture();
    reserve(&c, 20000);
    let value = view(&c, "a").unwrap().unwrap();
    assert!(!value.to_string().contains("executorEpoch"));
    c.execute("UPDATE session SET serverId='another'", [])
        .unwrap();
    assert!(view(&c, "a").is_err());
}
#[test]
fn unknown_without_bound_job_has_no_fabricated_link() {
    let c = fixture();
    c.execute("INSERT INTO server_deployment_approval_dispatch(approvalId,planId,projectId,sessionId,hostId,manifestHash,targetHash,planRevision,executorEpoch,phase,issuedAt,deadlineAt)
      VALUES('a','plan','p','s','h',?1,?2,1,'e','claimed',1,20000)",params!["a".repeat(64),"b".repeat(64)]).unwrap();
    close_unknown(&c, "a", "e", 9).unwrap();
    let v = view(&c, "a").unwrap().unwrap();
    assert!(v["jobId"].is_null());
    assert!(v["remoteRunId"].is_null());
    assert_eq!(status(&c), "unknown");
}

#[test]
fn replaced_executor_epoch_is_not_self_equal_in_recovery() {
    let c = fixture();
    reserve(&c, 20000);
    c.execute("UPDATE tool_approval SET executorEpoch='replacement'", [])
        .unwrap();
    recover_expired(&c, 10).unwrap();
    assert_eq!(status(&c), "unknown");
    assert!(settle(&c, "a", "e", &receipt(), 11).is_err());
}
#[test]
fn policy_revoke_then_restore_never_revives_original_approval() {
    let c = fixture();
    reserve(&c, 20000);
    c.execute("UPDATE session SET permissionMode='readonly'", [])
        .unwrap();
    c.execute("UPDATE session SET permissionMode='full'", [])
        .unwrap();
    assert_eq!(status(&c), "unknown");
    assert!(settle(&c, "a", "e", &receipt(), 10).is_err());
    let c = fixture();
    c.execute(
        "UPDATE tool_approval SET status='pending',dispatchedAt=NULL",
        [],
    )
    .unwrap();
    c.execute("UPDATE session SET permissionMode='readonly'", [])
        .unwrap();
    c.execute("UPDATE session SET permissionMode='limited'", [])
        .unwrap();
    assert_eq!(status(&c), "invalidated");
}
#[test]
fn policy_revoke_keeps_dispatched_fact() {
    let c = fixture();
    reserve(&c, 20000);
    settle(&c, "a", "e", &receipt(), 10).unwrap();
    c.execute("UPDATE session SET permissionMode='readonly'", [])
        .unwrap();
    assert_eq!(status(&c), "dispatched");
}

// v2: real FEAT016 schema/spec and FEAT017 create/claim, not a successful facade.
fn real_fixture() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,permissionMode TEXT,sessionRole TEXT NOT NULL DEFAULT 'ordinary');
      ALTER TABLE session ADD COLUMN featureId TEXT;
      CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));
      CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);
      CREATE TABLE server_host(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,username TEXT,authType TEXT);
      CREATE TABLE ssh_host_trust(targetKey TEXT PRIMARY KEY,host TEXT,port INTEGER,username TEXT,fingerprint TEXT,trustedAt INTEGER,revision TEXT);
      CREATE TABLE project(id TEXT PRIMARY KEY,rootUri TEXT);
      INSERT INTO project VALUES('p','.');INSERT INTO session VALUES('s','p','h','limited','ordinary',NULL);
      INSERT INTO server_host VALUES('h','host','127.0.0.1',2222,'tester','none');
      INSERT INTO ssh_host_trust VALUES('[\"127.0.0.1\",2222,\"tester\"]','127.0.0.1',2222,'tester','SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'trust-r1');
      CREATE TABLE server_managed_plan(id TEXT PRIMARY KEY,projectId TEXT,operationId TEXT,hostId TEXT,manifestJson TEXT,manifestHash TEXT,status TEXT,createdAt INTEGER);").unwrap();
    super::super::migrate(&c).unwrap();
    c.execute_batch(include_str!("server_deployment_schema.sql"))
        .unwrap();
    install_plan(&c);
    c
}
fn install_plan(c: &Connection) -> String {
    let full = super::super::freeze_target(c, "h").unwrap();
    let mut safe = full.clone();
    safe.as_object_mut().unwrap().remove("credentialRevision");
    let spec: Value = serde_json::from_str(
        r#"{
  "schemaVersion": 2,
  "kind": "software-deployment",
  "name": "Synthetic protocol vector only",
  "remoteRoot": "/srv/vector",
  "releaseId": "v1",
  "targetRequirements": {
    "os": "linux",
    "architectures": [
      "x86_64"
    ],
    "requiredTools": [
      "sh",
      "setsid"
    ],
    "privilege": "current-user",
    "minimumFreeBytes": 67108864,
    "supervisor": "setsid"
  },
  "artifacts": [
    {
      "sourcePath": "dist/app",
      "relativePath": "bin/app",
      "mode": "0700"
    }
  ],
  "steps": [
    {
      "stepId": "install",
      "phase": "install",
      "script": "test -x bin/app",
      "cwd": "release",
      "env": {},
      "timeoutMs": 10000,
      "expectedExitCodes": [
        0
      ],
      "changes": "write this release only",
      "reversibility": "reversible",
      "cancelPolicy": "after-current-step"
    }
  ],
  "service": {
    "kind": "custom",
    "identity": "vector-app",
    "definition": "",
    "startScript": "./bin/app",
    "statusScript": "./bin/app status-identity",
    "stopScript": "./bin/app stop",
    "ownership": {
      "marker": "release-manifest",
      "expectedReleaseId": "v1"
    }
  },
  "healthChecks": [
    {
      "checkId": "health-1",
      "kind": "script",
      "url": null,
      "expectedStatus": null,
      "expectedBodySha256": null,
      "identityProof": "service-identity-json-v1",
      "expectedRelease": "v1",
      "script": "./bin/app health-identity",
      "attemptTimeoutMs": 1000,
      "totalTimeoutMs": 10000,
      "consecutiveSuccesses": 2
    }
  ],
  "rollback": {
    "requireRollback": false,
    "script": "",
    "timeoutMs": 10000,
    "residualChanges": [],
    "verifyPreviousHealth": false
  },
  "executionBudgetMs": 60000,
  "retentionDays": 14
}"#,
    )
    .unwrap();
    let m = json!({"schemaVersion":2,"projectId":"p","sessionId":"s","hostId":"h","operationId":"op","planRevision":1,"createdAt":1,
      "target":safe,"targetHash":canonical_hash(&full),"runnerHash":"c".repeat(64),"spec":spec,"artifacts":[]});
    let text = m.to_string();
    let hash = sha256(text.as_bytes());
    c.execute("INSERT INTO server_managed_plan(id,projectId,operationId,hostId,manifestJson,manifestHash,status,createdAt) VALUES('plan','p','op','h',?1,?2,'prepared',1)",params![text,hash]).unwrap();
    format!("nestcraft-software:plan:{hash}")
}
fn marker(c: &Connection) -> String {
    let h: String = c
        .query_row(
            "SELECT manifestHash FROM server_managed_plan WHERE id='plan'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    format!("nestcraft-software:plan:{h}")
}
fn context(
    project: &str,
    session: &str,
    feature: Option<&str>,
) -> crate::commands::ai_tools::ToolContext {
    crate::commands::ai_tools::ToolContext {
        project_id: Some(project.into()),
        session_id: Some(session.into()),
        execution_feature_id: feature.map(str::to_owned),
        data_dir: Default::default(),
    }
}
fn manifest_hash(c: &Connection) -> String {
    c.query_row(
        "SELECT manifestHash FROM server_managed_plan WHERE id='plan'",
        [],
        |r| r.get(0),
    )
    .unwrap()
}
fn create_real(c: &Connection, now: i64) -> Result<String, String> {
    super::super::request_software_approval(
        c,
        "h",
        "plan",
        &manifest_hash(c),
        ("p", "s"),
        super::super::SoftwareOrigin::Ai(&context("p", "s", None)),
        now,
    )
}
fn frozen_binding(c: &Connection) -> (FrozenRequest, ApprovedDeploymentBinding) {
    let id = create_real(c, 100).unwrap();
    let f = super::super::claim_and_freeze(c, &id, 101, "e").unwrap();
    let b = ApprovedDeploymentBinding {
        approval_id: id,
        project_id: "p".into(),
        session_id: "s".into(),
        host_id: "h".into(),
        plan_id: "plan".into(),
        manifest_hash: f.operation.as_ref().unwrap()["manifestHash"]
            .as_str()
            .unwrap()
            .into(),
        target_hash: f.target_hash.clone(),
        plan_revision: 1,
        deadline_ms: 20101,
    };
    (f, b)
}
#[test]
fn safe_target_and_full_canonical_hash_are_independent_gates() {
    let full = json!({"hostId":"h","host":"127.0.0.1","port":22,"username":"u","authType":"none","name":"h","fingerprint":"fp","trustRevision":"r","operationEpoch":9,"credentialRevision":"private-v1"});
    let hash = canonical_hash(&full);
    let mut safe = full.clone();
    safe.as_object_mut().unwrap().remove("credentialRevision");
    let manifest = json!({"target":safe,"targetHash":hash});
    assert!(validate_target(&manifest, &full, &hash).is_ok());
    for key in [
        "hostId",
        "host",
        "port",
        "username",
        "authType",
        "name",
        "fingerprint",
        "trustRevision",
        "operationEpoch",
    ] {
        let mut m = manifest.clone();
        m["target"][key] = json!("tampered");
        assert!(validate_target(&m, &full, &hash).is_err(), "{key}");
    }
    let mut m = manifest.clone();
    m["target"]["extra"] = json!(true);
    assert!(validate_target(&m, &full, &hash).is_err());
    m = manifest.clone();
    m["target"]["credentialRevision"] = json!("private-v1");
    assert!(validate_target(&m, &full, &hash).is_err());
    m = manifest.clone();
    m["targetHash"] = json!(canonical_hash(&safe));
    assert!(validate_target(&m, &full, &hash).is_err());
    m = manifest.clone();
    m["targetHash"] = json!("0".repeat(64));
    assert!(validate_target(&m, &full, &hash).is_err());
    let mut changed = full.clone();
    changed["credentialRevision"] = json!("private-v2");
    assert!(validate_target(&manifest, &changed, &hash).is_err());
    assert!(validate_target(&manifest, &full, &canonical_hash(&safe)).is_err());
}
#[test]
fn actual_snapshot_and_manifest_validation_accept_safe_target_in_job_transaction() {
    let c = real_fixture();
    let (f, b) = frozen_binding(&c);
    assert!(validate_manifest(&c, &b, &f).is_ok());
    let tx = c.unchecked_transaction().unwrap();
    tx.execute("UPDATE server_managed_plan SET status='dispatched'", [])
        .unwrap();
    assert!(validate_manifest(&tx, &b, &f).is_ok());
    tx.rollback().unwrap();
    for key in ["projectId", "sessionId", "hostId", "targetHash"] {
        let c = real_fixture();
        let (mut f, mut b) = frozen_binding(&c);
        let mut op = f.operation.take().unwrap();
        op["manifest"][key] = json!("wrong");
        let text = op["manifest"].to_string();
        let hash = sha256(text.as_bytes());
        op["manifestHash"] = json!(hash);
        b.manifest_hash = hash.clone();
        f.operation = Some(op.clone());
        c.execute(
            "UPDATE server_managed_plan SET manifestJson=?1,manifestHash=?2",
            params![text, hash],
        )
        .unwrap();
        c.execute(
            "UPDATE tool_approval SET operationJson=?1",
            [op.to_string()],
        )
        .unwrap();
        assert!(validate_manifest(&c, &b, &f).is_err(), "{key}");
    }
}
#[test]
fn plan_and_readonly_never_create_or_claim_and_restoring_mode_does_not_revive() {
    for mode in ["plan", "readonly"] {
        let c = real_fixture();
        c.execute("UPDATE session SET permissionMode=?1", [mode])
            .unwrap();
        assert!(create_real(&c, 100).is_err());
        assert_eq!(
            c.query_row("SELECT count(*) FROM tool_approval", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        c.execute("UPDATE session SET permissionMode='limited'", [])
            .unwrap();
        let id = create_real(&c, 100).unwrap();
        c.execute("UPDATE session SET permissionMode=?1", [mode])
            .unwrap();
        assert!(super::super::claim_and_freeze(&c, &id, 101, "e").is_err());
        c.execute("UPDATE session SET permissionMode='full'", [])
            .unwrap();
        assert!(super::super::claim_and_freeze(&c, &id, 102, "e2").is_err());
    }
}
#[test]
fn pending_plan_is_idempotent_but_rejected_or_expired_requests_are_new() {
    let c = real_fixture();
    let a = create_real(&c, 100).unwrap();
    assert_eq!(create_real(&c, 200).unwrap(), a);
    assert_eq!(
        c.query_row(
            "SELECT createdAt FROM tool_approval WHERE id=?1",
            [&a],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        100
    );
    super::super::reject(&c, &a, 201).unwrap();
    let b = create_real(&c, 202).unwrap();
    assert_ne!(a, b);
    let d = create_real(&c, 202 + super::super::APPROVAL_TTL_MS).unwrap();
    assert_ne!(b, d);
    super::super::claim_and_freeze(&c, &d, 203 + super::super::APPROVAL_TTL_MS, "e").unwrap();
    assert!(create_real(&c, 204 + super::super::APPROVAL_TTL_MS).is_err());
}
#[test]
fn concurrent_real_sqlite_pending_create_returns_the_same_request() {
    let root = std::env::temp_dir().join(crate::models::new_id("apd-pending"));
    std::fs::create_dir(&root).unwrap();
    let path = root.join("db.sqlite");
    let source = real_fixture();
    source
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    drop(source);
    let gate = Arc::new(std::sync::Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let path = path.clone();
            let gate = gate.clone();
            std::thread::spawn(move || {
                let c = Connection::open(path).unwrap();
                c.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
                gate.wait();
                create_real(&c, 100).unwrap()
            })
        })
        .collect();
    let ids: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    assert!(ids.iter().all(|id| id == &ids[0]));
    let c = Connection::open(&path).unwrap();
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM tool_approval WHERE status='pending'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    drop(c);
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn persisted_scope_view_is_local_read_and_cannot_rebind_the_job() {
    let c = fixture();
    reserve(&c, 20000);
    let changes = c.total_changes();
    let v = view(&c, "a").unwrap().unwrap();
    assert_eq!(v["requestId"], "a");
    assert_eq!(v["projectId"], "p");
    assert_eq!(v["sessionId"], "s");
    assert_eq!(changes, c.total_changes());
    c.execute("UPDATE server_deployment_job SET project_id='other'", [])
        .unwrap();
    assert!(view(&c, "a").unwrap().unwrap()["jobState"].is_null());
    c.execute("UPDATE tool_approval SET projectId=NULL,sessionId=NULL", [])
        .unwrap();
    assert!(view(&c, "a").is_err());
}
#[test]
fn plan_revoke_closes_reserved_ticket_and_cannot_settle_after_restore() {
    let c = fixture();
    reserve(&c, 20000);
    c.execute("UPDATE session SET permissionMode='plan'", [])
        .unwrap();
    c.execute("UPDATE session SET permissionMode='full'", [])
        .unwrap();
    assert_eq!(status(&c), "unknown");
    assert!(settle(&c, "a", "e", &receipt(), 10).is_err());
}

// v3: exercise the public typed adapter against the actual approval and FEAT016
// snapshot implementations, not hand-written SQL standing in for the entrypoint.
const SOFTWARE_TOOLS: [&str; 4] = [
    "workbench.server_operation_status",
    "workbench.server_prepare_deploy",
    "workbench.server_prepare_software_deployment",
    "workbench.server_request_deployment_approval",
];
fn typed(c: &Connection) -> Result<String, String> {
    super::super::request_software_deployment_approval_scoped(
        c,
        "h",
        "plan",
        &manifest_hash(c),
        &context("p", "s", None),
    )
}
fn tool(c: &Connection, name: &str, enabled: i64) {
    c.execute(
        "DELETE FROM capability WHERE kind='tool' AND name=?1",
        [name],
    )
    .unwrap();
    c.execute(
        "INSERT INTO capability VALUES('tool',?1,?2)",
        params![name, enabled],
    )
    .unwrap();
}
fn assert_empty(c: &Connection) {
    assert_eq!(
        c.query_row("SELECT count(*) FROM tool_approval", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM server_deployment_approval_dispatch",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    assert_eq!(
        c.query_row("SELECT status FROM server_managed_plan", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "prepared"
    );
}
#[test]
fn typed_request_is_pending_scoped_and_does_not_self_approve_or_dispatch() {
    let c = real_fixture();
    let id = typed(&c).unwrap();
    let row:(String,String,String,String,String,Option<String>,Option<i64>)=c.query_row(
        "SELECT command,projectId,sessionId,hostId,status,decision,dispatchedAt FROM tool_approval WHERE id=?1",[&id],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).unwrap();
    assert_eq!(
        row,
        (
            marker(&c),
            "p".into(),
            "s".into(),
            "h".into(),
            "pending".into(),
            None,
            None
        )
    );
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM server_deployment_approval_dispatch",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    let before: (i64, String) = c
        .query_row(
            "SELECT createdAt,operationJson FROM tool_approval WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(typed(&c).unwrap(), id);
    assert_eq!(
        before,
        c.query_row(
            "SELECT createdAt,operationJson FROM tool_approval WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?))
        )
        .unwrap()
    );
}
#[test]
fn typed_request_rejects_untrusted_selectors_before_writing() {
    let c = real_fixture();
    let good = marker(&c).rsplit(':').next().unwrap().to_string();
    for (host, plan, hash, project, session) in [
        ("h", "plan:injected", good.as_str(), "p", "s"),
        ("h", "", good.as_str(), "p", "s"),
        ("h", "plan", "nestcraft-software:plan:bad", "p", "s"),
        ("h", "plan", "AA", "p", "s"),
        ("h", "plan", good.as_str(), "", "s"),
        ("h", "plan", good.as_str(), "p", "s\0other"),
        ("other", "plan", good.as_str(), "p", "s"),
        ("h", "missing", good.as_str(), "p", "s"),
        ("h", "plan", good.as_str(), "foreign", "s"),
        ("h", "plan", good.as_str(), "p", "missing"),
    ] {
        assert!(super::super::request_software_deployment_approval_scoped(
            &c,
            host,
            plan,
            hash,
            &context(project, session, None)
        )
        .is_err());
    }
    assert_empty(&c);
}
#[test]
fn typed_request_checks_real_project_host_role_and_explicit_write_modes() {
    for sql in [
        "DELETE FROM project",
        "DELETE FROM session",
        "DELETE FROM server_host",
        "UPDATE session SET projectId='foreign'",
        "UPDATE session SET serverId='foreign'",
        "UPDATE session SET sessionRole='platform'",
        "UPDATE session SET sessionRole='worker'",
        "UPDATE session SET permissionMode='readonly'",
        "UPDATE session SET permissionMode='plan'",
        "UPDATE session SET permissionMode='future-mode'",
        "UPDATE session SET permissionMode=NULL",
    ] {
        let c = real_fixture();
        c.execute_batch(sql).unwrap();
        assert!(typed(&c).is_err(), "{sql}");
        assert_empty(&c);
    }
    for mode in ["default", "agent", "auto", "full", "limited"] {
        let c = real_fixture();
        c.execute("UPDATE session SET permissionMode=?1", [mode])
            .unwrap();
        assert!(typed(&c).is_ok(), "{mode}");
    }
    // Match the existing deployment binding contract: an unbound serverId may
    // select a saved, trusted host; a foreign non-null binding must be rejected.
    let c = real_fixture();
    c.execute("UPDATE session SET serverId=NULL", []).unwrap();
    assert!(typed(&c).is_ok());
}
#[test]
fn typed_request_rechecks_every_tool_inside_create_and_pending_reuse() {
    for name in SOFTWARE_TOOLS {
        let c = real_fixture();
        tool(&c, name, 0);
        let error = typed(&c).unwrap_err();
        assert_eq!(error, format!("deployment_tool_disabled:{name}"));
        assert_empty(&c);
        tool(&c, name, 1);
        let id = typed(&c).unwrap();
        c.execute("UPDATE capability SET enabled=0 WHERE name=?1", [name])
            .unwrap();
        assert!(typed(&c).is_err());
        c.execute("UPDATE capability SET enabled=1 WHERE name=?1", [name])
            .unwrap();
        assert_eq!(super::super::read_status(&c, &id).unwrap(), "invalidated");
        assert_ne!(typed(&c).unwrap(), id);
    }
    let c = real_fixture();
    c.execute("DROP TABLE capability", []).unwrap();
    assert!(typed(&c).is_err());
    assert_empty(&c);
}
#[test]
fn typed_request_rejects_wrong_plan_hash_bytes_status_and_stored_scope() {
    for sql in [
        "UPDATE server_managed_plan SET status='dispatched'",
        "UPDATE server_managed_plan SET manifestJson='{}'",
        "UPDATE server_managed_plan SET projectId='foreign'",
        "UPDATE server_managed_plan SET hostId='foreign'",
    ] {
        let c = real_fixture();
        c.execute_batch(sql).unwrap();
        assert!(typed(&c).is_err(), "{sql}");
        assert_eq!(
            c.query_row("SELECT count(*) FROM tool_approval", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    let c = real_fixture();
    assert!(super::super::request_software_deployment_approval_scoped(
        &c,
        "h",
        "plan",
        &"0".repeat(64),
        &context("p", "s", None)
    )
    .is_err());
    assert_empty(&c);
}
#[test]
fn typed_rejected_expired_are_new_but_consumed_failed_unknown_never_replay() {
    let c = real_fixture();
    let a = typed(&c).unwrap();
    super::super::reject(&c, &a, crate::models::now_ms()).unwrap();
    let b = typed(&c).unwrap();
    assert_ne!(a, b);
    c.execute("UPDATE tool_approval SET createdAt=1 WHERE id=?1", [&b])
        .unwrap();
    let next = typed(&c).unwrap();
    assert_ne!(b, next);
    assert_eq!(super::super::read_status(&c, &b).unwrap(), "expired");
    for end in ["executing", "failed", "unknown"] {
        let c = real_fixture();
        let id = typed(&c).unwrap();
        let now = crate::models::now_ms();
        super::super::claim_and_freeze(&c, &id, now, "epoch").unwrap();
        if end != "executing" {
            super::super::finish(&c, &id, "epoch", json!({}), end, now + 1).unwrap_or_else(|_| {
                // Software unknown uses its own closing ledger path.
                assert_eq!(end, "unknown");
                close_unknown(&c, &id, "epoch", now + 1).unwrap();
            });
        }
        assert_eq!(
            typed(&c).unwrap_err(),
            "deployment_already_claimed_or_dispatched"
        );
    }
}
#[test]
fn typed_eight_sqlite_connections_share_original_id_and_ttl() {
    let root = std::env::temp_dir().join(crate::models::new_id("apd-typed"));
    std::fs::create_dir(&root).unwrap();
    let path = root.join("db.sqlite");
    let source = real_fixture();
    source
        .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    drop(source);
    let barrier = Arc::new(std::sync::Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let path = path.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let c = Connection::open(path).unwrap();
                c.busy_timeout(std::time::Duration::from_secs(10)).unwrap();
                barrier.wait();
                typed(&c).unwrap()
            })
        })
        .collect();
    let ids: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
    assert!(ids.iter().all(|s| s == &ids[0]));
    let c = Connection::open(&path).unwrap();
    let count: i64 = c
        .query_row("SELECT count(*) FROM tool_approval", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
    let created: i64 = c
        .query_row("SELECT createdAt FROM tool_approval", [], |r| r.get(0))
        .unwrap();
    assert_eq!(typed(&c).unwrap(), ids[0]);
    assert_eq!(
        created,
        c.query_row("SELECT createdAt FROM tool_approval", [], |r| r
            .get::<_, i64>(0))
            .unwrap()
    );
    drop(c);
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(root).unwrap();
}
#[test]
fn role_unknown_mode_and_tool_revocation_close_claim_before_connection() {
    for sql in [
        "UPDATE session SET sessionRole='worker'",
        "UPDATE session SET permissionMode='future'",
        "UPDATE capability SET enabled=0 WHERE name='workbench.server_request_deployment_approval'",
        "DELETE FROM capability WHERE name='workbench.server_prepare_software_deployment'",
    ] {
        let c = real_fixture();
        for name in SOFTWARE_TOOLS {
            tool(&c, name, 1);
        }
        let id = typed(&c).unwrap();
        let now = crate::models::now_ms();
        let f = super::super::claim_and_freeze(&c, &id, now, "epoch").unwrap();
        assert!(super::super::recheck_claim_conn_at(&c, &id, "epoch", &f.target_hash, now).is_ok());
        c.execute_batch(sql).unwrap();
        assert!(
            super::super::recheck_claim_conn_at(&c, &id, "epoch", &f.target_hash, now + 1).is_err(),
            "{sql}"
        );
        c.execute(
            "UPDATE session SET sessionRole='ordinary',permissionMode='limited'",
            [],
        )
        .unwrap();
        for name in SOFTWARE_TOOLS {
            tool(&c, name, 1);
        }
        assert!(super::super::claim_and_freeze(&c, &id, now + 2, "new-epoch").is_err());
        assert!(typed(&c).is_err());
    }
}
#[test]
fn inserting_a_disabled_default_override_also_persistently_revokes_pending() {
    for name in SOFTWARE_TOOLS {
        let c = real_fixture();
        let id = typed(&c).unwrap();
        c.execute("INSERT INTO capability VALUES('tool',?1,0)", [name])
            .unwrap();
        c.execute("UPDATE capability SET enabled=1 WHERE name=?1", [name])
            .unwrap();
        assert_eq!(super::super::read_status(&c, &id).unwrap(), "invalidated");
        assert_ne!(typed(&c).unwrap(), id);
    }
}
#[test]
fn software_switch_invalidation_leaves_legacy_static_site_and_shell_untouched() {
    let c = real_fixture();
    let id = typed(&c).unwrap();
    let now = crate::models::now_ms();
    let shell = super::super::create(&c, "h", "echo legacy", "builtin-tool", now).unwrap();
    c.execute("INSERT INTO tool_approval(id,hostId,command,risk,status,origin,createdAt,operationJson) VALUES('static','h','nestcraft-managed:static:hash','high','pending','builtin-tool',?1,?2)",
        params![now,json!({"manifest":{"kind":"static-site-release"}}).to_string()]).unwrap();
    assert_eq!(
        super::super::tool_for_operation(Some(&json!({"manifest":{"kind":"static-site-release"}})))
            .unwrap(),
        "workbench.server_prepare_deploy"
    );
    let tx = c.unchecked_transaction().unwrap();
    super::super::invalidate_tool_requests(
        &tx,
        "workbench.server_request_deployment_approval",
        now,
    )
    .unwrap();
    tx.commit().unwrap();
    assert_eq!(super::super::read_status(&c, &id).unwrap(), "invalidated");
    assert_eq!(super::super::read_status(&c, &shell).unwrap(), "pending");
    assert_eq!(super::super::read_status(&c, "static").unwrap(), "pending");
}

async fn local_ticket_fixture() -> (Connection, Arc<SshConnection>, String) {
    // Only a newly started loopback protocol fixture. No saved user connections,
    // host credentials, project data or actual deployment commands are used.
    let port = crate::ssh::testserver::start().await.unwrap();
    let fingerprint = crate::ssh::probe_host_key("127.0.0.1", port).await.unwrap();
    let registry = crate::models::new_id("apd-io");
    crate::ssh::connect(
        &registry,
        "127.0.0.1",
        port,
        "smoke",
        &crate::commands::servers::HostAuth::Password {
            password: "smoke-pass".into(),
        },
        &fingerprint,
        "trust-r1",
    )
    .await
    .unwrap();
    let connection = crate::ssh::get_connection(
        &registry,
        "smoke",
        "127.0.0.1",
        port,
        &fingerprint,
        "trust-r1",
    )
    .unwrap();
    let c = real_fixture();
    c.execute("UPDATE server_host SET port=?1,username='smoke'", [port])
        .unwrap();
    c.execute(
        "UPDATE ssh_host_trust SET targetKey=?1,port=?2,username='smoke',fingerprint=?3",
        params![
            json!(["127.0.0.1", port, "smoke"]).to_string(),
            port,
            fingerprint
        ],
    )
    .unwrap();
    c.execute("DELETE FROM server_managed_plan", []).unwrap();
    install_plan(&c);
    (c, connection, registry)
}
fn issued(c: &Connection, connection: Arc<SshConnection>, now: i64) -> DeploymentDispatchTicket {
    let id = typed(c).unwrap();
    let frozen = super::super::claim_and_freeze(c, &id, now, "io-epoch").unwrap();
    issue(c, &id, "io-epoch", frozen, connection, now).unwrap()
}
fn bind_real_job(c: &Connection, ticket: &DeploymentDispatchTicket, now: i64) {
    let b = ticket.binding();
    let tx = c.unchecked_transaction().unwrap();
    tx.execute("INSERT INTO server_deployment_job(job_id,plan_id,approval_id,project_id,session_id,host_id,target_hash,manifest_hash,runner_hash,remote_run_id,instance_nonce,canonical_root,binding_json,state,observation,revision,started_at)
        VALUES('job',?1,?2,?3,?4,?5,?6,?7,?8,'run',?9,'/srv/vector','{}','starting','live',1,?10)",
        params![b.plan_id(),b.approval_request_id(),b.project_id(),b.session_id(),b.host_id(),b.target_hash(),b.manifest_hash(),"c".repeat(64),"d".repeat(64),now]).unwrap();
    tx.execute(
        "UPDATE server_managed_plan SET status='dispatched' WHERE id=?1",
        [b.plan_id()],
    )
    .unwrap();
    ticket
        .bind_job_in_transaction(&tx, "job", "run", now)
        .unwrap();
    tx.commit().unwrap();
}
#[tokio::test]
async fn actual_ticket_each_io_rechecks_all_software_switches_and_never_revives() {
    for name in SOFTWARE_TOOLS {
        let (c, connection, registry) = local_ticket_fixture().await;
        for tool_name in SOFTWARE_TOOLS {
            tool(&c, tool_name, 1);
        }
        let now = crate::models::now_ms();
        let ticket = issued(&c, connection.clone(), now);
        bind_real_job(&c, &ticket, now + 1);
        assert!(ticket
            .check_current_for_io(&c, &connection, now + 2)
            .is_ok());
        c.execute("UPDATE capability SET enabled=0 WHERE name=?1", [name])
            .unwrap();
        assert!(
            ticket
                .check_current_for_io(&c, &connection, now + 3)
                .is_err(),
            "{name}"
        );
        c.execute("UPDATE capability SET enabled=1 WHERE name=?1", [name])
            .unwrap();
        assert_eq!(
            ticket
                .check_current_for_io(&c, &connection, now + 4)
                .unwrap_err(),
            "dispatch_ticket_closed"
        );
        assert_eq!(
            super::super::read_status(&c, ticket.binding().approval_request_id()).unwrap(),
            "unknown"
        );
        assert!(typed(&c).is_err());
        crate::ssh::disconnect(&registry).await;
    }
}
#[tokio::test]
async fn actual_ticket_role_revoke_and_arc_replacement_close_the_original_fence() {
    for scenario in ["role", "unknown-mode", "replacement"] {
        let (c, connection, registry) = local_ticket_fixture().await;
        let now = crate::models::now_ms();
        let ticket = issued(&c, connection.clone(), now);
        bind_real_job(&c, &ticket, now + 1);
        assert!(ticket
            .check_current_for_io(&c, &connection, now + 2)
            .is_ok());
        if scenario == "replacement" {
            let port: u16 = c
                .query_row("SELECT port FROM server_host", [], |r| r.get(0))
                .unwrap();
            let fp: String = c
                .query_row("SELECT fingerprint FROM ssh_host_trust", [], |r| r.get(0))
                .unwrap();
            let other_id = crate::models::new_id("apd-other");
            crate::ssh::connect(
                &other_id,
                "127.0.0.1",
                port,
                "smoke",
                &crate::commands::servers::HostAuth::Password {
                    password: "smoke-pass".into(),
                },
                &fp,
                "trust-r1",
            )
            .await
            .unwrap();
            let other =
                crate::ssh::get_connection(&other_id, "smoke", "127.0.0.1", port, &fp, "trust-r1")
                    .unwrap();
            assert!(!Arc::ptr_eq(&connection, &other));
            assert!(ticket.check_current_for_io(&c, &other, now + 3).is_err());
            crate::ssh::disconnect(&other_id).await;
        } else {
            c.execute_batch(if scenario == "role" {
                "UPDATE session SET sessionRole='worker'"
            } else {
                "UPDATE session SET permissionMode='future'"
            })
            .unwrap();
            assert!(ticket
                .check_current_for_io(&c, &connection, now + 3)
                .is_err());
            c.execute_batch("UPDATE session SET sessionRole='ordinary',permissionMode='limited'")
                .unwrap();
        }
        assert_eq!(
            ticket
                .check_current_for_io(&c, &connection, now + 4)
                .unwrap_err(),
            "dispatch_ticket_closed"
        );
        assert_eq!(
            super::super::read_status(&c, ticket.binding().approval_request_id()).unwrap(),
            "unknown"
        );
        assert!(typed(&c).is_err());
        crate::ssh::disconnect(&registry).await;
    }
}

// R03/R04. The real SQLite deployment schema and trust fixture use loopback
// selectors and authType=none. None of these tests open an SSH connection.
fn assert_no_deployment_side_effects(c: &Connection) {
    for table in [
        "server_deployment_job",
        "server_deployment_event",
        "server_deployment_approval_dispatch",
    ] {
        let count: i64 = c
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
}

fn approval_snapshot(c: &Connection) -> Vec<Vec<String>> {
    let mut statement = c
        .prepare("SELECT * FROM tool_approval ORDER BY id")
        .unwrap();
    let columns = statement.column_count();
    statement
        .query_map([], |row| {
            Ok((0..columns)
                .map(|column| format!("{:?}", row.get_ref(column).unwrap()))
                .collect())
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

#[test]
fn boundary_legacy_marker_cannot_create_or_reuse_frozen_pending() {
    use super::super::{create, create_with_scope, read_software_approval_scoped};
    let c = real_fixture();
    let marker = marker(&c);
    let now = crate::models::now_ms();
    for session_feature in [None, Some("FEAT-017")] {
        c.execute("UPDATE session SET featureId=?1", [session_feature])
            .unwrap();
        for command in [
            marker.clone(),
            format!("  {marker}"),
            "nestcraft-software:bad".into(),
        ] {
            assert_eq!(
                create_with_scope(
                    &c,
                    "h",
                    &command,
                    "builtin-tool",
                    Some((Some("p"), "s")),
                    now
                )
                .unwrap_err(),
                "deployment_typed_approval_required"
            );
            assert_eq!(
                create(&c, "h", &command, "server-ai", now).unwrap_err(),
                "deployment_typed_approval_required"
            );
        }
        assert_empty(&c);
        assert_no_deployment_side_effects(&c);
    }
    c.execute("UPDATE session SET featureId=NULL", []).unwrap();
    let id = typed(&c).unwrap();
    let before = c.total_changes();
    assert_eq!(
        create_with_scope(
            &c,
            "h",
            &marker,
            "builtin-tool",
            Some((Some("p"), "s")),
            now
        )
        .unwrap_err(),
        "deployment_typed_approval_required"
    );
    assert_eq!(
        read_software_approval_scoped(&c, &id, "p", "s").unwrap()["status"],
        "pending"
    );
    assert_eq!(c.total_changes(), before);
    assert_no_deployment_side_effects(&c);
}

#[test]
fn boundary_typed_requires_original_scope_and_both_feature_checks() {
    use super::super::request_software_deployment_approval_scoped as request;
    let c = real_fixture();
    let hash = manifest_hash(&c);
    c.execute_batch("INSERT INTO project VALUES('q','.');
        INSERT INTO session VALUES('foreign','q','h','limited','ordinary',NULL),
        ('other','p','h','limited','ordinary',NULL),('readonly','p','h','readonly','ordinary',NULL);").unwrap();
    for ctx in [
        context("p", "s", Some("FEAT-017")),
        context("q", "foreign", None),
        context("p", "other", None),
        context("p", "readonly", None),
    ] {
        assert!(request(&c, "h", "plan", &hash, &ctx).is_err());
        assert_empty(&c);
    }
    c.execute("UPDATE session SET featureId='FEAT-017' WHERE id='s'", [])
        .unwrap();
    assert_eq!(typed(&c).unwrap_err(), "deployment_scope_denied");
    assert_empty(&c);
    assert_no_deployment_side_effects(&c);
    c.execute("UPDATE session SET featureId=NULL WHERE id='s'", [])
        .unwrap();
    let id = typed(&c).unwrap();
    assert_eq!(typed(&c).unwrap(), id);
    assert_no_deployment_side_effects(&c);
}

#[test]
fn boundary_current_authority_wins_before_admission_across_connections() {
    use super::super::request_software_deployment_approval_scoped as request;
    for (change, expected) in [
        (
            "INSERT INTO setting_default VALUES('global','aiTools.enabled','0')",
            "tool_disabled",
        ),
        (
            "UPDATE session SET permissionMode='readonly' WHERE id='s'",
            "deployment_permission_denied",
        ),
        (
            "UPDATE session SET sessionRole='worker' WHERE id='s'",
            "deployment_scope_denied",
        ),
        (
            "UPDATE session SET featureId='FEAT-017' WHERE id='s'",
            "deployment_scope_denied",
        ),
        (
            "UPDATE session SET projectId='other' WHERE id='s'",
            "审批会话不属于当前项目或主机",
        ),
        (
            "UPDATE session SET serverId='other' WHERE id='s'",
            "审批会话不属于当前项目或主机",
        ),
        ("DELETE FROM session WHERE id='s'", "审批会话不存在或已删除"),
    ] {
        let dir = std::env::temp_dir().join(crate::models::new_id("apd-switch"));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("loopback.sqlite");
        let source = real_fixture();
        source
            .execute("VACUUM INTO ?1", [path.to_str().unwrap()])
            .unwrap();
        let reader = Connection::open(&path).unwrap();
        let changed = Connection::open(&path).unwrap();
        let request_context = context("p", "s", None);
        let hash = manifest_hash(&reader);
        require_software_scope(&reader, "p", "s", "h").unwrap(); // preflight was valid
        let txn = changed.unchecked_transaction().unwrap();
        txn.execute_batch(change).unwrap();
        txn.commit().unwrap(); // policy transaction wins before BEGIN IMMEDIATE
        assert_eq!(
            request(&reader, "h", "plan", &hash, &request_context).unwrap_err(),
            expected
        );
        assert_empty(&reader);
        assert_no_deployment_side_effects(&reader);
        drop((reader, changed));
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn boundary_committed_pending_is_read_only_and_manual_claim_survives_ai_stop() {
    use super::super::{claim_and_freeze, create, read_software_approval_scoped};
    let c = real_fixture();
    let now = crate::models::now_ms();
    let id = typed(&c).unwrap();
    c.execute(
        "INSERT INTO setting_default VALUES('global','aiTools.enabled','0')",
        [],
    )
    .unwrap();
    assert_eq!(typed(&c).unwrap_err(), "tool_disabled");
    assert_eq!(
        create(&c, "h", "echo ordinary", "builtin-tool", now).unwrap_err(),
        "tool_disabled"
    );
    c.execute(
        "INSERT INTO session VALUES('other','p','h','limited','ordinary',NULL)",
        [],
    )
    .unwrap();
    c.execute_batch("PRAGMA query_only=ON").unwrap();
    let reads_before = c.total_changes();
    let receipt = read_software_approval_scoped(&c, &id, "p", "s").unwrap();
    assert_eq!(
        receipt,
        json!({"requestId":id,"status":"pending","decision":null})
    );
    assert_eq!(
        read_software_approval_scoped(&c, &id, "p", "other").unwrap()["status"],
        "missing"
    );
    assert_eq!(c.total_changes(), reads_before);
    c.execute_batch("PRAGMA query_only=OFF").unwrap();
    let claim = claim_and_freeze(&c, &id, now + 1, "human-epoch").unwrap();
    assert!(is_software(claim.operation.as_ref()));
    assert!(claim_and_freeze(&c, &id, now + 2, "second-epoch").is_err());
    assert_eq!(
        read_software_approval_scoped(&c, &id, "p", "s").unwrap()["decision"],
        "approved"
    );
    assert_no_deployment_side_effects(&c);
}

// Scope is checked at claim against the original persisted approval, before the
// IPC path can open an SSH connection or allocate a deployment job/ticket.
fn assert_approval_was_never_claimed(c: &Connection, id: &str) {
    let (status, no_claim_fields): (String, bool) = c
        .query_row(
            "SELECT status, decision IS NULL AND decidedAt IS NULL AND startedAt IS NULL
         AND executorEpoch IS NULL AND deadlineAt IS NULL AND dispatchedAt IS NULL
         AND completedAt IS NOT NULL FROM tool_approval WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(status, "invalidated");
    assert!(no_claim_fields);
    assert_no_deployment_side_effects(c);
    assert_eq!(
        c.query_row(
            "SELECT status FROM server_managed_plan WHERE id='plan'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "prepared"
    );
}

#[test]
fn claim_rechecks_feature_on_pending_from_before_feature_revoke_migration() {
    use super::super::claim_and_freeze;
    let c = real_fixture();
    let id = typed(&c).unwrap();
    let now = crate::models::now_ms();
    // A pending row from a prior version can still exist with an active Feature.
    c.execute_batch(
        "DROP TRIGGER trg_deployment_approval_feature_revoke;
        UPDATE session SET featureId='FEAT-017' WHERE id='s';",
    )
    .unwrap();
    assert_eq!(super::super::read_status(&c, &id).unwrap(), "pending");
    assert_eq!(
        claim_and_freeze(&c, &id, now + 1, "claim-feature").unwrap_err(),
        "deployment_scope_denied"
    );
    assert_approval_was_never_claimed(&c, &id);
    c.execute("UPDATE session SET featureId=NULL WHERE id='s'", [])
        .unwrap();
    assert!(claim_and_freeze(&c, &id, now + 2, "claim-restored").is_err());
    assert_ne!(typed(&c).unwrap(), id);

    let c = real_fixture();
    let id = typed(&c).unwrap();
    c.execute_batch(
        "DROP TRIGGER trg_deployment_approval_feature_revoke;
        UPDATE session SET featureId='FEAT-017' WHERE id='s';",
    )
    .unwrap();
    super::super::migrate(&c).unwrap();
    c.execute("UPDATE session SET featureId=NULL WHERE id='s'", [])
        .unwrap();
    assert!(claim_and_freeze(&c, &id, crate::models::now_ms(), "claim-cleared").is_err());
    assert_approval_was_never_claimed(&c, &id);
}

#[test]
fn claim_pending_scope_revocations_do_not_revive_after_restoration() {
    use super::super::claim_and_freeze;
    for (label, revoke, restore) in [
        ("feature", "UPDATE session SET featureId='FEAT-017' WHERE id='s'", "UPDATE session SET featureId=NULL WHERE id='s'"),
        ("role", "UPDATE session SET sessionRole='worker' WHERE id='s'", "UPDATE session SET sessionRole='ordinary' WHERE id='s'"),
        ("project", "UPDATE session SET projectId='other' WHERE id='s'", "UPDATE session SET projectId='p' WHERE id='s'"),
        ("host", "UPDATE session SET serverId='other' WHERE id='s'", "UPDATE session SET serverId='h' WHERE id='s'"),
        ("permission", "UPDATE session SET permissionMode='readonly' WHERE id='s'", "UPDATE session SET permissionMode='limited' WHERE id='s'"),
        ("tool", "UPDATE capability SET enabled=0 WHERE name='workbench.server_request_deployment_approval'", "UPDATE capability SET enabled=1 WHERE name='workbench.server_request_deployment_approval'"),
    ] {
        let c = real_fixture();
        tool(&c, "workbench.server_request_deployment_approval", 1);
        let id = typed(&c).unwrap();
        let now = crate::models::now_ms();
        c.execute(revoke, []).unwrap();
        c.execute(restore, []).unwrap();
        assert!(claim_and_freeze(&c, &id, now + 1, "claim-old").is_err(), "{label}");
        assert_approval_was_never_claimed(&c, &id);
        let new_id = typed(&c).unwrap();
        assert_ne!(new_id, id, "{label}");
        let frozen = claim_and_freeze(&c, &new_id, now + 2, "claim-new").unwrap();
        assert!(is_software(frozen.operation.as_ref()), "{label}");
        assert!(super::super::recheck_claim_conn_at(&c, &new_id, "claim-new", &frozen.target_hash, now + 3).is_ok(), "{label}");
        assert!(claim_and_freeze(&c, &new_id, now + 4, "claim-duplicate").is_err(), "{label}");
        assert_no_deployment_side_effects(&c);
    }
}

#[test]
fn claim_recheck_closes_after_feature_binding_even_without_the_revocation_trigger() {
    use super::super::{claim_and_freeze, recheck_claim_conn_at};
    let c = real_fixture();
    let id = typed(&c).unwrap();
    let now = crate::models::now_ms();
    let frozen = claim_and_freeze(&c, &id, now + 1, "claim-legacy").unwrap();
    assert!(recheck_claim_conn_at(&c, &id, "claim-legacy", &frozen.target_hash, now + 2).is_ok());
    c.execute_batch(
        "DROP TRIGGER trg_deployment_approval_feature_revoke;
        UPDATE session SET featureId='FEAT-017' WHERE id='s';",
    )
    .unwrap();
    assert_eq!(
        recheck_claim_conn_at(&c, &id, "claim-legacy", &frozen.target_hash, now + 3).unwrap_err(),
        "deployment_scope_denied"
    );
    assert_no_deployment_side_effects(&c);
}

#[test]
fn boundary_ai_gate_read_failure_is_closed() {
    let c = real_fixture();
    c.execute_batch("DROP TABLE setting_default").unwrap();
    assert_eq!(typed(&c).unwrap_err(), "deployment_ai_gate_unavailable");
    assert_empty(&c);
    assert_no_deployment_side_effects(&c);
}

#[test]
fn boundary_legacy_shell_and_static_site_use_the_original_approval_flow() {
    use super::super::{claim_and_freeze, create_with_scope, freeze_target};
    let c = real_fixture();
    let now = crate::models::now_ms();
    let freeze = freeze_target(&c, "h").unwrap();
    let manifest =
        json!({"kind":"static-site-release","projectId":"p","target":freeze}).to_string();
    let hash = sha256(manifest.as_bytes());
    c.execute(
        "INSERT INTO server_managed_plan VALUES('legacy','p','legacy-op','h',?1,?2,'prepared',1)",
        params![manifest, hash],
    )
    .unwrap();
    let legacy_marker = format!("nestcraft-managed:legacy:{hash}");
    let shell = create_with_scope(
        &c,
        "h",
        "echo ordinary",
        "builtin-tool",
        Some((Some("p"), "s")),
        now,
    )
    .unwrap();
    let static_release = create_with_scope(
        &c,
        "h",
        &legacy_marker,
        "builtin-tool",
        Some((Some("p"), "s")),
        now,
    )
    .unwrap();
    let nested = json!({"kind":"static-site-release","projectId":"p","target":freeze,"spec":{"kind":"software-deployment"}}).to_string();
    let nested_hash = sha256(nested.as_bytes());
    c.execute(
        "INSERT INTO server_managed_plan VALUES('nested','p','nested-op','h',?1,?2,'prepared',1)",
        params![nested, nested_hash],
    )
    .unwrap();
    let before = c.total_changes();
    assert_eq!(
        create_with_scope(
            &c,
            "h",
            &format!("nestcraft-managed:nested:{nested_hash}"),
            "builtin-tool",
            Some((Some("p"), "s")),
            now
        )
        .unwrap_err(),
        "deployment_typed_approval_required"
    );
    assert_eq!(c.total_changes(), before);
    c.execute(
        "INSERT INTO setting_default VALUES('global','aiTools.enabled','0')",
        [],
    )
    .unwrap();
    assert!(claim_and_freeze(&c, &shell, now + 1, "shell-epoch")
        .unwrap()
        .operation
        .is_none());
    assert_eq!(
        claim_and_freeze(&c, &static_release, now + 1, "static-epoch")
            .unwrap()
            .operation
            .unwrap()["manifest"]["kind"],
        "static-site-release"
    );
    assert_no_deployment_side_effects(&c);
}

#[test]
fn boundary_legacy_stdio_normal_and_feature_cannot_reach_approval() {
    use std::cell::Cell;
    use std::io::Write;
    use std::process::{Command, Stdio};
    const MODE: &str = "NESTCRAFT_F017_STDIO_MODE";
    const ROOT: &str = "NESTCRAFT_F017_STDIO_ROOT";
    const FEATURE: &str = "NESTCRAFT_F017_STDIO_FEATURE";
    const SESSION: &str = "NESTCRAFT_F017_STDIO_SESSION";
    if let Some(mode) = std::env::var_os(MODE) {
        let root = std::path::PathBuf::from(std::env::var_os(ROOT).unwrap());
        if mode == "seed" {
            crate::db::init(&root.join("db/workbench.db")).unwrap();
            let guard = crate::db::conn().unwrap();
            let conn = guard.as_ref().unwrap();
            crate::ssh::trust::migrate(conn).unwrap();
            conn.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES('p','fixture','code',?1,1,1)",
                [root.to_str().unwrap()]).unwrap();
            conn.execute_batch(r#"INSERT INTO session(id,projectId,serverId,permissionMode,sessionRole,createdAt,updatedAt)
                VALUES('s','p','h','limited','ordinary',1,1);
                INSERT INTO session(id,projectId,serverId,permissionMode,sessionRole,createdAt,updatedAt)
                VALUES('s-feature','p','h','limited','ordinary',1,1);
                INSERT INTO server_host(id,name,host,port,username,authType,createdAt)
                VALUES('h','host','127.0.0.1',2222,'tester','none',1);
                INSERT INTO ssh_host_trust VALUES('["127.0.0.1",2222,"tester"]','127.0.0.1',2222,'tester',
                'SHA256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'trust-r1');"#).unwrap();
            install_plan(conn);
        } else {
            let mut args = vec![
                "--app-mcp-stdio".into(),
                "--app-data-dir".into(),
                root.to_str().unwrap().into(),
                "--project-id".into(),
                "p".into(),
                "--session-id".into(),
                std::env::var(SESSION).unwrap(),
            ];
            if std::env::var_os(FEATURE).is_some() {
                args.extend(["--execution-feature-id".into(), "FEAT-017".into()]);
            }
            crate::commands::ai_tools::run_stdio_server(&args).unwrap();
        }
        return;
    }
    let root = std::env::temp_dir().join(crate::models::new_id("apd-stdio"));
    std::fs::create_dir(&root).unwrap();
    std::fs::create_dir(root.join("db")).unwrap();
    let child = |mode| {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        let module = module_path!().split_once("::").unwrap().1;
        let session = if mode == "feature-stdio" {
            "s-feature"
        } else {
            "s"
        };
        cmd.args([
            "--exact",
            &format!("{module}::boundary_legacy_stdio_normal_and_feature_cannot_reach_approval"),
            "--nocapture",
        ])
        .env(MODE, mode)
        .env(ROOT, &root)
        .env(SESSION, session)
        .env_remove(FEATURE);
        cmd
    };
    let seed = child("seed").output().unwrap();
    assert!(
        seed.status.success() && String::from_utf8_lossy(&seed.stdout).contains("1 passed"),
        "{seed:?}"
    );
    let conn = Connection::open(root.join("db/workbench.db")).unwrap();
    let ordinary_calls = Cell::new(0usize);
    let feature_calls = Cell::new(0usize);
    let call = |feature, command: &str| {
        let (mode, session, calls) = if feature {
            ("feature-stdio", "s-feature", &feature_calls)
        } else {
            ("stdio", "s", &ordinary_calls)
        };
        let invocation = calls.get() + 1;
        let reconnect = invocation > 1;
        let mut cmd = child(mode);
        if feature {
            cmd.env(FEATURE, "1");
        }
        let mut proc = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        // Ordinary sessions see all enabled tools from the first turn. A
        // Feature-scoped stdio session keeps the group boundary and only gains
        // the server directory after its own compatible registration.
        let requests = [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"CR111-test","version":"1"}}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"enable_tool_group","arguments":{"groupId":"server"}}}),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":11,"method":"tools/call",
                "params":{"name":"ssh_exec","arguments":{"command":command,"hostId":"h"}}}),
        ];
        {
            let mut stdin = proc.stdin.take().unwrap();
            for request in requests {
                writeln!(stdin, "{request}").unwrap();
            }
        }
        let output = proc.wait_with_output().unwrap();
        assert!(output.status.success(), "{output:?}");
        let stdout = String::from_utf8_lossy(&output.stdout);
        let replies = stdout
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect::<Vec<_>>();
        let reply = |id| {
            replies
                .iter()
                .find(|value| value["id"] == id)
                .unwrap_or_else(|| panic!("missing JSON-RPC reply {id}: {stdout}"))
        };
        assert_eq!(
            reply(1)["result"]["protocolVersion"],
            "2024-11-05",
            "{stdout}"
        );
        let server_loaded = reply(2)["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "ssh_exec");
        if mode == "feature-stdio" && !reconnect {
            assert!(!server_loaded, "{mode} session={session} call={invocation}: feature-scoped stdio must not inherit the ordinary catalog: {stdout}");
        } else {
            assert!(server_loaded, "{mode} session={session} call={invocation}: ssh_exec must be visible from the first turn or a retained group: {stdout}");
        }
        assert_eq!(reply(3)["result"]["isError"], false, "{stdout}");
        let loaded: Value =
            serde_json::from_str(reply(3)["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(loaded["loaded"], "server", "{stdout}");
        assert_eq!(
            loaded["authorizationChanged"], false,
            "loading a tool group must not change permissions: {stdout}"
        );
        assert!(
            reply(4)["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tool| tool["name"] == "ssh_exec"),
            "ssh_exec must be MCP-reachable after loading server: {stdout}"
        );
        assert_eq!(
            loaded["loadedGroups"],
            json!(["server"]),
            "server group must be the only persisted group loaded in the seed session: {stdout}"
        );
        if reconnect {
            assert_eq!(reply(4)["result"]["tools"], reply(2)["result"]["tools"], "{mode} session={session} call={invocation}: repeated enable must preserve the loaded tool directory: {stdout}");
        }
        calls.set(invocation);
        eprintln!("stdio mode={mode} session={session} call={invocation} reconnect={reconnect}: pre-enable server_loaded={server_loaded}; real enable idempotent; authorizationChanged=false");
        reply(11).clone()
    };
    let marker = marker(&conn);
    let ordinary = call(false, &marker);
    let feature = call(true, &marker);
    for reply in [&ordinary, &feature] {
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(
            reply["result"]["content"][0]["text"], "deployment_typed_approval_required",
            "{reply}"
        );
    }
    assert_empty(&conn);
    assert_no_deployment_side_effects(&conn);
    let pending = typed(&conn).unwrap();
    assert_eq!(typed(&conn).unwrap(), pending);
    let before_legacy_replay = approval_snapshot(&conn);
    assert_eq!(
        before_legacy_replay.len(),
        1,
        "only the explicit typed request may create an approval"
    );
    let typed_state: (String, Option<String>, Option<i64>) = conn
        .query_row(
            "SELECT status,decision,dispatchedAt FROM tool_approval WHERE id=?1",
            [&pending],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(
        typed_state,
        ("pending".into(), None, None),
        "legacy retries must not approve or dispatch the typed request"
    );
    let plan_status: String = conn
        .query_row(
            "SELECT status FROM server_managed_plan WHERE id='plan'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plan_status, "prepared");
    for reply in [call(false, &marker), call(true, &marker)] {
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        assert_eq!(
            reply["result"]["content"][0]["text"], "deployment_typed_approval_required",
            "{reply}"
        );
    }
    assert_eq!(
        approval_snapshot(&conn),
        before_legacy_replay,
        "legacy ssh_exec retries must not write the existing typed approval"
    );
    assert_eq!(
        conn.query_row(
            "SELECT status FROM server_managed_plan WHERE id='plan'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        plan_status
    );
    assert_no_deployment_side_effects(&conn);
    let shell = call(false, "echo fixture");
    assert_eq!(shell["result"]["isError"], false, "{shell}");
    let shell: Value =
        serde_json::from_str(shell["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(shell["status"], "pending");
    assert_ne!(shell["requestId"], pending);
    assert_eq!(
        conn.query_row("SELECT count(*) FROM tool_approval", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_no_deployment_side_effects(&conn);
    assert_eq!(
        (ordinary_calls.get(), feature_calls.get()),
        (3, 2),
        "expected ordinary first+2 reconnects and Feature first+1 reconnect"
    );
    eprintln!("stdio: 5 calls total; ordinary s=3 (1 first, 2 reconnects), Feature s-feature=2 (1 first, 1 reconnect); both rejected before and after typed submission; pre-submission row counts 0/0/0/0; typed pending unique; ordinary shell pending");
    drop(conn);
    for name in ["workbench.db", "workbench.db-wal", "workbench.db-shm"] {
        let file = root.join("db").join(name);
        if file.exists() {
            std::fs::remove_file(file).unwrap();
        }
    }
    std::fs::remove_dir(root.join("db")).unwrap();
    // db::init may leave other isolated managed subdirectories. They remain
    // inside the package TEMP as evidence; no broad cleanup is needed.
}
