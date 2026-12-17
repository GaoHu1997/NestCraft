//! Isolated DB/files and localhost memory SSH only. No product DB or credentials.
use super::*;

struct Fixture {
    previous: Option<Connection>,
    runners: std::collections::BTreeMap<String, RunnerRelease>,
    root: PathBuf,
    bound: BoundDeployment,
}
impl Fixture {
    fn new() -> Self {
        Self::with_file_db(false)
    }
    fn with_file_db(file: bool) -> Self {
        let root = std::env::temp_dir().join(crate::models::new_id("deployment-adapter"));
        std::fs::create_dir_all(root.join("dist")).unwrap();
        std::fs::write(root.join("dist/app"), b"frozen application fixture").unwrap();
        let c = if file {
            Connection::open(root.join("restart.db"))
        } else {
            Connection::open_in_memory()
        }
        .unwrap();
        c.execute_batch(r#"
          CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT,rootUri TEXT);
          CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,serverId TEXT,permissionMode TEXT,sessionRole TEXT,runner TEXT,title TEXT,featureId TEXT);
          INSERT INTO session VALUES('s','p','h','limited','ordinary','fixture','Fixture',NULL);
          CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));
          CREATE TABLE server_host(id TEXT PRIMARY KEY,name TEXT,host TEXT,port INTEGER,username TEXT,authType TEXT);
          INSERT INTO server_host VALUES('h','Fixture','192.0.2.17',22,'deploy','none');
          CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);
        "#).unwrap();
        c.execute(
            "INSERT INTO project VALUES('p','Fixture',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        crate::ssh::trust::migrate(&c).unwrap();
        c.execute("INSERT INTO ssh_host_trust VALUES(?1,'192.0.2.17',22,'deploy','fixture-fingerprint',1,'r1')",[r#"["192.0.2.17",22,"deploy"]"#]).unwrap();
        migrate(&c).unwrap();
        let previous = crate::db::conn().unwrap().replace(c);
        // Only cfg(test) can construct this ELF-format vector. Never a product runner.
        let bytes = b"\x7fELFisolated test vector, not executable".to_vec();
        let runner = RunnerRelease {
            hash: sha(&bytes),
            bytes,
            architecture: "x86_64".into(),
        };
        let mut registry = RUNNERS.get_or_init(Default::default).lock().unwrap();
        let runners = std::mem::take(&mut *registry);
        registry.insert(runner.hash.clone(), runner);
        drop(registry);
        let bound = BoundDeployment::from_ai_host_binding(&tool_context(), "h").unwrap();
        Self {
            previous,
            runners,
            root,
            bound,
        }
    }
    fn sql(&self, sql: &str) {
        crate::db::conn()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }
    fn count(&self, table: &str) -> i64 {
        crate::db::conn()
            .unwrap()
            .as_ref()
            .unwrap()
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
    fn spec(&self) -> DeploymentSpecV2 {
        serde_json::from_str(include_str!("testdata/server-deployment-spec.json")).unwrap()
    }
    fn prepare(&self) -> Value {
        prepare_software_deployment_for_ai(&self.bound, "adapter-op", self.spec()).unwrap()
    }
    fn job(&self) -> (String, FrozenManifest) {
        let p = self.prepare();
        let id = p["planId"].as_str().unwrap().to_string();
        let g = crate::db::conn().unwrap();
        let c = g.as_ref().unwrap();
        let (m, hash, _) = stored(c, "p", &id).unwrap();
        c.execute("INSERT INTO tool_approval(id,hostId,command,status,createdAt) VALUES('fixture-approval','h','synthetic original job','dispatched',1)",[]).unwrap();
        let b = RunBinding {
            schema_version: 1,
            job_id: "fixture-job".into(),
            plan_id: id.clone(),
            remote_run_id: "fixture-run".into(),
            release_id: m.spec.release_id.clone(),
            manifest_hash: hash.clone(),
            target_hash: m.target_hash.clone(),
            instance_nonce: "a".repeat(64),
            runner_hash: m.runner_hash.clone(),
        };
        c.execute("INSERT INTO server_deployment_job(job_id,plan_id,approval_id,project_id,session_id,host_id,target_hash,manifest_hash,runner_hash,remote_run_id,instance_nonce,canonical_root,binding_json,state,observation,revision,started_at) VALUES(?1,?2,'fixture-approval','p','s','h',?3,?4,?5,?6,?7,?8,?9,'unknown','lost',1,1)",params![b.job_id,id,m.target_hash,hash,m.runner_hash,b.remote_run_id,b.instance_nonce,m.spec.remote_root,serde_json::to_string(&b).unwrap()]).unwrap();
        c.execute(
            "UPDATE server_managed_plan SET status='dispatched' WHERE id=?1",
            [&id],
        )
        .unwrap();
        (id, m)
    }
    fn persisted_job(&self, plan: &str) -> Job {
        let g = crate::db::conn().unwrap();
        job(g.as_ref().unwrap(), &self.bound, plan).unwrap()
    }
    fn desktop(&self) -> BoundDeployment {
        let g = crate::db::conn().unwrap();
        gui::test_bound_desktop(g.as_ref().unwrap(), "h", "s")
    }
    fn ticket(&self, plan: &Value, connection: Arc<SshConnection>) -> DispatchTicket {
        let g = crate::db::conn().unwrap();
        let c = g.as_ref().unwrap();
        let now = time();
        let id = super::super::approvals::request_software_deployment_approval_scoped(
            c,
            "h",
            plan["planId"].as_str().unwrap(),
            plan["manifestHash"].as_str().unwrap(),
            &tool_context(),
        )
        .unwrap();
        let frozen =
            super::super::approvals::claim_and_freeze(c, &id, now, "fixture-epoch").unwrap();
        super::super::approvals::issue_deployment_ticket(
            c,
            &id,
            "fixture-epoch",
            frozen,
            connection,
            now,
        )
        .unwrap()
    }
}
fn tool_context() -> crate::commands::ai_tools::ToolContext {
    crate::commands::ai_tools::ToolContext {
        project_id: Some("p".into()),
        data_dir: std::env::temp_dir(),
        execution_feature_id: None,
        session_id: Some("s".into()),
    }
}
const DISABLE_AI: &str =
    "INSERT OR REPLACE INTO setting_default VALUES('global','aiTools.enabled','0')";
impl Drop for Fixture {
    fn drop(&mut self) {
        disconnect();
        originals().unwrap().clear();
        if let Ok(mut slot) = crate::db::conn() {
            *slot = self.previous.take();
        }
        *RUNNERS.get_or_init(Default::default).lock().unwrap() = std::mem::take(&mut self.runners);
        // Keep fixture bytes as evidence; the helper owns the isolated temp tree.
    }
}

#[test]
fn managed_release_registers_before_real_prepare_without_remote_io() {
    // `release::initialize_once` and RUNNERS are process-wide. Other lib tests
    // (for example the CR-111 write-chain test) legitimately initialize the
    // pinned release first, so this observation must start from a clean test
    // process instead of clearing RUNNERS behind an already-consumed OnceLock.
    let module = module_path!().split_once("::").unwrap().1;
    let child =
        format!("{module}::managed_release_registers_before_real_prepare_without_remote_io_child");
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &child, "--nocapture"])
        .env("NESTCRAFT_TEST_ADAPTER_RELEASE_CHILD", "1")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "isolated release prepare child:\nstdout={}\nstderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("1 passed"),
        "child filter did not execute exactly the release prepare child: {child}"
    );
}

