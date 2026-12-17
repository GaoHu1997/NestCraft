use super::store::{check_entries, digest, relative};
use super::*;
use rusqlite::Connection;
use std::{fs, path::PathBuf};
fn entry(role: ArchiveRole, name: &str, data: &[u8]) -> ArchiveEntry {
    ArchiveEntry {
        file_id: name.into(),
        role,
        relative_uri: name.into(),
        sha256: digest(data),
        bytes: data.len() as u64,
        media_type: "text/plain".into(),
    }
}
fn entries() -> Vec<ArchiveEntry> {
    vec![
        entry(ArchiveRole::Artifact, "out.txt", b"exact"),
        entry(ArchiveRole::SourceProof, "source.txt", b"source"),
        entry(ArchiveRole::VerificationProof, "proof.txt", b"proof"),
        entry(ArchiveRole::FinalReview, "review.txt", b"review"),
    ]
}
#[test]
fn hash_dialect_and_path_attacks() {
    assert!(valid_hash(&digest(b"")));
    for h in [
        "A".repeat(64),
        format!("sha256:{}", "A".repeat(64)),
        "sha256:abc".into(),
    ] {
        assert!(!valid_hash(&h))
    }
    for s in [
        "../x",
        "/x",
        "x:y",
        "x\\y",
        "x//y",
        "CON.txt",
        "x/COM1.log",
        "x.",
        "x/../y",
    ] {
        assert!(relative(s).is_err(), "{s}")
    }
}
#[test]
fn all_proof_roles_and_case_collision_are_mandatory() {
    let v = entries();
    assert_eq!(check_entries(&v).unwrap().actual_files, 4);
    for i in 0..4 {
        let mut x = v.clone();
        x.remove(i);
        assert_eq!(
            check_entries(&x).unwrap_err(),
            "PUBLICATION_PROOF_INCOMPLETE"
        )
    }
    let mut x = v.clone();
    x.push(entry(ArchiveRole::Artifact, "OUT.TXT", b"other"));
    assert_eq!(
        check_entries(&x).unwrap_err(),
        "PUBLICATION_MANIFEST_INVALID"
    )
}
#[test]
fn budget_never_truncates_proof() {
    let mut v = entries();
    v[1].bytes = SINGLE_FILE_LIMIT + 1;
    assert_eq!(
        check_entries(&v).unwrap_err(),
        "PUBLICATION_RESOURCE_BUDGET"
    );
    let mut v = entries();
    for e in &mut v {
        e.bytes = SINGLE_FILE_LIMIT
    }
    assert!(check_entries(&v).is_ok());
    v.push(entry(ArchiveRole::VerificationProof, "one.txt", b"x"));
    assert_eq!(
        check_entries(&v).unwrap_err(),
        "PUBLICATION_RESOURCE_BUDGET"
    )
}
#[test]
fn schema_repeat_upgrade_and_unknown_recovery() {
    let c = Connection::open_in_memory().unwrap();
    ensure_schema(&c).unwrap();
    ensure_schema(&c).unwrap();
    c.execute("INSERT INTO execution_artifact_publication_operation(projectId,requestId,digest,kind,previewHash,state,createdAt,updatedAt) VALUES('p','r','h','publish','preview','preparing',1,1)",[]).unwrap();
    assert_eq!(recover_interrupted_publications(&c).unwrap(), 1);
    assert_eq!(recover_interrupted_publications(&c).unwrap(), 0);
    let n: i64 = c
        .query_row(
            "SELECT count(*) FROM execution_artifact_publication",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(n, 0)
}
#[test]
fn published_identity_files_events_and_frozen_consumption_are_append_only() {
    let c = Connection::open_in_memory().unwrap();
    ensure_schema(&c).unwrap();
    c.execute_batch("INSERT INTO execution_artifact_publication VALUES('pub','p','FEAT','batch','STORY-1','task','key','rev','pubhash','manifest','req','digest','{}',1); INSERT INTO execution_artifact_publication_file VALUES('pub','p','file','artifact','a.txt','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'text/plain','objects/a'); INSERT INTO execution_artifact_publication_event VALUES('event','p','pub','published','user','trusted-main','decision','',1); INSERT INTO execution_published_artifact_consumption VALUES('p','consumer','plan','STORY-1','key','pub','pubhash','rev','FEAT','batch','task','source',0,'auth','frozen','{}',1);").unwrap();
    for sql in [
        "UPDATE execution_artifact_publication SET payloadJson='{}'",
        "DELETE FROM execution_artifact_publication",
        "UPDATE execution_artifact_publication_file SET blobKey='objects/other'",
        "DELETE FROM execution_artifact_publication_file",
        "UPDATE execution_artifact_publication_event SET reason='rewritten'",
        "DELETE FROM execution_artifact_publication_event",
        "UPDATE execution_published_artifact_consumption SET historicalAcknowledged=1",
        "DELETE FROM execution_published_artifact_consumption",
    ] {
        assert!(c.execute(sql, []).is_err(), "{sql}")
    }
    for table in [
        "execution_artifact_publication",
        "execution_artifact_publication_file",
        "execution_artifact_publication_event",
        "execution_published_artifact_consumption",
    ] {
        assert!(
            c.execute(
                &format!("INSERT OR REPLACE INTO {table} SELECT * FROM {table}"),
                []
            )
            .is_err(),
            "{table}"
        );
    }
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM execution_artifact_publication",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        c.query_row(
            "SELECT reason FROM execution_artifact_publication_event WHERE eventId='event'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        ""
    );
    assert_eq!(c.query_row("SELECT historicalAcknowledged FROM execution_published_artifact_consumption WHERE consumerTaskId='consumer'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
#[cfg(windows)]
fn immutable_objects_survive_new_store_and_detect_corruption() {
    let t = Temp(std::env::temp_dir().join(crate::models::new_id("publication-store-test")));
    let s = PublicationStore::open(&t.0, true).unwrap();
    let e = entry(ArchiveRole::Artifact, "output.txt", b"persistent bytes");
    s.seal("p", &e, b"persistent bytes").unwrap();
    drop(s);
    let s = PublicationStore::open(&t.0, false).unwrap();
    assert_eq!(s.read("p", &e).unwrap(), b"persistent bytes");
    assert!(s.read("other", &e).is_err());
    let object =
        t.0.join(digest(b"p").trim_start_matches("sha256:"))
            .join("objects")
            .join(e.sha256.trim_start_matches("sha256:"));
    fs::write(object, b"corrupt").unwrap();
    assert_eq!(s.read("p", &e).unwrap_err(), "PUBLICATION_CORRUPT")
}
#[test]
#[cfg(windows)]
fn hardlink_alias_is_rejected() {
    let t = Temp(std::env::temp_dir().join(crate::models::new_id("publication-links-test")));
    fs::create_dir_all(&t.0).unwrap();
    fs::write(t.0.join("a"), b"data").unwrap();
    fs::hard_link(t.0.join("a"), t.0.join("b")).unwrap();
    assert!(source_bytes(&t.0, "a").is_err())
}
#[test]
fn ipc_does_not_accept_opaque_authority() {
    let json = serde_json::json!({"successorStoryId":"s","predecessorStoryId":"p","artifactKey":"key","publicationId":"pub","expectedPublicationHash":digest(b"p"),"expectedRevision":digest(b"r"),"historicalAcknowledged":false,"actorRef":"AI"});
    assert!(serde_json::from_value::<PublishedInputSelection>(json).is_err());
}
#[test]
fn full_context_and_unicode_byte_boundaries() {
    let h = digest(b"id");
    let context = DeliveryContext {
        project_id: "p".into(),
        task_id: "t".into(),
        attempt_id: "a".into(),
        task_fence: 7,
        package_id: "w".into(),
        package_revision: 3,
        plan_hash: h.clone(),
        requirement_hash: h.clone(),
        source_manifest_hash: h.clone(),
        ac_hash: h.clone(),
        design_hash: h.clone(),
        consumed_baseline: "commit".into(),
        environment_fingerprint: "env".into(),
    };
    let bytes = "a中🙂z".as_bytes();
    let e = entry(ArchiveRole::Artifact, "out", bytes);
    let r = VerifiedArtifactRevision {
        revision_id: h.clone(),
        producer_story_id: "STORY-1".into(),
        artifact_key: "output".into(),
        declaration_hash: h.clone(),
        file: ArtifactEntry {
            relative_uri: e.relative_uri.clone(),
            sha256: e.sha256.clone(),
            bytes: e.bytes,
        },
        context,
        delivery_binding_hash: h.clone(),
    };
    let p = PreviewIdentity {
        project_id: "p".into(),
        producer_feature_id: "FEAT-1".into(),
        producer_batch_id: "batch".into(),
        producer_story_id: "STORY-1".into(),
        producer_task_id: "t".into(),
        artifact_key: "output".into(),
        revision_id: h.clone(),
        attempt_id: "a".into(),
        fencing_token: 7,
        package_hash: h.clone(),
        plan_hash: h.clone(),
        source_manifest_hash: h.clone(),
        declaration_hash: h.clone(),
        delivery_binding_hash: h.clone(),
        archive_manifest_hash: h.clone(),
        verified_revision: r,
        proof_set_hash: h.clone(),
        final_review_hash: h.clone(),
        source_snapshot_hash: h.clone(),
    };
    validate_identity(&p).unwrap();
    let mut bad = p.clone();
    bad.verified_revision.context.task_fence += 1;
    assert_eq!(
        validate_identity(&bad).unwrap_err(),
        "PUBLICATION_IDENTITY_MISMATCH"
    );
    let c = serde_json::to_value(&p.verified_revision.context).unwrap();
    assert_eq!(c.as_object().unwrap().len(), 13);
    let i = PublicationIdentity {
        publication_id: "pub".into(),
        publication_hash: h,
        producer: p,
        published_at: "1".into(),
    };
    let c = super::service::make_chunk(&i, &e, bytes, 1, 4).unwrap();
    assert_eq!(c.content, "中");
    assert_eq!(c.next_offset, Some(4));
    assert_eq!(
        super::service::make_chunk(&i, &e, bytes, 2, 4).unwrap_err(),
        "PUBLICATION_READ_RANGE"
    );
    let binary = [0xff, 0, 0x7f];
    let e = entry(ArchiveRole::Artifact, "binary", &binary);
    let c = super::service::make_chunk(&i, &e, &binary, 0, 3).unwrap();
    assert_eq!(c.encoding, "base64");
    assert_eq!(c.content, "/wB/");
}
