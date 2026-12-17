//! FEAT016 host domain proposal. Mount once at commands::servers::deployment.
#[path = "server_deployment_contract.rs"]
pub(crate) mod contract;
#[path = "server_deployment_gui.rs"]
pub(crate) mod gui;
#[path = "server_deployment_health.rs"]
pub(crate) mod health;
#[path = "server_local.rs"]
mod local;
#[path = "server_deployment_release.rs"]
pub(crate) mod release;
#[cfg(test)]
#[path = "server_deployment_release_file.rs"]
mod release_file;
use contract::*;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(test)]
use std::path::Path;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{Duration, Instant},
};
// FEAT017 owns this opaque, non-serde, non-Clone type and its private constructor.
use super::approvals::deployment::DeploymentDispatchTicket as DispatchTicket;
use crate::ssh::{deployment as transport, SshConnection};
type R<T> = Result<T, String>;
fn time() -> i64 {
    crate::models::now_ms()
}
pub(crate) fn migrate(c: &Connection) -> R<()> {
    super::approvals::migrate(c)?;
    super::managed::migrate(c)?;
    let t = rusqlite::Transaction::new_unchecked(c, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    t.execute_batch(include_str!("server_deployment_schema.sql"))
        .map_err(|e| e.to_string())?;
    t.commit().map_err(|e| e.to_string())
}

/// Created only in trusted host code from the bound ToolContext/GUI session;
/// never Deserialize from model-supplied project/approved/trusted fields.
pub(crate) struct BoundDeployment {
    project: String,
    session: String,
    host: String,
    origin: DeploymentOrigin,
}
enum DeploymentOrigin {
    LocalRead,
    Ai,
    Desktop(gui::LeaseFence),
    ApprovedDispatch,
}
impl BoundDeployment {
    pub(crate) fn from_host_binding(project: &str, session: &str, host: &str) -> R<Self> {
        let b = Self {
            project: project.into(),
            session: session.into(),
            host: host.into(),
            origin: DeploymentOrigin::LocalRead,
        };
        let g = crate::db::conn()?;
        b.check(
            g.as_ref().ok_or("db_not_initialized")?,
            false,
            "workbench.server_operation_status",
        )?;
        Ok(b)
    }
    pub(crate) fn from_ai_host_binding(
        ctx: &crate::commands::ai_tools::ToolContext,
        host: &str,
    ) -> R<Self> {
        if ctx.execution_feature_id.is_some() {
            return Err("deployment_scope_denied".into());
        }
        let mut bound = Self::from_host_binding(
            ctx.project_id
                .as_deref()
                .ok_or("deployment_project_missing")?,
            ctx.session_id
                .as_deref()
                .ok_or("deployment_session_missing")?,
            host,
        )?;
        bound.origin = DeploymentOrigin::Ai;
        let g = crate::db::conn()?;
        bound.check(
            g.as_ref().ok_or("db_not_initialized")?,
            true,
            "workbench.server_operation_status",
        )?;
        Ok(bound)
    }
    fn gui_lease(&self) -> Option<&gui::LeaseFence> {
        match &self.origin {
            DeploymentOrigin::Desktop(lease) => Some(lease),
            _ => None,
        }
    }
    fn is_ai(&self) -> bool {
        matches!(&self.origin, DeploymentOrigin::Ai)
    }
    fn check(&self, c: &Connection, write: bool, tool: &str) -> R<()> {
        if let Some(lease) = self.gui_lease() {
            gui::check_lease_scope(c, lease, &self.project, &self.session, &self.host)?;
        }
        if write {
            match &self.origin {
                DeploymentOrigin::LocalRead => {
                    return Err("deployment_write_origin_required".into())
                }
                DeploymentOrigin::Ai => require_ai_enabled(c)?,
                // A trusted user lease or an already-approved dispatch is
                // governed by its own existing authority, not the AI switch.
                DeploymentOrigin::Desktop(_) | DeploymentOrigin::ApprovedDispatch => {}
            }
        }
        let row: Option<(Option<String>, Option<String>, Option<String>, String)> = c
            .query_row(
                "SELECT projectId,serverId,permissionMode,sessionRole FROM session WHERE id=?1",
                [&self.session],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((p, h, permission, role)) = row else {
            return Err("permission_denied: session missing".into());
        };
        if p.as_deref() != Some(&self.project)
            || h.as_deref().is_some_and(|h| h != self.host)
            || role != "ordinary"
            || write && matches!(permission.as_deref(), Some("readonly" | "plan"))
        {
            return Err("permission_denied".into());
        }
        if write {
            let feature: Option<String> = c
                .query_row(
                    "SELECT featureId FROM session WHERE id=?1",
                    [&self.session],
                    |r| r.get(0),
                )
                .map_err(|_| "deployment_scope_unavailable")?;
            if feature.is_some() {
                return Err("deployment_scope_denied".into());
            }
        }
        // CR-130：平台会话权限存为 platform:<mode>，与普通会话档位一并纳入白名单。
        if !matches!(
            permission.as_deref(),
            None | Some("default" | "agent" | "auto" | "full" | "limited" | "readonly" | "plan")
                | Some("platform:full" | "platform:limited" | "platform:readonly")
        ) {
            return Err("permission_mode_unsupported".into());
        }
        let exists: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1)",
                [&self.project],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("project_missing".into());
        }
        check_scope_host(c, &self.host)?;
        // Status remains an independent legacy gate for every deployment operation,
        // including write adapters and their per-I/O rechecks.
        if !crate::commands::ai_tools::tool_enabled(c, "workbench.server_operation_status") {
            return Err("tool_disabled".into());
        }
        if !crate::commands::ai_tools::tool_enabled(c, tool) {
            return Err("tool_disabled".into());
        }
        Ok(())
    }
}
fn require_ai_enabled(c: &Connection) -> R<()> {
    let setting: Option<Option<String>> = c
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key='aiTools.enabled'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| "deployment_ai_gate_unavailable")?;
    if !crate::commands::dispatch::ai_tools_enabled_from_setting(setting.flatten()) {
        return Err("tool_disabled".into());
    }
    Ok(())
}
// Saved local host plus its exact explicitly confirmed SSH target; no probe/authentication.
pub(crate) fn check_scope_host(c: &Connection, host_id: &str) -> R<Value> {
    let host = super::ai_host_from(c, host_id).map_err(|_| "host_missing")?;
    let port = u16::try_from(host.port).map_err(|_| "target_port")?;
    let target = crate::ssh::trust::HostKeyTarget::new(&host.host, port, &host.username)?;
    // Read the already migrated trust table directly; ordinary local scope reads
    // and approval restoration must not create schema or load credentials.
    let target_key = serde_json::to_string(&(&target.host, target.port, &target.username))
        .map_err(|_| "target_shape")?;
    let (fingerprint, trust_revision): (String, String) = c
        .query_row(
            "SELECT fingerprint,revision FROM ssh_host_trust WHERE targetKey=?1",
            [target_key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "host_untrusted")?;
    let epoch: i64 = c
        .query_row(
            "SELECT epoch FROM server_operation_epoch WHERE hostId=?1",
            [host_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0);
    Ok(json!([
        host_id,
        target,
        host.auth_type,
        host.name,
        fingerprint,
        trust_revision,
        epoch
    ]))
}
#[derive(Clone)]
pub(crate) struct RunnerRelease {
    bytes: Vec<u8>,
    hash: String,
    architecture: String,
}
static RUNNERS: std::sync::OnceLock<
    std::sync::Mutex<std::collections::BTreeMap<String, RunnerRelease>>,
> = std::sync::OnceLock::new();
fn register_trusted_runner(runner: RunnerRelease) -> R<()> {
    let mut registry = RUNNERS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "runner_registry")?;
    if let Some(existing) = registry.get(&runner.hash) {
        if existing.architecture != runner.architecture || existing.bytes != runner.bytes {
            return Err("runner_registry_conflict".into());
        }
    } else {
        registry.insert(runner.hash.clone(), runner);
    }
    Ok(())
}
fn runner_for(hash: &str) -> R<RunnerRelease> {
    RUNNERS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "runner_registry")?
        .get(hash)
        .cloned()
        .ok_or_else(|| "runner_release_unavailable".into())
}
pub(crate) fn check_prepare_authority(b: &BoundDeployment) -> R<()> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    check_software_prepare(c, b)
}
fn check_software_prepare(c: &Connection, b: &BoundDeployment) -> R<()> {
    // Software deployment has its own switch. The legacy switch remains an
    // additional constraint and still independently owns static-site releases.
    b.check(c, true, "workbench.server_prepare_deploy")?;
    b.check(c, true, "workbench.server_prepare_software_deployment")
}
pub(crate) fn check_software_approval_authority(b: &BoundDeployment) -> R<()> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    check_software_prepare(c, b)?;
    b.check(c, true, "workbench.server_request_deployment_approval")
}
/// Freeze-to-approval bridge for the bound desktop user. FEAT017 owns
/// request deduplication and rechecks this software-only capability in its
/// persistence transaction and in every later approval/dispatch transition.
pub(crate) fn request_bound_approval(b: &BoundDeployment, plan_id: &str) -> R<Value> {
    // This bridge is desktop-only. AI uses FEAT017's ToolContext typed API.
    let lease = b.gui_lease().ok_or("deployment_gui_lease_required")?;
    check_software_approval_authority(b)?;
    let plan = deployment_plan(b, plan_id)?;
    if plan["status"] != "prepared" {
        return Err("plan_already_dispatched".into());
    }
    let hash = plan["manifestHash"].as_str().ok_or("manifest_hash")?;
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    Ok(
        json!({"requestId":super::approvals::request_software_deployment_approval_gui(
        c, &b.host, plan_id, hash, &b.project, &b.session, lease,
    )?}),
    )
}
pub(crate) fn prepare_with_registered_runner(
    b: &BoundDeployment,
    operation: &str,
    s: DeploymentSpecV2,
) -> R<Value> {
    check_prepare_authority(b)?;
    let registry = RUNNERS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "runner_registry")?;
    let matches = registry
        .values()
        .filter(|r| {
            s.target_requirements
                .architectures
                .iter()
                .all(|a| a == &r.architecture)
        })
        .cloned()
        .collect::<Vec<_>>();
    drop(registry);
    if matches.len() != 1 {
        return Err(release::unavailable_reason());
    }
    prepare_software_deployment(b, operation, s, &matches[0])
}
/// Trusted ToolContext adapter. No model scope, credential, target or runner input.
/// The existing freeze path checks both prepare capabilities inside its IMMEDIATE transaction.
pub(crate) fn prepare_software_deployment_for_ai(
    bound: &BoundDeployment,
    operation_id: &str,
    spec: DeploymentSpecV2,
) -> R<Value> {
    prepare_with_registered_runner(bound, operation_id, spec)
}
#[cfg(test)]
impl RunnerRelease {
    /// expected_sha comes from the application's trusted release registry, never IPC.
    pub(crate) fn from_trusted_release(
        path: &Path,
        expected_sha: &str,
        architecture: &str,
    ) -> R<Self> {
        if !hex(expected_sha) || !matches!(architecture, "x86_64" | "aarch64") {
            return Err("runner_release_unavailable".into());
        }
        release_file::check_metadata(path, MAX_PAYLOAD as u64).map_err(String::from)?;
        let parent = local::ScopedParent::open(
            path.parent().ok_or("runner_release_path")?,
            path.file_name()
                .and_then(|n| n.to_str())
                .ok_or("runner_release_path")?,
        )
        .map_err(|_| "runner_release_unsafe_path")?;
        let bytes = parent
            .read(MAX_PAYLOAD)
            .map_err(|_| "runner_release_unsafe_file")?;
        if sha(&bytes) != expected_sha {
            return Err("runner_release_hash_or_format".into());
        }
        release::validate_elf(&bytes, architecture)?;
        Ok(Self {
            bytes,
            hash: expected_sha.into(),
            architecture: architecture.into(),
        })
    }
}
fn nonce() -> R<String> {
    let mut bytes = [0u8; 32];
    #[cfg(windows)]
    {
        #[link(name = "bcrypt")]
        extern "system" {
            fn BCryptGenRandom(
                algorithm: *mut std::ffi::c_void,
                buffer: *mut u8,
                length: u32,
                flags: u32,
            ) -> i32;
        }
        if unsafe { BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), 32, 2) } < 0 {
            return Err("random_unavailable".into());
        }
    }
    #[cfg(not(windows))]
    {
        use std::io::Read;
        std::fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut bytes))
            .map_err(|_| "random_unavailable")?;
    }
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
fn stored(c: &Connection, project: &str, plan: &str) -> R<(FrozenManifest, String, String)> {
    let (text,hash,state):(String,String,String)=c.query_row("SELECT manifestJson,manifestHash,status FROM server_managed_plan WHERE id=?1 AND projectId=?2",params![plan,project],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|_|"plan_not_found")?;
    if sha(text.as_bytes()) != hash {
        return Err("manifest_mismatch".into());
    }
    let m: FrozenManifest = serde_json::from_str(&text).map_err(|_| "manifest_schema")?;
    validate_spec(&m.spec)?;
    if m.project_id != project {
        return Err("scope_mismatch".into());
    }
    Ok((m, hash, state))
}
fn verify_payloads(c: &Connection, plan: &str, m: &FrozenManifest) -> R<Vec<Vec<u8>>> {
    let mut out = vec![];
    let mut total = 0;
    for a in &m.artifacts {
        let bytes:Vec<u8>=c.query_row("SELECT payload FROM server_deployment_artifact WHERE plan_id=?1 AND relative_path=?2",params![plan,a.relative_path],|r|r.get(0)).map_err(|_|"artifact_missing")?;
        total += bytes.len();
        if total > MAX_PAYLOAD || bytes.len() as u64 != a.size_bytes || sha(&bytes) != a.sha256 {
            return Err("artifact_corrupt".into());
        }
        out.push(bytes);
    }
    Ok(out)
}
pub(crate) fn prepare_software_deployment(
    bound: &BoundDeployment,
    operation: &str,
    spec: DeploymentSpecV2,
    runner: &RunnerRelease,
) -> R<Value> {
    check_prepare_authority(bound)?;
    validate_spec(&spec)?;
    if !id(operation)
        || !spec
            .target_requirements
            .architectures
            .iter()
            .all(|a| a == &runner.architecture)
    {
        return Err("operation_or_runner_architecture".into());
    }
    let target = super::approvals::current_target(&bound.host)?;
    let target_hash = super::approvals::current_target_hash(&bound.host)?;
    let root = {
        let g = crate::db::conn()?;
        let c = g.as_ref().ok_or("db_not_initialized")?;
        check_software_prepare(c, bound)?;
        let root: String = c
            .query_row(
                "SELECT rootUri FROM project WHERE id=?1",
                [&bound.project],
                |r| r.get(0),
            )
            .map_err(|_| "project_root")?;
        PathBuf::from(root)
    };
    let mut artifacts = vec![];
    let mut payloads = vec![];
    let mut total = 0;
    for a in &spec.artifacts {
        let parent = local::ScopedParent::open(&root, &a.source_path)?;
        let bytes = parent.read(MAX_PAYLOAD)?;
        total += bytes.len();
        if total > MAX_PAYLOAD {
            return Err("budget_exceeded".into());
        }
        artifacts.push(FrozenArtifact {
            source_path: a.source_path.clone(),
            relative_path: a.relative_path.clone(),
            size_bytes: bytes.len() as u64,
            sha256: sha(&bytes),
            mode: a.mode.clone(),
        });
        payloads.push(bytes);
    }
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    check_software_prepare(c, bound)?;
    migrate(c)?;
    let tx = rusqlite::Transaction::new_unchecked(c, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    check_software_prepare(&tx, bound)?;
    let current_root: String = tx
        .query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [&bound.project],
            |r| r.get(0),
        )
        .map_err(|_| "project_root")?;
    if PathBuf::from(current_root) != root {
        return Err("project_root_changed".into());
    }
    // Preserve the existing createdAt on an idempotent prepare; do not manufacture a
    // fresh timestamp/hash which would turn every retry into a conflicting operation.
    let old: Option<(String, String)> = tx
        .query_row(
            "SELECT id,manifestJson FROM server_managed_plan WHERE projectId=?1 AND operationId=?2",
            params![bound.project, operation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let created = old
        .as_ref()
        .map(|(_, text)| {
            serde_json::from_str::<FrozenManifest>(text)
                .map(|m| m.created_at)
                .map_err(|_| "operation_conflict")
        })
        .transpose()?
        .unwrap_or_else(time);
    let m = FrozenManifest {
        schema_version: 2,
        project_id: bound.project.clone(),
        session_id: bound.session.clone(),
        host_id: bound.host.clone(),
        operation_id: operation.into(),
        plan_revision: 1,
        created_at: created,
        target_hash,
        target,
        runner_hash: runner.hash.clone(),
        spec,
        artifacts,
    };
    require_target_conn(&tx, &m)?;
    let bytes = canonical(&m)?;
    if bytes.len() > MAX_MANIFEST {
        return Err("manifest_size".into());
    }
    let hash = sha(&bytes);
    if let Some((plan, text)) = old {
        if sha(text.as_bytes()) != hash {
            return Err("operation_conflict".into());
        }
        let result = plan_view(&tx, bound, &plan)?;
        check_software_prepare(&tx, bound)?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(result);
    }
    let plan = crate::models::new_id("dplan");
    tx.execute("INSERT INTO server_managed_plan(id,projectId,operationId,hostId,manifestJson,manifestHash,status,createdAt)VALUES(?1,?2,?3,?4,?5,?6,'prepared',?7)",params![plan,bound.project,operation,bound.host,String::from_utf8(bytes).map_err(|_|"manifest_utf8")?,hash,created]).map_err(|e|e.to_string())?;
    for (a, bytes) in m.artifacts.iter().zip(payloads) {
        tx.execute("INSERT INTO server_deployment_artifact(plan_id,relative_path,source_path,sha256,size_bytes,mode,payload)VALUES(?1,?2,?3,?4,?5,?6,?7)",params![plan,a.relative_path,a.source_path,a.sha256,a.size_bytes,a.mode,bytes]).map_err(|e|e.to_string())?;
    }
    let result = plan_view(&tx, bound, &plan)?;
    check_software_prepare(&tx, bound)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
fn plan_view(c: &Connection, b: &BoundDeployment, plan: &str) -> R<Value> {
    let (m, hash, state) = stored(c, &b.project, plan)?;
    if m.session_id != b.session || m.host_id != b.host {
        return Err("permission_denied".into());
    }
    let mut view = serde_json::to_value(m).map_err(|e| e.to_string())?;
    view["target"]
        .as_object_mut()
        .ok_or("target_shape")?
        .remove("credentialRevision");
    Ok(
        json!({"planId":plan,"manifestHash":hash,"planRevision":1,"status":state,"manifest":view,"approvalMarker":format!("nestcraft-software:{plan}:{hash}"),"needsApproval":state=="prepared"}),
    )
}
/// Used only by FEAT017 to freeze its approval operation envelope. No network.
pub(crate) fn approval_snapshot(
    c: &Connection,
    host: &str,
    plan: &str,
    hash: &str,
    frozen_target: &Value,
) -> R<Value> {
    let text:String=c.query_row("SELECT manifestJson FROM server_managed_plan WHERE id=?1 AND hostId=?2 AND manifestHash=?3 AND status='prepared'",params![plan,host,hash],|r|r.get(0)).map_err(|_|"software_plan_unavailable")?;
    if sha(text.as_bytes()) != hash {
        return Err("manifest_mismatch".into());
    }
    let m: FrozenManifest = serde_json::from_str(&text).map_err(|_| "manifest_schema")?;
    validate_spec(&m.spec)?;
    let mut public_target = frozen_target.clone();
    public_target
        .as_object_mut()
        .ok_or("target_shape")?
        .remove("credentialRevision");
    if m.target != public_target || m.target_hash != sha(&canonical(frozen_target)?) {
        return Err("target_changed".into());
    }
    verify_payloads(c, plan, &m)?;
    Ok(json!({"planId":plan,"manifestHash":hash,"planRevision":m.plan_revision,"manifest":m}))
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DeploymentDispatchReceipt {
    pub plan_id: String,
    pub job_id: String,
    pub remote_run_id: String,
    pub manifest_hash: String,
    pub status: String,
    pub completed: bool,
    pub deployment_status: String,
    pub ack_verified: bool,
}
#[derive(Clone)]
struct Job {
    binding: RunBinding,
    revision: u64,
    state: String,
    receipt: Option<RemoteReceipt>,
    root: String,
    cancel: Option<CancelRequest>,
    log_sequence: u64,
}
fn job(c: &Connection, b: &BoundDeployment, plan: &str) -> R<Job> {
    c.query_row("SELECT binding_json,revision,state,receipt_json,canonical_root,cancel_json,remote_log_sequence FROM server_deployment_job WHERE plan_id=?1 AND project_id=?2 AND session_id=?3 AND host_id=?4",params![plan,b.project,b.session,b.host],|r|Ok((r.get::<_,String>(0)?,r.get::<_,u64>(1)?,r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,String>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,u64>(6)?))).map_err(|_|"job_not_found").and_then(|(binding,revision,state,receipt,root,cancel,log_sequence)|Ok(Job{binding:serde_json::from_str(&binding).map_err(|_|"binding_corrupt")?,revision,state,receipt:receipt.map(|s|serde_json::from_str(&s).map_err(|_|"receipt_corrupt")).transpose()?,root,cancel:cancel.map(|s|serde_json::from_str(&s).map_err(|_|"cancel_corrupt")).transpose()?,log_sequence})).map_err(String::from)
}
// Same frozen target fields and credential digest as FEAT017, evaluated on the
// caller's existing connection so the post-observation CAS has no DB-lock gap.
fn require_target_conn(c: &Connection, m: &FrozenManifest) -> R<()> {
    let host = super::ai_host_from(c, &m.host_id)?;
    let auth = super::host_auth_at_dir(&crate::storage_layout::root()?, &host)?;
    let material = match auth {
        super::HostAuth::None => "none".into(),
        super::HostAuth::Password { password } => format!("password\0{password}"),
        super::HostAuth::Key {
            key_path,
            passphrase,
        } => {
            let bytes = std::fs::read(&key_path).map_err(|_| "credential_revision_unavailable")?;
            format!(
                "key\0{key_path}\0{}\0{}",
                passphrase.unwrap_or_default(),
                sha(&bytes)
            )
        }
    };
    let port = u16::try_from(host.port).map_err(|_| "target_port")?;
    let target = crate::ssh::trust::HostKeyTarget::new(&host.host, port, &host.username)?;
    let trust = crate::ssh::trust::required(c, &target)?;
    let epoch: i64 = c
        .query_row(
            "SELECT epoch FROM server_operation_epoch WHERE hostId=?1",
            [&m.host_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(0);
    let mut full = json!({"hostId":m.host_id,"host":target.host,"port":target.port,"username":target.username,"authType":host.auth_type,"name":host.name,"credentialRevision":sha(material.as_bytes()),"fingerprint":trust.fingerprint,"trustRevision":trust.revision,"operationEpoch":epoch});
    if sha(&canonical(&full)?) != m.target_hash {
        return Err("target_changed".into());
    }
    full.as_object_mut()
        .ok_or("target_shape")?
        .remove("credentialRevision");
    if full != m.target {
        return Err("target_changed".into());
    }
    Ok(())
}
fn require_current_target(m: &FrozenManifest) -> R<()> {
    let g = crate::db::conn()?;
    require_target_conn(g.as_ref().ok_or("db_not_initialized")?, m)
}
fn current_connection_or(m: &FrozenManifest, missing: &'static str) -> R<Arc<SshConnection>> {
    let t = &m.target;
    let s = |k: &str| t[k].as_str().ok_or_else(|| format!("target_{k}"));
    let port = t["port"]
        .as_u64()
        .and_then(|p| u16::try_from(p).ok())
        .ok_or("target_port")?;
    crate::ssh::get_connection(
        &m.host_id,
        s("username")?,
        s("host")?,
        port,
        s("fingerprint")?,
        s("trustRevision")?,
    )
    .ok_or_else(|| missing.into())
}
fn current_connection(m: &FrozenManifest) -> R<Arc<SshConnection>> {
    current_connection_or(m, "original_connection_unavailable")
}
fn require_current_connection_or(
    m: &FrozenManifest,
    conn: &Arc<SshConnection>,
    missing: &'static str,
) -> R<()> {
    let current = current_connection_or(m, missing)?;
    if !Arc::ptr_eq(conn, &current) {
        return Err("target_or_original_arc_changed".into());
    }
    Ok(())
}
fn require_current_connection(m: &FrozenManifest, conn: &Arc<SshConnection>) -> R<()> {
    require_current_connection_or(m, conn, "original_connection_unavailable")
}

// Only a checked, committed dispatch can enroll a connection. A weak pin does
// not keep SSH alive; no registry guard crosses network I/O.
type OriginalConnections = BTreeMap<String, (RunBinding, Weak<SshConnection>)>;
static ORIGINAL_CONNECTIONS: OnceLock<Mutex<OriginalConnections>> = OnceLock::new();
fn originals() -> R<std::sync::MutexGuard<'static, OriginalConnections>> {
    ORIGINAL_CONNECTIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "original_connection_registry".into())
}
fn pin_original(b: &RunBinding, conn: &Arc<SshConnection>) -> R<()> {
    let mut pins = originals()?;
    pins.retain(|_, (_, pin)| pin.strong_count() != 0);
    if pins.contains_key(&b.job_id) {
        return Err("original_connection_already_bound".into());
    }
    pins.insert(b.job_id.clone(), (b.clone(), Arc::downgrade(conn)));
    Ok(())
}
fn original_connection(b: &RunBinding) -> R<Arc<SshConnection>> {
    let mut pins = originals()?;
    if pins
        .get(&b.job_id)
        .is_some_and(|(_, pin)| pin.strong_count() == 0)
    {
        pins.remove(&b.job_id);
    }
    pins.get(&b.job_id)
        .filter(|(binding, _)| binding == b)
        .and_then(|(_, pin)| pin.upgrade())
        .ok_or_else(|| "original_connection_unavailable".into())
}
fn require_original_connection(
    m: &FrozenManifest,
    b: &RunBinding,
    conn: &Arc<SshConnection>,
) -> R<()> {
    if !Arc::ptr_eq(conn, &original_connection(b)?) {
        return Err("target_or_original_arc_changed".into());
    }
    require_current_connection(m, conn)
}
pub(crate) fn dispatch_frozen_deployment(
    ticket: DispatchTicket,
    original: Arc<SshConnection>,
) -> R<DeploymentDispatchReceipt> {
    let started = Instant::now();
    let bound = BoundDeployment {
        project: ticket.binding().project_id().into(),
        session: ticket.binding().session_id().into(),
        host: ticket.binding().host_id().into(),
        origin: DeploymentOrigin::ApprovedDispatch,
    };
    let (m, b, payloads, deadline) = {
        let g = crate::db::conn()?;
        let c = g.as_ref().ok_or("db_not_initialized")?;
        check_software_prepare(c, &bound)?;
        migrate(c)?;
        let (m, hash, state) = stored(c, &bound.project, ticket.binding().plan_id())?;
        if state != "prepared"
            || m.session_id != ticket.binding().session_id()
            || m.host_id != ticket.binding().host_id()
            || hash != ticket.binding().manifest_hash()
            || m.plan_revision
                != u64::try_from(ticket.binding().plan_revision()).map_err(|_| "plan_revision")?
            || m.target_hash != ticket.binding().target_hash()
        {
            return Err("dispatch_binding_conflict".into());
        }
        let _runner = runner_for(&m.runner_hash)?;
        require_current_connection(&m, &original)?;
        let payloads = verify_payloads(c, ticket.binding().plan_id(), &m)?;
        let tx = rusqlite::Transaction::new_unchecked(c, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        check_software_prepare(&tx, &bound)?;
        let b = RunBinding {
            schema_version: 1,
            job_id: crate::models::new_id("djob"),
            plan_id: ticket.binding().plan_id().into(),
            remote_run_id: crate::models::new_id("drun"),
            release_id: m.spec.release_id.clone(),
            manifest_hash: hash,
            target_hash: m.target_hash.clone(),
            instance_nonce: nonce()?,
            runner_hash: m.runner_hash.clone(),
        };
        tx.execute("INSERT INTO server_deployment_job(job_id,plan_id,approval_id,project_id,session_id,host_id,target_hash,manifest_hash,runner_hash,remote_run_id,instance_nonce,canonical_root,binding_json,state,observation,revision,started_at)VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'starting','lost',1,?14)",params![b.job_id,b.plan_id,ticket.binding().approval_request_id(),bound.project,bound.session,bound.host,b.target_hash,b.manifest_hash,b.runner_hash,b.remote_run_id,b.instance_nonce,m.spec.remote_root,String::from_utf8(canonical(&b)?).map_err(|_|"utf8")?,time()]).map_err(|e|format!("job_reservation: {e}"))?;
        tx.execute("INSERT INTO server_deployment_lock(target_hash,canonical_root,job_id,revision,acquired_at)VALUES(?1,?2,?3,1,?4)",params![b.target_hash,m.spec.remote_root,b.job_id,time()]).map_err(|_|"local_root_lock_busy")?;
        if tx.execute("UPDATE server_managed_plan SET status='dispatched' WHERE id=?1 AND status='prepared'",[&b.plan_id]).map_err(|e|e.to_string())?!=1{return Err("plan_cas".into());}
        ticket.bind_job_in_transaction(&tx, &b.job_id, &b.remote_run_id, time())?;
        let remaining = ticket
            .binding()
            .dispatch_deadline_ms()
            .saturating_sub(time())
            .clamp(0, 20_000) as u64;
        tx.commit().map_err(|e| e.to_string())?;
        // The ticket can only validate the supplied Arc after the job commits.
        // Never enroll a candidate Arc merely because it matches the target.
        if ticket.check_current_for_io(c, &original, time()).is_ok()
            && require_current_connection(&m, &original).is_ok()
        {
            pin_original(&b, &original)?;
        }
        (m, b, payloads, remaining)
    };
    // No DB guard or transaction crosses network I/O. Even a timeout while creating
    // a remote directory retains this exact job/run and forbids a second dispatch.
    let budget = Duration::from_millis(deadline).saturating_sub(started.elapsed());
    let runner = runner_for(&m.runner_hash)?;
    let ack = if budget.is_zero() {
        false
    } else {
        super::ai_ssh_runtime()?.block_on(async {
            tokio::time::timeout(budget, async {
                require_original_connection(&m, &b, &original)?;
                require_current_target(&m)?;
                {
                    let g = crate::db::conn()?;
                    let c = g.as_ref().ok_or("db_not_initialized")?;
                    check_software_prepare(c, &bound)?;
                }
                let guard = || -> R<()> {
                    let g = crate::db::conn()?;
                    let c = g.as_ref().ok_or("db_not_initialized")?;
                    ticket.check_current_for_io(c, &original, time())?;
                    check_software_prepare(c, &bound)?;
                    require_original_connection(&m, &b, &original)
                };
                transport::dispatch(&original, &m, &b, &runner.bytes, &payloads, &guard).await
            })
            .await
            .ok()
            .and_then(Result::ok)
            .is_some()
        })
    };
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    c.execute("UPDATE server_deployment_job SET state=?2,observation='lost',revision=revision+1,reason_code=?3 WHERE job_id=?1 AND revision=1",params![b.job_id,if ack{"starting"}else{"unknown"},if ack{"ack_verified"}else{"dispatch_unknown"}]).map_err(|e|e.to_string())?;
    // ticket is consumed here. Observers below never request or reconstruct it.
    Ok(DeploymentDispatchReceipt {
        plan_id: b.plan_id,
        job_id: b.job_id,
        remote_run_id: b.remote_run_id,
        manifest_hash: b.manifest_hash,
        status: if ack { "dispatched" } else { "unknown" }.into(),
        completed: false,
        deployment_status: if ack { "starting" } else { "unknown" }.into(),
        ack_verified: ack,
    })
}
pub(crate) fn deployment_status(
    bound: &BoundDeployment,
    plan: &str,
    after: u64,
    limit: u32,
) -> R<Value> {
    let g = crate::db::conn()?;
    status_conn(
        g.as_ref().ok_or("db_not_initialized")?,
        bound,
        plan,
        after,
        limit,
    )
}
// One selector contract with FEAT017 App. All six fields are compared with the
// original approval/dispatch/job, never promoted directly into trusted scope.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DeploymentSelection {
    request_id: String,
    project_id: String,
    session_id: String,
    host_id: String,
    plan_id: String,
    job_id: String,
}
const SELECTION_SQL: &str = "SELECT count(*) FROM server_deployment_job j
 JOIN server_deployment_approval_dispatch d ON d.approvalId=j.approval_id AND d.planId=j.plan_id
  AND d.jobId=j.job_id AND d.remoteRunId=j.remote_run_id AND d.projectId=j.project_id
  AND d.sessionId=j.session_id AND d.hostId=j.host_id AND d.targetHash=j.target_hash AND d.manifestHash=j.manifest_hash
 JOIN tool_approval a ON a.id=d.approvalId AND a.projectId=d.projectId AND a.sessionId=d.sessionId
  AND a.hostId=d.hostId AND a.targetHash=d.targetHash AND a.dispatchedAt IS NOT NULL
 JOIN session s ON s.id=a.sessionId AND s.projectId=a.projectId AND (s.serverId IS NULL OR s.serverId=a.hostId)
 JOIN server_managed_plan p ON p.id=j.plan_id AND p.projectId=j.project_id AND p.hostId=j.host_id AND p.manifestHash=j.manifest_hash
 WHERE a.id=?1 AND j.project_id=?2 AND j.session_id=?3 AND j.host_id=?4 AND j.plan_id=?5 AND j.job_id=?6
  AND json_valid(a.operationJson) AND json_extract(a.operationJson,'$.planId')=j.plan_id
  AND json_extract(a.operationJson,'$.manifestHash')=j.manifest_hash
  AND json_valid(p.manifestJson) AND json_extract(p.manifestJson,'$.sessionId')=j.session_id
  AND json_extract(p.manifestJson,'$.spec.kind')='software-deployment'
  AND json_extract(p.manifestJson,'$.targetHash')=j.target_hash
  AND json_extract(p.manifestJson,'$.planRevision')=d.planRevision";
fn selection_scope(c: &Connection, q: &DeploymentSelection) -> R<BoundDeployment> {
    if [
        &q.request_id,
        &q.project_id,
        &q.session_id,
        &q.host_id,
        &q.plan_id,
        &q.job_id,
    ]
    .iter()
    .any(|s| !id(s))
    {
        return Err("deployment_selection_invalid".into());
    }
    let matched: i64 = c
        .query_row(
            SELECTION_SQL,
            params![
                q.request_id,
                q.project_id,
                q.session_id,
                q.host_id,
                q.plan_id,
                q.job_id
            ],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if matched != 1 {
        return Err("deployment_selection_scope_mismatch".into());
    }
    Ok(BoundDeployment {
        project: q.project_id.clone(),
        session: q.session_id.clone(),
        host: q.host_id.clone(),
        origin: DeploymentOrigin::LocalRead,
    })
}
pub(crate) fn deployment_selection(q: &DeploymentSelection) -> R<Value> {
    // Local-only: no target/credential loading, migration, probe, SSH or reconcile.
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    let bound = selection_scope(c, q)?;
    let (manifest, hash, state) = stored(c, &bound.project, &q.plan_id)?;
    if manifest.session_id != bound.session
        || manifest.host_id != bound.host
        || manifest.target_hash.is_empty()
        || !matches!(state.as_str(), "dispatched" | "terminal")
    {
        return Err("deployment_selection_plan_mismatch".into());
    }
    let page = status_conn(c, &bound, &q.plan_id, 0, 100)?;
    if page["plan"]["manifestHash"] != hash || page["job"]["jobId"] != q.job_id {
        return Err("deployment_selection_job_mismatch".into());
    }
    Ok(
        json!({"scope":{"projectId":bound.project,"sessionId":bound.session,"hostId":bound.host},"page":page}),
    )
}
pub(crate) fn list_deployments(b: &BoundDeployment) -> R<Value> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    b.check(c, false, "workbench.server_operation_status")?;
    let mut q=c.prepare("SELECT id FROM server_managed_plan WHERE projectId=?1 AND hostId=?2 AND json_extract(manifestJson,'$.spec.kind')='software-deployment' AND json_extract(manifestJson,'$.sessionId')=?3 ORDER BY createdAt DESC LIMIT 100").map_err(|e|e.to_string())?;
    let ids = q
        .query_map(params![b.project, b.host, b.session], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut plans = vec![];
    for id in ids {
        let p = plan_view(c, b, &id)?;
        plans.push(json!({"planId":id,"name":p["manifest"]["spec"]["name"],"releaseId":p["manifest"]["spec"]["releaseId"],"status":job(c,b,&id).map(|j|j.state).unwrap_or_else(|_|p["status"].as_str().unwrap_or("unknown").into())}));
    }
    Ok(json!({"plans":plans,"limit":100}))
}
pub(crate) fn deployment_plan(b: &BoundDeployment, plan: &str) -> R<Value> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    b.check(c, false, "workbench.server_operation_status")?;
    plan_view(c, b, plan)
}
fn status_conn(
    c: &Connection,
    b: &BoundDeployment,
    plan: &str,
    after: u64,
    limit: u32,
) -> R<Value> {
    b.check(c, false, "workbench.server_operation_status")?;
    if !(1..=100).contains(&limit) {
        return Err("page_limit".into());
    }
    let j = job(c, b, plan)?;
    let mut statement=c.prepare("SELECT sequence,receipt_revision,step_id,phase,state,stream,exit_code,occurred_at,output,output_truncated,receipt_hash,source FROM server_deployment_event WHERE job_id=?1 AND sequence>?2 ORDER BY sequence LIMIT ?3").map_err(|e|e.to_string())?;
    let events=statement.query_map(params![j.binding.job_id,after,limit],|r|Ok(json!({"sequence":r.get::<_,u64>(0)?,"receiptRevision":r.get::<_,u64>(1)?,"stepId":r.get::<_,Option<String>>(2)?,"phase":r.get::<_,String>(3)?,"state":r.get::<_,String>(4)?,"stream":r.get::<_,String>(5)?,"exitCode":r.get::<_,Option<i32>>(6)?,"occurredAt":r.get::<_,i64>(7)?,"output":r.get::<_,String>(8)?,"outputTruncated":r.get::<_,bool>(9)?,"receiptHash":r.get::<_,String>(10)?,"source":r.get::<_,String>(11)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    Ok(
        json!({"plan":plan_view(c,b,plan)?,"job":{"planId":plan,"jobId":j.binding.job_id,"remoteRunId":j.binding.remote_run_id,"manifestHash":j.binding.manifest_hash,"revision":j.revision,"state":j.state,"completed":terminal(&j.state),"receipt":j.receipt,"cancelNonce":j.cancel.as_ref().map(|x|&x.nonce)},"events":events,"nextSequence":events.last().and_then(|e|e["sequence"].as_u64()),"truncatedBeforeSequence":c.query_row("SELECT truncated_before_sequence FROM server_deployment_job WHERE job_id=?1",[&j.binding.job_id],|r|r.get::<_,Option<u64>>(0)).map_err(|e|e.to_string())?}),
    )
}
#[derive(Clone, Copy)]
enum ReconcileConnection {
    OriginalDispatch,
    ExplicitDesktopRead,
    ExplicitAiReadonly,
}
impl ReconcileConnection {
    fn open(self, m: &FrozenManifest, j: &Job) -> R<Arc<SshConnection>> {
        let conn = match self {
            Self::OriginalDispatch => original_connection(&j.binding)?,
            Self::ExplicitDesktopRead => current_connection(m)?,
            Self::ExplicitAiReadonly => {
                current_connection_or(m, "reconcile_connection_unavailable")?
            }
        };
        self.check(m, j, &conn)?;
        Ok(conn)
    }
    fn check(self, m: &FrozenManifest, j: &Job, conn: &Arc<SshConnection>) -> R<()> {
        match self {
            Self::OriginalDispatch => require_original_connection(m, &j.binding, conn),
            Self::ExplicitDesktopRead => require_current_connection(m, conn),
            Self::ExplicitAiReadonly => {
                require_current_connection_or(m, conn, "reconcile_connection_unavailable")
            }
        }
    }
}
const RECONCILE_TOOL: &str = "workbench.server_reconcile_deployment";
const CANCEL_TOOL: &str = "workbench.server_cancel_deployment";

fn reconcile_deployment(
    bound: &BoundDeployment,
    plan: &str,
    expected: u64,
    mode: ReconcileConnection,
) -> R<Value> {
    let (m, j) = verify_original_operation(bound, plan, expected, RECONCILE_TOOL, false)?;
    let connection = mode.open(&m, &j)?;
    let host = super::ai_host(&bound.host)?;
    let known_secrets = match super::host_auth_at_dir(&crate::storage_layout::root()?, &host)? {
        super::HostAuth::Password { password } => vec![password],
        super::HostAuth::Key { passphrase, .. } => passphrase.into_iter().collect(),
        super::HostAuth::None => vec![],
    };
    let fence = |c: &Connection| -> R<()> {
        let (_, current) = verify_original_in(c, bound, plan, expected, RECONCILE_TOOL, false)?;
        if current.binding != j.binding {
            return Err("job_plan_binding_conflict".into());
        }
        mode.check(&m, &j, &connection)
    };
    let response = super::ai_ssh_runtime()?.block_on(async {
        tokio::time::timeout(
            Duration::from_secs(15),
            transport::read_original(&connection, &j.root, &j.binding, j.log_sequence, &|| {
                let g = crate::db::conn()?;
                fence(g.as_ref().ok_or("db_not_initialized")?)
            }),
        )
        .await
        .map_err(|_| "observation_timeout".to_string())?
    });
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    let tx = rusqlite::Transaction::new_unchecked(c, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    fence(&tx)?;
    match response.and_then(|r| {
        let receipt = validate_receipt(&r.receipt, &j.binding, j.receipt.as_ref())?;
        validate_manifest_health(&receipt, &m)?;
        if receipt.cancel_ack.is_some() && j.cancel.is_none()
            || receipt
                .cancel_ack
                .as_ref()
                .zip(j.cancel.as_ref())
                .is_some_and(|(a, q)| a != &q.nonce)
        {
            return Err("cancel_ack_conflict".into());
        }
        if !terminal(&receipt.state) && !r.runner_alive {
            return Err("runner_liveness_unverified".into());
        }
        Ok((r, receipt))
    }) {
        Ok((observed, r)) => {
            if let Some(cancel) = &j.cancel {
                if r.cancel_ack.as_ref().is_some_and(|n| n != &cancel.nonce) {
                    return Err("cancel_ack_conflict".into());
                }
            }
            let hash = sha(&observed.receipt);
            let mut seq: u64 = tx
                .query_row(
                    "SELECT coalesce(max(sequence),0) FROM server_deployment_event WHERE job_id=?1",
                    [&j.binding.job_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if j.receipt.as_ref().map_or(true, |p| p.revision < r.revision) {
                seq += 1;
                tx.execute("INSERT INTO server_deployment_event(job_id,sequence,receipt_revision,step_id,phase,state,stream,occurred_at,output,output_truncated,receipt_hash,source)VALUES(?1,?2,?3,?4,?5,?6,'system',?7,?8,0,?9,'remote')",params![j.binding.job_id,seq,r.revision,r.step_id,r.phase,r.state,r.occurred_at_ms,format!("阶段回执：{}",r.state),hash]).map_err(|e|e.to_string())?;
            }
            let mut remote_seq = j.log_sequence;
            for log in observed.logs {
                if log.sequence <= remote_seq {
                    continue;
                }
                seq += 1;
                let (text, masked_truncated) = redact_frame(&log.output, &known_secrets);
                tx.execute("INSERT INTO server_deployment_event(job_id,sequence,receipt_revision,step_id,phase,state,stream,occurred_at,output,output_truncated,receipt_hash,source)VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'remote')",params![j.binding.job_id,seq,r.revision,r.step_id,r.phase,r.state,log.stream,log.occurred_at_ms,text,log.output_truncated||masked_truncated,hash]).map_err(|e|e.to_string())?;
                remote_seq = log.sequence;
            }
            tx.execute("UPDATE server_deployment_job SET state=?2,observation=?3,revision=revision+1,remote_receipt_revision=?4,receipt_json=?5,receipt_hash=?6,observed_at=?7,completed_at=?8,remote_log_sequence=?9 WHERE job_id=?1 AND revision=?10",params![j.binding.job_id,r.state,if terminal(&r.state){"terminal"}else{"live"},r.revision,String::from_utf8(canonical(&r)?).map_err(|_|"utf8")?,hash,time(),if terminal(&r.state){Some(time())}else{None},remote_seq,j.revision]).map_err(|e|e.to_string())?;
            if terminal(&r.state) && r.lock_released {
                tx.execute("DELETE FROM server_deployment_lock WHERE job_id=?1 AND target_hash=?2 AND canonical_root=?3",params![j.binding.job_id,j.binding.target_hash,j.root]).map_err(|e|e.to_string())?;
                tx.execute("UPDATE server_managed_plan SET status='terminal' WHERE id=?1 AND status='dispatched'",[plan]).map_err(|e|e.to_string())?;
            }
            // Enforce the local 4MiB ring in bytes, retaining global sequence numbers.
            let mut bytes:i64=tx.query_row("SELECT coalesce(sum(length(CAST(output AS BLOB))),0) FROM server_deployment_event WHERE job_id=?1",[&j.binding.job_id],|r|r.get(0)).map_err(|e|e.to_string())?;
            while bytes > MAX_OUTPUT as i64 {
                let(old,size):(u64,i64)=tx.query_row("SELECT sequence,length(CAST(output AS BLOB)) FROM server_deployment_event WHERE job_id=?1 ORDER BY sequence LIMIT 1",[&j.binding.job_id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;
                tx.execute(
                    "DELETE FROM server_deployment_event WHERE job_id=?1 AND sequence=?2",
                    params![j.binding.job_id, old],
                )
                .map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE server_deployment_job SET truncated_before_sequence=?2 WHERE job_id=?1",
                    params![j.binding.job_id, old + 1],
                )
                .map_err(|e| e.to_string())?;
                bytes -= size;
            }
        }
        Err(reason) => {
            if !terminal(&j.state) {
                tx.execute("UPDATE server_deployment_job SET state='unknown',observation='lost',revision=revision+1,reason_code=?2 WHERE job_id=?1 AND revision=?3",params![j.binding.job_id,reason,j.revision]).map_err(|e|e.to_string())?;
            }
        }
    }
    // The CAS advances the revision; still check scope and the original Arc
    // but don't compare the newly written row with the old revision here.
    bound.check(&tx, true, RECONCILE_TOOL)?;
    require_target_conn(&tx, &m)?;
    mode.check(&m, &j, &connection)?;
    let result = status_conn(&tx, bound, plan, 0, 100)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}
fn cancel_deployment(bound: &BoundDeployment, plan: &str, expected: u64) -> R<Value> {
    let (m, j) = verify_original_operation(bound, plan, expected, CANCEL_TOOL, true)?;
    let connection = original_connection(&j.binding)?;
    require_original_connection(&m, &j.binding, &connection)?;
    let fence = |c: &Connection| -> R<()> {
        bound.check(c, true, CANCEL_TOOL)?;
        require_target_conn(c, &m)?;
        require_original_connection(&m, &j.binding, &connection)
    };
    let q = match &j.cancel {
        Some(q) => q.clone(),
        None => CancelRequest {
            schema_version: 1,
            binding: j.binding.clone(),
            nonce: nonce()?,
            request_revision: j.revision,
        },
    };
    let committed_revision = expected.checked_add(1).ok_or("revision_conflict")?;
    {
        let g = crate::db::conn()?;
        let c = g.as_ref().ok_or("db_not_initialized")?;
        let tx = rusqlite::Transaction::new_unchecked(c, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        fence(&tx)?;
        let (_, current) = verify_original_in(&tx, bound, plan, expected, CANCEL_TOOL, true)?;
        if current.binding != j.binding
            || current.cancel.as_ref().map(|q| &q.nonce) != j.cancel.as_ref().map(|q| &q.nonce)
        {
            return Err("job_plan_binding_conflict".into());
        }
        if tx.execute("UPDATE server_deployment_job SET cancel_json=?2,cancel_nonce=?3,state='cancelling',revision=revision+1 WHERE job_id=?1 AND revision=?4 AND state NOT IN ('succeeded','failed','failed-restored','failed-partial','recovery-failed','cancelled')",params![j.binding.job_id,String::from_utf8(canonical(&q)?).map_err(|_|"utf8")?,q.nonce,j.revision]).map_err(|e|e.to_string())?!=1{return Err("revision_conflict".into());}
        fence(&tx)?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    // Request persisted before remote write. Failed/ambiguous write is reconciled by
    // the same nonce; never report cancelled until the original runner ack is read.
    let sent = super::ai_ssh_runtime().is_ok_and(|runtime| {
        runtime.block_on(async {
            matches!(
                tokio::time::timeout(
                    Duration::from_secs(10),
                    transport::request_cancel(&connection, &j.root, &q, &|| {
                        let g = crate::db::conn()?;
                        let c = g.as_ref().ok_or("db_not_initialized")?;
                        let (_, current) = verify_original_in(
                            c,
                            bound,
                            plan,
                            committed_revision,
                            CANCEL_TOOL,
                            true,
                        )?;
                        if current.binding != j.binding
                            || current.cancel.as_ref().is_none_or(|pending| {
                                pending.nonce != q.nonce
                                    || pending.request_revision != q.request_revision
                            })
                        {
                            return Err("job_plan_binding_conflict".into());
                        }
                        require_original_connection(&m, &j.binding, &connection)
                    }),
                )
                .await,
                Ok(Ok(()))
            )
        })
    });
    let current = (|| -> R<Value> {
        let g = crate::db::conn()?;
        let c = g.as_ref().ok_or("db_not_initialized")?;
        fence(c)?;
        status_conn(c, bound, plan, 0, 100)
    })();
    let mut result = match current {
        Ok(page) => page,
        // Desktop expects a full page. Existing error path explains that the
        // cancel was recorded and must be checked against the original run.
        Err(error) if bound.gui_lease().is_some() => {
            return Err(format!("OPERATION_UNKNOWN:cancel_committed:{error}"));
        }
        // Return just the identity of the operation this call committed, never
        // newly read logs, manifest, credentials or nonce after losing scope.
        Err(_) => json!({"job": {
            "planId": j.binding.plan_id, "jobId": j.binding.job_id,
            "remoteRunId": j.binding.remote_run_id, "revision": committed_revision,
            "state": "cancelling", "completed": false
        }}),
    };
    if bound.gui_lease().is_none() && result["job"]["state"] == "cancelling" {
        result["status"] = json!("unknown");
        result["outcomeReason"] = json!(if sent {
            "cancel_committed_awaiting_original_run_ack"
        } else {
            "cancel_peer_result_unknown"
        });
    }
    Ok(result)
}
pub(crate) fn recover_after_restart(c: &Connection) -> R<usize> {
    originals()?.clear();
    c.execute("UPDATE server_deployment_job SET observation='lost',state='unknown',revision=revision+1,reason_code='desktop_restart' WHERE state NOT IN ('succeeded','failed','failed-restored','failed-partial','recovery-failed','cancelled')",[]).map_err(|e|e.to_string())
}

// Conservative frame-boundary masking: known secrets split by stdout reads must
// not escape because neither complete frame contains the entire value. Prefix,
// suffix and middle fragments are masked as well; false positives are intentional.
fn redact_frame(raw: &str, secrets: &[String]) -> (String, bool) {
    let clean = |s: &str| {
        s.chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
            .collect::<String>()
    };
    let mut text = clean(raw);
    for secret in secrets.iter().filter(|s| !s.is_empty()) {
        let secret = clean(secret);
        if secret.is_empty() {
            continue;
        }
        if !text.is_empty() && secret.contains(&text) {
            text = "[已遮罩]".into();
            continue;
        }
        text = text.replace(&secret, "[已遮罩]");
        let bounds = secret
            .char_indices()
            .map(|(n, _)| n)
            .chain(std::iter::once(secret.len()))
            .collect::<Vec<_>>();
        let prefix = bounds
            .iter()
            .copied()
            .filter(|n| *n > 0 && text.ends_with(&secret[..*n]))
            .max()
            .unwrap_or(0);
        if prefix > 0 {
            text.truncate(text.len() - prefix);
            text.push_str("[已遮罩]");
        }
        let suffix = bounds
            .iter()
            .copied()
            .filter(|n| *n < secret.len() && text.starts_with(&secret[*n..]))
            .min();
        if let Some(n) = suffix {
            text = format!("[已遮罩]{}", &text[secret.len() - n..]);
        }
    }
    let truncated = text.len() > 8192;
    while text.len() > 8192 {
        text.pop();
    }
    (text, truncated)
}
#[cfg(test)]
mod host_tests {
    use super::*;
    #[test]
    fn split_secret_frames_are_masked() {
        let secrets = vec!["abcdef".into()];
        for frame in ["line abc", "def next", "bc", "abcdef", "cde"] {
            let (x, _) = redact_frame(frame, &secrets);
            assert!(x.contains("[已遮罩]"), "{frame}");
        }
        let (x, _) = redact_frame("<script>ok</script>\0", &[]);
        assert_eq!(x, "<script>ok</script>");
    }
    #[test]
    fn output_limit_uses_utf8_bytes() {
        let (x, truncated) = redact_frame(&"汉".repeat(3000), &[]);
        assert!(truncated);
        assert!(x.len() <= 8192);
        assert!(std::str::from_utf8(x.as_bytes()).is_ok());
    }
}

/// AI/MCP never borrows a replacement connection for an existing run.
pub(crate) fn reconcile_bound_original(
    bound: &BoundDeployment,
    plan: &str,
    expected: u64,
) -> R<Value> {
    reconcile_deployment(bound, plan, expected, ReconcileConnection::OriginalDispatch)
}

/// AI may read-only reconcile the same frozen run after restart through an
/// explicitly registered connection to the same frozen target. It never
/// promotes that connection to the original dispatch, never connects
/// implicitly, and never authorizes cancel, replay or dispatch.
pub(crate) fn reconcile_bound_ai_readonly(
    bound: &BoundDeployment,
    plan: &str,
    expected: u64,
) -> R<Value> {
    if !bound.is_ai() {
        return Err("deployment_scope_denied".into());
    }
    reconcile_deployment(
        bound,
        plan,
        expected,
        ReconcileConnection::ExplicitAiReadonly,
    )
}

/// A current desktop lease may explicitly query the persisted run after a
/// reconnect/restart. This never promotes the read connection to original.
fn reconcile_bound_desktop(bound: &BoundDeployment, plan: &str, expected: u64) -> R<Value> {
    if bound.gui_lease().is_none() {
        return Err("deployment_scope_unbound".into());
    }
    reconcile_deployment(
        bound,
        plan,
        expected,
        ReconcileConnection::ExplicitDesktopRead,
    )
}

/// Shared AI and desktop cancellation. Both require the dispatch's exact Arc.
pub(crate) fn cancel_bound_original(
    bound: &BoundDeployment,
    plan: &str,
    expected: u64,
) -> R<Value> {
    cancel_deployment(bound, plan, expected)
}

fn verify_original_operation(
    bound: &BoundDeployment,
    plan: &str,
    expected: u64,
    tool: &str,
    require_nonterminal: bool,
) -> R<(FrozenManifest, Job)> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    verify_original_in(c, bound, plan, expected, tool, require_nonterminal)
}
fn verify_original_in(
    c: &Connection,
    bound: &BoundDeployment,
    plan: &str,
    expected: u64,
    tool: &str,
    require_nonterminal: bool,
) -> R<(FrozenManifest, Job)> {
    bound.check(c, true, tool)?;
    let current = job(c, bound, plan)?;
    if current.revision != expected || require_nonterminal && terminal(&current.state) {
        return Err("revision_or_terminal_conflict".into());
    }
    let (m, hash, state) = stored(c, &bound.project, plan)?;
    let b = &current.binding;
    let matching_row: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM server_deployment_job
          WHERE job_id=?1 AND plan_id=?2 AND remote_run_id=?3 AND instance_nonce=?4
          AND manifest_hash=?5 AND target_hash=?6 AND runner_hash=?7 AND cancel_nonce IS ?8)",
            params![
                b.job_id,
                plan,
                b.remote_run_id,
                b.instance_nonce,
                b.manifest_hash,
                b.target_hash,
                b.runner_hash,
                current.cancel.as_ref().map(|q| &q.nonce)
            ],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if m.project_id != bound.project
        || m.session_id != bound.session
        || m.host_id != bound.host
        || !matches!(state.as_str(), "dispatched" | "terminal")
        || !matching_row
        || b.schema_version != 1
        || !id(&b.job_id)
        || !id(&b.remote_run_id)
        || !hex(&b.instance_nonce)
        || b.plan_id != plan
        || b.manifest_hash != hash
        || b.target_hash != m.target_hash
        || b.runner_hash != m.runner_hash
        || b.release_id != m.spec.release_id
        || current.root != m.spec.remote_root
        || current.receipt.as_ref().is_some_and(|r| &r.binding != b)
        || current
            .cancel
            .as_ref()
            .is_some_and(|q| q.schema_version != 1 || &q.binding != b || !hex(&q.nonce))
    {
        return Err("job_plan_binding_conflict".into());
    }
    require_target_conn(c, &m)?;
    Ok((m, current))
}
pub(crate) fn deployment_context(b: &BoundDeployment) -> R<Value> {
    let g = crate::db::conn()?;
    let c = g.as_ref().ok_or("db_not_initialized")?;
    b.check(c, false, "workbench.server_operation_status")?;
    Ok(json!({"writeAllowed":check_software_prepare(c,b).is_ok()}))
}

#[cfg(test)]
#[path = "server_deployment_adapter_tests.rs"]
mod adapter_safety_tests;
