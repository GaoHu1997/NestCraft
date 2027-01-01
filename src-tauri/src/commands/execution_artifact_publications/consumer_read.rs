//! A running execution session can consume only its own frozen publications.
use super::*;
use crate::commands::{
    ai_tools::ToolContext,
    execution::{published_input_ledger as ledger, published_inputs::RunBinding},
    execution_artifact_publications::ai_read::{
        self, Action, DetailRequest, ListRequest, ReadRequest,
    },
};
use rusqlite::Connection;

const DENIED: &str = "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED";
const INPUT_CHANGED: &str = "PUBLISHED_SELECTION_SET_CHANGED";
const MAX_MANIFEST_BYTES: usize = 4 * 1024 * 1024;

/// Only the tool host may mint this from its verified current execution binding.
/// Deliberately not a tool DTO or a stdio argument parser.
#[derive(Clone)]
pub(crate) struct ExecutionScope {
    session_id: String,
    feature_id: String,
    run: RunBinding,
}

impl ExecutionScope {
    pub(crate) fn from_trusted_run(session_id: &str, feature_id: &str, run: &RunBinding) -> Self {
        Self {
            session_id: session_id.into(),
            feature_id: feature_id.into(),
            run: run.clone(),
        }
    }
}

#[derive(PartialEq, Eq)]
struct AuthorizedInputs {
    selections: Vec<PublishedInputSelection>,
    package_id: String,
    package_revision: i64,
}

fn authorize_run(
    c: &Connection,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    action: Action,
) -> PubResult<(BoundProject, String, String)> {
    let run = &scope.run;
    if ctx.project_id.as_deref() != Some(run.project_id.as_str())
        || ctx.session_id.as_deref() != Some(scope.session_id.as_str())
        || ctx.execution_feature_id.as_deref() != Some(scope.feature_id.as_str())
        || scope.feature_id.is_empty()
        || !valid_hash(&run.selection_hash)
    {
        return Err(DENIED.into());
    }
    let b = ai_read::authorize(c, ctx, action)?;
    let session_ok: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM session WHERE id=?1 AND projectId=?2 AND featureId=?3 AND sessionRole='executor')",
        params![scope.session_id, b.project_id, scope.feature_id], |r| r.get(0),
    ).map_err(|_| DENIED)?;
    if !session_ok {
        return Err(DENIED.into());
    }
    let (batch, story): (String, String) = c.query_row(
        "SELECT t.batchId,t.storyId
           FROM execution_task t JOIN execution_batch b ON b.id=t.batchId AND b.projectId=t.projectId
           JOIN execution_attempt a ON a.id=t.currentAttemptId AND a.taskId=t.id AND a.projectId=t.projectId AND a.taskFence=t.fencingToken
          WHERE t.projectId=?1 AND t.id=?2 AND t.featureId=?3 AND a.id=?4 AND t.fencingToken=?5
            AND t.status='running' AND t.stopPending=0 AND t.finalBlocked=0 AND t.activeKeyHeld=1
            AND a.status='running' AND a.leaseUntil>?6 AND b.requestDigest GLOB 'managed-dispatch-v3:*'",
        params![b.project_id, run.task_id, scope.feature_id, run.attempt_id, run.task_fence,
            crate::models::now_ms()],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).map_err(|_| DENIED)?;
    let authorized: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_plan p JOIN execution_plan_authorization a ON a.projectId=p.projectId AND a.planHash=p.planHash
          WHERE p.projectId=?1 AND p.taskId=?2 AND p.planHash=?3 AND p.requirementHash=?4 AND a.id=?5
            AND p.id=(SELECT id FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1)
            AND a.id=(SELECT id FROM execution_plan_authorization WHERE projectId=?1 AND planHash=?3 AND revokedAt IS NULL ORDER BY createdAt DESC,rowid DESC LIMIT 1)
            AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt>?6)
            AND a.source='user' AND a.scope='task' AND length(a.actorRef)>0)",
        params![b.project_id, run.task_id, run.plan_hash, run.source_manifest_hash, run.authorization_id, crate::models::now_ms()], |r| r.get(0),
    ).map_err(|_| DENIED)?;
    if !authorized {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    Ok((b, batch, story))
}