#[test]
fn managed_release_registers_before_real_prepare_without_remote_io_child() {
    if std::env::var_os("NESTCRAFT_TEST_ADAPTER_RELEASE_CHILD").is_none() {
        return;
    }
    let f = Fixture::new();
    RUNNERS.get().unwrap().lock().unwrap().clear();
    assert!(!std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .join("managed-runner-release")
        .exists());
    release::initialize_host(crate::storage_layout::StartupMode::Smoke { keep_db: true });
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
    release::initialize_host(crate::storage_layout::StartupMode::Product);
    release::initialize_host(crate::storage_layout::StartupMode::Product);
    let plan = f.prepare();
    let elf = include_bytes!("../../managed-runner-release/nestcraft-deployment-runner");
    assert_eq!(plan["manifest"]["runnerHash"], sha(elf));
    assert_eq!(RUNNERS.get().unwrap().lock().unwrap().len(), 1);
    let runner = runner_for(&sha(elf)).unwrap();
    assert_eq!(runner.bytes.as_slice(), &elf[..]);
    assert_eq!(runner.architecture, "x86_64");
    assert_eq!(plan["status"], "prepared");
    assert_eq!(f.prepare()["planId"], plan["planId"]);
    assert_eq!(f.count("server_managed_plan"), 1);
    assert!(!crate::ssh::is_connected("h"));
}
#[test]
fn ai_prepare_freezes_bytes_and_is_idempotent_without_connection() {
    let f = Fixture::new();
    let a = f.prepare();
    assert_eq!(a["status"], "prepared");
    assert_eq!(a["needsApproval"], true);
    assert!(!crate::ssh::is_connected("h"));
    assert_eq!(f.prepare()["planId"], a["planId"]);
    assert_eq!(f.count("server_managed_plan"), 1);
    assert_eq!(f.count("server_deployment_artifact"), 1);
    std::fs::write(f.root.join("dist/app"), b"changed source").unwrap();
    assert_eq!(
        prepare_software_deployment_for_ai(&f.bound, "adapter-op", f.spec()).unwrap_err(),
        "operation_conflict"
    );
    let g = crate::db::conn().unwrap();
    let c = g.as_ref().unwrap();
    let bytes: Vec<u8> = c
        .query_row("SELECT payload FROM server_deployment_artifact", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(bytes, b"frozen application fixture");
}
#[test]
fn prepare_each_legacy_status_and_new_switch_blocks_freeze() {
    for tool in [
        "workbench.server_prepare_deploy",
        "workbench.server_prepare_software_deployment",
        "workbench.server_operation_status",
    ] {
        let f = Fixture::new();
        f.sql(&format!("INSERT INTO capability VALUES('tool','{tool}',0)"));
        assert_eq!(
            prepare_software_deployment_for_ai(&f.bound, "adapter-op", f.spec()).unwrap_err(),
            "tool_disabled"
        );
        assert_eq!(f.count("server_managed_plan"), 0);
        assert_eq!(f.count("server_deployment_artifact"), 0);
    }
}
#[test]
fn freeze_transaction_revocation_rolls_back_plan_and_payload() {
    for tool in [
        "workbench.server_prepare_deploy",
        "workbench.server_prepare_software_deployment",
        "workbench.server_operation_status",
    ] {
        let f = Fixture::new();
        // Real SQLite trigger revokes during the same IMMEDIATE freeze transaction.
        f.sql(&format!("CREATE TRIGGER revoke_during_freeze AFTER INSERT ON server_managed_plan BEGIN INSERT INTO capability VALUES('tool','{tool}',0); END;"));
        assert_eq!(
            prepare_software_deployment_for_ai(&f.bound, "adapter-op", f.spec()).unwrap_err(),
            "tool_disabled"
        );
        assert_eq!(f.count("server_managed_plan"), 0);
        assert_eq!(f.count("server_deployment_artifact"), 0);
        assert_eq!(f.count("capability"), 0);
    }
}
#[test]
fn global_gate_and_both_feature_sources_reject_new_ai_writes() {
    let f = Fixture::new();
    f.sql(DISABLE_AI);
    assert_eq!(
        prepare_software_deployment_for_ai(&f.bound, "blocked", f.spec()).unwrap_err(),
        "tool_disabled"
    );
    assert_eq!(f.count("server_managed_plan"), 0);
    assert_eq!(f.count("server_deployment_artifact"), 0);
    f.sql("DELETE FROM setting_default");
    let mut feature_context = tool_context();
    feature_context.execution_feature_id = Some("FEAT-016".into());
    assert!(
        matches!(BoundDeployment::from_ai_host_binding(&feature_context, "h"), Err(e) if e == "deployment_scope_denied")
    );
    let read = BoundDeployment::from_host_binding("p", "s", "h").unwrap();
    assert_eq!(
        prepare_software_deployment_for_ai(&read, "blocked", f.spec()).unwrap_err(),
        "deployment_write_origin_required"
    );
    f.sql("UPDATE session SET featureId='FEAT-016'");
    assert_eq!(
        prepare_software_deployment_for_ai(&f.bound, "blocked", f.spec()).unwrap_err(),
        "deployment_scope_denied"
    );
    f.sql("UPDATE session SET featureId=NULL");
    f.sql("DROP TABLE setting_default");
    assert_eq!(
        prepare_software_deployment_for_ai(&f.bound, "blocked", f.spec()).unwrap_err(),
        "deployment_ai_gate_unavailable"
    );
    assert_eq!(f.count("server_managed_plan"), 0);
}
#[test]
fn global_gate_rolls_back_freeze_and_never_blocks_a_typed_gui_approval() {
    let f = Fixture::new();
    f.sql(&format!("CREATE TRIGGER ai_during_freeze AFTER INSERT ON server_managed_plan BEGIN {DISABLE_AI}; END;"));
    assert_eq!(
        prepare_software_deployment_for_ai(&f.bound, "blocked", f.spec()).unwrap_err(),
        "tool_disabled"
    );
    assert_eq!(f.count("server_managed_plan"), 0);
    assert_eq!(f.count("server_deployment_artifact"), 0);
    assert_eq!(f.count("setting_default"), 0);
    let desktop = f.desktop();
    f.sql(DISABLE_AI);
    let plan = prepare_with_registered_runner(&desktop, "gui", f.spec()).unwrap();
    let id = plan["planId"].as_str().unwrap();
    assert_eq!(
        request_bound_approval(&f.bound, id).unwrap_err(),
        "deployment_gui_lease_required"
    );
    assert_eq!(f.count("tool_approval"), 0);
    let approved = request_bound_approval(&desktop, id).unwrap()["requestId"].clone();
    assert!(approved.as_str().is_some());
    assert_eq!(
        request_bound_approval(&desktop, id).unwrap()["requestId"],
        approved
    );
    assert_eq!(f.count("tool_approval"), 1);
    assert_eq!(f.count("server_deployment_job"), 0);
    {
        let g = crate::db::conn().unwrap();
        let c = g.as_ref().unwrap();
        let lease = desktop.gui_lease().unwrap();
        assert_eq!(
            gui::check_lease_scope(c, lease, "p", "other-session", "h").unwrap_err(),
            "scope_mismatch"
        );
    }
    // A committed pending request is still subject to the existing user decision and ticket.
}
#[test]
fn no_registered_runner_never_reports_prepared() {
    let f = Fixture::new();
    RUNNERS.get().unwrap().lock().unwrap().clear();
    assert_eq!(
        prepare_software_deployment_for_ai(&f.bound, "adapter-op", f.spec()).unwrap_err(),
        "runner_release_unavailable_or_ambiguous"
    );
    assert_eq!(f.count("server_managed_plan"), 0);
}
#[test]
fn ordinary_role_scope_and_all_write_modes_rechecked_before_arc_lookup() {
    for change in [
        "UPDATE session SET permissionMode='readonly'",
        "UPDATE session SET permissionMode='plan'",
        "UPDATE session SET permissionMode='unknown'",
        "UPDATE session SET sessionRole='executor'",
        "UPDATE session SET projectId='foreign'",
        "UPDATE session SET serverId='foreign'",
        "DELETE FROM session",
        "DELETE FROM project",
    ] {
        let f = Fixture::new();
        let (id, _) = f.job();
        f.sql(change);
        for result in [
            reconcile_bound_original(&f.bound, &id, 1),
            cancel_bound_original(&f.bound, &id, 1),
        ] {
            let e = result.unwrap_err();
            assert_ne!(e, "original_connection_unavailable", "{change}");
        }
        assert_eq!(f.count("server_deployment_job"), 1);
    }
}
#[test]
fn independent_operation_and_status_switches_block_both_adapters() {
    for tool in [
        "workbench.server_reconcile_deployment",
        "workbench.server_cancel_deployment",
        "workbench.server_operation_status",
    ] {
        let f = Fixture::new();
        let (id, _) = f.job();
        f.sql(&format!("INSERT INTO capability VALUES('tool','{tool}',0)"));
        if tool != "workbench.server_cancel_deployment" {
            assert_eq!(
                reconcile_bound_original(&f.bound, &id, 1).unwrap_err(),
                "tool_disabled"
            );
        }
        if tool != "workbench.server_reconcile_deployment" {
            assert_eq!(
                cancel_bound_original(&f.bound, &id, 1).unwrap_err(),
                "tool_disabled"
            );
        }
    }
}
#[test]
fn missing_original_arc_is_explicit_and_never_changes_job_or_reconnects() {
    let f = Fixture::new();
    let (id, _) = f.job();
    assert_eq!(
        reconcile_bound_original(&f.bound, &id, 1).unwrap_err(),
        "original_connection_unavailable"
    );
    assert_eq!(
        cancel_bound_original(&f.bound, &id, 1).unwrap_err(),
        "original_connection_unavailable"
    );
    let g = crate::db::conn().unwrap();
    let c = g.as_ref().unwrap();
    let j = job(c, &f.bound, &id).unwrap();
    assert_eq!(j.state, "unknown");
    assert_eq!(j.revision, 1);
    assert!(j.cancel.is_none());
    assert!(!crate::ssh::is_connected("h"));
}
#[test]
fn revision_and_terminal_cancel_are_rejected_before_connection_lookup() {
    let f = Fixture::new();
    let (id, _) = f.job();
    for result in [
        reconcile_bound_original(&f.bound, &id, 2),
        cancel_bound_original(&f.bound, &id, 2),
    ] {
        assert_eq!(result.unwrap_err(), "revision_or_terminal_conflict");
    }
    f.sql("UPDATE server_deployment_job SET state='succeeded'");
    assert_eq!(
        cancel_bound_original(&f.bound, &id, 1).unwrap_err(),
        "revision_or_terminal_conflict"
    );
}
#[test]
fn trust_target_epoch_or_manifest_changes_are_rejected_without_io() {
    for change in [
        "DELETE FROM ssh_host_trust",
        "UPDATE ssh_host_trust SET fingerprint='changed'",
        "UPDATE ssh_host_trust SET revision='r2'",
        "INSERT INTO server_operation_epoch VALUES('h',1)",
        "UPDATE server_host SET host='192.0.2.18'",
        "DELETE FROM server_host",
        "UPDATE server_managed_plan SET manifestHash='tampered'",
    ] {
        let f = Fixture::new();
        let (id, _) = f.job();
        f.sql(change);
        for result in [
            reconcile_bound_original(&f.bound, &id, 1),
            cancel_bound_original(&f.bound, &id, 1),
        ] {
            assert_ne!(
                result.unwrap_err(),
                "original_connection_unavailable",
                "{change}"
            );
        }
    }
}

// Existing memory SSH peer accepts a fixed synthetic password; it exposes no host filesystem.
fn local_connection(
    f: &Fixture,
) -> (
    Arc<SshConnection>,
    crate::ssh::sftp_fixture::Observation,
    u16,
    String,
) {
    let rt = super::super::ai_ssh_runtime().unwrap();
    let (port, _, observation) =
        rt.block_on(crate::ssh::sftp_fixture::start_observed(Duration::ZERO));
    let fingerprint = rt
        .block_on(crate::ssh::probe_host_key("127.0.0.1", port))
        .unwrap();
    f.sql(&format!("UPDATE server_host SET host='127.0.0.1',port={port},username='smoke'; DELETE FROM ssh_host_trust;"));
    let g = crate::db::conn().unwrap();
    let c = g.as_ref().unwrap();
    let key = serde_json::to_string(&json!(["127.0.0.1", port, "smoke"])).unwrap();
    c.execute(
        "INSERT INTO ssh_host_trust VALUES(?1,'127.0.0.1',?2,'smoke',?3,1,'r1')",
        params![key, port, fingerprint],
    )
    .unwrap();
    drop(g);
    let connection = connect_as("h", port, &fingerprint);
    (connection, observation, port, fingerprint)
}
fn connect_as(registry: &str, port: u16, fingerprint: &str) -> Arc<SshConnection> {
    let rt = super::super::ai_ssh_runtime().unwrap();
    let auth = super::super::HostAuth::Password {
        password: "smoke-pass".into(),
    };
    rt.block_on(crate::ssh::connect(
        registry,
        "127.0.0.1",
        port,
        "smoke",
        &auth,
        fingerprint,
        "r1",
    ))
    .unwrap();
    crate::ssh::get_connection(registry, "smoke", "127.0.0.1", port, fingerprint, "r1").unwrap()
}
fn disconnect() {
    super::super::ai_ssh_runtime()
        .unwrap()
        .block_on(crate::ssh::disconnect("h"));
}
fn stage_through_ticket(
    f: &Fixture,
    origin: &Arc<SshConnection>,
    observation: &crate::ssh::sftp_fixture::Observation,
) -> String {
    observation.seed_file("/srv/vector/fixture-root", vec![]);
    let plan = f.prepare();
    let receipt =
        dispatch_frozen_deployment(f.ticket(&plan, origin.clone()), origin.clone()).unwrap();
    // The memory peer deliberately lacks runner execution/setstat. It proves the
    // real dispatch enters SFTP and remains unknown, not that software installed.
    assert!(!receipt.ack_verified);
    assert_eq!(observation.snapshot().sftp_sessions, 1);
    assert_eq!(f.count("server_deployment_approval_dispatch"), 1);
    assert_eq!(f.count("server_deployment_job"), 1);
    assert_eq!(
        f.persisted_job(&receipt.plan_id).binding.remote_run_id,
        receipt.remote_run_id
    );
    receipt.plan_id
}
#[test]
fn registry_replacement_rejects_retained_arc_instead_of_switching() {
    let f = Fixture::new();
    let (old, observation, port, key) = local_connection(&f);
    let id = stage_through_ticket(&f, &old, &observation);
    let j = f.persisted_job(&id);
    assert!(Arc::ptr_eq(&original_connection(&j.binding).unwrap(), &old));
    let before = observation.snapshot();
    disconnect();
    let new = connect_as("h", port, &key);
    assert!(!Arc::ptr_eq(&old, &new));
    for result in [
        reconcile_bound_original(&f.bound, &id, j.revision),
        cancel_bound_original(&f.bound, &id, j.revision),
        cancel_bound_original(&f.desktop(), &id, j.revision),
    ] {
        assert_eq!(result.unwrap_err(), "target_or_original_arc_changed");
    }
    assert_eq!(observation.snapshot(), before);
    assert_eq!(f.count("server_deployment_event"), 0);
    assert_eq!(f.persisted_job(&id).revision, j.revision);
    assert!(f.persisted_job(&id).cancel.is_none());
    let weak = Arc::downgrade(&old);
    drop(old);
    assert!(weak.upgrade().is_none());
    assert!(original_connection(&j.binding).is_err());
    assert!(!originals().unwrap().contains_key(&j.binding.job_id));
}

#[test]
fn dispatch_never_pins_registry_arc_that_the_ticket_did_not_approve() {
    let f = Fixture::new();
    let (current, observation, port, key) = local_connection(&f);
    // An independent authenticated loopback connection with the exact same
    // fingerprint and target. Leave both live so identity alone passes.
    let ticket_origin = connect_as("other-dispatch-arc", port, &key);
    assert!(!Arc::ptr_eq(&current, &ticket_origin));
    let before = observation.snapshot();
    let p = f.prepare();
    let ticket = f.ticket(&p, ticket_origin);
    let receipt = dispatch_frozen_deployment(ticket, current).unwrap();
    assert!(!receipt.ack_verified);
    assert_eq!(receipt.status, "unknown");
    assert_eq!(f.count("server_deployment_job"), 1);
    assert_eq!(f.count("server_deployment_approval_dispatch"), 1);
    let j = f.persisted_job(&receipt.plan_id);
    assert!(original_connection(&j.binding).is_err());
    assert_eq!(observation.snapshot(), before);
    super::super::ai_ssh_runtime()
        .unwrap()
        .block_on(crate::ssh::disconnect("other-dispatch-arc"));
}

#[test]
fn dispatch_revocation_after_first_sftp_request_stops_before_mutation() {
    let f = Fixture::new();
    let (origin, observation, _, _) = local_connection(&f);
    observation.seed_file("/srv/vector/fixture-root", vec![]);
    let before = observation.snapshot();
    let p = f.prepare();
    let ticket = f.ticket(&p, origin.clone());
    observation.on_next_realpath(|| {
        crate::db::conn()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute_batch("UPDATE session SET permissionMode='readonly'")
            .unwrap();
    });
    let receipt = dispatch_frozen_deployment(ticket, origin).unwrap();
    assert_eq!(receipt.status, "unknown");
    let after = observation.snapshot();
    assert_eq!(after.sftp_sessions, before.sftp_sessions + 1);
    assert_eq!(after.metadata_paths, ["/srv/vector"]);
    assert_eq!(after.dirs, before.dirs);
    assert_eq!(after.files, before.files);
    assert_eq!(after.writes, before.writes);
    assert!(after.execs.is_empty());
    assert_eq!(f.count("server_deployment_job"), 1);
    assert_eq!(f.count("server_deployment_approval_dispatch"), 1);
}

fn failure_receipt(binding: RunBinding) -> RemoteReceipt {
    RemoteReceipt {
        schema_version: 1,
        binding,
        revision: 1,
        sequence: 1,
        state: "failed".into(),
        phase: "terminal".into(),
        step_id: None,
        occurred_at_ms: 1,
        runner: ProcessIdentity {
            pid: 42,
            start_ticks: "123".into(),
            boot_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee".into(),
        },
        child: None,
        service: None,
        child_exit_confirmed: true,
        cancel_ack: None,
        lock_released: true,
        install_result: StageResult::new("failed", "synthetic_failure"),
        service_result: StageResult::new("not-started", "fixture"),
        health_result: StageResult::new("not-started", "fixture"),
        compensation_result: StageResult::new("not-started", "fixture"),
        changes: vec![],
        residual_changes: vec![],
        reason_code: Some("synthetic_failure".into()),
        lock_error: None,
        stdout_bytes: 0,
        stderr_bytes: 0,
        output_truncated: false,
        log_sequence: 0,
        health_attempts: 0,
        health_observations: vec![],
        health_check_results: Default::default(),
    }
}

#[test]
fn restart_rejects_ai_and_cancel_but_explicit_desktop_reads_only_frozen_run() {
    const RESTART_DB: &str = "NESTCRAFT_CR111_OC_TEST_RESTART_DB";
    if let Some(path) = std::env::var_os(RESTART_DB) {
        let c = Connection::open(PathBuf::from(path)).unwrap();
        assert_eq!(recover_after_restart(&c).unwrap(), 1);
        let desktop = gui::test_bound_desktop(&c, "h", "s");
        crate::db::conn().unwrap().replace(c);
        let plan = std::env::var("NESTCRAFT_CR111_OC_TEST_PLAN").unwrap();
        let state = std::env::var("NESTCRAFT_CR111_OC_TEST_EXPECTED_STATE").unwrap();
        let ai = BoundDeployment::from_ai_host_binding(&tool_context(), "h").unwrap();
        let j = {
            let g = crate::db::conn().unwrap();
            job(g.as_ref().unwrap(), &ai, &plan).unwrap()
        };
        assert_eq!(j.state, "unknown");
        assert!(!crate::ssh::is_connected("h"));
        assert_eq!(
            reconcile_bound_desktop(&desktop, &plan, j.revision).unwrap_err(),
            "original_connection_unavailable"
        );
        let port = std::env::var("NESTCRAFT_CR111_OC_TEST_PORT")
            .unwrap()
            .parse()
            .unwrap();
        let key = std::env::var("NESTCRAFT_CR111_OC_TEST_HOST_KEY").unwrap();
        let _replacement = connect_as("h", port, &key);
        for result in [
            reconcile_bound_original(&ai, &plan, j.revision),
            cancel_bound_original(&ai, &plan, j.revision),
            cancel_bound_original(&desktop, &plan, j.revision),
        ] {
            assert_eq!(result.unwrap_err(), "original_connection_unavailable");
        }
        let result = reconcile_bound_desktop(&desktop, &plan, j.revision).unwrap();
        assert_eq!(result["job"]["state"], state);
        assert_eq!(result["job"]["jobId"], j.binding.job_id);
        assert_eq!(result["job"]["remoteRunId"], j.binding.remote_run_id);
        assert!(result["job"]["cancelNonce"].is_null());
        if state == "failed" {
            assert_eq!(
                result["job"]["receipt"]["binding"]["instanceNonce"],
                j.binding.instance_nonce
            );
        }
        assert!(original_connection(&j.binding).is_err());
        disconnect();
        return;
    }

    let f = Fixture::with_file_db(true);
    let (origin, observation, port, key) = local_connection(&f);
    let id = stage_through_ticket(&f, &origin, &observation);
    let j = f.persisted_job(&id);
    disconnect();
    drop(origin);
    let query_in_new_process = |expected: &str| {
        let before = observation.snapshot();
        let test = format!(
            "{}::restart_rejects_ai_and_cancel_but_explicit_desktop_reads_only_frozen_run",
            module_path!().split_once("::").unwrap().1
        );
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([test.as_str(), "--exact", "--nocapture"])
            .env(RESTART_DB, f.root.join("restart.db"))
            .env("NESTCRAFT_CR111_OC_TEST_PLAN", &id)
            .env("NESTCRAFT_CR111_OC_TEST_PORT", port.to_string())
            .env("NESTCRAFT_CR111_OC_TEST_HOST_KEY", &key)
            .env("NESTCRAFT_CR111_OC_TEST_EXPECTED_STATE", expected)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let after = observation.snapshot();
        // Only the explicit desktop call opens SFTP; every denied path does zero.
        assert_eq!(after.sftp_sessions, before.sftp_sessions + 1);
        assert!(after.reads > before.reads);
        assert_eq!(after.writes, before.writes);
        assert_eq!(after.files, before.files);
        assert_eq!(after.dirs, before.dirs);
        assert!(after.execs.is_empty());
    };

    let run = format!(
        "{}/.nestcraft-deploy/runs/{}",
        j.root, j.binding.remote_run_id
    );
    let mut other = j.binding.clone();
    other.instance_nonce = "b".repeat(64);
    assert!(other != j.binding);
    observation.seed_file(&format!("{run}/instance.json"), canonical(&other).unwrap());
    observation.seed_file(
        &format!("{run}/receipt.json"),
        canonical(&failure_receipt(other)).unwrap(),
    );
    query_in_new_process("unknown");
    assert_eq!(f.persisted_job(&id).revision, j.revision + 2);
    assert_eq!(f.count("server_deployment_event"), 0);
    observation.seed_file(
        &format!("{run}/instance.json"),
        canonical(&j.binding).unwrap(),
    );
    query_in_new_process("unknown");
    assert_eq!(f.persisted_job(&id).revision, j.revision + 4);
    assert_eq!(f.count("server_deployment_event"), 0);

    observation.seed_file(
        &format!("{run}/receipt.json"),
        canonical(&failure_receipt(j.binding.clone())).unwrap(),
    );
    query_in_new_process("failed");
    let persisted = f.persisted_job(&id);
    assert_eq!(persisted.revision, j.revision + 6);
    assert!(persisted.binding == j.binding && persisted.receipt.unwrap().binding == j.binding);
    assert_eq!(f.count("server_deployment_job"), 1);
    assert_eq!(f.count("server_deployment_approval_dispatch"), 1);
    assert_eq!(f.count("server_deployment_event"), 1);
}

#[test]
fn restart_ai_readonly_reconciles_same_frozen_run_after_explicit_reconnect() {
    const RESTART_DB: &str = "NESTCRAFT_CR111_AI_READONLY_RESTART_DB";
    if let Some(path) = std::env::var_os(RESTART_DB) {
        let c = Connection::open(PathBuf::from(path)).unwrap();
        assert_eq!(recover_after_restart(&c).unwrap(), 1);
        crate::db::conn().unwrap().replace(c);
        let plan = std::env::var("NESTCRAFT_CR111_AI_READONLY_PLAN").unwrap();
        let state = std::env::var("NESTCRAFT_CR111_AI_READONLY_STATE").unwrap();
        let ai = BoundDeployment::from_ai_host_binding(&tool_context(), "h").unwrap();
        let j = {
            let g = crate::db::conn().unwrap();
            job(g.as_ref().unwrap(), &ai, &plan).unwrap()
        };
        assert_eq!(j.state, "unknown");
        assert!(!crate::ssh::is_connected("h"));
        assert_eq!(
            reconcile_bound_ai_readonly(&ai, &plan, j.revision).unwrap_err(),
            "reconcile_connection_unavailable"
        );
        assert_eq!(
            cancel_bound_original(&ai, &plan, j.revision).unwrap_err(),
            "original_connection_unavailable"
        );
        let port = std::env::var("NESTCRAFT_CR111_AI_READONLY_PORT")
            .unwrap()
            .parse()
            .unwrap();
        let key = std::env::var("NESTCRAFT_CR111_AI_READONLY_HOST_KEY").unwrap();
        let _replacement = connect_as("h", port, &key);
        let result = reconcile_bound_ai_readonly(&ai, &plan, j.revision).unwrap();
        assert_eq!(result["job"]["state"], state);
        assert_eq!(result["job"]["jobId"], j.binding.job_id);
        assert_eq!(result["job"]["remoteRunId"], j.binding.remote_run_id);
        assert!(result["job"]["cancelNonce"].is_null());
        if state == "failed" {
            assert_eq!(
                result["job"]["receipt"]["binding"]["instanceNonce"],
                j.binding.instance_nonce
            );
        }
        // A read through the replacement Arc must not become the original pin.
        assert!(original_connection(&j.binding).is_err());
        let rev = result["job"]["revision"].as_u64().unwrap();
        let wrong_host = BoundDeployment {
            project: "p".into(),
            session: "s".into(),
            host: "h2".into(),
            origin: DeploymentOrigin::Ai,
        };
        assert_eq!(
            reconcile_bound_ai_readonly(&wrong_host, &plan, rev).unwrap_err(),
            "permission_denied"
        );
        {
            let g = crate::db::conn().unwrap();
            g.as_ref()
                .unwrap()
                .execute(
                    "UPDATE session SET permissionMode='readonly' WHERE id='s'",
                    [],
                )
                .unwrap();
        }
        assert_eq!(
            reconcile_bound_ai_readonly(&ai, &plan, rev).unwrap_err(),
            "permission_denied"
        );
        {
            let g = crate::db::conn().unwrap();
            let c = g.as_ref().unwrap();
            c.execute(
                "UPDATE session SET permissionMode='limited' WHERE id='s'",
                [],
            )
            .unwrap();
            c.execute(
                "UPDATE session SET featureId='feature-session' WHERE id='s'",
                [],
            )
            .unwrap();
        }
        assert_eq!(
            reconcile_bound_ai_readonly(&ai, &plan, rev).unwrap_err(),
            "deployment_scope_denied"
        );
        {
            let g = crate::db::conn().unwrap();
            let c = g.as_ref().unwrap();
            c.execute("UPDATE session SET featureId=NULL WHERE id='s'", [])
                .unwrap();
            c.execute(
                "INSERT INTO capability VALUES('tool','workbench.server_reconcile_deployment',0)",
                [],
            )
            .unwrap();
        }
        assert_eq!(
            reconcile_bound_ai_readonly(&ai, &plan, rev).unwrap_err(),
            "tool_disabled"
        );
        let desktop = {
            let g = crate::db::conn().unwrap();
            gui::test_bound_desktop(g.as_ref().unwrap(), "h", "s")
        };
        assert_eq!(
            reconcile_bound_ai_readonly(&desktop, &plan, rev).unwrap_err(),
            "deployment_scope_denied"
        );
        disconnect();
        return;
    }

    let f = Fixture::with_file_db(true);
    let (origin, observation, port, key) = local_connection(&f);
    let id = stage_through_ticket(&f, &origin, &observation);
    let j = f.persisted_job(&id);
    let run = format!(
        "{}/.nestcraft-deploy/runs/{}",
        j.root, j.binding.remote_run_id
    );
    observation.seed_file(
        &format!("{run}/instance.json"),
        canonical(&j.binding).unwrap(),
    );
    observation.seed_file(
        &format!("{run}/receipt.json"),
        canonical(&failure_receipt(j.binding.clone())).unwrap(),
    );
    disconnect();
    drop(origin);
    let before = observation.snapshot();
    let test = format!(
        "{}::restart_ai_readonly_reconciles_same_frozen_run_after_explicit_reconnect",
        module_path!().split_once("::").unwrap().1
    );
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([test.as_str(), "--exact", "--nocapture"])
        .env(RESTART_DB, f.root.join("restart.db"))
        .env("NESTCRAFT_CR111_AI_READONLY_PLAN", &id)
        .env("NESTCRAFT_CR111_AI_READONLY_PORT", port.to_string())
        .env("NESTCRAFT_CR111_AI_READONLY_HOST_KEY", &key)
        .env("NESTCRAFT_CR111_AI_READONLY_STATE", "failed")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("1 passed"),
        "{stdout}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let after = observation.snapshot();
    assert_eq!(after.sftp_sessions, before.sftp_sessions + 1);
    assert!(after.reads > before.reads);
    assert_eq!(after.writes, before.writes);
    assert_eq!(after.files, before.files);
    assert_eq!(after.dirs, before.dirs);
    assert!(after.execs.is_empty());
    assert_eq!(f.count("server_deployment_job"), 1);
    assert_eq!(f.count("server_deployment_approval_dispatch"), 1);
    assert_eq!(f.persisted_job(&id).state, "failed");
    assert!(original_connection(&j.binding).is_err());
}

#[test]
fn adapter_revocation_during_real_sftp_stops_before_next_request_or_receipt_cas() {
    for desktop_read in [false, true] {
        let f = Fixture::new();
        let (origin, observation, _, _) = local_connection(&f);
        let (id, _) = f.job();
        let j = f.persisted_job(&id);
        pin_original(&j.binding, &origin).unwrap();
        let desktop = f.desktop();
        observation.on_next_realpath(|| {
            crate::db::conn().unwrap().as_ref().unwrap()
                .execute_batch("INSERT INTO capability VALUES('tool','workbench.server_reconcile_deployment',0)").unwrap();
        });
        let result = if desktop_read {
            reconcile_bound_desktop(&desktop, &id, 1)
        } else {
            reconcile_bound_original(&f.bound, &id, 1)
        };
        assert_eq!(result.unwrap_err(), "tool_disabled");
        let after = observation.snapshot();
        assert_eq!(after.sftp_sessions, 1);
        assert_eq!(
            after.metadata_paths,
            [format!(
                "{}/.nestcraft-deploy/runs/{}",
                j.root, j.binding.remote_run_id
            )]
        );
        assert_eq!((after.reads, after.writes), (0, 0));
        assert!(after.execs.is_empty());
        assert_eq!(f.count("server_deployment_event"), 0);
        assert_eq!(f.persisted_job(&id).revision, 1);
    }
}
#[test]
fn global_gate_before_cancel_commit_has_no_side_effects_and_mid_io_keeps_original_identity() {
    let f = Fixture::new();
    let (origin, observation, _, _) = local_connection(&f);
    let (id, _) = f.job();
    let j = f.persisted_job(&id);
    pin_original(&j.binding, &origin).unwrap();
    f.sql("CREATE TRIGGER revoke_cancel AFTER UPDATE OF cancel_nonce ON server_deployment_job BEGIN INSERT OR REPLACE INTO setting_default VALUES('global','aiTools.enabled','0'); END;");
    let before = observation.snapshot();
    assert_eq!(
        cancel_bound_original(&f.bound, &id, 1).unwrap_err(),
        "tool_disabled"
    );
    assert_eq!(observation.snapshot(), before);
    assert_eq!(f.persisted_job(&id).revision, 1);
    assert!(f.persisted_job(&id).cancel.is_none());
    assert_eq!(f.count("setting_default"), 0);
    f.sql("DROP TRIGGER revoke_cancel");
    observation.on_next_realpath(|| {
        crate::db::conn()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute_batch(DISABLE_AI)
            .unwrap();
    });
    let result = cancel_bound_original(&f.bound, &id, 1).unwrap();
    assert_eq!(result["status"], "unknown");
    assert_eq!(result["job"]["planId"], id);
    assert_eq!(result["job"]["jobId"], j.binding.job_id);
    assert_eq!(result["job"]["remoteRunId"], j.binding.remote_run_id);
    assert_eq!(result["job"]["revision"], 2);
    assert!(result.get("plan").is_none() && result.get("events").is_none());
    let after = observation.snapshot();
    assert_eq!(after.sftp_sessions, before.sftp_sessions + 1);
    assert_eq!((after.reads, after.writes), (0, 0));
    assert_eq!(f.count("server_deployment_event"), 0);
    let pending = f.persisted_job(&id);
    assert_eq!(pending.state, "cancelling");
    assert!(pending.binding == j.binding && pending.cancel.unwrap().binding == j.binding);
    assert_eq!(
        cancel_bound_original(&f.bound, &id, 2).unwrap_err(),
        "tool_disabled"
    );
    assert_eq!(
        reconcile_bound_original(&f.bound, &id, 2).unwrap_err(),
        "tool_disabled"
    );
    assert_eq!(observation.snapshot(), after);
}
#[test]
fn global_gate_and_feature_revoke_between_ai_reconcile_io_and_cas_but_desktop_can_observe() {
    for (change, error) in [
        (DISABLE_AI, "tool_disabled"),
        (
            "UPDATE session SET featureId='FEAT-016'",
            "deployment_scope_denied",
        ),
    ] {
        let f = Fixture::new();
        let (origin, observation, _, _) = local_connection(&f);
        let (id, _) = f.job();
        let j = f.persisted_job(&id);
        pin_original(&j.binding, &origin).unwrap();
        observation.on_next_realpath(move || {
            crate::db::conn()
                .unwrap()
                .as_ref()
                .unwrap()
                .execute_batch(change)
                .unwrap();
        });
        assert_eq!(
            reconcile_bound_original(&f.bound, &id, 1).unwrap_err(),
            error
        );
        let after = observation.snapshot();
        assert_eq!((after.reads, after.writes), (0, 0));
        assert_eq!(f.count("server_deployment_event"), 0);
        assert_eq!(f.persisted_job(&id).revision, 1);
        f.sql("UPDATE session SET featureId=NULL");
        f.sql(DISABLE_AI);
        let result = reconcile_bound_desktop(&f.desktop(), &id, 1).unwrap();
        assert_eq!(result["job"]["state"], "unknown");
        assert_eq!(result["job"]["jobId"], j.binding.job_id);
        assert_eq!(result["job"]["remoteRunId"], j.binding.remote_run_id);
        assert!(observation.snapshot().execs.is_empty());
    }
}

#[test]
fn cancel_revocation_after_first_sftp_request_leaves_only_the_original_pending_nonce() {
    for bound_desktop in [false, true] {
        let f = Fixture::new();
        let (origin, observation, _, _) = local_connection(&f);
        let (id, _) = f.job();
        let j = f.persisted_job(&id);
        pin_original(&j.binding, &origin).unwrap();
        let desktop = f.desktop();
        let bound = if bound_desktop { &desktop } else { &f.bound };
        observation.on_next_realpath(|| {
            crate::db::conn()
                .unwrap()
                .as_ref()
                .unwrap()
                .execute_batch(
                    "INSERT INTO capability VALUES('tool','workbench.server_cancel_deployment',0)",
                )
                .unwrap();
        });
        let result = cancel_bound_original(bound, &id, 1);
        if bound_desktop {
            assert_eq!(
                result.unwrap_err(),
                "OPERATION_UNKNOWN:cancel_committed:tool_disabled"
            );
        } else {
            let receipt = result.unwrap();
            assert_eq!(receipt["status"], "unknown");
            assert_eq!(receipt["job"]["jobId"], j.binding.job_id);
            assert!(receipt.get("plan").is_none());
        }
        let after = observation.snapshot();
        assert_eq!(after.sftp_sessions, 1);
        assert_eq!(
            after.metadata_paths,
            [format!(
                "{}/.nestcraft-deploy/runs/{}",
                j.root, j.binding.remote_run_id
            )]
        );
        assert_eq!((after.reads, after.writes), (0, 0));
        assert!(after.execs.is_empty());
        let pending = f.persisted_job(&id);
        assert_eq!(pending.state, "cancelling");
        assert_eq!(pending.revision, 2);
        assert!(pending
            .cancel
            .as_ref()
            .is_some_and(|q| q.binding == j.binding && hex(&q.nonce)));
        assert_eq!(f.count("server_deployment_event"), 0);
    }
}

#[test]
fn newer_revision_after_first_sftp_request_stops_stale_read_and_cancel() {
    for cancel in [false, true] {
        let f = Fixture::new();
        let (origin, observation, _, _) = local_connection(&f);
        let (id, _) = f.job();
        let j = f.persisted_job(&id);
        pin_original(&j.binding, &origin).unwrap();
        observation.on_next_realpath(|| {
            crate::db::conn()
                .unwrap()
                .as_ref()
                .unwrap()
                .execute_batch("UPDATE server_deployment_job SET revision=revision+1")
                .unwrap();
        });
        if cancel {
            let receipt = cancel_bound_original(&f.bound, &id, 1).unwrap();
            assert_eq!(receipt["status"], "unknown");
            assert_eq!(receipt["outcomeReason"], "cancel_peer_result_unknown");
            let pending = f.persisted_job(&id);
            assert_eq!(pending.revision, 3);
            assert_eq!(pending.state, "cancelling");
            assert!(pending.cancel.is_some_and(|q| q.binding == j.binding));
        } else {
            let error = reconcile_bound_original(&f.bound, &id, 1).unwrap_err();
            assert_eq!(error, "revision_or_terminal_conflict");
            assert_eq!(f.persisted_job(&id).revision, 2);
        }
        let after = observation.snapshot();
        assert_eq!((after.reads, after.writes), (0, 0));
        assert!(after.execs.is_empty());
        assert_eq!(f.count("server_deployment_event"), 0);
    }
}

#[test]
fn replacement_after_first_sftp_request_stops_dispatch_read_and_cancel() {
    for operation in [
        "dispatch",
        "ai-reconcile",
        "desktop-reconcile",
        "ai-cancel",
        "desktop-cancel",
    ] {
        let f = Fixture::new();
        let (origin, observation, port, key) = local_connection(&f);
        let replacement = connect_as("replacement-during-io", port, &key);
        assert!(!Arc::ptr_eq(&origin, &replacement));
        observation.seed_file("/srv/vector/fixture-root", vec![]);
        let before = observation.snapshot();
        let desktop = f.desktop();
        observation.on_next_realpath(|| {
            crate::ssh::sftp_fixture::swap_live_slots("h", "replacement-during-io")
        });
        if operation == "dispatch" {
            let p = f.prepare();
            let receipt =
                dispatch_frozen_deployment(f.ticket(&p, origin.clone()), origin.clone()).unwrap();
            assert_eq!(receipt.status, "unknown");
        } else {
            let (id, _) = f.job();
            let j = f.persisted_job(&id);
            pin_original(&j.binding, &origin).unwrap();
            let result = match operation {
                "ai-reconcile" => reconcile_bound_original(&f.bound, &id, 1),
                "desktop-reconcile" => reconcile_bound_desktop(&desktop, &id, 1),
                "ai-cancel" => cancel_bound_original(&f.bound, &id, 1),
                "desktop-cancel" => cancel_bound_original(&desktop, &id, 1),
                _ => unreachable!(),
            };
            match operation {
                "ai-cancel" => {
                    let receipt = result.unwrap();
                    assert_eq!(receipt["status"], "unknown");
                    assert_eq!(receipt["job"]["remoteRunId"], j.binding.remote_run_id);
                }
                "desktop-cancel" => assert_eq!(
                    result.unwrap_err(),
                    "OPERATION_UNKNOWN:cancel_committed:target_or_original_arc_changed"
                ),
                _ => assert_eq!(
                    result.unwrap_err(),
                    "target_or_original_arc_changed",
                    "{operation}"
                ),
            }
            let state = f.persisted_job(&id);
            assert_eq!(
                state.revision,
                if operation.ends_with("cancel") { 2 } else { 1 },
                "{operation}"
            );
        }
        assert!(Arc::ptr_eq(
            &replacement,
            &crate::ssh::get_connection("h", "smoke", "127.0.0.1", port, &key, "r1").unwrap()
        ));
        assert!(Arc::ptr_eq(
            &origin,
            &crate::ssh::get_connection(
                "replacement-during-io",
                "smoke",
                "127.0.0.1",
                port,
                &key,
                "r1"
            )
            .unwrap()
        ));
        let after = observation.snapshot();
        assert_eq!(after.sftp_sessions, before.sftp_sessions + 1, "{operation}");
        assert_eq!(
            after.metadata_paths.len(),
            before.metadata_paths.len() + 1,
            "{operation}"
        );
        assert_eq!((after.reads, after.writes), (0, 0), "{operation}");
        assert_eq!(after.dirs, before.dirs, "{operation}");
        assert_eq!(after.files, before.files, "{operation}");
        assert!(after.execs.is_empty(), "{operation}");
        assert_eq!(f.count("server_deployment_event"), 0);
        super::super::ai_ssh_runtime()
            .unwrap()
            .block_on(crate::ssh::disconnect("replacement-during-io"));
    }
}
#[test]
fn cancel_without_runner_ack_preserves_cancelling_nonce_and_never_claims_stopped() {
    let f = Fixture::new();
    let (connection, observation, _, _) = local_connection(&f);
    let (id, _) = f.job();
    pin_original(&f.persisted_job(&id).binding, &connection).unwrap();
    let result = cancel_bound_original(&f.bound, &id, 1).unwrap();
    assert_eq!(result["job"]["state"], "cancelling");
    assert_eq!(result["job"]["completed"], false);
    let nonce = result["job"]["cancelNonce"].clone();
    assert!(nonce.as_str().unwrap().len() == 64);
    let again = cancel_bound_original(&f.bound, &id, 2).unwrap();
    assert_eq!(again["job"]["cancelNonce"], nonce);
    assert_eq!(again["job"]["state"], "cancelling");
    assert!(observation.snapshot().execs.is_empty());
    super::super::ai_ssh_runtime()
        .unwrap()
        .block_on(crate::ssh::disconnect("h"));
}
#[test]
fn missing_receipt_reconciles_original_job_to_unknown_without_install_replay() {
    let f = Fixture::new();
    let (connection, observation, _, _) = local_connection(&f);
    let (id, _) = f.job();
    pin_original(&f.persisted_job(&id).binding, &connection).unwrap();
    let result = reconcile_bound_original(&f.bound, &id, 1).unwrap();
    assert_eq!(result["job"]["state"], "unknown");
    assert_eq!(result["job"]["completed"], false);
    assert_eq!(f.count("server_deployment_job"), 1);
    assert_eq!(f.count("server_managed_plan"), 1);
    assert!(observation.snapshot().execs.is_empty());
    super::super::ai_ssh_runtime()
        .unwrap()
        .block_on(crate::ssh::disconnect("h"));
}

#[test]
fn per_io_fence_stops_before_sftp_when_permission_or_trust_is_revoked() {
    for change in [
        "INSERT INTO capability VALUES('tool','workbench.server_reconcile_deployment',0)",
        "INSERT INTO capability VALUES('tool','workbench.server_operation_status',0)",
        "UPDATE session SET permissionMode='readonly'",
        "UPDATE ssh_host_trust SET revision='r2'",
    ] {
        let f = Fixture::new();
        let (connection, observation, _, _) = local_connection(&f);
        let (id, m) = f.job();
        let binding = {
            let g = crate::db::conn().unwrap();
            job(g.as_ref().unwrap(), &f.bound, &id).unwrap().binding
        };
        pin_original(&binding, &connection).unwrap();
        let calls = std::cell::Cell::new(0);
        let gate = || -> R<()> {
            calls.set(calls.get() + 1);
            if calls.get() == 2 {
                f.sql(change);
            }
            let g = crate::db::conn()?;
            let c = g.as_ref().unwrap();
            f.bound
                .check(c, true, "workbench.server_reconcile_deployment")?;
            require_target_conn(c, &m)?;
            require_original_connection(&m, &binding, &connection)
        };
        let result = super::super::ai_ssh_runtime()
            .unwrap()
            .block_on(transport::read_original(
                &connection,
                &m.spec.remote_root,
                &binding,
                0,
                &gate,
            ));
        assert!(result.is_err(), "{change}");
        assert_eq!(calls.get(), 2);
        let memory = observation.snapshot();
        assert_eq!(memory.reads, 0);
        assert_eq!(memory.writes, 0);
        assert!(memory.execs.is_empty());
        let g = crate::db::conn().unwrap();
        assert_eq!(job(g.as_ref().unwrap(), &f.bound, &id).unwrap().revision, 1);
        drop(g);
        super::super::ai_ssh_runtime()
            .unwrap()
            .block_on(crate::ssh::disconnect("h"));
    }
}
