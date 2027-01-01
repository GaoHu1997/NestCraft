use super::*;
use std::{
    fs,
    sync::{Arc, Barrier},
    thread,
    time::Duration,
};

struct Fixture {
    conn: Connection,
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(new_id("cr231-test"));
        fs::create_dir_all(&root).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        setup(&conn, &root);
        Self { conn, root }
    }
    fn register(&self, source: &str) -> Registration {
        register(&self.conn, &input(source)).unwrap()
    }
    fn handoff(&self, b: &Binding, rev: u64) -> Handoff {
        fs::write(self.root.join("result.txt"), b"hello").unwrap();
        publish_handoff(&self.conn, "p", &self.root, &manifest(b, rev)).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn setup(conn: &Connection, root: &Path) {
    conn.execute_batch("PRAGMA foreign_keys=ON; CREATE TABLE project(id TEXT PRIMARY KEY,rootUri TEXT NOT NULL); CREATE TABLE execution_task(id TEXT PRIMARY KEY,projectId TEXT,status TEXT,currentAttemptId TEXT,fencingToken INTEGER,stopPending INTEGER,finalBlocked INTEGER,UNIQUE(id,projectId)); CREATE TABLE execution_attempt(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT,taskFence INTEGER,status TEXT); CREATE TABLE execution_checkpoint(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT,attemptId TEXT,taskFence INTEGER,sourceManifestHash TEXT);").unwrap();
    conn.execute(
        "INSERT INTO project VALUES('p',?1)",
        [root.to_str().unwrap()],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO project VALUES('other',?1)",
        [root.to_str().unwrap()],
    )
    .unwrap();
    ensure_schema(conn).unwrap();
}
fn input(source: &str) -> RegisterInput {
    RegisterInput {
        project_id: "p".into(),
        source_kind: SourceKind::ChatSubagent,
        source_id: source.into(),
        source_attempt: "1".into(),
        trace_id: None,
        parent_binding_id: None,
        feature_id: None,
        work_package_ref: None,
        execution: None,
        authorization_ref: "auth".into(),
        input_manifest_hash: hash("input"),
        plan_revision: 1,
        retention: RetentionMode::AuthorizedArtifacts,
        expected_previous_binding_id: None,
        idempotency_key: source.into(),
        request_digest: hash(source),
    }
}
fn manifest(b: &Binding, rev: u64) -> HandoffInput {
    HandoffInput {
        binding_id: b.id.clone(),
        port_id: "result".into(),
        schema_id: "text".into(),
        schema_version: 1,
        producer_revision: rev,
        artifacts: vec![ArtifactRef {
            id: "a".into(),
            path: "result.txt".into(),
            sha256: hash("hello"),
            byte_length: 5,
            media_type: "text/plain".into(),
            authorization_ref: "auth".into(),
        }],
        evidence_refs: vec![],
        unresolved_issues: vec![],
        completeness: Completeness::Complete,
    }
}
fn recovery(b: &Binding) -> RecoveryInput {
    RecoveryInput {
        binding_id: b.id.clone(),
        recovery_key: new_id("rk"),
        expected_input_manifest_hash: b.input_manifest_hash.clone(),
        expected_plan_revision: b.plan_revision,
        authorization_valid: true,
        owner_stopped: true,
        stop_evidence_ref: Some("process-stopped".into()),
        auto_recovery_allowed: true,
        cancelled: false,
        effect: EffectObservation::NotStarted,
        effect_evidence_ref: Some("spawn-not-attempted".into()),
        checkpoint_id: None,
        result_handoff_id: None,
    }
}
fn receipt(
    c: &Binding,
    h: &Handoff,
    stage: ConsumptionStage,
    ranges: Vec<ReadRange>,
) -> ConsumptionInput {
    ConsumptionInput {
        consumer_binding_id: c.id.clone(),
        handoff_id: h.id.clone(),
        expected_manifest_hash: h.manifest_hash.clone(),
        stage,
        read_ranges: ranges,
    }
}
fn err<T: std::fmt::Debug>(r: Result<T, String>, code: &str) {
    assert!(r.unwrap_err().contains(code), "expected {code}");
}

#[test]
fn schema_reentrant_immutable_and_foreign_keys() {
    let f = Fixture::new();
    ensure_schema(&f.conn).unwrap();
    let r = f.register("s");
    assert!(f
        .conn
        .execute("UPDATE collaboration_binding SET traceId='bad'", [])
        .is_err());
    assert!(f
        .conn
        .execute("DELETE FROM collaboration_binding", [])
        .is_err());
    assert!(f
        .conn
        .execute("UPDATE collaboration_request SET requestDigest='bad'", [])
        .is_err());
    assert!(f
        .conn
        .execute(
            "UPDATE collaboration_source_head SET bindingId='missing'",
            []
        )
        .is_err());
    let count: i64 = f
        .conn
        .query_row("SELECT count(*) FROM execution_task", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(get_binding(&f.conn, "p", &r.binding.id).unwrap(), r.binding);
}
#[test]
fn duplicate_registration_and_start_are_idempotent() {
    let f = Fixture::new();
    let r = f.register("s");
    for _ in 0..100 {
        let again = f.register("s");
        assert!(!again.created);
        assert_eq!(again.request_id, r.request_id);
    }
    let mut starts = 0;
    for _ in 0..100 {
        starts += usize::from(try_start(&f.conn, "p", &r.request_id).unwrap());
    }
    assert_eq!(starts, 1);
    mark_started(&f.conn, "p", &r.request_id).unwrap();
    mark_started(&f.conn, "p", &r.request_id).unwrap();
    finish_request(&f.conn, "p", &r.request_id, Outcome::Succeeded).unwrap();
    finish_request(&f.conn, "p", &r.request_id, Outcome::Succeeded).unwrap();
    err(
        finish_request(&f.conn, "p", &r.request_id, Outcome::Failed),
        "OUTCOME_CONFLICT",
    );
    assert!(!try_start(&f.conn, "p", &r.request_id).unwrap());
}
#[test]
fn conflicting_payload_cannot_bypass_with_new_key() {
    let f = Fixture::new();
    f.register("s");
    let mut i = input("s");
    i.request_digest = hash("different");
    err(register(&f.conn, &i), "IDEMPOTENCY_CONFLICT");
    i.idempotency_key = "another".into();
    err(register(&f.conn, &i), "IDEMPOTENCY_CONFLICT");
    let r = f.register("early");
    err(
        finish_request(&f.conn, "p", &r.request_id, Outcome::Succeeded),
        "REQUEST_PHASE_CONFLICT",
    );
}
#[test]
fn lineage_revision_and_old_callbacks_are_fenced() {
    let f = Fixture::new();
    let old = f.register("s");
    let mut i = input("s");
    i.source_attempt = "2".into();
    i.idempotency_key = "new".into();
    err(register(&f.conn, &i), "SOURCE_REVISION_CONFLICT");
    i.expected_previous_binding_id = Some(old.binding.id.clone());
    let new = register(&f.conn, &i).unwrap();
    assert_eq!(new.binding.trace_id, old.binding.trace_id);
    err(
        try_start(&f.conn, "p", &old.request_id),
        "SOURCE_SUPERSEDED",
    );
    let mut child = input("child");
    child.parent_binding_id = Some(new.binding.id.clone());
    let child = register(&f.conn, &child).unwrap();
    assert_eq!(child.binding.trace_id, new.binding.trace_id);
    let mut cross = input("cross");
    cross.project_id = "other".into();
    cross.parent_binding_id = Some(new.binding.id.clone());
    err(register(&f.conn, &cross), "BINDING_NOT_FOUND");
    assert_eq!(
        trace_bindings(&f.conn, "p", &new.binding.trace_id, 500)
            .unwrap()
            .len(),
        3
    );
}
#[test]
fn managed_execution_checks_owner_fence_and_revocation() {
    let f = Fixture::new();
    f.conn.execute_batch("INSERT INTO execution_task VALUES('t','p','running','a',4,0,0); INSERT INTO execution_attempt VALUES('a','p','t',4,'running');").unwrap();
    let mut i = input("s");
    i.feature_id = Some("FEAT-019".into());
    i.work_package_ref = Some("E19".into());
    i.execution = Some(ExecutionRef {
        task_id: "t".into(),
        attempt_id: "a".into(),
        fence: 4,
    });
    let r = register(&f.conn, &i).unwrap();
    f.conn
        .execute("UPDATE execution_task SET fencingToken=5", [])
        .unwrap();
    err(try_start(&f.conn, "p", &r.request_id), "STALE_FENCE");
    f.conn
        .execute("UPDATE execution_task SET fencingToken=4,stopPending=1", [])
        .unwrap();
    err(try_start(&f.conn, "p", &r.request_id), "EXECUTION_REVOKED");
}
#[test]
fn metadata_only_rejects_body_and_events_are_safe() {
    let f = Fixture::new();
    let mut i = input("s");
    i.retention = RetentionMode::MetadataOnly;
    let r = register(&f.conn, &i).unwrap();
    fs::write(f.root.join("result.txt"), "hello").unwrap();
    err(
        publish_handoff(&f.conn, "p", &f.root, &manifest(&r.binding, 1)),
        "RETENTION_DENIED",
    );
    let mut e = EventData {
        kind: EventKind::Started,
        reason_code: Some("STARTED".into()),
        input_tokens: Some(10),
        output_tokens: None,
        artifact_available: None,
    };
    let a = record_event(&f.conn, "p", &r.binding.id, "k", &e).unwrap();
    assert_eq!(
        record_event(&f.conn, "p", &r.binding.id, "k", &e)
            .unwrap()
            .id,
        a.id
    );
    e.reason_code = Some("OTHER".into());
    err(
        record_event(&f.conn, "p", &r.binding.id, "k", &e),
        "EVENT_CONFLICT",
    );
    e.reason_code = Some("private message body".into());
    err(
        record_event(&f.conn, "p", &r.binding.id, "other", &e),
        "INVALID_SAFE_CODE",
    );
    assert!(serde_json::from_str::<EventData>(r#"{"kind":"started","body":"private"}"#).is_err());
    assert_eq!(events(&f.conn, "p", &r.binding.id, 0, 1).unwrap().len(), 1);
    assert!(events(&f.conn, "p", &r.binding.id, 1, 100)
        .unwrap()
        .is_empty());
}
#[test]
fn publication_is_immutable_versioned_and_checks_actual_files() {
    let f = Fixture::new();
    let b = f.register("s").binding;
    let h = f.handoff(&b, 1);
    assert_eq!(
        publish_handoff(&f.conn, "p", &f.root, &manifest(&b, 1))
            .unwrap()
            .id,
        h.id
    );
    let mut changed = manifest(&b, 1);
    changed.evidence_refs = vec!["changed".into()];
    err(
        publish_handoff(&f.conn, "p", &f.root, &changed),
        "PUBLICATION_CONFLICT",
    );
    let h2 = f.handoff(&b, 2);
    err(
        verify_handoff_files(&f.conn, "p", &f.root, &h.id),
        "PUBLICATION_SUPERSEDED",
    );
    fs::write(f.root.join("result.txt"), "wrong").unwrap();
    err(
        verify_handoff_files(&f.conn, "p", &f.root, &h2.id),
        "ARTIFACT_HASH_MISMATCH",
    );
    fs::remove_file(f.root.join("result.txt")).unwrap();
    err(
        verify_handoff_files(&f.conn, "p", &f.root, &h2.id),
        "ARTIFACT_UNAVAILABLE",
    );
}
#[test]
fn path_escape_root_mismatch_and_links_are_rejected() {
    let f = Fixture::new();
    let b = f.register("s").binding;
    f.handoff(&b, 1);
    for bad in [
        "../result.txt",
        "/result.txt",
        "C:/result.txt",
        "sub\\result.txt",
    ] {
        let mut m = manifest(&b, 2);
        m.artifacts[0].path = bad.into();
        err(
            publish_handoff(&f.conn, "p", &f.root, &m),
            "ARTIFACT_PATH_INVALID",
        );
    }
    let outside = std::env::temp_dir();
    err(
        publish_handoff(&f.conn, "p", &outside, &manifest(&b, 2)),
        "PROJECT_ROOT_MISMATCH",
    );
    #[cfg(windows)]
    {
        let target = f.root.join("actual");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("result.txt"), "hello").unwrap();
        let junction = f.root.join("junction");
        let out = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .output()
            .unwrap();
        assert!(out.status.success());
        let mut m = manifest(&b, 2);
        m.artifacts[0].path = "junction/result.txt".into();
        err(
            publish_handoff(&f.conn, "p", &f.root, &m),
            "ARTIFACT_LINK_DENIED",
        );
        fs::remove_dir(junction).unwrap();
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(f.root.join("result.txt"), f.root.join("link.txt")).unwrap();
        let mut m = manifest(&b, 2);
        m.artifacts[0].path = "link.txt".into();
        err(
            publish_handoff(&f.conn, "p", &f.root, &m),
            "ARTIFACT_LINK_DENIED",
        );
    }
}
#[test]
fn offered_delivery_and_partial_read_do_not_imply_validation() {
    let f = Fixture::new();
    let b = f.register("p1").binding;
    let c = f.register("consumer").binding;
    let h = f.handoff(&b, 1);
    for stage in [ConsumptionStage::Offered, ConsumptionStage::Delivered] {
        record_consumption(&f.conn, "p", &receipt(&c, &h, stage, vec![])).unwrap();
    }
    err(
        record_consumption(
            &f.conn,
            "p",
            &receipt(&c, &h, ConsumptionStage::Validated, vec![]),
        ),
        "READ_COVERAGE_INCOMPLETE",
    );
    for (offset, length) in [(0, 2), (2, 3)] {
        record_consumption(
            &f.conn,
            "p",
            &receipt(
                &c,
                &h,
                ConsumptionStage::Read,
                vec![ReadRange {
                    artifact_id: "a".into(),
                    offset,
                    length,
                }],
            ),
        )
        .unwrap();
    }
    record_consumption(
        &f.conn,
        "p",
        &receipt(&c, &h, ConsumptionStage::Validated, vec![]),
    )
    .unwrap();
    err(
        record_consumption(
            &f.conn,
            "p",
            &receipt(
                &c,
                &h,
                ConsumptionStage::Read,
                vec![ReadRange {
                    artifact_id: "a".into(),
                    offset: 4,
                    length: 2,
                }],
            ),
        ),
        "READ_RANGE_INVALID",
    );
    f.handoff(&b, 2);
    err(
        record_consumption(
            &f.conn,
            "p",
            &receipt(&c, &h, ConsumptionStage::Validated, vec![]),
        ),
        "PUBLICATION_SUPERSEDED",
    );
}
#[test]
fn consumption_rechecks_file_and_live_authorization() {
    let f = Fixture::new();
    let b = f.register("producer").binding;
    let c = f.register("consumer").binding;
    let h = f.handoff(&b, 1);
    fs::write(f.root.join("result.txt"), "wrong").unwrap();
    err(
        record_consumption(
            &f.conn,
            "p",
            &receipt(&c, &h, ConsumptionStage::Offered, vec![]),
        ),
        "ARTIFACT_HASH_MISMATCH",
    );
    fs::write(f.root.join("result.txt"), "hello").unwrap();
    revoke(&f.conn, "p", &c.id, "revoked").unwrap();
    err(
        record_consumption(
            &f.conn,
            "p",
            &receipt(&c, &h, ConsumptionStage::Offered, vec![]),
        ),
        "AUTHORIZATION_REVOKED",
    );
}
#[test]
fn recovery_windows_unknown_writer_and_effect_never_replay() {
    let f = Fixture::new();
    let b = f.register("s").binding;
    let base = recovery(&b);
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &base)
            .unwrap()
            .decision,
        RecoveryAction::SafeRetry
    );
    for effect in [
        EffectObservation::Unknown,
        EffectObservation::Conflict,
        EffectObservation::WriteConfirmed,
        EffectObservation::ReadOnly,
    ] {
        let mut i = recovery(&b);
        i.effect = effect;
        assert_eq!(
            inspect_recovery(&f.conn, "p", &f.root, &i)
                .unwrap()
                .decision,
            RecoveryAction::Blocked
        );
    }
    let mut i = recovery(&b);
    i.owner_stopped = false;
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &i)
            .unwrap()
            .reason_code,
        "OLD_WRITER_STOP_UNCONFIRMED"
    );
    i = recovery(&b);
    i.cancelled = true;
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &i)
            .unwrap()
            .decision,
        RecoveryAction::Cancelled
    );
    i = recovery(&b);
    i.expected_plan_revision = 2;
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &i)
            .unwrap()
            .reason_code,
        "INPUT_BASELINE_CHANGED"
    );
    let h = f.handoff(&b, 1);
    i = recovery(&b);
    i.result_handoff_id = Some(h.id);
    i.effect = EffectObservation::WriteConfirmed;
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &i)
            .unwrap()
            .decision,
        RecoveryAction::ProjectExistingResult
    );
    revoke(&f.conn, "p", &b.id, "revoked").unwrap();
    err(
        inspect_recovery(&f.conn, "p", &f.root, &base),
        "RECOVERY_OBSERVATION_STALE",
    );
}
#[test]
fn readonly_checkpoint_must_match_managed_attempt_and_input() {
    let f = Fixture::new();
    f.conn.execute_batch("INSERT INTO execution_task VALUES('t','p','running','a',4,0,0);INSERT INTO execution_attempt VALUES('a','p','t',4,'running');").unwrap();
    let mut i = input("s");
    i.feature_id = Some("FEAT-019".into());
    i.work_package_ref = Some("E19".into());
    i.execution = Some(ExecutionRef {
        task_id: "t".into(),
        attempt_id: "a".into(),
        fence: 4,
    });
    let b = register(&f.conn, &i).unwrap().binding;
    f.conn
        .execute(
            "INSERT INTO execution_checkpoint VALUES('cp','p','t','a',4,?1)",
            [&b.input_manifest_hash],
        )
        .unwrap();
    let mut r = recovery(&b);
    r.effect = EffectObservation::ReadOnly;
    r.checkpoint_id = Some("cp".into());
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &r)
            .unwrap()
            .decision,
        RecoveryAction::SafeRetry
    );
    r.recovery_key = "missing".into();
    r.checkpoint_id = Some("missing".into());
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &r)
            .unwrap()
            .decision,
        RecoveryAction::Blocked
    );
}
#[test]
fn nested_transaction_and_real_multiconnection_cas() {
    let f = Fixture::new();
    f.conn.execute_batch("BEGIN IMMEDIATE").unwrap();
    let r = f.register("nested");
    assert!(try_start(&f.conn, "p", &r.request_id).unwrap());
    f.conn.execute_batch("ROLLBACK").unwrap();
    assert!(
        current_source(&f.conn, "p", &SourceKind::ChatSubagent, "nested")
            .unwrap()
            .is_none()
    );
    let db = f.root.join("race.db");
    let c = Connection::open(&db).unwrap();
    setup(&c, &f.root);
    let r = register(&c, &input("s")).unwrap();
    drop(c);
    let barrier = Arc::new(Barrier::new(8));
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let db = db.clone();
            let id = r.request_id.clone();
            let barrier = barrier.clone();
            thread::spawn(move || {
                let c = Connection::open(db).unwrap();
                c.busy_timeout(Duration::from_secs(5)).unwrap();
                barrier.wait();
                try_start(&c, "p", &id)
            })
        })
        .collect();
    let mut winners = 0;
    for t in threads {
        match t.join().unwrap() {
            Ok(true) => winners += 1,
            Ok(false) => {}
            Err(e) => assert!(e.contains("locked") || e.contains("busy"), "{e}"),
        }
    }
    assert_eq!(winners, 1);
}

