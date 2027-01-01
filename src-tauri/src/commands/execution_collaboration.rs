//! CR-231 / FEAT-019：协作关联、不可变交接与保守恢复判定。
//! 这是宿主内部接口。调用方必须以现有授权和真实进程观察构造输入，不能透传模型权限声明。
//! 此模块不启动进程、不复制 execution 状态机，也不把恢复观察当成执行授权。
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_ARTIFACT_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ARTIFACTS: usize = 128;
#[path = "execution_collaboration_workspace.rs"]
pub mod workspace;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    WorkflowNode,
    ChatSubagent,
}
impl SourceKind {
    fn key(self) -> &'static str {
        match self {
            Self::WorkflowNode => "workflow_node",
            Self::ChatSubagent => "chat_subagent",
        }
    }
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RetentionMode {
    MetadataOnly,
    AuthorizedArtifacts,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionRef {
    pub task_id: String,
    pub attempt_id: String,
    pub fence: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegisterInput {
    pub project_id: String,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub source_attempt: String,
    pub trace_id: Option<String>,
    pub parent_binding_id: Option<String>,
    pub feature_id: Option<String>,
    pub work_package_ref: Option<String>,
    pub execution: Option<ExecutionRef>,
    pub authorization_ref: String,
    pub input_manifest_hash: String,
    pub plan_revision: u64,
    pub retention: RetentionMode,
    pub expected_previous_binding_id: Option<String>,
    pub idempotency_key: String,
    pub request_digest: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub schema_version: u32,
    pub id: String,
    pub project_id: String,
    pub trace_id: String,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub source_attempt: String,
    pub parent_binding_id: Option<String>,
    pub feature_id: Option<String>,
    pub work_package_ref: Option<String>,
    pub execution: Option<ExecutionRef>,
    pub authorization_ref: String,
    pub input_manifest_hash: String,
    pub plan_revision: u64,
    pub retention: RetentionMode,
    pub created_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registration {
    pub binding: Binding,
    pub request_id: String,
    pub created: bool,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    Started,
    OutputAvailable,
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
    AuthorizationRevoked,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventData {
    pub kind: EventKind,
    pub reason_code: Option<String>,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub artifact_available: Option<bool>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventRecord {
    pub id: String,
    pub seq: i64,
    pub binding_id: String,
    pub data: EventData,
    pub created_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactRef {
    pub id: String,
    pub path: String,
    pub sha256: String,
    pub byte_length: u64,
    pub media_type: String,
    pub authorization_ref: String,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Completeness {
    Complete,
    Partial,
    Unavailable,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HandoffInput {
    pub binding_id: String,
    pub port_id: String,
    pub schema_id: String,
    pub schema_version: u32,
    pub producer_revision: u64,
    pub artifacts: Vec<ArtifactRef>,
    pub evidence_refs: Vec<String>,
    pub unresolved_issues: Vec<String>,
    pub completeness: Completeness,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    pub id: String,
    pub project_id: String,
    pub manifest: HandoffInput,
    pub manifest_hash: String,
    pub created_at: i64,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConsumptionStage {
    Offered,
    Delivered,
    Read,
    Validated,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadRange {
    pub artifact_id: String,
    pub offset: u64,
    pub length: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsumptionInput {
    pub consumer_binding_id: String,
    pub handoff_id: String,
    pub expected_manifest_hash: String,
    pub stage: ConsumptionStage,
    pub read_ranges: Vec<ReadRange>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EffectObservation {
    NotStarted,
    ReadOnly,
    WriteConfirmed,
    Conflict,
    Unknown,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoveryInput {
    pub binding_id: String,
    pub recovery_key: String,
    pub expected_input_manifest_hash: String,
    pub expected_plan_revision: u64,
    pub authorization_valid: bool,
    pub owner_stopped: bool,
    pub stop_evidence_ref: Option<String>,
    pub auto_recovery_allowed: bool,
    pub cancelled: bool,
    pub effect: EffectObservation,
    pub effect_evidence_ref: Option<String>,
    pub checkpoint_id: Option<String>,
    pub result_handoff_id: Option<String>,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryAction {
    ProjectExistingResult,
    SafeRetry,
    Blocked,
    Cancelled,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDecision {
    pub id: String,
    pub binding_id: String,
    pub decision: RecoveryAction,
    pub reason_code: String,
    pub checkpoint_id: Option<String>,
    pub created_at: i64,
}

fn fail(code: &str) -> String {
    format!("COLLABORATION_{code}")
}
fn sql(error: rusqlite::Error) -> String {
    format!("COLLABORATION_STORAGE: {error}")
}
fn encode<T: Serialize>(value: &T) -> Result<String, String> {
    serde_json::to_string(value).map_err(|_| fail("SERIALIZATION"))
}
fn decode<T: serde::de::DeserializeOwned>(value: &str) -> Result<T, String> {
    serde_json::from_str(value).map_err(|_| fail("CORRUPT_RECORD"))
}
pub fn hash(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}
fn checked_hash(value: &str) -> Result<&str, String> {
    let h = value.strip_prefix("sha256:").unwrap_or(value);
    if h.len() == 64
        && h.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        Ok(h)
    } else {
        Err(fail("INVALID_HASH"))
    }
}
fn identity(value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 2048 || value.chars().any(char::is_control) {
        Err(fail("INVALID_IDENTITY"))
    } else {
        Ok(())
    }
}
fn code(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 160
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.:/".contains(&b))
    {
        Err(fail("INVALID_SAFE_CODE"))
    } else {
        Ok(())
    }
}
fn atomic<T>(
    conn: &Connection,
    op: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<T, String> {
    let name = new_id("c231").replace('-', "_");
    conn.execute_batch(&format!("SAVEPOINT {name}"))
        .map_err(sql)?;
    match op(conn) {
        Ok(v) => {
            conn.execute_batch(&format!("RELEASE SAVEPOINT {name}"))
                .map_err(sql)?;
            Ok(v)
        }
        Err(e) => {
            let _ = conn.execute_batch(&format!(
                "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name}"
            ));
            Err(e)
        }
    }
}

/// 可重入增量迁移；不回填旧来源，不修改原任务、会话或模板。
pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    atomic(conn, |conn| {
        conn.execute_batch(r#"
 CREATE UNIQUE INDEX IF NOT EXISTS uq_cr231_attempt_owner ON execution_attempt(id,projectId);
 CREATE UNIQUE INDEX IF NOT EXISTS uq_cr231_checkpoint_owner ON execution_checkpoint(id,projectId);
 CREATE TABLE IF NOT EXISTS collaboration_binding (
  id TEXT PRIMARY KEY,projectId TEXT NOT NULL REFERENCES project(id) ON DELETE RESTRICT,
  traceId TEXT NOT NULL,sourceKind TEXT NOT NULL CHECK(sourceKind IN ('workflow_node','chat_subagent')),
  sourceId TEXT NOT NULL,sourceAttempt TEXT NOT NULL,parentBindingId TEXT,
  taskId TEXT,attemptId TEXT,taskFence INTEGER, bindingJson TEXT NOT NULL CHECK(json_valid(bindingJson)),createdAt INTEGER NOT NULL,
  UNIQUE(id,projectId),UNIQUE(projectId,sourceKind,sourceId,sourceAttempt),
  FOREIGN KEY(parentBindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT,
  FOREIGN KEY(taskId,projectId) REFERENCES execution_task(id,projectId) ON DELETE RESTRICT,
  FOREIGN KEY(attemptId,projectId) REFERENCES execution_attempt(id,projectId) ON DELETE RESTRICT,
  CHECK((taskId IS NULL AND attemptId IS NULL AND taskFence IS NULL) OR (taskId IS NOT NULL AND attemptId IS NOT NULL AND taskFence>=0))
 );
 CREATE INDEX IF NOT EXISTS idx_collaboration_trace ON collaboration_binding(projectId,traceId,createdAt,id);
 CREATE TABLE IF NOT EXISTS collaboration_source_head (
  projectId TEXT NOT NULL,sourceKind TEXT NOT NULL,sourceId TEXT NOT NULL,bindingId TEXT NOT NULL,revision INTEGER NOT NULL,
  PRIMARY KEY(projectId,sourceKind,sourceId),FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT
 );
 CREATE TABLE IF NOT EXISTS collaboration_request (
  id TEXT PRIMARY KEY,projectId TEXT NOT NULL,sourceKind TEXT NOT NULL,idempotencyKey TEXT NOT NULL,requestDigest TEXT NOT NULL,
  bindingId TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('prepared','launching','started','finished')),
  outcome TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,
  UNIQUE(projectId,sourceKind,idempotencyKey),UNIQUE(id,projectId),
  FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT
 );
 CREATE TABLE IF NOT EXISTS collaboration_event (
  id TEXT PRIMARY KEY,projectId TEXT NOT NULL,bindingId TEXT NOT NULL,seq INTEGER NOT NULL CHECK(seq>0),
  eventKey TEXT NOT NULL,eventKind TEXT NOT NULL,dataJson TEXT NOT NULL CHECK(json_valid(dataJson)),createdAt INTEGER NOT NULL,
  UNIQUE(bindingId,seq),UNIQUE(projectId,bindingId,eventKey),
  FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT
 );
 CREATE TABLE IF NOT EXISTS collaboration_handoff (
  id TEXT PRIMARY KEY,projectId TEXT NOT NULL,bindingId TEXT NOT NULL,portId TEXT NOT NULL,producerRevision INTEGER NOT NULL,
  manifestHash TEXT NOT NULL,manifestJson TEXT NOT NULL CHECK(json_valid(manifestJson)),createdAt INTEGER NOT NULL,
  UNIQUE(id,projectId),UNIQUE(bindingId,portId,producerRevision),
  FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT
 );
 CREATE TABLE IF NOT EXISTS collaboration_consumption (
  id TEXT PRIMARY KEY,projectId TEXT NOT NULL,consumerBindingId TEXT NOT NULL,handoffId TEXT NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('offered','delivered','read','validated')),receiptHash TEXT NOT NULL,
  receiptJson TEXT NOT NULL CHECK(json_valid(receiptJson)),createdAt INTEGER NOT NULL,
  UNIQUE(projectId,consumerBindingId,handoffId,receiptHash),
  FOREIGN KEY(consumerBindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT,
  FOREIGN KEY(handoffId,projectId) REFERENCES collaboration_handoff(id,projectId) ON DELETE RESTRICT
 );
 CREATE TABLE IF NOT EXISTS execution_recovery_decision (
  id TEXT PRIMARY KEY,projectId TEXT NOT NULL,bindingId TEXT NOT NULL,checkpointId TEXT,recoveryKey TEXT NOT NULL,inputDigest TEXT NOT NULL,
  decisionJson TEXT NOT NULL CHECK(json_valid(decisionJson)),createdAt INTEGER NOT NULL,
  UNIQUE(projectId,bindingId,recoveryKey),
  FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId) ON DELETE RESTRICT,
  FOREIGN KEY(checkpointId,projectId) REFERENCES execution_checkpoint(id,projectId) ON DELETE RESTRICT
 );
 CREATE TRIGGER IF NOT EXISTS collaboration_binding_no_update BEFORE UPDATE ON collaboration_binding BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_binding_no_delete BEFORE DELETE ON collaboration_binding BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_request_identity BEFORE UPDATE ON collaboration_request
 WHEN OLD.id IS NOT NEW.id OR OLD.projectId IS NOT NEW.projectId OR OLD.sourceKind IS NOT NEW.sourceKind OR OLD.idempotencyKey IS NOT NEW.idempotencyKey OR OLD.requestDigest IS NOT NEW.requestDigest OR OLD.bindingId IS NOT NEW.bindingId OR OLD.createdAt IS NOT NEW.createdAt
 BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_request_no_delete BEFORE DELETE ON collaboration_request BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_request_forward BEFORE UPDATE ON collaboration_request
 WHEN NOT ((OLD.phase=NEW.phase AND OLD.outcome IS NEW.outcome) OR (OLD.phase='prepared' AND NEW.phase='launching' AND NEW.outcome IS NULL) OR (OLD.phase='launching' AND NEW.phase='started' AND NEW.outcome IS NULL) OR (OLD.phase!='finished' AND NEW.phase='finished' AND NEW.outcome IS NOT NULL))
 BEGIN SELECT RAISE(ABORT,'COLLABORATION_PHASE_INVALID'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_event_no_update BEFORE UPDATE ON collaboration_event BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_event_no_delete BEFORE DELETE ON collaboration_event BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_handoff_no_update BEFORE UPDATE ON collaboration_handoff BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_handoff_no_delete BEFORE DELETE ON collaboration_handoff BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_consumption_no_update BEFORE UPDATE ON collaboration_consumption BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_consumption_no_delete BEFORE DELETE ON collaboration_consumption BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_recovery_no_update BEFORE UPDATE ON execution_recovery_decision BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 CREATE TRIGGER IF NOT EXISTS collaboration_recovery_no_delete BEFORE DELETE ON execution_recovery_decision BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;
 "#).map_err(sql)?;
        workspace::ensure_schema(conn)?;
        conn.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS uq_collaboration_workspace_active_task ON collaboration_workspace(projectId,json_extract(workspaceJson,'$.taskId')) WHERE state='prepared'").map_err(sql)?;
        Ok(())
    })
}

pub fn get_binding(conn: &Connection, project: &str, id: &str) -> Result<Binding, String> {
    let text: String = conn
        .query_row(
            "SELECT bindingJson FROM collaboration_binding WHERE projectId=?1 AND id=?2",
            params![project, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(sql)?
        .ok_or_else(|| fail("BINDING_NOT_FOUND"))?;
    let b: Binding = decode(&text)?;
    if b.project_id != project || b.id != id || b.schema_version != 1 {
        return Err(fail("CORRUPT_BINDING"));
    }
    Ok(b)
}
pub fn current_source(
    conn: &Connection,
    project: &str,
    kind: &SourceKind,
    source: &str,
) -> Result<Option<Binding>, String> {
    let id:Option<String>=conn.query_row("SELECT bindingId FROM collaboration_source_head WHERE projectId=?1 AND sourceKind=?2 AND sourceId=?3",params![project,kind.key(),source],|r|r.get(0)).optional().map_err(sql)?;
    id.map(|id| get_binding(conn, project, &id)).transpose()
}
fn assert_current(conn: &Connection, b: &Binding) -> Result<(), String> {
    // 子来源不能比整条父链拥有更长的权限；逐代复检，不缓存祖先授权。
    let mut cursor = b.clone();
    let mut visited = std::collections::HashSet::new();
    loop {
        if !visited.insert(cursor.id.clone()) {
            return Err(fail("PARENT_CHAIN_INVALID"));
        }
        assert_source_current(conn, &cursor)?;
        let Some(parent) = &cursor.parent_binding_id else {
            return Ok(());
        };
        cursor = get_binding(conn, &b.project_id, parent)?;
    }
}
fn assert_source_current(conn: &Connection, b: &Binding) -> Result<(), String> {
    let current = current_source(conn, &b.project_id, &b.source_kind, &b.source_id)?;
    if current.as_ref().map(|v| v.id.as_str()) != Some(b.id.as_str()) {
        return Err(fail("SOURCE_SUPERSEDED"));
    }
    let revoked:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM collaboration_event WHERE projectId=?1 AND bindingId=?2 AND eventKind='authorization_revoked')",params![b.project_id,b.id],|r|r.get(0)).map_err(sql)?;
    if revoked {
        return Err(fail("AUTHORIZATION_REVOKED"));
    }
    if let Some(ex) = &b.execution {
        assert_execution(conn, &b.project_id, ex)?;
    }
    Ok(())
}
fn assert_execution(conn: &Connection, project: &str, ex: &ExecutionRef) -> Result<(), String> {
    let state:Option<(String,String,i64,i64,i64,String)>=conn.query_row(
 "SELECT t.status,COALESCE(t.currentAttemptId,''),t.fencingToken,t.stopPending,t.finalBlocked,a.status FROM execution_task t JOIN execution_attempt a ON a.taskId=t.id AND a.projectId=t.projectId WHERE t.projectId=?1 AND t.id=?2 AND a.id=?3 AND a.taskFence=?4",params![project,ex.task_id,ex.attempt_id,ex.fence],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional().map_err(sql)?;
    let Some((status, attempt, fence, stop, blocked, _)) = state else {
        return Err(fail("EXECUTION_BINDING_INVALID"));
    };
    if attempt != ex.attempt_id || fence != ex.fence {
        return Err(fail("STALE_FENCE"));
    }
    if stop != 0
        || blocked != 0
        || matches!(
            status.as_str(),
            "cancelled" | "failed" | "paused" | "blocked"
        )
    {
        return Err(fail("EXECUTION_REVOKED"));
    }
    Ok(())
}
fn compatible(b: &Binding, i: &RegisterInput) -> bool {
    b.project_id == i.project_id
        && b.source_kind == i.source_kind
        && b.source_id == i.source_id
        && b.source_attempt == i.source_attempt
        && b.parent_binding_id == i.parent_binding_id
        && b.feature_id == i.feature_id
        && b.work_package_ref == i.work_package_ref
        && b.execution == i.execution
        && b.authorization_ref == i.authorization_ref
        && b.input_manifest_hash == i.input_manifest_hash
        && b.plan_revision == i.plan_revision
        && b.retention == i.retention
        && i.trace_id.as_ref().is_none_or(|t| t == &b.trace_id)
}

/// 注册来源和请求意图；只有try_start的首次CAS可取得一次启动权。重启后launching不重发。
pub fn register(conn: &Connection, input: &RegisterInput) -> Result<Registration, String> {
    for value in [
        &input.project_id,
        &input.source_id,
        &input.source_attempt,
        &input.authorization_ref,
        &input.idempotency_key,
    ] {
        identity(value)?;
    }
    checked_hash(&input.input_manifest_hash)?;
    checked_hash(&input.request_digest)?;
    if input.plan_revision > i64::MAX as u64 {
        return Err(fail("REVISION_INVALID"));
    }
    for value in [
        &input.feature_id,
        &input.work_package_ref,
        &input.trace_id,
        &input.parent_binding_id,
    ] {
        if let Some(v) = value {
            identity(v)?
        }
    }
    atomic(conn, |conn| {
        let prior:Option<(String,String,String)>=conn.query_row("SELECT id,requestDigest,bindingId FROM collaboration_request WHERE projectId=?1 AND sourceKind=?2 AND idempotencyKey=?3",params![input.project_id,input.source_kind.key(),input.idempotency_key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(sql)?;
        if let Some((request_id, digest, id)) = prior {
            if digest != input.request_digest {
                return Err(fail("IDEMPOTENCY_CONFLICT"));
            }
            let binding = get_binding(conn, &input.project_id, &id)?;
            if !compatible(&binding, input) {
                return Err(fail("SOURCE_IDENTITY_CONFLICT"));
            }
            return Ok(Registration {
                binding,
                request_id,
                created: false,
            });
        }
        let present:Option<String>=conn.query_row("SELECT id FROM collaboration_binding WHERE projectId=?1 AND sourceKind=?2 AND sourceId=?3 AND sourceAttempt=?4",params![input.project_id,input.source_kind.key(),input.source_id,input.source_attempt],|r|r.get(0)).optional().map_err(sql)?;
        if let Some(id) = present {
            let binding = get_binding(conn, &input.project_id, &id)?;
            if !compatible(&binding, input) {
                return Err(fail("SOURCE_IDENTITY_CONFLICT"));
            }
            let (request_id,digest):(String,String)=conn.query_row("SELECT id,requestDigest FROM collaboration_request WHERE projectId=?1 AND bindingId=?2 ORDER BY createdAt,id LIMIT 1",params![input.project_id,id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(sql)?;
            if digest != input.request_digest {
                return Err(fail("IDEMPOTENCY_CONFLICT"));
            }
            return Ok(Registration {
                binding,
                request_id,
                created: false,
            });
        }
        let exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1)",
                [&input.project_id],
                |r| r.get(0),
            )
            .map_err(sql)?;
        if !exists {
            return Err(fail("PROJECT_NOT_FOUND"));
        }
        if let Some(ex) = &input.execution {
            assert_execution(conn, &input.project_id, ex)?;
            if input.feature_id.is_none() || input.work_package_ref.is_none() {
                return Err(fail("WORK_PACKAGE_REQUIRED"));
            }
        }
        let previous = current_source(
            conn,
            &input.project_id,
            &input.source_kind,
            &input.source_id,
        )?;
        if previous.as_ref().map(|b| b.id.as_str()) != input.expected_previous_binding_id.as_deref()
        {
            return Err(fail("SOURCE_REVISION_CONFLICT"));
        }
        let parent = input
            .parent_binding_id
            .as_ref()
            .map(|id| get_binding(conn, &input.project_id, id))
            .transpose()?;
        if let Some(parent) = &parent {
            assert_current(conn, parent)?;
        }
        let inherited = previous
            .as_ref()
            .map(|b| &b.trace_id)
            .or(parent.as_ref().map(|b| &b.trace_id));
        if let (Some(given), Some(prior)) = (&input.trace_id, inherited) {
            if given != prior {
                return Err(fail("TRACE_CONFLICT"));
            }
        }
        let binding = Binding {
            schema_version: 1,
            id: new_id("cb"),
            project_id: input.project_id.clone(),
            trace_id: input
                .trace_id
                .clone()
                .or_else(|| inherited.cloned())
                .unwrap_or_else(|| new_id("trace")),
            source_kind: input.source_kind,
            source_id: input.source_id.clone(),
            source_attempt: input.source_attempt.clone(),
            parent_binding_id: input.parent_binding_id.clone(),
            feature_id: input.feature_id.clone(),
            work_package_ref: input.work_package_ref.clone(),
            execution: input.execution.clone(),
            authorization_ref: input.authorization_ref.clone(),
            input_manifest_hash: input.input_manifest_hash.clone(),
            plan_revision: input.plan_revision,
            retention: input.retention,
            created_at: now_ms(),
        };
        conn.execute("INSERT INTO collaboration_binding(id,projectId,traceId,sourceKind,sourceId,sourceAttempt,parentBindingId,taskId,attemptId,taskFence,bindingJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",params![binding.id,binding.project_id,binding.trace_id,binding.source_kind.key(),binding.source_id,binding.source_attempt,binding.parent_binding_id,binding.execution.as_ref().map(|e|&e.task_id),binding.execution.as_ref().map(|e|&e.attempt_id),binding.execution.as_ref().map(|e|e.fence),encode(&binding)?,binding.created_at]).map_err(sql)?;
        conn.execute("INSERT INTO collaboration_source_head(projectId,sourceKind,sourceId,bindingId,revision) VALUES(?1,?2,?3,?4,1) ON CONFLICT(projectId,sourceKind,sourceId) DO UPDATE SET bindingId=excluded.bindingId,revision=revision+1",params![binding.project_id,binding.source_kind.key(),binding.source_id,binding.id]).map_err(sql)?;
        let request_id = new_id("cr");
        conn.execute("INSERT INTO collaboration_request(id,projectId,sourceKind,idempotencyKey,requestDigest,bindingId,phase,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,'prepared',?7,?7)",params![request_id,input.project_id,input.source_kind.key(),input.idempotency_key,input.request_digest,binding.id,now_ms()]).map_err(sql)?;
        Ok(Registration {
            binding,
            request_id,
            created: true,
        })
    })
}
fn request_binding(conn: &Connection, project: &str, request: &str) -> Result<Binding, String> {
    let id: String = conn
        .query_row(
            "SELECT bindingId FROM collaboration_request WHERE projectId=?1 AND id=?2",
            params![project, request],
            |r| r.get(0),
        )
        .optional()
        .map_err(sql)?
        .ok_or_else(|| fail("REQUEST_NOT_FOUND"))?;
    get_binding(conn, project, &id)
}
pub fn try_start(conn: &Connection, project: &str, request: &str) -> Result<bool, String> {
    atomic(conn, |conn| {
        let b = request_binding(conn, project, request)?;
        assert_current(conn, &b)?;
        Ok(conn.execute("UPDATE collaboration_request SET phase='launching',updatedAt=?1 WHERE projectId=?2 AND id=?3 AND phase='prepared'",params![now_ms(),project,request]).map_err(sql)?==1)
    })
}
pub fn mark_started(conn: &Connection, project: &str, request: &str) -> Result<(), String> {
    atomic(conn, |conn| {
        let b = request_binding(conn, project, request)?;
        assert_current(conn, &b)?;
        let n=conn.execute("UPDATE collaboration_request SET phase='started',updatedAt=?1 WHERE projectId=?2 AND id=?3 AND phase='launching'",params![now_ms(),project,request]).map_err(sql)?;
        if n == 0 {
            let phase: String = conn
                .query_row(
                    "SELECT phase FROM collaboration_request WHERE projectId=?1 AND id=?2",
                    params![project, request],
                    |r| r.get(0),
                )
                .map_err(sql)?;
            if phase != "started" {
                return Err(fail("REQUEST_PHASE_CONFLICT"));
            }
        }
        append_event(
            conn,
            project,
            &b.id,
            &format!("{request}:started"),
            &EventData {
                kind: EventKind::Started,
                reason_code: None,
                input_tokens: None,
                output_tokens: None,
                artifact_available: None,
            },
        )?;
        Ok(())
    })
}
pub fn finish_request(
    conn: &Connection,
    project: &str,
    request: &str,
    outcome: Outcome,
) -> Result<(), String> {
    atomic(conn, |conn| {
        let b = request_binding(conn, project, request)?;
        let stored: Option<String> = conn
            .query_row(
                "SELECT outcome FROM collaboration_request WHERE projectId=?1 AND id=?2",
                params![project, request],
                |r| r.get(0),
            )
            .map_err(sql)?;
        let value = encode(&outcome)?;
        if let Some(stored) = stored {
            if stored == value {
                return Ok(());
            } else {
                return Err(fail("OUTCOME_CONFLICT"));
            }
        }
        if outcome == Outcome::Succeeded {
            let phase: String = conn
                .query_row(
                    "SELECT phase FROM collaboration_request WHERE projectId=?1 AND id=?2",
                    params![project, request],
                    |r| r.get(0),
                )
                .map_err(sql)?;
            if phase != "started" {
                return Err(fail("REQUEST_PHASE_CONFLICT"));
            }
        }
        // 迟到结束可追加历史观测，但不能重新取得来源头或改变任何execution状态。
        conn.execute("UPDATE collaboration_request SET phase='finished',outcome=?1,updatedAt=?2 WHERE projectId=?3 AND id=?4 AND outcome IS NULL",params![value,now_ms(),project,request]).map_err(sql)?;
        let kind = match outcome {
            Outcome::Succeeded => EventKind::Succeeded,
            Outcome::Failed => EventKind::Failed,
            Outcome::Cancelled => EventKind::Cancelled,
            Outcome::Unknown => EventKind::Unknown,
        };
        append_event(
            conn,
            project,
            &b.id,
            &format!("{request}:outcome"),
            &EventData {
                kind,
                reason_code: None,
                input_tokens: None,
                output_tokens: None,
                artifact_available: None,
            },
        )?;
        Ok(())
    })
}
fn append_event(
    conn: &Connection,
    project: &str,
    binding: &str,
    key: &str,
    data: &EventData,
) -> Result<EventRecord, String> {
    identity(key)?;
    if let Some(reason) = &data.reason_code {
        code(reason)?;
    }
    let _ = get_binding(conn, project, binding)?;
    let body = encode(data)?;
    let prior:Option<(String,i64,String,i64)>=conn.query_row("SELECT id,seq,dataJson,createdAt FROM collaboration_event WHERE projectId=?1 AND bindingId=?2 AND eventKey=?3",params![project,binding,key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(sql)?;
    if let Some((id, seq, old, created_at)) = prior {
        if old != body {
            return Err(fail("EVENT_CONFLICT"));
        }
        return Ok(EventRecord {
            id,
            seq,
            binding_id: binding.into(),
            data: decode(&old)?,
            created_at,
        });
    }
    let seq:i64=conn.query_row("SELECT COALESCE(MAX(seq),0)+1 FROM collaboration_event WHERE projectId=?1 AND bindingId=?2",params![project,binding],|r|r.get(0)).map_err(sql)?;
    let id = new_id("ce");
    let created_at = now_ms();
    let kind = encode(&data.kind)?.trim_matches('"').to_string();
    conn.execute("INSERT INTO collaboration_event(id,projectId,bindingId,seq,eventKey,eventKind,dataJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![id,project,binding,seq,key,kind,body,created_at]).map_err(sql)?;
    Ok(EventRecord {
        id,
        seq,
        binding_id: binding.into(),
        data: data.clone(),
        created_at,
    })
}
pub fn record_event(
    conn: &Connection,
    project: &str,
    binding: &str,
    key: &str,
    data: &EventData,
) -> Result<EventRecord, String> {
    atomic(conn, |c| {
        let b = get_binding(c, project, binding)?;
        assert_current(c, &b)?;
        append_event(c, project, binding, key, data)
    })
}
pub fn revoke(conn: &Connection, project: &str, binding: &str, key: &str) -> Result<(), String> {
    atomic(conn, |c| {
        append_event(
            c,
            project,
            binding,
            key,
            &EventData {
                kind: EventKind::AuthorizationRevoked,
                reason_code: Some("AUTHORIZATION_REVOKED".into()),
                input_tokens: None,
                output_tokens: None,
                artifact_available: None,
            },
        )
        .map(|_| ())
    })
}
pub fn events(
    conn: &Connection,
    project: &str,
    binding: &str,
    after: i64,
    limit: usize,
) -> Result<Vec<EventRecord>, String> {
    let _ = get_binding(conn, project, binding)?;
    let mut q=conn.prepare("SELECT id,seq,dataJson,createdAt FROM collaboration_event WHERE projectId=?1 AND bindingId=?2 AND seq>?3 ORDER BY seq LIMIT ?4").map_err(sql)?;
    let rows = q
        .query_map(
            params![project, binding, after, limit.clamp(1, 500) as i64],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .map_err(sql)?;
    let mut result = vec![];
    for row in rows {
        let (id, seq, data, created_at) = row.map_err(sql)?;
        result.push(EventRecord {
            id,
            seq,
            binding_id: binding.into(),
            data: decode(&data)?,
            created_at,
        });
    }
    Ok(result)
}
pub fn trace_bindings(
    conn: &Connection,
    project: &str,
    trace: &str,
    limit: usize,
) -> Result<Vec<Binding>, String> {
    let mut q=conn.prepare("SELECT bindingJson FROM collaboration_binding WHERE projectId=?1 AND traceId=?2 ORDER BY createdAt,id LIMIT ?3").map_err(sql)?;
    let rows = q
        .query_map(params![project, trace, limit.clamp(1, 500) as i64], |r| {
            r.get::<_, String>(0)
        })
        .map_err(sql)?;
    let mut result = vec![];
    for row in rows {
        result.push(decode(&row.map_err(sql)?)?)
    }
    Ok(result)
}

fn link(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}
fn project_root(conn: &Connection, project: &str, root: &Path) -> Result<PathBuf, String> {
    let configured: String = conn
        .query_row("SELECT rootUri FROM project WHERE id=?1", [project], |r| {
            r.get(0)
        })
        .optional()
        .map_err(sql)?
        .ok_or_else(|| fail("PROJECT_NOT_FOUND"))?;
    let candidate = std::fs::canonicalize(root).map_err(|_| fail("ROOT_UNAVAILABLE"))?;
    let expected = std::fs::canonicalize(configured).map_err(|_| fail("ROOT_UNAVAILABLE"))?;
    if candidate != expected {
        return Err(fail("PROJECT_ROOT_MISMATCH"));
    }
    Ok(candidate)
}
fn artifact_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative);
    if relative.is_empty()
        || relative.contains(char::from(92))
        || relative.contains(':')
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(fail("ARTIFACT_PATH_INVALID"));
    }
    let mut full = root.to_path_buf();
    for component in path.components() {
        full.push(component);
        let meta = std::fs::symlink_metadata(&full).map_err(|_| fail("ARTIFACT_UNAVAILABLE"))?;
        if link(&meta) {
            return Err(fail("ARTIFACT_LINK_DENIED"));
        }
    }
    let canonical = std::fs::canonicalize(&full).map_err(|_| fail("ARTIFACT_UNAVAILABLE"))?;
    if !canonical.starts_with(root) {
        return Err(fail("ARTIFACT_PATH_DENIED"));
    }
    Ok(canonical)
}
fn verify_artifacts(root: &Path, manifest: &HandoffInput) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    if manifest.artifacts.len() > MAX_ARTIFACTS {
        return Err(fail("ARTIFACT_LIMIT"));
    }
    for artifact in &manifest.artifacts {
        identity(&artifact.id)?;
        identity(&artifact.authorization_ref)?;
        checked_hash(&artifact.sha256)?;
        if !ids.insert(&artifact.id) {
            return Err(fail("ARTIFACT_DUPLICATE"));
        }
        if artifact.byte_length > MAX_ARTIFACT_BYTES {
            return Err(fail("ARTIFACT_TOO_LARGE"));
        }
        let path = artifact_path(root, &artifact.path)?;
        let mut file = std::fs::File::open(path).map_err(|_| fail("ARTIFACT_UNAVAILABLE"))?;
        if !file
            .metadata()
            .map_err(|_| fail("ARTIFACT_UNAVAILABLE"))?
            .is_file()
        {
            return Err(fail("ARTIFACT_NOT_FILE"));
        }
        let mut bytes = Vec::new();
        file.by_ref()
            .take(MAX_ARTIFACT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| fail("ARTIFACT_READ_FAILED"))?;
        if bytes.len() as u64 != artifact.byte_length
            || hash(&bytes) != checked_hash(&artifact.sha256)?
        {
            return Err(fail("ARTIFACT_HASH_MISMATCH"));
        }
        match artifact.media_type.as_str() {
            "text/plain" | "text/markdown" => {
                std::str::from_utf8(&bytes).map_err(|_| fail("ARTIFACT_NOT_UTF8"))?;
            }
            "application/json" => {
                let _: serde_json::Value =
                    serde_json::from_slice(&bytes).map_err(|_| fail("ARTIFACT_JSON_INVALID"))?;
            }
            _ => return Err(fail("MEDIA_TYPE_UNSUPPORTED")),
        }
    }
    Ok(())
}
pub fn publish_handoff(
    conn: &Connection,
    project: &str,
    root: &Path,
    input: &HandoffInput,
) -> Result<Handoff, String> {
    identity(&input.port_id)?;
    identity(&input.schema_id)?;
    if input.schema_version != 1
        || input.producer_revision == 0
        || input.producer_revision > i64::MAX as u64
    {
        return Err(fail("SCHEMA_VERSION_UNSUPPORTED"));
    }
    for id in input.evidence_refs.iter().chain(&input.unresolved_issues) {
        code(id)?;
    }
    if input.completeness == Completeness::Complete && input.artifacts.is_empty() {
        return Err(fail("ARTIFACT_REQUIRED"));
    }
    let binding = get_binding(conn, project, &input.binding_id)?;
    assert_current(conn, &binding)?;
    if binding.retention != RetentionMode::AuthorizedArtifacts {
        return Err(fail("RETENTION_DENIED"));
    }
    if input
        .artifacts
        .iter()
        .any(|a| a.authorization_ref != binding.authorization_ref)
    {
        return Err(fail("ARTIFACT_AUTHORIZATION_MISMATCH"));
    }
    let root = project_root(conn, project, root)?;
    verify_artifacts(&root, input)?;
    let body = encode(input)?;
    let manifest_hash = hash(&body);
    atomic(conn, |conn| {
        assert_current(conn, &binding)?;
        let existing:Option<String>=conn.query_row("SELECT id FROM collaboration_handoff WHERE projectId=?1 AND bindingId=?2 AND portId=?3 AND producerRevision=?4",params![project,input.binding_id,input.port_id,input.producer_revision as i64],|r|r.get(0)).optional().map_err(sql)?;
        if let Some(id) = existing {
            let old = get_handoff(conn, project, &id)?;
            if old.manifest_hash != manifest_hash {
                return Err(fail("PUBLICATION_CONFLICT"));
            }
            return Ok(old);
        }
        let handoff = Handoff {
            id: new_id("ch"),
            project_id: project.into(),
            manifest: input.clone(),
            manifest_hash,
            created_at: now_ms(),
        };
        conn.execute("INSERT INTO collaboration_handoff(id,projectId,bindingId,portId,producerRevision,manifestHash,manifestJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![handoff.id,project,input.binding_id,input.port_id,input.producer_revision as i64,handoff.manifest_hash,body,handoff.created_at]).map_err(sql)?;
        Ok(handoff)
    })
}
pub fn get_handoff(conn: &Connection, project: &str, id: &str) -> Result<Handoff, String> {
    let row:Option<(String,String,i64)>=conn.query_row("SELECT manifestJson,manifestHash,createdAt FROM collaboration_handoff WHERE projectId=?1 AND id=?2",params![project,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(sql)?;
    let Some((body, manifest_hash, created_at)) = row else {
        return Err(fail("HANDOFF_NOT_FOUND"));
    };
    if hash(&body) != manifest_hash {
        return Err(fail("MANIFEST_CORRUPT"));
    }
    Ok(Handoff {
        id: id.into(),
        project_id: project.into(),
        manifest: decode(&body)?,
        manifest_hash,
        created_at,
    })
}
pub fn verify_handoff_files(
    conn: &Connection,
    project: &str,
    root: &Path,
    id: &str,
) -> Result<Handoff, String> {
    let handoff = get_handoff(conn, project, id)?;
    let binding = get_binding(conn, project, &handoff.manifest.binding_id)?;
    assert_current(conn, &binding)?;
    if binding.retention != RetentionMode::AuthorizedArtifacts {
        return Err(fail("RETENTION_DENIED"));
    }
    let latest:Option<i64>=conn.query_row("SELECT MAX(producerRevision) FROM collaboration_handoff WHERE projectId=?1 AND bindingId=?2 AND portId=?3",params![project,binding.id,handoff.manifest.port_id],|r|r.get(0)).map_err(sql)?;
    if latest != Some(handoff.manifest.producer_revision as i64) {
        return Err(fail("PUBLICATION_SUPERSEDED"));
    }
    let root = project_root(conn, project, root)?;
    verify_artifacts(&root, &handoff.manifest)?;
    Ok(handoff)
}
pub fn record_consumption(
    conn: &Connection,
    project: &str,
    input: &ConsumptionInput,
) -> Result<(), String> {
    let configured: String = conn
        .query_row("SELECT rootUri FROM project WHERE id=?1", [project], |r| {
            r.get(0)
        })
        .map_err(sql)?;
    verify_handoff_files(conn, project, Path::new(&configured), &input.handoff_id)?;
    atomic(conn, |conn| {
        let consumer = get_binding(conn, project, &input.consumer_binding_id)?;
        assert_current(conn, &consumer)?;
        let handoff = get_handoff(conn, project, &input.handoff_id)?;
        let producer = get_binding(conn, project, &handoff.manifest.binding_id)?;
        assert_current(conn, &producer)?;
        let latest:i64=conn.query_row("SELECT MAX(producerRevision) FROM collaboration_handoff WHERE projectId=?1 AND bindingId=?2 AND portId=?3",params![project,producer.id,handoff.manifest.port_id],|r|r.get(0)).map_err(sql)?;
        if latest != handoff.manifest.producer_revision as i64 {
            return Err(fail("PUBLICATION_SUPERSEDED"));
        }
        if input.expected_manifest_hash != handoff.manifest_hash {
            return Err(fail("CONSUMPTION_VERSION_MISMATCH"));
        }
        if handoff.manifest.completeness != Completeness::Complete {
            return Err(fail("HANDOFF_INCOMPLETE"));
        }
        if input.stage == ConsumptionStage::Read && input.read_ranges.is_empty() {
            return Err(fail("READ_PROOF_REQUIRED"));
        }
        if input.stage != ConsumptionStage::Read && !input.read_ranges.is_empty() {
            return Err(fail("READ_PROOF_STAGE_INVALID"));
        }
        for range in &input.read_ranges {
            let artifact = handoff
                .manifest
                .artifacts
                .iter()
                .find(|a| a.id == range.artifact_id)
                .ok_or_else(|| fail("READ_ARTIFACT_UNKNOWN"))?;
            if range.length == 0
                || range
                    .offset
                    .checked_add(range.length)
                    .is_none_or(|end| end > artifact.byte_length)
            {
                return Err(fail("READ_RANGE_INVALID"));
            }
        }
        if input.stage == ConsumptionStage::Validated {
            let mut q=conn.prepare("SELECT receiptJson FROM collaboration_consumption WHERE projectId=?1 AND consumerBindingId=?2 AND handoffId=?3 AND stage='read'").map_err(sql)?;
            let rows = q
                .query_map(
                    params![project, input.consumer_binding_id, input.handoff_id],
                    |r| r.get::<_, String>(0),
                )
                .map_err(sql)?;
            let mut ranges: Vec<ReadRange> = vec![];
            for row in rows {
                let prior: ConsumptionInput = decode(&row.map_err(sql)?)?;
                ranges.extend(prior.read_ranges);
            }
            for artifact in &handoff.manifest.artifacts {
                let mut parts: Vec<_> = ranges
                    .iter()
                    .filter(|r| r.artifact_id == artifact.id)
                    .collect();
                parts.sort_by_key(|r| r.offset);
                let mut end = 0;
                for range in parts {
                    if range.offset > end {
                        break;
                    }
                    end = end.max(range.offset + range.length);
                }
                if end < artifact.byte_length {
                    return Err(fail("READ_COVERAGE_INCOMPLETE"));
                }
            }
        }
        let body = encode(input)?;
        let digest = hash(&body);
        let stage = encode(&input.stage)?.trim_matches('"').to_string();
        conn.execute("INSERT INTO collaboration_consumption(id,projectId,consumerBindingId,handoffId,stage,receiptHash,receiptJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(projectId,consumerBindingId,handoffId,receiptHash) DO NOTHING",params![new_id("cc"),project,input.consumer_binding_id,input.handoff_id,stage,digest,body,now_ms()]).map_err(sql)?;
        Ok(())
    })
}

/// 保守的恢复观察。没有启动能力；使用结果前必须重新核对授权/进程并走原execution领取。
pub fn inspect_recovery(
    conn: &Connection,
    project: &str,
    root: &Path,
    input: &RecoveryInput,
) -> Result<RecoveryDecision, String> {
    identity(&input.recovery_key)?;
    checked_hash(&input.expected_input_manifest_hash)?;
    for value in [&input.stop_evidence_ref, &input.effect_evidence_ref] {
        if let Some(v) = value {
            identity(v)?
        }
    }
    let binding = get_binding(conn, project, &input.binding_id)?;
    let current = assert_current(conn, &binding);
    let mut action = RecoveryAction::Blocked;
    let reason;
    if input.cancelled {
        action = RecoveryAction::Cancelled;
        reason = "CANCELLED"
    } else if !input.authorization_valid {
        reason = "AUTHORIZATION_INVALID"
    } else if current.is_err() {
        reason = "SOURCE_OR_EXECUTION_REVOKED"
    } else if binding.input_manifest_hash != input.expected_input_manifest_hash
        || binding.plan_revision != input.expected_plan_revision
    {
        reason = "INPUT_BASELINE_CHANGED"
    } else if !input.owner_stopped
        || input
            .stop_evidence_ref
            .as_ref()
            .is_none_or(|v| v.is_empty())
    {
        reason = "OLD_WRITER_STOP_UNCONFIRMED"
    } else if matches!(
        input.effect,
        EffectObservation::Unknown | EffectObservation::Conflict
    ) {
        reason = if input.effect == EffectObservation::Unknown {
            "EFFECT_UNKNOWN"
        } else {
            "EFFECT_CONFLICT"
        }
    } else if let Some(id) = &input.result_handoff_id {
        match verify_handoff_files(conn, project, root, id) {
            Ok(h)
                if h.manifest.binding_id == binding.id
                    && h.manifest.completeness == Completeness::Complete =>
            {
                action = RecoveryAction::ProjectExistingResult;
                reason = "VERIFIED_RESULT_EXISTS"
            }
            _ => reason = "RESULT_UNVERIFIED",
        }
    } else if !input.auto_recovery_allowed {
        reason = "AUTOMATIC_RECOVERY_NOT_AUTHORIZED"
    } else if input
        .effect_evidence_ref
        .as_ref()
        .is_none_or(|v| v.is_empty())
    {
        reason = "EFFECT_EVIDENCE_MISSING"
    } else if input.effect == EffectObservation::NotStarted {
        action = RecoveryAction::SafeRetry;
        reason = "NOT_STARTED_CONFIRMED"
    } else if input.effect == EffectObservation::ReadOnly {
        let valid = if let (Some(ex), Some(checkpoint)) = (&binding.execution, &input.checkpoint_id)
        {
            conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_checkpoint WHERE projectId=?1 AND id=?2 AND taskId=?3 AND attemptId=?4 AND taskFence=?5 AND sourceManifestHash=?6)",params![project,checkpoint,ex.task_id,ex.attempt_id,ex.fence,binding.input_manifest_hash],|r|r.get::<_,bool>(0)).map_err(sql)?
        } else {
            false
        };
        if valid {
            action = RecoveryAction::SafeRetry;
            reason = "READ_ONLY_CHECKPOINT_CONFIRMED"
        } else {
            reason = "CHECKPOINT_UNVERIFIED"
        }
    } else {
        reason = "WRITE_RECONCILIATION_REQUIRED"
    }
    let input_digest = hash(encode(input)?);
    atomic(conn, |conn| {
        let existing:Option<(String,String)>=conn.query_row("SELECT inputDigest,decisionJson FROM execution_recovery_decision WHERE projectId=?1 AND bindingId=?2 AND recoveryKey=?3",params![project,input.binding_id,input.recovery_key],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(sql)?;
        if let Some((digest, text)) = existing {
            if digest != input_digest {
                return Err(fail("RECOVERY_REQUEST_CONFLICT"));
            }
            let prior: RecoveryDecision = decode(&text)?;
            if prior.decision != action || prior.reason_code != reason {
                return Err(fail("RECOVERY_OBSERVATION_STALE"));
            }
            return Ok(prior);
        }
        // 记录只引用同一受管尝试的真实checkpoint；无效引用不写进FK。
        let checkpoint_id = if let (Some(ex), Some(id)) = (&binding.execution, &input.checkpoint_id)
        {
            let ok:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_checkpoint WHERE projectId=?1 AND id=?2 AND taskId=?3 AND attemptId=?4)",params![project,id,ex.task_id,ex.attempt_id],|r|r.get(0)).map_err(sql)?;
            if ok {
                Some(id.clone())
            } else {
                None
            }
        } else {
            None
        };
        let decision = RecoveryDecision {
            id: new_id("recovery"),
            binding_id: binding.id.clone(),
            decision: action,
            reason_code: reason.into(),
            checkpoint_id,
            created_at: now_ms(),
        };
        conn.execute("INSERT INTO execution_recovery_decision(id,projectId,bindingId,checkpointId,recoveryKey,inputDigest,decisionJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![decision.id,project,binding.id,decision.checkpoint_id,input.recovery_key,input_digest,encode(&decision)?,decision.created_at]).map_err(sql)?;
        Ok(decision)
    })
}

#[cfg(test)]
#[path = "execution_collaboration_tests.rs"]
mod tests;