fn authorize_inputs(
    c: &Connection,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    action: Action,
) -> PubResult<(BoundProject, AuthorizedInputs)> {
    let (b, batch, story) = authorize_run(c, ctx, scope, action)?;
    let run = &scope.run;
    let text: String = c
        .query_row(
            "SELECT dependencyManifestJson FROM execution_batch WHERE projectId=?1 AND id=?2
            AND length(CAST(dependencyManifestJson AS BLOB))<=?3",
            params![b.project_id, batch, MAX_MANIFEST_BYTES],
            |r| r.get(0),
        )
        .map_err(|_| INPUT_CHANGED)?;
    let manifest: serde_json::Value = serde_json::from_str(&text).map_err(|_| INPUT_CHANGED)?;
    let batch_hash = manifest["inputSelectionHash"]
        .as_str()
        .filter(|v| valid_hash(v))
        .ok_or(INPUT_CHANGED)?;
    if manifest["schemaVersion"].as_u64() != Some(2) {
        return Err(INPUT_CHANGED.into());
    }
    let batch_selected: Vec<PublishedInputSelection> =
        serde_json::from_value(manifest["publishedInputs"].clone()).map_err(|_| INPUT_CHANGED)?;
    if batch_selected.len() > FILE_LIMIT {
        return Err("PUBLICATION_RESOURCE_BUDGET".into());
    }
    // The current authoritative package validates the original full manifest,
    // digest, source declarations, obligations and persisted batch ledger.
    let (package_id, package_revision) =
        crate::commands::execution::delivery::publication_consumer_package(
            c,
            &b.project_id,
            &run.task_id,
        )
        .map_err(|e| {
            if e == "CONSUMER_SOURCE_CHANGED" {
                e
            } else {
                "CONSUMER_PLAN_STALE".into()
            }
        })?;
    let package_binding = ledger::package_binding(c, &b.project_id, &package_id, package_revision)
        .map_err(|_| INPUT_CHANGED)?;
    let source_matches: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_work_package WHERE projectId=?1 AND id=?2 AND revision=?3
            AND state='confirmed' AND sourceManifestHash=?4)",
        params![b.project_id, package_id, package_revision, run.source_manifest_hash], |r| r.get(0),
    ).map_err(|_| "CONSUMER_SOURCE_CHANGED")?;
    if !source_matches {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    if package_binding.as_ref().map(|v| v.0.as_str()) != Some(batch_hash)
        || ledger::task_binding(c, &b.project_id, &run.task_id)
            .map_err(|_| INPUT_CHANGED)?
            .as_deref()
            != Some(&run.selection_hash)
    {
        return Err(INPUT_CHANGED.into());
    }
    let mut selections: Vec<_> = batch_selected
        .into_iter()
        .filter(|s| s.successor_story_id == story)
        .collect();
    let mut stored =
        ledger::task_selections(c, &b.project_id, &run.task_id).map_err(|_| INPUT_CHANGED)?;
    selections.sort_by(|a, b| a.publication_id.cmp(&b.publication_id));
    stored.sort_by(|a, b| a.publication_id.cmp(&b.publication_id));
    let count: usize = c.query_row(
        "SELECT count(*) FROM execution_published_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3",
        params![b.project_id, run.task_id, run.plan_hash], |r| r.get(0),
    ).map_err(|_| INPUT_CHANGED)?;
    if selections != stored
        || count != selections.len()
        || selections
            .windows(2)
            .any(|x| x[0].publication_id == x[1].publication_id)
    {
        return Err(INPUT_CHANGED.into());
    }
    Ok((
        b,
        AuthorizedInputs {
            selections,
            package_id,
            package_revision,
        },
    ))
}

