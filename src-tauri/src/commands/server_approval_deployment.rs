//! FEAT017 / CR111. Proposal target only; no production migration has run.
//! The constructor and all capability fields are private. FEAT016 consumes the
//! ticket and must bind its persisted job in the same transaction that creates it.
use super::{canonical_hash, recheck_claim_conn_at, sha256, validate_request_scope, FrozenRequest};
use crate::ssh::SshConnection;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const DISPATCH_MS: i64 = 20_000;
pub(super) const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS server_deployment_approval_dispatch(
 approvalId TEXT PRIMARY KEY REFERENCES tool_approval(id),
 planId TEXT NOT NULL UNIQUE,projectId TEXT NOT NULL,sessionId TEXT NOT NULL,hostId TEXT NOT NULL,
 manifestHash TEXT NOT NULL CHECK(length(manifestHash)=64),targetHash TEXT NOT NULL CHECK(length(targetHash)=64),
 planRevision INTEGER NOT NULL CHECK(planRevision>=1),executorEpoch TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('claimed','reserved','dispatched','unknown')),
 jobId TEXT UNIQUE,remoteRunId TEXT UNIQUE,issuedAt INTEGER NOT NULL,deadlineAt INTEGER NOT NULL,
 handoffCompletedAt INTEGER,receiptJson TEXT CHECK(receiptJson IS NULL OR length(CAST(receiptJson AS BLOB))<=16384),
 revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
 CHECK((jobId IS NULL AND remoteRunId IS NULL) OR (jobId IS NOT NULL AND remoteRunId IS NOT NULL)),
 CHECK(deadlineAt>issuedAt AND deadlineAt-issuedAt<=20000));
CREATE UNIQUE INDEX IF NOT EXISTS idx_deployment_pending_once
 ON tool_approval(projectId,sessionId,hostId,json_extract(operationJson,'$.planId'),json_extract(operationJson,'$.manifestHash'),targetHash)
 WHERE status='pending' AND json_valid(operationJson)
 AND json_extract(operationJson,'$.manifest.spec.kind')='software-deployment';
CREATE INDEX IF NOT EXISTS idx_deployment_approval_scope ON server_deployment_approval_dispatch(projectId,sessionId,approvalId);
CREATE INDEX IF NOT EXISTS idx_deployment_approval_deadline ON server_deployment_approval_dispatch(phase,deadlineAt);
-- Persist revocation in the same transaction as the policy change. Restoring
-- permission before the next poll must never revive an earlier approval.
CREATE TRIGGER IF NOT EXISTS trg_deployment_approval_session_revoke_v3
AFTER UPDATE OF permissionMode,projectId,serverId,sessionRole ON session
WHEN NEW.permissionMode IS NULL OR NEW.permissionMode NOT IN ('default','agent','auto','full','limited')
 OR NEW.sessionRole IS NOT 'ordinary' OR NEW.projectId IS NOT OLD.projectId OR NEW.serverId IS NOT OLD.serverId
