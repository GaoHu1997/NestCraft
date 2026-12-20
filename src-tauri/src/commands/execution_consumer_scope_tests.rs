//! Actual claim/plan/authorization/selection/install/Job entry, never a manual
//! scope constructor. The subprocess uses the production CLI parser/admission.
use super::{consumer_scope, cr107_tests::published_worker_case};
use crate::commands::ai_tools::{
    handle_scoped_line_for_test, parse_stdio_args, run_stdio_server,
    set_scoped_return_fence_hook_for_test, ToolContext,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    cell::Cell,
    io::{BufRead, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

thread_local! {
    static MODE: Cell<Option<&'static str>> = const {Cell::new(None)};
    static AUDITED: Cell<usize> = const {Cell::new(0)};
}
pub(super) fn needs_data_dir_store() -> bool {
    MODE.with(Cell::get) == Some("proof-hot")
}
fn run(mode: &'static str) {
    MODE.with(|s| assert!(s.replace(Some(mode)).is_none()));
    AUDITED.with(|s| s.set(0));
    struct Clear;
    impl Drop for Clear {
        fn drop(&mut self) {
            MODE.with(|s| s.set(None));
        }
    }
    let _clear = Clear;
    published_worker_case(
        if mode == "restart" {
            "scope-restart"
        } else if mode == PLATFORM_READ_CRASH {
            PLATFORM_READ_CRASH
        } else {
            "success"
        },
        false,
    );
    AUDITED.with(|s| {
        assert_eq!(
            s.get(),
            1,
            "the true worker installed and activated exactly one consumer"
        )
    });
}

#[test]
fn trusted_entry_platform_copy_and_plain_session() {
    run("identity");
}
#[test]
fn trusted_entry_stdio_ticket_and_forged_parameters() {
    run("stdio");
}
#[test]
fn trusted_entry_rejects_old_attempt_fence_and_expired_lease() {
    run("fence");
}
#[test]
fn trusted_entry_rejects_revocation_replacement_and_plan_change() {
    run("permission");
}
#[test]
fn trusted_entry_isolates_same_feature_tasks_projects_and_sessions() {
    run("isolation");
}
#[test]
fn trusted_entry_request_material_proof_hot_rechecks_every_mutation() {
    run("proof-hot");
}
#[test]
fn trusted_entry_restart_closes_original_attempt_before_resume() {
    run("restart");
}

fn child_probe(ctx: &ToolContext, ticket: Option<&str>, expected: bool) {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "commands::execution::worker::consumer_scope_tests::stdio_identity_child_probe",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("NESTCRAFT_SCOPE_TEST_CHILD", "1")
        .env_remove(consumer_scope::TICKET_ENV)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(ticket) = ticket {
        command.env(consumer_scope::TICKET_ENV, ticket);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().unwrap();
    let args = vec![
        "nestcraft".to_string(),
        "--app-mcp-stdio".into(),
        "--app-data-dir".into(),
        ctx.data_dir.to_string_lossy().into(),
        "--project-id".into(),
        ctx.project_id.clone().unwrap(),
        "--execution-feature-id".into(),
        ctx.execution_feature_id.clone().unwrap(),
        "--session-id".into(),
        ctx.session_id.clone().unwrap(),
        "--task-id".into(),
        "model-forged-task".into(),
    ];
    // A real stdin/stdout boundary; arguments cannot supply trusted identity.
    write!(child.stdin.take().unwrap(),"{}\n{}\n{}\n",json!({"args":args,"expected":expected}),
        json!({"jsonrpc":"2.0","id":1,"method":"initialize"}),
        json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_project","arguments":{"name":"must-not-write"}}})).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        stdout.contains(if expected {
            "scope-admitted"
        } else {
            "scope-refused"
        }),
        "{stdout}"
    );
    assert_eq!(
        stdout.contains("EXECUTION_SCOPE_TOOL_DENIED"),
        expected,
        "{stdout}"
    );
    assert!(!stdout.contains("must-not-write"));
}

fn scoped_line_proof_probe(ctx: &ToolContext, ticket: &str, cas_object: &Path) {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "commands::execution::worker::consumer_scope_tests::stdio_scoped_line_proof_child_probe",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("NESTCRAFT_SCOPED_LINE_PROOF_CHILD", "1")
        .env(consumer_scope::TICKET_ENV, ticket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().unwrap();
    let args = vec![
        "nestcraft".to_string(),
        "--app-mcp-stdio".into(),
        "--app-data-dir".into(),
        ctx.data_dir.to_string_lossy().into(),
        "--project-id".into(),
        ctx.project_id.clone().unwrap(),
        "--execution-feature-id".into(),
        ctx.execution_feature_id.clone().unwrap(),
        "--session-id".into(),
        ctx.session_id.clone().unwrap(),
    ];
    writeln!(
        child.stdin.take().unwrap(),
        "{}",
        json!({
            "args": args,
            "casObject": cas_object.to_string_lossy()
        })
    )
    .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "stdout:\n{}\nstderr:\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        stdout.contains("scoped-line-proof-probe:passed"),
        "{stdout}"
    );
}

/// Real install before activation. The command is never spawned here; the
/// native stdio fixture separately checks the receiver after Job activation.
pub(super) fn audit_prepared_if_requested(
    conn: &Connection,
    lease: &consumer_scope::Lease,
    ctx: &ToolContext,
) {
    if MODE.with(Cell::get) != Some("stdio") {
        return;
    }
    let clean = || {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.env_clear().arg("--app-mcp-stdio");
        command
    };
    assert!(ctx.execution_scope(conn).is_err());
    let mut prefilled = clean();
    prefilled.env(consumer_scope::TICKET_ENV, "untrusted");
    assert_eq!(
        lease.configure_stdio(conn, &mut prefilled).err().as_deref(),
        Some("EXECUTION_SCOPE_NOT_AUTHORIZED")
    );
    let mut revoked = clean();
    let tx = conn.unchecked_transaction().unwrap();
    tx.execute(
        "UPDATE execution_consumer_session_v1 SET authenticator='invalid' WHERE sessionId=?1",
        [lease.session_id()],
    )
    .unwrap();
    assert_eq!(
        lease.configure_stdio(&tx, &mut revoked).err().as_deref(),
        Some("EXECUTION_SCOPE_NOT_AUTHORIZED")
    );
    assert_eq!(revoked.get_envs().count(), 0);
    tx.rollback().unwrap();
    let mut command = clean();
    let locators = lease.configure_stdio(conn, &mut command).unwrap();
    assert_eq!(
        locators.data_root,
        std::fs::canonicalize(&ctx.data_dir).unwrap()
    );
    assert_eq!(Some(locators.project.as_str()), ctx.project_id.as_deref());
    assert_eq!(
        Some(locators.feature.as_str()),
        ctx.execution_feature_id.as_deref()
    );
    assert_eq!(Some(locators.session.as_str()), ctx.session_id.as_deref());
    let mut env = command.get_envs();
    let (key, value) = env.next().unwrap();
    assert!(
        key == consumer_scope::TICKET_ENV && value.and_then(|v| v.to_str()) == Some(lease.ticket())
    );
    assert!(env.next().is_none());
    assert!(command.get_args().all(|arg| arg != lease.ticket()));
    let mut second = clean();
    assert_eq!(
        lease.configure_stdio(conn, &mut second).err().as_deref(),
        Some("EXECUTION_SCOPE_NOT_AUTHORIZED")
    );
    assert_eq!(second.get_envs().count(), 0);
}

#[test]
#[ignore = "subprocess entry for the trusted stdio fixtures"]
fn stdio_identity_child_probe() {
    if std::env::var("NESTCRAFT_SCOPE_TEST_CHILD").as_deref() != Ok("1") {
        return;
    }
    let mut text = String::new();
    std::io::stdin().lock().read_line(&mut text).unwrap();
    let input: Value = serde_json::from_str(&text).unwrap();
    let args: Vec<String> = serde_json::from_value(input["args"].clone()).unwrap();
    let result = run_stdio_server(&args);
    let accepted = result.is_ok();
    assert_eq!(accepted, input["expected"].as_bool().unwrap(), "{result:?}");
    println!(
        "{}",
        if accepted {
            "scope-admitted"
        } else {
            "scope-refused"
        }
    );
}

#[test]
#[ignore = "subprocess entry for handle_scoped_line P05/P08 regressions"]
fn stdio_scoped_line_proof_child_probe() {
    if std::env::var("NESTCRAFT_SCOPED_LINE_PROOF_CHILD").as_deref() != Ok("1") {
        return;
    }
    let mut text = String::new();
    std::io::stdin().lock().read_line(&mut text).unwrap();
    let input: Value = serde_json::from_str(&text).unwrap();
    let args: Vec<String> = serde_json::from_value(input["args"].clone()).unwrap();
    let cas_object = PathBuf::from(input["casObject"].as_str().unwrap());
    let ticket = std::env::var(consumer_scope::TICKET_ENV).unwrap();
    let ctx = parse_stdio_args(&args).unwrap().unwrap();
    let db_file = ctx.data_dir.join("db").join("workbench.db");
    let conn =
        Connection::open_with_flags(&db_file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    consumer_scope::admit_stdio(&conn, &ctx, Some(&ticket)).unwrap();
    crate::db::attach_consumer_stdio(conn).unwrap();

    // P05: missing id / null id notifications return None with no TLS residue.
    for line in [
        json!({"jsonrpc":"2.0","method":"tools/call","params":{"name":"artifact_publication_list","arguments":{}}}).to_string(),
        json!({"jsonrpc":"2.0","id":null,"method":"tools/call","params":{"name":"artifact_publication_list","arguments":{}}}).to_string(),
        json!({"jsonrpc":"2.0","method":"tools/list"}).to_string(),
        json!({"jsonrpc":"2.0","id":null,"method":"tools/list"}).to_string(),
    ] {
        assert!(handle_scoped_line_for_test(&ctx, &line).is_none(), "{line}");
        assert!(!consumer_scope::has_request_material_proof_for_test(), "{line}");
    }

    // P05: after RequestMaterialProof::start succeeds, invalid/whitespace/case/non-read
    // tool names must return early with EXECUTION_SCOPE_TOOL_DENIED and clear TLS via Drop.
    for (idx, params) in [
        json!({"arguments":{}}),
        json!({"name":123,"arguments":{}}),
        json!({"name":" artifact_publication_list","arguments":{}}),
        json!({"name":"artifact_publication_list ","arguments":{}}),
        json!({"name":"ARTIFACT_PUBLICATION_LIST","arguments":{}}),
        json!({"name":"Artifact_Publication_List","arguments":{}}),
        json!({"name":"create_project","arguments":{"name":"must-not-write","kind":"code"}}),
        json!({"name":"fs_read","arguments":{"path":"README.md"}}),
    ]
    .into_iter()
    .enumerate()
    {
        let line = json!({
            "jsonrpc": "2.0",
            "id": 100 + idx,
            "method": "tools/call",
            "params": params
        })
        .to_string();
        let resp = handle_scoped_line_for_test(&ctx, &line).unwrap();
        assert_eq!(
            resp.pointer("/result/isError"),
            Some(&Value::Bool(true)),
            "{resp}"
        );
        let err_text = resp
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or("");
        assert!(
            err_text.contains("EXECUTION_SCOPE_TOOL_DENIED"),
            "expected EXECUTION_SCOPE_TOOL_DENIED for {line}, got {resp}"
        );
        assert!(
            !consumer_scope::has_request_material_proof_for_test(),
            "TLS proof must be cleared after early return for {line}"
        );
    }

    // Legal call after all early-return denials succeeds normally.
    let list_call = json!({
        "jsonrpc": "2.0",
        "id": 200,
        "method": "tools/call",
        "params": {"name": "artifact_publication_list", "arguments": {}}
    })
    .to_string();
    let ok_resp = handle_scoped_line_for_test(&ctx, &list_call).unwrap();
    assert_eq!(
        ok_resp.pointer("/result/isError"),
        Some(&Value::Bool(false)),
        "{ok_resp}"
    );
    let ok_text = ok_resp
        .pointer("/result/content/0/text")
        .and_then(Value::as_str)
        .unwrap_or("");
    assert!(ok_text.contains("report.final"), "{ok_resp}");
    assert!(!consumer_scope::has_request_material_proof_for_test());

    fn write_cas(path: &Path, bytes: &[u8]) {
        if let Ok(meta) = std::fs::metadata(path) {
            let mut perms = meta.permissions();
            if perms.readonly() {
                perms.set_readonly(false);
                let _ = std::fs::set_permissions(path, perms);
            }
        }
        std::fs::write(path, bytes).unwrap();
    }
    struct RestoreCas {
        path: PathBuf,
        bytes: Vec<u8>,
    }
    impl Drop for RestoreCas {
        fn drop(&mut self) {
            write_cas(&self.path, &self.bytes);
        }
    }

    let original_cas = std::fs::read(&cas_object).unwrap();
    assert!(!original_cas.is_empty());

    // P08 (success body): tamper CAS strictly after drop(material_proof) and before
    // the transport's final return fence. Full material validation must rerun and
    // withhold the successful body.
    {
        let _restore = RestoreCas {
            path: cas_object.clone(),
            bytes: original_cas.clone(),
        };
        let tamper_path = cas_object.clone();
        set_scoped_return_fence_hook_for_test(move || {
            assert!(
                !consumer_scope::has_request_material_proof_for_test(),
                "proof must already be dropped before return fence"
            );
            consumer_scope::reset_scope_path_counts_for_test();
            write_cas(&tamper_path, b"tampered-before-success-return-fence");
        });
        let blocked = handle_scoped_line_for_test(&ctx, &list_call).unwrap();
        assert_eq!(
            blocked.pointer("/result/isError"),
            Some(&Value::Bool(true)),
            "success body must be withheld by return fence: {blocked}"
        );
        let blocked_text = blocked
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or("");
        assert!(blocked_text.contains("PUBLICATION_CORRUPT"), "{blocked}");
        assert!(!blocked_text.contains("report.final"), "{blocked}");
        let (hot, full) = consumer_scope::scope_path_counts_for_test();
        assert_eq!(hot, 0, "return fence must not reuse hot path");
        assert!(full >= 1, "return fence must execute full material check");
        assert!(!consumer_scope::has_request_material_proof_for_test());
    }

    // P08 (business error body): tamper CAS strictly after drop(material_proof) and
    // before the else-branch return fence on an invalid-arguments tool error.
    {
        let _restore = RestoreCas {
            path: cas_object.clone(),
            bytes: original_cas.clone(),
        };
        let tamper_path = cas_object.clone();
        set_scoped_return_fence_hook_for_test(move || {
            assert!(!consumer_scope::has_request_material_proof_for_test());
            consumer_scope::reset_scope_path_counts_for_test();
            write_cas(&tamper_path, b"tampered-before-error-return-fence");
        });
        let bad_args_call = json!({
            "jsonrpc": "2.0",
            "id": 201,
            "method": "tools/call",
            "params": {"name": "artifact_publication_read", "arguments": {"publicationId": "missing"}}
        })
        .to_string();
        let blocked = handle_scoped_line_for_test(&ctx, &bad_args_call).unwrap();
        assert_eq!(
            blocked.pointer("/result/isError"),
            Some(&Value::Bool(true)),
            "{blocked}"
        );
        let blocked_text = blocked
            .pointer("/result/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or("");
        assert!(blocked_text.contains("PUBLICATION_CORRUPT"), "{blocked}");
        let (hot, full) = consumer_scope::scope_path_counts_for_test();
        assert_eq!(hot, 0, "error return fence must not reuse hot path");
        assert!(
            full >= 1,
            "error return fence must execute full material check"
        );
        assert!(!consumer_scope::has_request_material_proof_for_test());
    }

    // After CAS restoration, a subsequent legal call works cleanly.
    let recovered = handle_scoped_line_for_test(&ctx, &list_call).unwrap();
    assert_eq!(
        recovered.pointer("/result/isError"),
        Some(&Value::Bool(false)),
        "{recovered}"
    );
    assert!(!consumer_scope::has_request_material_proof_for_test());
    println!("scoped-line-proof-probe:passed");
}

/// Install only the already-verified publication read arguments and bytes in
/// the current worker fixture. The platform loop still executes its actual
/// trusted business tool after the job/lease gate; this is a small test input
/// table, not a hand-built lease or authority row.
pub(super) fn prepare_platform_read_crash(conn: &Connection, arguments: Value, expected: &str) {
    assert!(!expected.is_empty());
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS fixture_platform_read_meta (
            key TEXT PRIMARY KEY,value TEXT NOT NULL
        ); CREATE TABLE IF NOT EXISTS fixture_platform_read_request (
            sequence INTEGER PRIMARY KEY,body TEXT NOT NULL
        ); CREATE TABLE IF NOT EXISTS fixture_platform_read_result (
            id INTEGER PRIMARY KEY CHECK(id=1),isError INTEGER NOT NULL,body TEXT NOT NULL
        );",
    )
    .unwrap();
    conn.execute(
        "INSERT INTO fixture_platform_read_meta(key,value) VALUES('pending',?1)",
        [json!({"arguments":arguments,"expectedUtf8":expected}).to_string()],
    )
    .unwrap();
}

/// Runs in the real native worker's last suspended launch checkpoint.
pub(super) fn audit_if_requested(
    conn: &Connection,
    lease: &consumer_scope::Lease,
    data: &Path,
) -> Result<(), String> {
    let Some(mode) = MODE.with(Cell::get) else {
        return Ok(());
    };
    AUDITED.with(|s| s.set(s.get() + 1));
    let text: String = conn
        .query_row(
            "SELECT identityJson FROM execution_consumer_session_v1 WHERE sessionId=?1",
            [lease.session_id()],
            |r| r.get(0),
        )
        .unwrap();
    let identity: Value = serde_json::from_str(&text).unwrap();
    let run = &identity["run"];
    let project = run["projectId"].as_str().unwrap();
    let task = run["taskId"].as_str().unwrap();
    let attempt = run["attemptId"].as_str().unwrap();
    let receipt = identity["receipt"].as_str().unwrap();
    let ctx = ToolContext {
        project_id: Some(project.into()),
        data_dir: data.into(),
        execution_feature_id: Some(identity["feature"].as_str().unwrap().into()),
        session_id: Some(lease.session_id().into()),
    };
    assert!(ctx.execution_scope(conn).unwrap().is_some());
    consumer_scope::recheck_platform_if_managed(conn, &ctx).unwrap();
    assert!(
        ctx.clone().execution_scope(conn).unwrap().is_some(),
        "actual platform clone preserves the host lookup key"
    );
    assert!(identity["child"]["created"].as_u64().unwrap() > 0);
    assert!(identity["issuer"]["created"].as_u64().unwrap() > 0);
    let refuse_after = |sql: &str, p: &[&dyn rusqlite::ToSql]| {
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute(sql, p).unwrap();
        assert!(ctx.execution_scope(&tx).is_err(), "{sql}");
        assert!(
            consumer_scope::recheck_platform_if_managed(&tx, &ctx).is_err(),
            "{sql}"
        );
        tx.rollback().unwrap();
        assert!(ctx.execution_scope(conn).unwrap().is_some());
    };
    match mode {
        "identity" => {
            let ordinary = ToolContext {
                execution_feature_id: None,
                session_id: Some("ordinary-scope-fixture".into()),
                ..ctx.clone()
            };
            conn.execute(
                "INSERT INTO session(id,projectId,sessionRole)VALUES(?1,?2,'ordinary')",
                params![ordinary.session_id, project],
            )
            .unwrap();
            assert!(ordinary.execution_scope(conn).unwrap().is_none());
            let unbound = ToolContext {
                session_id: None,
                execution_feature_id: None,
                ..ctx.clone()
            };
            assert!(unbound.execution_scope(conn).unwrap().is_none());
            let naked = ToolContext {
                session_id: None,
                ..ctx.clone()
            };
            assert!(naked.execution_scope(conn).is_err());
            // Unverified executor creation does not inherit the real run.
            conn.execute("INSERT INTO session(id,projectId,featureId,sessionRole)VALUES('unverified-executor',?1,?2,'executor')",params![project,ctx.execution_feature_id]).unwrap();
            let naked = ToolContext {
                session_id: Some("unverified-executor".into()),
                ..ctx.clone()
            };
            assert!(naked.execution_scope(conn).is_err());
            crate::commands::platform_agent::audit_consumer_platform_round(&ctx, receipt);
            assert!(ctx.execution_scope(conn).unwrap().is_some());
            child_probe(&ctx, None, false);
            child_probe(&ctx, Some(lease.ticket()), true);
        }
        "stdio" => {
            let mut late = Command::new(std::env::current_exe().unwrap());
            late.env_clear();
            assert_eq!(
                lease.configure_stdio(conn, &mut late).err().as_deref(),
                Some("EXECUTION_SCOPE_NOT_AUTHORIZED")
            );
            assert!(late
                .get_envs()
                .all(|(key, _)| key != consumer_scope::TICKET_ENV));
            child_probe(&ctx, None, false);
            child_probe(&ctx, Some(&"0".repeat(64)), false);
            child_probe(&ctx, Some(lease.ticket()), true);
            let mut forged = identity.clone();
            forged["run"]["taskId"] = json!("forged-task");
            conn.execute(
                "UPDATE execution_consumer_session_v1 SET identityJson=?1 WHERE sessionId=?2",
                params![forged.to_string(), lease.session_id()],
            )
            .unwrap();
            child_probe(&ctx, Some(lease.ticket()), false);
            assert!(ctx.execution_scope(conn).is_err());
            conn.execute(
                "UPDATE execution_consumer_session_v1 SET identityJson=?1 WHERE sessionId=?2",
                params![text, lease.session_id()],
            )
            .unwrap();
            assert!(ctx.execution_scope(conn).unwrap().is_some());
        }
        "fence" => {
            refuse_after(
                "UPDATE execution_task SET fencingToken=fencingToken+1 WHERE id=?1",
                &[&task],
            );
            refuse_after(
                "UPDATE execution_task SET currentAttemptId=NULL WHERE id=?1",
                &[&task],
            );
            refuse_after(
                "UPDATE execution_attempt SET status='ended' WHERE id=?1",
                &[&attempt],
            );
            refuse_after(
                "UPDATE execution_attempt SET leaseUntil=0 WHERE id=?1",
                &[&attempt],
            );
            refuse_after(
                "UPDATE execution_attempt SET ownerId='forged' WHERE id=?1",
                &[&attempt],
            );
            refuse_after(
                "UPDATE execution_worker_receipt SET taskFence=taskFence+1 WHERE id=?1",
                &[&receipt],
            );
            refuse_after(
                "UPDATE execution_worker_receipt SET processIdentity='forged' WHERE id=?1",
                &[&receipt],
            );
        }
        "permission" => {
            let authorization = run["authorizationId"].as_str().unwrap();
            refuse_after(
                "UPDATE execution_plan_authorization SET revokedAt=1 WHERE id=?1",
                &[&authorization],
            );
            refuse_after(
                "UPDATE execution_plan_authorization SET expiresAt=1 WHERE id=?1",
                &[&authorization],
            );
            refuse_after(
                "UPDATE execution_plan_authorization SET source='model' WHERE id=?1",
                &[&authorization],
            );
            refuse_after(
                "UPDATE execution_plan SET planHash='changed' WHERE projectId=?1 AND taskId=?2",
                &[&project, &task],
            );
            refuse_after(
                "UPDATE execution_worker_receipt SET stopRequested=1 WHERE id=?1",
                &[&receipt],
            );
            refuse_after(
                "UPDATE execution_worker_receipt SET unknownSideEffects=1 WHERE id=?1",
                &[&receipt],
            );
            refuse_after(
                "UPDATE execution_task SET stopPending=1 WHERE id=?1",
                &[&task],
            );
            refuse_after("UPDATE execution_published_input_selection SET selectionHash='changed' WHERE successorStoryId='STORY-002'",&[]);
            // Replacement authorization never reauthorizes the original run.
            let tx = conn.unchecked_transaction().unwrap();
            tx.execute(
                "UPDATE execution_plan_authorization SET revokedAt=1 WHERE id=?1",
                [authorization],
            )
            .unwrap();
            let plan: String = tx
                .query_row(
                    "SELECT planId FROM execution_worker_receipt WHERE id=?1",
                    [receipt],
                    |r| r.get(0),
                )
                .unwrap();
            super::authorize_plan(
                &tx,
                &super::AuthorizePlanInput {
                    project_id: project.into(),
                    plan_id: plan,
                    actor_ref: "replacement-user".into(),
                    source: "user".into(),
                    scope: "task".into(),
                    expires_at: None,
                },
            )
            .unwrap();
            assert!(ctx.execution_scope(&tx).is_err());
            tx.rollback().unwrap();
        }
        "isolation" => {
            let count: i64 = conn
                .query_row(
                    "SELECT count(*) FROM execution_task WHERE projectId=?1 AND featureId=?2",
                    params![project, ctx.execution_feature_id],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(count >= 2, "multiple actual tasks share this Feature");
            conn.execute("INSERT INTO session SELECT 'forked-scope-fixture',projectId,title,cliId,providerId,modelId,draft,createdAt,updatedAt,featureId,featureTitle,featureSourceHash,sessionRole,runner,permissionMode FROM session WHERE id=?1",[lease.session_id()]).unwrap();
            let sibling = ToolContext {
                session_id: Some("forked-scope-fixture".into()),
                ..ctx.clone()
            };
            assert!(sibling.execution_scope(conn).is_err());
            child_probe(&sibling, Some(lease.ticket()), false);
            let outside = ToolContext {
                project_id: Some("other".into()),
                ..ctx.clone()
            };
            assert!(outside.execution_scope(conn).is_err());
            child_probe(&outside, Some(lease.ticket()), false);
            refuse_after(
                "UPDATE session SET featureSourceHash='changed' WHERE id=?1",
                &[&lease.session_id()],
            );
            refuse_after(
                "UPDATE session SET sessionRole='ordinary' WHERE id=?1",
                &[&lease.session_id()],
            );
            refuse_after(
                "UPDATE session SET permissionMode='full' WHERE id=?1",
                &[&lease.session_id()],
            );
            refuse_after(
                "UPDATE project SET rootUri='D:/definitely-missing-scope-root' WHERE id=?1",
                &[&project],
            );
            let other = Connection::open_in_memory().unwrap();
            assert!(ctx.execution_scope(&other).is_err());
        }
        "proof-hot" => {
            // This starts from the actual activated worker identity and runs the
            // initial full gate before exercising the request-local proof.
            assert!(!consumer_scope::has_request_material_proof_for_test());
            let proof = consumer_scope::RequestMaterialProof::start(conn, &ctx).unwrap();
            assert!(consumer_scope::has_request_material_proof_for_test());
            consumer_scope::reset_scope_path_counts_for_test();
            assert!(ctx.execution_scope(conn).unwrap().is_some());
            assert_eq!(consumer_scope::scope_path_counts_for_test(), (1, 0));
            assert!(consumer_scope::RequestMaterialProof::start(conn, &ctx).is_err());
            assert!(ctx.execution_scope(conn).unwrap().is_some());

            let hot_refuse = |sql: &str, values: &[&dyn rusqlite::ToSql]| {
                let tx = conn.unchecked_transaction().unwrap();
                tx.execute(sql, values).unwrap();
                assert!(
                    ctx.execution_scope(&tx).is_err(),
                    "warm proof must recheck: {sql}"
                );
                tx.rollback().unwrap();
                assert!(ctx.execution_scope(conn).unwrap().is_some());
            };
            let authorization = run["authorizationId"].as_str().unwrap();
            hot_refuse(
                "UPDATE execution_plan_authorization SET revokedAt=1 WHERE id=?1",
                &[&authorization],
            );
            hot_refuse(
                "UPDATE execution_attempt SET leaseUntil=0 WHERE id=?1",
                &[&attempt],
            );
            hot_refuse(
                "UPDATE execution_task SET fencingToken=fencingToken+1 WHERE id=?1",
                &[&task],
            );
            hot_refuse(
                "UPDATE execution_attempt SET ownerId='held-proof-forged' WHERE id=?1",
                &[&attempt],
            );
            hot_refuse(
                "UPDATE execution_worker_receipt SET processIdentity='held-proof-forged' WHERE id=?1",
                &[&receipt],
            );
            hot_refuse(
                "UPDATE execution_worker_receipt SET stopRequested=1 WHERE id=?1",
                &[&receipt],
            );
            hot_refuse(
                "UPDATE execution_worker_receipt SET unknownSideEffects=1 WHERE id=?1",
                &[&receipt],
            );
            hot_refuse(
                "UPDATE execution_task SET stopPending=1 WHERE id=?1",
                &[&task],
            );
            hot_refuse(
                "UPDATE execution_attempt SET runnerEpoch='held-proof-forged' WHERE id=?1",
                &[&attempt],
            );
            hot_refuse(
                "UPDATE execution_plan_authorization SET expiresAt=1 WHERE id=?1",
                &[&authorization],
            );
            // Warm proof must also reject original-authorization replacement.
            {
                let tx = conn.unchecked_transaction().unwrap();
                tx.execute(
                    "UPDATE execution_plan_authorization SET revokedAt=1 WHERE id=?1",
                    [authorization],
                )
                .unwrap();
                let plan: String = tx
                    .query_row(
                        "SELECT planId FROM execution_worker_receipt WHERE id=?1",
                        [receipt],
                        |r| r.get(0),
                    )
                    .unwrap();
                super::authorize_plan(
                    &tx,
                    &super::AuthorizePlanInput {
                        project_id: project.into(),
                        plan_id: plan,
                        actor_ref: "held-proof-replacement".into(),
                        source: "user".into(),
                        scope: "task".into(),
                        expires_at: None,
                    },
                )
                .unwrap();
                assert!(ctx.execution_scope(&tx).is_err());
                tx.rollback().unwrap();
                assert!(ctx.execution_scope(conn).unwrap().is_some());
            }

            let mut mixed = ctx.clone();
            mixed.project_id = Some("other-project".into());
            assert!(consumer_scope::scope_for(conn, &mixed).is_err());
            mixed = ctx.clone();
            mixed.execution_feature_id = Some("other-feature".into());
            assert!(consumer_scope::scope_for(conn, &mixed).is_err());
            mixed = ctx.clone();
            mixed.session_id = Some("other-session".into());
            assert!(consumer_scope::scope_for(conn, &mixed).is_err());
            let other_db = Connection::open_in_memory().unwrap();
            assert!(ctx.execution_scope(&other_db).is_err());

            // A replacement of Held A must not be accepted by a proof minted
            // from A, and a fresh mint must fail while B is installed.
            let previous = consumer_scope::replace_held_session_for_test(&ctx).unwrap();
            assert!(consumer_scope::scope_for(conn, &ctx).is_err());
            consumer_scope::restore_held_session_for_test(&ctx, previous).unwrap();
            assert!(ctx.execution_scope(conn).unwrap().is_some());

            // P07: two OS threads with real valid context keep TLS proofs strictly
            // isolated: thread B must not share A's hot path, and dropping A's proof
            // must not clear or affect B's active proof.
            {
                use std::sync::{Arc, Barrier};
                let b_minted = Arc::new(Barrier::new(2));
                let a_dropped = Arc::new(Barrier::new(2));
                let ctx_b = ctx.clone();
                let db_path = data.join("db/workbench.db");
                let b_minted_child = Arc::clone(&b_minted);
                let a_dropped_child = Arc::clone(&a_dropped);
                let thread_b = std::thread::spawn(move || {
                    let conn_b = Connection::open(&db_path).unwrap();
                    conn_b
                        .busy_timeout(std::time::Duration::from_secs(5))
                        .unwrap();
                    assert!(
                        !consumer_scope::has_request_material_proof_for_test(),
                        "thread B must not observe thread A's TLS proof"
                    );
                    consumer_scope::reset_scope_path_counts_for_test();
                    assert!(ctx_b.execution_scope(&conn_b).unwrap().is_some());
                    assert_eq!(
                        consumer_scope::scope_path_counts_for_test(),
                        (0, 1),
                        "thread B must execute full scope while A holds proof"
                    );
                    let mut wrong = ctx_b.clone();
                    wrong.project_id = Some("other-project-thread-b".into());
                    assert!(consumer_scope::scope_for(&conn_b, &wrong).is_err());

                    let proof_b =
                        consumer_scope::RequestMaterialProof::start(&conn_b, &ctx_b).unwrap();
                    assert!(consumer_scope::has_request_material_proof_for_test());
                    b_minted_child.wait();
                    a_dropped_child.wait();
                    assert!(
                        consumer_scope::has_request_material_proof_for_test(),
                        "dropping thread A's proof must not clear thread B's proof"
                    );
                    consumer_scope::reset_scope_path_counts_for_test();
                    assert!(ctx_b.execution_scope(&conn_b).unwrap().is_some());
                    assert_eq!(consumer_scope::scope_path_counts_for_test(), (1, 0));
                    drop(proof_b);
                    assert!(!consumer_scope::has_request_material_proof_for_test());
                    consumer_scope::reset_scope_path_counts_for_test();
                    assert!(ctx_b.execution_scope(&conn_b).unwrap().is_some());
                    assert_eq!(consumer_scope::scope_path_counts_for_test(), (0, 1));
                });
                b_minted.wait();
                drop(proof);
                assert!(!consumer_scope::has_request_material_proof_for_test());
                a_dropped.wait();
                thread_b.join().unwrap();
            }

            consumer_scope::reset_scope_path_counts_for_test();
            assert!(ctx.execution_scope(conn).unwrap().is_some());
            assert_eq!(
                consumer_scope::scope_path_counts_for_test(),
                (0, 1),
                "after dropping proof, next scope must return to full validation"
            );
            let previous = consumer_scope::replace_held_session_for_test(&ctx).unwrap();
            assert!(consumer_scope::RequestMaterialProof::start(conn, &ctx).is_err());
            consumer_scope::restore_held_session_for_test(&ctx, previous).unwrap();

            fn remint(conn: &Connection, ctx: &ToolContext) {
                assert!(!consumer_scope::has_request_material_proof_for_test());
                let proof = consumer_scope::RequestMaterialProof::start(conn, ctx).unwrap();
                assert!(consumer_scope::has_request_material_proof_for_test());
                assert!(ctx.execution_scope(conn).unwrap().is_some());
                drop(proof);
                assert!(!consumer_scope::has_request_material_proof_for_test());
            }
            fn return_error(conn: &Connection, ctx: &ToolContext) -> Result<(), String> {
                let _proof = consumer_scope::RequestMaterialProof::start(conn, ctx)?;
                Err("fixture-error-after-proof".into())
            }
            fn return_none(
                conn: &Connection,
                ctx: &ToolContext,
            ) -> Option<consumer_scope::RequestMaterialProof> {
                let _proof = consumer_scope::RequestMaterialProof::start(conn, ctx).unwrap();
                None
            }
            assert!(return_error(conn, &ctx).is_err());
            remint(conn, &ctx);
            assert!(return_none(conn, &ctx).is_none());
            remint(conn, &ctx);
            let panic_result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _proof = consumer_scope::RequestMaterialProof::start(conn, &ctx).unwrap();
                panic!("fixture-panic-after-proof");
            }));
            assert!(panic_result.is_err());
            remint(conn, &ctx);

            // P05 + P08: exercise real managed handle_scoped_line (invalid tool names,
            // missing/null ids, and post-drop full return fence on both success and
            // business-error bodies) in a real admitted stdio subprocess.
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS capability(kind TEXT,name TEXT,enabled INTEGER,PRIMARY KEY(kind,name));
                 CREATE TABLE IF NOT EXISTS setting_default(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));",
            )
            .unwrap();
            let consumption_json: String = conn
                .query_row(
                    "SELECT payloadJson FROM execution_published_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 LIMIT 1",
                    params![project, task],
                    |r| r.get(0),
                )
                .unwrap();
            let consumption: Value = serde_json::from_str(&consumption_json).unwrap();
            let file_sha = consumption["artifactEntries"][0]["sha256"]
                .as_str()
                .unwrap()
                .trim_start_matches("sha256:");
            let project_hex = {
                use sha2::{Digest, Sha256};
                format!("{:x}", Sha256::digest(project.as_bytes()))
            };
            let cas_object = PathBuf::from(identity["store_root"].as_str().unwrap())
                .join(project_hex)
                .join("objects")
                .join(file_sha);
            assert!(cas_object.is_file(), "missing CAS object: {cas_object:?}");
            scoped_line_proof_probe(&ctx, lease.ticket(), &cas_object);
        }
        "restart" => {
            // Actual host recovery invalidates the real attempt. The subsequent
            // last recheck must prevent resuming the already suspended child.
            super::recover_host(conn).unwrap();
            assert!(ctx.execution_scope(conn).is_err());
            child_probe(&ctx, Some(lease.ticket()), false);
        }
        PLATFORM_READ_CRASH => {
            crate::commands::platform_agent::audit_consumer_publication_read_and_exit(
                conn, &ctx, receipt,
            );
            panic!("read-and-crash fixture returned without terminating its process");
        }
        _ => unreachable!(),
    }
    println!("host-scope-audit:{mode}:passed");
    if mode == "restart" {
        lease.recheck(conn)?;
    }
    Ok(())
}

