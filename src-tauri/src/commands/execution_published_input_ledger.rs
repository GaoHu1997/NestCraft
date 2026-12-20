//! FEAT019 prepared selection ledger + actual worker receipt bridge. Proposal.
//! Module is a child of execution; private calls preserve existing authority.
use super::execution_artifact_publications::{
    self as publications, FrozenPublishedInput, PublishedInputSelection,
};
use super::published_inputs::{
    self, Installation, InstalledGuard, LiveHost, PublicationHost, RequiredInput, RunBinding,
    RunGate,
};
use super::*;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::BTreeMap;

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS execution_published_input_selection(
 projectId TEXT NOT NULL,batchId TEXT NOT NULL,successorStoryId TEXT NOT NULL,
 predecessorStoryId TEXT NOT NULL,artifactKey TEXT NOT NULL,publicationId TEXT NOT NULL,
 publicationHash TEXT NOT NULL,expectedRevision TEXT NOT NULL,producerFeatureId TEXT NOT NULL,
 sourceDeclarationHash TEXT NOT NULL,selectionHash TEXT NOT NULL,payloadJson TEXT NOT NULL,
 historicalAcknowledged INTEGER NOT NULL CHECK(historicalAcknowledged IN(0,1)),createdAt INTEGER NOT NULL,
 PRIMARY KEY(projectId,batchId,successorStoryId,predecessorStoryId,artifactKey),
 FOREIGN KEY(batchId) REFERENCES execution_batch(id),
 FOREIGN KEY(projectId,publicationId) REFERENCES execution_artifact_publication(projectId,publicationId));
 CREATE TABLE IF NOT EXISTS execution_published_input_batch_binding(
 projectId TEXT NOT NULL,batchId TEXT NOT NULL,selectionHash TEXT NOT NULL,payloadJson TEXT NOT NULL,contentPackageHash TEXT,
 packageId TEXT,packageRevision INTEGER,createdAt INTEGER NOT NULL,
 PRIMARY KEY(projectId,batchId),FOREIGN KEY(batchId) REFERENCES execution_batch(id));
 CREATE INDEX IF NOT EXISTS ix_published_selection_batch ON execution_published_input_selection(projectId,batchId);
 CREATE INDEX IF NOT EXISTS ix_published_selection_story ON execution_published_input_selection(projectId,successorStoryId,createdAt);
 CREATE INDEX IF NOT EXISTS ix_published_selection_publication ON execution_published_input_selection(projectId,publicationId);") .map_err(|e|e.to_string())
}

