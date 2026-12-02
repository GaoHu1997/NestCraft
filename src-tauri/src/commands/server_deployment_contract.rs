//! FEAT016 frozen software deployment v2. Shared by host and Linux runner.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) const MAX_MANIFEST: usize = 512 * 1024;
pub(crate) const MAX_PAYLOAD: usize = 32 * 1024 * 1024;
pub(crate) const MAX_OUTPUT: usize = 4 * 1024 * 1024;
pub(crate) const MAX_RECEIPT: usize = 64 * 1024;
pub(crate) fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub(crate) fn hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub(crate) fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && !s.contains("..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
pub(crate) fn relative(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 1024
        && !s.starts_with('/')
        && !s.contains('\\')
        && !s.chars().any(char::is_control)
        && s.split('/')
            .all(|p| !p.is_empty() && p != "." && p != ".." && !p.contains(':'))
}
pub(crate) fn root(s: &str) -> bool {
    s.starts_with('/') && s != "/" && relative(&s[1..])
}
pub(crate) fn canonical<T: Serialize>(v: &T) -> Result<Vec<u8>, String> {
    // serde_json::Value uses sorted object keys (no preserve_order feature).
    serde_json::to_vec(&serde_json::to_value(v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Requirements {
    pub os: String,
    pub architectures: Vec<String>,
    pub required_tools: Vec<String>,
    pub privilege: String,
    pub minimum_free_bytes: u64,
    pub supervisor: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ArtifactInput {
    pub source_path: String,
    pub relative_path: String,
    pub mode: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Step {
    pub step_id: String,
    pub phase: String,
    pub script: String,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
    pub timeout_ms: u64,
    pub expected_exit_codes: Vec<i32>,
    pub changes: String,
    pub reversibility: String,
    pub cancel_policy: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Ownership {
    pub marker: String,
    pub expected_release_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Service {
    pub kind: String,
    pub identity: String,
    pub definition: String,
    pub start_script: String,
    pub status_script: String,
    pub stop_script: String,
    pub ownership: Ownership,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HealthCheck {
    pub check_id: String,
    pub kind: String,
    pub url: Option<String>,
    pub expected_status: Option<u16>,
    pub expected_body_sha256: Option<String>,
    pub identity_proof: String,
    pub expected_release: String,
    pub script: Option<String>,
    pub attempt_timeout_ms: u64,
    pub total_timeout_ms: u64,
    pub consecutive_successes: u32,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Rollback {
    pub require_rollback: bool,
    pub script: String,
    pub timeout_ms: u64,
    pub residual_changes: Vec<String>,
    pub verify_previous_health: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DeploymentSpecV2 {
    pub schema_version: u8,
    pub kind: String,
    pub name: String,
    pub remote_root: String,
    pub release_id: String,
    pub target_requirements: Requirements,
    pub artifacts: Vec<ArtifactInput>,
    pub steps: Vec<Step>,
    pub service: Service,
    pub health_checks: Vec<HealthCheck>,
    pub rollback: Rollback,
    pub execution_budget_ms: u64,
    pub retention_days: u32,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FrozenArtifact {
    pub source_path: String,
    pub relative_path: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub mode: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FrozenManifest {
    pub schema_version: u8,
    pub project_id: String,
    pub session_id: String,
    pub host_id: String,
    pub operation_id: String,
    pub plan_revision: u64,
    pub created_at: i64,
    pub target: serde_json::Value,
    pub target_hash: String,
    pub runner_hash: String,
    pub spec: DeploymentSpecV2,
    pub artifacts: Vec<FrozenArtifact>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RunBinding {
    pub schema_version: u8,
    pub job_id: String,
    pub plan_id: String,
    pub remote_run_id: String,
    pub release_id: String,
    pub manifest_hash: String,
    pub target_hash: String,
    pub instance_nonce: String,
    pub runner_hash: String,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ProcessIdentity {
    pub pid: u32,
    pub start_ticks: String,
    pub boot_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StageResult {
    pub state: String,
    pub step_id: Option<String>,
    pub exit_code: Option<i32>,
    pub reason_code: Option<String>,
    pub verified_release_id: Option<String>,
}
impl StageResult {
    pub fn new(state: &str, reason: &str) -> Self {
        Self {
            state: state.into(),
            step_id: None,
            exit_code: None,
            reason_code: Some(reason.into()),
            verified_release_id: None,
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CancelRequest {
    pub schema_version: u8,
    pub binding: RunBinding,
    pub nonce: String,
    pub request_revision: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HealthObservation {
    pub check_id: String,
    pub attempt: u64,
    pub expected: RunBinding,
    pub before: Option<ProcessIdentity>,
    pub after: Option<ProcessIdentity>,
    pub instance_owned: bool,
    pub actual: Option<super::health::ServiceIdentity>,
    pub body_sha256: Option<String>,
    pub http_status: Option<u16>,
    pub content_type: Option<String>,
    pub script_exit: Option<i32>,
    pub code: String,
    pub consecutive: u32,
    pub recovery: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RemoteReceipt {
    pub schema_version: u8,
    pub binding: RunBinding,
    pub revision: u64,
    pub sequence: u64,
    pub state: String,
    pub phase: String,
    pub step_id: Option<String>,
    pub occurred_at_ms: u64,
    pub runner: ProcessIdentity,
    pub child: Option<ProcessIdentity>,
    pub service: Option<ProcessIdentity>,
    pub child_exit_confirmed: bool,
    pub cancel_ack: Option<String>,
    pub lock_released: bool,
    pub install_result: StageResult,
    pub service_result: StageResult,
    pub health_result: StageResult,
    pub compensation_result: StageResult,
    pub changes: Vec<String>,
    pub residual_changes: Vec<String>,
    pub reason_code: Option<String>,
    pub lock_error: Option<String>,
    pub stdout_bytes: u64,
    pub stderr_bytes: u64,
    pub output_truncated: bool,
    pub log_sequence: u64,
    pub health_attempts: u64,
    pub health_observations: Vec<HealthObservation>,
    pub health_check_results: BTreeMap<String, HealthObservation>,
}
pub(crate) fn terminal(s: &str) -> bool {
    matches!(
        s,
        "succeeded"
            | "failed"
            | "failed-restored"
            | "failed-partial"
            | "recovery-failed"
            | "cancelled"
    )
}
pub(crate) fn known_state(s: &str) -> bool {
    terminal(s)
        || matches!(
            s,
            "starting"
                | "waiting-lock"
                | "preflight"
                | "staging"
                | "installing"
                | "configuring"
                | "activating"
                | "checking"
                | "compensating"
                | "cancelling"
                | "unknown"
        )
}
pub(crate) fn validate_receipt(
    bytes: &[u8],
    binding: &RunBinding,
    previous: Option<&RemoteReceipt>,
) -> Result<RemoteReceipt, String> {
    if bytes.len() > MAX_RECEIPT {
        return Err("receipt_size".into());
    }
    let r: RemoteReceipt = serde_json::from_slice(bytes).map_err(|_| "receipt_shape")?;
    let process_ok = |p: &ProcessIdentity| {
        p.pid > 0
            && !p.start_ticks.starts_with('0')
            && p.start_ticks.parse::<u64>().ok().is_some_and(|n| n > 0)
            && p.boot_id.len() == 36
            && p.boot_id.bytes().enumerate().all(|(i, b)| {
                if [8, 13, 18, 23].contains(&i) {
                    b == b'-'
                } else {
                    b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
                }
            })
    };
    let stage_ok = |s: &StageResult| {
        matches!(
            s.state.as_str(),
            "not-started" | "running" | "passed" | "failed" | "unknown"
        ) && s.step_id.as_deref().map_or(true, id)
            && s.reason_code.as_ref().map_or(true, |s| s.len() <= 128)
    };
    if r.schema_version != 1
        || &r.binding != binding
        || !known_state(&r.state)
        || r.revision == 0
        || r.revision != r.sequence
        || r.runner.pid == 0
        || r.changes.len() > 64
        || r.residual_changes.len() > 64
        || r.health_observations.len() > 5
        || r.health_check_results.len() > 4
        || !process_ok(&r.runner)
        || r.child.as_ref().is_some_and(|p| !process_ok(p))
        || r.service.as_ref().is_some_and(|p| !process_ok(p))
        || ![
            "dispatch",
            "lock",
            "preflight",
            "staging",
            "install",
            "configure",
            "activate",
            "health",
            "compensate",
            "terminal",
        ]
        .contains(&r.phase.as_str())
        || ![
            &r.install_result,
            &r.service_result,
            &r.health_result,
            &r.compensation_result,
        ]
        .iter()
        .all(|s| stage_ok(s))
        || r.step_id.as_deref().is_some_and(|s| !id(s))
    {
        return Err("receipt_identity".into());
    }
    for o in r
        .health_observations
        .iter()
        .chain(r.health_check_results.values())
    {
        if o.attempt == 0
            || o.attempt > r.health_attempts
            || o.consecutive as u64 > o.attempt
            || !id(&o.check_id)
            || o.code.len() > 128
            || (!o.recovery && o.expected != *binding)
        {
            return Err("health_audit_identity".into());
        }
        if o.code == "passed" {
            let actual = o.actual.as_ref().ok_or("health_audit_actual")?;
            let before = o.before.as_ref().ok_or("health_audit_before")?;
            let after = o.after.as_ref().ok_or("health_audit_after")?;
            let obs = |p: &ProcessIdentity| super::health::ProcessObservation {
                pid: p.pid,
                start_ticks: p.start_ticks.clone(),
                boot_id: p.boot_id.clone(),
                instance_owned: o.instance_owned,
            };
            let expected = super::health::ExpectedServiceIdentity {
                release_id: o.expected.release_id.clone(),
                remote_run_id: o.expected.remote_run_id.clone(),
                manifest_hash: o.expected.manifest_hash.clone(),
                instance_nonce: o.expected.instance_nonce.clone(),
            };
            let envelope = if let Some(status) = o.http_status {
                super::health::HealthEnvelope::Http {
                    status,
                    expected_status: status,
                    content_type: o.content_type.as_deref().ok_or("health_audit_type")?,
                    followed_redirect: false,
                    proxy_used: false,
                }
            } else {
                super::health::HealthEnvelope::Script {
                    exit_code: o.script_exit.ok_or("health_audit_exit")?,
                }
            };
            super::health::verify_health_identity(
                &serde_json::to_vec(actual).map_err(|_| "health_audit_json")?,
                envelope,
                &expected,
                &obs(before),
                &obs(after),
            )
            .map_err(|_| "health_audit_false_pass")?;
        }
    }
    if let Some(p) = previous {
        if r.runner != p.runner
            || r.revision < p.revision
            || (r.revision == p.revision && canonical(&r)? != canonical(p)?)
            || (terminal(&p.state) && canonical(&r)? != canonical(p)?)
        {
            return Err("receipt_conflict".into());
        }
        // A higher revision may skip observed frames, but may not erase persisted evidence.
        if !p.changes.iter().all(|c| r.changes.contains(c))
            || p.cancel_ack.is_some() && r.cancel_ack != p.cancel_ack
            || r.health_attempts < p.health_attempts
            || r.log_sequence < p.log_sequence
            || r.stdout_bytes < p.stdout_bytes
            || r.stderr_bytes < p.stderr_bytes
        {
            return Err("receipt_evidence_regression".into());
        }
        let rank = |s: &str| match s {
            "starting" => 0,
            "waiting-lock" => 1,
            "preflight" => 2,
            "staging" => 3,
            "installing" => 4,
            "configuring" => 5,
            "activating" => 6,
            "checking" => 7,
            _ => 8,
        };
        if !terminal(&r.state) && r.state != "unknown" && rank(&r.state) < rank(&p.state) {
            return Err("receipt_phase_regression".into());
        }
    }
    if r.state == "succeeded"
        && (r.install_result.state != "passed"
            || r.service_result.state != "passed"
            || r.health_result.state != "passed"
            || r.health_result.verified_release_id.as_deref() != Some(&binding.release_id)
            || !r.child_exit_confirmed
            || !r
                .health_observations
                .iter()
                .any(|o| !o.recovery && o.code == "passed"))
    {
        return Err("receipt_false_success".into());
    }
    if r.state == "cancelled"
        && (r.cancel_ack.is_none()
            || !r.child_exit_confirmed
            || !r.residual_changes.is_empty()
            || r.compensation_result.state != "passed")
    {
        return Err("receipt_false_cancel".into());
    }
    if r.state == "succeeded" && (!r.lock_released || !r.residual_changes.is_empty()) {
        return Err("receipt_false_success".into());
    }
    if r.state == "failed-restored"
        && (r.compensation_result.state != "passed"
            || !r.residual_changes.is_empty()
            || !r.health_observations.iter().any(|o| {
                o.recovery
                    && o.code == "passed"
                    && r.compensation_result.verified_release_id.as_ref()
                        == Some(&o.expected.release_id)
                    && o.expected.release_id != binding.release_id
            }))
    {
        return Err("receipt_false_restore".into());
    }
    if r.state == "failed-partial" && r.residual_changes.is_empty() {
        return Err("receipt_missing_residual".into());
    }
    Ok(r)
}
pub(crate) fn validate_spec(s: &DeploymentSpecV2) -> Result<(), String> {
    let bad = || "invalid_spec".to_string();
    if s.schema_version != 2
        || s.kind != "software-deployment"
        || s.name.trim().is_empty()
        || s.name.len() > 256
        || !root(&s.remote_root)
        || !id(&s.release_id)
        || s.release_id.len() > 64
        || ["current", "releases", ".nestcraft-deploy"].contains(&s.release_id.as_str())
    {
        return Err(bad());
    }
    let q = &s.target_requirements;
    if q.os != "linux"
        || q.architectures.is_empty()
        || q.architectures
            .iter()
            .any(|a| !matches!(a.as_str(), "x86_64" | "aarch64"))
        || !matches!(q.privilege.as_str(), "current-user" | "sudo-noninteractive")
        || q.supervisor != "setsid"
        || q.required_tools.iter().any(|t| !id(t))
    {
        return Err("environment_blocked: runner-v1 requires Linux setsid; systemd-transient is a declared future adapter, not silently substituted".into());
    }
    if !(1000..=1_800_000).contains(&s.execution_budget_ms)
        || !(1..=365).contains(&s.retention_days)
        || !(1..=64).contains(&s.artifacts.len())
        || !(1..=16).contains(&s.steps.len())
        || !(1..=4).contains(&s.health_checks.len())
    {
        return Err(bad());
    }
    let mut paths = BTreeSet::new();
    for a in &s.artifacts {
        if !relative(&a.source_path)
            || !relative(&a.relative_path)
            || !paths.insert(&a.relative_path)
            || !matches!(a.mode.as_str(), "0600" | "0700")
        {
            return Err(bad());
        }
    }
    let mut scripts = vec![
        s.service.start_script.as_str(),
        s.service.status_script.as_str(),
        s.service.stop_script.as_str(),
        s.service.definition.as_str(),
        s.rollback.script.as_str(),
    ];
    let mut ids = BTreeSet::new();
    let mut phase = 0;
    for step in &s.steps {
        let n = match step.phase.as_str() {
            "preflight" => 0,
            "install" => 1,
            "configure" => 2,
            "activate" => 3,
            _ => return Err(bad()),
        };
        if n < phase
            || n == 0 && step.cwd != "remote-root"
            || !id(&step.step_id)
            || !ids.insert(&step.step_id)
            || !matches!(step.cwd.as_str(), "release" | "remote-root")
            || !(1000..=900_000).contains(&step.timeout_ms)
            || step.timeout_ms > s.execution_budget_ms
            || step.expected_exit_codes.is_empty()
            || step
                .expected_exit_codes
                .iter()
                .any(|c| !(0..=255).contains(c))
            || !matches!(
                step.reversibility.as_str(),
                "reversible" | "compensating" | "irreversible"
            )
            || !matches!(
                step.cancel_policy.as_str(),
                "after-current-step" | "process-group"
            )
            || step.changes.is_empty()
            || step.changes.len() > 2048
        {
            return Err(bad());
        }
        phase = n;
        scripts.push(&step.script);
        for (k, v) in &step.env {
            if k.is_empty()
                || k.len() > 128
                || k.starts_with("NESTCRAFT_DEPLOYMENT_")
                || !k.bytes().enumerate().all(|(i, b)| {
                    b == b'_' || b.is_ascii_alphabetic() || i > 0 && b.is_ascii_digit()
                })
                || v.contains('\0')
                || v.len() > 4096
            {
                return Err(bad());
            }
        }
    }
    if !s.steps.iter().any(|x| x.phase == "install")
        || !matches!(
            s.service.kind.as_str(),
            "custom" | "systemd-user" | "systemd-system"
        )
        || !id(&s.service.identity)
        || s.service.identity.starts_with('.')
        || s.service.ownership.marker != "release-manifest"
        || s.service.ownership.expected_release_id != s.release_id
        || s.service.start_script.trim().is_empty()
        || s.service.stop_script.trim().is_empty()
    {
        return Err(bad());
    }
    if s.service.kind == "custom" && s.service.status_script.trim().is_empty() {
        return Err(bad());
    }
    if s.service.kind != "custom"
        && (!s.service.identity.ends_with(".service") || s.service.definition.trim().is_empty())
    {
        return Err(bad());
    }
    let mut checks = BTreeSet::new();
    for h in &s.health_checks {
        if !id(&h.check_id)
            || !checks.insert(&h.check_id)
            || h.identity_proof != "service-identity-json-v1"
            || h.expected_release != s.release_id
            || !(1..=10_000).contains(&h.attempt_timeout_ms)
            || h.total_timeout_ms < h.attempt_timeout_ms
            || h.total_timeout_ms > 120_000
            || !(1..=5).contains(&h.consecutive_successes)
            || h.expected_body_sha256.as_ref().is_some_and(|x| !hex(x))
        {
            return Err(bad());
        }
        match h.kind.as_str() {
            "loopback-http" => {
                let u = h.url.as_deref().ok_or_else(bad)?;
                let p = u.strip_prefix("http://127.0.0.1:").ok_or_else(bad)?;
                let (port, path) = p.split_once('/').ok_or_else(bad)?;
                if port.parse::<u16>().ok().filter(|p| *p > 0).is_none()
                    || path.len() > 256
                    || !path
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
                    || h.expected_status
                        .filter(|c| (200..=299).contains(c))
                        .is_none()
                {
                    return Err(bad());
                }
            }
            "script" => scripts.push(
                h.script
                    .as_deref()
                    .filter(|x| !x.trim().is_empty())
                    .ok_or_else(bad)?,
            ),
            _ => return Err(bad()),
        }
    }
    if s.rollback.timeout_ms == 0
        || s.rollback.timeout_ms > 300_000
        || s.rollback.residual_changes.len() > 64
        || s.rollback.require_rollback
            && (!s.rollback.verify_previous_health
                || s.rollback.script.trim().is_empty()
                || s.steps.iter().any(|x| x.reversibility == "irreversible"))
    {
        return Err(bad());
    }
    if scripts.iter().any(|x| x.len() > 32768 || x.contains('\0'))
        || scripts.iter().map(|s| s.len()).sum::<usize>() > 131072
    {
        return Err("budget_exceeded".into());
    }
    if canonical(s)?.len() > MAX_MANIFEST {
        return Err("manifest_size".into());
    }
    Ok(())
}

pub(crate) fn validate_manifest_health(
    r: &RemoteReceipt,
    m: &FrozenManifest,
) -> Result<(), String> {
    if r.step_id
        .as_ref()
        .is_some_and(|id| !m.spec.steps.iter().any(|s| &s.step_id == id))
    {
        return Err("receipt_unknown_step".into());
    }
    if r.state != "succeeded" {
        return Ok(());
    }
    for h in &m.spec.health_checks {
        let o = r
            .health_check_results
            .get(&h.check_id)
            .ok_or("health_check_missing")?;
        if o.code != "passed"
            || o.expected != r.binding
            || o.recovery
            || o.consecutive < h.consecutive_successes
            || (h.kind == "loopback-http"
                && (o.http_status != h.expected_status || o.script_exit.is_some()))
            || (h.kind == "script" && (o.script_exit != Some(0) || o.http_status.is_some()))
            || h.expected_body_sha256
                .as_ref()
                .is_some_and(|v| o.body_sha256.as_ref() != Some(v))
        {
            return Err("health_check_false_success".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn spec() -> DeploymentSpecV2 {
        serde_json::from_str(include_str!("testdata/server-deployment-spec.json")).unwrap()
    }
    fn receipt() -> RemoteReceipt {
        serde_json::from_str(include_str!("testdata/server-deployment-receipt.json")).unwrap()
    }
    #[test]
    fn valid_vector_is_only_a_parser_fixture() {
        let s = spec();
        assert!(validate_spec(&s).is_ok());
        let r = receipt();
        assert!(validate_receipt(&canonical(&r).unwrap(), &r.binding, None).is_ok());
    }
    #[test]
    fn unknown_fields_and_reserved_runtime_fields_fail() {
        let mut v = serde_json::to_value(spec()).unwrap();
        v["approved"] = serde_json::json!(true);
        assert!(serde_json::from_value::<DeploymentSpecV2>(v).is_err());
        let mut s = spec();
        s.steps[0]
            .env
            .insert("NESTCRAFT_DEPLOYMENT_RUN_ID".into(), "forged".into());
        assert!(validate_spec(&s).is_err());
    }
    #[test]
    fn paths_budget_and_rollback_are_not_silently_relaxed() {
        for path in ["/", "/srv/../other", "/srv//app", "/srv/app/"] {
            let mut s = spec();
            s.remote_root = path.into();
            assert!(validate_spec(&s).is_err());
        }
        let mut s = spec();
        s.steps[0].reversibility = "irreversible".into();
        s.rollback.require_rollback = true;
        assert!(validate_spec(&s).is_err());
        s = spec();
        s.target_requirements.supervisor = "systemd-transient".into();
        assert!(validate_spec(&s).is_err());
    }
    #[test]
    fn receipt_cannot_change_run_or_rewrite_a_terminal_result() {
        let r = receipt();
        let mut other = r.clone();
        other.binding.remote_run_id = "another-run".into();
        assert!(validate_receipt(&canonical(&other).unwrap(), &r.binding, None).is_err());
        other = r.clone();
        other.revision += 1;
        other.sequence += 1;
        assert!(validate_receipt(&canonical(&other).unwrap(), &r.binding, Some(&r)).is_err());
    }
    #[test]
    fn fake_healthy_and_fake_cancel_are_rejected() {
        let r = receipt();
        for field in ["remoteRunId", "manifestHash", "instanceNonce"] {
            let mut v = serde_json::to_value(&r).unwrap();
            v["healthObservations"][0]["actual"][field] = serde_json::json!("wrong");
            assert!(validate_receipt(&serde_json::to_vec(&v).unwrap(), &r.binding, None).is_err());
        }
        let mut cancel = r.clone();
        cancel.state = "cancelled".into();
        assert!(validate_receipt(&canonical(&cancel).unwrap(), &r.binding, None).is_err());
        cancel.cancel_ack = Some("a".repeat(64));
        cancel.compensation_result.state = "passed".into();
        cancel.residual_changes.push("still installed".into());
        assert!(validate_receipt(&canonical(&cancel).unwrap(), &r.binding, None).is_err());
    }
    #[test]
    fn healthy_receipt_must_meet_each_frozen_check() {
        let r = receipt();
        let mut m = FrozenManifest {
            schema_version: 2,
            project_id: "project".into(),
            session_id: "session".into(),
            host_id: "host".into(),
            operation_id: "op".into(),
            plan_revision: 1,
            created_at: 1,
            target: serde_json::json!({}),
            target_hash: r.binding.target_hash.clone(),
            runner_hash: r.binding.runner_hash.clone(),
            spec: spec(),
            artifacts: vec![],
        };
        assert!(validate_manifest_health(&r, &m).is_ok());
        m.spec.health_checks[0].consecutive_successes = 3;
        assert!(validate_manifest_health(&r, &m).is_err());
        m.spec.health_checks[0].consecutive_successes = 2;
        m.spec.health_checks[0].kind = "loopback-http".into();
        m.spec.health_checks[0].expected_status = Some(200);
        assert!(validate_manifest_health(&r, &m).is_err());
    }
}
