//! Runs against the REAL existing delivery validation/review fixture. No SQL
//! seeded publication success substitutes for resolve/assess/complete.
use super::*;
use crate::commands::execution_artifact_publications::{self as pubsvc, host};
pub(super) fn fixture() -> tests::Fixture {
    let mut f = tests::fixture_declared(true);
    // Legacy test fixture uses short literal plan hashes and lacks two production
    // columns. Normalize ONLY fixture data before generating trusted proofs.
    f.conn
        .execute_batch("ALTER TABLE execution_work_package ADD COLUMN packageHash TEXT;")
        .unwrap();
    let h = hash(b"plan");
    let ac = hash(b"ac");
    let design = hash(b"design");
    f.conn
        .execute(
            "UPDATE execution_plan SET planHash=?1,acHash=?2,designHash=?3 WHERE taskId='t'",
            params![h, ac, design],
        )
        .unwrap();
    f.conn
        .execute(
            "UPDATE execution_plan_authorization SET planHash=?1 WHERE planHash='plan'",
            [&h],
        )
        .unwrap();
    f.conn
        .execute("UPDATE execution_worker_receipt SET planHash=?1", [&h])
        .unwrap();
    f.conn
        .execute(
            "UPDATE execution_work_package SET packageHash=?1",
            [hash(b"package")],
        )
        .unwrap();
    f.c.plan_hash = h;
    f.c.ac_hash = ac;
    f.c.design_hash = design;
    f.conn
        .execute(
            "UPDATE execution_task SET status='succeeded' WHERE id='t'",
            [],
        )
        .unwrap();
    tests::complete(&f);
    pubsvc::ensure_schema(&f.conn).unwrap();
    f
}
fn decision(p: &pubsvc::PublicationPreview) -> pubsvc::TrustedUserDecision {
    host::test_decision(&p.preview_hash, &p.task_id, &p.artifact_key)
}
pub(super) fn freeze_real_consumer(
    f: &tests::Fixture,
) -> (
    pubsvc::PublicationStore,
    pubsvc::BoundProject,
    pubsvc::FrozenPublishedInput,
    PathBuf,
) {
    let b = host::for_consumer(&f.conn, "p", "t").unwrap();
    let storage = f.root.parent().unwrap().join("consumer-store");
    let s = pubsvc::PublicationStore::open(&storage, true).unwrap();
    // The preview hash carries a five minute expiry bucket. Keep this real
    // publication fixture away from the bucket edge so a slow CI worker does
    // not turn the immediate preview→publish operation into an intentional
    // stale-preview rejection.
    let p = loop {
        let candidate =
            pubsvc::preview_artifact_publication(&f.conn, &b, "t", "report.final").unwrap();
        let expires_at = candidate.expires_at.parse::<i64>().unwrap();
        if expires_at - crate::models::now_ms() >= 1_000 {
            break candidate;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    };
    let op = pubsvc::publish_artifact_from_preview(
        &f.conn,
        &s,
        &b,
        &p.preview_hash,
        &p.expected_revision,
        "consumer-publish",
        &decision(&p),
    )
    .unwrap();
    assert_eq!(op.state, "published");
    // Extend the legacy in-memory delivery fixture to the production authorization
    // columns; the authorization itself is selected through the real host/service.
    f.conn.execute_batch("ALTER TABLE execution_task ADD COLUMN revision INTEGER NOT NULL DEFAULT 1; ALTER TABLE execution_task ADD COLUMN activeKeyHeld INTEGER NOT NULL DEFAULT 0; ALTER TABLE execution_task ADD COLUMN finalBlocked INTEGER NOT NULL DEFAULT 0; ALTER TABLE execution_task ADD COLUMN blockedReason TEXT; ALTER TABLE execution_work_package ADD COLUMN batchId TEXT; ALTER TABLE execution_work_package ADD COLUMN workLevel TEXT; UPDATE execution_work_package SET batchId='batch',workLevel='story'; ALTER TABLE execution_work_package_story ADD COLUMN sourceHash TEXT; ALTER TABLE execution_obligation ADD COLUMN sourceLocator TEXT; ALTER TABLE execution_plan_authorization ADD COLUMN id TEXT; ALTER TABLE execution_plan_authorization ADD COLUMN createdAt INTEGER; UPDATE execution_plan_authorization SET id='consumer-auth-1',createdAt=1 WHERE planHash='consumer-plan'; CREATE TABLE execution_published_input_selection(projectId TEXT,batchId TEXT,successorStoryId TEXT,predecessorStoryId TEXT,artifactKey TEXT,payloadJson TEXT);").unwrap();
    // Use the complete authority denominator and canonical package hash. Literal
    // fixture placeholders are not valid source locators, Story hashes, or package hashes.
    use super::super::{authority, CreatePackageInput, ObligationInput, PackageStoryInput};
    let live = crate::commands::projects::compile_feature_manifest(&f.root, "FEAT-001").unwrap();
    assert!(live.ready, "{:?}", live.blocking_issues);
    let mut package = CreatePackageInput {
        project_id: "p".into(),
        batch_id: Some("batch".into()),
        feature_id: "FEAT-001".into(),
        work_level: "story".into(),
        source_manifest_hash: live.manifest_hash,
        package_hash: String::new(),
        stories: Vec::new(),
        obligations: Vec::new(),
    };
    for story in live.stories {
        let id = story.node.unwrap().entity_id;
        let source_hash = story.document_hash.unwrap();
        f.conn
            .execute(
                "UPDATE execution_work_package_story SET sourceHash=?1 WHERE storyId=?2",
                params![source_hash, id],
            )
            .unwrap();
        package.stories.push(PackageStoryInput {
            story_id: id,
            feature_id: "FEAT-001".into(),
            source_hash,
            disposition: "execute".into(),
            reason_ref: None,
        });
    }
    for o in live.obligations {
        let locator = format!("{}#L{}", o.source_uri, o.line);
        f.conn
            .execute(
                "UPDATE execution_obligation SET sourceLocator=?1 WHERE obligationId=?2",
                params![locator, o.obligation_id],
            )
            .unwrap();
        package.obligations.push(ObligationInput {
            obligation_id: o.obligation_id,
            owner_story_id: o.owner_story_id,
            kind: if o.kind == "scenario" {
                "rule".into()
            } else {
                o.kind
            },
            source_locator: locator,
            source_hash: o.source_hash,
            applicability: "required".into(),
            applicability_basis_ref: None,
            method_ref: Some("manual:observed".into()),
            manifest_item_hash: o.item_hash,
        });
    }
    let package_hash = authority::package_hash(&package).unwrap();
    f.conn
        .execute(
            "UPDATE execution_work_package SET packageHash=?1 WHERE id='w'",
            [package_hash],
        )
        .unwrap();

    let publication = op.publication.unwrap();
    let selection = pubsvc::PublishedInputSelection {
        successor_story_id: "STORY-002".into(),
        predecessor_story_id: "STORY-001".into(),
        artifact_key: "report.final".into(),
        publication_id: publication.publication_id.clone(),
        expected_publication_hash: publication.publication_hash.clone(),
        expected_revision: publication.revision_id.clone(),
        historical_acknowledged: false,
    };
    let payload = serde_json::to_string(&selection).unwrap();
    f.conn.execute("INSERT INTO execution_published_input_selection VALUES('p','batch','STORY-002','STORY-001','report.final',?1)",[payload]).unwrap();
    let x = pubsvc::host_consumer_context(&f.conn, &b, "consumer", "consumer-plan").unwrap();
    let a = host::consumer_authorization(&f.conn, &b, "consumer", "consumer-plan").unwrap();
    let frozen = pubsvc::freeze_published_consumption(&f.conn, &s, &b, &x, &selection, &a).unwrap();
    (s, b, frozen, storage)
}
#[test]
#[cfg(windows)]
fn publish_real_delivery_then_clean_worker_and_reopen_db() {
    let f = fixture();
    let b = host::for_consumer(&f.conn, "p", "t").unwrap();
    let storage = f.root.parent().unwrap().join("execution-artifacts");
    let s = pubsvc::PublicationStore::open(&storage, true).unwrap();
    let p = pubsvc::preview_artifact_publication(&f.conn, &b, "t", "report.final").unwrap();
    assert!(p
        .entries
        .iter()
        .any(|e| e.role == pubsvc::ArchiveRole::FinalReview));
    let r = pubsvc::publish_artifact_from_preview(
        &f.conn,
        &s,
        &b,
        &p.preview_hash,
        &p.expected_revision,
        "publish-1",
        &decision(&p),
    )
    .unwrap();
    assert_eq!(r.state, "published");
    let publication = r.publication.unwrap();
    assert_eq!(
        pubsvc::publish_artifact_from_preview(
            &f.conn,
            &s,
            &b,
            &p.preview_hash,
            &p.expected_revision,
            "publish-1",
            &decision(&p)
        )
        .unwrap()
        .publication
        .unwrap()
        .publication_id,
        publication.publication_id
    );
    assert_eq!(
        pubsvc::publish_artifact_from_preview(
            &f.conn,
            &s,
            &b,
            &hash(b"different"),
            &p.expected_revision,
            "publish-1",
            &host::test_decision(&hash(b"different"), &p.task_id, &p.artifact_key)
        )
        .unwrap_err(),
        "REQUEST_PAYLOAD_CONFLICT"
    );
    // Freeze a SQLite copy using SQLite's consistent VACUUM INTO, then open a new
    // connection. Only this isolated fixture worktree is removed.
    let db = f.root.parent().unwrap().join("reopened.sqlite");
    f.conn
        .execute("VACUUM INTO ?1", [db.to_string_lossy().as_ref()])
        .unwrap();
    fs::remove_dir_all(&f.worktree).unwrap();
    let c = Connection::open(&db).unwrap();
    let s = pubsvc::PublicationStore::open(&storage, false).unwrap();
    let b = host::for_consumer(&c, "p", "t").unwrap();
    let d = pubsvc::publication_detail(
        &c,
        Some(&s),
        &b,
        &publication.publication_id,
        &publication.publication_hash,
        None,
    )
    .unwrap();
    assert_eq!(d.summary.status, pubsvc::PublicationStatus::Historical);
    assert_eq!(
        d.summary.source_currency,
        pubsvc::SourceCurrency::Unverifiable
    );
    assert_eq!(
        d.summary.archive_integrity,
        pubsvc::ArchiveIntegrity::Verified
    );
    for e in &d.entries {
        let chunk = pubsvc::read_published_artifact(
            &c,
            &s,
            &b,
            &publication.publication_id,
            &publication.publication_hash,
            &publication.revision_id,
            &e.file_id,
            0,
            512 * 1024,
        )
        .unwrap();
        assert_eq!(chunk.file_sha256, e.sha256);
        assert_eq!(chunk.file_bytes, e.bytes);
    }
    let child=std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact","commands::execution::delivery::publication_integration_tests::publication_child_reads_archive","--nocapture"]).env("CR111_PUBLICATION_CHILD_DB",&db).env("CR111_PUBLICATION_CHILD_STORE",&storage).env("CR111_PUBLICATION_CHILD_ID",&publication.publication_id).env("CR111_PUBLICATION_CHILD_HASH",&publication.publication_hash).output().unwrap();
    assert!(
        child.status.success(),
        "{}",
        String::from_utf8_lossy(&child.stderr)
    );
    assert!(String::from_utf8_lossy(&child.stdout).contains("PUBLICATION_CHILD_EXACT_BYTES"));
    let artifact = d
        .entries
        .iter()
        .find(|e| e.role == pubsvc::ArchiveRole::Artifact)
        .unwrap();
    let chunk = pubsvc::read_published_artifact(
        &c,
        &s,
        &b,
        &publication.publication_id,
        &publication.publication_hash,
        &publication.revision_id,
        &artifact.file_id,
        0,
        512 * 1024,
    )
    .unwrap();
    assert_eq!(chunk.content, "actual immutable artifact");
    use crate::commands::ai_tools::ToolContext;
    use pubsvc::ai_read::{self, DetailRequest, ListRequest, ReadRequest};
    c.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,permissionMode TEXT); INSERT INTO session VALUES('s','p','readonly'); CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER); INSERT INTO project VALUES('other','code',''); INSERT INTO session VALUES('s-other','other','plan');").unwrap();
    let ctx = ToolContext {
        project_id: Some("p".into()),
        session_id: Some("s".into()),
        execution_feature_id: None,
        data_dir: storage.parent().unwrap().into(),
    };
    let list = ListRequest {
        producer_story_id: None,
        artifact_key: None,
        cursor: None,
        limit: None,
    };
    let detail = DetailRequest {
        publication_id: publication.publication_id.clone(),
        expected_publication_hash: publication.publication_hash.clone(),
        cursor: None,
    };
    let read = ReadRequest {
        publication_id: publication.publication_id.clone(),
        expected_publication_hash: publication.publication_hash.clone(),
        expected_revision: publication.revision_id.clone(),
        file_id: artifact.file_id.clone(),
        offset: 0,
        length: Some(6),
    };
    assert_eq!(
        ai_read::list(&c, &ctx, &list).unwrap().items[0].publication_id,
        publication.publication_id
    );
    assert!(ai_read::detail(&c, &ctx, &detail).unwrap().read_allowed);
    assert_eq!(ai_read::read(&c, &ctx, &read).unwrap().content, "actual");
    c.execute("UPDATE session SET permissionMode='plan' WHERE id='s'", [])
        .unwrap();
    assert_eq!(ai_read::read(&c, &ctx, &read).unwrap().next_offset, Some(6));
    let other = ToolContext {
        project_id: Some("other".into()),
        session_id: Some("s-other".into()),
        data_dir: ctx.data_dir.clone(),
        execution_feature_id: None,
    };
    assert!(ai_read::list(&c, &other, &list).unwrap().items.is_empty());
    assert_eq!(
        ai_read::detail(&c, &other, &detail).unwrap_err(),
        "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED"
    );
    assert_eq!(
        ai_read::read(&c, &other, &read).unwrap_err(),
        "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED"
    );
    let d = host::test_decision(&publication.publication_hash, "", "");
    pubsvc::revoke_artifact_publication(
        &c,
        &b,
        &publication.publication_id,
        &publication.publication_hash,
        "revoke-1",
        "superseded",
        &d,
    )
    .unwrap();
    pubsvc::revoke_artifact_publication(
        &c,
        &b,
        &publication.publication_id,
        &publication.publication_hash,
        "revoke-2",
        "repeat",
        &d,
    )
    .unwrap();
    assert_eq!(c.query_row("SELECT count(*) FROM execution_artifact_publication_event WHERE projectId='p' AND publicationId=?1 AND type='revoked'",[&publication.publication_id],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(c.query_row("SELECT reason FROM execution_artifact_publication_event WHERE projectId='p' AND publicationId=?1 AND type='revoked'",[&publication.publication_id],|r|r.get::<_,String>(0)).unwrap(),"superseded");
    assert_eq!(c.query_row("SELECT count(*) FROM execution_artifact_publication WHERE projectId='p' AND publicationId=?1",[&publication.publication_id],|r|r.get::<_,i64>(0)).unwrap(),1);
    assert_eq!(
        pubsvc::read_published_artifact(
            &c,
            &s,
            &b,
            &publication.publication_id,
            &publication.publication_hash,
            &publication.revision_id,
            &artifact.file_id,
            0,
            10
        )
        .unwrap_err(),
        "PUBLICATION_REVOKED"
    );
    assert!(pubsvc::publication_detail(
        &c,
        Some(&s),
        &b,
        &publication.publication_id,
        &publication.publication_hash,
        None
    )
    .is_ok());
    assert_eq!(
        ai_read::list(&c, &ctx, &list).unwrap().items[0].status,
        pubsvc::PublicationStatus::Revoked
    );
    assert!(!ai_read::detail(&c, &ctx, &detail).unwrap().read_allowed);
    assert_eq!(
        ai_read::read(&c, &ctx, &read).unwrap_err(),
        "PUBLICATION_REVOKED"
    );
}
#[test]
#[cfg(windows)]
fn publication_owner_resolution_ignores_unreachable_historical_duplicate() {
    let f = fixture();
    let b = host::for_consumer(&f.conn, "p", "t").unwrap();
    let s = pubsvc::PublicationStore::open(&f.root.parent().unwrap().join("history-store"), true)
        .unwrap();
    let p = pubsvc::preview_artifact_publication(&f.conn, &b, "t", "report.final").unwrap();
    let op = pubsvc::publish_artifact_from_preview(
        &f.conn,
        &s,
        &b,
        &p.preview_hash,
        &p.expected_revision,
        "history-publish",
        &decision(&p),
    )
    .unwrap();
    let publication = op.publication.unwrap();
    let old = f.root.join("docs/Plan/Story/STORY-001.md");
    let history = f.root.join("docs/Plan/Story/history");
    fs::create_dir_all(&history).unwrap();
    fs::copy(&old, history.join("STORY-001-archive.md")).unwrap();
    let selection = pubsvc::PublishedInputSelection {
        successor_story_id: "STORY-002".into(),
        predecessor_story_id: "STORY-001".into(),
        artifact_key: "report.final".into(),
        publication_id: publication.publication_id.clone(),
        expected_publication_hash: publication.publication_hash.clone(),
        expected_revision: publication.revision_id.clone(),
        historical_acknowledged: true,
    };
    let checked = pubsvc::check_publication_selection(&f.conn, &s, &b, &selection).unwrap();
    assert_eq!(checked.status, pubsvc::PublicationStatus::Historical);
    assert_eq!(
        checked.archive_integrity,
        pubsvc::ArchiveIntegrity::Verified
    );
}
#[test]
#[cfg(windows)]
fn frozen_input_rejects_reauthorization_and_rechecks_cas_independently() {
    let f = fixture();
    let (s, b, frozen, storage) = freeze_real_consumer(&f);
    let before = pubsvc::validate_published_consumption(
        &f.conn,
        &s,
        &b,
        "consumer",
        "consumer-plan",
        &frozen.frozen_input_hash,
    )
    .unwrap();
    assert!(before.valid, "{before:?}");
    f.conn.execute("INSERT INTO execution_plan_authorization(projectId,planHash,revokedAt,expiresAt,actorRef,source,scope,id,createdAt) VALUES('p','consumer-plan',NULL,NULL,'user','trusted-test','task','consumer-auth-2',2)",[]).unwrap();
    let changed = pubsvc::validate_published_consumption(
        &f.conn,
        &s,
        &b,
        "consumer",
        "consumer-plan",
        &frozen.frozen_input_hash,
    )
    .unwrap();
    assert!(!changed.valid);
    assert_eq!(changed.state, "authorizationChanged");
    f.conn
        .execute(
            "UPDATE execution_plan_authorization SET expiresAt=0 WHERE id='consumer-auth-2'",
            [],
        )
        .unwrap();
    let expired = pubsvc::validate_published_consumption(
        &f.conn,
        &s,
        &b,
        "consumer",
        "consumer-plan",
        &frozen.frozen_input_hash,
    )
    .unwrap();
    assert_eq!(expired.state, "authorizationChanged");
    f.conn
        .execute(
            "DELETE FROM execution_plan_authorization WHERE id='consumer-auth-2'",
            [],
        )
        .unwrap();
    let file = frozen.artifact_entries.first().unwrap();
    let object = storage
        .join(hash(b"p").trim_start_matches("sha256:"))
        .join("objects")
        .join(file.sha256.trim_start_matches("sha256:"));
    fs::write(&object, b"tampered after freeze").unwrap();
    let corrupt = pubsvc::validate_published_consumption(
        &f.conn,
        &s,
        &b,
        "consumer",
        "consumer-plan",
        &frozen.frozen_input_hash,
    )
    .unwrap();
    assert!(!corrupt.valid);
    assert_eq!(corrupt.state, "corrupt");
}
#[test]
#[cfg(windows)]
fn source_change_after_preview_blocks_publish_without_success_record() {
    let f = fixture();
    let b = host::for_consumer(&f.conn, "p", "t").unwrap();
    let s = pubsvc::PublicationStore::open(&f.root.parent().unwrap().join("store"), true).unwrap();
    let p = pubsvc::preview_artifact_publication(&f.conn, &b, "t", "report.final").unwrap();
    fs::write(f.worktree.join("artifact.txt"), "changed").unwrap();
    assert!(pubsvc::publish_artifact_from_preview(
        &f.conn,
        &s,
        &b,
        &p.preview_hash,
        &p.expected_revision,
        "blocked",
        &decision(&p)
    )
    .is_err());
    assert_eq!(
        f.conn
            .query_row(
                "SELECT count(*) FROM execution_artifact_publication",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    )
}
#[test]
#[cfg(windows)]
fn publication_child_reads_archive() {
    let Ok(db) = std::env::var("CR111_PUBLICATION_CHILD_DB") else {
        return;
    };
    let c = Connection::open(db).unwrap();
    let s = pubsvc::PublicationStore::open(
        Path::new(&std::env::var("CR111_PUBLICATION_CHILD_STORE").unwrap()),
        false,
    )
    .unwrap();
    let b = host::for_consumer(&c, "p", "t").unwrap();
    let id = std::env::var("CR111_PUBLICATION_CHILD_ID").unwrap();
    let hash = std::env::var("CR111_PUBLICATION_CHILD_HASH").unwrap();
    let d = pubsvc::publication_detail(&c, Some(&s), &b, &id, &hash, None).unwrap();
    let e = d
        .entries
        .iter()
        .find(|e| e.role == pubsvc::ArchiveRole::Artifact)
        .unwrap();
    let chunk = pubsvc::read_published_artifact(
        &c,
        &s,
        &b,
        &id,
        &hash,
        &d.summary.revision_id,
        &e.file_id,
        0,
        512 * 1024,
    )
    .unwrap();
    assert_eq!(chunk.content, "actual immutable artifact");
    println!("PUBLICATION_CHILD_EXACT_BYTES");
}
#[test]
#[cfg(windows)]
fn transaction_abort_keeps_objects_invisible_and_request_unknown() {
    let f = fixture();
    let b = host::for_consumer(&f.conn, "p", "t").unwrap();
    let s = pubsvc::PublicationStore::open(&f.root.parent().unwrap().join("store"), true).unwrap();
    let p = pubsvc::preview_artifact_publication(&f.conn, &b, "t", "report.final").unwrap();
    f.conn.execute_batch("CREATE TRIGGER abort_publication BEFORE INSERT ON execution_artifact_publication BEGIN SELECT RAISE(ABORT,'injected');END;").unwrap();
    assert_eq!(
        pubsvc::publish_artifact_from_preview(
            &f.conn,
            &s,
            &b,
            &p.preview_hash,
            &p.expected_revision,
            "abort-1",
            &decision(&p)
        )
        .unwrap_err(),
        "PUBLICATION_OPERATION_UNKNOWN"
    );
    let page = pubsvc::list_artifact_publications(
        &f.conn,
        Some(&s),
        &b,
        &pubsvc::PublicationFilter::default(),
    )
    .unwrap();
    assert!(page.items.is_empty());
    let o = pubsvc::publication_operation_status(&f.conn, Some(&s), &b, "abort-1").unwrap();
    assert_eq!(o.state, "unknown");
    assert_eq!(
        pubsvc::publish_artifact_from_preview(
            &f.conn,
            &s,
            &b,
            &p.preview_hash,
            &p.expected_revision,
            "abort-1",
            &decision(&p)
        )
        .unwrap()
        .state,
        "unknown"
    );
}
