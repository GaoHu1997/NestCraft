//! A persistent launch receipt around the existing task/attempt/fence ledger.
//! Runtime binding is a trusted-host operation and is never an AI tool.
use super::execution_artifact_publications as publications;
use super::published_input_ledger::{self, TrustedFrozenResolver};
use super::published_inputs::{InstalledGuard, LiveHost, PublicationHost, RunBinding};
use super::*;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};

#[path = "execution_consumer_scope.rs"]
pub(crate) mod consumer_scope;
#[cfg(all(test, windows))]
#[path = "execution_consumer_scope_tests.rs"]
mod consumer_scope_tests;
#[cfg(all(test, windows))]
#[path = "execution_worker_host_tests.rs"]
mod worker_host_tests;

#[path = "execution_consumer_release.rs"]
mod consumer_release;
#[path = "execution_consumer_transport.rs"]
mod consumer_transport;

use consumer_release::{PinnedRelease, ReleaseIdentity};
use consumer_transport::LaunchMode;

static HOST: OnceLock<tauri::AppHandle> = OnceLock::new();
static HOST_LOCK: OnceLock<std::fs::File> = OnceLock::new();
const POLICY: &str = "cr107-v2:codex:workspace-write:network-false:approval-never:private-profile:no-mcp:no-plugins:elevated-sandbox:job-tree:timeout-30m";
const VERIFIED_VERSION: &str = "0.166.0";
const MANAGED_PLAN_VERSION: &str = "cr107-managed-plan-v1";
const WORKER_OUTPUT_LIMIT: usize = 8 * 1024 * 1024;

/// Only the GUI's execution host invokes startup reconciliation. Opening a DB in
/// a CLI/MCP helper is not evidence that the supervising application restarted.
pub fn initialize_host(app: tauri::AppHandle) -> Result<(), String> {
    // Other platforms can use the workbench; they do not acquire or recover an
    // unverified execution host. Runtime preflight reports unsupported there.
    if !cfg!(windows) {
        return Ok(());
    }
    if HOST.get().is_some() {
        return Err("EXECUTION_HOST_ALREADY_INITIALIZED".into());
    }
    let lock = acquire_host_lock(&crate::db::data_dir()?.join("execution-host.lock"))?;
    with_conn(|conn| {
        ensure_schema(conn)?;
        recover_host(conn)?;
        super::recover_interrupted(conn, now_ms())?;
        Ok(())
    })?;
    HOST_LOCK
        .set(lock)
        .map_err(|_| "EXECUTION_HOST_ALREADY_INITIALIZED".to_string())?;
    HOST.set(app)
        .map_err(|_| "EXECUTION_HOST_ALREADY_INITIALIZED".into())
}

#[cfg(windows)]
fn acquire_host_lock(path: &Path) -> Result<std::fs::File, String> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(path)
        .map_err(|e| {
            format!("EXECUTION_HOST_ALREADY_RUNNING：不能在旧宿主仍持有执行身份时恢复任务：{e}")
        })
}
#[cfg(not(windows))]
fn acquire_host_lock(_: &Path) -> Result<std::fs::File, String> {
    Err("EXECUTION_HOST_UNSUPPORTED：当前受管宿主只验证Windows整树隔离".into())
}

pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    delivery::ensure_schema(conn)?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS execution_runtime_binding (
        projectId TEXT NOT NULL, planId TEXT NOT NULL, planHash TEXT NOT NULL,
        providerId TEXT NOT NULL, executable TEXT NOT NULL, executableHash TEXT NOT NULL,
        version TEXT NOT NULL, capabilityHash TEXT NOT NULL, policyHash TEXT NOT NULL,
        baseline TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY(projectId,planId));
      CREATE TABLE IF NOT EXISTS execution_worker_receipt (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL, taskId TEXT NOT NULL, requestId TEXT NOT NULL,
        requestDigest TEXT NOT NULL, planId TEXT NOT NULL, planHash TEXT NOT NULL,
        packageId TEXT NOT NULL, packageRevision INTEGER NOT NULL, sourceManifestHash TEXT NOT NULL,
        attemptId TEXT, taskFence INTEGER, state TEXT NOT NULL,
        executableHash TEXT NOT NULL, baseline TEXT NOT NULL, worktree TEXT, branch TEXT,
        processIdentity TEXT, exitCode INTEGER, stopRequested INTEGER NOT NULL DEFAULT 0,
        unknownSideEffects INTEGER NOT NULL DEFAULT 0, artifactJson TEXT, assessmentJson TEXT,
        error TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        UNIQUE(projectId,requestId));
      CREATE UNIQUE INDEX IF NOT EXISTS uq_worker_active ON execution_worker_receipt(projectId,taskId)
        WHERE state IN ('launching','spawning','running','stop_requested','unknown');")
        .map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("PRAGMA table_info(execution_worker_receipt)")
        .map_err(|e| e.to_string())?;
    let names = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if !names.iter().any(|name| name == "dependencyJson") {
        conn.execute(
            "ALTER TABLE execution_worker_receipt ADD COLUMN dependencyJson TEXT",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Restart never replays a launch or trusts a recyclable PID as proof of death.
pub fn recover_host(conn: &Connection) -> Result<(), String> {
    ensure_schema(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE execution_worker_receipt SET state='unknown',unknownSideEffects=1,error='HOST_RESTART_REQUIRES_RECONCILIATION',updatedAt=?1 WHERE state IN ('launching','spawning','running','stop_requested')",[now_ms()]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE execution_task SET status='blocked',stopPending=1,activeKeyHeld=1,revision=revision+1,blockedReason='HOST_RESTART_REQUIRES_RECONCILIATION' WHERE id IN (SELECT taskId FROM execution_worker_receipt WHERE state='unknown') AND status NOT IN ('succeeded','failed','cancelled','blocked')",[]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub fn append_recovery_blockers(
    conn: &Connection,
    project: &str,
    task: &str,
    blockers: &mut Vec<String>,
) -> Result<(), String> {
    ensure_schema(conn)?;
    let receipt:Option<(String,bool,String,i64,String)>=conn.query_row("SELECT state,unknownSideEffects<>0,packageId,packageRevision,sourceManifestHash FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",rusqlite::params![project,task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(|e|e.to_string())?;
    if let Some((state, unknown, package, revision, source)) = receipt {
        if unknown || !matches!(state.as_str(), "verifying" | "blocked") {
            blockers.push("WORKER_STOP_OR_EFFECTS_UNCONFIRMED".into());
        }
        match authority::validate_package(conn, project, &package, revision) {
            Ok(manifest) if manifest.manifest_hash == source => {}
            _ => blockers.push("RECOVERY_SOURCE_MANIFEST_CHANGED".into()),
        }
        let checkpoint = latest_checkpoint(conn, project, task)?;
        if !checkpoint.is_some_and(|c| {
            c.work_package_id.as_deref() == Some(package.as_str())
                && c.source_manifest_hash.as_deref() == Some(source.as_str())
        }) {
            blockers.push("RECOVERY_CHECKPOINT_SOURCE_MISMATCH".into());
        }
    }
    Ok(())
}

fn digest(bytes: &[u8]) -> String {
    format!("sha256:{}", sha256_hex(bytes))
}
fn git(root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "GIT_FAILED：{}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(output.stdout)
}
fn head(root: &Path) -> Result<String, String> {
    Ok(String::from_utf8(git(root, &["rev-parse", "HEAD"])?)
        .map_err(|e| e.to_string())?
        .trim()
        .into())
}

fn ensure_config_isolation(root: &Path) -> Result<(), String> {
    // With the pinned .git marker, config discovery only uses directories
    // from the command cwd through its Git checkout root. The host checks
    // both the source repository and the managed worktree from their roots.
    if !root.join(".git").try_exists().map_err(|e| e.to_string())? {
        return Err("MANAGED_GIT_ROOT_REQUIRED".into());
    }
    if root
        .join(".codex")
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        return Err("AMBIENT_CONFIG_UNVERIFIED：Git根存在项目CLI配置".into());
    }
    #[cfg(windows)]
    {
        let mut roots = vec![PathBuf::from(r"C:\ProgramData")];
        if let Some(path) = std::env::var_os("ProgramData") {
            roots.push(PathBuf::from(path));
        }
        for root in roots {
            if root
                .join("OpenAI/Codex")
                .try_exists()
                .map_err(|e| e.to_string())?
            {
                return Err(
                    "SYSTEM_CONFIG_UNVERIFIED：存在系统级CLI配置，需要先纳入可信能力编译".into(),
                );
            }
        }
    }
    Ok(())
}

fn registered_native_executable(registered: &Path) -> Result<PathBuf, String> {
    let path = std::fs::canonicalize(registered).map_err(|e| format!("CLI_UNAVAILABLE：{e}"))?;
    if path
        .extension()
        .and_then(|x| x.to_str())
        .is_some_and(|x| x.eq_ignore_ascii_case("exe"))
    {
        return Ok(path);
    }
    // Normal Windows SDK discovery records the npm shim. Use only the fixed
    // package layout next to that registration; never execute the wrapper.
    if !path
        .file_name()
        .and_then(|x| x.to_str())
        .is_some_and(|x| x.eq_ignore_ascii_case("codex.cmd"))
    {
        return Err("CLI_WRAPPER_UNVERIFIED：不执行任意CLI包装器".into());
    }
    #[cfg(target_arch = "x86_64")]
    let (arch, triple) = ("x64", "x86_64-pc-windows-msvc");
    #[cfg(target_arch = "aarch64")]
    let (arch, triple) = ("arm64", "aarch64-pc-windows-msvc");
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    let (arch, triple) = return Err("CLI_NATIVE_ARCH_UNSUPPORTED".into());
    let npm = path.parent().ok_or("CLI_NPM_LAYOUT_INVALID")?;
    let launcher = npm.join("node_modules/@openai/codex");
    if !npm_package_matches(&launcher, "@openai/codex", VERIFIED_VERSION) {
        return Err("CLI_NPM_LAUNCHER_VERSION_UNVERIFIED".into());
    }
    let package_name = format!("@openai/codex-win32-{arch}");
    let package_version = format!("{VERIFIED_VERSION}-win32-{arch}");
    for base in [launcher.join("node_modules"), npm.join("node_modules")] {
        let native = base.join(&package_name);
        if !npm_package_matches(&native, "@openai/codex", &package_version) {
            continue;
        }
        let binary = native.join("vendor").join(triple).join("bin/codex.exe");
        let Ok(binary) = std::fs::canonicalize(binary) else {
            continue;
        };
        if binary.starts_with(npm) && binary.is_file() {
            return Ok(binary);
        }
    }
    Err("CLI_NPM_NATIVE_PACKAGE_UNAVAILABLE：请重新检测受支持的官方原生包".into())
}

fn npm_package_matches(path: &Path, name: &str, version: &str) -> bool {
    let metadata = path.join("package.json");
    if !std::fs::metadata(&metadata).is_ok_and(|m| m.is_file() && m.len() <= 256 * 1024) {
        return false;
    }
    std::fs::read(metadata)
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
        .is_some_and(|value| {
            value["name"].as_str() == Some(name) && value["version"].as_str() == Some(version)
        })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCandidate {
    pub provider_id: String,
    pub executable: String,
    pub executable_hash: String,
    pub version: String,
    pub capability_hash: String,
    pub policy_hash: String,
    pub baseline: String,
    // Only the host compiler constructs this unpublished launch identity.
    #[serde(skip)]
    consumer_app: Option<ReleaseIdentity>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct FrozenRuntimeView {
    provider_id: String,
    version: String,
    baseline: String,
    policy_hash: String,
    capability_hash: String,
}

pub(super) fn read_frozen_runtime(
    conn: &Connection,
    plan: &PlanView,
) -> Result<Option<FrozenRuntimeView>, String> {
    if plan.hash_rule_version != MANAGED_PLAN_VERSION {
        return Ok(None);
    }
    conn.query_row(
        "SELECT providerId,version,baseline,policyHash,capabilityHash FROM execution_runtime_binding \
         WHERE projectId=?1 AND planId=?2 AND planHash=?3 AND policyHash=?4 AND capabilityHash=?5",
        rusqlite::params![plan.project_id, plan.id, plan.plan_hash, plan.permission_policy_hash, plan.capability_manifest_hash],
        |r| Ok(FrozenRuntimeView { provider_id: r.get(0)?, version: r.get(1)?, baseline: r.get(2)?, policy_hash: r.get(3)?, capability_hash: r.get(4)? }),
    ).optional().map_err(|e| e.to_string())
}

/// Read only candidate. Hashes are generated by the host, never accepted from a model.
pub fn runtime_candidate(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    provider_id: &str,
) -> Result<RuntimeCandidate, String> {
    let plan = read_plan(conn, project_id, plan_id)?;
    if plan.selected_cli != "codex" {
        return Err("RUNTIME_UNSUPPORTED：未验证该CLI组合".into());
    }
    compile_candidate(
        conn,
        project_id,
        provider_id,
        &plan.model_ref,
        &plan.phase,
        plan.effort.as_deref(),
        frozen_launch_mode(&plan)?,
    )
}

fn frozen_launch_mode(plan: &PlanView) -> Result<LaunchMode, String> {
    if plan.hash_rule_version != MANAGED_PLAN_VERSION {
        return Ok(LaunchMode::LegacyNoMcp);
    }
    consumer_transport::frozen_mode(
        &plan.permission_policy_hash,
        &digest(POLICY.as_bytes()),
        &digest(consumer_transport::POLICY.as_bytes()),
    )
    .map_err(str::to_string)
}

fn compile_candidate(
    conn: &Connection,
    project_id: &str,
    provider_id: &str,
    model_ref: &str,
    phase: &str,
    effort: Option<&str>,
    launch_mode: LaunchMode,
) -> Result<RuntimeCandidate, String> {
    if !cfg!(windows) {
        return Err("RUNTIME_UNSUPPORTED：当前受管组合仅验证Windows JobObject".into());
    }
    if !matches!(phase, "implement" | "prepare" | "verify") {
        return Err("RUNTIME_UNSUPPORTED：未验证该CLI/阶段的隔离组合".into());
    }
    if !matches!(
        effort,
        None | Some("minimal" | "low" | "medium" | "high" | "xhigh")
    ) {
        return Err("RUNTIME_UNSUPPORTED：未验证的推理强度".into());
    }
    let (executable, version): (String, String) = conn.query_row(
        "SELECT path,version FROM cli_sdk WHERE id='codex' AND enabled=1 AND installState='installed'", [], |r| Ok((r.get(0)?,r.get(1)?)))
        .map_err(|_| "CLI_NOT_REGISTERED：请先检测并启用原生CLI".to_string())?;
    if version
        .trim()
        .strip_prefix("codex-cli ")
        .unwrap_or(version.trim())
        != VERIFIED_VERSION
    {
        return Err(format!(
            "CLI_VERSION_UNVERIFIED：仅验证 {VERIFIED_VERSION}，当前 {version}"
        ));
    }
    let executable = registered_native_executable(Path::new(&executable))?;
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let route =
        crate::commands::model_route::resolve_for_cli(&providers, provider_id, "codex", model_ref)?;
    let executable_hash = digest(&std::fs::read(&executable).map_err(|e| e.to_string())?);
    let root = authority::project_root(conn, project_id)?;
    ensure_config_isolation(&root)?;
    let baseline = head(&root)?;
    let (policy, consumer_app) = match launch_mode {
        LaunchMode::LegacyNoMcp => (POLICY, None),
        LaunchMode::FrozenPublicationRead => (
            consumer_transport::POLICY,
            Some(PinnedRelease::current()?.identity.clone()),
        ),
    };
    let policy_hash = digest(policy.as_bytes());
    let mut capability = json!({
        "policy": policy, "version": version, "executableHash": executable_hash,
        "executablePath": executable.to_string_lossy(), "providerId": provider_id,
        "model": model_ref, "phase": phase, "effort": effort, "baseline": baseline,
        "route": {"protocol": route.protocol, "endpointId": route.endpoint.id,
                  "endpointUrl": route.endpoint.base_url.trim().trim_end_matches('/'),
                  "keyId": route.key.id}
    });
    if let Some(app) = consumer_app.as_ref() {
        capability["consumerTransport"] = json!({
            "executablePath": app.executable().to_str().ok_or("CONSUMER_TRANSPORT_PATH_INVALID")?,
            "executableHash": app.sha256(),
            "tools": consumer_transport::TOOLS, "version": 1,
        });
    }
    let capability_hash = hash_json(&capability)?;
    Ok(RuntimeCandidate {
        provider_id: provider_id.into(),
        executable: executable.to_string_lossy().into(),
        executable_hash,
        version,
        capability_hash,
        policy_hash,
        baseline,
        consumer_app,
    })
}

fn hash_json(value: &Value) -> Result<String, String> {
    serde_json::to_vec(value)
        .map(|v| digest(&v))
        .map_err(|e| e.to_string())
}

fn confirmed_package(conn: &Connection, task: &TaskView) -> Result<PackageView, String> {
    super::current_confirmed_task_package(conn, task)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FreezeRuntimePlanInput {
    project_id: String,
    task_id: String,
    provider_id: String,
    model_ref: String,
    effort: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FrozenRuntimePlan {
    plan: PlanView,
    runtime: RuntimeCandidate,
}

fn managed_plan_input(
    conn: &Connection,
    req: &FreezeRuntimePlanInput,
    package: &PackageView,
    manifest: &crate::commands::projects::RequirementFeatureManifest,
    runtime: &RuntimeCandidate,
) -> Result<CreatePlanInput, String> {
    // The manifest contains the full linked source set, including UI and design
    // sources when the story references them. Bind that set and the AC set separately.
    let design_hash = hash_json(&json!(manifest.frozen_sources))?;
    let ac_hash = hash_json(&json!(manifest.obligations))?;
    let plan_hash = hash_json(&json!({
        "rule": MANAGED_PLAN_VERSION, "phase": "implement", "cli": "codex",
        "projectId": req.project_id, "taskId": req.task_id, "packageId": package.id,
        "packageRevision": package.revision, "packageHash": package.package_hash,
        "model": req.model_ref, "effort": req.effort, "providerId": req.provider_id,
        "designHash": design_hash, "acHash": ac_hash, "source": manifest.manifest_hash,
        "capability": runtime.capability_hash, "policy": runtime.policy_hash,
    }))?;
    let plan_hash = match published_input_ledger::task_binding(conn, &req.project_id, &req.task_id)?
    {
        Some(selection_hash) => hash_json(&json!([
            "nestcraft/execution-plan-published-inputs/v2",
            plan_hash,
            selection_hash
        ]))?,
        None => plan_hash,
    };
    Ok(CreatePlanInput {
        project_id: req.project_id.clone(),
        task_id: req.task_id.clone(),
        phase: "implement".into(),
        plan_hash,
        hash_rule_version: MANAGED_PLAN_VERSION.into(),
        requirement_hash: manifest.manifest_hash.clone(),
        design_hash,
        ac_hash,
        authorization_ref: None,
        selected_cli: "codex".into(),
        model_ref: req.model_ref.clone(),
        effort: req.effort.clone(),
        permission_policy_hash: runtime.policy_hash.clone(),
        capability_manifest_hash: runtime.capability_hash.clone(),
    })
}

fn require_trusted_main(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("TRUSTED_MAIN_WINDOW_REQUIRED".into())
    }
}

#[tauri::command]
pub fn execution_runtime_freeze_plan(
    window: tauri::Window,
    input: FreezeRuntimePlanInput,
) -> Result<FrozenRuntimePlan, String> {
    require_trusted_main(&window)?;
    with_conn(|conn| freeze_runtime_plan(conn, &input))
}

fn freeze_runtime_plan(
    conn: &Connection,
    input: &FreezeRuntimePlanInput,
) -> Result<FrozenRuntimePlan, String> {
    freeze_runtime_plan_with_mode(conn, input, publication_launch_mode)
}

fn freeze_runtime_plan_with_mode(
    conn: &Connection,
    input: &FreezeRuntimePlanInput,
    mode: impl FnOnce(&Connection, &TaskView) -> Result<LaunchMode, String>,
) -> Result<FrozenRuntimePlan, String> {
    ensure_schema(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let conn = &tx;
    let task = read_task(conn, &input.project_id, &input.task_id)?;
    if task.status != "queued" || task.stop_pending || task.final_blocked {
        return Err("TASK_NOT_READY_FOR_PLAN".into());
    }
    let package = confirmed_package(conn, &task)?;
    let manifest =
        authority::validate_package(conn, &input.project_id, &package.id, package.revision)?;
    let runtime = compile_candidate(
        conn,
        &input.project_id,
        &input.provider_id,
        &input.model_ref,
        "implement",
        input.effort.as_deref(),
        mode(conn, &task)?,
    )?;
    super::dispatch_preparation::require_frozen_baseline(conn, &task, &runtime.baseline)?;
    let spec = managed_plan_input(&tx, input, &package, &manifest, &runtime)?;
    let plan = create_plan(&tx, &spec)?;
    let invalid_authorization: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_plan_authorization WHERE projectId=?1 AND planHash=?2 \
         AND (revokedAt IS NOT NULL OR expiresAt<=?3)) \
         AND NOT EXISTS(SELECT 1 FROM execution_plan_authorization WHERE projectId=?1 AND planHash=?2 \
         AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?3))",
        rusqlite::params![input.project_id,plan.plan_hash,now_ms()], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    if invalid_authorization {
        return Err("PLAN_REAUTHORIZATION_REQUIRES_NEW_SNAPSHOT：该组合仍绑定旧计划，请更换组合或更新执行基线后再冻结".into());
    }
    persist_runtime_binding(&tx, &plan, &runtime)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(FrozenRuntimePlan { plan, runtime })
}

/// Trusted UI/host only. It supplies no authorization and cannot upgrade a plan.
pub fn bind_plan_runtime(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    provider_id: &str,
) -> Result<RuntimeCandidate, String> {
    ensure_schema(conn)?;
    let candidate = runtime_candidate(conn, project_id, plan_id, provider_id)?;
    let plan = read_plan(conn, project_id, plan_id)?;
    persist_runtime_binding(conn, &plan, &candidate)?;
    Ok(candidate)
}

fn persist_runtime_binding(
    conn: &Connection,
    plan: &PlanView,
    candidate: &RuntimeCandidate,
) -> Result<(), String> {
    let (project_id, plan_id, provider_id) = (&plan.project_id, &plan.id, &candidate.provider_id);
    if plan.permission_policy_hash != candidate.policy_hash
        || plan.capability_manifest_hash != candidate.capability_hash
    {
        return Err("PLAN_RUNTIME_MISMATCH：计划必须冻结宿主编译的权限与能力哈希".into());
    }
    let prior: Option<(String,String,String)> = conn.query_row("SELECT providerId,executableHash,baseline FROM execution_runtime_binding WHERE projectId=?1 AND planId=?2", rusqlite::params![project_id,plan_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e| e.to_string())?;
    if let Some((provider, binary, baseline)) = prior {
        if &provider != provider_id
            || binary != candidate.executable_hash
            || baseline != candidate.baseline
        {
            return Err("RUNTIME_BINDING_IMMUTABLE：必须新建计划".into());
        }
        return Ok(());
    }
    conn.execute(
        "INSERT INTO execution_runtime_binding VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        rusqlite::params![
            project_id,
            plan_id,
            plan.plan_hash,
            provider_id,
            candidate.executable,
            candidate.executable_hash,
            candidate.version,
            candidate.capability_hash,
            candidate.policy_hash,
            candidate.baseline,
            now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn execution_runtime_candidate(
    project_id: String,
    plan_id: String,
    provider_id: String,
) -> Result<RuntimeCandidate, String> {
    with_conn(|conn| runtime_candidate(conn, &project_id, &plan_id, &provider_id))
}
#[tauri::command]
pub fn execution_runtime_bind(
    window: tauri::Window,
    project_id: String,
    plan_id: String,
    provider_id: String,
) -> Result<RuntimeCandidate, String> {
    require_trusted_main(&window)?;
    with_conn(|conn| bind_plan_runtime(conn, &project_id, &plan_id, &provider_id))
}
#[tauri::command]
pub fn execution_worker_start(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    expected_plan_hash: String,
    request_id: String,
) -> Result<Value, String> {
    require_trusted_main(&window)?;
    start_authorized_task_bound(
        &project_id,
        &task_id,
        &request_id,
        Some(&expected_plan_hash),
    )
}
#[tauri::command]
pub fn execution_worker_stop(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    expected_receipt_id: String,
) -> Result<Value, String> {
    require_trusted_main(&window)?;
    stop_authorized_task_bound(&project_id, &task_id, Some(&expected_receipt_id))
}
/// CR-190：执行状态轮询改为异步执行，避免阻塞 WebView 主线程。
#[tauri::command]
pub async fn execution_worker_status(
    project_id: String,
    task_id: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || task_runtime_status(&project_id, &task_id))
        .await
        .map_err(|error| format!("WORKER_STATUS_WORKER_FAILED: {error}"))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TechnicalSettlementInput {
    pub project_id: String,
    pub task_id: String,
    pub expected_worker_receipt_id: String,
    pub expected_attempt_id: String,
    pub expected_task_fence: i64,
    pub expected_plan_hash: String,
    pub expected_delivery_binding_hash: String,
}

/// A trusted host can settle technical readiness; neither an AI tool nor a
/// caller-supplied outcome can manufacture the verifier's current certificate.
/// Business acceptance and requirement documents are outside this transaction.
pub(crate) fn settle_verified_task(
    conn: &Connection,
    actor: &delivery::verifier::TrustedMain,
    input: &TechnicalSettlementInput,
) -> Result<TaskView, String> {
    ensure_schema(conn)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let task = read_task(&tx, &input.project_id, &input.task_id)?;
    if task.stop_pending
        || task.final_blocked
        || !matches!(task.status.as_str(), "verifying" | "succeeded")
    {
        return Err("TECHNICAL_SETTLEMENT_TASK_NOT_READY".into());
    }
    if (task.status == "succeeded" && task.active_key_held)
        || (task.status == "verifying" && !task.active_key_held)
    {
        return Err("TECHNICAL_SETTLEMENT_ACTIVE_LOCK_INVALID".into());
    }
    if task.current_attempt_id.as_deref() != Some(input.expected_attempt_id.as_str())
        || task.fencing_token != input.expected_task_fence
    {
        return Err("TECHNICAL_SETTLEMENT_STALE_ATTEMPT_OR_FENCE".into());
    }
    let receipt: (String, Option<String>, Option<i64>, String, String, bool, bool, Option<i32>) = tx
        .query_row(
            "SELECT id,attemptId,taskFence,planHash,state,unknownSideEffects<>0,stopRequested<>0,exitCode \
             FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
            rusqlite::params![input.project_id, input.task_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
        )
        .map_err(|_| "TECHNICAL_SETTLEMENT_CURRENT_WORKER_RECEIPT_MISSING")?;
    if receipt.0 != input.expected_worker_receipt_id
        || receipt.1.as_deref() != Some(input.expected_attempt_id.as_str())
        || receipt.2 != Some(input.expected_task_fence)
        || receipt.3 != input.expected_plan_hash
    {
        return Err("TECHNICAL_SETTLEMENT_STALE_WORKER_OR_PLAN".into());
    }
    if receipt.4 != "verifying" || receipt.5 || receipt.6 || receipt.7 != Some(0) {
        return Err("TECHNICAL_SETTLEMENT_PROCESS_OR_EFFECTS_NOT_CONFIRMED".into());
    }
    validate_task_dependency_files(&tx, &input.project_id, &input.task_id)?;
    let proof = delivery::verifier::prepare_technical_settlement(
        &tx,
        actor,
        &input.project_id,
        &input.task_id,
        &input.expected_delivery_binding_hash,
    )?;
    if proof.context().attempt_id != input.expected_attempt_id
        || proof.context().task_fence != input.expected_task_fence
        || proof.context().plan_hash != input.expected_plan_hash
    {
        return Err("TECHNICAL_SETTLEMENT_CERTIFICATE_SCOPE_CHANGED".into());
    }
    let payload = json!({
        "version": "cr107-technical-settlement-v1",
        "workerReceiptId": input.expected_worker_receipt_id,
        "attemptId": input.expected_attempt_id,
        "taskFence": input.expected_task_fence,
        "planHash": input.expected_plan_hash,
        "deliveryBindingHash": proof.assessment().binding_hash,
        "artifactManifestHash": proof.assessment().artifact_manifest_hash,
        "storyStatus": proof.assessment().story_status,
    })
    .to_string();
    let recorded: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_event WHERE projectId=?1 AND taskId=?2 AND attemptId=?3 \
         AND taskFence=?4 AND eventType='task.technical_settled' AND payloadJson=?5)",
        rusqlite::params![input.project_id, input.task_id, input.expected_attempt_id, input.expected_task_fence, payload],
        |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    if task.status == "succeeded" {
        if !recorded {
            return Err("TECHNICAL_SETTLEMENT_TRUSTED_RECEIPT_MISSING".into());
        }
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(task);
    }
    if recorded {
        return Err("TECHNICAL_SETTLEMENT_ALREADY_RECORDED".into());
    }
    let settled = transition_task_in(
        &tx,
        &input.project_id,
        &input.task_id,
        task.revision,
        task.fencing_token,
        "succeeded",
        Some("TRUSTED_TECHNICAL_SETTLEMENT"),
    )?;
    let changed = tx
        .execute(
            "UPDATE execution_worker_receipt SET assessmentJson=?1,updatedAt=?2 \
         WHERE id=?3 AND projectId=?4 AND taskId=?5 AND state='verifying' AND unknownSideEffects=0 \
         AND stopRequested=0 AND attemptId=?6 AND taskFence=?7 AND planHash=?8",
            rusqlite::params![
                serde_json::to_string(proof.assessment()).map_err(|e| e.to_string())?,
                now_ms(),
                input.expected_worker_receipt_id,
                input.project_id,
                input.task_id,
                input.expected_attempt_id,
                input.expected_task_fence,
                input.expected_plan_hash
            ],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("TECHNICAL_SETTLEMENT_RECEIPT_CHANGED".into());
    }
    write_event(
        &tx,
        &input.project_id,
        Some(&settled.batch_id),
        Some(&input.task_id),
        Some(&input.expected_attempt_id),
        "task.technical_settled",
        Some(settled.revision),
        Some(settled.fencing_token),
        Some(&payload),
    )?;
    // Recheck after the writes too: an injected DB trigger or a changed source
    // cannot leave a committed terminal state with an invalid certificate.
    validate_task_dependency_files(&tx, &input.project_id, &input.task_id)?;
    let final_proof = delivery::verifier::prepare_technical_settlement(
        &tx,
        actor,
        &input.project_id,
        &input.task_id,
        &input.expected_delivery_binding_hash,
    )?;
    if final_proof.context() != proof.context()
        || final_proof.assessment().artifact_manifest_hash
            != proof.assessment().artifact_manifest_hash
    {
        return Err("TECHNICAL_SETTLEMENT_CERTIFICATE_CHANGED".into());
    }
    let final_task = read_task(&tx, &input.project_id, &input.task_id)?;
    let physical: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND id=?3 \
         AND attemptId=?4 AND taskFence=?5 AND planHash=?6 AND state='verifying' AND unknownSideEffects=0 \
         AND stopRequested=0 AND exitCode=0)",
        rusqlite::params![input.project_id, input.task_id, input.expected_worker_receipt_id,
            input.expected_attempt_id, input.expected_task_fence, input.expected_plan_hash],
        |r|r.get(0),
    ).map_err(|e|e.to_string())?;
    if !physical
        || final_task.status != "succeeded"
        || final_task.revision != settled.revision
        || final_task.fencing_token != settled.fencing_token
        || final_task.stop_pending
        || final_task.final_blocked
        || final_task.active_key_held
    {
        return Err("TECHNICAL_SETTLEMENT_CHANGED_DURING_COMMIT".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(settled)
}

struct Prepared {
    project: String,
    task: String,
    receipt: String,
    authorization_id: String,
    plan: PlanView,
    package: PackageView,
    source_hash: String,
    runtime: RuntimeCandidate,
    root: PathBuf,
    prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InstalledDependency {
    revision: delivery::VerifiedArtifactRevision,
    relative_uri: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DependencyInstallation {
    project_id: String,
    task_id: String,
    attempt_id: String,
    task_fence: i64,
    plan_hash: String,
    files: Vec<InstalledDependency>,
}

fn ordinary_file_metadata(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}

fn dependency_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.is_empty()
        || relative.contains('\\')
        || relative.contains(':')
        || relative.chars().any(char::is_control)
    {
        return Err("DEPENDENCY_PATH_INVALID".into());
    }
    let root_meta = std::fs::symlink_metadata(root).map_err(|e| e.to_string())?;
    if !ordinary_file_metadata(&root_meta) || !root_meta.is_dir() {
        return Err("DEPENDENCY_ROOT_NOT_ORDINARY".into());
    }
    let mut path = root.to_path_buf();
    let segments: Vec<_> = relative.split('/').collect();
    for (index, part) in segments.iter().enumerate() {
        if part.is_empty()
            || matches!(*part, "." | "..")
            || part.ends_with('.')
            || part.ends_with(' ')
        {
            return Err("DEPENDENCY_PATH_INVALID".into());
        }
        path.push(part);
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|e| format!("DEPENDENCY_PATH_UNAVAILABLE:{e}"))?;
        if !ordinary_file_metadata(&meta)
            || if index + 1 == segments.len() {
                !meta.is_file()
            } else {
                !meta.is_dir()
            }
        {
            return Err("DEPENDENCY_PATH_NOT_ORDINARY".into());
        }
    }
    let canonical = path.canonicalize().map_err(|e| e.to_string())?;
    if !canonical.starts_with(root.canonicalize().map_err(|e| e.to_string())?) {
        return Err("DEPENDENCY_PATH_ESCAPED".into());
    }
    Ok(path)
}

fn dependency_bytes(
    root: &Path,
    relative: &str,
    expected: &delivery::ArtifactEntry,
) -> Result<Vec<u8>, String> {
    use std::io::Read;
    const MAX_DEPENDENCY_FILE: u64 = 64 * 1024 * 1024;
    if expected.bytes > MAX_DEPENDENCY_FILE {
        return Err("DEPENDENCY_FILE_BUDGET".into());
    }
    let path = dependency_path(root, relative)?;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let file = options.open(&path).map_err(|e| e.to_string())?;
    let before = file.metadata().map_err(|e| e.to_string())?;
    if !ordinary_file_metadata(&before) || !before.is_file() || before.len() != expected.bytes {
        return Err("DEPENDENCY_FILE_CHANGED".into());
    }
    let mut data = Vec::new();
    file.take(MAX_DEPENDENCY_FILE + 1)
        .read_to_end(&mut data)
        .map_err(|e| e.to_string())?;
    let after = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if data.len() as u64 != expected.bytes
        || digest(&data) != expected.sha256
        || !ordinary_file_metadata(&after)
        || before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
        || dependency_path(root, relative)? != path
    {
        return Err("DEPENDENCY_FILE_CHANGED".into());
    }
    Ok(data)
}

fn producer_root(
    conn: &Connection,
    revision: &delivery::VerifiedArtifactRevision,
) -> Result<PathBuf, String> {
    let c = &revision.context;
    let root:String=conn.query_row("SELECT worktree FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND attemptId=?3 AND taskFence=?4 AND planHash=?5 AND unknownSideEffects=0 ORDER BY createdAt DESC,rowid DESC LIMIT 1",rusqlite::params![c.project_id,c.task_id,c.attempt_id,c.task_fence,c.plan_hash],|r|r.get(0)).map_err(|_|"DEPENDENCY_PRODUCER_RECEIPT_MISSING_OR_UNKNOWN")?;
    Ok(PathBuf::from(root))
}

fn install_dependencies(
    conn: &Connection,
    p: &Prepared,
    claim: &ClaimView,
    worktree: &Path,
) -> Result<DependencyInstallation, String> {
    use std::io::Write;
    let revisions = freeze_task_dependencies(conn, &p.project, &p.task)?;
    let mut installation = DependencyInstallation {
        project_id: p.project.clone(),
        task_id: p.task.clone(),
        attempt_id: claim.attempt_id.clone(),
        task_fence: claim.task_fence,
        plan_hash: p.plan.plan_hash.clone(),
        files: vec![],
    };
    if revisions.is_empty() {
        return Ok(installation);
    }
    assert_run_authority(conn, p, claim.task_fence)?;
    let directory = worktree.join(".nestcraft-dependencies");
    std::fs::create_dir(&directory)
        .map_err(|e| format!("DEPENDENCY_DIRECTORY_COLLISION_OR_UNAVAILABLE:{e}"))?;
    let mut total = 0u64;
    for revision in revisions {
        if revision.producer_story_id.is_empty()
            || !revision
                .producer_story_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("DEPENDENCY_STORY_SEGMENT_INVALID".into());
        }
        total = total
            .checked_add(revision.file.bytes)
            .ok_or("DEPENDENCY_TOTAL_BUDGET")?;
        if total > 256 * 1024 * 1024 || installation.files.len() >= 2048 {
            return Err("DEPENDENCY_TOTAL_BUDGET".into());
        }
        let source = producer_root(conn, &revision)?;
        let bytes = dependency_bytes(&source, &revision.file.relative_uri, &revision.file)?;
        let relative = format!(
            ".nestcraft-dependencies/{}/{}/{}",
            revision.producer_story_id, revision.artifact_key, revision.file.relative_uri
        );
        let destination = worktree.join(&relative);
        let mut parent = worktree.to_path_buf();
        for segment in relative.split('/').take(relative.split('/').count() - 1) {
            parent.push(segment);
            match std::fs::create_dir(&parent) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.to_string()),
            }
            let meta = std::fs::symlink_metadata(&parent).map_err(|e| e.to_string())?;
            if !ordinary_file_metadata(&meta) || !meta.is_dir() {
                return Err("DEPENDENCY_DESTINATION_NOT_ORDINARY".into());
            }
        }
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(|e| e.to_string())?;
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        let mut permissions = file.metadata().map_err(|e| e.to_string())?.permissions();
        permissions.set_readonly(true);
        file.set_permissions(permissions)
            .map_err(|e| e.to_string())?;
        drop(file);
        dependency_bytes(worktree, &relative, &revision.file)?;
        dependency_bytes(&source, &revision.file.relative_uri, &revision.file)?;
        installation.files.push(InstalledDependency {
            revision,
            relative_uri: relative,
        });
    }
    let manifest = serde_json::to_vec(&installation).map_err(|e| e.to_string())?;
    let path = directory.join("manifest.json");
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(&manifest)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    let mut perms = file.metadata().map_err(|e| e.to_string())?.permissions();
    perms.set_readonly(true);
    file.set_permissions(perms).map_err(|e| e.to_string())?;
    drop(file);
    conn.execute("UPDATE execution_worker_receipt SET dependencyJson=?1 WHERE id=?2 AND attemptId=?3 AND taskFence=?4",rusqlite::params![String::from_utf8(manifest).map_err(|e|e.to_string())?,p.receipt,claim.attempt_id,claim.task_fence]).map_err(|e|e.to_string())?;
    validate_task_dependency_files(conn, &p.project, &p.task)?;
    Ok(installation)
}

struct RuntimePublishedInputs<'a> {
    conn: &'a Connection,
    store: &'a publications::PublicationStore,
    bound: &'a publications::BoundProject,
    project: &'a str,
    consumer_snapshot: Option<publications::ValidatedConsumerSnapshot<'a>>,
}
impl<'a> RuntimePublishedInputs<'a> {
    fn new(
        conn: &'a Connection,
        store: &'a publications::PublicationStore,
        bound: &'a publications::BoundProject,
        project: &'a str,
    ) -> Result<Self, String> {
        if project.is_empty() {
            return Err("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED".into());
        }
        Ok(Self {
            conn,
            store,
            bound,
            project,
            consumer_snapshot: None,
        })
    }
    fn with_consumer_snapshot(
        mut self,
        snapshot: publications::ValidatedConsumerSnapshot<'a>,
    ) -> Self {
        self.consumer_snapshot = Some(snapshot);
        self
    }
}
impl PublicationHost for RuntimePublishedInputs<'_> {
    fn check_selection(
        &self,
        project: &str,
        required: &super::published_inputs::RequiredInput,
        selection: &publications::PublishedInputSelection,
    ) -> Result<(), String> {
        if project != self.project
            || selection.successor_story_id != required.successor_story
            || selection.predecessor_story_id != required.predecessor_story
            || selection.artifact_key != required.artifact_key
        {
            return Err("PUBLISHED_SELECTION_EXTRA".into());
        }
        let summary = publications::check_publication_selection(
            self.conn, self.store, self.bound, selection,
        )?;
        if summary.producer_feature_id != required.producer_feature
            || summary.declaration_hash != required.declaration_hash
        {
            return Err("CONSUMER_SOURCE_CHANGED".into());
        }
        Ok(())
    }
    fn validate_frozen(
        &self,
        binding: &RunBinding,
        input: &publications::FrozenPublishedInput,
    ) -> Result<(), String> {
        if binding.project_id != self.project
            || input.project_id != binding.project_id
            || input.consumer_task_id != binding.task_id
            || input.consumer_plan_hash != binding.plan_hash
            || input.consumer_authorization_id != binding.authorization_id
        {
            return Err("DEPENDENCY_INSTALLATION_STALE".into());
        }
        let current = publications::validate_published_consumption_with_snapshot(
            self.conn,
            self.store,
            self.bound,
            &binding.task_id,
            &binding.plan_hash,
            &input.frozen_input_hash,
            self.consumer_snapshot.as_ref(),
        )?;
        if current.valid {
            Ok(())
        } else {
            Err(current
                .blockers
                .first()
                .map(|b| b.code.clone())
                .unwrap_or_else(|| "PUBLICATION_UNAVAILABLE".into()))
        }
    }
    fn read_chunk(
        &self,
        binding: &RunBinding,
        input: &publications::FrozenPublishedInput,
        file: &str,
        offset: u64,
        length: u64,
    ) -> Result<publications::VerifiedChunk, String> {
        self.validate_frozen(binding, input)?;
        publications::read_published_artifact(
            self.conn,
            self.store,
            self.bound,
            &input.publication.publication_id,
            &input.publication.publication_hash,
            &input.publication.revision_id,
            file,
            offset,
            length,
        )
    }
}

struct RuntimeLiveInputs<'a> {
    conn: &'a Connection,
}
impl LiveHost for RuntimeLiveInputs<'_> {
    fn validate(
        &self,
        b: &RunBinding,
        r: &delivery::VerifiedArtifactRevision,
    ) -> Result<(), String> {
        if r.context.project_id != b.project_id {
            return Err("DEPENDENCY_PROJECT_CHANGED".into());
        }
        if delivery::resolve_verified_artifact(
            self.conn,
            &b.project_id,
            &r.context.task_id,
            &r.artifact_key,
            Some(&r.revision_id),
        )? != *r
        {
            return Err("DEPENDENCY_REVISION_CHANGED_NEW_PLAN_REQUIRED".into());
        }
        Ok(())
    }
    fn read(
        &self,
        b: &RunBinding,
        r: &delivery::VerifiedArtifactRevision,
    ) -> Result<Vec<u8>, String> {
        self.validate(b, r)?;
        dependency_bytes(&producer_root(self.conn, r)?, &r.file.relative_uri, &r.file)
    }
}

pub(super) fn published_task_inputs(
    conn: &Connection,
    project: &str,
    task_id: &str,
) -> Result<
    (
        Vec<super::published_inputs::RequiredInput>,
        Vec<publications::PublishedInputSelection>,
    ),
    String,
> {
    let task = read_task(conn, project, task_id)?;
    let feature = task
        .feature_id
        .as_deref()
        .ok_or("PUBLISHED_CONSUMER_FEATURE_UNBOUND")?;
    let root = authority::project_root(conn, project)?;
    let manifest = crate::commands::projects::compile_feature_manifest(&root, feature)?;
    let mut execute = BTreeSet::new();
    let mut stmt = conn
        .prepare(
            "SELECT storyId FROM execution_task WHERE projectId=?1 AND batchId=?2 ORDER BY storyId",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![project, task.batch_id], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        execute.insert(row.map_err(|e| e.to_string())?);
    }
    let required = super::published_input_sources::resolve(&root, &manifest, &execute)?
        .into_iter()
        .filter(|r| r.successor_story == task.story_id && !r.live_in_this_batch)
        .collect();
    let selections = published_input_ledger::task_selections(conn, project, task_id)?;
    Ok((required, selections))
}

type PublicationInputs = (
    Vec<super::published_inputs::RequiredInput>,
    Vec<publications::PublishedInputSelection>,
);

fn exact_task_publication_inputs(
    conn: &Connection,
    task: &TaskView,
) -> Result<Option<PublicationInputs>, String> {
    let project = &task.project_id;
    let task_id = &task.id;
    let digest: String = conn
        .query_row(
            "SELECT requestDigest FROM execution_batch WHERE projectId=?1 AND id=?2",
            rusqlite::params![project, task.batch_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let published_batch = digest.starts_with(super::dispatch_preparation::PUBLISHED_DIGEST_PREFIX);
    let saved = published_input_ledger::task_selections(conn, project, task_id)?;
    if !published_batch {
        return if saved.is_empty() {
            Ok(None)
        } else {
            Err("PUBLISHED_SELECTION_SET_CHANGED".into())
        };
    }
    let has_manifest = dispatch_preparation::task_has_published_manifest(conn, project, task_id)?;
    let (required, selections) = published_task_inputs(conn, project, task_id)?;
    if required.is_empty() && selections.is_empty() && !has_manifest {
        return Ok(None);
    }
    if required.is_empty() || !has_manifest {
        return Err("PUBLISHED_SELECTION_EXTRA".into());
    }
    if selections.is_empty() {
        return Err("PUBLISHED_SELECTION_MISSING".into());
    }
    Ok(Some((required, selections)))
}

fn validated_publication_selection(
    conn: &Connection,
    task: &TaskView,
    inputs: &PublicationInputs,
    host: &RuntimePublishedInputs<'_>,
) -> Result<String, String> {
    let project = &task.project_id;
    let selection_hash =
        super::published_inputs::validate_selections(host, project, &inputs.0, &inputs.1)?;
    if published_input_ledger::task_binding(conn, project, &task.id)?.as_deref()
        != Some(&selection_hash)
    {
        return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
    }
    Ok(selection_hash)
}

fn publication_launch_mode(conn: &Connection, task: &TaskView) -> Result<LaunchMode, String> {
    let Some(inputs) = exact_task_publication_inputs(conn, task)? else {
        return Ok(LaunchMode::LegacyNoMcp);
    };
    let store = publications::PublicationStore::open(&publication_store_root()?, false)?;
    let bound = publications::host::for_consumer(conn, &task.project_id, &task.id)?;
    let host = RuntimePublishedInputs::new(conn, &store, &bound, &task.project_id)?;
    validated_publication_selection(conn, task, &inputs, &host)?;
    Ok(LaunchMode::FrozenPublicationRead)
}

fn install_published_dependencies(
    host_context: &impl WorkerHost,
    conn: &Connection,
    p: &Prepared,
    claim: &ClaimView,
    worktree: &Path,
) -> Result<Option<InstalledGuard>, String> {
    let task = read_task(conn, &p.project, &p.task)?;
    let Some(inputs) = exact_task_publication_inputs(conn, &task)? else {
        return Ok(None);
    };
    let manifest = assert_run_authority_manifest(conn, p, claim.task_fence)?;
    let validated_package = published_input_ledger::ValidatedPackageSnapshot {
        package_id: &p.package.id,
        package_revision: p.package.revision,
        package_hash: &p.package.package_hash,
        manifest: &manifest,
    };
    let store =
        publications::PublicationStore::open(&host_context.publication_store_root()?, false)?;
    let bound = publications::host::for_consumer(conn, &p.project, &p.task)?;
    let host = RuntimePublishedInputs::new(conn, &store, &bound, &p.project)?
        .with_consumer_snapshot(publications::ValidatedConsumerSnapshot {
            project_id: &p.project,
            task_id: &p.task,
            package_id: &p.package.id,
            package_revision: p.package.revision,
            manifest: &manifest,
        });
    let selection_hash = validated_publication_selection(conn, &task, &inputs, &host)?;
    let binding = RunBinding {
        project_id: p.project.clone(),
        task_id: p.task.clone(),
        attempt_id: claim.attempt_id.clone(),
        task_fence: claim.task_fence,
        plan_hash: p.plan.plan_hash.clone(),
        authorization_id: p.authorization_id.clone(),
        selection_hash,
        source_manifest_hash: p.source_hash.clone(),
    };
    let resolver = TrustedFrozenResolver {
        conn,
        store: &store,
        bound: &bound,
        task: &p.task,
        plan: &p.plan.plan_hash,
    };
    let frozen = inputs
        .1
        .iter()
        .map(|s| resolver.freeze(s))
        .collect::<Result<Vec<_>, _>>()?;
    let live = freeze_task_dependencies(conn, &p.project, &p.task)?;
    let gate = published_input_ledger::ExactRunGate::new(
        conn,
        binding.clone(),
        live.clone(),
        frozen.clone(),
        Some(validated_package),
    );
    published_input_ledger::install_for_worker(
        conn,
        &p.receipt,
        worktree,
        binding,
        live,
        frozen,
        &RuntimeLiveInputs { conn },
        &host,
        &gate,
    )
    .map(Some)
}

/// Millisecond-scale DB invalidation pre-check before any manifest compile or
/// CAS verification: checks fence/attempt, stopRequested, unknownSideEffects,
/// stopPending/finalBlocked, latest plan, original user/task authorization,
/// and the publication revocation ledger. Never caches across polls.
fn fast_check_installation_invalidation(
    conn: &Connection,
    installation: &super::published_inputs::Installation,
) -> Result<(), String> {
    let binding = &installation.binding;
    let task = read_task(conn, &binding.project_id, &binding.task_id)?;
    if task.fencing_token != binding.task_fence
        || task.current_attempt_id.as_deref() != Some(&binding.attempt_id)
    {
        return Err("DEPENDENCY_FENCE_CHANGED".into());
    }
    let receipt_flags: Option<(bool, bool)> = conn
        .query_row(
            "SELECT stopRequested<>0,unknownSideEffects<>0 FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND attemptId=?3 AND taskFence=?4 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
            rusqlite::params![
                binding.project_id,
                binding.task_id,
                binding.attempt_id,
                binding.task_fence
            ],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((stop_requested, unknown)) = receipt_flags {
        if stop_requested {
            return Err("STOP_REQUESTED_OR_FENCE_LOST".into());
        }
        if unknown {
            return Err("DEPENDENCY_RECEIPT_CHANGED".into());
        }
    }
    if task.stop_pending || task.final_blocked {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let latest_plan: Option<String> = conn
        .query_row(
            "SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
            rusqlite::params![binding.project_id, binding.task_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(latest_plan) = latest_plan else {
        return Err("PLAN_REMOVED".into());
    };
    if latest_plan != binding.plan_hash {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    let latest_auth: Option<(String, String, String, Option<i64>)> = conn
        .query_row(
            "SELECT id,source,scope,expiresAt FROM execution_plan_authorization WHERE projectId=?1 AND planHash=?2 AND revokedAt IS NULL ORDER BY createdAt DESC,rowid DESC LIMIT 1",
            rusqlite::params![binding.project_id, binding.plan_hash],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let now = now_ms();
    match latest_auth {
        Some((id, source, scope, expires_at))
            if source == "user"
                && scope == "task"
                && expires_at.map(|at| at > now).unwrap_or(true) =>
        {
            if id != binding.authorization_id {
                return Err("DEPENDENCY_CONSUMER_AUTHORIZATION_REVOKED".into());
            }
        }
        _ => return Err("AUTHORIZATION_REVOKED_OR_PLAN_CHANGED".into()),
    }
    let mut seen_publications = BTreeSet::new();
    for file in &installation.files {
        if let super::published_inputs::InstalledInput::Published { frozen, .. } = file {
            if seen_publications.insert(frozen.publication.publication_id.as_str()) {
                let is_revoked: bool = conn
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM execution_artifact_publication_event WHERE projectId=?1 AND publicationId=?2 AND type='revoked')",
                        rusqlite::params![binding.project_id, frozen.publication.publication_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if is_revoked {
                    return Err("PUBLICATION_REVOKED".into());
                }
            }
        }
    }
    Ok(())
}

/// In-poll consumer declaration verification reusing the fresh consumer
/// manifest compiled moments earlier in this exact poll tick. Launch and
/// post-exit terminal checks still run the full `published_task_inputs` pass.
fn validate_consumer_poll_sources(
    conn: &Connection,
    project: &str,
    task_id: &str,
    manifest: &crate::commands::projects::RequirementFeatureManifest,
) -> Result<Vec<publications::PublishedInputSelection>, String> {
    let task = read_task(conn, project, task_id)?;
    let feature = task
        .feature_id
        .as_deref()
        .ok_or("PUBLISHED_CONSUMER_FEATURE_UNBOUND")?;
    if manifest.feature_id != feature || !manifest.complete || !manifest.ready {
        return Err("DISPATCH_DEPENDENCY_MANIFEST_NOT_READY".into());
    }
    let mut execute = BTreeSet::new();
    let mut stmt = conn
        .prepare(
            "SELECT storyId FROM execution_task WHERE projectId=?1 AND batchId=?2 ORDER BY storyId",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params![project, task.batch_id], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        execute.insert(row.map_err(|e| e.to_string())?);
    }
    let local: BTreeSet<String> = manifest
        .stories
        .iter()
        .map(|s| {
            s.node
                .as_ref()
                .map(|n| n.entity_id.clone())
                .ok_or_else(|| "STORY_SOURCE_INVALID".to_string())
        })
        .collect::<Result<_, _>>()?;
    if !execute.is_subset(&local) {
        return Err("STORY_OUTSIDE_FEATURE_OR_MISSING".into());
    }
    let mut seen = BTreeSet::new();
    let mut has_published_dep = false;
    for source in &manifest.stories {
        let successor = &source
            .node
            .as_ref()
            .ok_or("STORY_SOURCE_INVALID")?
            .entity_id;
        for scenario in &source.scenarios {
            for dep in &scenario.artifact_dependencies {
                if !seen.insert((
                    successor.as_str(),
                    dep.predecessor_story_id.as_str(),
                    dep.artifact_key.as_str(),
                )) {
                    return Err("DISPATCH_DEPENDENCY_DUPLICATE".into());
                }
                if dep
                    .expected_revision
                    .as_ref()
                    .is_some_and(|h| !super::published_inputs::valid_hash(h))
                {
                    return Err("DISPATCH_DEPENDENCY_REVISION_INVALID".into());
                }
                let live_in_this_batch = local.contains(&dep.predecessor_story_id)
                    && execute.contains(&dep.predecessor_story_id);
                if successor == &task.story_id && !live_in_this_batch {
                    has_published_dep = true;
                }
            }
        }
    }
    let selections = published_input_ledger::task_selections(conn, project, task_id)?;
    if !has_published_dep || selections.is_empty() {
        return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
    }
    Ok(selections)
}

/// Re-resolve the complete current source and exact persisted selection before
/// every launch/poll/exit checkpoint, then validate the pinned installation.
fn recheck_published_worker_inputs(
    conn: &Connection,
    guard: &InstalledGuard,
    store_root: &Path,
    validated_package: Option<published_input_ledger::ValidatedPackageSnapshot<'_>>,
    resolve_producer_sources: bool,
) -> Result<(), String> {
    fast_check_installation_invalidation(conn, &guard.installation)?;
    let binding = &guard.installation.binding;
    let selections = match (resolve_producer_sources, validated_package) {
        (false, Some(validated)) => validate_consumer_poll_sources(
            conn,
            &binding.project_id,
            &binding.task_id,
            validated.manifest,
        )?,
        _ => {
            let (required, selections) =
                published_task_inputs(conn, &binding.project_id, &binding.task_id)?;
            if required.is_empty() || selections.is_empty() {
                return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
            }
            selections
        }
    };
    let store = publications::PublicationStore::open(store_root, false)?;
    let bound = publications::host::for_consumer(conn, &binding.project_id, &binding.task_id)?;
    let mut host = RuntimePublishedInputs::new(conn, &store, &bound, &binding.project_id)?;
    if let Some(validated) = validated_package {
        host = host.with_consumer_snapshot(publications::ValidatedConsumerSnapshot {
            project_id: &binding.project_id,
            task_id: &binding.task_id,
            package_id: validated.package_id,
            package_revision: validated.package_revision,
            manifest: validated.manifest,
        });
    }
    // Selection/acknowledgement was checked before freeze; current archive
    // validity is checked by the frozen 020 token. Cleanup after a current
    // input was frozen must not require a new acknowledgement mid-run.
    let selection_hash = super::published_inputs::selection_hash(&binding.project_id, &selections)?;
    if selection_hash != binding.selection_hash
        || published_input_ledger::task_binding(conn, &binding.project_id, &binding.task_id)?
            .as_deref()
            != Some(&selection_hash)
    {
        return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
    }
    let live = guard
        .installation
        .files
        .iter()
        .filter_map(|f| match f {
            super::published_inputs::InstalledInput::Live { revision, .. } => {
                Some(revision.clone())
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    let mut frozen = Vec::new();
    for file in &guard.installation.files {
        if let super::published_inputs::InstalledInput::Published { frozen: input, .. } = file {
            if !frozen.iter().any(|v: &publications::FrozenPublishedInput| {
                v.frozen_input_hash == input.frozen_input_hash
            }) {
                frozen.push(input.clone());
            }
        }
    }
    let gate = published_input_ledger::ExactRunGate::new(
        conn,
        binding.clone(),
        live.clone(),
        frozen,
        validated_package,
    );
    guard.recheck(&RuntimeLiveInputs { conn }, &host, &gate)
}

fn validate_v2_receipt(
    conn: &Connection,
    project: &str,
    task: &str,
    receipt: &str,
) -> Result<(), String> {
    let store_root = publication_store_root()?;
    validate_v2_receipt_at(conn, project, task, receipt, &store_root)
}

fn validate_v2_receipt_at(
    conn: &Connection,
    project: &str,
    task: &str,
    receipt: &str,
    store_root: &Path,
) -> Result<(), String> {
    load_v2_receipt_at(conn, project, task, receipt, store_root)?;
    Ok(())
}

pub(super) fn load_v2_receipt_at(
    conn: &Connection,
    project: &str,
    task: &str,
    receipt: &str,
    store_root: &Path,
) -> Result<InstalledGuard, String> {
    let (root,text,attempt,fence,plan,source):(String,String,String,i64,String,String)=conn.query_row("SELECT worktree,dependencyJson,attemptId,taskFence,planHash,sourceManifestHash FROM execution_worker_receipt WHERE id=?1 AND projectId=?2 AND taskId=?3 AND unknownSideEffects=0 AND stopRequested=0",rusqlite::params![receipt,project,task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(|_|"DEPENDENCY_INSTALLATION_MISSING")?;
    if text.len() > 4 * 1024 * 1024 {
        return Err("DEPENDENCY_MANIFEST_BUDGET".into());
    }
    let installation: super::published_inputs::Installation =
        serde_json::from_str(&text).map_err(|_| "DEPENDENCY_INSTALLATION_INVALID")?;
    if installation.schema_version != 2 {
        return Err("DEPENDENCY_SCHEMA_UNSUPPORTED".into());
    }
    let binding = &installation.binding;
    if binding.project_id != project
        || binding.task_id != task
        || binding.attempt_id != attempt
        || binding.task_fence != fence
        || binding.plan_hash != plan
        || binding.source_manifest_hash != source
    {
        return Err("DEPENDENCY_INSTALLATION_STALE".into());
    }
    fast_check_installation_invalidation(conn, &installation)?;
    let (required, selections) = published_task_inputs(conn, project, task)?;
    if required.is_empty() || selections.is_empty() {
        return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
    }
    let task_view = read_task(conn, project, task)?;
    let package = current_confirmed_task_package(conn, &task_view)?;
    let manifest = authority::validate_package(conn, project, &package.id, package.revision)?;
    if manifest.manifest_hash != binding.source_manifest_hash {
        return Err("CONSUMER_SOURCE_CHANGED".into());
    }
    let validated_package = published_input_ledger::ValidatedPackageSnapshot {
        package_id: &package.id,
        package_revision: package.revision,
        package_hash: &package.package_hash,
        manifest: &manifest,
    };
    let store = publications::PublicationStore::open(store_root, false)?;
    let bound = publications::host::for_consumer(conn, project, task)?;
    let host = RuntimePublishedInputs::new(conn, &store, &bound, project)?.with_consumer_snapshot(
        publications::ValidatedConsumerSnapshot {
            project_id: project,
            task_id: task,
            package_id: &package.id,
            package_revision: package.revision,
            manifest: &manifest,
        },
    );
    // Selection/acknowledgement was checked before freeze; current archive
    // validity is checked by the frozen 020 token. Cleanup after a current
    // input was frozen must not require a new acknowledgement mid-run.
    let selection_hash = super::published_inputs::selection_hash(&binding.project_id, &selections)?;
    if binding.selection_hash != selection_hash
        || published_input_ledger::task_binding(conn, project, task)?.as_deref()
            != Some(&selection_hash)
    {
        return Err("PUBLISHED_SELECTION_SET_CHANGED".into());
    }
    let live = installation
        .files
        .iter()
        .filter_map(|f| match f {
            super::published_inputs::InstalledInput::Live { revision, .. } => {
                Some(revision.clone())
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    let mut frozen = Vec::new();
    for file in &installation.files {
        if let super::published_inputs::InstalledInput::Published { frozen: input, .. } = file {
            if !frozen.iter().any(|v: &publications::FrozenPublishedInput| {
                v.frozen_input_hash == input.frozen_input_hash
            }) {
                frozen.push(input.clone());
            }
        }
    }
    let gate = published_input_ledger::ExactRunGate::new(
        conn,
        binding.clone(),
        live.clone(),
        frozen,
        Some(validated_package),
    );
    super::published_inputs::InstalledGuard::load(
        Path::new(&root),
        text.as_bytes(),
        &RuntimeLiveInputs { conn },
        &host,
        &gate,
    )
}

fn check_worker_dependency_binding(
    conn: &Connection,
    p: &Prepared,
    claim: &ClaimView,
    guard: &InstalledGuard,
) -> Result<(), String> {
    let binding = &guard.installation.binding;
    if binding.project_id != p.project
        || binding.task_id != p.task
        || binding.attempt_id != claim.attempt_id
        || binding.task_fence != claim.task_fence
        || binding.plan_hash != p.plan.plan_hash
        || binding.authorization_id != p.authorization_id
        || binding.source_manifest_hash != p.source_hash
    {
        return Err("DEPENDENCY_INSTALLATION_STALE".into());
    }
    let manifest =
        std::str::from_utf8(&guard.manifest).map_err(|_| "DEPENDENCY_INSTALLATION_INVALID")?;
    let receipt_binding:(Option<String>,Option<String>,Option<i64>,String,bool)=conn.query_row(
        "SELECT dependencyJson,attemptId,taskFence,planHash,unknownSideEffects<>0 FROM execution_worker_receipt WHERE id=?1 AND projectId=?2 AND taskId=?3",
        rusqlite::params![p.receipt,p.project,p.task],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).map_err(|_|"DEPENDENCY_RECEIPT_CHANGED")?;
    if receipt_binding.0.as_deref() != Some(manifest)
        || receipt_binding.1.as_deref() != Some(claim.attempt_id.as_str())
        || receipt_binding.2 != Some(claim.task_fence)
        || receipt_binding.3 != p.plan.plan_hash
        || receipt_binding.4
    {
        return Err("DEPENDENCY_RECEIPT_CHANGED".into());
    }
    ensure_not_stopped_before_spawn(conn, &p.receipt)
}

fn validate_worker_dependencies(
    host_context: &impl WorkerHost,
    conn: &Connection,
    p: &Prepared,
    claim: &ClaimView,
    guard: Option<&InstalledGuard>,
) -> Result<(), String> {
    if let Some(guard) = guard {
        check_worker_dependency_binding(conn, p, claim, guard)?;
        fast_check_installation_invalidation(conn, &guard.installation)?;
        let manifest = assert_run_authority_manifest(conn, p, claim.task_fence)?;
        let validated_package = published_input_ledger::ValidatedPackageSnapshot {
            package_id: &p.package.id,
            package_revision: p.package.revision,
            package_hash: &p.package.package_hash,
            manifest: &manifest,
        };
        recheck_published_worker_inputs(
            conn,
            guard,
            &host_context.publication_store_root()?,
            Some(validated_package),
            true,
        )
    } else {
        validate_task_dependency_files(conn, &p.project, &p.task)
    }
}

fn validate_worker_dependencies_in_poll(
    host_context: &impl WorkerHost,
    conn: &Connection,
    p: &Prepared,
    claim: &ClaimView,
    guard: Option<&InstalledGuard>,
    manifest: &crate::commands::projects::RequirementFeatureManifest,
) -> Result<(), String> {
    if let Some(guard) = guard {
        check_worker_dependency_binding(conn, p, claim, guard)?;
        let validated_package = published_input_ledger::ValidatedPackageSnapshot {
            package_id: &p.package.id,
            package_revision: p.package.revision,
            package_hash: &p.package.package_hash,
            manifest,
        };
        recheck_published_worker_inputs(
            conn,
            guard,
            &host_context.publication_store_root()?,
            Some(validated_package),
            false,
        )
    } else {
        validate_task_dependency_files(conn, &p.project, &p.task)
    }
}

/// Host identity is re-proven from the actual current attempt and pinned
/// installation. A receipt locator alone never creates execution authority.
fn recheck_consumer_run(
    conn: &Connection,
    receipt: &str,
    feature: &str,
    run: &RunBinding,
    store_root: &Path,
    preparing: bool,
) -> Result<(), String> {
    recheck_consumer_run_live(conn, receipt, feature, run, preparing)?;
    let checked = load_v2_receipt_at(conn, &run.project_id, &run.task_id, receipt, store_root)?;
    if checked.installation.binding != *run {
        return Err("EXECUTION_SCOPE_NOT_AUTHORIZED".into());
    }
    Ok(())
}

/// Dynamic authority is never memoized, including within a synchronous read.
/// The scoped transport checks the full installed material on both boundaries.
fn recheck_consumer_run_live(
    conn: &Connection,
    receipt: &str,
    feature: &str,
    run: &RunBinding,
    preparing: bool,
) -> Result<(), String> {
    let task = read_task(conn, &run.project_id, &run.task_id)?;
    if task.feature_id.as_deref() != Some(feature)
        || task.fencing_token != run.task_fence
        || task.current_attempt_id.as_deref() != Some(&run.attempt_id)
        || task.stop_pending
        || task.final_blocked
        || !task.active_key_held
        || !(task.status == "running" || (preparing && task.status == "preparing"))
    {
        return Err("EXECUTION_SCOPE_NOT_AUTHORIZED".into());
    }
    let active:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_worker_receipt w
        JOIN execution_attempt a ON a.id=w.attemptId AND a.projectId=w.projectId AND a.taskId=w.taskId AND a.taskFence=w.taskFence
        WHERE w.id=?1 AND w.projectId=?2 AND w.taskId=?3 AND w.attemptId=?4 AND w.taskFence=?5
        AND w.planHash=?6 AND w.sourceManifestHash=?7 AND w.stopRequested=0 AND w.unknownSideEffects=0
        AND a.ownerId=w.id AND a.runnerEpoch=w.id AND a.leaseUntil>?8 AND ((w.state='running' AND a.status='running')
          OR (?9 AND w.state='launching' AND a.status='claimed')))",
        rusqlite::params![receipt,run.project_id,run.task_id,run.attempt_id,run.task_fence,run.plan_hash,run.source_manifest_hash,now_ms(),preparing],|r|r.get(0)).map_err(|_|"EXECUTION_SCOPE_NOT_AUTHORIZED")?;
    if !active {
        return Err("EXECUTION_SCOPE_NOT_AUTHORIZED".into());
    }
    let current = plan_status_for_task(conn, &run.project_id, &run.task_id, now_ms())?
        .ok_or("CONSUMER_PLAN_STALE")?;
    if !current.ready
        || current.plan.plan_hash != run.plan_hash
        || !current.authorization.as_ref().is_some_and(|a| {
            a.id == run.authorization_id && a.source == "user" && a.scope == "task"
        })
    {
        return Err("CONSUMER_PLAN_STALE".into());
    }
    ensure_approvals_cleared(conn, &run.project_id, &run.plan_hash, now_ms())?;
    Ok(())
}

fn lock_dependency_files(
    root: &Path,
    installation: &DependencyInstallation,
) -> Result<Vec<std::fs::File>, String> {
    if installation.files.is_empty() {
        return Ok(vec![]);
    }
    let mut locks = Vec::new();
    for relative in installation
        .files
        .iter()
        .map(|item| item.relative_uri.as_str())
        .chain(std::iter::once(".nestcraft-dependencies/manifest.json"))
    {
        let path = dependency_path(root, relative)?;
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1);
        }
        locks.push(
            options
                .open(path)
                .map_err(|e| format!("DEPENDENCY_LOCK_FAILED:{e}"))?,
        );
    }
    Ok(locks)
}

/// Host-only delivery hook: rechecks the immutable revision and physical copy.
/// This does not grant authorization, change status, or replace a dependency.
pub fn validate_task_dependency_files(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<(), String> {
    // V2 publication-only consumers have no live graph edge. Detect the
    // versioned receipt before the legacy zero-edge shortcut so their frozen
    // CAS input is still checked at every existing worker checkpoint.
    let published_task = published_input_ledger::task_binding(conn, project, task)?.is_some()
        || dispatch_preparation::task_has_published_manifest(conn, project, task)?;
    let receipt_table: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('execution_worker_receipt') WHERE name='dependencyJson')",
        [], |r| r.get(0),
    ).map_err(|e| e.to_string())?;
    let latest_receipt: Option<(String, Option<String>, bool)> = if receipt_table {
        conn.query_row(
        "SELECT id,dependencyJson,unknownSideEffects<>0 FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
        rusqlite::params![project,task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional().map_err(|e|e.to_string())?
    } else {
        None
    };
    if let Some((receipt, Some(text), unknown)) = latest_receipt.as_ref() {
        if *unknown {
            return Err("DEPENDENCY_INSTALLATION_UNKNOWN".into());
        }
        let value: Value =
            serde_json::from_str(text).map_err(|_| "DEPENDENCY_INSTALLATION_INVALID")?;
        match value.get("schemaVersion") {
            Some(version) if version.as_u64() == Some(2) => {
                return validate_v2_receipt(conn, project, task, receipt)
            }
            Some(_) => return Err("DEPENDENCY_SCHEMA_UNSUPPORTED".into()),
            None => {}
        }
    }
    if published_task {
        return Err("DEPENDENCY_INSTALLATION_MISSING".into());
    }
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM execution_dependency WHERE successorTaskId=?1",
            [task],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if count == 0 {
        // A removed graph must not turn an already installed consumer into an
        // ordinary no-dependency task. Legacy no-dependency receipts have NULL.
        let mut stmt = conn
            .prepare("PRAGMA table_info(execution_worker_receipt)")
            .map_err(|e| e.to_string())?;
        let columns = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if columns.iter().any(|name| name == "dependencyJson") {
            let installed:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND dependencyJson IS NOT NULL)",rusqlite::params![project,task],|r|r.get(0)).map_err(|e|e.to_string())?;
            if installed {
                return Err("DEPENDENCY_EDGES_REMOVED_AFTER_INSTALLATION".into());
            }
        }
        return Ok(());
    }
    let (root,manifest,attempt,fence,plan):(String,Option<String>,Option<String>,Option<i64>,String)=conn.query_row("SELECT worktree,dependencyJson,attemptId,taskFence,planHash FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND unknownSideEffects=0 ORDER BY createdAt DESC,rowid DESC LIMIT 1",rusqlite::params![project,task],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).map_err(|_|"DEPENDENCY_INSTALLATION_MISSING")?;
    let text = manifest.ok_or("DEPENDENCY_INSTALLATION_MISSING")?;
    let installation: DependencyInstallation =
        serde_json::from_str(&text).map_err(|_| "DEPENDENCY_INSTALLATION_INVALID")?;
    let current = read_task(conn, project, task)?;
    let latest:String=conn.query_row("SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",rusqlite::params![project,task],|r|r.get(0)).map_err(|e|e.to_string())?;
    if installation.project_id != project
        || installation.task_id != task
        || Some(&installation.attempt_id) != attempt.as_ref()
        || Some(installation.task_fence) != fence
        || installation.task_fence != current.fencing_token
        || current.current_attempt_id != attempt
        || installation.plan_hash != plan
        || latest != plan
        || installation.files.len() as i64 != count
    {
        return Err("DEPENDENCY_INSTALLATION_STALE".into());
    }
    let authorized:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_plan_authorization WHERE projectId=?1 AND planHash=?2 AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?3))",rusqlite::params![project,plan,now_ms()],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !authorized {
        return Err("DEPENDENCY_CONSUMER_AUTHORIZATION_REVOKED".into());
    }
    let pkg = current_confirmed_task_package(conn, &current)?;
    authority::validate_package(conn, project, &pkg.id, pkg.revision)?;
    let root = PathBuf::from(root);
    let expected_manifest = delivery::ArtifactEntry {
        relative_uri: ".nestcraft-dependencies/manifest.json".into(),
        sha256: digest(text.as_bytes()),
        bytes: text.len() as u64,
    };
    dependency_bytes(&root, &expected_manifest.relative_uri, &expected_manifest)?;
    let mut seen = std::collections::BTreeSet::new();
    for installed in &installation.files {
        let revision = &installed.revision;
        if !seen.insert((&revision.context.task_id, &revision.artifact_key)) {
            return Err("DEPENDENCY_INSTALLATION_DUPLICATE".into());
        }
        let (expected,payload):(Option<String>,String)=conn.query_row("SELECT expectedRevision,payloadJson FROM execution_artifact_consumption WHERE projectId=?1 AND consumerTaskId=?2 AND consumerPlanHash=?3 AND predecessorTaskId=?4 AND artifactKey=?5",rusqlite::params![project,task,plan,revision.context.task_id,revision.artifact_key],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"DEPENDENCY_CONSUMPTION_MISSING")?;
        if serde_json::from_str::<delivery::VerifiedArtifactRevision>(&payload)
            .map_err(|_| "DEPENDENCY_CONSUMPTION_INVALID")?
            != *revision
        {
            return Err("DEPENDENCY_CONSUMPTION_CHANGED".into());
        }
        let edge:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_dependency WHERE projectId=?1 AND predecessorTaskId=?2 AND successorTaskId=?3 AND requiredArtifactKey=?4 AND expectedRevision IS ?5)",rusqlite::params![project,revision.context.task_id,task,revision.artifact_key,expected],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !edge {
            return Err("DEPENDENCY_EDGE_CHANGED".into());
        }
        if delivery::resolve_verified_artifact(
            conn,
            project,
            &revision.context.task_id,
            &revision.artifact_key,
            expected.as_deref(),
        )? != *revision
        {
            return Err("DEPENDENCY_REVISION_CHANGED_NEW_PLAN_REQUIRED".into());
        }
        let exact = format!(
            ".nestcraft-dependencies/{}/{}/{}",
            revision.producer_story_id, revision.artifact_key, revision.file.relative_uri
        );
        if installed.relative_uri != exact {
            return Err("DEPENDENCY_INSTALLATION_PATH_CHANGED".into());
        }
        dependency_bytes(&root, &installed.relative_uri, &revision.file)?;
    }
    Ok(())
}

fn preflight(conn: &Connection, project: &str, task_id: &str) -> Result<Prepared, String> {
    let task = read_task(conn, project, task_id)?;
    if task.stop_pending || task.final_blocked {
        return Err("TASK_STOP_PENDING：任务需先对账".into());
    }
    let check = plan_status_for_task(conn, project, task_id, now_ms())?.ok_or("PLAN_MISSING")?;
    if !check.ready {
        return Err(format!("PLAN_BLOCKED：{}", check.blockers.join(",")));
    }
    if !check
        .authorization
        .as_ref()
        .is_some_and(|auth| auth.source == "user" && auth.scope == "task")
    {
        return Err("TRUSTED_TASK_AUTHORIZATION_REQUIRED".into());
    }
    let authorization_id = check
        .authorization
        .as_ref()
        .map(|authorization| authorization.id.clone())
        .ok_or("TRUSTED_TASK_AUTHORIZATION_REQUIRED")?;
    ensure_approvals_cleared(conn, project, &check.plan.plan_hash, now_ms())?;
    let provider: String = conn.query_row("SELECT providerId FROM execution_runtime_binding WHERE projectId=?1 AND planId=?2 AND planHash=?3", rusqlite::params![project,check.plan.id,check.plan.plan_hash], |r| r.get(0))
        .map_err(|_| "RUNTIME_NOT_FROZEN：需要可信宿主冻结运行时，AI不能自行绑定".to_string())?;
    let runtime = runtime_candidate(conn, project, &check.plan.id, &provider)?;
    super::dispatch_preparation::require_frozen_baseline(conn, &task, &runtime.baseline)?;
    let frozen: (String,String,String) = conn.query_row("SELECT executableHash,baseline,capabilityHash FROM execution_runtime_binding WHERE projectId=?1 AND planId=?2",rusqlite::params![project,check.plan.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
    if frozen
        != (
            runtime.executable_hash.clone(),
            runtime.baseline.clone(),
            runtime.capability_hash.clone(),
        )
        || check.plan.permission_policy_hash != runtime.policy_hash
        || check.plan.capability_manifest_hash != runtime.capability_hash
    {
        return Err("RUNTIME_CHANGED：可执行程序、基线或能力已变化".into());
    }
    let package = confirmed_package(conn, &task)?;
    let manifest = authority::validate_package(conn, project, &package.id, package.revision)?;
    let declared = manifest
        .stories
        .iter()
        .find(|s| {
            s.node
                .as_ref()
                .is_some_and(|n| n.entity_id == task.story_id)
        })
        .ok_or("TASK_SOURCE_MISSING")?
        .scenarios
        .iter()
        .any(|s| !s.artifact_dependencies.is_empty());
    if declared && !dispatch_preparation::is_managed_batch(conn, project, &task.batch_id)? {
        return Err("DEPENDENCY_TRUSTED_DECLARATION_REQUIRED".into());
    }
    if !dependencies_satisfied(conn, project, task_id)? {
        return Err("DEPENDENCY_UNMET：前置任务尚未交付".into());
    }
    if check.plan.requirement_hash != manifest.manifest_hash {
        return Err("PLAN_SOURCE_CHANGED：计划需求版本不同于权威清单".into());
    }
    let expected = managed_plan_input(
        conn,
        &FreezeRuntimePlanInput {
            project_id: project.into(),
            task_id: task_id.into(),
            provider_id: provider,
            model_ref: check.plan.model_ref.clone(),
            effort: check.plan.effort.clone(),
        },
        &package,
        &manifest,
        &runtime,
    )?;
    if check.plan.hash_rule_version != MANAGED_PLAN_VERSION
        || check.plan.plan_hash != expected.plan_hash
        || check.plan.design_hash != expected.design_hash
        || check.plan.ac_hash != expected.ac_hash
        || check.plan.phase != expected.phase
    {
        return Err("MANAGED_PLAN_CHANGED：须由可信宿主冻结完整运行计划".into());
    }
    let root = authority::project_root(conn, project)?;
    if !git(&root, &["status", "--porcelain", "--untracked-files=all"])?.is_empty() {
        return Err(
            "BASELINE_DIRTY：当前项目有未提交内容，独立worktree无法代表完整基线；请先保存受管基线"
                .into(),
        );
    }
    let mut prompt = format!("项目任务 {}，唯一Feature {}，Story {}。仅在本Git工作树完成冻结工作包范围，禁止自行标记需求/业务验收完成。进程退出后由宿主验证产物。\n冻结计划 {}\n",task.id,package.feature_id,task.story_id,check.plan.plan_hash);
    for source in &manifest.frozen_sources {
        let bytes = std::fs::read(&source.source_uri).map_err(|e| e.to_string())?;
        if digest(&bytes) != source.source_hash {
            return Err("SOURCE_CHANGED_DURING_READ".into());
        }
        prompt.push_str(&format!(
            "\n--- source {} hash {} ---\n{}\n",
            source.relative_uri,
            source.source_hash,
            String::from_utf8_lossy(&bytes)
        ));
    }
    if prompt.len() > 1024 * 1024 {
        return Err("SOURCE_CONTEXT_TOO_LARGE：需要先生成明确的受管上下文预算".into());
    }
    Ok(Prepared {
        project: project.into(),
        task: task_id.into(),
        receipt: String::new(),
        authorization_id,
        plan: check.plan,
        package,
        source_hash: manifest.manifest_hash,
        runtime,
        root,
        prompt,
    })
}

fn reserve(conn: &Connection, p: &Prepared, request: &str) -> Result<(String, bool), String> {
    if request.trim().is_empty() || request.len() > 256 {
        return Err("REQUEST_ID_INVALID".into());
    }
    let digest = digest(serde_json::to_string(&json!({"task":p.task,"plan":p.plan.plan_hash,"package":p.package.package_hash,"source":p.source_hash,"runtime":p.runtime.capability_hash})).map_err(|e|e.to_string())?.as_bytes());
    let old: Option<(String,String)> = conn.query_row("SELECT id,requestDigest FROM execution_worker_receipt WHERE projectId=?1 AND requestId=?2",rusqlite::params![p.project,request],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
    if let Some((id, prior)) = old {
        if prior != digest {
            return Err("IDEMPOTENCY_CONFLICT：同requestId绑定了不同启动快照".into());
        }
        return Ok((id, false));
    }
    let id = new_id("worker");
    conn.execute("INSERT INTO execution_worker_receipt(id,projectId,taskId,requestId,requestDigest,planId,planHash,packageId,packageRevision,sourceManifestHash,state,executableHash,baseline,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'launching',?11,?12,?13,?13)",rusqlite::params![id,p.project,p.task,request,digest,p.plan.id,p.plan.plan_hash,p.package.id,p.package.revision,p.source_hash,p.runtime.executable_hash,p.runtime.baseline,now_ms()]).map_err(|e|format!("WORKER_CONFLICT：{e}"))?;
    Ok((id, true))
}

fn assert_run_authority(conn: &Connection, p: &Prepared, fence: i64) -> Result<(), String> {
    assert_run_authority_manifest(conn, p, fence).map(|_| ())
}

fn assert_run_authority_manifest(
    conn: &Connection,
    p: &Prepared,
    fence: i64,
) -> Result<crate::commands::projects::RequirementFeatureManifest, String> {
    let (requested, current_fence): (bool, i64) = conn.query_row(
        "SELECT w.stopRequested<>0,t.fencingToken FROM execution_worker_receipt w JOIN execution_task t ON t.id=w.taskId WHERE w.id=?1",
        [&p.receipt], |r| Ok((r.get(0)?, r.get(1)?)),
    ).map_err(|e| e.to_string())?;
    if requested || current_fence != fence {
        return Err("STOP_REQUESTED_OR_FENCE_LOST".into());
    }
    let check = plan_status_for_task(conn, &p.project, &p.task, now_ms())?.ok_or("PLAN_REMOVED")?;
    if !check.ready
        || check.plan.id != p.plan.id
        || !check
            .authorization
            .as_ref()
            .is_some_and(|a| a.source == "user" && a.scope == "task")
    {
        return Err("AUTHORIZATION_REVOKED_OR_PLAN_CHANGED".into());
    }
    if dispatch_preparation::task_has_published_manifest(conn, &p.project, &p.task)?
        && !check
            .authorization
            .as_ref()
            .is_some_and(|a| a.id == p.authorization_id)
    {
        return Err("DEPENDENCY_CONSUMER_AUTHORIZATION_REVOKED".into());
    }
    ensure_approvals_cleared(conn, &p.project, &p.plan.plan_hash, now_ms())?;
    let task = read_task(conn, &p.project, &p.task)?;
    let package = confirmed_package(conn, &task)?;
    if (package.id, package.revision, package.package_hash)
        != (
            p.package.id.clone(),
            p.package.revision,
            p.package.package_hash.clone(),
        )
    {
        return Err("WORK_PACKAGE_CHANGED".into());
    }
    let manifest =
        authority::validate_package(conn, &p.project, &p.package.id, p.package.revision)?;
    if manifest.manifest_hash != p.source_hash {
        return Err("SOURCE_CHANGED".into());
    }
    Ok(manifest)
}

/// This service is unavailable to a detached stdio MCP helper; only the installed application host supervises children.
pub fn start_authorized_task(
    project_id: &str,
    task_id: &str,
    request_id: &str,
) -> Result<Value, String> {
    start_authorized_task_bound(project_id, task_id, request_id, None)
}

fn start_authorized_task_bound(
    project_id: &str,
    task_id: &str,
    request_id: &str,
    expected_plan_hash: Option<&str>,
) -> Result<Value, String> {
    let app = HOST
        .get()
        .ok_or("EXECUTION_HOST_UNAVAILABLE：需要主应用受管宿主，禁止在stdio工具进程中独立执行")?
        .clone();
    let prepared = with_conn(|conn| {
        ensure_schema(conn)?;
        // Idempotent replay returns the original receipt even after the task leaves runnable state.
        let existing: Option<(String,String)> = conn.query_row("SELECT taskId,id FROM execution_worker_receipt WHERE projectId=?1 AND requestId=?2",rusqlite::params![project_id,request_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
        if let Some((bound, id)) = existing {
            if bound != task_id {
                return Err("IDEMPOTENCY_CONFLICT".into());
            }
            let (plan,source,package,revision):(String,String,String,i64)=conn.query_row("SELECT planHash,sourceManifestHash,packageId,packageRevision FROM execution_worker_receipt WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|e|e.to_string())?;
            let latest:String=conn.query_row("SELECT planHash FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",rusqlite::params![project_id,task_id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if expected_plan_hash.is_some_and(|expected| plan != expected)
                || latest != plan
                || authority::validate_package(conn, project_id, &package, revision)?.manifest_hash
                    != source
            {
                return Err(
                    "IDEMPOTENCY_CONFLICT：同请求的冻结计划/源已变化，请查询原receipt，不可重放"
                        .into(),
                );
            }
            return Ok(None);
        }
        if read_task(conn, project_id, task_id)?.status != "queued" {
            return Err("TASK_NOT_QUEUED".into());
        }
        let mut p = preflight(conn, project_id, task_id)?;
        if expected_plan_hash.is_some_and(|expected| p.plan.plan_hash != expected) {
            return Err("START_PLAN_CHANGED：当前计划已变，请重新核对授权".into());
        }
        let (id, fresh) = reserve(conn, &p, request_id)?;
        p.receipt = id;
        Ok(if fresh { Some(p) } else { None })
    })?;
    if let Some(p) = prepared {
        let (project, task, receipt) = (p.project.clone(), p.task.clone(), p.receipt.clone());
        let receipt_on_error = receipt.clone();
        if let Err(e)=std::thread::Builder::new().name(format!("execution-{receipt}")).spawn(move|| {
            if let Err(error)=run_worker(&GuiWorkerHost(&app),p) {
                let unknown=error != "STOP_BEFORE_LAUNCH" && with_conn(|conn| conn.query_row("SELECT state IN ('spawning','running','stop_requested','unknown') FROM execution_worker_receipt WHERE id=?1",[&receipt],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())).unwrap_or(true);
                let _=mark_failure(&project,&task,&receipt,&error,unknown);
            }
        }) { let _=mark_failure(project_id,task_id,&receipt_on_error,&e.to_string(),false); return Err(e.to_string()); }
    }
    task_runtime_status(project_id, task_id)
}

#[tauri::command]
pub async fn execution_worker_process(
    window: tauri::Window,
    project_id: String,
    task_id: String,
    attempt_id: Option<String>,
) -> Result<Value, String> {
    require_trusted_main(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (mut process, archive) = with_conn(|conn| {
            read_task_process(conn, &project_id, &task_id, attempt_id.as_deref())
        })?;
        if let Some((root, manifest, timestamp)) = archive {
            match read_archived_process(Path::new(&root), &manifest, timestamp) {
                Ok((messages, limited, incomplete)) => {
                    process["messages"] = json!(messages);
                    process["limited"] = json!(limited);
                    process["incomplete"] = json!(incomplete);
                }
                Err(_) => process["archiveUnavailable"] = json!(true),
            }
        }
        Ok(process)
    })
    .await
    .map_err(|_| String::from("无法读取执行过程"))?
}

// Only this query has access to the archive locator. It is never sent to the UI.
type ProcessArchive = (String, String, i64);
fn read_task_process(
    conn: &Connection,
    project: &str,
    task: &str,
    selected: Option<&str>,
) -> Result<(Value, Option<ProcessArchive>), String> {
    read_task(conn, project, task)?;
    let mut statement = conn
        .prepare(
            "SELECT id, ordinal, status, startedAt, endedAt FROM execution_attempt
         WHERE projectId=?1 AND taskId=?2 ORDER BY startedAt DESC,id DESC LIMIT 50",
        )
        .map_err(|err| err.to_string())?;
    let attempts = statement.query_map(rusqlite::params![project, task], |r| Ok(json!({
        "id":r.get::<_,String>(0)?, "ordinal":r.get::<_,i64>(1)?, "status":r.get::<_,String>(2)?,
        "startedAt":r.get::<_,i64>(3)?, "endedAt":r.get::<_,Option<i64>>(4)?
    }))).map_err(|err| err.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|err| err.to_string())?;
    let attempt = selected.or_else(|| attempts.first().and_then(|row| row["id"].as_str()));
    if let Some(id) = attempt {
        if !attempts.iter().any(|row| row["id"].as_str() == Some(id)) {
            return Err("执行尝试不存在或不属于当前任务".into());
        }
    }
    let mut messages = Vec::new();
    let mut capped = false;
    let bindings_exist: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='execution_consumer_session_v1' AND type='table')", [], |r| r.get(0)
    ).map_err(|err| err.to_string())?;
    if let Some(id) = attempt.filter(|_| bindings_exist) {
        let mut query = conn.prepare(
            "SELECT m.role, CASE WHEN m.role='tool_result' THEN
              CASE WHEN json_valid(m.metaJson) THEN
                CASE WHEN json_extract(m.metaJson,'$.isError')=1 THEN '工具返回失败' ELSE '工具已返回结果' END
              ELSE '工具已返回结果' END ELSE substr(m.content,1,8000) END,
              m.createdAt, m.role<>'tool_result' AND length(m.content)>8000
             FROM execution_worker_receipt w
             JOIN execution_attempt a ON a.id=w.attemptId AND a.projectId=w.projectId AND a.taskId=w.taskId AND a.taskFence=w.taskFence
             JOIN execution_consumer_session_v1 b ON b.receiptId=w.id
             JOIN session s ON s.id=b.sessionId AND s.projectId=w.projectId
             JOIN message m ON m.sessionId=s.id
             WHERE w.projectId=?1 AND w.taskId=?2 AND w.attemptId=?3
              AND json_extract(b.identityJson,'$.session')=s.id AND json_extract(b.identityJson,'$.receipt')=w.id
              AND json_extract(b.identityJson,'$.run.projectId')=w.projectId AND json_extract(b.identityJson,'$.run.taskId')=w.taskId
              AND json_extract(b.identityJson,'$.run.attemptId')=a.id AND json_extract(b.identityJson,'$.run.taskFence')=a.taskFence
              AND json_extract(b.identityJson,'$.run.planHash')=w.planHash
              AND m.role IN ('assistant','tool_use','tool_result')
             ORDER BY m.createdAt DESC,m.rowid DESC LIMIT 101"
        ).map_err(|err| err.to_string())?;
        let rows = query.query_map(rusqlite::params![project, task, id], |r| Ok(json!({
            "role":r.get::<_,String>(0)?, "content":r.get::<_,String>(1)?, "createdAt":r.get::<_,i64>(2)?,
            "truncated":r.get::<_,bool>(3)?
        }))).map_err(|err| err.to_string())?;
        messages = rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| err.to_string())?;
        capped = messages.len() > 100;
        messages.truncate(100);
        messages.reverse();
    }
    let archive = if let Some(id) = attempt.filter(|_| messages.is_empty()) {
        conn.query_row(
            "SELECT w.worktree, w.artifactJson, w.updatedAt FROM execution_worker_receipt w
             JOIN execution_attempt a ON a.id=w.attemptId AND a.projectId=w.projectId
              AND a.taskId=w.taskId AND a.taskFence=w.taskFence
             WHERE w.projectId=?1 AND w.taskId=?2 AND w.attemptId=?3
              AND w.worktree IS NOT NULL AND w.artifactJson IS NOT NULL
             ORDER BY w.createdAt DESC,w.rowid DESC LIMIT 1",
            rusqlite::params![project, task, id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|err| err.to_string())?
    } else {
        None
    };
    Ok((
        json!({"attempts":attempts,"attemptId":attempt,"messages":messages,"limited":capped}),
        archive,
    ))
}

fn read_archived_process(
    root: &Path,
    manifest: &str,
    timestamp: i64,
) -> Result<(Vec<Value>, bool, bool), String> {
    let manifest: delivery::ArtifactManifest =
        serde_json::from_str(manifest).map_err(|_| "ARTIFACT_MANIFEST_INVALID")?;
    let output = delivery::read_sealed_artifact(
        root,
        &manifest,
        ".nestcraft-evidence/stdout.log",
        WORKER_OUTPUT_LIMIT as u64,
    )?;
    let integrity = delivery::read_sealed_artifact(
        root,
        &manifest,
        ".nestcraft-evidence/output-integrity.json",
        16 * 1024,
    )
    .ok()
    .and_then(|data| serde_json::from_slice::<Value>(&data).ok());
    let mut messages = std::collections::VecDeque::new();
    let mut limited = false;
    let mut incomplete = !integrity.is_some_and(|data| {
        data["stdout"]["truncated"] == false && data["stdout"]["readError"].is_null()
    });
    for line in output
        .split(|byte| *byte == b'\n')
        .filter(|line| !line.is_empty())
    {
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            incomplete = true;
            continue;
        };
        let Some(stage @ ("item.started" | "item.completed")) = event["type"].as_str() else {
            continue;
        };
        let item = &event["item"];
        let kind = item["type"].as_str();
        let message = match (stage, kind) {
            ("item.completed", Some("agent_message")) => {
                let Some(text) = item["text"].as_str().filter(|text| !text.trim().is_empty())
                else {
                    continue;
                };
                let truncated = text.chars().nth(8000).is_some();
                let content: String = text.chars().take(8000).collect();
                json!({"role":"assistant","content":content,"truncated":truncated})
            }
            (
                _,
                Some(
                    "command_execution" | "mcp_tool_call" | "web_search" | "file_change"
                    | "collab_tool_call",
                ),
            ) => {
                if stage == "item.started" {
                    let name = match kind {
                        Some("command_execution") => "命令执行",
                        Some("mcp_tool_call") => "MCP 工具",
                        Some("web_search") => "网页搜索",
                        Some("file_change") => "文件变更",
                        _ => "协作工具",
                    };
                    json!({"role":"tool_use","content":name,"truncated":false})
                } else {
                    let text = if item["status"] == "failed"
                        || item["exit_code"].as_i64().is_some_and(|code| code != 0)
                    {
                        "工具返回失败"
                    } else if item["status"] == "completed" || item["exit_code"].as_i64() == Some(0)
                    {
                        "工具已返回结果"
                    } else {
                        "工具调用已结束，结果状态未记录"
                    };
                    json!({"role":"tool_result","content":text,"truncated":false})
                }
            }
            _ => continue,
        };
        if messages.len() == 100 {
            messages.pop_front();
            limited = true;
        }
        messages.push_back(message);
    }
    let messages = messages
        .into_iter()
        .map(|mut message| {
            message["createdAt"] = json!(timestamp);
            message
        })
        .collect();
    Ok((messages, limited, incomplete))
}

pub fn task_runtime_status(project_id: &str, task_id: &str) -> Result<Value, String> {
    with_conn(|conn| {
        ensure_schema(conn)?;
        let task = read_task(conn, project_id, task_id)?;
        let receipt=conn.query_row("SELECT id,state,attemptId,taskFence,worktree,processIdentity,exitCode,stopRequested,unknownSideEffects,artifactJson,assessmentJson,error,updatedAt FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",rusqlite::params![project_id,task_id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"state":r.get::<_,String>(1)?,"attemptId":r.get::<_,Option<String>>(2)?,"taskFence":r.get::<_,Option<i64>>(3)?,"worktree":r.get::<_,Option<String>>(4)?,"processIdentity":r.get::<_,Option<String>>(5)?,"exitCode":r.get::<_,Option<i32>>(6)?,"stopRequested":r.get::<_,i64>(7)?!=0,"unknownSideEffects":r.get::<_,i64>(8)?!=0,"artifacts":r.get::<_,Option<String>>(9)?.and_then(|v|serde_json::from_str::<Value>(&v).ok()),"assessment":r.get::<_,Option<String>>(10)?.and_then(|v|serde_json::from_str::<Value>(&v).ok()),"error":r.get::<_,Option<String>>(11)?,"updatedAt":r.get::<_,i64>(12)?}))).optional().map_err(|e|e.to_string())?;
        let current_delivery = match delivery::query_task_delivery(conn, project_id, task_id) {
            Ok(current) => json!({"available":true,"assessment":current}),
            Err(error) => json!({"available":false,"technicalReady":false,"blockers":[error]}),
        };
        Ok(
            json!({"task":task,"worker":receipt,"workerAssessmentIsHistorical":true,"currentDelivery":current_delivery}),
        )
    })
}

pub fn stop_authorized_task(project_id: &str, task_id: &str) -> Result<Value, String> {
    stop_authorized_task_bound(project_id, task_id, None)
}

fn stop_authorized_task_bound(
    project_id: &str,
    task_id: &str,
    expected_receipt_id: Option<&str>,
) -> Result<Value, String> {
    with_conn(|conn| request_worker_stop(conn, project_id, task_id, expected_receipt_id))?;
    task_runtime_status(project_id, task_id)
}

fn request_worker_stop(
    conn: &Connection,
    project_id: &str,
    task_id: &str,
    expected_receipt_id: Option<&str>,
) -> Result<(), String> {
    ensure_schema(conn)?;
    read_task(conn, project_id, task_id)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let changed=tx.execute("UPDATE execution_worker_receipt SET stopRequested=1,state='stop_requested',updatedAt=?1 \
            WHERE projectId=?2 AND taskId=?3 AND (?4 IS NULL OR id=?4) AND state IN ('launching','spawning','running') AND unknownSideEffects=0 \
              AND id=(SELECT id FROM execution_worker_receipt WHERE projectId=?2 AND taskId=?3 ORDER BY createdAt DESC,rowid DESC LIMIT 1)",
            rusqlite::params![now_ms(),project_id,task_id,expected_receipt_id]).map_err(|e|e.to_string())?;
    if changed == 0 {
        return Err("STOP_RECEIPT_CHANGED：可停止的受管尝试已变化，请刷新状态".into());
    }
    tx.execute(
        "UPDATE execution_task SET stopPending=1 WHERE projectId=?1 AND id=?2",
        rusqlite::params![project_id, task_id],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn mark_failure(
    project: &str,
    task: &str,
    receipt: &str,
    error: &str,
    unknown: bool,
) -> Result<(), String> {
    with_conn(|conn| {
        let current = read_task(conn, project, task)?;
        let (attempt, stop_confirmed): (Option<String>, bool) = conn
            .query_row(
                "SELECT attemptId,stopRequested<>0 AND (state='launch_aborted' OR ?2='STOP_BEFORE_LAUNCH') FROM execution_worker_receipt WHERE id=?1",
                rusqlite::params![receipt, error],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        if attempt.is_some() && attempt != current.current_attempt_id {
            return Ok(());
        }
        if !unknown
            && stop_confirmed
            && matches!(current.status.as_str(), "queued" | "preparing" | "running")
        {
            transition_task(
                conn,
                project,
                task,
                current.revision,
                current.fencing_token,
                "cancelled",
                Some("USER_STOP_CONFIRMED"),
            )?;
            conn.execute("UPDATE execution_worker_receipt SET state='cancelled',error=NULL,unknownSideEffects=0,updatedAt=?2 WHERE id=?1", rusqlite::params![receipt,now_ms()]).map_err(|e| e.to_string())?;
            conn.execute("UPDATE execution_task SET stopPending=0 WHERE projectId=?1 AND id=?2 AND fencingToken=?3",rusqlite::params![project,task,current.fencing_token]).map_err(|e| e.to_string())?;
            return Ok(());
        }
        conn.execute("UPDATE execution_worker_receipt SET state=?1,error=?2,unknownSideEffects=?3,updatedAt=?4 WHERE id=?5",rusqlite::params![if unknown {"unknown"} else {"blocked"},error,unknown as i64,now_ms(),receipt]).map_err(|e|e.to_string())?;
        if matches!(
            current.status.as_str(),
            "preparing" | "running" | "verifying"
        ) {
            transition_task(
                conn,
                project,
                task,
                current.revision,
                current.fencing_token,
                "blocked",
                Some(error),
            )?;
        }
        conn.execute(
            "UPDATE execution_task SET stopPending=?1,activeKeyHeld=1 WHERE projectId=?2 AND id=?3",
            rusqlite::params![unknown as i64, project, task],
        )
        .map_err(|e| e.to_string())?;
        if !unknown && attempt.is_some() {
            conn.execute("UPDATE execution_attempt SET status='ended',endedAt=?1 WHERE id=?2 AND taskFence=?3 AND status IN ('claimed','running')", rusqlite::params![now_ms(),attempt,current.fencing_token]).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputCapture {
    #[serde(skip)]
    bytes: Vec<u8>,
    bytes_observed: u64,
    bytes_retained: usize,
    truncated: bool,
    read_error: Option<String>,
    observed_hash: String,
}
impl OutputCapture {
    fn complete(&self) -> bool {
        !self.truncated && self.read_error.is_none()
    }
}

/// Drain even after the retention budget is exhausted, and preserve integrity
/// facts. A bounded prefix is never presented as a complete execution log.
fn capture_output(mut reader: impl std::io::Read, limit: usize) -> OutputCapture {
    use sha2::{Digest, Sha256};
    let mut capture = OutputCapture::default();
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 8192];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => {
                capture.bytes_observed = capture.bytes_observed.saturating_add(n as u64);
                hash.update(&buffer[..n]);
                let keep = n.min(limit.saturating_sub(capture.bytes.len()));
                capture.bytes.extend_from_slice(&buffer[..keep]);
                capture.truncated |= keep < n;
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => {
                capture.read_error = Some(error.to_string());
                break;
            }
        }
    }
    capture.bytes_retained = capture.bytes.len();
    capture.observed_hash = format!("sha256:{:x}", hash.finalize());
    capture
}
fn join_output(
    handle: Option<std::thread::JoinHandle<OutputCapture>>,
) -> Result<OutputCapture, String> {
    handle
        .ok_or("OUTPUT_PIPE_MISSING")?
        .join()
        .map_err(|_| "OUTPUT_CAPTURE_PANIC".into())
}

#[cfg(test)]
std::thread_local! {
    static FIXTURE_PUBLICATION_STORE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

fn publication_store_root() -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Some(root) = FIXTURE_PUBLICATION_STORE.with(|slot| slot.borrow().clone()) {
        return Ok(root);
    }
    Ok(crate::storage_layout::active_root()?.join("execution-artifacts"))
}

trait WorkerHost {
    fn connection<T>(&self, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String>;
    fn worktree_root(&self) -> Result<PathBuf, String>;
    fn publication_store_root(&self) -> Result<PathBuf, String> {
        Ok(crate::storage_layout::active_root()?.join("execution-artifacts"))
    }
    fn tool_data_root(&self) -> Result<PathBuf, String> {
        self.worktree_root()
    }
    fn command(&self, prepared: &Prepared, worktree: &Path) -> Result<Command, String>;
    fn finish_command(&self, _command: &mut Command) {}
}

struct GuiWorkerHost<'a>(&'a tauri::AppHandle);
impl WorkerHost for GuiWorkerHost<'_> {
    fn connection<T>(&self, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
        with_conn(f)
    }
    fn worktree_root(&self) -> Result<PathBuf, String> {
        Ok(crate::db::data_dir()?.join("execution-worktrees"))
    }
    fn tool_data_root(&self) -> Result<PathBuf, String> {
        crate::storage_layout::active_root()
    }
    fn command(&self, p: &Prepared, worktree: &Path) -> Result<Command, String> {
        let dispatch = crate::commands::dispatch::resolve_managed_codex(
            self.0,
            &p.runtime.provider_id,
            &p.plan.model_ref,
            p.plan.effort.as_deref().unwrap_or(""),
        )?;
        let profiles = crate::db::data_dir()?.join("execution-profiles");
        let profile = consumer_transport::create_profile(&profiles, &p.receipt)?;
        Ok(build_managed_command(p, worktree, &profile, &dispatch))
    }
    fn finish_command(&self, command: &mut Command) {
        command.arg("-");
    }
}

fn build_managed_command(
    p: &Prepared,
    worktree: &Path,
    profile: &Path,
    dispatch: &crate::commands::dispatch::DispatchConfig,
) -> Command {
    let mut command = Command::new(&p.runtime.executable);
    command.args([
        "exec",
        "--json",
        "--ignore-user-config",
        "--ignore-rules",
        "--sandbox",
        "workspace-write",
        "-c",
        "approval_policy=\"never\"",
        "-c",
        "sandbox_workspace_write.network_access=false",
        "-c",
        "features.plugins=false",
        "-c",
        "windows.sandbox=\"elevated\"",
        "-c",
        "project_root_markers=[\".git\"]",
        "-c",
        "shell_environment_policy.include_only=[\"SystemRoot\",\"WINDIR\",\"PATH\",\"PATHEXT\",\"TEMP\",\"TMP\",\"COMSPEC\"]",
    ]);
    for value in dispatch
        .codex_overrides
        .iter()
        .filter(|value| consumer_transport::model_override_allowed(value))
    {
        command.arg("-c").arg(value);
    }
    command.current_dir(worktree).env_clear();
    for key in consumer_transport::SYSTEM_ENV {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command.env("CODEX_HOME", profile);
    if let Some(value) = dispatch.env.get("AGENT_WORKBENCH_PROVIDER_KEY") {
        command.env("AGENT_WORKBENCH_PROVIDER_KEY", value);
    }
    command
}

/// 生产执行者按 60s 租约运行，由用户态心跳持续续期。
/// 测试宿主的准备阶段（依赖安装、归档复制、可执行文件哈希）在慢盘与杀软扫描下
/// 可能超过 60s，导致 claim 与 spawn 之间的租约检查偶发失败；测试构建放宽租约，
/// 只消除准备窗口的时序抖动，生产租约与心跳语义不变。
#[cfg(not(test))]
const CLAIM_LEASE_MS: i64 = 60_000;
#[cfg(test)]
const CLAIM_LEASE_MS: i64 = 600_000;

fn run_worker(host: &impl WorkerHost, mut p: Prepared) -> Result<(), String> {
    let claim = host.connection(|conn| {
        ensure_not_stopped_before_spawn(conn, &p.receipt)?;
        let fresh = preflight(conn, &p.project, &p.task)?;
        if fresh.source_hash != p.source_hash
            || fresh.plan.plan_hash != p.plan.plan_hash
            || fresh.package.package_hash != p.package.package_hash
        {
            return Err("LAUNCH_SNAPSHOT_CHANGED".into());
        }
        let task = read_task(conn, &p.project, &p.task)?;
        claim_task(
            conn,
            &p.project,
            &p.task,
            &p.receipt,
            task.revision,
            CLAIM_LEASE_MS,
            &p.receipt,
        )
    })?;
    host.connection(|conn| {
        conn.execute(
            "UPDATE execution_worker_receipt SET attemptId=?1,taskFence=?2 WHERE id=?3",
            rusqlite::params![claim.attempt_id, claim.task_fence, p.receipt],
        )
        .map_err(|e| e.to_string())?;
        save_checkpoint(
            conn,
            &CheckpointInput {
                project_id: p.project.clone(),
                task_id: p.task.clone(),
                attempt_id: claim.attempt_id.clone(),
                task_fence: claim.task_fence,
                work_package_id: Some(p.package.id.clone()),
                work_package_revision: Some(p.package.revision),
                plan_hash: Some(p.plan.plan_hash.clone()),
                step_cursor: Some("worker.preparing".into()),
                artifact_manifest_hash: None,
                source_manifest_hash: Some(p.source_hash.clone()),
                head_revision: Some(p.runtime.baseline.clone()),
                dirty_diff_hash: None,
                checkpoint_uri: None,
                checkpoint_hash: None,
            },
        )?;
        Ok(())
    })?;
    let worktree_root = host.worktree_root()?;
    let info = prepare_task_worktree_at(&p.root, &worktree_root, &p.receipt, &p.runtime.baseline)?;
    let worktree = PathBuf::from(&info.path);
    if head(&worktree)? != p.runtime.baseline {
        return Err("WORKTREE_BASELINE_MISMATCH".into());
    }
    ensure_config_isolation(&worktree)?;
    host.connection(|conn| {
        conn.execute(
            "UPDATE execution_worker_receipt SET worktree=?1,branch=?2 WHERE id=?3",
            rusqlite::params![info.path, info.branch, p.receipt],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })?;
    let published_inputs =
        host.connection(|conn| install_published_dependencies(host, conn, &p, &claim, &worktree))?;
    // Keep the v2 InstalledGuard alive through process exit and final delivery
    // checks. Legacy same-batch inputs continue through their unchanged v1
    // installer and lock set when no published selection exists.
    let (legacy_dependencies, _dependency_locks) = if published_inputs.is_some() {
        (None, Vec::new())
    } else {
        let dependencies =
            host.connection(|conn| install_dependencies(conn, &p, &claim, &worktree))?;
        let locks = lock_dependency_files(&worktree, &dependencies)?;
        (Some(dependencies), locks)
    };
    if let Some(guard) = published_inputs.as_ref() {
        p.prompt
            .push_str("\n--- 宿主冻结的只读依赖输入（不得修改或猜测来源） ---\n");
        p.prompt.push_str(
            std::str::from_utf8(&guard.manifest).map_err(|_| "DEPENDENCY_INSTALLATION_INVALID")?,
        );
        p.prompt
            .push_str("\n仅消费以上逻辑键与准确修订；来源、授权或副本改变将阻断本次执行。\n");
    } else if let Some(dependencies) = legacy_dependencies.as_ref() {
        if !dependencies.files.is_empty() {
            p.prompt
                .push_str("\n--- 宿主冻结的只读依赖输入（不得更改目录或从相似文件名猜测） ---\n");
            p.prompt
                .push_str(&serde_json::to_string(&dependencies).map_err(|e| e.to_string())?);
            p.prompt.push_str(
                "\n仅消费以上逻辑键与确切修订。输入源、副本或授权改变将使本次执行阻断。\n",
            );
        }
    }
    // Prepare a fresh session only from the actual claimed/installed run.
    // It cannot be used until the final running transition passes recheck.
    let consumer_lease = if let Some(guard) = published_inputs.as_ref() {
        Some(host.connection(|conn| {
            consumer_scope::install(
                conn,
                &p.receipt,
                guard,
                &host.tool_data_root()?,
                &host.publication_store_root()?,
            )
        })?)
    } else {
        None
    };
    let mut command = host.command(&p, &worktree)?;
    let launch_mode = frozen_launch_mode(&p.plan)?;
    consumer_transport::confirm_installed_mode(
        launch_mode,
        published_inputs.is_some(),
        consumer_lease.is_some(),
    )?;
    // The App EXE remains pinned alongside the CLI EXE through tree exit.
    // The legacy frozen policy must never receive a ticket or MCP override.
    let _app_release_guard = match (launch_mode, p.runtime.consumer_app.as_ref()) {
        (LaunchMode::LegacyNoMcp, None) => None,
        (LaunchMode::FrozenPublicationRead, Some(identity)) => {
            let release = PinnedRelease::verify_current(identity)?;
            let lease = consumer_lease
                .as_ref()
                .ok_or("CONSUMER_TRANSPORT_NOT_ADMITTED")?;
            consumer_transport::reject_mcp_override(&command)?;
            let locators = host.connection(|conn| lease.configure_stdio(conn, &mut command))?;
            command.arg("-c").arg(consumer_transport::override_value(
                release.identity.executable(),
                &locators.data_root,
                &locators.project,
                &locators.feature,
                &locators.session,
                consumer_scope::TICKET_ENV,
            )?);
            Some(release)
        }
        _ => return Err("CONSUMER_TRANSPORT_RELEASE_UNBOUND".into()),
    };
    host.finish_command(&mut command);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Suspend before application code can run: assign the job first, then resume.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000 | 0x00000004);
    }
    // Last authority check occurs after config construction and immediately before spawn.
    host.connection(|conn| {
        ensure_not_stopped_before_spawn(conn, &p.receipt)?;
        let fresh = preflight(conn, &p.project, &p.task)?;
        if fresh.plan.id != p.plan.id || fresh.source_hash != p.source_hash {
            return Err("LAUNCH_AUTHORITY_CHANGED".into());
        }
        validate_worker_dependencies(host, conn, &p, &claim, published_inputs.as_ref())?;
        Ok(())
    })?;
    #[cfg(windows)]
    let _executable_guard = {
        use std::os::windows::fs::OpenOptionsExt;
        // Deny write/delete sharing from the last hash check through process lifetime.
        let guard = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&p.runtime.executable)
            .map_err(|e| format!("EXECUTABLE_LOCK_FAILED：{e}"))?;
        if digest(&std::fs::read(&p.runtime.executable).map_err(|e| e.to_string())?)
            != p.runtime.executable_hash
        {
            return Err("EXECUTABLE_CHANGED_BEFORE_SPAWN".into());
        }
        guard
    };
    host.connection(|conn| {
        ensure_not_stopped_before_spawn(conn, &p.receipt)?;
        conn.execute(
            "UPDATE execution_worker_receipt SET state='spawning',updatedAt=?1 WHERE id=?2",
            rusqlite::params![now_ms(), p.receipt],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })?;
    let mut child = command.spawn().map_err(|e| format!("SPAWN_FAILED：{e}"))?;
    let tree = match ProcessTree::attach(&child) {
        Ok(tree) => tree,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let stdout = child
        .stdout
        .take()
        .map(|pipe| std::thread::spawn(move || capture_output(pipe, WORKER_OUTPUT_LIMIT)));
    let stderr = child
        .stderr
        .take()
        .map(|pipe| std::thread::spawn(move || capture_output(pipe, WORKER_OUTPUT_LIMIT)));
    let identity = format!("{}:{}:{}", std::process::id(), child.id(), p.receipt);
    let launch = host.connection(|conn| {
        assert_run_authority(conn, &p, claim.task_fence)?;
        validate_worker_dependencies(host,conn,&p,&claim,published_inputs.as_ref())?;
        let current = read_task(conn, &p.project, &p.task)?;
        transition_task(
            conn,
            &p.project,
            &p.task,
            current.revision,
            claim.task_fence,
            "running",
            None,
        )?;
        conn.execute("UPDATE execution_worker_receipt SET state='running',processIdentity=?1,updatedAt=?2 WHERE id=?3",rusqlite::params![identity,now_ms(),p.receipt]).map_err(|e|e.to_string())?;
        conn.execute(
            "UPDATE execution_attempt SET status='running' WHERE id=?1",
            [&claim.attempt_id],
        )
        .map_err(|e| e.to_string())?;
        if let Some(lease)=consumer_lease.as_ref() {
            lease.activate(conn,&child)?;
            lease.recheck(conn)?;
            #[cfg(all(test, windows))]
            consumer_scope_tests::audit_if_requested(conn,lease,&host.tool_data_root()?)?;
        }
        // Stop/revoke IPC takes the same DB mutex. The supervised process
        // remains suspended until the registered identity passes this check.
        tree.resume(&child)
    });
    if let Err(error) = launch {
        // The only resume call is the last statement above. On refusal no
        // application instruction ran; only record that fact after reaping.
        tree.terminate()?;
        child.wait().map_err(|e| e.to_string())?;
        if tree.active()? != 0 {
            return Err("PROCESS_TREE_STOP_UNKNOWN".into());
        }
        host.connection(|conn| {
            conn.execute("UPDATE execution_worker_receipt SET state='launch_aborted',updatedAt=?1,error=?2 WHERE id=?3", rusqlite::params![now_ms(),error,p.receipt]).map_err(|e| e.to_string())?;
            Ok(())
        })?;
        return Err(error);
    }
    use std::io::Write;
    let mut stdin = child.stdin.take().ok_or("CHILD_STDIN_MISSING")?;
    let prompt = p.prompt.clone();
    let input_thread = std::thread::spawn(move || {
        stdin
            .write_all(prompt.as_bytes())
            .map_err(|e| format!("PROMPT_WRITE_FAILED：{e}"))
    });
    let started = Instant::now();
    let mut stop_reason = None;
    let exit = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        let authority = host.connection(|conn| {
            if let Some(guard) = published_inputs.as_ref() {
                fast_check_installation_invalidation(conn, &guard.installation)?;
            }
            let manifest = assert_run_authority_manifest(conn, &p, claim.task_fence)?;
            validate_worker_dependencies_in_poll(
                host,
                conn,
                &p,
                &claim,
                published_inputs.as_ref(),
                &manifest,
            )?;
            let changed=conn.execute("UPDATE execution_attempt SET heartbeatAt=?1,leaseUntil=?2 WHERE id=?3 AND taskFence=?4 AND status='running'",rusqlite::params![now_ms(),now_ms()+60_000,claim.attempt_id,claim.task_fence]).map_err(|e|e.to_string())?;
            if changed != 1 {
                return Err("LEASE_LOST".into());
            }
            Ok(())
        });
        if let Err(reason) = authority {
            stop_reason = Some(reason);
            tree.terminate()?;
            break child.wait().map_err(|e| e.to_string())?;
        }
        if started.elapsed() > Duration::from_secs(1800) {
            stop_reason = Some("WORKER_TIMEOUT".into());
            tree.terminate()?;
            break child.wait().map_err(|e| e.to_string())?;
        }
        std::thread::sleep(Duration::from_millis(250));
    };
    // Root exit alone does not prove that all writers have stopped.
    if tree.active()? != 0 {
        tree.terminate()?;
        stop_reason = Some("DESCENDANTS_OUTLIVED_ROOT".into());
    }
    if tree.active()? != 0 {
        return Err("PROCESS_TREE_STOP_UNKNOWN".into());
    }
    match input_thread.join() {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            stop_reason.get_or_insert(error);
        }
        Err(_) => {
            stop_reason.get_or_insert_with(|| "PROMPT_WRITER_PANIC".into());
        }
    }
    let out = join_output(stdout)?;
    let err = join_output(stderr)?;
    if !out.complete() || !err.complete() {
        stop_reason =
            Some("OUTPUT_CAPTURE_INCOMPLETE：日志已截断或读取失败，见output-integrity.json".into());
    }
    if let Err(error) = host.connection(|conn| {
        validate_worker_dependencies(host, conn, &p, &claim, published_inputs.as_ref())
    }) {
        stop_reason.get_or_insert(error);
    }
    let artifacts = seal_artifacts(&worktree, &out, &err)?;
    host.connection(|conn| {
        let current = read_task(conn, &p.project, &p.task)?;
        if current.fencing_token != claim.task_fence {
            return Err("FENCE_LOST_AFTER_EXIT".into());
        }
        let unknown: bool = conn.query_row("SELECT unknownSideEffects<>0 FROM execution_worker_receipt WHERE id=?1", [&p.receipt], |r| r.get(0)).map_err(|e|e.to_string())?;
        if unknown {
            // A late callback cannot replace a restart's unknown outcome.
            return Err("WORKER_EFFECTS_UNKNOWN".into());
        }
        if let Err(error) = assert_run_authority(conn, &p, claim.task_fence) {
            stop_reason.get_or_insert(error);
        }
        if let Err(error)=validate_worker_dependencies(host,conn,&p,&claim,published_inputs.as_ref()) { stop_reason.get_or_insert(error); }
        let user_stopped: bool = conn.query_row("SELECT stopRequested<>0 FROM execution_worker_receipt WHERE id=?1", [&p.receipt], |r| r.get(0)).map_err(|e| e.to_string())?;
        let mut next = if user_stopped {
            "cancelled"
        } else if exit.success() && stop_reason.is_none() {
            "verifying"
        } else {
            "blocked"
        };
        let mut reason = stop_reason
            .clone()
            .unwrap_or_else(|| format!("CLI_EXIT {:?}", exit.code()));
        transition_task(
            conn,
            &p.project,
            &p.task,
            current.revision,
            claim.task_fence,
            next,
            if user_stopped {
                Some("USER_STOP_CONFIRMED")
            } else if next == "blocked" {
                Some(&reason)
            } else {
                None
            },
        )?;
        conn.execute(
            "UPDATE execution_attempt SET status='ended',endedAt=?1 WHERE id=?2 AND taskFence=?3",
            rusqlite::params![now_ms(), claim.attempt_id, claim.task_fence],
        )
        .map_err(|e| e.to_string())?;
        let context = delivery::DeliveryContext {
            project_id: p.project.clone(),
            task_id: p.task.clone(),
            attempt_id: claim.attempt_id.clone(),
            task_fence: claim.task_fence,
            package_id: p.package.id.clone(),
            package_revision: p.package.revision,
            plan_hash: p.plan.plan_hash.clone(),
            requirement_hash: p.plan.requirement_hash.clone(),
            source_manifest_hash: p.source_hash.clone(),
            ac_hash: p.plan.ac_hash.clone(),
            design_hash: p.plan.design_hash.clone(),
            consumed_baseline: p.runtime.baseline.clone(),
            environment_fingerprint: p.runtime.capability_hash.clone(),
        };
        // Persist physical completion before assessment: a rejected evidence gate
        // must not erase known process death or the sealed output artifacts.
        conn.execute(
            "UPDATE execution_task SET stopPending=0 WHERE id=?1 AND fencingToken=?2",
            rusqlite::params![p.task, claim.task_fence],
        )
        .map_err(|e| e.to_string())?;
        conn.execute("UPDATE execution_worker_receipt SET state=?1,exitCode=?2,artifactJson=?3,updatedAt=?4 WHERE id=?5",rusqlite::params![next,exit.code(),serde_json::to_string(&artifacts).map_err(|e|e.to_string())?,now_ms(),p.receipt]).map_err(|e|e.to_string())?;
        let assessment = if next == "verifying" {
            match delivery::assess_task_delivery(conn, &context, &artifacts, exit.code(), false) {
                Ok(value) => serde_json::to_value(value).map_err(|e| e.to_string())?,
                Err(error) => {
                    let task = read_task(conn, &p.project, &p.task)?;
                    transition_task(
                        conn,
                        &p.project,
                        &p.task,
                        task.revision,
                        claim.task_fence,
                        "blocked",
                        Some(&error),
                    )?;
                    next = "blocked";
                    reason = error.clone();
                    json!({"technicalReady":false,"storyStatus":"验证中","blockers":[error]})
                }
            }
        } else {
            json!({"technicalReady":false,"storyStatus":"验证中","blockers":[reason.clone()]})
        };
        conn.execute("UPDATE execution_worker_receipt SET state=?1,assessmentJson=?2,error=?3,updatedAt=?4 WHERE id=?5",rusqlite::params![next,assessment.to_string(),if next=="blocked"{Some(reason)}else{None},now_ms(),p.receipt]).map_err(|e|e.to_string())?;
        Ok(())
    })
}

fn ensure_not_stopped_before_spawn(conn: &Connection, receipt: &str) -> Result<(), String> {
    let stop: bool = conn
        .query_row(
            "SELECT stopRequested<>0 FROM execution_worker_receipt WHERE id=?1",
            [receipt],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if stop {
        Err("STOP_BEFORE_LAUNCH".into())
    } else {
        Ok(())
    }
}

fn seal_artifacts(
    root: &Path,
    out: &OutputCapture,
    err: &OutputCapture,
) -> Result<delivery::ArtifactManifest, String> {
    let dir = root.join(".nestcraft-evidence");
    if dir.exists() {
        return Err("EVIDENCE_PATH_COLLISION：CLI已占用宿主证据目录".into());
    }
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("stdout.log"), &out.bytes).map_err(|e| e.to_string())?;
    std::fs::write(dir.join("stderr.log"), &err.bytes).map_err(|e| e.to_string())?;
    std::fs::write(
        dir.join("output-integrity.json"),
        serde_json::to_vec(
            &json!({"stdout":out,"stderr":err,"complete":out.complete()&&err.complete()}),
        )
        .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    std::fs::write(
        dir.join("changes.patch"),
        git(root, &["diff", "--binary", "HEAD"])?,
    )
    .map_err(|e| e.to_string())?;
    let paths = git(root, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    let changed = git(root, &["diff", "--name-only", "-z", "HEAD"])?;
    let mut relative = std::collections::BTreeSet::new();
    for bytes in paths
        .split(|b| *b == 0)
        .chain(changed.split(|b| *b == 0))
        .filter(|s| !s.is_empty())
    {
        let name = std::str::from_utf8(bytes).map_err(|_| "ARTIFACT_PATH_NOT_UTF8")?;
        if root.join(name).is_file() {
            relative.insert(name.into());
        }
    }
    for name in [
        "stdout.log",
        "stderr.log",
        "changes.patch",
        "output-integrity.json",
    ] {
        relative.insert(format!(".nestcraft-evidence/{name}"));
    }
    delivery::snapshot_artifacts(root, &relative.into_iter().collect::<Vec<_>>())
}

#[cfg(windows)]
struct ProcessTree(*mut std::ffi::c_void);
#[cfg(windows)]
impl ProcessTree {
    fn attach(child: &std::process::Child) -> Result<Self, String> {
        use std::os::windows::io::AsRawHandle;
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err("JOB_CREATE_FAILED".into());
            }
            let tree = Self(handle);
            let mut limits = JobExtendedLimits::default();
            limits.basic.flags = 0x2000;
            if SetInformationJobObject(
                handle,
                9,
                &limits as *const _ as *const _,
                std::mem::size_of::<JobExtendedLimits>() as u32,
            ) == 0
            {
                return Err("JOB_LIMIT_FAILED".into());
            }
            if AssignProcessToJobObject(handle, child.as_raw_handle()) == 0 {
                let _ = TerminateJobObject(handle, 1);
                return Err("JOB_ASSIGN_FAILED：无法证明子进程树归属".into());
            }
            Ok(tree)
        }
    }
    fn active(&self) -> Result<u32, String> {
        let mut info = JobAccounting::default();
        unsafe {
            if QueryInformationJobObject(
                self.0,
                1,
                &mut info as *mut _ as *mut _,
                std::mem::size_of::<JobAccounting>() as u32,
                std::ptr::null_mut(),
            ) == 0
            {
                return Err("JOB_QUERY_FAILED".into());
            }
        }
        Ok(info.active_processes)
    }
    fn resume(&self, child: &std::process::Child) -> Result<(), String> {
        use std::os::windows::io::AsRawHandle;
        unsafe {
            if NtResumeProcess(child.as_raw_handle()) < 0 {
                return Err("JOB_RESUME_FAILED".into());
            }
        }
        Ok(())
    }
    fn terminate(&self) -> Result<(), String> {
        unsafe {
            if TerminateJobObject(self.0, 1) == 0 {
                return Err("JOB_STOP_FAILED".into());
            }
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while self.active()? != 0 {
            if Instant::now() > deadline {
                return Err("JOB_STOP_UNKNOWN".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    }
}
#[cfg(windows)]
impl Drop for ProcessTree {
    fn drop(&mut self) {
        unsafe {
            let _ = TerminateJobObject(self.0, 1);
            let _ = CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
#[repr(C)]
#[derive(Default)]
struct JobAccounting {
    user_time: i64,
    kernel_time: i64,
    period_user: i64,
    period_kernel: i64,
    page_faults: u32,
    total_processes: u32,
    active_processes: u32,
    terminated_processes: u32,
}
#[cfg(windows)]
#[repr(C)]
#[derive(Default)]
struct JobBasicLimits {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min_working_set: usize,
    max_working_set: usize,
    active_limit: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[cfg(windows)]
#[repr(C)]
#[derive(Default)]
struct JobExtendedLimits {
    basic: JobBasicLimits,
    io: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}
#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(
        attributes: *const std::ffi::c_void,
        name: *const u16,
    ) -> *mut std::ffi::c_void;
    fn AssignProcessToJobObject(job: *mut std::ffi::c_void, process: *mut std::ffi::c_void) -> i32;
    fn SetInformationJobObject(
        job: *mut std::ffi::c_void,
        class: u32,
        info: *const std::ffi::c_void,
        len: u32,
    ) -> i32;
    fn QueryInformationJobObject(
        job: *mut std::ffi::c_void,
        class: u32,
        info: *mut std::ffi::c_void,
        len: u32,
        returned: *mut u32,
    ) -> i32;
    fn TerminateJobObject(job: *mut std::ffi::c_void, exit: u32) -> i32;
    fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
}
#[cfg(windows)]
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process: *mut std::ffi::c_void) -> i32;
}
#[cfg(not(windows))]
struct ProcessTree;
#[cfg(not(windows))]
impl ProcessTree {
    fn attach(_: &std::process::Child) -> Result<Self, String> {
        Err("UNSUPPORTED_PROCESS_TREE".into())
    }
    fn resume(&self, _: &std::process::Child) -> Result<(), String> {
        Err("UNSUPPORTED_PROCESS_TREE".into())
    }
    fn active(&self) -> Result<u32, String> {
        Err("UNSUPPORTED_PROCESS_TREE".into())
    }
    fn terminate(&self) -> Result<(), String> {
        Err("UNSUPPORTED_PROCESS_TREE".into())
    }
}

#[cfg(test)]
mod cr107_tests {
    use super::*;

    #[test]
    fn cr133_process_archive_follows_attempt_and_refuses_changed_bytes() {
        let (conn, root, _) = authority::tests::fixture();
        let batch = create_batch(
            &conn,
            &CreateBatchInput {
                project_id: "p".into(),
                scope_kind: "story".into(),
                story_ids: vec!["STORY-001".into()],
                feature_id: Some("FEAT-001".into()),
                baseline_hash: "fixture-head".into(),
                idempotency_key: "process-batch".into(),
                request_digest: "fixture-digest".into(),
                dependencies: vec![],
            },
        )
        .unwrap();
        let task = &batch.tasks[0];
        let claim = claim_task(
            &conn,
            "p",
            &task.id,
            "fixture",
            task.revision,
            60_000,
            "fixture-epoch",
        )
        .unwrap();
        let output = concat!(
            r#"{"type":"item.completed","item":{"type":"reasoning","text":"PRIVATE_REASONING"}}"#,
            "\n",
            r#"{"type":"item.started","item":{"type":"command_execution","command":"PRIVATE_ARGS"}}"#,
            "\n",
            r#"{"type":"item.completed","item":{"type":"command_execution","exit_code":1,"aggregated_output":"PRIVATE_OUTPUT"}}"#,
            "\n",
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"可见的任务结果"}}"#,
            "\n",
        );
        let dir = root.join(".nestcraft-evidence");
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("stdout.log"), output).unwrap();
        std::fs::write(
            dir.join("output-integrity.json"),
            r#"{"stdout":{"truncated":false,"readError":null}}"#,
        )
        .unwrap();
        let manifest = delivery::snapshot_artifacts(
            &root,
            &[
                ".nestcraft-evidence/stdout.log".into(),
                ".nestcraft-evidence/output-integrity.json".into(),
            ],
        )
        .unwrap();
        let encoded = serde_json::to_string(&manifest).unwrap();
        conn.execute("INSERT INTO execution_worker_receipt(id,projectId,taskId,requestId,requestDigest,planId,planHash,packageId,packageRevision,sourceManifestHash,state,executableHash,baseline,attemptId,taskFence,worktree,artifactJson,createdAt,updatedAt) VALUES('receipt','p',?1,'req','digest','plan','hash','package',1,'source','failed','ex','base',?2,?3,?4,?5,1,2)",
            rusqlite::params![task.id, claim.attempt_id, claim.task_fence, root.to_string_lossy(), encoded]).unwrap();
        assert!(read_task_process(&conn, "wrong-project", &task.id, None).is_err());
        assert!(read_task_process(&conn, "p", &task.id, Some("wrong-attempt")).is_err());
        let (_, archive) =
            read_task_process(&conn, "p", &task.id, Some(&claim.attempt_id)).unwrap();
        let (path, sealed, time) = archive.unwrap();
        let (messages, limited, incomplete) =
            read_archived_process(Path::new(&path), &sealed, time).unwrap();
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[1]["content"], "工具返回失败");
        assert_eq!(messages[2]["content"], "可见的任务结果");
        assert!(!json!(messages).to_string().contains("PRIVATE_"));
        assert!(!limited && !incomplete);
        std::fs::write(dir.join("stdout.log"), output.replace("可见", "隐藏")).unwrap();
        assert!(read_archived_process(Path::new(&path), &sealed, time).is_err());
        conn.execute(
            "UPDATE execution_worker_receipt SET taskFence=taskFence+1 WHERE id='receipt'",
            [],
        )
        .unwrap();
        assert!(read_task_process(&conn, "p", &task.id, None)
            .unwrap()
            .1
            .is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn registered_npm_shim_requires_the_exact_native_layout_and_version() {
        let root = std::env::temp_dir().join(new_id("nestcraft-npm-codex-fixture"));
        let shim = root.join("codex.cmd");
        let launcher = root.join("node_modules/@openai/codex");
        let native = launcher.join("node_modules/@openai/codex-win32-x64");
        let binary = native.join("vendor/x86_64-pc-windows-msvc/bin/codex.exe");
        std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
        std::fs::write(&shim, "fixture wrapper must never be executed").unwrap();
        std::fs::write(
            &binary,
            "fixture binary must never be executed in this test",
        )
        .unwrap();
        let package = |dir: &Path, version: &str| {
            std::fs::write(
                dir.join("package.json"),
                json!({"name":"@openai/codex","version":version}).to_string(),
            )
            .unwrap();
        };
        package(&launcher, VERIFIED_VERSION);
        package(&native, "unexpected");
        assert!(registered_native_executable(&shim).is_err());
        package(&native, &format!("{VERIFIED_VERSION}-win32-x64"));
        assert_eq!(
            registered_native_executable(&shim).unwrap(),
            binary.canonicalize().unwrap()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn native_worker_freezes_claims_and_seals_or_refuses_a_suspended_launch() {
        struct FixtureHost<'a> {
            conn: &'a Connection,
            worktrees: PathBuf,
        }
        impl WorkerHost for FixtureHost<'_> {
            fn connection<T>(
                &self,
                f: impl FnOnce(&Connection) -> Result<T, String>,
            ) -> Result<T, String> {
                f(self.conn)
            }
            fn worktree_root(&self) -> Result<PathBuf, String> {
                Ok(self.worktrees.clone())
            }
            fn command(&self, p: &Prepared, worktree: &Path) -> Result<Command, String> {
                use std::os::windows::process::CommandExt;
                let mut cmd = Command::new(&p.runtime.executable);
                cmd.args(["/d", "/c", "more > nul & echo fixture>worker-output.txt"])
                    .current_dir(worktree)
                    .creation_flags(0x08000000 | 0x00000004);
                Ok(cmd)
            }
        }
        for interrupt in [None, Some("revoke"), Some("stop"), Some("stop-running")] {
            let (conn, root, mut pkg) = authority::tests::fixture();
            let temp_worktrees = std::env::temp_dir().join(new_id("nestcraft-worker-test"));
            let bin =
                PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe");
            git(&root, &["init", "-q"]).unwrap();
            git(&root, &["add", "."]).unwrap();
            git(
                &root,
                &[
                    "-c",
                    "user.name=NestCraft fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "commit",
                    "-qm",
                    "fixture baseline",
                ],
            )
            .unwrap();
            conn.execute_batch("CREATE TABLE cli_sdk(id TEXT, path TEXT, version TEXT, enabled INTEGER, installState TEXT);
                CREATE TABLE provider(id TEXT,name TEXT,protocol TEXT,disabled INTEGER,headersJson TEXT,fingerprintJson TEXT,apiMode TEXT,sortOrder INTEGER,createdAt INTEGER);
                INSERT INTO provider VALUES('route','fixture','openai',0,NULL,NULL,'Responses',0,0);
                CREATE TABLE provider_key(id TEXT,alias TEXT,masked TEXT,enabled INTEGER,protocol TEXT,modelsJson TEXT,scopeSource TEXT,probedAt INTEGER,providerId TEXT,createdAt INTEGER);
                INSERT INTO provider_key VALUES('key',NULL,'fixture',1,'Responses','[]',NULL,NULL,'route',0);
                CREATE TABLE provider_endpoint(id TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,providerId TEXT,createdAt INTEGER);
                INSERT INTO provider_endpoint VALUES('ep','openai','https://fixture.example.invalid/v1',1,'route',0);
                CREATE TABLE model(id TEXT,modelId TEXT,displayName TEXT,text INTEGER,vision INTEGER,imageGen INTEGER,effortsJson TEXT,defaultEffort TEXT,contextWindow INTEGER,maxTokens INTEGER,sortOrder INTEGER,providerId TEXT,createdAt INTEGER);
                INSERT INTO model VALUES('row','fixture','fixture',1,0,0,'{}',NULL,NULL,NULL,0,'route',0);").unwrap();
            conn.execute(
                "INSERT INTO cli_sdk VALUES('codex',?1,?2,1,'installed')",
                rusqlite::params![bin.to_string_lossy(), VERIFIED_VERSION],
            )
            .unwrap();
            let batch = create_batch(
                &conn,
                &CreateBatchInput {
                    project_id: "p".into(),
                    scope_kind: "story".into(),
                    story_ids: vec!["STORY-001".into()],
                    feature_id: Some("FEAT-001".into()),
                    baseline_hash: head(&root).unwrap(),
                    idempotency_key: "fixture".into(),
                    request_digest: "fixture".into(),
                    dependencies: vec![],
                },
            )
            .unwrap();
            let task = &batch.tasks[0].id;
            pkg.batch_id = Some(batch.id);
            pkg.package_hash = authority::package_hash(&pkg).unwrap();
            authority::validate_input(&conn, &pkg).unwrap();
            let created = create_package(&conn, &pkg).unwrap();
            for obligation in &pkg.obligations {
                map_obligation(
                    &conn,
                    &MapObligationInput {
                        project_id: "p".into(),
                        package_id: created.id.clone(),
                        package_revision: created.revision,
                        obligation_id: obligation.obligation_id.clone(),
                        task_id: task.clone(),
                        validation_item_id: format!("validate-{}", obligation.obligation_id),
                    },
                )
                .unwrap();
            }
            confirm_package(&conn, "p", &created.id, created.revision).unwrap();
            let input = FreezeRuntimePlanInput {
                project_id: "p".into(),
                task_id: task.clone(),
                provider_id: "route".into(),
                model_ref: "fixture".into(),
                effort: None,
            };
            let frozen = freeze_runtime_plan(&conn, &input).unwrap();
            let projected = super::super::task_plan_status(&conn, "p", task)
                .unwrap()
                .unwrap();
            assert_eq!(projected.authorization_state, "missing");
            assert_eq!(projected.runtime.unwrap().baseline, frozen.runtime.baseline);
            assert_eq!(
                freeze_runtime_plan(&conn, &input).unwrap().plan.id,
                frozen.plan.id
            );
            assert!(
                matches!(preflight(&conn, "p", task), Err(e) if e.contains("NO_AUTHORIZATION"))
            );
            let authorization = authorize_plan(
                &conn,
                &AuthorizePlanInput {
                    project_id: "p".into(),
                    plan_id: frozen.plan.id,
                    actor_ref: "local-user".into(),
                    source: "user".into(),
                    scope: "task".into(),
                    expires_at: None,
                },
            )
            .unwrap();
            assert!(
                super::super::task_plan_status(&conn, "p", task)
                    .unwrap()
                    .unwrap()
                    .check
                    .ready
            );
            conn.execute(
                "UPDATE provider_endpoint SET baseUrl='https://changed.example.invalid/v1'",
                [],
            )
            .unwrap();
            assert!(matches!(preflight(&conn, "p", task), Err(e) if e.contains("RUNTIME_CHANGED")));
            conn.execute(
                "UPDATE provider_endpoint SET baseUrl='https://fixture.example.invalid/v1'",
                [],
            )
            .unwrap();
            let mut prepared = preflight(&conn, "p", task).unwrap();
            prepared.receipt = reserve(&conn, &prepared, "launch-1").unwrap().0;
            let id = prepared.receipt.clone();
            if let Some(kind) = interrupt {
                // Inject interruption exactly after the final pre-spawn check.
                let mutation = if kind == "revoke" {
                    "UPDATE execution_plan_authorization SET revokedAt=1;"
                } else {
                    "UPDATE execution_worker_receipt SET stopRequested=1 WHERE id=NEW.id;"
                };
                let state = if kind == "stop-running" {
                    "running"
                } else {
                    "spawning"
                };
                conn.execute_batch(&format!("CREATE TRIGGER interrupt_suspended_fixture AFTER UPDATE OF state ON execution_worker_receipt WHEN NEW.state='{state}' BEGIN {mutation} END;")).unwrap();
            }
            let result = run_worker(
                &FixtureHost {
                    conn: &conn,
                    worktrees: temp_worktrees.clone(),
                },
                prepared,
            );
            let (state, actual, artifacts): (String, String, Option<String>) = conn
                .query_row(
                    "SELECT state,worktree,artifactJson FROM execution_worker_receipt WHERE id=?1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            let actual = PathBuf::from(actual);
            assert_eq!(head(&actual).unwrap(), frozen.runtime.baseline);
            assert!(!root.join("worker-output.txt").exists());
            if interrupt == Some("stop-running") {
                result.unwrap();
                let task = read_task(&conn, "p", task).unwrap();
                assert_eq!(state, "cancelled");
                assert_eq!(task.status, "cancelled");
                assert!(!task.active_key_held && !task.stop_pending);
                assert!(artifacts.is_some());
            } else if let Some(kind) = interrupt {
                let expected = if kind == "revoke" {
                    "AUTHORIZATION_REVOKED_OR_PLAN_CHANGED"
                } else {
                    "STOP_REQUESTED_OR_FENCE_LOST"
                };
                assert!(matches!(result, Err(e) if e.contains(expected)));
                assert!(!actual.join("worker-output.txt").exists());
                assert_eq!(state, "launch_aborted");
                assert!(artifacts.is_none());
            } else {
                result.unwrap();
                assert!(actual.join("worker-output.txt").is_file());
                assert_eq!(state, "verifying");
                assert_eq!(read_task(&conn, "p", task).unwrap().status, "verifying");
                assert!(artifacts.unwrap().contains("worker-output.txt"));
                let assessment = delivery::query_task_delivery(&conn, "p", task).unwrap();
                assert!(!assessment.technical_ready);
                revoke_plan_authorization(&conn, "p", &authorization.id).unwrap();
                let revoked = delivery::query_task_delivery(&conn, "p", task).unwrap();
                assert!(!revoked.technical_ready);
                assert!(revoked
                    .blockers
                    .iter()
                    .any(|e| e.contains("AUTHORIZATION_REVOKED")));
                assert_eq!(
                    super::super::task_plan_status(&conn, "p", task)
                        .unwrap()
                        .unwrap()
                        .authorization_state,
                    "revoked"
                );
            }
            std::fs::remove_dir_all(temp_worktrees).unwrap();
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn fake_dispatch_and_state_injection_refuse_non_smoke_database() {
        let conn = Connection::open_in_memory().unwrap();
        assert!(super::super::require_isolated_smoke(&conn).is_err());
    }

    #[test]
    fn dependency_read_rejects_escape_replacement_and_size_mismatch() {
        let root = std::env::temp_dir().join(new_id("dependency-read-test"));
        std::fs::create_dir_all(root.join("nested")).unwrap();
        std::fs::write(root.join("nested/input.txt"), b"exact bytes").unwrap();
        let mut expected = delivery::ArtifactEntry {
            relative_uri: "nested/input.txt".into(),
            sha256: digest(b"exact bytes"),
            bytes: 11,
        };
        assert_eq!(
            dependency_bytes(&root, &expected.relative_uri, &expected).unwrap(),
            b"exact bytes"
        );
        for invalid in [
            "../input.txt",
            "nested//input.txt",
            "nested/./input.txt",
            "C:/input.txt",
            "nested\\input.txt",
        ] {
            assert!(dependency_bytes(&root, invalid, &expected).is_err());
        }
        expected.bytes = 12;
        assert!(dependency_bytes(&root, &expected.relative_uri, &expected).is_err());
        expected.bytes = 11;
        std::fs::write(root.join("nested/input.txt"), b"other bytes").unwrap();
        assert!(dependency_bytes(&root, &expected.relative_uri, &expected).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn dependency_file_guard_prevents_write_and_delete_during_execution() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(new_id("dependency-lock-test"));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("input.txt");
        std::fs::write(&path, b"input").unwrap();
        let guard = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        assert!(std::fs::write(&path, b"changed").is_err());
        assert!(std::fs::remove_file(&path).is_err());
        drop(guard);
        std::fs::write(&path, b"after reap").unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn native_dependencies_require_verified_revision_and_consume_exact_files() {
        use std::fs;
        struct DependencyHost<'a> {
            conn: &'a Connection,
            worktrees: PathBuf,
        }
        impl WorkerHost for DependencyHost<'_> {
            fn connection<T>(
                &self,
                f: impl FnOnce(&Connection) -> Result<T, String>,
            ) -> Result<T, String> {
                f(self.conn)
            }
            fn worktree_root(&self) -> Result<PathBuf, String> {
                Ok(self.worktrees.clone())
            }
            fn command(&self, p: &Prepared, worktree: &Path) -> Result<Command, String> {
                let story = read_task(self.conn, &p.project, &p.task)?.story_id;
                let action = if story == "STORY-001" {
                    "more > nul & mkdir outputs & echo first>outputs\\report.txt & echo second>outputs\\second.txt"
                } else {
                    "more > nul & type .nestcraft-dependencies\\STORY-001\\report.final\\outputs\\report.txt > consumed-output.txt"
                };
                let mut command = Command::new(&p.runtime.executable);
                command.args(["/d", "/c", action]).current_dir(worktree);
                Ok(command)
            }
        }
        for collision in [false, true] {
            let (conn, root, saved) =
                dispatch_preparation::tests::verified_consumption_fixture_mode(collision);
            let worktrees = std::env::temp_dir().join(new_id("dependency-worker-test"));
            let host = DependencyHost {
                conn: &conn,
                worktrees: worktrees.clone(),
            };
            let executable =
                PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe");
            conn.execute_batch("CREATE TABLE cli_sdk(id TEXT,path TEXT,version TEXT,enabled INTEGER,installState TEXT);
            CREATE TABLE provider(id TEXT,name TEXT,protocol TEXT,disabled INTEGER,headersJson TEXT,fingerprintJson TEXT,apiMode TEXT,sortOrder INTEGER,createdAt INTEGER);
            INSERT INTO provider VALUES('route','fixture','openai',0,NULL,NULL,'Responses',0,0);
            CREATE TABLE provider_key(id TEXT,alias TEXT,masked TEXT,enabled INTEGER,protocol TEXT,modelsJson TEXT,scopeSource TEXT,probedAt INTEGER,providerId TEXT,createdAt INTEGER);
            INSERT INTO provider_key VALUES('key',NULL,'fixture',1,'Responses','[]',NULL,NULL,'route',0);
            CREATE TABLE provider_endpoint(id TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,providerId TEXT,createdAt INTEGER);
            INSERT INTO provider_endpoint VALUES('ep','openai','https://fixture.example.invalid/v1',1,'route',0);
            CREATE TABLE model(id TEXT,modelId TEXT,displayName TEXT,text INTEGER,vision INTEGER,imageGen INTEGER,effortsJson TEXT,defaultEffort TEXT,contextWindow INTEGER,maxTokens INTEGER,sortOrder INTEGER,providerId TEXT,createdAt INTEGER);
            INSERT INTO model VALUES('row','fixture','fixture',1,0,0,'{}',NULL,NULL,NULL,0,'route',0);").unwrap();
            conn.execute(
                "INSERT INTO cli_sdk VALUES('codex',?1,?2,1,'installed')",
                rusqlite::params![executable.to_string_lossy(), VERIFIED_VERSION],
            )
            .unwrap();
            let producer = saved
                .batch
                .tasks
                .iter()
                .find(|t| t.story_id == "STORY-001")
                .unwrap();
            let consumer = saved
                .batch
                .tasks
                .iter()
                .find(|t| t.story_id == "STORY-002")
                .unwrap();
            super::super::confirm_task_package(
                &conn,
                "p",
                &producer.id,
                &saved.package.id,
                saved.package.revision,
                &saved.package.package_hash,
            )
            .unwrap();
            let mut prepared = Vec::new();
            for task in [producer, consumer] {
                let frozen = freeze_runtime_plan(
                    &conn,
                    &FreezeRuntimePlanInput {
                        project_id: "p".into(),
                        task_id: task.id.clone(),
                        provider_id: "route".into(),
                        model_ref: "fixture".into(),
                        effort: None,
                    },
                )
                .unwrap();
                authorize_plan(
                    &conn,
                    &AuthorizePlanInput {
                        project_id: "p".into(),
                        plan_id: frozen.plan.id,
                        actor_ref: "fixture-user".into(),
                        source: "user".into(),
                        scope: "task".into(),
                        expires_at: None,
                    },
                )
                .unwrap();
                if task.id == producer.id {
                    let mut p = preflight(&conn, "p", &task.id).unwrap();
                    p.receipt = reserve(&conn, &p, &format!("launch-{}", task.story_id))
                        .unwrap()
                        .0;
                    prepared.push(p);
                }
            }
            assert!(
                claim_task(&conn, "p", &consumer.id, "fixture", 0, 60000, "fixture")
                    .unwrap_err()
                    .contains("DEPENDENCY_UNMET")
            );
            run_worker(&host, prepared.remove(0)).unwrap();
            let produced = read_task(&conn, "p", &producer.id).unwrap();
            let (tree, artifact_json): (String, String) = conn
                .query_row(
                    "SELECT worktree,artifactJson FROM execution_worker_receipt WHERE taskId=?1",
                    [&producer.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            let artifacts: delivery::ArtifactManifest =
                serde_json::from_str(&artifact_json).unwrap();
            let producer_plan = plan_status_for_task(&conn, "p", &producer.id, now_ms())
                .unwrap()
                .unwrap()
                .plan;
            let context = delivery::DeliveryContext {
                project_id: "p".into(),
                task_id: producer.id.clone(),
                attempt_id: produced.current_attempt_id.clone().unwrap(),
                task_fence: produced.fencing_token,
                package_id: saved.package.id.clone(),
                package_revision: saved.package.revision,
                plan_hash: producer_plan.plan_hash.clone(),
                requirement_hash: producer_plan.requirement_hash.clone(),
                source_manifest_hash: producer_plan.requirement_hash.clone(),
                ac_hash: producer_plan.ac_hash.clone(),
                design_hash: producer_plan.design_hash.clone(),
                consumed_baseline: head(&root).unwrap(),
                environment_fingerprint: producer_plan.capability_manifest_hash.clone(),
            };
            assert_eq!(produced.status, "verifying");
            let worker_receipt: String = conn
                .query_row(
                    "SELECT id FROM execution_worker_receipt WHERE taskId=?1",
                    [&producer.id],
                    |r| r.get(0),
                )
                .unwrap();
            let settlement = TechnicalSettlementInput {
                project_id: "p".into(),
                task_id: producer.id.clone(),
                expected_worker_receipt_id: worker_receipt,
                expected_attempt_id: context.attempt_id.clone(),
                expected_task_fence: context.task_fence,
                expected_plan_hash: context.plan_hash.clone(),
                expected_delivery_binding_hash: delivery::binding_hash(&context, &artifacts)
                    .unwrap(),
            };
            let actor = delivery::verifier::TrustedMain::test();
            let error = settle_verified_task(&conn, &actor, &settlement).unwrap_err();
            assert!(error.contains("NOT_READY"), "{error}");
            assert_eq!(
                read_task(&conn, "p", &producer.id).unwrap().status,
                "verifying"
            );
            // Isolated negative state injection is rolled back. The positive
            // producer below must only advance through the trusted service.
            {
                let fake = conn.unchecked_transaction().unwrap();
                transition_task_in(
                    &fake,
                    "p",
                    &producer.id,
                    produced.revision,
                    produced.fencing_token,
                    "succeeded",
                    None,
                )
                .unwrap();
                let error = delivery::resolve_verified_artifact(
                    &fake,
                    "p",
                    &producer.id,
                    "report.final",
                    None,
                )
                .unwrap_err();
                assert!(error.contains("NOT_VERIFIED"), "{error}");
            }
            assert_eq!(
                conn.query_row(
                    "SELECT count(*) FROM execution_artifact_consumption",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                0
            );
            for (id, method) in saved
                .package
                .obligations
                .iter()
                .filter(|o| o.owner_story_id == "STORY-001")
                .map(|o| (o.obligation_id.clone(), o.method_ref.clone().unwrap()))
                .chain(std::iter::once((
                    delivery::FINAL_REVIEW.into(),
                    "review:final-diff".into(),
                )))
            {
                delivery::record_review(
                    &conn,
                    &context,
                    &artifacts,
                    &delivery::ReviewInput {
                        obligation_id: id,
                        method_ref: method,
                        outcome: "passed".into(),
                        summary: "Fixture observed two exact declared output files".into(),
                        decision_ref: "local-fixture-reviewed".into(),
                        evidence_files: vec![
                            "outputs/report.txt".into(),
                            "outputs/second.txt".into(),
                            ".nestcraft-evidence/changes.patch".into(),
                        ],
                        design_files: vec![],
                        software_files: vec![],
                        design_conditions: None,
                        software_conditions: None,
                        open_differences: vec![],
                    },
                )
                .unwrap();
            }
            assert!(
                delivery::query_task_delivery(&conn, "p", &producer.id)
                    .unwrap()
                    .technical_ready
            );
            for changed in ["receipt", "attempt", "fence", "plan", "binding", "project"] {
                let mut wrong = settlement.clone();
                match changed {
                    "receipt" => wrong.expected_worker_receipt_id.push_str("-old"),
                    "attempt" => wrong.expected_attempt_id.push_str("-old"),
                    "fence" => wrong.expected_task_fence += 1,
                    "plan" => wrong.expected_plan_hash.push_str("-old"),
                    "binding" => wrong.expected_delivery_binding_hash.push_str("-old"),
                    "project" => wrong.project_id = "other".into(),
                    _ => unreachable!(),
                }
                assert!(
                    settle_verified_task(&conn, &actor, &wrong).is_err(),
                    "{changed}"
                );
                assert_eq!(
                    read_task(&conn, "p", &producer.id).unwrap().status,
                    "verifying"
                );
            }
            // A fake terminal flag with otherwise valid evidence is not an
            // idempotent trusted settlement receipt and cannot be backfilled.
            conn.execute(
                "UPDATE execution_task SET status='succeeded',activeKeyHeld=0 WHERE id=?1",
                [&producer.id],
            )
            .unwrap();
            assert!(settle_verified_task(&conn, &actor, &settlement)
                .unwrap_err()
                .contains("TRUSTED_RECEIPT_MISSING"));
            conn.execute(
                "UPDATE execution_task SET status='verifying',activeKeyHeld=1 WHERE id=?1",
                [&producer.id],
            )
            .unwrap();
            conn.execute(
                "UPDATE execution_worker_receipt SET unknownSideEffects=1 WHERE taskId=?1",
                [&producer.id],
            )
            .unwrap();
            assert!(settle_verified_task(&conn, &actor, &settlement)
                .unwrap_err()
                .contains("EFFECTS_NOT_CONFIRMED"));
            conn.execute(
                "UPDATE execution_worker_receipt SET unknownSideEffects=0 WHERE taskId=?1",
                [&producer.id],
            )
            .unwrap();
            conn.execute(
                "UPDATE execution_plan_authorization SET revokedAt=1 WHERE planHash=?1",
                [&context.plan_hash],
            )
            .unwrap();
            assert!(settle_verified_task(&conn, &actor, &settlement).is_err());
            conn.execute(
                "UPDATE execution_plan_authorization SET revokedAt=NULL WHERE planHash=?1",
                [&context.plan_hash],
            )
            .unwrap();
            let source_path = root.join("docs/Plan/Story/STORY-001-test.md");
            let source_bytes = fs::read(&source_path).unwrap();
            let mut changed_source = source_bytes.clone();
            changed_source.extend_from_slice(b"\nchanged after verification\n");
            fs::write(&source_path, changed_source).unwrap();
            assert!(settle_verified_task(&conn, &actor, &settlement).is_err());
            fs::write(&source_path, source_bytes).unwrap();
            let events_before: i64 = conn
                .query_row("SELECT count(*) FROM execution_event", [], |r| r.get(0))
                .unwrap();
            conn.execute_batch("CREATE TRIGGER reject_technical_settlement BEFORE INSERT ON execution_event WHEN NEW.eventType='task.technical_settled' BEGIN SELECT RAISE(ABORT,'injected technical settlement failure'); END;").unwrap();
            assert!(settle_verified_task(&conn, &actor, &settlement)
                .unwrap_err()
                .contains("injected technical settlement failure"));
            assert_eq!(
                read_task(&conn, "p", &producer.id).unwrap().status,
                "verifying"
            );
            assert_eq!(
                conn.query_row("SELECT count(*) FROM execution_event", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                events_before
            );
            conn.execute_batch("DROP TRIGGER reject_technical_settlement")
                .unwrap();
            for change in [
                "UPDATE execution_plan_authorization SET revokedAt=1;",
                "UPDATE execution_worker_receipt SET stopRequested=1;",
            ] {
                conn.execute_batch(&format!("CREATE TRIGGER change_during_technical_settlement AFTER INSERT ON execution_event WHEN NEW.eventType='task.technical_settled' BEGIN {change} END;")).unwrap();
                assert!(settle_verified_task(&conn, &actor, &settlement).is_err());
                assert_eq!(
                    read_task(&conn, "p", &producer.id).unwrap().status,
                    "verifying"
                );
                assert_eq!(
                    conn.query_row("SELECT count(*) FROM execution_event", [], |r| r
                        .get::<_, i64>(0))
                        .unwrap(),
                    events_before
                );
                assert_eq!(conn.query_row("SELECT count(*) FROM execution_plan_authorization WHERE revokedAt IS NOT NULL", [], |r|r.get::<_,i64>(0)).unwrap(), 0);
                assert_eq!(
                    conn.query_row(
                        "SELECT count(*) FROM execution_worker_receipt WHERE stopRequested<>0",
                        [],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                    0
                );
                conn.execute_batch("DROP TRIGGER change_during_technical_settlement")
                    .unwrap();
            }
            let settled = settle_verified_task(&conn, &actor, &settlement).unwrap();
            assert_eq!(settled.status, "succeeded");
            assert!(!settled.active_key_held);
            let events_after: i64 = conn
                .query_row("SELECT count(*) FROM execution_event", [], |r| r.get(0))
                .unwrap();
            let duplicate = settle_verified_task(&conn, &actor, &settlement).unwrap();
            assert_eq!(duplicate.revision, settled.revision);
            assert_eq!(
                conn.query_row("SELECT count(*) FROM execution_event", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                events_after
            );
            let revision =
                delivery::resolve_verified_artifact(&conn, "p", &producer.id, "report.final", None)
                    .unwrap();
            assert!(delivery::resolve_verified_artifact(
                &conn,
                "p",
                &producer.id,
                "report.final",
                Some(&format!("sha256:{}", "a".repeat(64)))
            )
            .is_err());
            let mut consumer_prepared = preflight(&conn, "p", &consumer.id).unwrap();
            consumer_prepared.receipt = reserve(&conn, &consumer_prepared, "launch-consumer")
                .unwrap()
                .0;
            let consumer_receipt = consumer_prepared.receipt.clone();
            let result = run_worker(&host, consumer_prepared);
            if collision {
                assert!(result
                    .unwrap_err()
                    .contains("DEPENDENCY_DIRECTORY_COLLISION_OR_UNAVAILABLE"));
                let (state, tree): (String, String) = conn
                    .query_row(
                        "SELECT state,worktree FROM execution_worker_receipt WHERE id=?1",
                        [consumer_receipt],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .unwrap();
                assert_eq!(state, "launching");
                assert!(!Path::new(&tree).join("consumed-output.txt").exists());
                fs::remove_dir_all(worktrees).unwrap();
                fs::remove_dir_all(root).unwrap();
                continue;
            }
            result.unwrap();
            let (consumer_tree, installed): (String, String) = conn
                .query_row(
                    "SELECT worktree,dependencyJson FROM execution_worker_receipt WHERE taskId=?1",
                    [&consumer.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            let installation: DependencyInstallation = serde_json::from_str(&installed).unwrap();
            assert_eq!(installation.files.len(), 2);
            assert_eq!(installation.files[0].revision, revision);
            let path = PathBuf::from(&consumer_tree).join(&installation.files[0].relative_uri);
            assert_eq!(
                fs::read(&path).unwrap(),
                fs::read(Path::new(&tree).join("outputs/report.txt")).unwrap()
            );
            assert_eq!(
                fs::read(Path::new(&consumer_tree).join("consumed-output.txt")).unwrap(),
                fs::read(&path).unwrap()
            );
            validate_task_dependency_files(&conn, "p", &consumer.id).unwrap();
            let original = fs::read(&path).unwrap();
            let mut permissions = fs::metadata(&path).unwrap().permissions();
            permissions.set_readonly(false);
            fs::set_permissions(&path, permissions).unwrap();
            fs::write(&path, b"tampered").unwrap();
            assert!(validate_task_dependency_files(&conn, "p", &consumer.id)
                .unwrap_err()
                .contains("DEPENDENCY_FILE_CHANGED"));
            fs::write(&path, &original).unwrap();
            conn.execute(
                "UPDATE execution_plan_authorization SET revokedAt=1 WHERE planHash=?1",
                [&installation.plan_hash],
            )
            .unwrap();
            assert!(validate_task_dependency_files(&conn, "p", &consumer.id)
                .unwrap_err()
                .contains("AUTHORIZATION_REVOKED"));
            conn.execute("UPDATE execution_plan_authorization SET revokedAt=NULL", [])
                .unwrap();
            fs::write(
                Path::new(&tree).join("outputs/report.txt"),
                b"producer changed",
            )
            .unwrap();
            assert!(validate_task_dependency_files(&conn, "p", &consumer.id).is_err());
            assert!(settle_verified_task(&conn, &actor, &settlement).is_err());
            // Test cleanup only: all fixture processes are reaped, paths are fixed
            // temporary roots, read-only files are explicitly restored before delete.
            for file in &installation.files {
                let path = PathBuf::from(&consumer_tree).join(&file.relative_uri);
                let mut permissions = fs::metadata(&path).unwrap().permissions();
                permissions.set_readonly(false);
                fs::set_permissions(&path, permissions).unwrap();
            }
            let manifest = Path::new(&consumer_tree).join(".nestcraft-dependencies/manifest.json");
            let mut permissions = fs::metadata(&manifest).unwrap().permissions();
            permissions.set_readonly(false);
            fs::set_permissions(&manifest, permissions).unwrap();
            fs::remove_dir_all(worktrees).unwrap();
            fs::remove_dir_all(root).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn native_worker_consumes_archived_publication_after_producer_tree_cleanup() {
        published_worker_case("success", false);
        published_worker_case("success", true);
    }

    #[cfg(windows)]
    #[test]
    fn native_worker_published_query_layers_copy_identity_and_faults() {
        published_worker_case("query", true);
    }

    #[cfg(windows)]
    #[test]
    fn native_worker_publication_guard_stops_tree_on_fault_or_cancellation() {
        for mode in [
            "revoked",
            "corrupt",
            "cancelled",
            "restart",
            "authorization",
        ] {
            published_worker_case(mode, false);
        }
    }

    #[cfg(windows)]
    #[test]
    fn native_worker_publication_ignores_unrelated_terminal_history() {
        published_worker_case("history", false);
    }

    #[cfg(windows)]
    pub(super) fn published_worker_case(mode: &str, cross_feature: bool) {
        let crash = mode == consumer_scope_tests::PLATFORM_READ_CRASH;
        let positive = matches!(mode, "success" | "history" | "query") || crash;
        use std::{cell::RefCell, fs, os::windows::process::CommandExt};

        fn clear_readonly(root: &Path) {
            for child in fs::read_dir(root).unwrap() {
                let child = child.unwrap();
                if child.file_type().unwrap().is_dir() {
                    clear_readonly(&child.path());
                } else {
                    let mut permissions = child.metadata().unwrap().permissions();
                    if permissions.readonly() {
                        permissions.set_readonly(false);
                        fs::set_permissions(child.path(), permissions).unwrap();
                    }
                }
            }
        }

        struct StoreScope;
        impl Drop for StoreScope {
            fn drop(&mut self) {
                FIXTURE_PUBLICATION_STORE.with(|slot| slot.replace(None));
            }
        }

        struct Injection {
            task: String,
            producer_task: String,
            publication: publications::PublicationSummary,
            original_authorization: String,
            plan_id: String,
            archive_object: PathBuf,
        }

        struct PublishedHost<'a> {
            conn: &'a Connection,
            worktrees: PathBuf,
            store: PathBuf,
            mode: &'a str,
            injection: RefCell<Option<Injection>>,
            injected: std::cell::Cell<bool>,
        }
        impl WorkerHost for PublishedHost<'_> {
            fn connection<T>(
                &self,
                f: impl FnOnce(&Connection) -> Result<T, String>,
            ) -> Result<T, String> {
                worker_host_tests::poll_if_requested(self.conn)?;
                let mut next = self.injection.borrow_mut();
                if let Some(injection) = next.as_ref() {
                    let run: Option<(String, String)> = self.conn.query_row(
                        "SELECT id,worktree FROM execution_worker_receipt WHERE taskId=?1 AND state='running'",
                        [&injection.task], |r| Ok((r.get(0)?, r.get(1)?)),
                    ).optional().map_err(|e| e.to_string())?;
                    if let Some((receipt, root)) = run.filter(|(_, root): &(String, String)| {
                        Path::new(root).join("child-ready.txt").is_file()
                    }) {
                        match self.mode {
                            "revoked" => {
                                let b = publications::host::for_consumer(
                                    self.conn,
                                    "p",
                                    &injection.task,
                                )?;
                                let p = &injection.publication;
                                publications::revoke_artifact_publication(
                                    self.conn,
                                    &b,
                                    &p.publication_id,
                                    &p.publication_hash,
                                    "worker-revoke-fixture",
                                    "fixture revocation",
                                    &publications::host::test_decision(
                                        &p.publication_hash,
                                        &injection.producer_task,
                                        "report.final",
                                    ),
                                )?;
                            }
                            "corrupt" => fs::write(&injection.archive_object, b"tampered CAS")
                                .map_err(|e| e.to_string())?,
                            "cancelled" => request_worker_stop(
                                self.conn,
                                "p",
                                &injection.task,
                                Some(&receipt),
                            )?,
                            "restart" => recover_host(self.conn)?,
                            "authorization" => {
                                revoke_plan_authorization(
                                    self.conn,
                                    "p",
                                    &injection.original_authorization,
                                )?;
                                authorize_plan(
                                    self.conn,
                                    &AuthorizePlanInput {
                                        project_id: "p".into(),
                                        plan_id: injection.plan_id.clone(),
                                        actor_ref: "replacement".into(),
                                        source: "user".into(),
                                        scope: "task".into(),
                                        expires_at: None,
                                    },
                                )?;
                            }
                            _ => unreachable!(),
                        }
                        assert!(Path::new(&root).join("child-ready.txt").is_file());
                        self.injected.set(true);
                        next.take();
                    }
                }
                drop(next);
                f(self.conn)
            }
            fn worktree_root(&self) -> Result<PathBuf, String> {
                Ok(self.worktrees.clone())
            }
            fn publication_store_root(&self) -> Result<PathBuf, String> {
                Ok(self.store.clone())
            }
            fn command(&self, p: &Prepared, worktree: &Path) -> Result<Command, String> {
                let story = read_task(self.conn, &p.project, &p.task)?.story_id;
                if let Some(command) = worker_host_tests::command_if_requested(p, worktree, &story)?
                {
                    return Ok(command);
                }
                let args = if story == "STORY-001" {
                    "more > nul & mkdir outputs & echo exact-published-bytes>outputs\\report.txt"
                } else if matches!(self.mode, "success" | "history" | "query")
                    || self.mode == consumer_scope_tests::PLATFORM_READ_CRASH
                {
                    "more > nul & type .nestcraft-dependencies\\STORY-001\\report.final\\outputs\\report.txt > consumed-output.txt"
                } else {
                    // The root marks readiness and waits for a real child. The
                    // production Job verifies there are no writers left.
                    r#"more > nul & type .nestcraft-dependencies\STORY-001\report.final\outputs\report.txt > consumed-output.txt & echo ready>child-ready.txt & ping -n 5 127.0.0.1 >nul & echo late>child-late.txt"#
                };
                let mut command = Command::new(
                    PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe"),
                );
                command
                    .args(["/d", "/c", args])
                    .current_dir(worktree)
                    .creation_flags(0x08000000 | 0x00000004);
                Ok(command)
            }
            fn finish_command(&self, command: &mut Command) {
                worker_host_tests::finish_command_if_requested(command);
            }
        }

        let (memory, root, producer_dispatch) =
            dispatch_preparation::tests::published_producer_fixture(cross_feature);
        let worktrees = std::env::temp_dir().join(if crash {
            "platform-read-worker".into()
        } else {
            new_id("published-input-worker")
        });
        fs::create_dir_all(worktrees.join("db")).unwrap();
        memory.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,title TEXT,cliId TEXT,providerId TEXT,modelId TEXT,draft TEXT,createdAt INTEGER,updatedAt INTEGER,featureId TEXT,featureTitle TEXT,featureSourceHash TEXT,sessionRole TEXT,runner TEXT,permissionMode TEXT)").unwrap();
        memory
            .execute(
                "VACUUM INTO ?1",
                [worktrees.join("db/workbench.db").to_string_lossy().as_ref()],
            )
            .unwrap();
        drop(memory);
        let conn = Connection::open(worktrees.join("db/workbench.db")).unwrap();
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        let store_root =
            if worker_host_tests::active() || crash || consumer_scope_tests::needs_data_dir_store()
            {
                worktrees.join("execution-artifacts")
            } else {
                std::env::temp_dir().join(new_id("published-input-cas"))
            };
        let host = PublishedHost {
            conn: &conn,
            worktrees: worktrees.clone(),
            store: store_root.clone(),
            mode,
            injection: RefCell::new(None),
            injected: std::cell::Cell::new(false),
        };
        let _scope = StoreScope;
        FIXTURE_PUBLICATION_STORE
            .with(|slot| assert!(slot.replace(Some(store_root.clone())).is_none()));
        let executable =
            PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/cmd.exe");
        conn.execute_batch("CREATE TABLE cli_sdk(id TEXT,path TEXT,version TEXT,enabled INTEGER,installState TEXT);
            CREATE TABLE provider(id TEXT,name TEXT,protocol TEXT,disabled INTEGER,headersJson TEXT,fingerprintJson TEXT,apiMode TEXT,sortOrder INTEGER,createdAt INTEGER);
            INSERT INTO provider VALUES('route','fixture','openai',0,NULL,NULL,'Responses',0,0);
            CREATE TABLE provider_key(id TEXT,alias TEXT,masked TEXT,enabled INTEGER,protocol TEXT,modelsJson TEXT,scopeSource TEXT,probedAt INTEGER,providerId TEXT,createdAt INTEGER);
            INSERT INTO provider_key VALUES('key',NULL,'fixture',1,'Responses','[]',NULL,NULL,'route',0);
            CREATE TABLE provider_endpoint(id TEXT,protocol TEXT,baseUrl TEXT,enabled INTEGER,providerId TEXT,createdAt INTEGER);
            INSERT INTO provider_endpoint VALUES('ep','openai','https://fixture.example.invalid/v1',1,'route',0);
            CREATE TABLE model(id TEXT,modelId TEXT,displayName TEXT,text INTEGER,vision INTEGER,imageGen INTEGER,effortsJson TEXT,defaultEffort TEXT,contextWindow INTEGER,maxTokens INTEGER,sortOrder INTEGER,providerId TEXT,createdAt INTEGER);
            INSERT INTO model VALUES('row','fixture','fixture',1,0,0,'{}',NULL,NULL,NULL,0,'route',0);").unwrap();
        conn.execute(
            "INSERT INTO cli_sdk VALUES('codex',?1,?2,1,'installed')",
            rusqlite::params![executable.to_string_lossy(), VERIFIED_VERSION],
        )
        .unwrap();

        let producer = producer_dispatch
            .batch
            .tasks
            .iter()
            .find(|t| t.story_id == "STORY-001")
            .unwrap();
        confirm_task_package(
            &conn,
            "p",
            &producer.id,
            &producer_dispatch.package.id,
            producer_dispatch.package.revision,
            &producer_dispatch.package.package_hash,
        )
        .unwrap();
        let plan = freeze_runtime_plan(
            &conn,
            &FreezeRuntimePlanInput {
                project_id: "p".into(),
                task_id: producer.id.clone(),
                provider_id: "route".into(),
                model_ref: "fixture".into(),
                effort: None,
            },
        )
        .unwrap();
        authorize_plan(
            &conn,
            &AuthorizePlanInput {
                project_id: "p".into(),
                plan_id: plan.plan.id,
                actor_ref: "fixture-user".into(),
                source: "user".into(),
                scope: "task".into(),
                expires_at: None,
            },
        )
        .unwrap();
        let mut p = preflight(&conn, "p", &producer.id).unwrap();
        p.receipt = reserve(&conn, &p, "published-producer-run").unwrap().0;
        run_worker(&host, p).unwrap();

        let produced = read_task(&conn, "p", &producer.id).unwrap();
        let (producer_tree, artifact_json, receipt): (String, String, String) = conn
            .query_row(
                "SELECT worktree,artifactJson,id FROM execution_worker_receipt WHERE taskId=?1",
                [&producer.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        let artifacts: delivery::ArtifactManifest = serde_json::from_str(&artifact_json).unwrap();
        let plan = plan_status_for_task(&conn, "p", &producer.id, now_ms())
            .unwrap()
            .unwrap()
            .plan;
        let context = delivery::DeliveryContext {
            project_id: "p".into(),
            task_id: producer.id.clone(),
            attempt_id: produced.current_attempt_id.clone().unwrap(),
            task_fence: produced.fencing_token,
            package_id: producer_dispatch.package.id.clone(),
            package_revision: producer_dispatch.package.revision,
            plan_hash: plan.plan_hash.clone(),
            requirement_hash: plan.requirement_hash.clone(),
            source_manifest_hash: plan.requirement_hash.clone(),
            ac_hash: plan.ac_hash.clone(),
            design_hash: plan.design_hash.clone(),
            consumed_baseline: head(&root).unwrap(),
            environment_fingerprint: plan.capability_manifest_hash.clone(),
        };
        for (obligation_id, method_ref) in producer_dispatch
            .package
            .obligations
            .iter()
            .filter(|o| o.owner_story_id == "STORY-001")
            .map(|o| (o.obligation_id.clone(), o.method_ref.clone().unwrap()))
            .chain(std::iter::once((
                delivery::FINAL_REVIEW.into(),
                "review:final-diff".into(),
            )))
        {
            delivery::record_review(
                &conn,
                &context,
                &artifacts,
                &delivery::ReviewInput {
                    obligation_id,
                    method_ref,
                    outcome: "passed".into(),
                    summary: "Isolated CLI producer bytes inspected".into(),
                    decision_ref: "published-input-fixture-review".into(),
                    evidence_files: vec![
                        "outputs/report.txt".into(),
                        ".nestcraft-evidence/changes.patch".into(),
                    ],
                    design_files: vec![],
                    software_files: vec![],
                    design_conditions: None,
                    software_conditions: None,
                    open_differences: vec![],
                },
            )
            .unwrap();
        }
        assert!(
            delivery::query_task_delivery(&conn, "p", &producer.id)
                .unwrap()
                .technical_ready
        );
        let settlement = TechnicalSettlementInput {
            project_id: "p".into(),
            task_id: producer.id.clone(),
            expected_worker_receipt_id: receipt,
            expected_attempt_id: context.attempt_id.clone(),
            expected_task_fence: context.task_fence,
            expected_plan_hash: context.plan_hash.clone(),
            expected_delivery_binding_hash: delivery::binding_hash(&context, &artifacts).unwrap(),
        };
        settle_verified_task(&conn, &delivery::verifier::TrustedMain::test(), &settlement).unwrap();

        publications::ensure_schema(&conn).unwrap();
        let store = publications::PublicationStore::open(&store_root, true).unwrap();
        let producer_bound = publications::host::for_consumer(&conn, "p", &producer.id).unwrap();
        // preview_hash includes the five-minute expiry bucket and publish
        // recomputes it for the CAS. Start at least 30 s inside a bucket so the
        // recheck cannot straddle the boundary (v20 seven-scenario hit :20:00).
        let bucket_ms = 300_000i64;
        let now = now_ms();
        let remaining = (now / bucket_ms + 1) * bucket_ms - now;
        if remaining < 30_000 {
            std::thread::sleep(Duration::from_millis((remaining + 100) as u64));
        }
        let preview = publications::preview_artifact_publication(
            &conn,
            &producer_bound,
            &producer.id,
            "report.final",
        )
        .unwrap();
        let operation = publications::publish_artifact_from_preview(
            &conn,
            &store,
            &producer_bound,
            &preview.preview_hash,
            &preview.expected_revision,
            "publish-real-worker-fixture",
            &publications::host::test_decision(&preview.preview_hash, &producer.id, "report.final"),
        )
        .unwrap();
        assert_eq!(operation.state, "published", "{operation:?}");
        let publication = operation.publication.unwrap();
        let expected = fs::read(Path::new(&producer_tree).join("outputs/report.txt")).unwrap();
        clear_readonly(Path::new(&producer_tree));
        fs::remove_dir_all(&producer_tree).unwrap();
        assert!(!Path::new(&producer_tree).exists());
        if crash {
            let entry = preview
                .entries
                .iter()
                .find(|entry| entry.relative_uri == "outputs/report.txt")
                .unwrap();
            consumer_scope_tests::prepare_platform_read_crash(
                &conn,
                json!({
                    "publicationId": publication.publication_id,
                    "expectedPublicationHash": publication.publication_hash,
                    "expectedRevision": publication.revision_id,
                    "fileId": entry.file_id,
                    "offset": 0,
                    "length": 1024,
                }),
                std::str::from_utf8(&expected).unwrap(),
            );
        }

        if mode == "history" {
            let history = create_batch(
                &conn,
                &CreateBatchInput {
                    project_id: "p".into(),
                    scope_kind: "feature".into(),
                    story_ids: (0..2049).map(|i| format!("STORY-HISTORY-{i}")).collect(),
                    feature_id: Some("FEAT-HISTORY".into()),
                    baseline_hash: head(&root).unwrap(),
                    idempotency_key: "unrelated-terminal-history".into(),
                    request_digest: "fixture-history".into(),
                    dependencies: Vec::new(),
                },
            )
            .unwrap();
            for task in history.tasks {
                transition_task(
                    &conn,
                    "p",
                    &task.id,
                    task.revision,
                    task.fencing_token,
                    "cancelled",
                    Some("fixture history"),
                )
                .unwrap();
            }
        }
        let consumer_bound = publications::host::for_consumer(&conn, "p", &producer.id).unwrap();
        let feature = if cross_feature {
            "FEAT-002"
        } else {
            "FEAT-001"
        };
        let selection = publications::PublishedInputSelection {
            successor_story_id: "STORY-002".into(),
            predecessor_story_id: "STORY-001".into(),
            artifact_key: "report.final".into(),
            publication_id: publication.publication_id.clone(),
            expected_publication_hash: publication.publication_hash.clone(),
            expected_revision: publication.revision_id.clone(),
            historical_acknowledged: true,
        };
        let prepare = |selections| {
            dispatch_preparation::tests::prepare_published_consumer_for_test(
                &conn,
                "p",
                feature,
                "STORY-002",
                selections,
                &consumer_bound,
                &store_root,
            )
        };
        if mode == "success" {
            conn.execute(
                "INSERT INTO project VALUES('other','code',?1)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
            let outside = create_batch(
                &conn,
                &CreateBatchInput {
                    project_id: "other".into(),
                    scope_kind: "story".into(),
                    story_ids: vec!["STORY-002".into()],
                    feature_id: Some(feature.into()),
                    baseline_hash: head(&root).unwrap(),
                    idempotency_key: "other-project-fixture".into(),
                    request_digest: "other-project-fixture".into(),
                    dependencies: vec![],
                },
            )
            .unwrap();
            let other_bound =
                publications::host::for_consumer(&conn, "other", &outside.tasks[0].id).unwrap();
            assert!(publications::check_publication_selection(
                &conn,
                &store,
                &other_bound,
                &selection
            )
            .unwrap_err()
            .contains("PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED"));
            assert!(publications::host::for_consumer(&conn, "other", &producer.id).is_err());
            let mut unacknowledged = selection.clone();
            unacknowledged.historical_acknowledged = false;
            assert!(prepare(vec![unacknowledged])
                .unwrap_err()
                .contains("HISTORICAL_ACK_REQUIRED"));
            assert!(prepare(vec![])
                .unwrap_err()
                .contains("PUBLISHED_SELECTION_MISSING"));
            assert!(prepare(vec![selection.clone(), selection.clone()])
                .unwrap_err()
                .contains("PUBLISHED_SELECTION_DUPLICATE"));
            let mut other = selection.clone();
            other.artifact_key = "other.output".into();
            assert!(prepare(vec![other])
                .unwrap_err()
                .contains("PUBLISHED_SELECTION_EXTRA"));
            let mut other = selection.clone();
            other.expected_revision = format!("sha256:{}", "1".repeat(64));
            assert!(prepare(vec![other]).is_err());
            let mut other = selection.clone();
            other.expected_publication_hash = format!("sha256:{}", "2".repeat(64));
            assert!(prepare(vec![other]).is_err());
            let before: i64 = conn
                .query_row(
                    "SELECT count(*) FROM execution_batch WHERE projectId='p'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(before, 1, "bad selections leave no partial batch");
        }
        let consumer_dispatch = prepare(vec![selection]).unwrap();
        let consumer = consumer_dispatch
            .batch
            .tasks
            .iter()
            .find(|t| t.story_id == "STORY-002")
            .unwrap();
        if mode == "query" {
            let before = conn.total_changes();
            conn.execute_batch("PRAGMA query_only=ON").unwrap();
            let s = super::published_input_queries::status_at(
                &conn,
                &consumer_bound,
                "p",
                &consumer.id,
                &store_root,
            )
            .unwrap();
            let v = serde_json::to_value(s).unwrap();
            assert_eq!(v["installation"]["state"], "notInstalled");
            assert_eq!(v["prepared"]["selections"].as_array().unwrap().len(), 1);
            assert!(v["frozen"]["inputs"].as_array().unwrap().is_empty());
            assert_eq!(conn.total_changes(), before);
            conn.execute_batch("PRAGMA query_only=OFF").unwrap();
        }
        confirm_task_package(
            &conn,
            "p",
            &consumer.id,
            &consumer_dispatch.package.id,
            consumer_dispatch.package.revision,
            &consumer_dispatch.package.package_hash,
        )
        .unwrap();
        let req = FreezeRuntimePlanInput {
            project_id: "p".into(),
            task_id: consumer.id.clone(),
            provider_id: "route".into(),
            model_ref: "fixture".into(),
            effort: None,
        };
        worker_host_tests::prepare_if_requested(&conn);
        // Existing file-only/identity fixtures and the explicit old-freeze case
        // retain their legacy snapshot. Fresh host transport cases MUST use
        // the real production freezer, not a forced launch mode.
        let plan = if worker_host_tests::fresh_freeze() || crash {
            freeze_runtime_plan(&conn, &req).unwrap()
        } else {
            freeze_runtime_plan_with_mode(&conn, &req, |conn, task| {
                assert_eq!(
                    publication_launch_mode(conn, task)?,
                    LaunchMode::FrozenPublicationRead
                );
                Ok(LaunchMode::LegacyNoMcp)
            })
            .unwrap()
        };
        worker_host_tests::check_frozen_if_requested(&conn, &plan);
        if crash {
            assert_eq!(
                frozen_launch_mode(&plan.plan).unwrap(),
                LaunchMode::FrozenPublicationRead
            );
            assert!(plan.runtime.consumer_app.is_some());
        }
        let plan_id = plan.plan.id.clone();
        let authorization = authorize_plan(
            &conn,
            &AuthorizePlanInput {
                project_id: "p".into(),
                plan_id: plan.plan.id,
                actor_ref: "fixture-user".into(),
                source: "user".into(),
                scope: "task".into(),
                expires_at: None,
            },
        )
        .unwrap();
        let mut p = preflight(&conn, "p", &consumer.id).unwrap();
        p.receipt = reserve(&conn, &p, "published-consumer-run").unwrap().0;
        let receipt_id = p.receipt.clone();
        let reservation = reserve(&conn, &p, "published-consumer-run").unwrap();
        assert_eq!(reservation, (receipt_id.clone(), false));
        if !positive && mode != "scope-restart" {
            host.injection.replace(Some(Injection {
                task: consumer.id.clone(),
                producer_task: producer.id.clone(),
                publication: publication.clone(),
                original_authorization: authorization.id,
                plan_id,
                // Test-only corruption of the archived object inside this fixture root.
                archive_object: store_root
                    .join(digest(b"p").trim_start_matches("sha256:"))
                    .join("objects")
                    .join(digest(&expected).trim_start_matches("sha256:")),
            }));
        }
        worker_host_tests::before_run_if_requested(&conn, &consumer.id, &receipt_id);
        let run = run_worker(&host, p);
        assert!(
            !crash,
            "worker read crash checkpoint was not reached: {run:?}"
        );
        if worker_host_tests::check_prelaunch_refusal_if_requested(&conn, &receipt_id, &run) {
            drop(conn);
            clear_readonly(&worktrees);
            fs::remove_dir_all(&worktrees).unwrap();
            fs::remove_dir_all(&root).unwrap();
            return;
        }
        consumer_scope_tests::audit_after_exit(&conn, &worktrees, &receipt_id);
        if mode == "scope-restart" {
            assert!(run.is_err());
            let (state, tree): (String, String) = conn
                .query_row(
                    "SELECT state,worktree FROM execution_worker_receipt WHERE id=?1",
                    [&receipt_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap();
            assert_eq!(state, "launch_aborted");
            assert!(!Path::new(&tree).join("consumed-output.txt").exists());
            assert!(read_task(&conn, "p", &consumer.id).unwrap().stop_pending);
            drop(conn);
            clear_readonly(&worktrees);
            fs::remove_dir_all(&worktrees).unwrap();
            clear_readonly(&store_root);
            fs::remove_dir_all(&store_root).unwrap();
            fs::remove_dir_all(&root).unwrap();
            return;
        }
        if mode == "restart" {
            assert_eq!(run.unwrap_err(), "WORKER_EFFECTS_UNKNOWN");
        } else {
            run.unwrap();
        }
        let (consumer_tree, installed): (String, String) = conn
            .query_row(
                "SELECT worktree,dependencyJson FROM execution_worker_receipt WHERE taskId=?1",
                [&consumer.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let manifest: Value = serde_json::from_str(&installed).unwrap();
        assert_eq!(manifest["schemaVersion"], 2);
        assert_eq!(manifest["files"][0]["inputKind"], "publishedRevision");
        let copied = Path::new(&consumer_tree)
            .join(".nestcraft-dependencies/STORY-001/report.final/outputs/report.txt");
        assert_eq!(fs::read(&copied).unwrap(), expected);
        assert_eq!(
            fs::read(Path::new(&consumer_tree).join("consumed-output.txt")).unwrap(),
            expected,
            "real supervised CLI read archive bytes after source cleanup"
        );
        let (state, unknown, error): (String, bool, Option<String>) = conn.query_row(
            "SELECT state,unknownSideEffects<>0,error FROM execution_worker_receipt WHERE id=?1", [&receipt_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).unwrap();
        if worker_host_tests::check_outcome_if_requested(
            &conn,
            &receipt_id,
            Path::new(&consumer_tree),
            &state,
            unknown,
            error.as_deref(),
        ) {
            // The host transport suite owns its stronger per-mode assertions.
        } else {
            match mode {
                "success" | "history" | "query" => {
                    assert_eq!(state, "verifying", "{error:?}");
                    validate_task_dependency_files(&conn, "p", &consumer.id).unwrap();
                    let tx = conn.unchecked_transaction().unwrap();
                    tx.execute(
                        "UPDATE execution_worker_receipt SET dependencyJson=NULL WHERE id=?1",
                        [&receipt_id],
                    )
                    .unwrap();
                    assert!(validate_task_dependency_files(&tx, "p", &consumer.id)
                        .unwrap_err()
                        .contains("INSTALLATION_MISSING"));
                    tx.rollback().unwrap();
                    if mode == "query" {
                        super::published_input_queries::tests::verify_installed_queries(
                            &conn,
                            &consumer_bound,
                            "p",
                            &consumer.id,
                            &store_root,
                            Path::new(&consumer_tree),
                            &expected,
                        );
                    }
                }
                "restart" => {
                    assert_eq!(state, "unknown");
                    assert!(unknown);
                    let t = read_task(&conn, "p", &consumer.id).unwrap();
                    assert!(t.active_key_held && t.stop_pending);
                    assert!(preflight(&conn, "p", &consumer.id).is_err());
                }
                "cancelled" => assert_eq!(state, "cancelled", "{error:?}"),
                kind => {
                    assert_eq!(state, "blocked", "{error:?}");
                    let expected = match kind {
                        "revoked" => "PUBLICATION_REVOKED",
                        "corrupt" => "PUBLICATION_CORRUPT",
                        "authorization" => "DEPENDENCY_CONSUMER_AUTHORIZATION_REVOKED",
                        _ => unreachable!(),
                    };
                    assert!(
                        error.as_deref().is_some_and(|e| e.contains(expected)),
                        "{error:?}"
                    );
                }
            }
        }
        if !positive {
            assert!(host.injected.get());
            assert!(Path::new(&consumer_tree).join("child-ready.txt").is_file());
            assert!(!Path::new(&consumer_tree).join("child-late.txt").exists());
        }
        assert_eq!(unknown, mode == "restart");
        let edges: i64 = conn
            .query_row(
                "SELECT count(*) FROM execution_dependency WHERE successorTaskId=?1",
                [&consumer.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(edges, 0, "publication is a leaf, not a live worker edge");
        let consumption:i64=conn.query_row("SELECT count(*) FROM execution_published_artifact_consumption WHERE projectId='p' AND consumerTaskId=?1",[&consumer.id],|r|r.get(0)).unwrap();
        assert_eq!(consumption, 1);
        drop(conn);
        clear_readonly(&worktrees);
        fs::remove_dir_all(&worktrees).unwrap();
        if !worker_host_tests::active() && !store_root.starts_with(&worktrees) {
            clear_readonly(&store_root);
            fs::remove_dir_all(&store_root).unwrap();
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn persistent_launch_reservation_is_idempotent_and_has_one_active_writer() {
        let conn = Connection::open_in_memory().unwrap();
        super::super::ensure_schema(&conn).unwrap();
        let mut p = Prepared {
            project: "p".into(),
            task: "t".into(),
            receipt: String::new(),
            authorization_id: "auth".into(),
            source_hash: "source".into(),
            root: PathBuf::new(),
            prompt: String::new(),
            plan: PlanView {
                id: "pl".into(),
                project_id: "p".into(),
                task_id: "t".into(),
                phase: "implement".into(),
                plan_hash: "plan".into(),
                hash_rule_version: "v1".into(),
                requirement_hash: "source".into(),
                design_hash: "design".into(),
                ac_hash: "ac".into(),
                authorization_ref: None,
                selected_cli: "codex".into(),
                model_ref: "fixture".into(),
                effort: None,
                permission_policy_hash: "policy".into(),
                capability_manifest_hash: "cap".into(),
                created_at: 0,
            },
            package: PackageView {
                id: "pk".into(),
                revision: 1,
                project_id: "p".into(),
                feature_id: "FEAT-001".into(),
                work_level: "story".into(),
                state: "confirmed".into(),
                package_hash: "package".into(),
                stories: vec![],
                obligations: vec![],
                coverage: CoverageView {
                    required: 1,
                    not_applicable: 0,
                    with_method: 1,
                    mapped: 1,
                    missing_method: vec![],
                    missing_mapping: vec![],
                    ready: true,
                },
            },
            runtime: RuntimeCandidate {
                provider_id: "fixture".into(),
                executable: "fixture.exe".into(),
                executable_hash: "exe".into(),
                version: "fixture".into(),
                capability_hash: "cap".into(),
                policy_hash: "policy".into(),
                baseline: "head".into(),
                consumer_app: None,
            },
        };
        let (first, fresh) = reserve(&conn, &p, "request-1").unwrap();
        assert!(fresh);
        let (same, fresh) = reserve(&conn, &p, "request-1").unwrap();
        assert!(!fresh);
        assert_eq!(first, same);
        assert!(reserve(&conn, &p, "request-2")
            .unwrap_err()
            .contains("WORKER_CONFLICT"));
        p.source_hash = "different-source".into();
        assert!(reserve(&conn, &p, "request-1")
            .unwrap_err()
            .contains("IDEMPOTENCY_CONFLICT"));
    }
    #[cfg(windows)]
    #[test]
    fn host_lock_prevents_a_second_reconciler_and_releases_on_exit() {
        let dir = std::env::temp_dir().join(format!("nestcraft-hostlock-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("host.lock");
        let first = acquire_host_lock(&path).unwrap();
        assert!(acquire_host_lock(&path).is_err());
        drop(first);
        drop(acquire_host_lock(&path).unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn process_job_stops_root_and_descendant_before_releasing_identity() {
        use std::os::windows::process::CommandExt;
        let mut child = Command::new("cmd.exe")
            .args(["/d", "/c", "ping -n 31 127.0.0.1 >nul"])
            .creation_flags(0x08000000 | 0x00000004)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let job = ProcessTree::attach(&child).unwrap();
        job.resume(&child).unwrap();
        let until = Instant::now() + Duration::from_secs(3);
        while job.active().unwrap() < 2 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        let observed_descendant = job.active().unwrap() >= 2;
        job.terminate().unwrap();
        child.wait().unwrap();
        assert!(observed_descendant, "fixture must create a real descendant");
        assert_eq!(job.active().unwrap(), 0);
    }
    #[test]
    fn output_capture_drains_and_declares_truncation() {
        let capture = capture_output(std::io::Cursor::new(vec![b'x'; 150_000]), 64 * 1024);
        assert_eq!(capture.bytes_observed, 150_000);
        assert_eq!(capture.bytes_retained, 64 * 1024);
        assert!(capture.truncated && !capture.complete());
        assert_eq!(capture.observed_hash, digest(&vec![b'x'; 150_000]));
    }
    #[test]
    fn output_capture_preserves_io_failure_instead_of_eof() {
        struct Broken;
        impl std::io::Read for Broken {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("fixture-read-error"))
            }
        }
        let capture = capture_output(Broken, 100);
        assert!(!capture.complete());
        assert!(capture.read_error.unwrap().contains("fixture-read-error"));
    }
    #[test]
    fn ordinary_schema_open_does_not_reconcile_a_live_worker() {
        let conn = Connection::open_in_memory().unwrap();
        super::super::ensure_schema(&conn).unwrap();
        conn.execute("INSERT INTO execution_worker_receipt(id,projectId,taskId,requestId,requestDigest,planId,planHash,packageId,packageRevision,sourceManifestHash,state,executableHash,baseline,createdAt,updatedAt) VALUES('w','p','t','r','d','pl','ph','pk',1,'s','running','ex','base',1,1)",[]).unwrap();
        ensure_schema(&conn).unwrap();
        let state: String = conn
            .query_row(
                "SELECT state FROM execution_worker_receipt WHERE id='w'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(state, "running");
        recover_host(&conn).unwrap();
        let (state, unknown): (String, bool) = conn
            .query_row(
                "SELECT state,unknownSideEffects<>0 FROM execution_worker_receipt WHERE id='w'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(state, "unknown");
        assert!(unknown);
    }
}
