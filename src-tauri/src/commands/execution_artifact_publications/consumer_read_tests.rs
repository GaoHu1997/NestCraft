//! Archive bytes are sealed through real CAS; producer provenance is a fixture.
//! Dispatch, freeze, session checks and chunk reads are production entry points.
use self::super::super::super::host;
use super::super::super as pubsvc;
use super::{self as narrow, *};
use crate::commands::execution::{self, dispatch_preparation::tests::published_producer_fixture};
use std::{fs, path::PathBuf};

struct Fixture {
    root: PathBuf,
    conn: Connection,
    scope: ExecutionScope,
    ctx: ToolContext,
    frozen: FrozenPublishedInput,
    store: PublicationStore,
    storage: PathBuf,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
        let _ = fs::remove_dir_all(self.storage.parent().unwrap());
    }
}
fn hash(bytes: &[u8]) -> String {
    super::super::digest(bytes)
}
fn task_package(conn: &Connection, batch: &str) -> execution::PackageView {
    let (id, revision): (String, i64) = conn
        .query_row(
            "SELECT id,revision FROM execution_work_package WHERE projectId='p' AND batchId=?1",
            [batch],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    execution::read_package(conn, "p", &id, revision).unwrap()
}
fn fixture(cross: bool) -> Fixture {
    fixture_with_extra_entries(cross, 0)
}
fn fixture_with_extra_entries(cross: bool, extra_entries: usize) -> Fixture {
    let (conn, root, _) = published_producer_fixture(cross);
    pubsvc::ensure_schema(&conn).unwrap();
    execution::published_input_ledger::ensure_schema(&conn).unwrap();
    let temp = std::env::temp_dir().join(crate::models::new_id("narrow-fixture"));
    let storage = temp.join("execution-artifacts");
    let store = PublicationStore::open(&storage, true).unwrap();
    let worktree = storage.join("fixture-producer-worktree");
    fs::create_dir(&worktree).unwrap();
    fs::write(worktree.join("report.txt"), b"actual immutable archive").unwrap();
    let producer_batch = execution::list_batches(&conn, "p").unwrap().pop().unwrap();
    let producer_task = &producer_batch.tasks[0];
    let producer_package = task_package(&conn, &producer_batch.id);
    let source = execution::authority::validate_package(
        &conn,
        "p",
        &producer_package.id,
        producer_package.revision,
    )
    .unwrap();
    let output = &source
        .stories
        .iter()
        .find(|s| s.node.as_ref().unwrap().entity_id == "STORY-001")
        .unwrap()
        .scenarios[0]
        .artifact_outputs[0];
    let declaration_hash = hash(&serde_json::to_vec(output).unwrap());
    let mut entries = Vec::new();
    for (role, uri, bytes) in [
        (
            ArchiveRole::Artifact,
            "outputs/report.txt",
            b"actual immutable archive".as_slice(),
        ),
        (
            ArchiveRole::SourceProof,
            "proof-source.txt",
            b"fixture source".as_slice(),
        ),
        (
            ArchiveRole::VerificationProof,
            "proof-tool.txt",
            b"fixture verification".as_slice(),
        ),
        (
            ArchiveRole::FinalReview,
            "proof-review.txt",
            b"fixture review".as_slice(),
        ),
    ] {
        let e = ArchiveEntry {
            file_id: hash(uri.as_bytes()),
            role,
            relative_uri: uri.into(),
            sha256: hash(bytes),
            bytes: bytes.len() as u64,
            media_type: "text/plain".into(),
        };
        store.seal("p", &e, bytes).unwrap();
        entries.push(e);
    }
    for index in 0..extra_entries {
        let uri = format!("outputs/extra-{index:03}.txt");
        let bytes = uri.as_bytes();
        let entry = ArchiveEntry {
            file_id: hash(bytes),
            role: ArchiveRole::Artifact,
            relative_uri: uri.clone(),
            sha256: hash(bytes),
            bytes: bytes.len() as u64,
            media_type: "text/plain".into(),
        };
        store.seal("p", &entry, bytes).unwrap();
        entries.push(entry);
    }
    let context = DeliveryContext {
        project_id: "p".into(),
        task_id: producer_task.id.clone(),
        attempt_id: "archive-producer-attempt".into(),
        task_fence: 7,
        package_id: producer_package.id.clone(),
        package_revision: producer_package.revision,
        plan_hash: hash(b"producer-plan"),
        requirement_hash: source.manifest_hash.clone(),
        source_manifest_hash: source.manifest_hash.clone(),
        ac_hash: hash(b"producer-ac"),
        design_hash: hash(b"producer-design"),
        consumed_baseline: "fixture".into(),
        environment_fingerprint: "fixture".into(),
    };
    let archived = VerifiedArtifactRevision {
        revision_id: hash(b"exact-revision"),
        producer_story_id: "STORY-001".into(),
        artifact_key: "report.final".into(),
        declaration_hash: declaration_hash.clone(),
        file: ArtifactEntry {
            relative_uri: entries[0].relative_uri.clone(),
            sha256: entries[0].sha256.clone(),
            bytes: entries[0].bytes,
        },
        context: context.clone(),
        delivery_binding_hash: hash(b"producer-delivery"),
    };
    let identity = PreviewIdentity {
        project_id: "p".into(),
        producer_feature_id: "FEAT-001".into(),
        producer_batch_id: producer_batch.id.clone(),
        producer_story_id: "STORY-001".into(),
        producer_task_id: producer_task.id.clone(),
        artifact_key: "report.final".into(),
        revision_id: archived.revision_id.clone(),
        attempt_id: context.attempt_id.clone(),
        fencing_token: 7,
        package_hash: producer_package.package_hash,
        plan_hash: context.plan_hash,
        source_manifest_hash: context.source_manifest_hash,
        declaration_hash,
        delivery_binding_hash: archived.delivery_binding_hash.clone(),
        archive_manifest_hash: json_hash("nestcraft/artifact-archive/v1", &entries).unwrap(),
        verified_revision: archived,
        proof_set_hash: hash(b"proof"),
        final_review_hash: hash(b"review"),
        source_snapshot_hash: hash(b"source"),
    };
    let at = crate::models::now_ms().to_string();
    let title = "fixture publication";
    let publication = PublicationIdentity {
        publication_id: "exact-publication".into(),
        publication_hash: super::super::publication_hash(&identity, &entries, title, &at).unwrap(),
        producer: identity,
        published_at: at,
    };
    for (id, suffix) in [
        (publication.publication_id.as_str(), "selected"),
        ("project-other-publication", "unselected"),
    ] {
        let mut other = publication.clone();
        other.publication_id = id.into();
        let record = SavedPublication {
            schema_version: 1,
            identity: other,
            entries: entries.clone(),
            title: title.into(),
        };
        conn.execute("INSERT INTO execution_artifact_publication VALUES(?1,'p','FEAT-001',?2,'STORY-001',?3,'report.final',?4,?5,?6,?7,'fixture',?8,?9)",params![id,producer_batch.id,producer_task.id,record.identity.revision_id,record.identity.publication_hash,record.identity.archive_manifest_hash,suffix,serde_json::to_string(&record).unwrap(),crate::models::now_ms()]).unwrap();
    }
    let feature = if cross { "FEAT-002" } else { "FEAT-001" };
    let bound = host::for_consumer(&conn, "p", &producer_task.id).unwrap();
    let selection = PublishedInputSelection {
        successor_story_id: "STORY-002".into(),
        predecessor_story_id: "STORY-001".into(),
        artifact_key: "report.final".into(),
        publication_id: publication.publication_id.clone(),
        expected_publication_hash: publication.publication_hash.clone(),
        expected_revision: publication.revision_id.clone(),
        historical_acknowledged: true,
    };
    let mut unacknowledged = selection.clone();
    unacknowledged.historical_acknowledged = false;
    assert_eq!(
        pubsvc::check_publication_selection(&conn, &store, &bound, &unacknowledged).unwrap_err(),
        "PUBLICATION_SOURCE_HISTORICAL_ACK_REQUIRED"
    );
    execution::dispatch_preparation::tests::prepare_published_consumer_for_test(
        &conn,
        "p",
        feature,
        "STORY-002",
        vec![selection.clone()],
        &bound,
        &storage,
    )
    .unwrap();
    let batch = execution::list_batches(&conn, "p")
        .unwrap()
        .into_iter()
        .find(|b| b.id != producer_batch.id)
        .unwrap();
    let task = batch.tasks.first().unwrap();
    let package = task_package(&conn, &batch.id);
    execution::confirm_package(&conn, "p", &package.id, package.revision).unwrap();
    let consumer_source_hash =
        execution::authority::validate_package(&conn, "p", &package.id, package.revision)
            .unwrap()
            .manifest_hash;
    let plan = execution::create_plan(
        &conn,
        &execution::CreatePlanInput {
            project_id: "p".into(),
            task_id: task.id.clone(),
            phase: "implement".into(),
            plan_hash: hash(b"narrow-consumer-plan"),
            hash_rule_version: "fixture-consumer-plan".into(),
            requirement_hash: consumer_source_hash.clone(),
            design_hash: hash(b"design"),
            ac_hash: hash(b"ac"),
            authorization_ref: None,
            selected_cli: "fixture".into(),
            model_ref: "fixture".into(),
            effort: None,
            permission_policy_hash: hash(b"permission"),
            capability_manifest_hash: hash(b"capability"),
        },
    )
    .unwrap();
    let auth = execution::authorize_plan(
        &conn,
        &execution::AuthorizePlanInput {
            project_id: "p".into(),
            plan_id: plan.id,
            actor_ref: "isolated-user".into(),
            source: "user".into(),
            scope: "task".into(),
            expires_at: None,
        },
    )
    .unwrap();
    let x = pubsvc::host_consumer_context(&conn, &bound, &task.id, &plan.plan_hash).unwrap();
    let a = host::consumer_authorization(&conn, &bound, &task.id, &plan.plan_hash).unwrap();
    let frozen =
        pubsvc::freeze_published_consumption(&conn, &store, &bound, &x, &selection, &a).unwrap();
    let claim = execution::claim_task(
        &conn,
        "p",
        &task.id,
        "fixture-worker",
        task.revision,
        3_600_000,
        "fixture-epoch",
    )
    .unwrap();
    let rev: i64 = conn
        .query_row(
            "SELECT revision FROM execution_task WHERE id=?1",
            [&task.id],
            |r| r.get(0),
        )
        .unwrap();
    execution::transition_task(&conn, "p", &task.id, rev, claim.task_fence, "running", None)
        .unwrap();
    conn.execute(
        "UPDATE execution_attempt SET status='running' WHERE id=?1",
        [&claim.attempt_id],
    )
    .unwrap();
    conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,permissionMode TEXT,featureId TEXT,sessionRole TEXT);CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);").unwrap();
    conn.execute(
        "INSERT INTO session VALUES('narrow-session','p','readonly',?1,'executor')",
        [feature],
    )
    .unwrap();
    let selection_hash = execution::published_input_ledger::task_binding(&conn, "p", &task.id)
        .unwrap()
        .unwrap();
    let run = RunBinding {
        project_id: "p".into(),
        task_id: task.id.clone(),
        attempt_id: claim.attempt_id,
        task_fence: claim.task_fence,
        plan_hash: plan.plan_hash,
        authorization_id: auth.id,
        selection_hash,
        source_manifest_hash: consumer_source_hash,
    };
    let scope = narrow::ExecutionScope::from_trusted_run("narrow-session", feature, &run);
    let ctx = ToolContext {
        project_id: Some("p".into()),
        session_id: Some("narrow-session".into()),
        execution_feature_id: Some(feature.into()),
        data_dir: storage.parent().unwrap().into(),
    };
    Fixture {
        root,
        conn,
        scope,
        ctx,
        frozen,
        store,
        storage,
    }
}
impl Fixture {
    fn requests(&self) -> (ListRequest, DetailRequest, ReadRequest) {
        let f = &self.frozen;
        (
            ListRequest {
                producer_story_id: None,
                artifact_key: None,
                cursor: None,
                limit: Some(1),
            },
            DetailRequest {
                publication_id: f.publication.publication_id.clone(),
                expected_publication_hash: f.publication.publication_hash.clone(),
                cursor: None,
            },
            ReadRequest {
                publication_id: f.publication.publication_id.clone(),
                expected_publication_hash: f.publication.publication_hash.clone(),
                expected_revision: f.publication.revision_id.clone(),
                file_id: f.artifact_entries[0].file_id.clone(),
                offset: 0,
                length: Some(6),
            },
        )
    }
    fn all_rejected(&self) {
        let (l, d, r) = self.requests();
        assert!(narrow::list(&self.conn, &self.ctx, &self.scope, &l).is_err());
        assert!(narrow::detail(&self.conn, &self.ctx, &self.scope, &d).is_err());
        assert!(narrow::read(&self.conn, &self.ctx, &self.scope, &r).is_err());
    }
}
#[test]
fn narrow_real_sqlite_exact_read_same_and_cross_feature() {
    for cross in [false, true] {
        let f = fixture(cross);
        let (l, d, r) = f.requests();
        let writes = f.conn.total_changes();
        f.conn.execute_batch("PRAGMA query_only=ON").unwrap();
        let page = narrow::list(&f.conn, &f.ctx, &f.scope, &l).unwrap();
        assert_eq!(page.items.len(), 1);
        assert!(page.next_cursor.is_none());
        let detail = narrow::detail(&f.conn, &f.ctx, &f.scope, &d).unwrap();
        assert_eq!(detail.total_entries, f.frozen.artifact_entries.len());
        assert!(detail
            .entries
            .iter()
            .all(|e| e.role == pubsvc::ArchiveRole::Artifact));
        assert!(detail.events.is_empty());
        assert!(detail.consumer_task_ids.is_empty());
        assert_eq!(
            narrow::read(&f.conn, &f.ctx, &f.scope, &r).unwrap().content,
            "actual"
        );
        assert_eq!(f.conn.total_changes(), writes);
        assert!(
            ai_read::list(&f.conn, &f.ctx, &l).is_err(),
            "executor must not use ordinary project reader"
        );
        let mut ctx = ToolContext {
            project_id: f.ctx.project_id.clone(),
            session_id: f.ctx.session_id.clone(),
            execution_feature_id: None,
            data_dir: f.ctx.data_dir.clone(),
        };
        assert_eq!(
            narrow::list(&f.conn, &ctx, &f.scope, &l).unwrap_err(),
            DENIED
        );
        ctx.execution_feature_id = f.ctx.execution_feature_id.clone();
        assert_eq!(ai_read::detail(&f.conn, &ctx, &d).unwrap_err(), DENIED);
    }
}
#[test]
fn narrow_reopen_readonly_snapshot_after_producer_cleanup() {
    let f = fixture(true);
    let (l, d, r) = f.requests();
    let db = f.storage.parent().unwrap().join("narrow-reopen.sqlite");
    f.conn
        .execute("VACUUM INTO ?1", [db.to_string_lossy().as_ref()])
        .unwrap();
    // Fixture roots are both descendants of this lab's TEMP directory.
    assert!(f
        .storage
        .join("fixture-producer-worktree")
        .starts_with(std::env::temp_dir()));
    fs::remove_dir_all(&f.storage.join("fixture-producer-worktree")).unwrap();
    let c = Connection::open_with_flags(&db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let page = narrow::list(&c, &f.ctx, &f.scope, &l).unwrap();
    assert_eq!(
        page.items[0].source_currency,
        pubsvc::SourceCurrency::Unverifiable
    );
    assert_eq!(
        page.items[0].archive_integrity,
        pubsvc::ArchiveIntegrity::Verified
    );
    assert!(
        narrow::detail(&c, &f.ctx, &f.scope, &d)
            .unwrap()
            .read_allowed
    );
    assert_eq!(
        narrow::read(&c, &f.ctx, &f.scope, &r).unwrap().content,
        "actual"
    );
    assert_eq!(c.total_changes(), 0);
}
#[test]
fn narrow_denies_undeclared_publication_proofs_and_forged_scope() {
    let f = fixture(true);
    let (l, mut d, mut r) = f.requests();
    d.publication_id = "project-other-publication".into();
    r.publication_id = d.publication_id.clone();
    assert_eq!(
        narrow::detail(&f.conn, &f.ctx, &f.scope, &d).unwrap_err(),
        DENIED
    );
    assert_eq!(
        narrow::read(&f.conn, &f.ctx, &f.scope, &r).unwrap_err(),
        DENIED
    );
    let (_, _, mut r) = f.requests();
    let b = host::for_consumer(&f.conn, "p", &f.frozen.consumer_task_id).unwrap();
    let detail = pubsvc::publication_detail(
        &f.conn,
        Some(&f.store),
        &b,
        &r.publication_id,
        &r.expected_publication_hash,
        None,
    )
    .unwrap();
    r.file_id = detail
        .entries
        .iter()
        .find(|e| e.role != pubsvc::ArchiveRole::Artifact)
        .unwrap()
        .file_id
        .clone();
    assert_eq!(
        narrow::read(&f.conn, &f.ctx, &f.scope, &r).unwrap_err(),
        DENIED
    );
    for (field, value) in [
        ("project", "other"),
        ("session", "other"),
        ("feature", "FEAT-001"),
    ] {
        let mut ctx = ToolContext {
            project_id: f.ctx.project_id.clone(),
            session_id: f.ctx.session_id.clone(),
            execution_feature_id: f.ctx.execution_feature_id.clone(),
            data_dir: f.ctx.data_dir.clone(),
        };
        match field {
            "project" => ctx.project_id = Some(value.into()),
            "session" => ctx.session_id = Some(value.into()),
            _ => ctx.execution_feature_id = Some(value.into()),
        };
        assert_eq!(
            narrow::list(&f.conn, &ctx, &f.scope, &l).unwrap_err(),
            DENIED
        );
    }
}
#[test]
fn narrow_rechecks_original_authorization_and_latest_plan() {
    for mode in ["revoked", "expired", "replaced", "plan"] {
        let f = fixture(true);
        match mode {
            "revoked" => {
                f.conn
                    .execute("UPDATE execution_plan_authorization SET revokedAt=1", [])
                    .unwrap();
            }
            "expired" => {
                f.conn
                    .execute("UPDATE execution_plan_authorization SET expiresAt=0", [])
                    .unwrap();
            }
            "replaced" => {
                f.conn.execute("INSERT INTO execution_plan_authorization SELECT 'replacement',projectId,planHash,actorRef,source,scope,NULL,NULL,createdAt+1 FROM execution_plan_authorization WHERE id=?1",[&f.scope.run.authorization_id]).unwrap();
            }
            _ => {
                f.conn
                    .execute("UPDATE execution_plan SET planHash='new-plan'", [])
                    .unwrap();
            }
        }
        f.all_rejected();
    }
}
#[test]
fn narrow_attempt_fence_stop_session_and_capability_fail_closed() {
    for sql in [
        "UPDATE execution_task SET fencingToken=fencingToken+1",
        "UPDATE execution_task SET currentAttemptId='stale'",
        "UPDATE execution_task SET stopPending=1",
        "UPDATE execution_attempt SET leaseUntil=0",
        "UPDATE session SET featureId='FEAT-OTHER'",
        "UPDATE session SET sessionRole='ordinary'",
        "UPDATE session SET projectId='other'",
        "UPDATE session SET permissionMode='unknown'",
        "DELETE FROM session",
        "INSERT INTO capability VALUES('tool','workbench.artifact_publication_read',0)",
    ] {
        let f = fixture(true);
        f.conn.execute(sql, []).unwrap();
        let (_, _, r) = f.requests();
        assert!(
            narrow::read(&f.conn, &f.ctx, &f.scope, &r).is_err(),
            "{sql}"
        );
    }
}
#[test]
fn narrow_manifest_frozen_selection_and_source_changes_rejected() {
    for mode in ["manifest", "selection", "frozen", "source", "ack"] {
        let f = fixture(true);
        match mode {
            "manifest" => {
                f.conn
                    .execute("UPDATE execution_batch SET dependencyManifestJson='{}'", [])
                    .unwrap();
            }
            "selection" => {
                f.conn
                    .execute(
                        "UPDATE execution_published_input_selection SET publicationHash='other'",
                        [],
                    )
                    .unwrap();
            }
            "frozen" => {
                f.conn
                    .execute_batch("DROP TRIGGER IF EXISTS immutable_published_consumption_update")
                    .unwrap();
                let triggers: Vec<String> = {
                    let mut q=f.conn.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='execution_published_artifact_consumption'").unwrap();
                    q.query_map([], |r| r.get(0))
                        .unwrap()
                        .collect::<Result<_, _>>()
                        .unwrap()
                };
                for name in triggers {
                    f.conn
                        .execute_batch(&format!("DROP TRIGGER {name}"))
                        .unwrap();
                }
                f.conn
                    .execute(
                        "UPDATE execution_published_artifact_consumption SET payloadJson='{}'",
                        [],
                    )
                    .unwrap();
            }
            "ack" => {
                f.conn
                    .execute(
                        "UPDATE execution_published_input_selection SET historicalAcknowledged=0",
                        [],
                    )
                    .unwrap();
            }
            _ => {
                let path = f.root.join("docs/Plan/Story/STORY-002-test.md");
                let t = fs::read_to_string(&path).unwrap();
                fs::write(path, format!("{t}\nchanged source\n")).unwrap();
            }
        }
        f.all_rejected();
    }
}
#[test]
fn narrow_archive_revocation_corruption_and_missing_proof_rejected() {
    for mode in ["revoke", "artifact", "proof", "missing"] {
        let f = fixture(true);
        let (l, d, r) = f.requests();
        if mode == "revoke" {
            let b = host::for_consumer(&f.conn, "p", &f.frozen.consumer_task_id).unwrap();
            pubsvc::revoke_artifact_publication(
                &f.conn,
                &b,
                &r.publication_id,
                &r.expected_publication_hash,
                "narrow-revoke",
                "fixture revoke",
                &host::test_decision(&r.expected_publication_hash, "", ""),
            )
            .unwrap();
        } else {
            let b = host::for_consumer(&f.conn, "p", &f.frozen.consumer_task_id).unwrap();
            let det = pubsvc::publication_detail(
                &f.conn,
                Some(&f.store),
                &b,
                &d.publication_id,
                &d.expected_publication_hash,
                None,
            )
            .unwrap();
            let entry = det
                .entries
                .iter()
                .find(|e| {
                    if mode == "artifact" {
                        e.role == pubsvc::ArchiveRole::Artifact
                    } else {
                        e.role == pubsvc::ArchiveRole::SourceProof
                    }
                })
                .unwrap();
            let object = f
                .storage
                .join(hash(b"p").trim_start_matches("sha256:"))
                .join("objects")
                .join(entry.sha256.trim_start_matches("sha256:"));
            if mode == "missing" {
                fs::remove_file(object).unwrap();
            } else {
                fs::write(object, b"corrupt archive").unwrap();
            }
        }
        assert!(narrow::list(&f.conn, &f.ctx, &f.scope, &l).is_err());
        assert!(narrow::detail(&f.conn, &f.ctx, &f.scope, &d).is_err());
        assert!(narrow::read(&f.conn, &f.ctx, &f.scope, &r).is_err());
    }
}
#[test]
fn narrow_ranges_filters_and_cursors_do_not_broaden_access() {
    let f = fixture_with_extra_entries(true, 100);
    let (mut l, d, mut r) = f.requests();
    for (offset, length) in [(0, 0), (0, pubsvc::MAX_CHUNK + 1), (u64::MAX, 1)] {
        r.offset = offset;
        r.length = Some(length);
        assert_eq!(
            narrow::read(&f.conn, &f.ctx, &f.scope, &r).unwrap_err(),
            "PUBLICATION_READ_RANGE"
        );
    }
    l.producer_story_id = Some("STORY-OTHER".into());
    assert!(narrow::list(&f.conn, &f.ctx, &f.scope, &l)
        .unwrap()
        .items
        .is_empty());
    l.producer_story_id = None;
    l.cursor = Some("{}".into());
    assert!(narrow::list(&f.conn, &f.ctx, &f.scope, &l).is_err());
    let page = narrow::detail(&f.conn, &f.ctx, &f.scope, &d).unwrap();
    assert_eq!(page.entries.len(), 100);
    assert_eq!(page.total_entries, 101);
    let mut next = d;
    next.cursor = page.next_cursor;
    assert!(next.cursor.is_some());
    let end = narrow::detail(&f.conn, &f.ctx, &f.scope, &next).unwrap();
    assert_eq!(end.entries, f.frozen.artifact_entries[100..]);
    assert!(end.next_cursor.is_none());
    let (_, inputs) = authorize_inputs(&f.conn, &f.ctx, &f.scope, Action::List).unwrap();
    l.cursor = Some(
        cursor(
            "p",
            None,
            None,
            Some(anchor(&f.scope, &inputs).unwrap()),
            String::new(),
            f.frozen.publication.publication_id.clone(),
        )
        .unwrap(),
    );
    assert!(narrow::list(&f.conn, &f.ctx, &f.scope, &l)
        .unwrap()
        .items
        .is_empty());
    f.conn.execute("INSERT INTO session SELECT 'second-session',projectId,permissionMode,featureId,sessionRole FROM session WHERE id='narrow-session'", []).unwrap();
    let scope =
        ExecutionScope::from_trusted_run("second-session", &f.scope.feature_id, &f.scope.run);
    let ctx = ToolContext {
        project_id: f.ctx.project_id.clone(),
        session_id: Some("second-session".into()),
        execution_feature_id: f.ctx.execution_feature_id.clone(),
        data_dir: f.ctx.data_dir.clone(),
    };
    assert_eq!(
        narrow::list(&f.conn, &ctx, &scope, &l).unwrap_err(),
        "PUBLICATION_CURSOR_INVALID"
    );
    assert_eq!(
        narrow::detail(&f.conn, &ctx, &scope, &next).unwrap_err(),
        "PUBLICATION_CURSOR_INVALID"
    );
    next.cursor = None;
    assert!(narrow::detail(&f.conn, &ctx, &scope, &next).is_ok());
}

#[test]
fn narrow_return_gate_withholds_bytes_when_original_authorization_changes_after_io() {
    let f = fixture(true);
    let (_, _, r) = f.requests();
    assert_eq!(
        narrow::read(&f.conn, &f.ctx, &f.scope, &r).unwrap().content,
        "actual"
    );
    let error = read_checked(&f.conn, &f.ctx, &f.scope, &r, || {
        assert_eq!(
            f.conn
                .execute(
                    "UPDATE execution_plan_authorization SET revokedAt=1 WHERE id=?1",
                    [&f.scope.run.authorization_id]
                )
                .unwrap(),
            1
        );
    })
    .unwrap_err();
    assert_eq!(error, "CONSUMER_PLAN_STALE");

    let f = fixture(true);
    let (_, _, r) = f.requests();
    let b = host::for_consumer(&f.conn, "p", &f.frozen.consumer_task_id).unwrap();
    let (_, saved) = load_frozen(&f.conn, &b, &f.scope, &f.frozen.selection).unwrap();
    let proof = saved
        .entries
        .iter()
        .find(|e| e.role == ArchiveRole::SourceProof)
        .unwrap();
    let object = f
        .storage
        .join(hash(b"p").trim_start_matches("sha256:"))
        .join("objects")
        .join(proof.sha256.trim_start_matches("sha256:"));
    let error = read_checked(&f.conn, &f.ctx, &f.scope, &r, || {
        fs::write(object, b"proof changed after artifact read").unwrap();
    })
    .unwrap_err();
    assert_eq!(error, "PUBLICATION_CORRUPT");
}