pub(super) const PLATFORM_READ_CRASH: &str = "platform-read-crash";
const PLATFORM_READ_EXIT_CODE: i32 = 86;
const PLATFORM_READ_TEST: &str =
    "commands::execution::worker::consumer_scope_tests::platform_read_worker_hard_exit_and_two_new_process_recoveries";

/// Exercises the real claim/plan/install/Job/lease path. The writer owns one
/// disposable directory; each crash/recovery process inherits only its path.
#[cfg(windows)]
#[test]
fn platform_read_worker_hard_exit_and_two_new_process_recoveries() {
    use std::{
        fs,
        process::{Command, Stdio},
    };

    const ROOT_ENV: &str = "NC25_PLATFORM_READ_ROOT";
    const DB_ENV: &str = "NC25_PLATFORM_READ_DB";
    const STAGE_ENV: &str = "NC25_PLATFORM_READ_STAGE";
    fn child(test: &str, root: &Path, db: &Path, stage: &str) -> std::process::Output {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", test, "--nocapture", "--test-threads=1"])
            .env(ROOT_ENV, root)
            .env(DB_ENV, db)
            .env(STAGE_ENV, stage)
            .env("TEMP", root)
            .env("TMP", root)
            .env_remove("NESTCRAFT_SCOPE_TEST_CHILD")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(90);
        while child.try_wait().unwrap().is_none() {
            if std::time::Instant::now() >= deadline {
                // Closing the fixture host also closes its kill-on-close Job.
                let _ = child.kill();
                let output = child.wait_with_output().unwrap();
                panic!(
                    "{stage} timed out; stdout={} stderr={}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                );
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        child.wait_with_output().unwrap()
    }

    if let (Ok(root), Some(db), Ok(stage)) = (
        std::env::var(ROOT_ENV),
        std::env::var_os(DB_ENV),
        std::env::var(STAGE_ENV),
    ) {
        let root = Path::new(&root);
        let db = Path::new(&db);
        match stage.as_str() {
            "crash" => run(PLATFORM_READ_CRASH),
            "reopen-1" | "reopen-2" => {
                crate::commands::platform_agent::verify_consumer_publication_read_recovery(
                    root,
                    db,
                    stage.as_str(),
                );
            }
            _ => panic!("unexpected platform read stage: {stage}"),
        }
        // A valid crash child cannot return; recovery children complete here.
        return;
    }

    let root = std::env::temp_dir().join(crate::models::new_id("nc25-platform-read"));
    assert!(!root.exists());
    fs::create_dir_all(&root).unwrap();
    let cleanup = root.clone();
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            fn writable(path: &Path) {
                let Ok(entries) = std::fs::read_dir(path) else {
                    return;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                        writable(&path);
                    } else if let Ok(meta) = entry.metadata() {
                        let mut permissions = meta.permissions();
                        if permissions.readonly() {
                            permissions.set_readonly(false);
                            let _ = std::fs::set_permissions(&path, permissions);
                        }
                    }
                }
            }
            writable(&self.0);
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let cleanup = Cleanup(cleanup);
    let db = root.join("platform-read-worker/db/workbench.db");
    let crashed = child(PLATFORM_READ_TEST, &root, &db, "crash");
    assert_eq!(
        crashed.status.code(),
        Some(PLATFORM_READ_EXIT_CODE),
        "worker child did not hard-exit after the second model request; stdout={} stderr={}",
        String::from_utf8_lossy(&crashed.stdout),
        String::from_utf8_lossy(&crashed.stderr)
    );
    assert!(db.is_file());
    for stage in ["reopen-1", "reopen-2"] {
        let reopened = child(PLATFORM_READ_TEST, &root, &db, stage);
        assert!(
            reopened.status.success(),
            "{stage}: stdout={} stderr={}",
            String::from_utf8_lossy(&reopened.stdout),
            String::from_utf8_lossy(&reopened.stderr)
        );
    }
    drop(cleanup);
    assert!(
        !root.exists(),
        "fixture parent must remove its own system temp files"
    );
}

pub(super) fn audit_after_exit(conn: &Connection, data: &Path, receipt: &str) {
    if MODE.with(Cell::get) != Some("identity") {
        return;
    }
    let ctx = conn.query_row("SELECT s.id,s.projectId,s.featureId FROM session s JOIN execution_consumer_session_v1 cs ON cs.sessionId=s.id WHERE cs.receiptId=?1",
        [receipt], |row| Ok(ToolContext {session_id:row.get(0)?,project_id:row.get(1)?,execution_feature_id:row.get(2)?,data_dir:data.to_path_buf()})).unwrap();
    assert!(ctx.execution_scope(conn).is_err());
    assert!(consumer_scope::recheck_platform_if_managed(conn, &ctx).is_err());
    println!("host-scope-audit:normal-exit:passed");
}
