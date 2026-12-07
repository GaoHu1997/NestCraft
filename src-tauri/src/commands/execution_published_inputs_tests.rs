//! Real filesystem / chunk / phase / stop regression tests, proposed only.
//! Requires FEAT020 single DTO module and root sourceGO. Cargo NOT executed.
use super::*;
use serde_json::json;
use std::cell::Cell;

fn h(ch: char) -> String {
    format!("sha256:{}", ch.to_string().repeat(64))
}
fn binding() -> RunBinding {
    RunBinding {
        project_id: "p".into(),
        task_id: "consumer".into(),
        attempt_id: "a2".into(),
        task_fence: 7,
        plan_hash: h('a'),
        authorization_id: "auth".into(),
        selection_hash: h('b'),
        source_manifest_hash: h('c'),
    }
}
fn frozen() -> FrozenPublishedInput {
    let context = json!({"projectId":"p","taskId":"producer","attemptId":"a1","taskFence":1,"packageId":"wp1","packageRevision":1,"planHash":h('d'),"requirementHash":h('d'),"sourceManifestHash":h('d'),"acHash":h('d'),"designHash":h('d'),"consumedBaseline":"baseline","environmentFingerprint":"env"});
    let revision = json!({"revisionId":h('e'),"producerStoryId":"STORY-301","artifactKey":"api.contract","declarationHash":h('f'),"file":{"relativeUri":"contract.txt","sha256":hash(b"frozen bytes"),"bytes":12},"context":context,"deliveryBindingHash":h('d')});
    serde_json::from_value(json!({"schemaVersion":1,"inputKind":"publishedRevision","projectId":"p","consumerTaskId":"consumer","consumerFeatureId":"FEAT-019","consumerPlanHash":h('a'),"consumerAuthorizationId":"auth","sourceDeclarationHash":h('f'),"selection":{"successorStoryId":"STORY-041","predecessorStoryId":"STORY-301","artifactKey":"api.contract","publicationId":"pub1","expectedPublicationHash":h('a'),"expectedRevision":h('e'),"historicalAcknowledged":true},"publication":{"publicationId":"pub1","publicationHash":h('a'),"projectId":"p","producerFeatureId":"FEAT-003","producerBatchId":"old-batch","producerStoryId":"STORY-301","producerTaskId":"producer","artifactKey":"api.contract","revisionId":h('e'),"attemptId":"a1","fencingToken":1,"packageHash":h('d'),"planHash":h('d'),"sourceManifestHash":h('d'),"declarationHash":h('f'),"deliveryBindingHash":h('d'),"archiveManifestHash":h('d'),"verifiedRevision":revision,"proofSetHash":h('d'),"finalReviewHash":h('d'),"sourceSnapshotHash":h('d'),"publishedAt":"2026-11-29T00:00:00Z"},"artifactEntries":[{"fileId":"f1","role":"artifact","relativeUri":"contract.txt","sha256":hash(b"frozen bytes"),"bytes":12,"mediaType":"text/plain"}],"frozenInputHash":h('f'),"frozenAt":"2026-11-29T00:00:00Z"})).unwrap()
}
struct Host {
    revoked: Cell<bool>,
    bad_cursor: Cell<bool>,
    bad_identity: Cell<bool>,
    reads: Cell<usize>,
}
impl Host {
    fn new() -> Self {
        Self {
            revoked: Cell::new(false),
            bad_cursor: Cell::new(false),
            bad_identity: Cell::new(false),
            reads: Cell::new(0),
        }
    }
}
impl PublicationHost for Host {
    fn check_selection(
        &self,
        p: &str,
        _: &RequiredInput,
        s: &PublishedInputSelection,
    ) -> Result<()> {
        if p != "p" {
            return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
        }
        if !s.historical_acknowledged {
            return Err("PUBLICATION_SOURCE_HISTORICAL_ACK_REQUIRED".into());
        }
        Ok(())
    }
    fn validate_frozen(&self, _: &RunBinding, _: &FrozenPublishedInput) -> Result<()> {
        if self.revoked.get() {
            Err("PUBLICATION_REVOKED".into())
        } else {
            Ok(())
        }
    }
    fn read_chunk(
        &self,
        _: &RunBinding,
        f: &FrozenPublishedInput,
        _: &str,
        offset: u64,
        _: u64,
    ) -> Result<VerifiedChunk> {
        self.reads.set(self.reads.get() + 1);
        serde_json::from_value(json!({"publicationId":if self.bad_identity.get(){"other"}else{"pub1"},"publicationHash":f.publication.publication_hash,"revisionId":f.publication.revision_id,"archiveManifestHash":f.publication.archive_manifest_hash,"fileId":"f1","fileSha256":hash(b"frozen bytes"),"fileBytes":12,"offset":offset,"encoding":"base64","content":"ZnJvemVuIGJ5dGVz","nextOffset":if self.bad_cursor.get(){Some(0)}else{None}})).map_err(|e|e.to_string())
    }
}
struct NoLive;
impl LiveHost for NoLive {
    fn validate(&self, _: &RunBinding, _: &VerifiedArtifactRevision) -> Result<()> {
        Err("UNEXPECTED_LIVE".into())
    }
    fn read(&self, _: &RunBinding, _: &VerifiedArtifactRevision) -> Result<Vec<u8>> {
        Err("UNEXPECTED_LIVE".into())
    }
}
struct Gate {
    expected: RunBinding,
    frozen: FrozenPublishedInput,
    invalid: Cell<bool>,
}
impl RunGate for Gate {
    fn check(&self, b: &RunBinding, i: &Installation) -> Result<()> {
        if self.invalid.get() || b != &self.expected || i.files.len() != 1 {
            return Err("CONSUMER_PLAN_STALE".into());
        }
        match &i.files[0] {
            InstalledInput::Published { frozen, .. } if same(frozen, &self.frozen)? => Ok(()),
            _ => Err("CONSUMPTION_SET_CHANGED".into()),
        }
    }
}
fn root() -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "nestcraft-proposed-consumer-{}",
        uuid::Uuid::new_v4()
    ));
    fs::create_dir(&p).unwrap();
    p
}

