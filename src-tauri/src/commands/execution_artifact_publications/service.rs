use super::{
    contract::*,
    store::{check_entries, digest, json_hash, PublicationStore},
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::path::Path;

pub(crate) fn ensure_schema(c: &Connection) -> PubResult<()> {
    let t = tx(c)?;
    t.execute_batch(include_str!("schema.sql"))
        .map_err(|e| e.to_string())?;
    t.commit().map_err(|e| e.to_string())
}
fn tx(c: &Connection) -> PubResult<Transaction<'_>> {
    Transaction::new_unchecked(c, TransactionBehavior::Immediate).map_err(|e| e.to_string())
}
fn strict<T: DeserializeOwned + Serialize>(s: &str) -> PubResult<T> {
    let v: serde_json::Value = serde_json::from_str(s).map_err(|_| "PUBLICATION_CORRUPT")?;
    let r: T = serde_json::from_value(v.clone()).map_err(|_| "PUBLICATION_CORRUPT")?;
    if serde_json::to_value(&r).map_err(|_| "PUBLICATION_CORRUPT")? != v {
        return Err("PUBLICATION_CORRUPT".into());
    }
    Ok(r)
}
pub(super) fn bound(c: &Connection, b: &BoundProject) -> PubResult<()> {
    if let Some(instance) = &b.window_instance {
        crate::commands::fs::guard::live(instance)
            .map_err(|_| "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
    }
    let yes: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1 AND type='code')",
            [&b.project_id],
            |r| r.get(0),
        )
        .map_err(|_| "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
    if !yes {
        return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedPublication {
    schema_version: u32,
    identity: PublicationIdentity,
    entries: Vec<ArchiveEntry>,
    title: String,
}
fn saved(
    c: &Connection,
    b: &BoundProject,
    id: &str,
    expected: Option<&str>,
) -> PubResult<SavedPublication> {
    bound(c, b)?;
    let row:Option<(String,String)>=c.query_row("SELECT payloadJson,publicationHash FROM execution_artifact_publication WHERE projectId=?1 AND publicationId=?2",params![b.project_id,id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|_|"PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
    let (payload, hash) = row.ok_or("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
    if expected.is_some_and(|h| h != hash) {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    let v: SavedPublication = strict(&payload)?;
    validate_identity(&v.identity.producer)?;
    check_entries(&v.entries)?;
    if v.schema_version != 1
        || v.identity.producer.project_id != b.project_id
        || v.identity.publication_id != id
        || v.identity.publication_hash != hash
        || json_hash("nestcraft/artifact-archive/v1", &v.entries)?
            != v.identity.producer.archive_manifest_hash
    {
        return Err("PUBLICATION_CORRUPT".into());
    }
    if publication_hash(
        &v.identity.producer,
        &v.entries,
        &v.title,
        &v.identity.published_at,
    )? != hash
    {
        return Err("PUBLICATION_CORRUPT".into());
    }
    Ok(v)
}
fn publication_hash(
    p: &PreviewIdentity,
    e: &[ArchiveEntry],
    title: &str,
    time: &str,
) -> PubResult<String> {
    json_hash("nestcraft/artifact-publication/v1", &(p, e, title, time))
}
fn revoked(c: &Connection, b: &BoundProject, id: &str) -> PubResult<Option<String>> {
    c.query_row("SELECT CAST(createdAt AS TEXT) FROM execution_artifact_publication_event WHERE projectId=?1 AND publicationId=?2 AND type='revoked'",params![b.project_id,id],|r|r.get(0)).optional().map_err(|e|e.to_string())
}
fn currency(c: &Connection, p: &PreviewIdentity) -> SourceCurrency {
    let worktree:Result<String,_>=c.query_row("SELECT worktree FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND attemptId=?3 AND taskFence=?4 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![p.project_id,p.producer_task_id,p.attempt_id,p.fencing_token],|r|r.get(0));
    if worktree.is_err() || !Path::new(&worktree.unwrap_or_default()).is_dir() {
        return SourceCurrency::Unverifiable;
    }
    let Ok(root) = crate::commands::execution::authority::project_root(c, &p.project_id) else {
        return SourceCurrency::Unverifiable;
    };
    let Ok(m) = crate::commands::projects::compile_feature_manifest(&root, &p.producer_feature_id)
    else {
        return SourceCurrency::Unverifiable;
    };
    if !m.complete || !m.ready {
        return SourceCurrency::Unverifiable;
    }
    if m.manifest_hash != p.source_manifest_hash {
        return SourceCurrency::Changed;
    }
    let current: Result<(String, i64), _> = c.query_row(
        "SELECT currentAttemptId,fencingToken FROM execution_task WHERE projectId=?1 AND id=?2",
        params![p.project_id, p.producer_task_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    );
    match current {
        Ok((a, f)) if a == p.attempt_id && f == p.fencing_token => SourceCurrency::Current,
        Ok(_) => SourceCurrency::Changed,
        Err(_) => SourceCurrency::Unverifiable,
    }
}
fn summary(
    c: &Connection,
    s: Option<&PublicationStore>,
    b: &BoundProject,
    v: &SavedPublication,
) -> PubResult<PublicationSummary> {
    let source_currency = currency(c, &v.identity.producer);
    let revoked_at = revoked(c, b, &v.identity.publication_id)?;
    let archive_integrity = match s {
        Some(store) => match store.verify(&b.project_id, &v.entries) {
            Ok(()) => ArchiveIntegrity::Verified,
            Err(e) if e.contains("CORRUPT") || e.contains("LINK") || e.contains("REPARSE") => {
                ArchiveIntegrity::Corrupt
            }
            Err(_) => ArchiveIntegrity::Unavailable,
        },
        None => ArchiveIntegrity::Unavailable,
    };
    let status = if revoked_at.is_some() {
        PublicationStatus::Revoked
    } else {
        match archive_integrity {
            ArchiveIntegrity::Corrupt => PublicationStatus::Corrupt,
            ArchiveIntegrity::Unavailable => PublicationStatus::Unavailable,
            ArchiveIntegrity::Verified if source_currency == SourceCurrency::Current => {
                PublicationStatus::Current
            }
            _ => PublicationStatus::Historical,
        }
    };
    Ok(PublicationSummary {
        identity: v.identity.clone(),
        status,
        title: v.title.clone(),
        file_count: v
            .entries
            .iter()
            .filter(|e| e.role == ArchiveRole::Artifact)
            .count(),
        proof_count: v
            .entries
            .iter()
            .filter(|e| e.role != ArchiveRole::Artifact)
            .count(),
        artifact_bytes: v
            .entries
            .iter()
            .filter(|e| e.role == ArchiveRole::Artifact)
            .map(|e| e.bytes)
            .sum(),
        total_archive_bytes: v.entries.iter().map(|e| e.bytes).sum(),
        technical_grade: "technicalVerifiedPendingAcceptance".into(),
        historical_reason: match source_currency {
            SourceCurrency::Current => None,
            SourceCurrency::Changed => Some("生产源或生产尝试已变化，保留精确历史修订".into()),
            SourceCurrency::Unverifiable => Some("生产源当前无法复核，完整封存仍可审阅".into()),
        },
        unavailable_reason: if archive_integrity == ArchiveIntegrity::Verified {
            None
        } else {
            Some("封存内容损坏或不可读取；源时效与封存完整性分开".into())
        },
        revoked_at,
        source_currency,
        archive_integrity,
    })
}
fn readable(q: &PublicationSummary) -> PubResult<()> {
    match q.status {
        PublicationStatus::Revoked => Err("PUBLICATION_REVOKED".into()),
        PublicationStatus::Corrupt => Err("PUBLICATION_CORRUPT".into()),
        PublicationStatus::Unavailable => Err("PUBLICATION_UNAVAILABLE".into()),
        _ => Ok(()),
    }
}
/// Single-call validated consumer package/manifest passed down a synchronous
/// host check. Never persisted, never stored in globals or TLS, and never
/// reused across polls or requests.
pub(crate) struct ValidatedConsumerSnapshot<'a> {
    pub(crate) project_id: &'a str,
    pub(crate) task_id: &'a str,
    pub(crate) package_id: &'a str,
    pub(crate) package_revision: i64,
    pub(crate) manifest: &'a crate::commands::projects::RequirementFeatureManifest,
}
fn verify_readable_archive(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    v: &SavedPublication,
) -> PubResult<()> {
    if revoked(c, b, &v.identity.publication_id)?.is_some() {
        return Err("PUBLICATION_REVOKED".into());
    }
    match s.verify(&b.project_id, &v.entries) {
        Ok(()) => Ok(()),
        Err(e) if e.contains("CORRUPT") || e.contains("LINK") || e.contains("REPARSE") => {
            Err("PUBLICATION_CORRUPT".into())
        }
        Err(_) => Err("PUBLICATION_UNAVAILABLE".into()),
    }
}

fn database_version(c: &Connection) -> PubResult<i64> {
    c.query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}
struct Candidate {
    preview: PublicationPreview,
    files: Vec<(ArchiveEntry, Vec<u8>)>,
    title: String,
    database_version: i64,
}
fn candidate(c: &Connection, b: &BoundProject, task: &str, key: &str) -> PubResult<Candidate> {
    bound(c, b)?;
    let version = database_version(c)?;
    let (revision, feature, batch, package_hash, files, proof_references) =
        crate::commands::execution::delivery::publication_source_bundle(
            c,
            &b.project_id,
            task,
            key,
        )?;
    let mut files: Vec<_> = files
        .into_iter()
        .map(|(role, uri, bytes)| {
            let sha = digest(&bytes);
            let id = json_hash("nestcraft/artifact-file/v1", &(&role, &uri, &sha))?;
            Ok((
                ArchiveEntry {
                    file_id: id,
                    role,
                    relative_uri: uri,
                    sha256: sha,
                    bytes: bytes.len() as u64,
                    media_type: if std::str::from_utf8(&bytes).is_ok() {
                        "text/plain; charset=utf-8".into()
                    } else {
                        "application/octet-stream".into()
                    },
                },
                bytes,
            ))
        })
        .collect::<PubResult<_>>()?;
    files.sort_by(|a, b| a.0.relative_uri.cmp(&b.0.relative_uri));
    let entries: Vec<_> = files.iter().map(|x| x.0.clone()).collect();
    let budget = check_entries(&entries)?;
    let role_hash = |role| {
        json_hash(
            "nestcraft/artifact-role/v1",
            &entries
                .iter()
                .filter(|e| e.role == role)
                .collect::<Vec<_>>(),
        )
    };
    let ctx = &revision.context;
    let identity = PreviewIdentity {
        project_id: b.project_id.clone(),
        producer_feature_id: feature,
        producer_batch_id: batch,
        producer_story_id: revision.producer_story_id.clone(),
        producer_task_id: task.into(),
        artifact_key: key.into(),
        revision_id: revision.revision_id.clone(),
        attempt_id: ctx.attempt_id.clone(),
        fencing_token: ctx.task_fence,
        package_hash,
        plan_hash: ctx.plan_hash.clone(),
        source_manifest_hash: ctx.source_manifest_hash.clone(),
        declaration_hash: revision.declaration_hash.clone(),
        delivery_binding_hash: revision.delivery_binding_hash.clone(),
        archive_manifest_hash: json_hash("nestcraft/artifact-archive/v1", &entries)?,
        proof_set_hash: role_hash(ArchiveRole::VerificationProof)?,
        final_review_hash: role_hash(ArchiveRole::FinalReview)?,
        source_snapshot_hash: role_hash(ArchiveRole::SourceProof)?,
        verified_revision: revision,
    };
    validate_identity(&identity)?;
    let expiry = (crate::models::now_ms() / 300_000 + 1) * 300_000;
    let preview_hash = json_hash(
        "nestcraft/artifact-preview/v1",
        &(&identity, &entries, &budget, &proof_references, expiry),
    )?;
    if database_version(c)? != version {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    Ok(Candidate {
        title: key.into(),
        preview: PublicationPreview {
            schema_version: 1,
            project_id: b.project_id.clone(),
            task_id: task.into(),
            artifact_key: key.into(),
            expected_revision: identity.revision_id.clone(),
            preview_hash,
            expires_at: expiry.to_string(),
            identity,
            entries,
            proof_references,
            blockers: Vec::new(),
            budget,
        },
        files,
        database_version: version,
    })
}
pub(crate) fn preview_artifact_publication(
    c: &Connection,
    b: &BoundProject,
    task: &str,
    key: &str,
) -> PubResult<PublicationPreview> {
    Ok(candidate(c, b, task, key)?.preview)
}
/// FEAT019 preparation seam, without inventing a pre-task authorization. The
/// consumer's source owner and entire dependency set are checked by FEAT019;
/// this service uses the immutable producer ownership verified at publication.
pub(crate) fn check_publication_selection(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    selection: &PublishedInputSelection,
) -> PubResult<PublicationSummary> {
    let v = saved(
        c,
        b,
        &selection.publication_id,
        Some(&selection.expected_publication_hash),
    )?;
    let p = &v.identity.producer;
    if p.producer_story_id != selection.predecessor_story_id
        || p.artifact_key != selection.artifact_key
        || p.revision_id != selection.expected_revision
    {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    // Producer ownership and the declared output were proven when this exact
    // immutable publication was created from resolve_verified_artifact and the
    // complete delivery assessment. Do not rediscover that owner by walking all
    // project requirement history here: consumption validates the current
    // successor's source-owned dependencies via the shared manifest in check_consumer. Historical
    // source availability is reported independently by summary().
    let q = summary(c, Some(s), b, &v)?;
    readable(&q)?;
    if q.status == PublicationStatus::Historical && !selection.historical_acknowledged {
        return Err("PUBLICATION_SOURCE_HISTORICAL_ACK_REQUIRED".into());
    }
    Ok(q)
}
pub(crate) fn publication_operation_status(
    c: &Connection,
    s: Option<&PublicationStore>,
    b: &BoundProject,
    request: &str,
) -> PubResult<PublicationOperation> {
    bound(c, b)?;
    let row:Option<(String,Option<String>,Option<String>)>=c.query_row("SELECT state,publicationId,errorCode FROM execution_artifact_publication_operation WHERE projectId=?1 AND requestId=?2",params![b.project_id,request],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
    let Some((state, id, error)) = row else {
        return Ok(PublicationOperation {
            operation_id: request.into(),
            state: "notFound".into(),
            publication: None,
            error: None,
        });
    };
    let publication = if let Some(id) = id {
        let v = saved(c, b, &id, None)?;
        Some(summary(c, s, b, &v)?)
    } else {
        None
    };
    if state == "committed" && publication.is_none() {
        return Err("PUBLICATION_CORRUPT".into());
    }
    Ok(PublicationOperation {
        operation_id: request.into(),
        state: if state == "committed" {
            if publication
                .as_ref()
                .is_some_and(|p| p.status == PublicationStatus::Revoked)
            {
                "revoked"
            } else {
                "published"
            }
        } else if state == "failed" {
            "failed"
        } else {
            "unknown"
        }
        .into(),
        publication,
        error,
    })
}
fn request_digest(kind: &str, values: &impl Serialize) -> PubResult<String> {
    json_hash("nestcraft/artifact-operation/v1", &(kind, values))
}
fn old_request(c: &Connection, b: &BoundProject, request: &str, digest: &str) -> PubResult<bool> {
    let old:Option<String>=c.query_row("SELECT digest FROM execution_artifact_publication_operation WHERE projectId=?1 AND requestId=?2",params![b.project_id,request],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(v) = old {
        if v != digest {
            return Err("REQUEST_PAYLOAD_CONFLICT".into());
        }
        return Ok(true);
    }
    Ok(false)
}
pub(crate) fn publish_artifact_from_preview(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    hash: &str,
    revision: &str,
    request: &str,
    d: &TrustedUserDecision,
) -> PubResult<PublicationOperation> {
    bound(c, b)?;
    if d.scope_hash != hash || d.actor_ref.is_empty() || request.is_empty() || request.len() > 200 {
        return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
    }
    let rd = request_digest("publish", &(hash, revision, &d.task_id, &d.artifact_key))?;
    if old_request(c, b, request, &rd)? {
        return publication_operation_status(c, Some(s), b, request);
    }
    let a = candidate(c, b, &d.task_id, &d.artifact_key)?;
    if a.preview.preview_hash != hash || a.preview.expected_revision != revision {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    {
        let t = tx(c)?;
        if old_request(&t, b, request, &rd)? {
            return publication_operation_status(&t, Some(s), b, request);
        }
        t.execute("INSERT INTO execution_artifact_publication_operation(projectId,requestId,digest,kind,previewHash,state,createdAt,updatedAt,taskId,artifactKey) VALUES(?1,?2,?3,'publish',?4,'preparing',?5,?5,?6,?7)",params![b.project_id,request,rd,hash,crate::models::now_ms(),d.task_id,d.artifact_key]).map_err(|e|e.to_string())?;
        t.commit().map_err(|e| e.to_string())?;
    }
    let prepare = (|| -> PubResult<(SavedPublication, i64)> {
        for (e, bytes) in &a.files {
            s.seal(&b.project_id, e, bytes)?
        }
        s.verify(&b.project_id, &a.preview.entries)?;
        let fresh = candidate(c, b, &d.task_id, &d.artifact_key)?;
        if fresh.preview.preview_hash != hash {
            return Err("PUBLICATION_PREVIEW_CHANGED".into());
        }
        let at = crate::models::now_ms().to_string();
        let ph = publication_hash(&a.preview.identity, &a.preview.entries, &a.title, &at)?;
        Ok((
            SavedPublication {
                schema_version: 1,
                identity: PublicationIdentity {
                    publication_id: format!("publication-{}", ph.trim_start_matches("sha256:")),
                    publication_hash: ph,
                    producer: a.preview.identity.clone(),
                    published_at: at,
                },
                entries: a.preview.entries.clone(),
                title: a.title.clone(),
            },
            fresh.database_version,
        ))
    })();
    let (v, version) = match prepare {
        Ok(v) => v,
        Err(e) => {
            let changed=c.execute("UPDATE execution_artifact_publication_operation SET state='failed',errorCode=?3,updatedAt=?4 WHERE projectId=?1 AND requestId=?2 AND state='preparing'",params![b.project_id,request,e,crate::models::now_ms()]);
            if changed.is_err() {
                return Err("PUBLICATION_OPERATION_UNKNOWN".into());
            }
            return publication_operation_status(c, Some(s), b, request);
        }
    };
    let t = tx(c)?;
    // Whole source/file recheck completed immediately above without a DB write
    // lock. Inside the short transaction only the production authority fence is
    // compared; no 256MiB copy or full proof re-read holds the SQLite writer.
    // data_version detects ANY intervening commit from another connection,
    // including new failed evidence or package invalidation after full recheck.
    if database_version(&t)? != version {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    bound(&t, b)?;
    crate::commands::execution::delivery::publication_commit_fence(
        &t,
        &a.preview.identity.verified_revision,
    )?;
    let p = &v.identity.producer;
    let payload = serde_json::to_string(&v).map_err(|e| e.to_string())?;
    t.execute("INSERT INTO execution_artifact_publication VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",params![v.identity.publication_id,b.project_id,p.producer_feature_id,p.producer_batch_id,p.producer_story_id,p.producer_task_id,p.artifact_key,p.revision_id,v.identity.publication_hash,p.archive_manifest_hash,request,rd,payload,v.identity.published_at]).map_err(|_|"PUBLICATION_OPERATION_UNKNOWN")?;
    for e in &v.entries {
        t.execute(
            "INSERT INTO execution_artifact_publication_file VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                v.identity.publication_id,
                b.project_id,
                e.file_id,
                serde_json::to_string(&e.role)
                    .map_err(|e| e.to_string())?
                    .trim_matches('"'),
                e.relative_uri,
                e.sha256,
                e.bytes,
                e.media_type,
                format!("objects/{}", e.sha256.trim_start_matches("sha256:"))
            ],
        )
        .map_err(|_| "PUBLICATION_OPERATION_UNKNOWN")?;
    }
    t.execute("INSERT INTO execution_artifact_publication_event VALUES(?1,?2,?3,'published',?4,'trusted-main',?5,'',?6)",params![crate::models::new_id("publication-event"),b.project_id,v.identity.publication_id,d.actor_ref,d.decision_ref,crate::models::now_ms()]).map_err(|_|"PUBLICATION_OPERATION_UNKNOWN")?;
    t.execute("UPDATE execution_artifact_publication_operation SET state='committed',publicationId=?3,updatedAt=?4 WHERE projectId=?1 AND requestId=?2 AND state='preparing'",params![b.project_id,request,v.identity.publication_id,crate::models::now_ms()]).map_err(|_|"PUBLICATION_OPERATION_UNKNOWN")?;
    t.commit().map_err(|_| "PUBLICATION_OPERATION_UNKNOWN")?;
    publication_operation_status(c, Some(s), b, request)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cursor {
    project_id: String,
    story: Option<String>,
    key: Option<String>,
    manifest: Option<String>,
    at: String,
    id: String,
    signature: String,
}
fn cursor(
    project: &str,
    story: Option<String>,
    key: Option<String>,
    manifest: Option<String>,
    at: String,
    id: String,
) -> PubResult<String> {
    let mut v = Cursor {
        project_id: project.into(),
        story,
        key,
        manifest,
        at,
        id,
        signature: String::new(),
    };
    v.signature = json_hash("nestcraft/artifact-cursor/v1", &v)?;
    serde_json::to_string(&v).map_err(|e| e.to_string())
}
fn decode_cursor(
    text: &str,
    b: &BoundProject,
    story: &Option<String>,
    key: &Option<String>,
    manifest: Option<&str>,
) -> PubResult<Cursor> {
    if text.len() > 4096 {
        return Err("PUBLICATION_CURSOR_INVALID".into());
    }
    let mut v: Cursor = strict(text)?;
    let sig = std::mem::take(&mut v.signature);
    if v.project_id != b.project_id
        || &v.story != story
        || &v.key != key
        || v.manifest.as_deref() != manifest
        || json_hash("nestcraft/artifact-cursor/v1", &v)? != sig
    {
        return Err("PUBLICATION_CURSOR_INVALID".into());
    }
    v.signature = sig;
    Ok(v)
}
pub(crate) fn list_artifact_publications(
    c: &Connection,
    s: Option<&PublicationStore>,
    b: &BoundProject,
    f: &PublicationFilter,
) -> PubResult<PublicationPage> {
    bound(c, b)?;
    let limit = f.limit.unwrap_or(20);
    if limit == 0 || limit > 100 {
        return Err("PUBLICATION_PAGE_LIMIT".into());
    }
    let start = if let Some(cur) = &f.cursor {
        Some(decode_cursor(
            cur,
            b,
            &f.producer_story_id,
            &f.artifact_key,
            None,
        )?)
    } else {
        None
    };
    let mut st=c.prepare("SELECT publicationId,CAST(createdAt AS TEXT) FROM execution_artifact_publication WHERE projectId=?1 AND (?2 IS NULL OR producerStoryId=?2) AND (?3 IS NULL OR artifactKey=?3) AND (?4 IS NULL OR createdAt<CAST(?4 AS INTEGER) OR (createdAt=CAST(?4 AS INTEGER) AND publicationId<?5)) ORDER BY createdAt DESC,publicationId DESC LIMIT ?6").map_err(|e|e.to_string())?;
    let rows = st
        .query_map(
            params![
                b.project_id,
                f.producer_story_id,
                f.artifact_key,
                start.as_ref().map(|v| &v.at),
                start.as_ref().map(|v| &v.id),
                limit + 1
            ],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    for (id, _) in rows.iter().take(limit) {
        items.push(summary(c, s, b, &saved(c, b, id, None)?)?)
    }
    let next_cursor = if rows.len() > limit {
        let (id, at) = &rows[limit - 1];
        Some(cursor(
            &b.project_id,
            f.producer_story_id.clone(),
            f.artifact_key.clone(),
            None,
            at.clone(),
            id.clone(),
        )?)
    } else {
        None
    };
    Ok(PublicationPage {
        schema_version: 1,
        items,
        next_cursor,
    })
}
pub(crate) fn publication_detail(
    c: &Connection,
    s: Option<&PublicationStore>,
    b: &BoundProject,
    id: &str,
    hash: &str,
    cur: Option<&str>,
) -> PubResult<PublicationDetail> {
    let v = saved(c, b, id, Some(hash))?;
    let q = summary(c, s, b, &v)?;
    let m = &v.identity.producer.archive_manifest_hash;
    let start = if let Some(cur) = cur {
        let d = decode_cursor(cur, b, &Some(id.into()), &None, Some(m))?;
        d.at.parse::<usize>()
            .map_err(|_| "PUBLICATION_CURSOR_INVALID")?
    } else {
        0
    };
    if start > v.entries.len() {
        return Err("PUBLICATION_CURSOR_INVALID".into());
    }
    let end = (start + 100).min(v.entries.len());
    let next_cursor = if end < v.entries.len() {
        Some(cursor(
            &b.project_id,
            Some(id.into()),
            None,
            Some(m.clone()),
            end.to_string(),
            String::new(),
        )?)
    } else {
        None
    };
    let mut st=c.prepare("SELECT DISTINCT consumerTaskId FROM execution_published_artifact_consumption WHERE projectId=?1 AND publicationId=?2 LIMIT 2049").map_err(|e|e.to_string())?;
    let consumer_task_ids = st
        .query_map(params![b.project_id, id], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|e| e.to_string())?;
    if consumer_task_ids.len() > 2048 {
        return Err("PUBLICATION_RESOURCE_BUDGET".into());
    }
    let failure = readable(&q).err();
    let blockers = failure
        .iter()
        .map(|e| PublicationBlocker {
            code: e.clone(),
            message: e.clone(),
            related_ids: vec![id.into()],
        })
        .collect();
    let mut st=c.prepare("SELECT eventId,type,actorRef,source,decisionRef,reason,CAST(createdAt AS TEXT) FROM execution_artifact_publication_event WHERE projectId=?1 AND publicationId=?2 ORDER BY createdAt,eventId LIMIT 3").map_err(|e|e.to_string())?;
    let events = st
        .query_map(params![b.project_id, id], |r| {
            Ok(PublicationEvent {
                event_id: r.get(0)?,
                kind: r.get(1)?,
                actor_ref: r.get(2)?,
                source: r.get(3)?,
                decision_ref: r.get(4)?,
                reason: r.get(5)?,
                created_at: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(PublicationDetail {
        summary: q,
        entries: v.entries[start..end].to_vec(),
        total_entries: v.entries.len(),
        next_cursor,
        read_allowed: failure.is_none(),
        blockers,
        consumer_task_ids,
        events,
    })
}
pub(super) fn make_chunk(
    identity: &PublicationIdentity,
    e: &ArchiveEntry,
    bytes: &[u8],
    offset: u64,
    length: u64,
) -> PubResult<VerifiedChunk> {
    if length == 0 || length > MAX_CHUNK || offset > e.bytes {
        return Err("PUBLICATION_READ_RANGE".into());
    }
    let start = offset as usize;
    let mut end = (offset.saturating_add(length).min(e.bytes)) as usize;
    let (encoding, content) = if let Ok(text) = std::str::from_utf8(bytes) {
        if !text.is_char_boundary(start) {
            return Err("PUBLICATION_READ_RANGE".into());
        }
        while end > start && !text.is_char_boundary(end) {
            end -= 1
        }
        if end == start && start < bytes.len() {
            return Err("PUBLICATION_READ_RANGE".into());
        }
        ("utf8".into(), text[start..end].to_string())
    } else {
        use base64::Engine;
        (
            "base64".into(),
            base64::engine::general_purpose::STANDARD.encode(&bytes[start..end]),
        )
    };
    Ok(VerifiedChunk {
        publication_id: identity.publication_id.clone(),
        publication_hash: identity.publication_hash.clone(),
        revision_id: identity.revision_id.clone(),
        archive_manifest_hash: identity.archive_manifest_hash.clone(),
        file_id: e.file_id.clone(),
        file_sha256: e.sha256.clone(),
        file_bytes: e.bytes,
        offset,
        encoding,
        content,
        next_offset: if end < bytes.len() {
            Some(end as u64)
        } else {
            None
        },
    })
}
pub(crate) fn read_publication_preview(
    c: &Connection,
    b: &BoundProject,
    task: &str,
    key: &str,
    preview_hash: &str,
    file_id: &str,
    offset: u64,
    length: u64,
) -> PubResult<VerifiedChunk> {
    let v = candidate(c, b, task, key)?;
    if v.preview.preview_hash != preview_hash {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    let (e, bytes) = v
        .files
        .iter()
        .find(|(e, _)| e.file_id == file_id)
        .ok_or("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
    let identity = PublicationIdentity {
        publication_id: "unpublished-preview".into(),
        publication_hash: preview_hash.into(),
        producer: v.preview.identity,
        published_at: String::new(),
    };
    make_chunk(&identity, e, bytes, offset, length)
}
pub(crate) fn read_published_artifact(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    id: &str,
    hash: &str,
    revision: &str,
    file: &str,
    offset: u64,
    length: u64,
) -> PubResult<VerifiedChunk> {
    read_published_artifact_with_optional_store(
        c,
        Some(s),
        b,
        id,
        hash,
        revision,
        file,
        offset,
        length,
    )
}
pub(super) fn read_published_artifact_with_optional_store(
    c: &Connection,
    s: Option<&PublicationStore>,
    b: &BoundProject,
    id: &str,
    hash: &str,
    revision: &str,
    file: &str,
    offset: u64,
    length: u64,
) -> PubResult<VerifiedChunk> {
    if length == 0 || length > MAX_CHUNK {
        return Err("PUBLICATION_READ_RANGE".into());
    }
    let v = saved(c, b, id, Some(hash))?;
    if v.identity.producer.revision_id != revision {
        return Err("PUBLICATION_PREVIEW_CHANGED".into());
    }
    let e = v
        .entries
        .iter()
        .find(|e| e.file_id == file)
        .ok_or("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?;
    readable(&summary(c, s, b, &v)?)?;
    let bytes = s.ok_or("PUBLICATION_UNAVAILABLE")?.read(&b.project_id, e)?;
    let chunk = make_chunk(&v.identity, e, &bytes, offset, length)?;
    bound(c, b)?;
    if revoked(c, b, id)?.is_some() {
        return Err("PUBLICATION_REVOKED".into());
    }
    Ok(chunk)
}

pub(super) fn check_consumer(
    c: &Connection,
    b: &BoundProject,
    x: &ConsumerContext,
    a: &ConsumerAuthorization,
    selection: &PublishedInputSelection,
) -> PubResult<String> {
    check_consumer_inner(c, b, x, a, selection, None, None)
}
fn check_consumer_inner(
    c: &Connection,
    b: &BoundProject,
    x: &ConsumerContext,
    a: &ConsumerAuthorization,
    selection: &PublishedInputSelection,
    verified_package: Option<(&str, i64)>,
    verified_manifest: Option<&crate::commands::projects::RequirementFeatureManifest>,
) -> PubResult<String> {
    bound(c, b)?;
    if x.project_id != b.project_id {
        return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
    }
    let latest:Option<String>=c.query_row("SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![b.project_id,x.consumer_task_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if latest.as_deref() != Some(&x.consumer_plan_hash) {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let row:(String,String,String,String,String,String,String)=c.query_row("SELECT t.storyId,t.featureId,p.requirementHash,p.acHash,p.designHash,a.id,pr.rootUri FROM execution_task t JOIN execution_plan p ON p.projectId=t.projectId AND p.taskId=t.id JOIN execution_plan_authorization a ON a.projectId=p.projectId AND a.planHash=p.planHash JOIN project pr ON pr.id=t.projectId WHERE t.projectId=?1 AND t.id=?2 AND p.planHash=?3 AND a.id=?4 AND a.id=(SELECT latest_auth.id FROM execution_plan_authorization latest_auth WHERE latest_auth.projectId=a.projectId AND latest_auth.planHash=a.planHash AND latest_auth.revokedAt IS NULL ORDER BY latest_auth.createdAt DESC,latest_auth.rowid DESC LIMIT 1) AND t.stopPending=0 AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt>?5) AND length(a.actorRef)>0 AND length(a.source)>0 AND length(a.scope)>0",params![b.project_id,x.consumer_task_id,x.consumer_plan_hash,a.authorization_id,crate::models::now_ms()],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).map_err(|_|"CONSUMER_PLAN_STALE")?;
    if row.0 != selection.successor_story_id
        || row.1 != x.consumer_feature_id
        || row.2 != x.requirement_hash
        || row.2 != x.source_manifest_hash
        || row.3 != x.ac_hash
        || row.4 != x.design_hash
    {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    match verified_package {
        Some((id, revision)) => {
            if id != x.package_id || revision != x.package_revision {
                return Err("CONSUMER_PLAN_STALE".into());
            }
        }
        None => {
            let package = crate::commands::execution::delivery::publication_consumer_package(
                c,
                &b.project_id,
                &x.consumer_task_id,
            )?;
            if package.0 != x.package_id || package.1 != x.package_revision {
                return Err("CONSUMER_PLAN_STALE".into());
            }
        }
    }
    let prepared:String=c.query_row("SELECT s.payloadJson FROM execution_published_input_selection s JOIN execution_task t ON t.projectId=s.projectId AND t.batchId=s.batchId AND t.storyId=s.successorStoryId WHERE t.projectId=?1 AND t.id=?2 AND s.predecessorStoryId=?3 AND s.artifactKey=?4",params![b.project_id,x.consumer_task_id,selection.predecessor_story_id,selection.artifact_key],|r|r.get(0)).map_err(|_|"CONSUMER_PLAN_STALE")?;
    if strict::<PublishedInputSelection>(&prepared)? != *selection {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let w:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM execution_work_package w JOIN execution_work_package_story ws ON ws.projectId=w.projectId AND ws.packageId=w.id AND ws.packageRevision=w.revision WHERE w.projectId=?1 AND w.id=?2 AND w.revision=?3 AND w.featureId=?4 AND w.state='confirmed' AND w.sourceManifestHash=?5 AND ws.storyId=?6 AND ws.disposition='execute')",params![b.project_id,x.package_id,x.package_revision,x.consumer_feature_id,x.source_manifest_hash,selection.successor_story_id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !w {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let owned_manifest;
    let live = match verified_manifest {
        Some(manifest) => manifest,
        None => {
            let root = crate::commands::execution::authority::project_root(c, &b.project_id)?;
            owned_manifest =
                crate::commands::projects::compile_feature_manifest(&root, &x.consumer_feature_id)?;
            &owned_manifest
        }
    };
    if !live.complete || !live.ready || live.manifest_hash != x.source_manifest_hash {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    let story = live
        .stories
        .iter()
        .find(|s| {
            s.node
                .as_ref()
                .is_some_and(|n| n.entity_id == selection.successor_story_id)
        })
        .ok_or("CONSUMER_SOURCE_CHANGED")?;
    let dependencies: Vec<_> = story
        .scenarios
        .iter()
        .flat_map(|s| &s.artifact_dependencies)
        .filter(|d| {
            d.predecessor_story_id == selection.predecessor_story_id
                && d.artifact_key == selection.artifact_key
        })
        .collect();
    if dependencies.is_empty()
        || dependencies.iter().any(|d| {
            d.expected_revision
                .as_ref()
                .is_some_and(|r| r != &selection.expected_revision)
        })
    {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    // Full source-owned declaration list, never only the matching key.
    json_hash(
        "nestcraft/published-consumer-declaration/v1",
        &story
            .scenarios
            .iter()
            .flat_map(|s| &s.artifact_dependencies)
            .collect::<Vec<_>>(),
    )
}
pub(crate) fn freeze_published_consumption(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    x: &ConsumerContext,
    selection: &PublishedInputSelection,
    a: &ConsumerAuthorization,
) -> PubResult<FrozenPublishedInput> {
    let source_declaration_hash = check_consumer(c, b, x, a, selection)?;
    check_publication_selection(c, s, b, selection)?;
    let v = saved(
        c,
        b,
        &selection.publication_id,
        Some(&selection.expected_publication_hash),
    )?;
    let p = &v.identity.producer;
    if p.revision_id != selection.expected_revision
        || p.producer_story_id != selection.predecessor_story_id
        || p.artifact_key != selection.artifact_key
        || p.producer_task_id == x.consumer_task_id
    {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    let q = summary(c, Some(s), b, &v)?;
    readable(&q)?;
    if q.status == PublicationStatus::Historical && !selection.historical_acknowledged {
        return Err("PUBLICATION_SOURCE_HISTORICAL_ACK_REQUIRED".into());
    }
    let mut f = FrozenPublishedInput {
        schema_version: 1,
        input_kind: "publishedRevision".into(),
        project_id: b.project_id.clone(),
        consumer_task_id: x.consumer_task_id.clone(),
        consumer_feature_id: x.consumer_feature_id.clone(),
        consumer_plan_hash: x.consumer_plan_hash.clone(),
        consumer_authorization_id: a.authorization_id.clone(),
        source_declaration_hash,
        selection: selection.clone(),
        publication: v.identity.clone(),
        artifact_entries: v
            .entries
            .iter()
            .filter(|e| e.role == ArchiveRole::Artifact)
            .cloned()
            .collect(),
        frozen_input_hash: String::new(),
        frozen_at: String::new(),
    };
    f.frozen_input_hash = json_hash("nestcraft/published-input/v1", &f)?;
    let t = tx(c)?;
    if check_consumer(&t, b, x, a, selection)? != f.source_declaration_hash {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    if revoked(&t, b, &selection.publication_id)?.is_some() {
        return Err("PUBLICATION_REVOKED".into());
    }
    let old:Option<String>=t.query_row("SELECT payloadJson FROM execution_published_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 AND predecessorStoryId=?4 AND artifactKey=?5",params![b.project_id,x.consumer_task_id,x.consumer_plan_hash,selection.predecessor_story_id,selection.artifact_key],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    if let Some(old) = old {
        let old: FrozenPublishedInput = strict(&old)?;
        if old.frozen_input_hash != f.frozen_input_hash {
            return Err("CONSUMPTION_IMMUTABLE_NEW_PLAN_REQUIRED".into());
        }
        f.frozen_at = old.frozen_at.clone();
        if old != f || old.frozen_at.is_empty() {
            return Err("PUBLICATION_CORRUPT".into());
        }
        return Ok(old);
    }
    f.frozen_at = crate::models::now_ms().to_string();
    let text = serde_json::to_string(&f).map_err(|e| e.to_string())?;
    t.execute("INSERT INTO execution_published_artifact_consumption VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",params![b.project_id,x.consumer_task_id,x.consumer_plan_hash,selection.predecessor_story_id,selection.artifact_key,selection.publication_id,selection.expected_publication_hash,selection.expected_revision,p.producer_feature_id,p.producer_batch_id,p.producer_task_id,f.source_declaration_hash,selection.historical_acknowledged as i64,a.authorization_id,f.frozen_input_hash,text,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    t.commit().map_err(|e| e.to_string())?;
    Ok(f)
}
pub(crate) fn validate_frozen_identity_with_snapshot(
    c: &Connection,
    b: &BoundProject,
    task: &str,
    plan: &str,
    hash: &str,
    f: &FrozenPublishedInput,
    snapshot: Option<&ValidatedConsumerSnapshot<'_>>,
) -> PubResult<SavedPublication> {
    if f.schema_version != 1
        || f.input_kind != "publishedRevision"
        || f.project_id != b.project_id
        || f.consumer_task_id != task
        || f.consumer_plan_hash != plan
        || f.frozen_input_hash != hash
    {
        return Err("PUBLICATION_CORRUPT".into());
    }
    let (x, verified_manifest) = match snapshot {
        Some(snap) => {
            bound(c, b)?;
            if snap.project_id != b.project_id || snap.task_id != task {
                return Err("CONSUMER_PLAN_STALE".into());
            }
            let (feature, requirement, ac, design, stop_pending, final_blocked): (
                String,
                String,
                String,
                String,
                bool,
                bool,
            ) = c
                .query_row(
                    "SELECT t.featureId,p.requirementHash,p.acHash,p.designHash,t.stopPending<>0,t.finalBlocked<>0 FROM execution_task t JOIN execution_plan p ON p.projectId=t.projectId AND p.taskId=t.id WHERE t.projectId=?1 AND t.id=?2 AND p.planHash=?3",
                    params![b.project_id, task, plan],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                        ))
                    },
                )
                .map_err(|_| "CONSUMER_PLAN_STALE")?;
            if stop_pending || final_blocked {
                return Err("CONSUMER_PLAN_STALE".into());
            }
            (
                ConsumerContext {
                    project_id: b.project_id.clone(),
                    consumer_task_id: task.into(),
                    consumer_feature_id: feature,
                    consumer_plan_hash: plan.into(),
                    package_id: snap.package_id.into(),
                    package_revision: snap.package_revision,
                    source_manifest_hash: requirement.clone(),
                    requirement_hash: requirement,
                    ac_hash: ac,
                    design_hash: design,
                },
                Some(snap.manifest),
            )
        }
        None => (host_consumer_context(c, b, task, plan)?, None),
    };
    if x.consumer_feature_id != f.consumer_feature_id {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let a = ConsumerAuthorization {
        authorization_id: f.consumer_authorization_id.clone(),
    };
    if check_consumer_inner(
        c,
        b,
        &x,
        &a,
        &f.selection,
        Some((x.package_id.as_str(), x.package_revision)),
        verified_manifest,
    )? != f.source_declaration_hash
    {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    let mut canonical = f.clone();
    canonical.frozen_input_hash.clear();
    canonical.frozen_at.clear();
    if json_hash("nestcraft/published-input/v1", &canonical)? != f.frozen_input_hash {
        return Err("PUBLICATION_CORRUPT".into());
    }
    let v = saved(
        c,
        b,
        &f.selection.publication_id,
        Some(&f.selection.expected_publication_hash),
    )?;
    if v.identity != f.publication
        || !v
            .entries
            .iter()
            .filter(|e| e.role == ArchiveRole::Artifact)
            .eq(f.artifact_entries.iter())
    {
        return Err("PUBLICATION_CORRUPT".into());
    }
    Ok(v)
}
pub(crate) fn validate_published_consumption(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    task: &str,
    plan: &str,
    hash: &str,
) -> PubResult<CurrentInputStatus> {
    validate_published_consumption_with_snapshot(c, s, b, task, plan, hash, None)
}
pub(crate) fn validate_published_consumption_with_snapshot(
    c: &Connection,
    s: &PublicationStore,
    b: &BoundProject,
    task: &str,
    plan: &str,
    hash: &str,
    snapshot: Option<&ValidatedConsumerSnapshot<'_>>,
) -> PubResult<CurrentInputStatus> {
    bound(c, b)?;
    let text:Option<String>=c.query_row("SELECT payloadJson FROM execution_published_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 AND frozenInputHash=?4",params![b.project_id,task,plan,hash],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    let f: FrozenPublishedInput = strict(&text.ok_or("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED")?)?;
    let check = (|| -> PubResult<()> {
        let v = validate_frozen_identity_with_snapshot(c, b, task, plan, hash, &f, snapshot)?;
        verify_readable_archive(c, s, b, &v)?;
        Ok(())
    })();
    let error = check.err();
    let state = match error.as_deref() {
        None => "valid",
        Some("PUBLICATION_REVOKED") => "revoked",
        Some("PUBLICATION_CORRUPT") => "corrupt",
        Some("CONSUMER_SOURCE_CHANGED") => "sourceChanged",
        Some("CONSUMER_PLAN_STALE") => "authorizationChanged",
        _ => "unavailable",
    };
    Ok(CurrentInputStatus {
        valid: error.is_none(),
        state: state.into(),
        checked_at: crate::models::now_ms().to_string(),
        blockers: error
            .into_iter()
            .map(|e| PublicationBlocker {
                code: e.clone(),
                message: e,
                related_ids: vec![task.into()],
            })
            .collect(),
    })
}
pub(crate) fn host_consumer_context(
    c: &Connection,
    b: &BoundProject,
    task: &str,
    plan: &str,
) -> PubResult<ConsumerContext> {
    bound(c, b)?;
    let p =
        crate::commands::execution::delivery::publication_consumer_package(c, &b.project_id, task)?;
    let (feature,requirement,ac,design):(String,String,String,String)=c.query_row("SELECT t.featureId,p.requirementHash,p.acHash,p.designHash FROM execution_task t JOIN execution_plan p ON p.projectId=t.projectId AND p.taskId=t.id WHERE t.projectId=?1 AND t.id=?2 AND p.planHash=?3",params![b.project_id,task,plan],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|"CONSUMER_PLAN_STALE")?;
    Ok(ConsumerContext {
        project_id: b.project_id.clone(),
        consumer_task_id: task.into(),
        consumer_feature_id: feature,
        consumer_plan_hash: plan.into(),
        package_id: p.0,
        package_revision: p.1,
        source_manifest_hash: requirement.clone(),
        requirement_hash: requirement,
        ac_hash: ac,
        design_hash: design,
    })
}
pub(crate) fn revoke_artifact_publication(
    c: &Connection,
    b: &BoundProject,
    id: &str,
    hash: &str,
    request: &str,
    reason: &str,
    d: &TrustedUserDecision,
) -> PubResult<PublicationOperation> {
    bound(c, b)?;
    if d.scope_hash != hash
        || d.actor_ref.is_empty()
        || reason.trim().is_empty()
        || reason.chars().count() > 2000
        || request.is_empty()
        || request.len() > 200
    {
        return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
    }
    let rd = request_digest("revoke", &(id, hash, reason))?;
    if old_request(c, b, request, &rd)? {
        return publication_operation_status(c, None, b, request);
    }
    saved(c, b, id, Some(hash))?;
    let t = tx(c)?;
    if old_request(&t, b, request, &rd)? {
        return publication_operation_status(&t, None, b, request);
    }
    t.execute("INSERT INTO execution_artifact_publication_event SELECT ?1,?2,?3,'revoked',?4,'trusted-main',?5,?6,?7 WHERE NOT EXISTS(SELECT 1 FROM execution_artifact_publication_event WHERE projectId=?2 AND publicationId=?3 AND type='revoked')",params![crate::models::new_id("publication-revoke"),b.project_id,id,d.actor_ref,d.decision_ref,reason,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    t.execute("INSERT INTO execution_artifact_publication_operation(projectId,requestId,digest,kind,previewHash,state,publicationId,createdAt,updatedAt) VALUES(?1,?2,?3,'revoke',?4,'committed',?5,?6,?6)",params![b.project_id,request,rd,hash,id,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    t.commit().map_err(|e| e.to_string())?;
    publication_operation_status(c, None, b, request)
}
pub(crate) fn recover_interrupted_publications(c: &Connection) -> PubResult<usize> {
    c.execute("UPDATE execution_artifact_publication_operation SET state='unknown',errorCode='PUBLICATION_OPERATION_UNKNOWN',updatedAt=?1 WHERE state='preparing'",[crate::models::now_ms()]).map_err(|e|e.to_string())
}

#[cfg(test)]
mod focused_tests {
    use super::*;
    fn project(id: &str) -> BoundProject {
        BoundProject {
            project_id: id.into(),
            window_instance: None,
        }
    }
    #[test]
    fn cursor_cannot_cross_project_filter_or_manifest() {
        let story = Some("STORY-1".into());
        let key = Some("report.final".into());
        let text = cursor(
            "p",
            story.clone(),
            key.clone(),
            Some("manifest-1".into()),
            "20".into(),
            "id".into(),
        )
        .unwrap();
        assert!(decode_cursor(&text, &project("p"), &story, &key, Some("manifest-1")).is_ok());
        assert!(decode_cursor(&text, &project("other"), &story, &key, Some("manifest-1")).is_err());
        assert!(decode_cursor(&text, &project("p"), &None, &key, Some("manifest-1")).is_err());
        assert!(decode_cursor(&text, &project("p"), &story, &key, Some("manifest-2")).is_err());
        let mut changed: serde_json::Value = serde_json::from_str(&text).unwrap();
        changed["id"] = "different".into();
        assert!(decode_cursor(
            &changed.to_string(),
            &project("p"),
            &story,
            &key,
            Some("manifest-1")
        )
        .is_err());
    }
    #[test]
    fn unknown_request_is_query_only_and_payload_conflict_is_distinct() {
        let c = Connection::open_in_memory().unwrap();
        ensure_schema(&c).unwrap();
        c.execute_batch("CREATE TABLE project(id TEXT,type TEXT);INSERT INTO project VALUES('p','code');INSERT INTO execution_artifact_publication_operation(projectId,requestId,digest,kind,previewHash,state,createdAt,updatedAt) VALUES('p','r','digest','publish','preview','preparing',1,1);").unwrap();
        let b = project("p");
        assert!(old_request(&c, &b, "r", "digest").unwrap());
        assert_eq!(
            old_request(&c, &b, "r", "changed").unwrap_err(),
            "REQUEST_PAYLOAD_CONFLICT"
        );
        recover_interrupted_publications(&c).unwrap();
        assert_eq!(
            publication_operation_status(&c, None, &b, "r")
                .unwrap()
                .state,
            "unknown"
        );
        assert_eq!(
            publication_operation_status(&c, None, &b, "absent")
                .unwrap()
                .state,
            "notFound"
        );
        c.execute("UPDATE execution_artifact_publication_operation SET state='committed' WHERE projectId='p' AND requestId='r'",[]).unwrap();
        assert_eq!(
            publication_operation_status(&c, None, &b, "r").unwrap_err(),
            "PUBLICATION_CORRUPT"
        );
        assert!(publication_operation_status(&c, None, &project("other"), "r").is_err());
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM execution_artifact_publication",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
}

#[path = "consumer_read.rs"]
pub(crate) mod consumer_read;