fn git_test(root: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap().trim().into()
}
fn init_git(f: &Fixture) -> String {
    git_test(&f.root, &["init"]);
    git_test(&f.root, &["config", "user.name", "CR231 Fixture"]);
    git_test(
        &f.root,
        &["config", "user.email", "fixture@example.invalid"],
    );
    fs::write(f.root.join("result.txt"), "hello").unwrap();
    fs::write(f.root.join("shared.txt"), "base").unwrap();
    git_test(&f.root, &["add", "."]);
    git_test(&f.root, &["commit", "-m", "baseline"]);
    git_test(&f.root, &["rev-parse", "HEAD"])
}
fn managed(f: &Fixture, source: &str) -> Binding {
    let task = format!("t-{source}");
    let attempt = format!("a-{source}");
    f.conn
        .execute(
            "INSERT INTO execution_task VALUES(?1,'p','running',?2,1,0,0)",
            params![task, attempt],
        )
        .unwrap();
    f.conn
        .execute(
            "INSERT INTO execution_attempt VALUES(?1,'p',?2,1,'running')",
            params![attempt, task],
        )
        .unwrap();
    let mut i = input(source);
    i.feature_id = Some("FEAT-019".into());
    i.work_package_ref = Some("E19".into());
    i.execution = Some(ExecutionRef {
        task_id: task,
        attempt_id: attempt,
        fence: 1,
    });
    register(&f.conn, &i).unwrap().binding
}
fn create_worktree(
    repo: &Path,
    root: &Path,
    id: &str,
    revision: &str,
) -> Result<workspace::CreatedWorkspace, String> {
    fs::create_dir_all(root).unwrap();
    let path = root.join(id);
    let branch = format!("task/{id}");
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["worktree", "add", "-b", &branch])
        .arg(&path)
        .arg(revision)
        .output()
        .unwrap();
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into());
    }
    Ok(workspace::CreatedWorkspace {
        path: path.to_string_lossy().into(),
        branch,
    })
}
#[test]
fn actual_worktrees_preserve_other_writer_and_require_saved_integration() {
    let f = Fixture::new();
    let baseline = init_git(&f);
    let b1 = managed(&f, "one");
    let b2 = managed(&f, "two");
    let external = std::env::temp_dir().join(new_id("cr231-worktrees"));
    let w1 = workspace::prepare(
        &f.conn,
        "p",
        &f.root,
        &external,
        &b1.id,
        &baseline,
        create_worktree,
    )
    .unwrap();
    let w2 = workspace::prepare(
        &f.conn,
        "p",
        &f.root,
        &external,
        &b2.id,
        &baseline,
        create_worktree,
    )
    .unwrap();
    assert_ne!(w1.path, w2.path);
    fs::write(Path::new(&w1.path).join("one.txt"), "one").unwrap();
    assert!(!Path::new(&w2.path).join("one.txt").exists());
    assert!(!f.root.join("one.txt").exists());
    err(
        workspace::inspect_integration(&f.conn, "p", &f.root, &w1.id, false, ""),
        "OLD_WRITER_STOP_UNCONFIRMED",
    );
    err(
        workspace::inspect_integration(&f.conn, "p", &f.root, &w1.id, true, "stopped"),
        "WORKSPACE_DIRTY",
    );
    git_test(Path::new(&w1.path), &["add", "."]);
    git_test(Path::new(&w1.path), &["commit", "-m", "one"]);
    let a = workspace::inspect_integration(&f.conn, "p", &f.root, &w1.id, true, "stopped").unwrap();
    assert_eq!(a.changed_files, vec!["one.txt"]);
    assert!(a.conflicts.is_empty());
    let h = publish_handoff(&f.conn, "p", &f.root, &manifest(&b1, 1)).unwrap();
    let mut evidence = workspace::CleanupEvidence {
        owner_stopped: true,
        stop_evidence_ref: "stopped".into(),
        saved_handoff_id: h.id,
        integrated_revision: baseline,
    };
    err(
        workspace::cleanup(&f.conn, "p", &f.root, &w1.id, &evidence),
        "WORKSPACE_NOT_INTEGRATED",
    );
    git_test(&f.root, &["merge", "--ff-only", &w1.branch]);
    evidence.integrated_revision = git_test(&f.root, &["rev-parse", "HEAD"]);
    workspace::cleanup(&f.conn, "p", &f.root, &w1.id, &evidence).unwrap();
    assert!(!Path::new(&w1.path).exists());
    assert!(Path::new(&w2.path).exists());
    git_test(&f.root, &["worktree", "remove", &w2.path]);
    fs::remove_dir(external).unwrap();
}
#[test]
fn dirty_baseline_and_integration_conflicts_preserve_site() {
    let f = Fixture::new();
    let baseline = init_git(&f);
    let b = managed(&f, "one");
    let external = std::env::temp_dir().join(new_id("cr231-worktrees"));
    fs::write(f.root.join("user.txt"), "unsaved").unwrap();
    err(
        workspace::prepare(
            &f.conn,
            "p",
            &f.root,
            &external,
            &b.id,
            &baseline,
            create_worktree,
        ),
        "WORKSPACE_DIRTY",
    );
    assert_eq!(
        fs::read_to_string(f.root.join("user.txt")).unwrap(),
        "unsaved"
    );
    fs::remove_file(f.root.join("user.txt")).unwrap();
    let w = workspace::prepare(
        &f.conn,
        "p",
        &f.root,
        &external,
        &b.id,
        &baseline,
        create_worktree,
    )
    .unwrap();
    fs::write(Path::new(&w.path).join("shared.txt"), "writer").unwrap();
    git_test(Path::new(&w.path), &["add", "."]);
    git_test(Path::new(&w.path), &["commit", "-m", "writer"]);
    fs::write(f.root.join("shared.txt"), "user-commit").unwrap();
    git_test(&f.root, &["add", "."]);
    git_test(&f.root, &["commit", "-m", "target"]);
    let a = workspace::inspect_integration(&f.conn, "p", &f.root, &w.id, true, "stopped").unwrap();
    assert_eq!(a.conflicts, vec!["shared.txt"]);
    assert_eq!(
        fs::read_to_string(f.root.join("shared.txt")).unwrap(),
        "user-commit"
    );
    assert_eq!(
        fs::read_to_string(Path::new(&w.path).join("shared.txt")).unwrap(),
        "writer"
    );
    git_test(&f.root, &["worktree", "remove", &w.path]);
    fs::remove_dir(external).unwrap();
}
#[test]
fn claimed_request_survives_new_process_crash_without_relaunch() {
    let f = Fixture::new();
    let db = f.root.join("crash.db");
    let c = Connection::open(&db).unwrap();
    setup(&c, &f.root);
    let r = register(&c, &input("s")).unwrap();
    drop(c);
    let (_, test_module) = module_path!().split_once("::").unwrap();
    let fixture_name = format!("{test_module}::recovery_claim_process_fixture");
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &fixture_name, "--ignored"])
        .env("CR231_TEST_DB", &db)
        .env("CR231_TEST_REQUEST", &r.request_id)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stdout.contains("running 1 test"),
        "未实际定位子夹具 {fixture_name}: {stdout} {stderr}"
    );
    assert_eq!(
        output.status.code(),
        Some(77),
        "子夹具 {fixture_name}: {stdout} {stderr}"
    );
    println!("CR231_CRASH_FIXTURE path={fixture_name}; running=1; exit=77");
    let c = Connection::open(db).unwrap();
    assert!(!try_start(&c, "p", &r.request_id).unwrap());
}
#[test]
#[ignore = "仅由崩溃窗口测试启动的独立宿主夹具"]
fn recovery_claim_process_fixture() {
    let c = Connection::open(std::env::var("CR231_TEST_DB").unwrap()).unwrap();
    assert!(try_start(&c, "p", &std::env::var("CR231_TEST_REQUEST").unwrap()).unwrap());
    std::process::exit(77);
}