/// Called INSIDE the existing prepare transaction, after complete-source
/// validation and batch/task insertion; rollback covers all rows together.
pub fn save_prepared(
    tx: &Transaction<'_>,
    project: &str,
    batch: &str,
    required: &[RequiredInput],
    selections: &[PublishedInputSelection],
    host: &dyn PublicationHost,
) -> Result<String, String> {
    let selection_hash =
        published_inputs::validate_selections(host, project, required, selections)?;
    let mut per_story =
        BTreeMap::<String, (Vec<RequiredInput>, Vec<PublishedInputSelection>)>::new();
    for r in required.iter().filter(|r| !r.live_in_this_batch) {
        per_story
            .entry(r.successor_story.clone())
            .or_default()
            .0
            .push(r.clone());
    }
    for s in selections {
        per_story
            .entry(s.successor_story_id.clone())
            .or_default()
            .1
            .push(s.clone());
    }
    let task_hashes = per_story
        .iter()
        .map(|(story, (_, selected))| {
            Ok((
                story.clone(),
                published_inputs::selection_hash(project, selected)?,
            ))
        })
        .collect::<Result<BTreeMap<_, _>, String>>()?;
    for s in selections {
        let required = required
            .iter()
            .find(|r| {
                r.successor_story == s.successor_story_id
                    && r.predecessor_story == s.predecessor_story_id
                    && r.artifact_key == s.artifact_key
                    && !r.live_in_this_batch
            })
            .ok_or("PUBLISHED_SELECTION_EXTRA")?;
        let count:i64=tx.query_row("SELECT count(*) FROM execution_task WHERE projectId=?1 AND batchId=?2 AND storyId=?3",params![project,batch,s.successor_story_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if count != 1 {
            return Err("PUBLISHED_CONSUMER_MAPPING_INVALID".into());
        }
        let payload = serde_json::to_string(s).map_err(|e| e.to_string())?;
        let old:Option<(String,String,String,String)>=tx.query_row("SELECT payloadJson,sourceDeclarationHash,producerFeatureId,selectionHash FROM execution_published_input_selection WHERE projectId=?1 AND batchId=?2 AND successorStoryId=?3 AND predecessorStoryId=?4 AND artifactKey=?5",params![project,batch,s.successor_story_id,s.predecessor_story_id,s.artifact_key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(|e|e.to_string())?;
        let task_selection_hash = task_hashes
            .get(&s.successor_story_id)
            .ok_or("PUBLISHED_SELECTION_EXTRA")?;
        if let Some(old) = old {
            if old
                != (
                    payload,
                    required.declaration_hash.clone(),
                    required.producer_feature.clone(),
                    task_selection_hash.clone(),
                )
            {
                return Err("REQUEST_PAYLOAD_CONFLICT".into());
            }
            continue;
        }
        tx.execute("INSERT INTO execution_published_input_selection(projectId,batchId,successorStoryId,predecessorStoryId,artifactKey,publicationId,publicationHash,expectedRevision,producerFeatureId,sourceDeclarationHash,selectionHash,payloadJson,historicalAcknowledged,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",params![project,batch,s.successor_story_id,s.predecessor_story_id,s.artifact_key,s.publication_id,s.expected_publication_hash,s.expected_revision,required.producer_feature,required.declaration_hash,task_selection_hash,payload,s.historical_acknowledged as i64,now_ms()]).map_err(|e|e.to_string())?;
    }
    let count:i64=tx.query_row("SELECT count(*) FROM execution_published_input_selection WHERE projectId=?1 AND batchId=?2",params![project,batch],|r|r.get(0)).map_err(|e|e.to_string())?;
    if count != selections.len() as i64 {
        return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
    }
    Ok(selection_hash)
}

pub fn save_batch_binding(
    tx: &Transaction<'_>,
    project: &str,
    batch: &str,
    hash: &str,
    selections: &[PublishedInputSelection],
) -> Result<(), String> {
    let payload = serde_json::to_string(selections).map_err(|e| e.to_string())?;
    let old:Option<(String,String)>=tx.query_row("SELECT selectionHash,payloadJson FROM execution_published_input_batch_binding WHERE projectId=?1 AND batchId=?2",params![project,batch],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if old.as_ref().is_some_and(|v| v.0 != hash || v.1 != payload) {
        return Err("REQUEST_PAYLOAD_CONFLICT".into());
    }
    tx.execute("INSERT OR IGNORE INTO execution_published_input_batch_binding(projectId,batchId,selectionHash,payloadJson,createdAt) VALUES(?1,?2,?3,?4,?5)",params![project,batch,hash,payload,now_ms()]).map_err(|e|e.to_string())?;
    Ok(())
}
pub fn bind_package(
    tx: &Transaction<'_>,
    project: &str,
    batch: &str,
    package: &str,
    revision: i64,
    content_hash: &str,
) -> Result<(), String> {
    let changed=tx.execute("UPDATE execution_published_input_batch_binding SET packageId=?1,packageRevision=?2,contentPackageHash=?3 WHERE projectId=?4 AND batchId=?5 AND packageId IS NULL",params![package,revision,content_hash,project,batch]).map_err(|e|e.to_string())?;
    if changed == 1 {
        return Ok(());
    }
    let old:Option<(String,i64,String)>=tx.query_row("SELECT packageId,packageRevision,contentPackageHash FROM execution_published_input_batch_binding WHERE projectId=?1 AND batchId=?2",params![project,batch],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
    if old
        .as_ref()
        .is_some_and(|v| v.0 == package && v.1 == revision && v.2 == content_hash)
    {
        Ok(())
    } else {
        Err("PUBLISHED_PACKAGE_BINDING_CONFLICT".into())
    }
}
pub fn package_binding(
    conn: &Connection,
    project: &str,
    package: &str,
    revision: i64,
) -> Result<Option<(String, String)>, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_published_input_batch_binding')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Ok(None);
    }
    conn.query_row("SELECT b.selectionHash,b.contentPackageHash FROM execution_published_input_batch_binding b JOIN execution_work_package w ON w.projectId=b.projectId AND w.batchId=b.batchId WHERE b.projectId=?1 AND w.id=?2 AND w.revision=?3 AND b.packageId=w.id AND b.packageRevision=w.revision",params![project,package,revision],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())
}
pub fn task_binding(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<Option<String>, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_published_input_batch_binding')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Ok(None);
    }
    let mut stmt=conn.prepare("SELECT DISTINCT s.selectionHash FROM execution_published_input_selection s JOIN execution_task t ON t.projectId=s.projectId AND t.batchId=s.batchId AND t.storyId=s.successorStoryId WHERE t.projectId=?1 AND t.id=?2 ORDER BY s.selectionHash LIMIT 2").map_err(|e|e.to_string())?;
    let values = stmt
        .query_map(params![project, task], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    match values.as_slice() {
        [] => Ok(None),
        [hash] => Ok(Some(hash.clone())),
        _ => Err("PUBLISHED_SELECTION_SET_CHANGED".into()),
    }
}
pub fn batch_selections(
    conn: &Connection,
    project: &str,
    batch: &str,
) -> Result<Option<(String, Vec<PublishedInputSelection>)>, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_published_input_batch_binding')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Ok(None);
    }
    let row:Option<(String,String)>=conn.query_row("SELECT selectionHash,payloadJson FROM execution_published_input_batch_binding WHERE projectId=?1 AND batchId=?2",params![project,batch],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    row.map(|(hash, text)| {
        serde_json::from_str(&text)
            .map(|selections| (hash, selections))
            .map_err(|_| "PUBLISHED_SELECTION_INVALID".into())
    })
    .transpose()
}

/// Reconcile v3 selections with the complete current source graph without
/// opening the publication store. Returns the frozen batch selection hash.
pub fn validate_current_source_binding(
    conn: &Connection,
    project: &str,
    batch: &str,
    required: &[RequiredInput],
) -> Result<Option<String>, String> {
    let persisted = batch_selections(conn, project, batch)?;
    let selections = persisted
        .as_ref()
        .map(|(_, values)| values.as_slice())
        .unwrap_or_default();
    if persisted.is_some() {
        let row_count: i64 = conn
            .query_row(
                "SELECT count(*) FROM execution_published_input_selection WHERE projectId=?1 AND batchId=?2",
                params![project, batch],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if row_count != selections.len() as i64 {
            return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
        }
    }
    let mut expected: Vec<_> = required.iter().filter(|r| !r.live_in_this_batch).collect();
    expected.sort_by(|a, b| {
        (&a.successor_story, &a.predecessor_story, &a.artifact_key).cmp(&(
            &b.successor_story,
            &b.predecessor_story,
            &b.artifact_key,
        ))
    });
    let mut actual: Vec<_> = selections.iter().collect();
    actual.sort_by(|a, b| {
        (
            &a.successor_story_id,
            &a.predecessor_story_id,
            &a.artifact_key,
        )
            .cmp(&(
                &b.successor_story_id,
                &b.predecessor_story_id,
                &b.artifact_key,
            ))
    });
    if expected.len() != actual.len()
        || expected.iter().zip(&actual).any(|(r, s)| {
            r.successor_story != s.successor_story_id
                || r.predecessor_story != s.predecessor_story_id
                || r.artifact_key != s.artifact_key
                || r.expected_revision
                    .as_ref()
                    .is_some_and(|revision| revision != &s.expected_revision)
        })
    {
        return Err("DISPATCH_DEPENDENCY_SOURCE_GRAPH_CHANGED".into());
    }
    if !expected.is_empty() && persisted.is_none() {
        return Err("PUBLISHED_SELECTION_MISSING".into());
    }
    for required in &expected {
        let selection = selections
            .iter()
            .find(|s| {
                s.successor_story_id == required.successor_story
                    && s.predecessor_story_id == required.predecessor_story
                    && s.artifact_key == required.artifact_key
            })
            .ok_or("PUBLISHED_SELECTION_MISSING")?;
        let (payload, declaration, producer_feature): (String, String, String) = conn
            .query_row(
                "SELECT payloadJson,sourceDeclarationHash,producerFeatureId FROM execution_published_input_selection WHERE projectId=?1 AND batchId=?2 AND successorStoryId=?3 AND predecessorStoryId=?4 AND artifactKey=?5 AND publicationId=?6 AND publicationHash=?7 AND expectedRevision=?8",
                params![project,batch,required.successor_story,required.predecessor_story,required.artifact_key,selection.publication_id,selection.expected_publication_hash,selection.expected_revision],
                |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("PUBLISHED_SELECTION_SET_CHANGED")?;
        if serde_json::from_str::<PublishedInputSelection>(&payload)
            .map_err(|_| "PUBLISHED_SELECTION_INVALID")?
            != *selection
            || declaration != required.declaration_hash
            || producer_feature != required.producer_feature
        {
            return Err("DISPATCH_DEPENDENCY_SOURCE_GRAPH_CHANGED".into());
        }
    }
    if expected.is_empty() {
        if persisted
            .as_ref()
            .is_some_and(|(_, values)| !values.is_empty())
        {
            return Err("PUBLISHED_SELECTION_EXTRA".into());
        }
        Ok(persisted.map(|(hash, _)| hash))
    } else {
        persisted
            .map(|(hash, _)| Some(hash))
            .ok_or_else(|| "PUBLISHED_SELECTION_MISSING".into())
    }
}

pub fn task_selections(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<Vec<PublishedInputSelection>, String> {
    let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_published_input_selection')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !exists {
        return Ok(Vec::new());
    }
    let task = read_task(conn, project, task)?;
    let mut stmt=conn.prepare("SELECT s.payloadJson,s.publicationId,s.publicationHash,s.expectedRevision,s.historicalAcknowledged FROM execution_published_input_selection s WHERE s.projectId=?1 AND s.batchId=?2 AND s.successorStoryId=?3 ORDER BY s.successorStoryId,s.predecessorStoryId,s.artifactKey").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![project, task.batch_id, task.story_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    rows.map(|row| {
        let (payload, id, hash, revision, ack) = row.map_err(|e| e.to_string())?;
        let s: PublishedInputSelection =
            serde_json::from_str(&payload).map_err(|_| "PUBLISHED_SELECTION_INVALID")?;
        if s.publication_id != id
            || s.expected_publication_hash != hash
            || s.expected_revision != revision
            || (s.historical_acknowledged as i64) != ack
        {
            return Err("PUBLISHED_SELECTION_CHANGED".into());
        }
        Ok(s)
    })
    .collect()
}

/// FEAT020 is the only owner of consumer context, opaque authorization and
/// frozen publication DTOs. This adapter obtains those capabilities from its
/// host using the exact consumer task/plan; no IPC or serialized actor exists.
pub struct TrustedFrozenResolver<'a> {
    pub conn: &'a Connection,
    pub store: &'a publications::PublicationStore,
    pub bound: &'a publications::BoundProject,
    pub task: &'a str,
    pub plan: &'a str,
}
impl TrustedFrozenResolver<'_> {
    pub(super) fn freeze(
        &self,
        selection: &PublishedInputSelection,
    ) -> Result<FrozenPublishedInput, String> {
        let context =
            publications::host_consumer_context(self.conn, self.bound, self.task, self.plan)?;
        let authorization = publications::host::consumer_authorization(
            self.conn, self.bound, self.task, self.plan,
        )?;
        publications::freeze_published_consumption(
            self.conn,
            self.store,
            self.bound,
            &context,
            selection,
            &authorization,
        )
    }
}
pub fn install_for_worker(
    conn: &Connection,
    receipt: &str,
    root: &std::path::Path,
    binding: RunBinding,
    live: Vec<delivery::VerifiedArtifactRevision>,
    frozen: Vec<FrozenPublishedInput>,
    lh: &dyn LiveHost,
    ph: &dyn PublicationHost,
    gate: &dyn RunGate,
) -> Result<InstalledGuard, String> {
    let guard = published_inputs::install(root, binding, live, frozen, lh, ph, gate)?;
    let b = &guard.installation.binding;
    let manifest = std::str::from_utf8(&guard.manifest).map_err(|e| e.to_string())?;
    let changed=conn.execute("UPDATE execution_worker_receipt SET dependencyJson=?1 WHERE id=?2 AND projectId=?3 AND taskId=?4 AND attemptId=?5 AND taskFence=?6 AND planHash=?7 AND unknownSideEffects=0 AND state='launching'",params![manifest,receipt,b.project_id,b.task_id,b.attempt_id,b.task_fence,b.plan_hash]).map_err(|e|e.to_string())?;
    if changed != 1 {
        return Err("DEPENDENCY_RECEIPT_FENCE_CHANGED".into());
    }
    guard.recheck(lh, ph, gate)?;
    Ok(guard)
}

/// Current trusted records, not a successful bool supplied by a client.
/// Single-call validated consumer package snapshot passed down a synchronous
/// worker check so before/after gates do not recompile the same manifest twice.
#[derive(Clone, Copy)]
pub struct ValidatedPackageSnapshot<'a> {
    pub package_id: &'a str,
    pub package_revision: i64,
    pub package_hash: &'a str,
    pub manifest: &'a crate::commands::projects::RequirementFeatureManifest,
}

pub struct ExactRunGate<'a> {
    pub conn: &'a Connection,
    pub binding: RunBinding,
    pub live: Vec<delivery::VerifiedArtifactRevision>,
    pub frozen: Vec<FrozenPublishedInput>,
    validated_package: Option<ValidatedPackageSnapshot<'a>>,
    checked_package: std::cell::RefCell<Option<(String, i64, String, String)>>,
}
impl<'a> ExactRunGate<'a> {
    pub fn new(
        conn: &'a Connection,
        binding: RunBinding,
        live: Vec<delivery::VerifiedArtifactRevision>,
        frozen: Vec<FrozenPublishedInput>,
        validated_package: Option<ValidatedPackageSnapshot<'a>>,
    ) -> Self {
        Self {
            conn,
            binding,
            live,
            frozen,
            validated_package,
            checked_package: std::cell::RefCell::new(None),
        }
    }
}
impl RunGate for ExactRunGate<'_> {
    fn check(&self, b: &RunBinding, installation: &Installation) -> Result<(), String> {
        if b != &self.binding {
            return Err("DEPENDENCY_INSTALLATION_STALE".into());
        }
        let t = read_task(self.conn, &b.project_id, &b.task_id)?;
        if t.fencing_token != b.task_fence || t.current_attempt_id.as_deref() != Some(&b.attempt_id)
        {
            return Err("DEPENDENCY_FENCE_CHANGED".into());
        }
        let latest:String=self.conn.query_row("SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![b.project_id,b.task_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if latest != b.plan_hash {
            return Err("CONSUMER_PLAN_STALE".into());
        }
        let original_authorized: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_plan_authorization WHERE id=?1 AND projectId=?2 AND planHash=?3 AND source='user' AND scope='task' AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?4))",
            params![b.authorization_id,b.project_id,b.plan_hash,now_ms()],
            |r| r.get(0),
        ).map_err(|e| e.to_string())?;
        if !original_authorized {
            return Err("DEPENDENCY_CONSUMER_AUTHORIZATION_REVOKED".into());
        }
        let package = current_confirmed_task_package(self.conn, &t)?;
        let source_hash = match self.validated_package {
            Some(v)
                if v.package_id == package.id
                    && v.package_revision == package.revision
                    && v.package_hash == package.package_hash
                    && v.manifest.complete
                    && v.manifest.ready =>
            {
                v.manifest.manifest_hash.clone()
            }
            _ => {
                let mut cached = self.checked_package.borrow_mut();
                let reused = cached.as_ref().and_then(|(id, rev, pkg_hash, src_hash)| {
                    (*id == package.id
                        && *rev == package.revision
                        && *pkg_hash == package.package_hash)
                        .then(|| src_hash.clone())
                });
                match reused {
                    Some(hash) => hash,
                    None => {
                        let source = authority::validate_package(
                            self.conn,
                            &b.project_id,
                            &package.id,
                            package.revision,
                        )?;
                        let hash = source.manifest_hash;
                        *cached = Some((
                            package.id.clone(),
                            package.revision,
                            package.package_hash.clone(),
                            hash.clone(),
                        ));
                        hash
                    }
                }
            }
        };
        if source_hash != b.source_manifest_hash {
            return Err("CONSUMER_SOURCE_CHANGED".into());
        }
        let saved_hash:Option<String>=self.conn.query_row("SELECT selectionHash FROM execution_published_input_selection WHERE projectId=?1 AND batchId=?2 AND successorStoryId=?3 LIMIT 1",params![b.project_id,t.batch_id,t.story_id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
        if saved_hash.as_deref() != Some(&b.selection_hash) {
            return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
        }
        let selected = task_selections(self.conn, &b.project_id, &b.task_id)?;
        if selected.len() != self.frozen.len() {
            return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
        }
        for frozen in &self.frozen {
            if frozen.consumer_authorization_id != b.authorization_id {
                return Err("DEPENDENCY_CONSUMER_AUTHORIZATION_CHANGED".into());
            }
            let payload = serde_json::to_value(&frozen.selection).map_err(|e| e.to_string())?;
            if !selected
                .iter()
                .any(|s| serde_json::to_value(s).ok().as_ref() == Some(&payload))
            {
                return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
            }
        }
        let mut expected = Vec::new();
        for revision in &self.live {
            let actual = delivery::resolve_verified_artifact(
                self.conn,
                &b.project_id,
                &revision.context.task_id,
                &revision.artifact_key,
                Some(&revision.revision_id),
            )?;
            if actual != *revision {
                return Err("DEPENDENCY_REVISION_CHANGED_NEW_PLAN_REQUIRED".into());
            }
            // Compare the original live consumption row, including nullable expected
            // revision, rather than accepting a changed edge that resolves to the same
            // bytes. Live v1 identity remains intact beside the new publication leaf.
            let (expected_revision,payload):(Option<String>,String)=self.conn.query_row("SELECT expectedRevision,payloadJson FROM execution_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 AND predecessorTaskId=?4 AND artifactKey=?5",params![b.project_id,b.task_id,b.plan_hash,revision.context.task_id,revision.artifact_key],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"DEPENDENCY_CONSUMPTION_MISSING")?;
            if serde_json::from_str::<delivery::VerifiedArtifactRevision>(&payload)
                .map_err(|_| "DEPENDENCY_CONSUMPTION_INVALID")?
                != *revision
            {
                return Err("DEPENDENCY_CONSUMPTION_CHANGED".into());
            }
            let edge:bool=self.conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_dependency WHERE projectId=?1 AND predecessorTaskId=?2 AND successorTaskId=?3 AND requiredArtifactKey=?4 AND expectedRevision IS ?5)",params![b.project_id,revision.context.task_id,b.task_id,revision.artifact_key,expected_revision],|r|r.get(0)).map_err(|e|e.to_string())?;
            if !edge {
                return Err("DEPENDENCY_EDGE_CHANGED".into());
            }
            expected.push(
                serde_json::to_vec(&published_inputs::InstalledInput::Live {
                    revision: revision.clone(),
                    relative_uri: format!(
                        ".nestcraft-dependencies/{}/{}/{}",
                        revision.producer_story_id,
                        revision.artifact_key,
                        revision.file.relative_uri
                    ),
                })
                .map_err(|e| e.to_string())?,
            );
        }
        let live_count: i64 = self
            .conn
            .query_row(
                "SELECT count(*) FROM execution_dependency WHERE successorTaskId=?1",
                [&b.task_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if live_count != self.live.len() as i64 {
            return Err("DEPENDENCY_EDGE_SET_CHANGED".into());
        }
        for frozen in &self.frozen {
            for entry in &frozen.artifact_entries {
                expected.push(
                    serde_json::to_vec(&published_inputs::InstalledInput::Published {
                        frozen: frozen.clone(),
                        entry: entry.clone(),
                        relative_uri: format!(
                            ".nestcraft-dependencies/{}/{}/{}",
                            frozen.selection.predecessor_story_id,
                            frozen.selection.artifact_key,
                            entry.relative_uri
                        ),
                    })
                    .map_err(|e| e.to_string())?,
                );
            }
        }
        expected.sort();
        let mut actual = installation
            .files
            .iter()
            .map(serde_json::to_vec)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        actual.sort();
        if actual != expected {
            return Err("DEPENDENCY_INSTALLATION_SET_CHANGED".into());
        }
        Ok(())
    }
}