fn load_frozen(
    c: &Connection,
    b: &BoundProject,
    scope: &ExecutionScope,
    selection: &PublishedInputSelection,
) -> PubResult<(FrozenPublishedInput, SavedPublication)> {
    let run = &scope.run;
    let (payload, hash): (String, String) = c.query_row(
        "SELECT payloadJson,frozenInputHash FROM execution_published_artifact_consumption
          WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 AND predecessorStoryId=?4 AND artifactKey=?5
            AND publicationId=?6 AND publicationHash=?7 AND actualRevisionId=?8 AND consumerAuthorizationId=?9
            AND historicalAcknowledged=?10 AND length(CAST(payloadJson AS BLOB))<=?11",
        params![b.project_id, run.task_id, run.plan_hash, selection.predecessor_story_id, selection.artifact_key,
            selection.publication_id, selection.expected_publication_hash, selection.expected_revision,
            run.authorization_id, selection.historical_acknowledged as i64, MAX_MANIFEST_BYTES],
        |r| Ok((r.get(0)?,r.get(1)?)),
    ).map_err(|_| INPUT_CHANGED)?;
    let f: FrozenPublishedInput = strict(&payload)?;
    if f.selection != *selection
        || f.consumer_authorization_id != run.authorization_id
        || f.consumer_feature_id != scope.feature_id
        || f.frozen_at.is_empty()
    {
        return Err(INPUT_CHANGED.into());
    }
    let v = validate_frozen_identity_with_snapshot(
        c,
        b,
        &run.task_id,
        &run.plan_hash,
        &hash,
        &f,
        None,
    )?;
    Ok((f, v))
}

fn selected<'a>(
    inputs: &'a AuthorizedInputs,
    id: &str,
    hash: &str,
) -> PubResult<&'a PublishedInputSelection> {
    inputs
        .selections
        .iter()
        .find(|s| s.publication_id == id && s.expected_publication_hash == hash)
        .ok_or_else(|| DENIED.into())
}

fn ready_summary(
    c: &Connection,
    s: Option<&PublicationStore>,
    b: &BoundProject,
    v: &SavedPublication,
) -> PubResult<PublicationSummary> {
    let q = summary(c, s, b, v)?;
    readable(&q)?;
    Ok(q)
}

fn finish(
    c: &Connection,
    s: Option<&PublicationStore>,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    action: Action,
    expected: &AuthorizedInputs,
    touched: &[FrozenPublishedInput],
) -> PubResult<()> {
    let (b, current) = authorize_inputs(c, ctx, scope, action)?;
    if current != *expected {
        return Err(INPUT_CHANGED.into());
    }
    for f in touched {
        let (current, saved) = load_frozen(c, &b, scope, &f.selection)?;
        if current != *f {
            return Err(INPUT_CHANGED.into());
        }
        // Proof integrity can change while artifact bytes are being read.
        // Recheck the whole archive, not just the returned file or saved JSON.
        ready_summary(c, s, &b, &saved)?;
        if revoked(c, &b, &f.publication.publication_id)?.is_some() {
            return Err("PUBLICATION_REVOKED".into());
        }
    }
    // In a multi-item page, source I/O can take time. Recheck the current
    // run/session and every touched revocation at the return boundary.
    for f in touched {
        if revoked(c, &b, &f.publication.publication_id)?.is_some() {
            return Err("PUBLICATION_REVOKED".into());
        }
    }
    authorize_run(c, ctx, scope, action)?;
    Ok(())
}

fn anchor(scope: &ExecutionScope, inputs: &AuthorizedInputs) -> PubResult<String> {
    json_hash(
        "nestcraft/consumer-publication-cursor/v1",
        &(
            &scope.session_id,
            &scope.feature_id,
            &scope.run,
            &inputs.package_id,
            inputs.package_revision,
            &inputs.selections,
        ),
    )
}

pub(crate) fn list(
    c: &Connection,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    i: &ListRequest,
) -> PubResult<PublicationPage> {
    let (b, inputs) = authorize_inputs(c, ctx, scope, Action::List)?;
    let limit = i.limit.unwrap_or(20);
    if !(1..=100).contains(&limit) {
        return Err("PUBLICATION_PAGE_LIMIT".into());
    }
    let anchor = anchor(scope, &inputs)?;
    let start = i
        .cursor
        .as_deref()
        .map(|cur| {
            decode_cursor(
                cur,
                &b,
                &i.producer_story_id,
                &i.artifact_key,
                Some(&anchor),
            )
        })
        .transpose()?;
    let page: Vec<_> = inputs
        .selections
        .iter()
        .filter(|s| {
            i.producer_story_id
                .as_ref()
                .is_none_or(|story| story == &s.predecessor_story_id)
                && i.artifact_key
                    .as_ref()
                    .is_none_or(|key| key == &s.artifact_key)
                && start.as_ref().is_none_or(|v| s.publication_id > v.id)
        })
        .take(limit + 1)
        .collect();
    let store = if page.is_empty() {
        None
    } else {
        ai_read::open_store(ctx)?
    };
    let mut items = Vec::new();
    let mut touched = Vec::new();
    for selection in page.iter().take(limit) {
        let (f, v) = load_frozen(c, &b, scope, selection)?;
        items.push(ready_summary(c, store.as_ref(), &b, &v)?);
        touched.push(f);
    }
    let next_cursor = if page.len() > limit {
        Some(cursor(
            &b.project_id,
            i.producer_story_id.clone(),
            i.artifact_key.clone(),
            Some(anchor),
            String::new(),
            page[limit - 1].publication_id.clone(),
        )?)
    } else {
        None
    };
    finish(
        c,
        store.as_ref(),
        ctx,
        scope,
        Action::List,
        &inputs,
        &touched,
    )?;
    Ok(PublicationPage {
        schema_version: 1,
        items,
        next_cursor,
    })
}