#[test]
fn workspace_rejects_second_owner_and_existing_worker() {
    let f = Fixture::new();
    let baseline = init_git(&f);
    let b = managed(&f, "one");
    let external = std::env::temp_dir().join(new_id("cr231-worktrees"));
    let w = workspace::prepare(
        &f.conn,
        "p",
        &f.root,
        &external,
        &b.id,
        &baseline,
        create_worktree,
    )
    .unwrap();
    let mut i = input("same-task-new-source");
    i.feature_id = Some("FEAT-019".into());
    i.work_package_ref = Some("E19".into());
    i.execution = b.execution.clone();
    let other = register(&f.conn, &i).unwrap();
    err(
        workspace::prepare(
            &f.conn,
            "p",
            &f.root,
            &external,
            &other.binding.id,
            &baseline,
            create_worktree,
        ),
        "COLLABORATION_STORAGE",
    );
    assert!(Path::new(&w.path).exists());
    f.conn.execute_batch("CREATE TABLE execution_worker_receipt(projectId TEXT,taskId TEXT,worktree TEXT,state TEXT);INSERT INTO execution_worker_receipt VALUES('p','t-two',NULL,'running');").unwrap();
    let b2 = managed(&f, "two");
    err(
        workspace::prepare(
            &f.conn,
            "p",
            &f.root,
            &external,
            &b2.id,
            &baseline,
            create_worktree,
        ),
        "WORKSPACE_ALREADY_MANAGED",
    );
    git_test(&f.root, &["worktree", "remove", &w.path]);
    fs::remove_dir(external).unwrap();
}

