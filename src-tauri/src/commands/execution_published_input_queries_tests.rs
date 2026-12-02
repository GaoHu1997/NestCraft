use super::*;
use base64::Engine;
use std::fs;

pub(crate) fn verify_installed_queries(
    c: &Connection,
    b: &pubs::BoundProject,
    p: &str,
    t: &str,
    store: &Path,
    tree: &Path,
    expected: &[u8],
) {
    let before = c.total_changes();
    c.execute_batch("PRAGMA query_only=ON").unwrap();
    let s = status_at(c, b, p, t, store).unwrap();
    assert!(s.errors.is_empty(), "{:?}", s.errors);
    assert_eq!(s.installation.state, "installed");
    assert_eq!(s.installation.read_only, Some(true));
    assert_eq!(s.frozen.inputs.len(), 1);
    assert_eq!(s.publications.len(), 1);
    assert!(matches!(
        s.publications[0]
            .current
            .as_ref()
            .unwrap()
            .archive_integrity,
        pubs::ArchiveIntegrity::Verified
    ));
    let install = s.installation.installation.as_ref().unwrap();
    let binding = &install.binding;
    let published_inputs::InstalledInput::Published {
        frozen,
        entry,
        relative_uri,
    } = &install.files[0]
    else {
        panic!("not published")
    };
    let i = ReadInput {
        project_id: p.into(),
        task_id: t.into(),
        receipt_id: s.installation.receipt_id.clone().unwrap(),
        attempt_id: binding.attempt_id.clone(),
        task_fence: binding.task_fence,
        plan_hash: binding.plan_hash.clone(),
        manifest_hash: install.manifest_hash.clone(),
        publication_id: frozen.publication.publication_id.clone(),
        file_id: entry.file_id.clone(),
        offset: 0,
        length: 5,
    };
    let first = read_at(c, b, &i, store).unwrap();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(&first.chunk.content)
            .unwrap(),
        expected[..5]
    );
    assert_eq!(first.chunk.next_offset, Some(5));
    let mut tail = i.clone();
    tail.offset = 5;
    tail.length = 524288;
    let tail = read_at(c, b, &tail, store).unwrap();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(&tail.chunk.content)
            .unwrap(),
        expected[5..]
    );
    assert!(tail.chunk.next_offset.is_none());
    for kind in [
        "receipt",
        "attempt",
        "fence",
        "plan",
        "manifest",
        "publication",
        "file",
        "traversal",
        "ads",
        "size",
        "offset",
        "project",
    ] {
        let mut wrong = i.clone();
        match kind {
            "receipt" => wrong.receipt_id.push_str("-stale"),
            "attempt" => wrong.attempt_id.push_str("-stale"),
            "fence" => wrong.task_fence += 1,
            "plan" => wrong.plan_hash = format!("sha256:{}", "a".repeat(64)),
            "manifest" => wrong.manifest_hash = format!("sha256:{}", "a".repeat(64)),
            "publication" => wrong.publication_id.push_str("-stale"),
            "file" => wrong.file_id.push_str("-stale"),
            "traversal" => wrong.file_id = "../outputs/report.txt".into(),
            "ads" => wrong.file_id = "outputs/report.txt:stream".into(),
            "size" => wrong.length = 524289,
            "offset" => wrong.offset = u64::MAX,
            "project" => wrong.project_id = "other".into(),
            _ => unreachable!(),
        }
        assert!(read_at(c, b, &wrong, store).is_err(), "{kind}");
    }
    assert_eq!(c.total_changes(), before);
    c.execute_batch("PRAGMA query_only=OFF").unwrap();
    for (sql, expected_state) in [
        (
            "UPDATE execution_worker_receipt SET unknownSideEffects=1 WHERE taskId=?1",
            "unknown",
        ),
        (
            "UPDATE execution_worker_receipt SET dependencyJson='invalid' WHERE taskId=?1",
            "invalid",
        ),
        (
            "UPDATE execution_worker_receipt SET dependencyJson=NULL WHERE taskId=?1",
            "invalid",
        ),
        (
            "UPDATE execution_worker_receipt SET taskFence=taskFence+1 WHERE taskId=?1",
            "invalid",
        ),
    ] {
        let tx = c.unchecked_transaction().unwrap();
        tx.execute(sql, [t]).unwrap();
        let status = status_at(&tx, b, p, t, store).unwrap();
        assert_eq!(status.installation.state, expected_state, "{sql}");
        assert!(read_at(&tx, b, &i, store).is_err());
        tx.rollback().unwrap();
    }
    for key in ["path", "schema", "manifest"] {
        let tx = c.unchecked_transaction().unwrap();
        let mut bad = serde_json::to_value(install).unwrap();
        match key {
            "path" => bad["files"][0]["relativeUri"] = "../outside.txt".into(),
            "schema" => bad["schemaVersion"] = 3.into(),
            "manifest" => bad["manifestHash"] = format!("sha256:{}", "a".repeat(64)).into(),
            _ => unreachable!(),
        }
        tx.execute(
            "UPDATE execution_worker_receipt SET dependencyJson=?1 WHERE taskId=?2",
            params![serde_json::to_string(&bad).unwrap(), t],
        )
        .unwrap();
        assert_eq!(
            status_at(&tx, b, p, t, store).unwrap().installation.state,
            "invalid"
        );
        assert!(read_at(&tx, b, &i, store).is_err());
        tx.rollback().unwrap();
    }
    let tx = c.unchecked_transaction().unwrap();
    tx.execute(
        "UPDATE execution_worker_receipt SET dependencyJson=?1 WHERE taskId=?2",
        params![" ".repeat(BUDGET + 1), t],
    )
    .unwrap();
    assert!(status_at(&tx, b, p, t, store).is_err());
    assert!(read_at(&tx, b, &i, store).is_err());
    tx.rollback().unwrap();
    let tx = c.unchecked_transaction().unwrap();
    tx.execute(
        "UPDATE execution_plan_authorization SET revokedAt=1 WHERE planHash=?1",
        [&i.plan_hash],
    )
    .unwrap();
    let s = status_at(&tx, b, p, t, store).unwrap();
    assert_eq!(s.installation.state, "invalid");
    assert!(s.errors.iter().any(|e| e.contains("AUTHORIZATION")));
    assert!(read_at(&tx, b, &i, store).is_err());
    tx.rollback().unwrap();

    let path = tree.join(relative_uri);
    let original = fs::read(&path).unwrap();
    let mut perms = fs::metadata(&path).unwrap().permissions();
    perms.set_readonly(false);
    fs::set_permissions(&path, perms.clone()).unwrap();
    assert_eq!(
        status_at(c, b, p, t, store).unwrap().installation.state,
        "invalid"
    );
    assert!(read_at(c, b, &i, store).is_err());
    fs::write(&path, b"tampered").unwrap();
    assert_eq!(
        status_at(c, b, p, t, store).unwrap().installation.state,
        "invalid"
    );
    assert!(read_at(c, b, &i, store).is_err());
    fs::write(&path, original).unwrap();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms).unwrap();
    let manifest = tree.join(".nestcraft-dependencies/manifest.json");
    let bytes = fs::read(&manifest).unwrap();
    let mut perms = fs::metadata(&manifest).unwrap().permissions();
    perms.set_readonly(false);
    fs::set_permissions(&manifest, perms.clone()).unwrap();
    fs::write(&manifest, b"invalid").unwrap();
    assert_eq!(
        status_at(c, b, p, t, store).unwrap().installation.state,
        "invalid"
    );
    assert!(read_at(c, b, &i, store).is_err());
    fs::write(&manifest, bytes).unwrap();
    perms.set_readonly(true);
    fs::set_permissions(&manifest, perms).unwrap();
    assert_eq!(
        status_at(c, b, p, t, store).unwrap().installation.state,
        "installed"
    );
    println!("CR111_QUERY_REAL_SQLITE_READONLY_LAYERS_COPY_IDENTITY_FAULTS_PASSED");
}

#[test]
fn query_input_dto_rejects_paths_and_unknown_fields() {
    let base = serde_json::json!({"projectId":"p","taskId":"t"});
    assert!(serde_json::from_value::<StatusInput>(base.clone()).is_ok());
    let mut invalid = base;
    invalid["path"] = "C:/secret".into();
    assert!(serde_json::from_value::<StatusInput>(invalid).is_err());
}