BEGIN
 UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
  completedAt=CAST(unixepoch('subsec')*1000 AS INTEGER),note='{"state":"invalidated","replayAllowed":false,"message":"会话授权已变化，原部署申请不可恢复"}'
  WHERE sessionId=OLD.id AND status IN ('pending','executing') AND
   (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment';
 UPDATE server_deployment_approval_dispatch SET phase='unknown',revision=revision+1,
  handoffCompletedAt=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE sessionId=OLD.id AND phase IN ('claimed','reserved');
END;
CREATE TRIGGER IF NOT EXISTS trg_deployment_approval_session_delete
BEFORE DELETE ON session
BEGIN
 UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
  completedAt=CAST(unixepoch('subsec')*1000 AS INTEGER),note='{"state":"invalidated","replayAllowed":false,"message":"原审批会话已删除"}'
  WHERE sessionId=OLD.id AND status IN ('pending','executing') AND
   (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment';
 UPDATE server_deployment_approval_dispatch SET phase='unknown',revision=revision+1,
  handoffCompletedAt=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE sessionId=OLD.id AND phase IN ('claimed','reserved');
END;"#;

pub(super) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    // The shared capability table may not exist in an old isolated fixture. The
    // application creates it before approvals; install durable revocation there.
    // Direct SQLite changes, including disable then restore between polls, cannot
    // revive pending/executing software requests. Static-site rows are untouched.
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='capability')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists {
        conn.execute_batch(SOFTWARE_TOOL_TRIGGERS)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

const SOFTWARE_TOOL_TRIGGERS: &str = r#"
CREATE TRIGGER IF NOT EXISTS trg_deployment_software_tool_insert
AFTER INSERT ON capability
WHEN NEW.kind='tool' AND NEW.name IN ('workbench.server_prepare_deploy','workbench.server_prepare_software_deployment','workbench.server_request_deployment_approval','workbench.server_operation_status')
 AND NEW.enabled IS NOT 1
BEGIN
 UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
  completedAt=CAST(unixepoch('subsec')*1000 AS INTEGER),note='{"state":"invalidated","replayAllowed":false,"message":"部署工具授权已撤销"}'
  WHERE status IN ('pending','executing') AND (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment';
 UPDATE server_deployment_approval_dispatch SET phase='unknown',revision=revision+1,
  handoffCompletedAt=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE phase IN ('claimed','reserved');
END;
CREATE TRIGGER IF NOT EXISTS trg_deployment_software_tool_update
AFTER UPDATE OF enabled,name,kind ON capability
WHEN OLD.kind='tool' AND OLD.name IN ('workbench.server_prepare_deploy','workbench.server_prepare_software_deployment','workbench.server_request_deployment_approval','workbench.server_operation_status')
 AND (NEW.enabled IS NOT 1 OR NEW.name IS NOT OLD.name OR NEW.kind IS NOT OLD.kind)
BEGIN
 UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
  completedAt=CAST(unixepoch('subsec')*1000 AS INTEGER),note='{"state":"invalidated","replayAllowed":false,"message":"部署工具授权已撤销"}'
  WHERE status IN ('pending','executing') AND (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment';
 UPDATE server_deployment_approval_dispatch SET phase='unknown',revision=revision+1,
  handoffCompletedAt=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE phase IN ('claimed','reserved');
END;
CREATE TRIGGER IF NOT EXISTS trg_deployment_software_tool_delete
BEFORE DELETE ON capability
WHEN OLD.kind='tool' AND OLD.name IN ('workbench.server_prepare_deploy','workbench.server_prepare_software_deployment','workbench.server_request_deployment_approval','workbench.server_operation_status')
BEGIN
 UPDATE tool_approval SET status=CASE WHEN dispatchedAt IS NULL THEN 'invalidated' ELSE 'unknown' END,
  completedAt=CAST(unixepoch('subsec')*1000 AS INTEGER),note='{"state":"invalidated","replayAllowed":false,"message":"部署工具授权已删除"}'
  WHERE status IN ('pending','executing') AND (CASE WHEN json_valid(operationJson) THEN json_extract(operationJson,'$.manifest.spec.kind') END)='software-deployment';
 UPDATE server_deployment_approval_dispatch SET phase='unknown',revision=revision+1,
  handoffCompletedAt=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE phase IN ('claimed','reserved');
END;"#;

// Deliberately no Serialize, Deserialize, Debug, Clone, Default, or public fields.
pub(crate) struct ApprovedDeploymentBinding {
    approval_id: String,
    project_id: String,
    session_id: String,
    host_id: String,
    plan_id: String,
    manifest_hash: String,
    target_hash: String,
    plan_revision: i64,
    deadline_ms: i64,
}
impl ApprovedDeploymentBinding {
    pub(crate) fn approval_request_id(&self) -> &str {
        &self.approval_id
    }
    pub(crate) fn project_id(&self) -> &str {
        &self.project_id
    }
    pub(crate) fn session_id(&self) -> &str {
        &self.session_id
    }
    pub(crate) fn host_id(&self) -> &str {
        &self.host_id
    }
    pub(crate) fn plan_id(&self) -> &str {
        &self.plan_id
    }
    pub(crate) fn manifest_hash(&self) -> &str {
        &self.manifest_hash
    }
    pub(crate) fn target_hash(&self) -> &str {
        &self.target_hash
    }
    pub(crate) fn plan_revision(&self) -> i64 {
        self.plan_revision
    }
    pub(crate) fn dispatch_deadline_ms(&self) -> i64 {
        self.deadline_ms
    }
}
pub(crate) struct DeploymentDispatchTicket {
    binding: ApprovedDeploymentBinding,
    executor_epoch: String,
    frozen: FrozenRequest,
    original_connection: Arc<SshConnection>,
    closed: AtomicBool,
}
impl DeploymentDispatchTicket {
    pub(crate) fn binding(&self) -> &ApprovedDeploymentBinding {
        &self.binding
    }

    fn validate(
        &self,
        conn: &Connection,
        connection: &Arc<SshConnection>,
        now: i64,
    ) -> Result<(), String> {
        if self.closed.load(Ordering::Acquire) {
            return Err("dispatch_ticket_closed".into());
        }
        let b = &self.binding;
        if now >= b.deadline_ms || !Arc::ptr_eq(connection, &self.original_connection) {
            return Err("dispatch_expired_or_connection_replaced".into());
        }
        recheck_claim_conn_at(
            conn,
            &b.approval_id,
            &self.executor_epoch,
            &b.target_hash,
            now,
        )?;
        require_write_scope(conn, &b.approval_id)?;
        validate_manifest(conn, b, &self.frozen)?;
        require_connection(connection, &self.frozen.target)?;
        let valid:i64=conn.query_row("SELECT count(*) FROM server_deployment_approval_dispatch
          WHERE approvalId=?1 AND executorEpoch=?2 AND phase IN ('claimed','reserved')
            AND deadlineAt=?3 AND deadlineAt>?4 AND planId=?5 AND manifestHash=?6
            AND targetHash=?7 AND projectId=?8 AND sessionId=?9 AND hostId=?10 AND planRevision=?11",
          params![b.approval_id,self.executor_epoch,b.deadline_ms,now,b.plan_id,b.manifest_hash,b.target_hash,
              b.project_id,b.session_id,b.host_id,b.plan_revision],|r|r.get(0)).map_err(|e|e.to_string())?;
        if valid != 1 {
            return Err("dispatch_ticket_closed".into());
        }
        Ok(())
    }

    /// Called by FEAT016 in its *existing* transaction after inserting its unique
    /// job, before commit and before any network I/O. Never hold that transaction
    /// across SSH. No caller-supplied project/approval/manifest can replace binding.
    pub(crate) fn bind_job_in_transaction(
        &self,
        conn: &Connection,
        job: &str,
        run: &str,
        now: i64,
    ) -> Result<(), String> {
        if conn.is_autocommit() {
            return Err("deployment_binding_requires_job_transaction".into());
        }
        if let Err(error) = self
            .validate(conn, &self.original_connection, now)
            .and_then(|()| require_job(conn, &self.binding, job, run))
        {
            self.closed.store(true, Ordering::Release);
            return Err(error);
        }
        let changed=conn.execute("UPDATE server_deployment_approval_dispatch
          SET jobId=?3,remoteRunId=?4,phase='reserved',revision=revision+1
          WHERE approvalId=?1 AND executorEpoch=?2 AND phase='claimed' AND jobId IS NULL AND deadlineAt>?5",
          params![self.binding.approval_id,self.executor_epoch,job,run,now]).map_err(|e|e.to_string())?;
        if changed == 1 {
            return Ok(());
        }
        let same:i64=conn.query_row("SELECT count(*) FROM server_deployment_approval_dispatch
          WHERE approvalId=?1 AND executorEpoch=?2 AND phase='reserved' AND jobId=?3 AND remoteRunId=?4 AND deadlineAt>?5",
          params![self.binding.approval_id,self.executor_epoch,job,run,now],|r|r.get(0)).map_err(|e|e.to_string())?;
        if same == 1 {
            Ok(())
        } else {
            self.closed.store(true, Ordering::Release);
            Err("deployment_binding_conflict".into())
        }
    }

    /// Required before every dispatch I/O, including the first write. Runtime
    /// checks its monotonic timeout too; DB deadline/fence stop detached late work.
    pub(crate) fn check_current_for_io(
        &self,
        conn: &Connection,
        connection: &Arc<SshConnection>,
        now: i64,
    ) -> Result<(), String> {
        let result = (|| {
            if !conn.is_autocommit() {
                return Err("dispatch_io_requires_committed_job".into());
            }
            self.validate(conn, connection, now)?;
            let (job, run): (String, String) = conn
                .query_row(
                    "SELECT jobId,remoteRunId FROM server_deployment_approval_dispatch
              WHERE approvalId=?1 AND executorEpoch=?2 AND phase='reserved'",
                    params![self.binding.approval_id, self.executor_epoch],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| "deployment_job_not_committed".to_string())?;
            require_job(conn, &self.binding, &job, &run)
        })();
        if result.is_err() {
            // This ticket stays closed even if a caller rolls back a transaction
            // or later restores permission/connection. The router also closes DB.
            self.closed.store(true, Ordering::Release);
            if conn.is_autocommit() {
                close_unknown(conn, &self.binding.approval_id, &self.executor_epoch, now)?;
            }
        }
        result
    }
}

fn require_connection(connection: &Arc<SshConnection>, target: &Value) -> Result<(), String> {
    connection.require_identity(
        target["username"].as_str().ok_or("missing username")?,
        target["host"].as_str().ok_or("missing host")?,
        target["port"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or("missing port")?,
        target["fingerprint"]
            .as_str()
            .ok_or("missing fingerprint")?,
        target["trustRevision"]
            .as_str()
            .ok_or("missing trust revision")?,
    )
}
fn valid_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn required<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("deployment_missing_{key}"))
}
pub(super) fn is_software(operation: Option<&Value>) -> bool {
    operation.is_some_and(|v| v["manifest"]["spec"]["kind"] == "software-deployment")
}
pub(super) fn require_write_scope(conn: &Connection, id: &str) -> Result<(), String> {
    validate_request_scope(conn, id)?;
    // Same persisted readonly/plan write restrictions as the platform policy. Limited still needs
    // the explicit GUI decision; full never bypasses this approval/CAS.
    let (project,session,host):(String,String,String)=conn.query_row(
      "SELECT a.projectId,a.sessionId,a.hostId FROM tool_approval a JOIN session s ON s.id=a.sessionId
       WHERE a.id=?1 AND a.projectId IS NOT NULL AND s.projectId=a.projectId AND (s.serverId IS NULL OR s.serverId=a.hostId)",
      [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"deployment_scope_denied".to_string())?;
    require_software_scope(conn, &project, &session, &host)
}
pub(super) fn require_software_scope(
    conn: &Connection,
    project: &str,
    session: &str,
    host: &str,
) -> Result<(), String> {
    let (p,h,mode,role):(Option<String>,Option<String>,Option<String>,Option<String>)=conn.query_row(
        "SELECT s.projectId,s.serverId,s.permissionMode,s.sessionRole FROM session s JOIN project p ON p.id=s.projectId WHERE s.id=?1",
        [session],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(|e|e.to_string())?
        .ok_or("deployment_scope_denied")?;
    if project.is_empty()
        || session.is_empty()
        || host.is_empty()
        || p.as_deref() != Some(project)
        || h.as_deref().is_some_and(|h| h != host)
        || role.as_deref() != Some("ordinary")
    {
        return Err("deployment_scope_denied".into());
    }
    // CR-130：平台会话存储 platform:<mode>，与普通档位同源归一；readonly/未知仍 fail closed。
    let normalized_mode = match mode.as_deref() {
        Some("platform:full") => Some("full"),
        Some("platform:limited") => Some("limited"),
        Some("platform:readonly") => Some("readonly"),
        mode => mode,
    };
    if !matches!(
        normalized_mode,
        Some("default" | "agent" | "auto" | "full" | "limited")
    ) {
        return Err("deployment_permission_denied".into());
    }
    require_software_tools(conn)
}
pub(super) fn require_software_tools(conn: &Connection) -> Result<(), String> {
    for tool in [
        "workbench.server_operation_status",
        "workbench.server_prepare_deploy",
        "workbench.server_prepare_software_deployment",
        "workbench.server_request_deployment_approval",
    ] {
        // Absent override uses the registry's enabled default. Schema/read errors
        // fail closed rather than tool_enabled's legacy error-to-true fallback.
        let enabled: Option<i64> = conn
            .query_row(
                "SELECT enabled FROM capability WHERE kind='tool' AND name=?1",
                [tool],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if enabled.is_some_and(|n| n != 1) {
            return Err(format!("deployment_tool_disabled:{tool}"));
        }
    }
    Ok(())
}
fn validate_manifest(
    conn: &Connection,
    b: &ApprovedDeploymentBinding,
    frozen: &FrozenRequest,
) -> Result<(), String> {
    let (text,hash,project,host):(String,String,String,String)=conn.query_row(
      "SELECT manifestJson,manifestHash,projectId,hostId FROM server_managed_plan WHERE id=?1",
      [&b.plan_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|_|"deployment_plan_missing".to_string())?;
    if text.len() > 512 * 1024
        || hash != b.manifest_hash
        || sha256(text.as_bytes()) != hash
        || project != b.project_id
        || host != b.host_id
    {
        return Err("deployment_manifest_mismatch".into());
    }
    let manifest: Value = serde_json::from_str(&text).map_err(|_| "deployment_manifest_invalid")?;
    let operation = frozen
        .operation
        .as_ref()
        .ok_or("deployment_operation_missing")?;
    if !is_software(Some(operation))
        || operation["manifest"] != manifest
        || operation["planId"] != b.plan_id
        || operation["manifestHash"] != b.manifest_hash
        || manifest["planRevision"].as_i64() != Some(b.plan_revision)
        || manifest["projectId"] != b.project_id
        || manifest["sessionId"] != b.session_id
        || manifest["hostId"] != b.host_id
    {
        return Err("deployment_frozen_binding_mismatch".into());
    }
    validate_target(&manifest, &frozen.target, &b.target_hash)?;
    let stored: String = conn
        .query_row(
            "SELECT operationJson FROM tool_approval WHERE id=?1",
            [&b.approval_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if serde_json::from_str::<Value>(&stored).map_err(|_| "invalid operation")? != *operation {
        return Err("deployment_operation_changed".into());
    }
    Ok(())
}
// Only credentialRevision is private in FEAT016's frozen safe target. Keep the
// entire remaining object (including operationEpoch) exact, and hash FULL target.
fn validate_target(manifest: &Value, full_target: &Value, target_hash: &str) -> Result<(), String> {
    let mut safe = full_target.clone();
    safe.as_object_mut()
        .ok_or("deployment_target_shape")?
        .remove("credentialRevision");
    let complete_hash = canonical_hash(full_target);
    if manifest["target"] != safe
        || manifest["targetHash"].as_str() != Some(complete_hash.as_str())
        || target_hash != complete_hash
    {
        return Err("deployment_frozen_target_mismatch".into());
    }
    Ok(())
}
fn require_job(
    conn: &Connection,
    b: &ApprovedDeploymentBinding,
    job: &str,
    run: &str,
) -> Result<(), String> {
    if job.is_empty() || run.is_empty() || job.len() > 128 || run.len() > 128 {
        return Err("deployment_job_identity_invalid".into());
    }
    // Exact FEAT016 DB contract; this deliberately fails until its real job table exists.
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM server_deployment_job WHERE job_id=?1 AND remote_run_id=?2
      AND approval_id=?3 AND plan_id=?4 AND project_id=?5 AND session_id=?6 AND host_id=?7
      AND target_hash=?8 AND manifest_hash=?9",
            params![
                job,
                run,
                b.approval_id,
                b.plan_id,
                b.project_id,
                b.session_id,
                b.host_id,
                b.target_hash,
                b.manifest_hash
            ],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if count != 1 {
        Err("deployment_job_binding_mismatch".into())
    } else {
        Ok(())
    }
}

/// Only the parent approvals module calls this after its successful GUI claim
/// and connection recheck. It is not an IPC/tool endpoint or public constructor.
pub(super) fn issue(
    conn: &Connection,
    id: &str,
    epoch: &str,
    frozen: FrozenRequest,
    connection: Arc<SshConnection>,
    now: i64,
) -> Result<DeploymentDispatchTicket, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    recheck_claim_conn_at(&tx, id, epoch, &frozen.target_hash, now)?;
    require_write_scope(&tx, id)?;
    require_connection(&connection, &frozen.target)?;
    let operation = frozen
        .operation
        .as_ref()
        .filter(|v| is_software(Some(v)))
        .ok_or("not software deployment")?;
    let (project,session,claim_deadline):(String,String,i64)=tx.query_row(
      "SELECT projectId,sessionId,deadlineAt FROM tool_approval WHERE id=?1 AND executorEpoch=?2 AND status='executing' AND decision='approved' AND dispatchedAt IS NULL",
      params![id,epoch],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"deployment_claim_unavailable".to_string())?;
    let hash = required(operation, "manifestHash")?;
    if !valid_hash(hash) {
        return Err("deployment_hash_invalid".into());
    }
    let revision = operation["manifest"]["planRevision"]
        .as_i64()
        .filter(|n| *n >= 1)
        .ok_or("deployment_revision_invalid")?;
    let binding = ApprovedDeploymentBinding {
        approval_id: id.into(),
        project_id: project,
        session_id: session,
        host_id: frozen.host_id.clone(),
        plan_id: required(operation, "planId")?.into(),
        manifest_hash: hash.into(),
        target_hash: frozen.target_hash.clone(),
        plan_revision: revision,
        deadline_ms: claim_deadline.min(now.checked_add(DISPATCH_MS).ok_or("deadline overflow")?),
    };
    validate_manifest(&tx, &binding, &frozen)?;
    tx.execute("INSERT INTO server_deployment_approval_dispatch(approvalId,planId,projectId,sessionId,hostId,manifestHash,targetHash,planRevision,executorEpoch,phase,issuedAt,deadlineAt)
      VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'claimed',?10,?11)",params![id,binding.plan_id,binding.project_id,binding.session_id,
        binding.host_id,binding.manifest_hash,binding.target_hash,revision,epoch,now,binding.deadline_ms]).map_err(|_|"deployment_already_issued".to_string())?;
    if tx.execute("UPDATE tool_approval SET dispatchedAt=?3 WHERE id=?1 AND executorEpoch=?2 AND status='executing' AND decision='approved' AND dispatchedAt IS NULL",
      params![id,epoch,now]).map_err(|e|e.to_string())?!=1 {return Err("deployment_dispatch_cas_lost".into());}
    tx.commit().map_err(|e| e.to_string())?;
    Ok(DeploymentDispatchTicket {
        binding,
        executor_epoch: epoch.into(),
        frozen,
        original_connection: connection,
        closed: AtomicBool::new(false),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    plan_id: String,
    job_id: String,
    remote_run_id: String,
    manifest_hash: String,
    status: String,
    completed: bool,
    deployment_status: String,
    ack_verified: bool,
}
fn decode_receipt(value: &Value) -> Result<Receipt, String> {
    if value.to_string().len() > 16384 {
        return Err("deployment_receipt_limit".into());
    }
    let r: Receipt =
        serde_json::from_value(value.clone()).map_err(|_| "deployment_receipt_invalid")?;
    if r.completed
        || !valid_hash(&r.manifest_hash)
        || !matches!(
            (
                r.status.as_str(),
                r.deployment_status.as_str(),
                r.ack_verified
            ),
            ("dispatched", "starting", true) | ("unknown", "unknown", false)
        )
    {
        return Err("deployment_receipt_invalid".into());
    }
    Ok(r)
}

/// Receipts cannot mint a job association. The authoritative association must
/// already exist in both ledgers before the first dispatch I/O.
pub(super) fn settle(
    conn: &Connection,
    id: &str,
    epoch: &str,
    value: &Value,
    now: i64,
) -> Result<(), String> {
    let r = decode_receipt(value)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let matched:i64=tx.query_row("SELECT count(*) FROM server_deployment_approval_dispatch d JOIN tool_approval a ON a.id=d.approvalId
      JOIN server_deployment_job j ON j.approval_id=d.approvalId AND j.plan_id=d.planId AND j.job_id=d.jobId AND j.remote_run_id=d.remoteRunId
       AND j.project_id=d.projectId AND j.session_id=d.sessionId AND j.host_id=d.hostId AND j.target_hash=d.targetHash AND j.manifest_hash=d.manifestHash
      WHERE d.approvalId=?1 AND d.executorEpoch=?2 AND d.phase='reserved' AND d.deadlineAt>?3 AND d.planId=?4
       AND d.manifestHash=?5 AND d.jobId=?6 AND d.remoteRunId=?7 AND a.status='executing' AND a.decision='approved' AND a.executorEpoch=d.executorEpoch",
      params![id,epoch,now,r.plan_id,r.manifest_hash,r.job_id,r.remote_run_id],|row|row.get(0)).map_err(|e|e.to_string())?;
    if matched != 1 {
        return Err("deployment_receipt_conflict_or_late".into());
    }
    tx.execute("UPDATE server_deployment_approval_dispatch SET phase=?3,receiptJson=?4,handoffCompletedAt=?5,revision=revision+1
      WHERE approvalId=?1 AND executorEpoch=?2 AND phase='reserved'",params![id,epoch,r.status,value.to_string(),now]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE tool_approval SET status=?3,completedAt=?4,note=?5 WHERE id=?1 AND executorEpoch=?2 AND status='executing'",
      params![id,epoch,r.status,now,json!({"state":r.status,"completed":false,"replayAllowed":false,
        "message":"审批派发与部署结果分开记录，请查看原部署任务"}).to_string()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

/// Timeout/error closes this fence. No errors or untrusted receipt text are
/// copied into the UI, and no assumption about remote non-execution is made.
pub(super) fn close_unknown(
    conn: &Connection,
    id: &str,
    epoch: &str,
    now: i64,
) -> Result<(), String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE server_deployment_approval_dispatch SET phase='unknown',handoffCompletedAt=?3,revision=revision+1
      WHERE approvalId=?1 AND executorEpoch=?2 AND phase IN ('claimed','reserved')",params![id,epoch,now]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE tool_approval SET status='unknown',completedAt=?3,note=?4 WHERE id=?1 AND executorEpoch=?2 AND status='executing'",
      params![id,epoch,now,json!({"state":"unknown","completed":false,"executed":Value::Null,"replayAllowed":false,
        "message":"派发结果未确认，远端可能继续；只能查询原任务，禁止重放"}).to_string()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
pub(super) fn recover_expired(conn: &Connection, now: i64) -> Result<(), String> {
    // Called on the parent's connection/transaction; do not nest a transaction.
    conn.execute("UPDATE server_deployment_approval_dispatch AS d SET phase='unknown',handoffCompletedAt=?1,revision=revision+1
      WHERE d.phase IN ('claimed','reserved') AND (d.deadlineAt<=?1 OR NOT EXISTS(SELECT 1 FROM tool_approval a
        WHERE a.id=d.approvalId AND a.status='executing' AND a.executorEpoch=d.executorEpoch))",[now]).map_err(|e|e.to_string())?;
    conn.execute("UPDATE tool_approval SET status='unknown',completedAt=?1,note=?2 WHERE status='executing' AND id IN
      (SELECT approvalId FROM server_deployment_approval_dispatch WHERE phase='unknown')",params![now,
        json!({"state":"unknown","completed":false,"replayAllowed":false,"message":"派发中断或超时，只能查询原任务；禁止重放"}).to_string()]).map_err(|e|e.to_string())?;
    Ok(())
}
pub(super) fn view(conn: &Connection, id: &str) -> Result<Option<Value>, String> {
    let row:Option<(String,Option<String>,Option<String>,String,String,String,String,String,String)>=conn.query_row(
      "SELECT planId,jobId,remoteRunId,manifestHash,phase,hostId,projectId,sessionId,targetHash FROM server_deployment_approval_dispatch WHERE approvalId=?1",
      [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?))).optional().map_err(|e|e.to_string())?;
    let Some((plan, job, run, hash, phase, host, project, session, target_hash)) = row else {
        return Ok(None);
    };
    validate_request_scope(conn, id)?;
    // Export only the ORIGINAL approval's persisted scope. A client cannot pick
    // a different project/session or use a job UUID as read authority.
    let original: Option<(String, String)> = conn
        .query_row(
            "SELECT a.projectId,a.sessionId FROM tool_approval a JOIN session s ON s.id=a.sessionId
       WHERE a.id=?1 AND a.projectId=?2 AND a.sessionId=?3 AND a.hostId=?4 AND a.targetHash=?5
       AND s.projectId=a.projectId AND (s.serverId IS NULL OR s.serverId=a.hostId)",
            params![id, project, session, host, target_hash],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (project, session) = original.ok_or("deployment_scope_unbound")?;
    if project.is_empty() || session.is_empty() {
        return Err("deployment_scope_unbound".into());
    }
    let state: Option<String> = if let (Some(job), Some(run)) = (&job, &run) {
        conn.query_row(
            "SELECT state FROM server_deployment_job WHERE job_id=?1 AND remote_run_id=?2
          AND approval_id=?3 AND plan_id=?4 AND manifest_hash=?5 AND project_id=?6 AND session_id=?7
          AND host_id=?8 AND target_hash=?9",
            params![
                job,
                run,
                id,
                plan,
                hash,
                project,
                session,
                host,
                target_hash
            ],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    } else {
        None
    };
    Ok(Some(
        json!({"requestId":id,"projectId":project,"sessionId":session,"planId":plan,"jobId":job,
      "remoteRunId":run,"manifestHash":hash,"hostId":host,"phase":phase,"jobState":state,"completed":false,"replayAllowed":false}),
    ))
}

#[cfg(test)]
#[path = "server_approval_deployment_tests.rs"]
mod tests;