pub(crate) fn detail(
    c: &Connection,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    i: &DetailRequest,
) -> PubResult<PublicationDetail> {
    let (b, inputs) = authorize_inputs(c, ctx, scope, Action::Detail)?;
    let selection = selected(&inputs, &i.publication_id, &i.expected_publication_hash)?;
    let (f, v) = load_frozen(c, &b, scope, selection)?;
    let store = ai_read::open_store(ctx)?;
    let q = ready_summary(c, store.as_ref(), &b, &v)?;
    let key = Some(i.publication_id.clone());
    let anchor = json_hash(
        "nestcraft/consumer-publication-detail/v1",
        &(anchor(scope, &inputs)?, &f.frozen_input_hash),
    )?;
    let start = i
        .cursor
        .as_deref()
        .map(|cur| {
            decode_cursor(cur, &b, &key, &None, Some(&anchor)).and_then(|d| {
                d.at.parse::<usize>()
                    .map_err(|_| "PUBLICATION_CURSOR_INVALID".into())
            })
        })
        .transpose()?
        .unwrap_or(0);
    let total_entries = f.artifact_entries.len();
    if start > total_entries {
        return Err("PUBLICATION_CURSOR_INVALID".into());
    }
    let end = (start + 100).min(total_entries);
    let next_cursor = if end < total_entries {
        Some(cursor(
            &b.project_id,
            key,
            None,
            Some(anchor),
            end.to_string(),
            String::new(),
        )?)
    } else {
        None
    };
    let entries = f.artifact_entries[start..end].to_vec();
    finish(c, store.as_ref(), ctx, scope, Action::Detail, &inputs, &[f])?;
    Ok(PublicationDetail {
        summary: q,
        entries,
        total_entries,
        next_cursor,
        read_allowed: true,
        blockers: vec![],
        consumer_task_ids: vec![],
        events: vec![],
    })
}

pub(crate) fn read(
    c: &Connection,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    i: &ReadRequest,
) -> PubResult<VerifiedChunk> {
    read_checked(c, ctx, scope, i, || {})
}

fn read_checked(
    c: &Connection,
    ctx: &ToolContext,
    scope: &ExecutionScope,
    i: &ReadRequest,
    after_io: impl FnOnce(),
) -> PubResult<VerifiedChunk> {
    let (b, inputs) = authorize_inputs(c, ctx, scope, Action::Read)?;
    let selection = selected(&inputs, &i.publication_id, &i.expected_publication_hash)?;
    if selection.expected_revision != i.expected_revision {
        return Err(DENIED.into());
    }
    let (f, v) = load_frozen(c, &b, scope, selection)?;
    let entry = f
        .artifact_entries
        .iter()
        .find(|e| e.file_id == i.file_id)
        .ok_or(DENIED)?;
    let length = i.length.unwrap_or(256 * 1024);
    if !(1..=MAX_CHUNK).contains(&length) || i.offset > entry.bytes {
        return Err("PUBLICATION_READ_RANGE".into());
    }
    let s = ai_read::open_store(ctx)?.ok_or("PUBLICATION_UNAVAILABLE")?;
    ready_summary(c, Some(&s), &b, &v)?;
    let bytes = s.read(&b.project_id, entry)?;
    let out = make_chunk(&v.identity, entry, &bytes, i.offset, length)?;
    after_io();
    finish(c, Some(&s), ctx, scope, Action::Read, &inputs, &[f])?;
    Ok(out)
}

#[cfg(all(test, windows))]
#[path = "consumer_read_tests.rs"]
mod tests;