#[test]
fn published_input_child_reader() {
    let Some(path) = std::env::var_os("CR111_PUBLISHED_INPUT_CHILD_PATH") else {
        return;
    };
    assert_eq!(fs::read(path).unwrap(), b"frozen bytes");
    println!("CR111_CHILD_READ_EXACT_BYTES");
}

#[test]
fn canonical_hash_rejects_old_contract() {
    assert!(valid_hash(&h('a')));
    assert!(!valid_hash(&"A".repeat(64)));
    assert!(!valid_hash(&h('A')));
}
#[test]
fn windows_path_aliases_and_ads_rejected() {
    for p in [
        "../x", "x/./y", "/x", "x\\y", "x:stream", "CON.txt", "x/LPT1", "x.", "x ", "x//y",
    ] {
        assert!(parts(p).is_err(), "{p}");
    }
}
#[test]
fn exact_selection_no_latest_or_extra() {
    let host = Host::new();
    let f = frozen();
    let r = RequiredInput {
        successor_story: "STORY-041".into(),
        predecessor_story: "STORY-301".into(),
        artifact_key: "api.contract".into(),
        producer_feature: "FEAT-003".into(),
        expected_revision: Some(h('e')),
        declaration_hash: h('f'),
        live_in_this_batch: false,
    };
    assert!(validate_selections(&host, "p", std::slice::from_ref(&r), &[]).is_err());
    assert!(validate_selections(
        &host,
        "p",
        std::slice::from_ref(&r),
        &[f.selection.clone(), f.selection.clone()]
    )
    .is_err());
    let mut s = f.selection.clone();
    s.historical_acknowledged = false;
    assert!(validate_selections(&host, "p", std::slice::from_ref(&r), &[s]).is_err());
    assert!(validate_selections(
        &host,
        "other",
        std::slice::from_ref(&r),
        std::slice::from_ref(&f.selection)
    )
    .is_err());
    assert!(validate_selections(&host, "p", &[r], &[f.selection]).is_ok());
}
#[test]
fn authenticated_chunk_cursor_and_identity() {
    let host = Host::new();
    let f = frozen();
    assert_eq!(
        read_published(&host, &binding(), &f, &f.artifact_entries[0]).unwrap(),
        b"frozen bytes"
    );
    host.bad_cursor.set(true);
    assert!(read_published(&host, &binding(), &f, &f.artifact_entries[0]).is_err());
    host.bad_cursor.set(false);
    host.bad_identity.set(true);
    assert!(read_published(&host, &binding(), &f, &f.artifact_entries[0]).is_err());
}
#[test]
#[cfg(windows)]
fn zero_live_install_read_locks_three_phases_and_revocation() {
    let path = root();
    let host = Host::new();
    let f = frozen();
    let gate = Gate {
        expected: binding(),
        frozen: f.clone(),
        invalid: Cell::new(false),
    };
    // No producer directory, no live edges: actual bytes solely from owner service.
    let installed = install(&path, binding(), vec![], vec![f], &NoLive, &host, &gate).unwrap();
    let target = path.join(installed.installation.files[0].relative());
    assert_eq!(fs::read(&target).unwrap(), b"frozen bytes");
    // A separate synthetic consumer process actually reads the held file. No
    // model/CLI credentials, producer root or inherited instructions are needed.
    let child_test = "commands::execution::published_inputs::tests::published_input_child_reader";
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([child_test, "--exact", "--nocapture"])
        .env("CR111_PUBLISHED_INPUT_CHILD_PATH", &target)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "child read failed: status={:?}, stdout={:?}, stderr={:?}, target={}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
        target.display()
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("CR111_CHILD_READ_EXACT_BYTES"));
    assert!(OpenOptions::new().write(true).open(&target).is_err());
    assert!(fs::remove_file(&target).is_err());
    installed.recheck(&NoLive, &host, &gate).unwrap(); // startup
    installed.recheck(&NoLive, &host, &gate).unwrap(); // running
    installed.recheck(&NoLive, &host, &gate).unwrap(); // end
    host.revoked.set(true);
    assert!(installed.recheck(&NoLive, &host, &gate).is_err());
    host.revoked.set(false);
    gate.invalid.set(true);
    assert!(installed.recheck(&NoLive, &host, &gate).is_err());
    // Caller keeps unknown receipts/locks; this test does not spawn a CLI.
}
#[test]
#[cfg(windows)]
fn create_new_never_overwrites_and_stale_fence_fails() {
    let path = root();
    let host = Host::new();
    let f = frozen();
    let gate = Gate {
        expected: binding(),
        frozen: f.clone(),
        invalid: Cell::new(false),
    };
    let installed = install(
        &path,
        binding(),
        vec![],
        vec![f.clone()],
        &NoLive,
        &host,
        &gate,
    )
    .unwrap();
    assert!(install(
        &path,
        binding(),
        vec![],
        vec![f.clone()],
        &NoLive,
        &host,
        &gate
    )
    .is_err());
    let mut stale = binding();
    stale.task_fence += 1;
    assert!(install(&root(), stale, vec![], vec![f], &NoLive, &host, &gate).is_err());
    drop(installed);
}
struct Tree {
    stop_ok: bool,
    active: Result<u32>,
}
impl ProcessTree for Tree {
    fn terminate(&mut self) -> Result<()> {
        if self.stop_ok {
            Ok(())
        } else {
            Err("cannot stop".into())
        }
    }
    fn active(&self) -> Result<u32> {
        self.active.clone()
    }
}
#[test]
fn stopping_requires_whole_tree_proof() {
    assert_eq!(
        stop_invalid_input(
            &mut Tree {
                stop_ok: true,
                active: Ok(0)
            },
            "revoked".into()
        ),
        InputFailure::Blocked("revoked".into())
    );
    for mut t in [
        Tree {
            stop_ok: false,
            active: Ok(0),
        },
        Tree {
            stop_ok: true,
            active: Ok(1),
        },
        Tree {
            stop_ok: true,
            active: Err("unknown".into()),
        },
    ] {
        assert_eq!(
            stop_invalid_input(&mut t, "revoked".into()),
            InputFailure::Unknown("revoked".into())
        );
    }
}
#[test]
fn aggregate_budget_and_case_collisions_precede_writes() {
    let f = frozen();
    let entry = f.artifact_entries[0].clone();
    let file = InstalledInput::Published {
        frozen: f.clone(),
        entry: entry.clone(),
        relative_uri: ".nestcraft-dependencies/STORY-301/api.contract/contract.txt".into(),
    };
    let make = |files: Vec<InstalledInput>| Installation {
        schema_version: 2,
        binding: binding(),
        manifest_hash: installation_hash(&binding(), &files).unwrap(),
        files,
    };
    assert!(validate_shape(&make(vec![file.clone(); 2049])).is_err());
    let mut huge = f.clone();
    huge.consumer_authorization_id = "x".repeat(MANIFEST_BYTES);
    let mut metadata = 0;
    assert!(push_bounded(
        &mut vec![],
        InstalledInput::Published {
            frozen: huge,
            entry: entry.clone(),
            relative_uri: file.relative().into()
        },
        &mut metadata
    )
    .unwrap_err()
    .contains("MANIFEST_BUDGET"));
    let mut second = entry;
    second.relative_uri = "CONTRACT.txt".into();
    assert!(validate_shape(&make(vec![
        file,
        InstalledInput::Published {
            frozen: f,
            entry: second,
            relative_uri: ".nestcraft-dependencies/STORY-301/api.contract/CONTRACT.txt".into()
        }
    ]))
    .is_err());
}