#[test]
fn ancestor_revocation_and_supersession_immediately_fence_descendants() {
    let f = Fixture::new();
    let parent = f.register("parent");
    let mut child_input = input("child");
    child_input.parent_binding_id = Some(parent.binding.id.clone());
    let child = register(&f.conn, &child_input).unwrap();
    let mut grand_input = input("grandchild");
    grand_input.parent_binding_id = Some(child.binding.id.clone());
    let grand = register(&f.conn, &grand_input).unwrap();
    let h = f.handoff(&grand.binding, 1);
    let consumer = f.register("consumer");
    revoke(&f.conn, "p", &parent.binding.id, "revoke-parent").unwrap();
    err(
        try_start(&f.conn, "p", &grand.request_id),
        "AUTHORIZATION_REVOKED",
    );
    err(
        verify_handoff_files(&f.conn, "p", &f.root, &h.id),
        "AUTHORIZATION_REVOKED",
    );
    err(
        record_consumption(
            &f.conn,
            "p",
            &receipt(&consumer.binding, &h, ConsumptionStage::Offered, vec![]),
        ),
        "AUTHORIZATION_REVOKED",
    );
    err(
        publish_handoff(&f.conn, "p", &f.root, &manifest(&grand.binding, 2)),
        "AUTHORIZATION_REVOKED",
    );
    let r = recovery(&grand.binding);
    assert_eq!(
        inspect_recovery(&f.conn, "p", &f.root, &r)
            .unwrap()
            .decision,
        RecoveryAction::Blocked
    );
    let parent2 = f.register("parent2");
    let mut ci = input("child2");
    ci.parent_binding_id = Some(parent2.binding.id.clone());
    let child2 = register(&f.conn, &ci).unwrap();
    let mut next = input("parent2");
    next.source_attempt = "2".into();
    next.idempotency_key = "parent2-next".into();
    next.expected_previous_binding_id = Some(parent2.binding.id);
    register(&f.conn, &next).unwrap();
    err(
        try_start(&f.conn, "p", &child2.request_id),
        "SOURCE_SUPERSEDED",
    );
    let mut descendant = input("descendant");
    descendant.parent_binding_id = Some(child2.binding.id);
    err(register(&f.conn, &descendant), "SOURCE_SUPERSEDED");
}
