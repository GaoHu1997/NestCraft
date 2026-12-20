//! FEAT-020 independent, user-authorized local command verification.
//! No AI/IPC command is registered here. Short DB connections surround execution.
use super::*;
use std::{
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
#[path = "execution_verifier_windows.rs"]
mod windows;
const VERSION: &str = "nestcraft-command-verifier-v2";
const PROFILE: &str = "nestcraft-verify";
const HELPER_HASH: &str = "sha256:9d563ee4e0441ff9d59d612013e0460ddf8e5709735c2d9f6b98b7ef8ca4eb42";
const HELPER_VERSION: &str = "0.166.0";

pub(crate) struct TrustedMain {
    actor: String,
}
impl TrustedMain {
    pub(crate) fn from_window(window: &tauri::Window) -> Result<Self, String> {
        if window.label() != "main" {
            return Err("VERIFIER_TRUSTED_MAIN_REQUIRED".into());
        }
        Ok(Self {
            actor: "trusted-main-user".into(),
        })
    }
    #[cfg(test)]
    pub(crate) fn test() -> Self {
        Self {
            actor: "isolated-test-user".into(),
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileIdentity {
    path: String,
    sha256: String,
    bytes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Installation {
    root: String,
    helper: FileIdentity,
    runner: FileIdentity,
    version: String,
    signature: String,
    package: FileIdentity,
    companions: Vec<FileIdentity>,
}
#[derive(Clone)]
pub(crate) struct VerifiedInstallHandle {
    installation_id: String,
    installation: Installation,
}
impl VerifiedInstallHandle {
    pub(crate) fn installation_id(&self) -> &str {
        &self.installation_id
    }
    pub(crate) fn runner_path(&self) -> PathBuf {
        PathBuf::from(&self.installation.runner.path)
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CopyEntry {
    relative: String,
    sha256: String,
    bytes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FrozenPlan {
    version: String,
    installation_id: String,
    installation: Installation,
    context: DeliveryContext,
    artifacts: ArtifactManifest,
    binding: String,
    obligation_id: String,
    spec: CommandSpec,
    program: FileIdentity,
    session_root: String,
    entries: Vec<CopyEntry>,
    config_hash: String,
    environment: BTreeMap<String, String>,
    expires_at: i64,
    watched_inputs: Vec<PathStamp>,
}
pub(crate) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS execution_verifier_installation(id TEXT PRIMARY KEY,root TEXT NOT NULL,identityJson TEXT NOT NULL,identityHash TEXT NOT NULL,actorRef TEXT NOT NULL,createdAt INTEGER NOT NULL,revokedAt INTEGER);
    CREATE TABLE IF NOT EXISTS execution_verifier_plan(planHash TEXT PRIMARY KEY,projectId TEXT NOT NULL,taskId TEXT NOT NULL,bindingHash TEXT NOT NULL,payloadJson TEXT NOT NULL,createdAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS execution_verifier_authorization(id TEXT PRIMARY KEY,planHash TEXT NOT NULL,actorRef TEXT NOT NULL,source TEXT NOT NULL,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,revokedAt INTEGER);
    CREATE TABLE IF NOT EXISTS execution_verifier_launch(id TEXT PRIMARY KEY,planHash TEXT NOT NULL,authorizationId TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('started','passed','failed','unknown')),createdAt INTEGER NOT NULL,endedAt INTEGER,error TEXT,evidenceId TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_verifier_launch_plan ON execution_verifier_launch(planHash);").map_err(|e|e.to_string())
}

/// Resolve an installation selected by trusted host configuration. The ID is never
/// accepted from terminal/tool JSON; callers must obtain it from the host registry.
pub(crate) fn verified_installation_handle(
    conn: &Connection,
    installation_id: &str,
) -> Result<VerifiedInstallHandle, String> {
    if installation_id.trim().is_empty() || installation_id.contains('\0') {
        return Err("VERIFIER_CONFIGURATION_UNAVAILABLE:INSTALLATION_NOT_CONFIGURED".into());
    }
    let installation = read_installation(conn, installation_id)?;
    Ok(VerifiedInstallHandle {
        installation_id: installation_id.into(),
        installation,
    })
}

/// Runtime registry check for the same opaque installation. It does not create
/// schema or register trust, and revocation/row mutation fails closed.
pub(crate) fn installation_is_current(
    conn: &Connection,
    handle: &VerifiedInstallHandle,
) -> Result<(), String> {
    let (text, digest): (String, String) = conn
        .query_row(
            "SELECT identityJson,identityHash FROM execution_verifier_installation WHERE id=?1 AND revokedAt IS NULL AND length(actorRef)>0",
            [&handle.installation_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| "VERIFIER_INSTALLATION_NOT_CURRENT_TRUSTED")?;
    if hash(text.as_bytes()) != digest
        || digest != handle.installation_id
        || json_hash(&handle.installation)? != digest
    {
        return Err("VERIFIER_INSTALLATION_CHANGED_OR_REVOKED".into());
    }
    Ok(())
}
fn identity(path: &Path) -> Result<FileIdentity, String> {
    if !path.is_absolute() {
        return Err("VERIFIER_ABSOLUTE_PROGRAM_REQUIRED".into());
    }
    let path = windows::ordinary_absolute(path)?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 512 * 1024 * 1024 {
        return Err("VERIFIER_PROGRAM_INVALID_OR_TOO_LARGE".into());
    }
    #[cfg(windows)]
    let digest = windows::file_sha256(&path)?;
    #[cfg(not(windows))]
    let digest = {
        let mut f = fs::File::open(&path).map_err(|e| e.to_string())?;
        let mut sha = Sha256::new();
        let mut buf = [0u8; 65536];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            sha.update(&buf[..n]);
        }
        format!("sha256:{:x}", sha.finalize())
    };
    Ok(FileIdentity {
        path: path.to_string_lossy().into(),
        sha256: digest,
        bytes: meta.len(),
    })
}
fn validate_identity(item: &FileIdentity) -> Result<(), String> {
    if identity(Path::new(&item.path))? != *item {
        Err("VERIFIER_PROGRAM_IDENTITY_CHANGED".into())
    } else {
        Ok(())
    }
}
fn installation(root: &Path, runner: &Path) -> Result<Installation, String> {
    if !cfg!(windows) {
        return Err("VERIFIER_REQUIRES_WINDOWS_MXC".into());
    }
    let root = windows::ordinary_absolute(root)?;
    let helper = identity(&root.join("bin/codex.exe"))?;
    if helper.sha256 != HELPER_HASH {
        return Err("VERIFIER_HELPER_VERSION_OR_HASH_UNTRUSTED".into());
    }
    windows::valid_openai_signature(Path::new(&helper.path))?;
    // Only the bridge deployed beside this application is a production bridge.
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let expected = exe
        .parent()
        .ok_or("VERIFIER_APPLICATION_ROOT_MISSING")?
        .join("nestcraft-verifier-runner.exe");
    if windows::ordinary_absolute(runner)? != windows::ordinary_absolute(&expected)? {
        return Err("VERIFIER_RUNNER_NOT_IN_APPLICATION_INSTALLATION".into());
    }
    let runner = identity(runner)?;
    let manifest = root
        .parent()
        .and_then(Path::parent)
        .ok_or("VERIFIER_HELPER_PACKAGE_MISSING")?
        .join("package.json");
    let package: serde_json::Value = serde_json::from_slice(
        &fs::read(&manifest).map_err(|_| "VERIFIER_HELPER_PACKAGE_MISSING")?,
    )
    .map_err(|_| "VERIFIER_HELPER_PACKAGE_INVALID")?;
    if package.get("version").and_then(|v| v.as_str()) != Some("0.166.0-win32-x64") {
        return Err("VERIFIER_HELPER_PACKAGE_VERSION_CHANGED".into());
    }
    let package_identity = identity(&manifest)?;
    let mut companions = Vec::new();
    for (relative, digest) in [
        (
            "codex-resources/codex-command-runner.exe",
            "sha256:5e68e3f5b4640af55db2873a0d0dc038907145708f9e735870d9279a8074c2df",
        ),
        (
            "codex-resources/codex-windows-sandbox-setup.exe",
            "sha256:3995c4f57199eb8023a0f3a585f6e9fdc4d5174c22a51837aaeb15beb52954f0",
        ),
    ] {
        let item = identity(&root.join(relative))?;
        if item.sha256 != digest {
            return Err("VERIFIER_COMPANION_IDENTITY_UNTRUSTED".into());
        }
        companions.push(item);
    }
    Ok(Installation {
        package: package_identity,
        companions,
        root: root.to_string_lossy().into(),
        helper,
        runner,
        version: HELPER_VERSION.into(),
        signature: "OpenAI OpCo, LLC / Authenticode valid / pinned SHA-256".into(),
    })
}
pub(crate) fn register_installation(
    conn: &Connection,
    actor: &TrustedMain,
    root: &Path,
) -> Result<String, String> {
    ensure_schema(conn)?;
    let runner = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or("VERIFIER_APPLICATION_ROOT_MISSING")?
        .join("nestcraft-verifier-runner.exe");
    let installation = installation(root, &runner)?;
    let text = serde_json::to_string(&installation).map_err(|e| e.to_string())?;
    let id = hash(text.as_bytes());
    conn.execute("INSERT OR IGNORE INTO execution_verifier_installation(id,root,identityJson,identityHash,actorRef,createdAt) VALUES(?1,?2,?3,?1,?4,?5)",params![id,installation.root,text,actor.actor,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    Ok(id)
}
fn read_installation(conn: &Connection, id: &str) -> Result<Installation, String> {
    let (text,digest):(String,String)=conn.query_row("SELECT identityJson,identityHash FROM execution_verifier_installation WHERE id=?1 AND revokedAt IS NULL AND length(actorRef)>0",[id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"VERIFIER_INSTALLATION_NOT_CURRENT_TRUSTED")?;
    if hash(text.as_bytes()) != digest || digest != id {
        return Err("VERIFIER_INSTALLATION_TAMPERED".into());
    }
    let stored: Installation =
        serde_json::from_str(&text).map_err(|_| "VERIFIER_INSTALLATION_INVALID")?;
    validate_identity(&stored.helper)?;
    validate_identity(&stored.runner)?;
    validate_identity(&stored.package)?;
    for item in &stored.companions {
        validate_identity(item)?;
    }
    Ok(stored)
}
fn excluded(relative: &str) -> bool {
    relative.split('/').any(|p| {
        matches!(
            p.to_ascii_lowercase().as_str(),
            ".git"
                | ".codex"
                | ".claude"
                | ".mcp.json"
                | ".nestcraft-evidence"
                | ".nestcraft-verification"
        )
    })
}
fn copy_workspace(source: &Path, target: &Path) -> Result<Vec<CopyEntry>, String> {
    let source = checked_root(source)?;
    let mut pending = vec![(source.clone(), String::new())];
    let mut entries = vec![];
    let mut total = 0;
    while let Some((dir, prefix)) = pending.pop() {
        let mut children: Vec<_> = fs::read_dir(dir)
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        children.sort_by_key(|e| e.file_name());
        for child in children {
            let name = child
                .file_name()
                .into_string()
                .map_err(|_| "VERIFIER_COPY_NON_UNICODE_PATH")?;
            let relative = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            if excluded(&relative) {
                continue;
            }
            parts(&relative)?;
            let meta = fs::symlink_metadata(child.path()).map_err(|e| e.to_string())?;
            if !ordinary(&meta) {
                return Err("VERIFIER_COPY_LINK_OR_REPARSE".into());
            }
            if meta.is_dir() {
                fs::create_dir_all(target.join(&relative)).map_err(|e| e.to_string())?;
                pending.push((child.path(), relative));
            } else if meta.is_file() {
                let entry = file_entry(&source, &relative)?;
                total += entry.bytes;
                if total > MAX_TOTAL || entries.len() >= MAX_ARTIFACT_FILES {
                    return Err("VERIFIER_COPY_BUDGET".into());
                }
                let bytes = fs::read(child.path()).map_err(|e| e.to_string())?;
                if hash(&bytes) != entry.sha256 {
                    return Err("VERIFIER_COPY_SOURCE_CHANGED".into());
                }
                let destination = target.join(&relative);
                fs::write(&destination, &bytes).map_err(|e| e.to_string())?;
                entries.push(CopyEntry {
                    relative,
                    sha256: entry.sha256,
                    bytes: entry.bytes,
                });
            } else {
                return Err("VERIFIER_COPY_SPECIAL_FILE".into());
            }
        }
    }
    entries.sort_by(|a, b| a.relative.cmp(&b.relative));
    Ok(entries)
}
fn config(plan_root: &Path, program: &Path, runner: &Path) -> String {
    let quote = |path: &Path| {
        format!(
            "\"{}\"",
            path.to_string_lossy()
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
        )
    };
    format!("default_permissions = \"{PROFILE}\"\nproject_root_markers = [\".nestcraft-verifier-root\"]\n[windows]\nsandbox = \"mxc\"\n[permissions.{PROFILE}.filesystem]\n\":minimal\" = \"read\"\n{} = \"read\"\n{} = \"read\"\n{} = \"read\"\n{} = \"write\"\n{} = \"read\"\n[permissions.{PROFILE}.network]\nenabled = false\n",quote(&plan_root.join("workspace")),quote(program),quote(runner),quote(&plan_root.join("scratch")),quote(&plan_root.join("profile")))
}
fn environment(root: &Path) -> Result<BTreeMap<String, String>, String> {
    let system = windows::system_root()?;
    let system_text = system.to_string_lossy().into_owned();
    let mut env = BTreeMap::new();
    for key in ["SystemRoot", "WINDIR"] {
        env.insert(key.into(), system_text.clone());
    }
    env.insert("SystemDrive".into(), system_text[..2].into());
    env.insert(
        "COMSPEC".into(),
        system.join("System32/cmd.exe").to_string_lossy().into(),
    );
    env.insert(
        "PATH".into(),
        format!("{};{}", system.join("System32").display(), system.display()),
    );
    env.insert("PATHEXT".into(), ".COM;.EXE;.BAT;.CMD".into());
    for key in ["TEMP", "TMP"] {
        env.insert(key.into(), root.join("scratch").to_string_lossy().into());
    }
    for key in ["USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
        env.insert(key.into(), root.join("profile").to_string_lossy().into());
    }
    env.insert(
        "CODEX_HOME".into(),
        root.join("profile").to_string_lossy().into(),
    );
    Ok(env)
}

pub(crate) struct ManagedExecutionPlan {
    pub(crate) installation: VerifiedInstallHandle,
    pub(crate) program: FileIdentity,
    pub(crate) args: Vec<String>,
    pub(crate) cwd: PathBuf,
    pub(crate) scratch: PathBuf,
    pub(crate) profile: PathBuf,
    pub(crate) profile_hash: String,
    pub(crate) environment: BTreeMap<String, String>,
    pub(crate) deadline: Instant,
    pub(crate) max_output_bytes: usize,
    pub(crate) network: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ManagedExecutionPhase {
    Preflight,
    LauncherStarted,
    NotStarted,
    WorkloadResumed,
    TreeStopped,
    Complete,
}

pub(crate) struct ManagedExecutionResult {
    pub(crate) capture: CommandCapture,
    pub(crate) phase: ManagedExecutionPhase,
    pub(crate) workload_resumed: bool,
    pub(crate) error: Option<String>,
    pub(crate) output_truncated: bool,
    pub(crate) reason: ManagedStopKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ManagedStopKind {
    Exited,
    NotStarted,
    Cancelled,
    TimedOut,
    AuthorityChanged,
    OutputBudget,
    CaptureFailed,
    SupervisorFailed,
}

pub(crate) fn managed_temp_root() -> Result<PathBuf, String> {
    windows::ordinary_absolute(&std::env::temp_dir())
}

pub(crate) fn validate_managed_cwd(path: &Path) -> Result<PathBuf, String> {
    let path = windows::ordinary_absolute(path)?;
    checked_root(&path)
}

pub(crate) fn validate_managed_program(path: &Path) -> Result<FileIdentity, String> {
    identity(path)
}

pub(crate) fn validate_managed_shell(path: &Path) -> Result<FileIdentity, String> {
    let path = windows::ordinary_absolute(path)?;
    let system = windows::system_root()?;
    let expected = system.join("System32/WindowsPowerShell/v1.0/powershell.exe");
    if path != windows::ordinary_absolute(&expected)? {
        return Err("VERIFIER_SHELL_NOT_TRUSTED_FIXED_PATH".into());
    }
    identity(&path)
}

pub(crate) fn managed_config(
    cwd: &Path,
    program: &FileIdentity,
    runner: &Path,
    scratch: &Path,
    profile: &Path,
    network: bool,
) -> Result<String, String> {
    let quote = |path: &Path| {
        format!(
            "\"{}\"",
            path.to_string_lossy()
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
        )
    };
    let runner = windows::ordinary_absolute(runner)?;
    let program = windows::ordinary_absolute(Path::new(&program.path))?;
    let cwd = windows::ordinary_absolute(cwd)?;
    let scratch = windows::ordinary_absolute(scratch)?;
    let profile = windows::ordinary_absolute(profile)?;
    let network = if network { "true" } else { "false" };
    Ok(format!(
        "default_permissions = \"nestcraft-managed\"\nproject_root_markers = []\n[windows]\nsandbox = \"mxc\"\n[permissions.nestcraft-managed.filesystem]\n\":minimal\" = \"read\"\n{} = \"write\"\n{} = \"read\"\n{} = \"read\"\n{} = \"write\"\n{} = \"read\"\n[permissions.nestcraft-managed.network]\nenabled = {}\n",
        quote(&cwd),
        quote(&program),
        quote(&runner),
        quote(&scratch),
        quote(&profile),
        network
    ))
}

pub(crate) fn managed_environment(root: &Path) -> Result<BTreeMap<String, String>, String> {
    environment(root)
}

pub(crate) fn execute_managed(
    plan: &ManagedExecutionPlan,
    monitor: &(dyn Fn() -> Result<(), String> + Sync),
    cancel: &(dyn Fn() -> bool + Sync),
) -> Result<ManagedExecutionResult, String> {
    if plan.installation.installation_id.trim().is_empty() {
        return Err("VERIFIER_CONFIGURATION_UNAVAILABLE:INSTALLATION_NOT_CONFIGURED".into());
    }
    validate_identity(&plan.installation.installation.helper)?;
    validate_identity(&plan.installation.installation.runner)?;
    validate_identity(&plan.installation.installation.package)?;
    if [
        &plan.installation.installation.helper,
        &plan.installation.installation.runner,
    ]
    .into_iter()
    .chain(plan.installation.installation.companions.iter())
    .any(|item| item.path.eq_ignore_ascii_case(&plan.program.path))
    {
        return Err("VERIFIER_WORKLOAD_IS_LAUNCHER".into());
    }
    for companion in &plan.installation.installation.companions {
        validate_identity(companion)?;
    }
    validate_identity(&plan.program)?;
    let config = fs::read(plan.profile.join("config.toml")).map_err(|e| e.to_string())?;
    if hash(&config) != plan.profile_hash {
        return Err("VERIFIER_MANAGED_PROFILE_CHANGED".into());
    }
    if plan.network {
        if !String::from_utf8_lossy(&config).contains("enabled = true") {
            return Err("VERIFIER_NETWORK_POLICY_UNSUPPORTED".into());
        }
    }
    monitor()?;
    windows::execute_managed(plan, monitor, cancel)
}
fn verify_copy(plan: &FrozenPlan) -> Result<(), String> {
    let workspace = Path::new(&plan.session_root).join("workspace");
    let mut expected = BTreeSet::new();
    for entry in &plan.entries {
        expected.insert(entry.relative.as_str());
        let live = file_entry(&workspace, &entry.relative)?;
        if live.sha256 != entry.sha256 || live.bytes != entry.bytes {
            return Err("VERIFIER_FROZEN_COPY_CHANGED".into());
        }
    }
    let mut pending = vec![(workspace, String::new())];
    while let Some((dir, prefix)) = pending.pop() {
        for child in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let child = child.map_err(|e| e.to_string())?;
            let name = child
                .file_name()
                .into_string()
                .map_err(|_| "VERIFIER_COPY_PATH")?;
            let r = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let meta = fs::symlink_metadata(child.path()).map_err(|e| e.to_string())?;
            if !ordinary(&meta) {
                return Err("VERIFIER_COPY_LINK_OR_REPARSE".into());
            }
            if meta.is_dir() {
                pending.push((child.path(), r));
            } else if !expected.contains(r.as_str()) {
                return Err("VERIFIER_FROZEN_COPY_ADDED_FILE".into());
            }
        }
    }
    Ok(())
}
pub(crate) fn freeze_plan(
    conn: &Connection,
    actor: &TrustedMain,
    installation_id: &str,
    project: &str,
    task: &str,
    obligation: &str,
    spec: CommandSpec,
    expires_at: i64,
) -> Result<String, String> {
    super::ensure_schema(conn)?;
    ensure_schema(conn)?;
    let (context, artifacts, _, _) = current_snapshot(conn, project, task)?;
    let own = validate_current(conn, &context, &artifacts)?;
    if command_method_ref(&spec)? != expected_method(&own, obligation)? {
        return Err("VERIFIER_METHOD_NOT_FROZEN_OBLIGATION".into());
    }
    if spec.args.len() > 128
        || spec
            .args
            .iter()
            .any(|a| a.contains('\0') || a.len() > 32768)
        || spec.timeout_ms == 0
        || spec.timeout_ms > 1800000
    {
        return Err("VERIFIER_COMMAND_SPEC_INVALID".into());
    }
    if expires_at <= crate::models::now_ms()
        || expires_at > crate::models::now_ms() + 24 * 3600 * 1000
    {
        return Err("VERIFIER_PLAN_EXPIRY_INVALID".into());
    }
    let install = read_installation(conn, installation_id)?;
    let program = identity(Path::new(&spec.program))?;
    let app_root = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .ok_or("VERIFIER_APPLICATION_ROOT_MISSING")?
        .join("verification-tools");
    let system = windows::system_root()?;
    if !Path::new(&program.path).starts_with(&system)
        && !Path::new(&program.path).starts_with(&app_root)
    {
        return Err("VERIFIER_WORKLOAD_NOT_IN_SYSTEM_OR_MANAGED_TOOLS".into());
    }
    if program.path == install.helper.path || program.path == install.runner.path {
        return Err("VERIFIER_WORKLOAD_IS_LAUNCHER".into());
    }
    let root = windows::ordinary_absolute(&std::env::temp_dir())?
        .join(crate::models::new_id("nestcraft-verifier"));
    for directory in ["workspace", "scratch", "profile"] {
        fs::create_dir_all(root.join(directory)).map_err(|e| e.to_string())?;
    }
    fs::write(root.join(".nestcraft-verifier-root"), VERSION).map_err(|e| e.to_string())?;
    let entries = copy_workspace(Path::new(&artifacts.root_uri), &root.join("workspace"))?;
    if !spec.cwd_relative.is_empty() {
        let cwd = checked_directory(&root.join("workspace"), &spec.cwd_relative)?;
        if !cwd.is_dir() {
            return Err("VERIFIER_CWD_NOT_DIRECTORY".into());
        }
    }
    let profile = config(
        &root,
        Path::new(&program.path),
        Path::new(&install.runner.path),
    );
    fs::write(root.join("profile/config.toml"), &profile).map_err(|e| e.to_string())?;
    let mut watched_inputs = input_stamps(conn, &context, &artifacts)?;
    let mut extra_inputs = BTreeSet::new();
    for item in [&install.helper, &install.runner, &install.package, &program]
        .into_iter()
        .chain(install.companions.iter())
    {
        extra_inputs.insert(PathBuf::from(&item.path));
    }
    extra_inputs.insert(root.join("profile/config.toml"));
    extra_inputs.insert(root.join("workspace"));
    for entry in &entries {
        extra_inputs.insert(root.join("workspace").join(&entry.relative));
    }
    for base in [PathBuf::from(&artifacts.root_uri), root.join("workspace")] {
        let mut directory = base;
        if !spec.cwd_relative.is_empty() {
            for part in parts(&spec.cwd_relative)? {
                directory.push(part);
                extra_inputs.insert(directory.clone());
            }
        }
    }
    watched_inputs.extend(
        extra_inputs
            .into_iter()
            .map(|path| stamp(&path))
            .collect::<Result<Vec<_>, _>>()?,
    );
    let plan = FrozenPlan {
        version: VERSION.into(),
        installation_id: installation_id.into(),
        installation: install,
        context: context.clone(),
        binding: binding_hash(&context, &artifacts)?,
        artifacts,
        obligation_id: obligation.into(),
        spec,
        program,
        session_root: root.to_string_lossy().into(),
        entries,
        watched_inputs,
        config_hash: hash(profile.as_bytes()),
        environment: environment(&root)?,
        expires_at,
    };
    validate_current(conn, &plan.context, &plan.artifacts)?;
    verify_copy(&plan)?;
    let text = serde_json::to_string(&plan).map_err(|e| e.to_string())?;
    let digest = hash(text.as_bytes());
    conn.execute("INSERT INTO execution_verifier_plan(planHash,projectId,taskId,bindingHash,payloadJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6)",params![digest,project,task,plan.binding,text,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    let _ = actor;
    Ok(digest)
}
pub(crate) fn authorize_plan(
    conn: &Connection,
    actor: &TrustedMain,
    plan_hash: &str,
    expires_at: i64,
) -> Result<String, String> {
    ensure_schema(conn)?;
    let plan = read_plan(conn, plan_hash)?;
    validate_plan(conn, &plan)?;
    if expires_at <= crate::models::now_ms() || expires_at > plan.expires_at {
        return Err("VERIFIER_AUTHORIZATION_EXPIRY_INVALID".into());
    }
    let id = crate::models::new_id("verification-authorization");
    conn.execute("INSERT INTO execution_verifier_authorization(id,planHash,actorRef,source,createdAt,expiresAt) VALUES(?1,?2,?3,'independent-command-verification',?4,?5)",params![id,plan_hash,actor.actor,crate::models::now_ms(),expires_at]).map_err(|e|e.to_string())?;
    Ok(id)
}
pub(crate) fn revoke_authorization(
    conn: &Connection,
    actor: &TrustedMain,
    authorization: &str,
) -> Result<(), String> {
    let _ = actor;
    let n=conn.execute("UPDATE execution_verifier_authorization SET revokedAt=?2 WHERE id=?1 AND revokedAt IS NULL",params![authorization,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    if n != 1 {
        return Err("VERIFIER_AUTHORIZATION_NOT_ACTIVE".into());
    }
    Ok(())
}
/// Scope-only authorization check for main-window run/stop wrappers. It never
/// scans the workspace/helper or requires an expired proof to be current.
pub(crate) fn validate_task_authorization_binding(
    conn: &Connection,
    project: &str,
    task: &str,
    digest: &str,
    authorization: &str,
) -> Result<(), String> {
    let plan = read_plan(conn, digest)?;
    let matched:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_verifier_plan p JOIN execution_verifier_authorization a ON a.planHash=p.planHash JOIN execution_task t ON t.projectId=p.projectId AND t.id=p.taskId WHERE p.planHash=?1 AND p.projectId=?2 AND p.taskId=?3 AND p.bindingHash=?4 AND a.id=?5)",params![digest,project,task,plan.binding,authorization],|row|row.get(0)).map_err(|e|e.to_string())?;
    if !matched || plan.context.project_id != project || plan.context.task_id != task {
        return Err("VERIFIER_AUTHORIZATION_SCOPE_MISMATCH".into());
    }
    Ok(())
}
pub(crate) fn revoke_task_authorization(
    conn: &Connection,
    actor: &TrustedMain,
    project: &str,
    task: &str,
    digest: &str,
    authorization: &str,
) -> Result<(), String> {
    validate_task_authorization_binding(conn, project, task, digest, authorization)?;
    let _ = actor;
    conn.execute("UPDATE execution_verifier_authorization SET revokedAt=?2 WHERE id=?1 AND revokedAt IS NULL",params![authorization,crate::models::now_ms()]).map_err(|e|e.to_string())?;
    Ok(())
}
fn read_plan(conn: &Connection, digest: &str) -> Result<FrozenPlan, String> {
    let text: String = conn
        .query_row(
            "SELECT payloadJson FROM execution_verifier_plan WHERE planHash=?1",
            [digest],
            |r| r.get(0),
        )
        .map_err(|_| "VERIFIER_PLAN_MISSING")?;
    if hash(text.as_bytes()) != digest {
        return Err("VERIFIER_PLAN_TAMPERED".into());
    }
    serde_json::from_str(&text).map_err(|_| "VERIFIER_PLAN_INVALID".into())
}
fn validate_plan(conn: &Connection, plan: &FrozenPlan) -> Result<(), String> {
    if plan.version != VERSION || crate::models::now_ms() >= plan.expires_at {
        return Err("VERIFIER_PLAN_EXPIRED_OR_VERSION_CHANGED".into());
    }
    let install = read_installation(conn, &plan.installation_id)?;
    let program = identity(Path::new(&plan.program.path))?;
    validate_plan_materials(plan, &install, &program)?;
    let own = validate_current(conn, &plan.context, &plan.artifacts)?;
    if expected_method(&own, &plan.obligation_id)? != command_method_ref(&plan.spec)? {
        return Err("VERIFIER_OBLIGATION_CHANGED".into());
    }
    Ok(())
}
/// Shared validation for execution and a single read-only projection. Identity
/// results may be reused only within that projection, never between requests.
fn validate_plan_materials(
    plan: &FrozenPlan,
    install: &Installation,
    program: &FileIdentity,
) -> Result<(), String> {
    if plan.version != VERSION || crate::models::now_ms() >= plan.expires_at {
        return Err("VERIFIER_PLAN_EXPIRED_OR_VERSION_CHANGED".into());
    }
    if json_hash(install)? != json_hash(&plan.installation)? {
        return Err("VERIFIER_INSTALLATION_CHANGED".into());
    }
    if *program != plan.program {
        return Err("VERIFIER_PROGRAM_IDENTITY_CHANGED".into());
    }
    let root = checked_root(Path::new(&plan.session_root))?;
    checked_directory(&root.join("workspace"), &plan.spec.cwd_relative)?;
    if !plan.spec.cwd_relative.is_empty() {
        checked_directory(Path::new(&plan.artifacts.root_uri), &plan.spec.cwd_relative)?;
    }
    let config =
        fs::read(checked_path(&root, "profile/config.toml")?).map_err(|e| e.to_string())?;
    if hash(&config) != plan.config_hash
        || plan.environment != environment(Path::new(&plan.session_root))?
    {
        return Err("VERIFIER_PROFILE_OR_ENVIRONMENT_CHANGED".into());
    }
    if binding_hash(&plan.context, &plan.artifacts)? != plan.binding {
        return Err("VERIFIER_BINDING_CHANGED".into());
    }
    validate_stamps(&plan.watched_inputs)?;
    verify_copy(plan)
}
fn validate_authorization(
    conn: &Connection,
    plan_hash: &str,
    authorization: &str,
) -> Result<(), String> {
    let active:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_verifier_authorization WHERE id=?1 AND planHash=?2 AND revokedAt IS NULL AND expiresAt>?3 AND length(actorRef)>0 AND source='independent-command-verification')",params![authorization,plan_hash,crate::models::now_ms()],|r|r.get(0)).map_err(|e|e.to_string())?;
    if active {
        Ok(())
    } else {
        Err("VERIFIER_AUTHORIZATION_REVOKED_OR_EXPIRED".into())
    }
}
/// Called on host restart before accepting more launches; no replay of uncertain work.
pub(crate) fn recover_started(conn: &Connection) -> Result<usize, String> {
    ensure_schema(conn)?;
    conn.execute("UPDATE execution_verifier_launch SET state='unknown',endedAt=?1,error='host-restart:execution-unknown-no-replay' WHERE state='started'",[crate::models::now_ms()]).map_err(|e|e.to_string())
}
pub(crate) struct VerificationStore {
    #[cfg(test)]
    file: Option<PathBuf>,
}
impl VerificationStore {
    pub(crate) fn application() -> Self {
        Self {
            #[cfg(test)]
            file: None,
        }
    }
    #[cfg(test)]
    fn isolated(path: &Path) -> Self {
        Self {
            file: Some(path.into()),
        }
    }
    fn connect(&self) -> Result<Connection, String> {
        #[cfg(test)]
        if let Some(path) = &self.file {
            return tests::connect(path);
        }
        crate::db::knowledge_connection()
    }
}
/// Production uses fresh short-lived connections; no global DB guard crosses the process.
pub(crate) fn run_authorized(
    store: &VerificationStore,
    plan_hash: &str,
    authorization: &str,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    run_with_connections(plan_hash, authorization, cancel, || store.connect())
}
fn run_with_connections<F: Fn() -> Result<Connection, String> + Sync>(
    digest: &str,
    authorization: &str,
    cancel: Arc<AtomicBool>,
    connect: F,
) -> Result<String, String> {
    let (plan, launch) = {
        let conn = connect()?;
        super::ensure_schema(&conn)?;
        ensure_schema(&conn)?;
        let plan = read_plan(&conn, digest)?;
        validate_plan(&conn, &plan)?;
        validate_authorization(&conn, digest, authorization)?;
        let previous: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT state,evidenceId FROM execution_verifier_launch WHERE planHash=?1",
                [digest],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((state, evidence)) = previous {
            if matches!(state.as_str(), "passed" | "failed") {
                let evidence = evidence.ok_or("VERIFIER_TERMINAL_RECEIPT_MISSING")?;
                validate_settled_proof(&conn, digest, &evidence, &plan.context, &plan.binding)?;
                return Ok(evidence);
            }
            return Err("VERIFIER_UNKNOWN_NO_REPLAY".into());
        }
        let launch = crate::models::new_id("verification-launch");
        let claimed=conn.execute("INSERT INTO execution_verifier_launch(id,planHash,authorizationId,state,createdAt)
          SELECT ?1,?2,?3,'started',?4 WHERE NOT EXISTS (SELECT 1 FROM execution_verifier_launch l JOIN execution_verifier_plan p ON p.planHash=l.planHash WHERE p.projectId=?5 AND p.taskId=?6 AND l.state IN ('started','unknown'))
          AND NOT EXISTS (SELECT 1 FROM execution_delivery_command WHERE projectId=?5 AND taskId=?6 AND state IN ('started','unknown'))",params![launch,digest,authorization,crate::models::now_ms(),plan.context.project_id,plan.context.task_id]).map_err(|e|e.to_string())?;
        if claimed != 1 {
            return Err("VERIFIER_UNKNOWN_NO_REPLAY".into());
        }
        (plan, launch)
    };
    let monitor = || -> Result<(), String> {
        if cancel.load(Ordering::Acquire) {
            return Err("VERIFIER_CANCELLED".into());
        }
        let conn = connect()?;
        validate_authorization(&conn, digest, authorization)?;
        validate_plan(&conn, &plan)?;
        Ok(())
    };
    let fast_monitor = || -> Result<(), String> {
        let conn = connect()?;
        validate_authorization(&conn, digest, authorization)?;
        let valid:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_task t JOIN execution_plan p ON p.projectId=t.projectId AND p.taskId=t.id JOIN execution_work_package w ON w.projectId=t.projectId AND w.id=?7 AND w.revision=?8
      WHERE t.projectId=?1 AND t.id=?2 AND t.currentAttemptId=?3 AND t.fencingToken=?4 AND t.stopPending=0 AND t.status IN ('verifying','integrating','succeeded') AND p.planHash=?5 AND w.state='confirmed' AND w.sourceManifestHash=?6
      AND NOT EXISTS(SELECT 1 FROM execution_plan n WHERE n.projectId=p.projectId AND n.taskId=p.taskId AND (n.createdAt>p.createdAt OR (n.createdAt=p.createdAt AND n.rowid>p.rowid))))",params![plan.context.project_id,plan.context.task_id,plan.context.attempt_id,plan.context.task_fence,plan.context.plan_hash,plan.context.source_manifest_hash,plan.context.package_id,plan.context.package_revision],|r|r.get(0)).map_err(|e|e.to_string())?;
        let installation:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_verifier_installation WHERE id=?1 AND revokedAt IS NULL)",[&plan.installation_id],|r|r.get(0)).map_err(|e|e.to_string())?;
        validate_stamps(&plan.watched_inputs)?;
        if !valid || !installation || crate::models::now_ms() >= plan.expires_at {
            return Err("VERIFIER_FAST_AUTHORITY_CHANGED".into());
        }
        Ok(())
    };
    let capture = match windows::execute(&plan, &monitor, &fast_monitor, &cancel) {
        Ok(c) => c,
        Err(error) => {
            let conn = connect()?;
            conn.execute("UPDATE execution_verifier_launch SET state='unknown',endedAt=?2,error=?3 WHERE id=?1 AND state='started'",params![launch,crate::models::now_ms(),error]).map_err(|e|e.to_string())?;
            return Err(format!("VERIFIER_EXECUTION_UNKNOWN_NO_REPLAY:{error}"));
        }
    };
    let conn = connect()?;
    let tx = rusqlite::Transaction::new_unchecked(&conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if let Err(error) =
        validate_plan(&tx, &plan).and_then(|_| validate_authorization(&tx, digest, authorization))
    {
        // The process has actually stopped, but revoked/changed inputs cannot
        // authorize its result. Keep an explicit uncertain launch rather than
        // a stale `started` row until the next application restart.
        drop(tx);
        conn.execute("UPDATE execution_verifier_launch SET state='unknown',endedAt=?2,error=?3 WHERE id=?1 AND state='started'",params![launch,crate::models::now_ms(),format!("VERIFIER_POST_EXECUTION_VALIDATION_FAILED:{error}")]).map_err(|e|e.to_string())?;
        return Err(format!("VERIFIER_EXECUTION_UNKNOWN_NO_REPLAY:{error}"));
    }
    let evidence = settle_command_in(
        &tx,
        &plan.context,
        &plan.artifacts,
        &plan.obligation_id,
        &plan.spec,
        &capture,
        Some(digest),
    )?;
    let state = if capture.unknown_side_effects || !capture.tree_stopped {
        "unknown"
    } else if capture.output_complete
        && !capture.timed_out
        && capture.exit_code == Some(plan.spec.expected_exit_code)
    {
        "passed"
    } else {
        "failed"
    };
    if tx.execute("UPDATE execution_verifier_launch SET state=?2,endedAt=?3,evidenceId=?4 WHERE id=?1 AND state='started'",params![launch,state,crate::models::now_ms(),evidence]).map_err(|e|e.to_string())?!=1{return Err("VERIFIER_LAUNCH_CLAIM_MISSING".into());}
    tx.commit().map_err(|e| e.to_string())?;
    Ok(evidence)
}
pub(super) fn validate_settled_proof(
    conn: &Connection,
    digest: &str,
    evidence: &str,
    context: &DeliveryContext,
    binding: &str,
) -> Result<(), String> {
    let plan = read_plan(conn, digest)?;
    if plan.binding != binding || json_hash(&plan.context)? != json_hash(context)? {
        return Err("VERIFIER_PROOF_BINDING_MISMATCH".into());
    }
    // Historical authorization must still be live, and the original installation and copied input remain unchanged.
    validate_plan(conn, &plan)?;
    let authorization:String=conn.query_row("SELECT l.authorizationId FROM execution_verifier_launch l JOIN execution_delivery_evidence e ON e.id=l.evidenceId WHERE l.planHash=?1 AND l.evidenceId=?2 AND l.state=e.outcome AND l.state IN ('passed','failed','unknown')",params![digest,evidence],|r|r.get(0)).map_err(|_|"VERIFIER_PROOF_NOT_SETTLED")?;
    validate_authorization(conn, digest, &authorization)
}
#[cfg(all(test, windows))]
#[path = "execution_managed_process_tests.rs"]
mod managed_process_tests;

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::net::TcpListener;
    fn helper_root() -> PathBuf {
        PathBuf::from(
            std::env::var("NESTCRAFT_VERIFIER_HELPER_ROOT")
                .expect("explicit isolated helper root required"),
        )
    }
    fn program() -> String {
        std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join("verification-tools/verifier-probe.exe")
            .to_string_lossy()
            .into()
    }
    fn prepare(
        args: Vec<String>,
        exit: i32,
        timeout: u64,
    ) -> (
        super::super::tests::Fixture,
        PathBuf,
        String,
        String,
        FrozenPlan,
    ) {
        prepare_custom(args, exit, timeout, "", program())
    }
    fn prepare_custom(
        args: Vec<String>,
        exit: i32,
        timeout: u64,
        cwd: &str,
        program: String,
    ) -> (
        super::super::tests::Fixture,
        PathBuf,
        String,
        String,
        FrozenPlan,
    ) {
        let f = super::super::tests::fixture();
        if !cwd.is_empty() {
            fs::create_dir_all(f.worktree.join(cwd)).unwrap();
        }
        let spec = CommandSpec {
            program,
            args,
            cwd_relative: cwd.into(),
            timeout_ms: timeout,
            expected_exit_code: exit,
        };
        let method = command_method_ref(&spec).unwrap();
        f.conn
            .execute(
                "UPDATE execution_obligation SET methodRef=?1 WHERE obligationId=?2",
                params![method, f.ids[0]],
            )
            .unwrap();
        let path = f.root.parent().unwrap().join("verification.sqlite");
        f.conn
            .execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])
            .unwrap();
        let conn = Connection::open(&path).unwrap();
        let actor = TrustedMain::test();
        let install = register_installation(&conn, &actor, &helper_root()).unwrap();
        let plan_hash = freeze_plan(
            &conn,
            &actor,
            &install,
            &f.c.project_id,
            &f.c.task_id,
            &f.ids[0],
            spec,
            crate::models::now_ms() + 120000,
        )
        .unwrap();
        let plan = read_plan(&conn, &plan_hash).unwrap();
        let auth = authorize_plan(&conn, &actor, &plan_hash, plan.expires_at).unwrap();
        (f, path, plan_hash, auth, plan)
    }
    pub(super) fn connect(path: &Path) -> Result<Connection, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.busy_timeout(Duration::from_millis(250))
            .map_err(|e| e.to_string())?;
        Ok(conn)
    }
    #[test]
    fn production_argv_bytes_nonzero_and_no_duplicate_execution() {
        let (f, path, digest, auth, plan) = prepare(
            vec![
                "argv".into(),
                "".into(),
                "a b".into(),
                "a\"b".into(),
                "end\\".into(),
                "中文".into(),
                "--fake".into(),
            ],
            23,
            20000,
        );
        let evidence = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        let payload: String = conn
            .query_row(
                "SELECT payloadJson FROM execution_delivery_evidence WHERE id=?1",
                [&evidence],
                |r| r.get(0),
            )
            .unwrap();
        let payload: EvidencePayload = serde_json::from_str(&payload).unwrap();
        assert_eq!(payload.outcome, "passed");
        assert_eq!(
            fs::read(f.worktree.join(&payload.files[0].relative_uri)).unwrap(),
            vec![0, 65, 255, 10]
        );
        assert_eq!(
            fs::read(f.worktree.join(&payload.files[1].relative_uri)).unwrap(),
            vec![239, 66, 0, 10]
        );
        validate_settled_proof(&conn, &digest, &evidence, &plan.context, &plan.binding).unwrap();
        assert_eq!(
            run_authorized(
                &VerificationStore::isolated(&path),
                &digest,
                &auth,
                Arc::new(AtomicBool::new(false))
            )
            .unwrap(),
            evidence
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM execution_verifier_launch", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            1
        );
        fs::write(f.worktree.join(&payload.files[0].relative_uri), "tampered").unwrap();
        assert_eq!(
            super::super::evidence_for(
                &conn,
                &plan.context,
                &plan.artifacts,
                &plan.obligation_id,
                &command_method_ref(&plan.spec).unwrap()
            )
            .unwrap()
            .0,
            "invalid"
        );
    }
    #[test]
    fn production_boundary_network_and_environment_isolation() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let outside = std::env::temp_dir().join(crate::models::new_id("outside-canary"));
        fs::write(&outside, "synth canary").unwrap();
        let (_f, path, digest, auth, _plan) = prepare(
            vec![
                "boundary".into(),
                outside.to_string_lossy().into(),
                listener.local_addr().unwrap().port().to_string(),
            ],
            0,
            20000,
        );
        let evidence = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        let state: String = conn
            .query_row(
                "SELECT state FROM execution_verifier_launch WHERE evidenceId=?1",
                [evidence],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(state, "passed");
        assert!(listener.accept().is_err());
        assert!(!PathBuf::from(format!("{}.write", outside.display())).exists());
        fs::remove_file(outside).unwrap();
    }
    #[test]
    fn production_timeout_stops_descendants_without_late_marker() {
        let (_f, path, digest, auth, plan) = prepare(vec!["tree".into()], 0, 2200);
        let evidence = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        let state: String = conn
            .query_row(
                "SELECT state FROM execution_verifier_launch WHERE evidenceId=?1",
                [evidence],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(state, "failed");
        assert!(Path::new(&plan.session_root)
            .join("scratch/child-started.txt")
            .is_file());
        std::thread::sleep(Duration::from_millis(5500));
        assert!(!Path::new(&plan.session_root)
            .join("scratch/late-marker.txt")
            .exists());
    }
    #[test]
    fn production_revocation_stops_and_keeps_unknown_no_replay() {
        let (_f, path, digest, auth, plan) = prepare(vec!["tree".into()], 0, 20000);
        let p = path.clone();
        let a = auth.clone();
        let child_started = Path::new(&plan.session_root).join("scratch/child-started.txt");
        let child_signal = child_started.clone();
        let revoked_at = Arc::new(std::sync::atomic::AtomicI64::new(0));
        let revoked_signal = revoked_at.clone();
        let revoke = std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !child_signal.is_file() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(child_signal.is_file());
            let conn = connect(&p).unwrap();
            revoked_signal.store(crate::models::now_ms(), Ordering::Release);
            revoke_authorization(&conn, &TrustedMain::test(), &a).unwrap();
        });
        let error = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap_err();
        revoke.join().unwrap();
        assert!(child_started.is_file());
        let stopped: i64 = error
            .split("treeStoppedAt=")
            .nth(1)
            .expect(&error)
            .split(';')
            .next()
            .unwrap()
            .split(':')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let revoked_at = revoked_at.load(Ordering::Acquire);
        assert!(
            stopped >= revoked_at && stopped - revoked_at <= 750,
            "{error}"
        );
        println!("production revoke: signalAt={revoked_at}; {error}");
        let conn = connect(&path).unwrap();
        assert_eq!(
            conn.query_row("SELECT state FROM execution_verifier_launch", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "unknown"
        );
        std::thread::sleep(Duration::from_millis(5500));
        assert!(!Path::new(&plan.session_root)
            .join("scratch/late-marker.txt")
            .exists());
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
    }
    #[test]
    fn production_settlement_failure_and_crash_recovery_do_not_replay() {
        let (_f, path, digest, auth, _) = prepare(
            vec![
                "argv".into(),
                "".into(),
                "a b".into(),
                "a\"b".into(),
                "end\\".into(),
                "中文".into(),
                "--fake".into(),
            ],
            23,
            20000,
        );
        let conn = connect(&path).unwrap();
        conn.execute_batch("CREATE TRIGGER settlement_fail BEFORE UPDATE ON execution_verifier_launch WHEN NEW.evidenceId IS NOT NULL BEGIN SELECT RAISE(ABORT,'injected settlement fail'); END;").unwrap();
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM execution_delivery_evidence",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(recover_started(&conn).unwrap(), 1);
        conn.execute_batch("DROP TRIGGER settlement_fail").unwrap();
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
    }
    #[test]
    fn production_descendant_can_write_to_the_actual_frozen_scratch() {
        let (_f, path, digest, auth, plan) = prepare(vec!["tree".into()], 0, 20000);
        let evidence = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        validate_settled_proof(&conn, &digest, &evidence, &plan.context, &plan.binding).unwrap();
        let text: String = conn
            .query_row(
                "SELECT payloadJson FROM execution_delivery_evidence WHERE id=?1",
                [evidence],
                |row| row.get(0),
            )
            .unwrap();
        let payload: EvidencePayload = serde_json::from_str(&text).unwrap();
        let output =
            fs::read(Path::new(&plan.artifacts.root_uri).join(&payload.files[0].relative_uri))
                .unwrap();
        let output = String::from_utf8_lossy(&output);
        let scratch = Path::new(&plan.session_root).join("scratch");
        assert!(
            output.contains(&format!("parent-temp:{}", scratch.display())),
            "{output}"
        );
        assert!(
            output.contains(&format!("child-temp:{}", scratch.display())),
            "{output}"
        );
        assert!(scratch.join("child-started.txt").is_file());
        assert_eq!(fs::read(scratch.join("late-marker.txt")).unwrap(), b"bad");
        println!(
            "positive stop-marker control: real child wrote startup and 5000ms marker under {}",
            scratch.display()
        );
    }
    #[test]
    fn frozen_program_copy_profile_authority_and_independent_authorization_fail_closed() {
        let (f, path, digest, auth, plan) = prepare(vec!["sleep".into()], 0, 20000);
        let conn = connect(&path).unwrap();
        conn.execute(
            "UPDATE execution_verifier_authorization SET revokedAt=1 WHERE id=?1",
            [&auth],
        )
        .unwrap();
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .unwrap_err()
        .contains("AUTHORIZATION"));
        let config_path = Path::new(&plan.session_root).join("profile/config.toml");
        let config = fs::read(&config_path).unwrap();
        fs::write(&config_path, "malicious-config").unwrap();
        assert!(validate_plan(&conn, &plan).is_err());
        fs::write(config_path, config).unwrap();
        fs::write(
            Path::new(&plan.session_root).join("workspace/artifact.txt"),
            "changed",
        )
        .unwrap();
        assert!(validate_plan(&conn, &plan).is_err());
        fs::write(f.root.join("AGENTS.md"), "changed authoritative rule").unwrap();
        assert!(validate_plan(&conn, &plan).is_err());
        let bad = CommandSpec {
            program: "relative.exe".into(),
            args: vec![],
            cwd_relative: String::new(),
            timeout_ms: 10,
            expected_exit_code: 0,
        };
        assert!(identity(Path::new(&bad.program)).is_err());
        assert!(
            register_installation(&conn, &TrustedMain::test(), Path::new(&f.worktree)).is_err()
        );
    }
    #[test]
    fn production_subdirectory_cwd_and_invalid_directory_are_distinguished() {
        let (_f, path, digest, auth, plan) = prepare_custom(
            vec![
                "argv".into(),
                "".into(),
                "a b".into(),
                "a\"b".into(),
                "end\\".into(),
                "中文".into(),
                "--fake".into(),
            ],
            23,
            20000,
            "packages/api",
            program(),
        );
        let evidence = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        validate_settled_proof(&conn, &digest, &evidence, &plan.context, &plan.binding).unwrap();
        let copy = Path::new(&plan.session_root).join("workspace");
        assert!(checked_directory(&copy, "artifact.txt").is_err());
        assert!(checked_directory(&copy, "../scratch").is_err());
        assert!(checked_directory(&copy, "packages/api:stream").is_err());
    }
    #[test]
    fn replacement_of_a_frozen_cwd_is_rejected_before_launch() {
        let (_f, path, digest, auth, plan) =
            prepare_custom(vec!["sleep".into()], 0, 20000, "packages/api", program());
        let copy = Path::new(&plan.session_root).join("workspace");
        fs::rename(copy.join("packages/api"), copy.join("packages/api-old")).unwrap();
        fs::create_dir(copy.join("packages/api")).unwrap();
        let error = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap_err();
        assert!(error.contains("SOURCE_OR_ARTIFACT_CHANGED"), "{error}");
        assert_eq!(
            connect(&path)
                .unwrap()
                .query_row(
                    "SELECT count(*) FROM execution_verifier_launch",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
    }
    #[test]
    fn new_independent_plan_can_replace_a_known_expired_or_revoked_proof() {
        let (_f, path, digest, auth, plan) = prepare(
            vec![
                "argv".into(),
                "".into(),
                "a b".into(),
                "a\"b".into(),
                "end\\".into(),
                "中文".into(),
                "--fake".into(),
            ],
            23,
            20000,
        );
        let first = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        revoke_authorization(&conn, &TrustedMain::test(), &auth).unwrap();
        assert!(
            validate_settled_proof(&conn, &digest, &first, &plan.context, &plan.binding).is_err()
        );
        let second_plan = freeze_plan(
            &conn,
            &TrustedMain::test(),
            &plan.installation_id,
            &plan.context.project_id,
            &plan.context.task_id,
            &plan.obligation_id,
            plan.spec.clone(),
            crate::models::now_ms() + 120000,
        )
        .unwrap();
        let second_auth = authorize_plan(
            &conn,
            &TrustedMain::test(),
            &second_plan,
            crate::models::now_ms() + 110000,
        )
        .unwrap();
        let second = run_authorized(
            &VerificationStore::isolated(&path),
            &second_plan,
            &second_auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        assert_ne!(first, second);
        validate_settled_proof(&conn, &second_plan, &second, &plan.context, &plan.binding).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM execution_verifier_launch", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap(),
            2
        );
        // Isolated expiry injection: the original frozen plan is untouched.
        conn.execute(
            "UPDATE execution_verifier_authorization SET expiresAt=?2 WHERE id=?1",
            params![second_auth, crate::models::now_ms() - 1],
        )
        .unwrap();
        assert!(
            validate_settled_proof(&conn, &second_plan, &second, &plan.context, &plan.binding)
                .is_err()
        );
        let third_plan = freeze_plan(
            &conn,
            &TrustedMain::test(),
            &plan.installation_id,
            &plan.context.project_id,
            &plan.context.task_id,
            &plan.obligation_id,
            plan.spec.clone(),
            crate::models::now_ms() + 120000,
        )
        .unwrap();
        let third_auth = authorize_plan(
            &conn,
            &TrustedMain::test(),
            &third_plan,
            crate::models::now_ms() + 110000,
        )
        .unwrap();
        let third = run_authorized(
            &VerificationStore::isolated(&path),
            &third_plan,
            &third_auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        assert_ne!(third, second);
        validate_settled_proof(&conn, &third_plan, &third, &plan.context, &plan.binding).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM execution_verifier_launch",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            3
        );
    }
    #[test]
    fn verification_projection_is_read_only_and_keeps_the_original_authorization() {
        let (f, path, digest, auth, plan) = prepare(
            vec![
                "argv".into(),
                "".into(),
                "a b".into(),
                "a\"b".into(),
                "end\\".into(),
                "中文".into(),
                "--fake".into(),
            ],
            23,
            20000,
        );
        let readonly =
            Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let before = query_task_verification(&readonly, "p", "t").unwrap();
        assert!(before["plans"][0]["valid"].as_bool().unwrap());
        assert!(before["plans"][0]["canRun"].as_bool().unwrap());
        assert_eq!(before["plans"][0]["authorization"]["id"], auth);
        validate_task_authorization_binding(&readonly, "p", "t", &digest, &auth).unwrap();
        assert!(
            validate_task_authorization_binding(&readonly, "other", "t", &digest, &auth).is_err()
        );
        assert!(validate_task_authorization_binding(
            &readonly,
            "p",
            "t",
            &digest,
            "not-the-authorization"
        )
        .is_err());
        assert!(query_task_verification(&readonly, "other", "t")
            .unwrap_err()
            .contains("NOT_IN_PROJECT"));
        let evidence = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let after = query_task_verification(&readonly, "p", "t").unwrap();
        assert_eq!(after["plans"][0]["launch"]["state"], "passed");
        assert_eq!(after["plans"][0]["launch"]["evidenceId"], evidence);
        assert_eq!(after["plans"][0]["launch"]["proof"]["exitCode"], 23);
        assert_eq!(after["businessPlan"]["phase"], "implement");
        assert_eq!(
            after["businessPlan"]["hashRuleVersion"],
            WORKTREE_PLAN_VERSION
        );
        assert_eq!(
            after["plans"][0]["launch"]["logFiles"]["rootUri"],
            plan.artifacts.root_uri
        );
        let logs = after["plans"][0]["launch"]["logFiles"]["files"]
            .as_array()
            .unwrap();
        assert_eq!(logs.len(), 2);
        assert!(logs.iter().all(|log| log["relativeUri"]
            .as_str()
            .unwrap()
            .starts_with(".nestcraft-verification/")
            && log["sha256"].as_str().unwrap().starts_with("sha256:")
            && log["sha256"].as_str().unwrap().len() == 71
            && log["bytes"] == 4));
        assert!(after["plans"][0]["launch"]["proofCurrent"]
            .as_bool()
            .unwrap());
        assert!(!after["plans"][0]["canRun"].as_bool().unwrap());
        let conn = connect(&path).unwrap();
        revoke_authorization(&conn, &TrustedMain::test(), &auth).unwrap();
        let replacement = authorize_plan(
            &conn,
            &TrustedMain::test(),
            &digest,
            crate::models::now_ms() + 110000,
        )
        .unwrap();
        let revoked = query_task_verification(&readonly, "p", "t").unwrap();
        assert_eq!(revoked["plans"][0]["authorization"]["id"], auth);
        assert_ne!(revoked["plans"][0]["authorization"]["id"], replacement);
        assert_eq!(revoked["plans"][0]["authorization"]["state"], "revoked");
        assert!(!revoked["plans"][0]["launch"]["proofCurrent"]
            .as_bool()
            .unwrap());
        let text: String = conn
            .query_row(
                "SELECT payloadJson FROM execution_delivery_evidence WHERE id=?1",
                [&evidence],
                |row| row.get(0),
            )
            .unwrap();
        let payload: EvidencePayload = serde_json::from_str(&text).unwrap();
        fs::write(
            Path::new(&plan.artifacts.root_uri).join(&payload.files[0].relative_uri),
            "changed-log",
        )
        .unwrap();
        let damaged = query_task_verification(&readonly, "p", "t").unwrap();
        assert!(damaged["plans"][0]["launch"]["proof"].is_null());
        assert!(damaged["plans"][0]["launch"]["logFiles"].is_null());
        assert!(damaged["plans"][0]["launch"]["captureError"]
            .as_str()
            .unwrap()
            .contains("FILE_CHANGED"));
        conn.execute(
            "UPDATE execution_verifier_authorization SET expiresAt=1 WHERE id=?1",
            [&replacement],
        )
        .unwrap();
        conn.execute(
            "UPDATE execution_verifier_installation SET revokedAt=1 WHERE id=?1",
            [&plan.installation_id],
        )
        .unwrap();
        fs::write(
            f.root.join("AGENTS.md"),
            "changed source must not obstruct stopping",
        )
        .unwrap();
        revoke_task_authorization(&conn, &TrustedMain::test(), "p", "t", &digest, &replacement)
            .unwrap();
        let before_duplicate: i64 = conn
            .query_row("SELECT total_changes()", [], |row| row.get(0))
            .unwrap();
        revoke_task_authorization(&conn, &TrustedMain::test(), "p", "t", &digest, &replacement)
            .unwrap();
        assert_eq!(
            conn.query_row("SELECT total_changes()", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            before_duplicate
        );
        assert!(conn
            .query_row(
                "SELECT revokedAt IS NOT NULL FROM execution_verifier_authorization WHERE id=?1",
                [&replacement],
                |row| row.get::<_, bool>(0)
            )
            .unwrap());
        conn.execute(
            "UPDATE execution_verifier_plan SET payloadJson='{}' WHERE planHash=?1",
            [&digest],
        )
        .unwrap();
        let damaged = query_task_verification(&readonly, "p", "t").unwrap();
        assert!(!damaged["plans"][0]["valid"].as_bool().unwrap());
        assert!(!damaged["plans"][0]["canRun"].as_bool().unwrap());
        assert!(damaged["plans"][0]["context"].is_null());
        assert!(!damaged["history"].as_array().unwrap().is_empty());
    }
    #[test]
    fn a_new_unknown_launch_blocks_old_success_and_all_further_plans() {
        let (_f, path, digest, auth, plan) = prepare(
            vec![
                "argv".into(),
                "".into(),
                "a b".into(),
                "a\"b".into(),
                "end\\".into(),
                "中文".into(),
                "--fake".into(),
            ],
            23,
            20000,
        );
        run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        let conn = connect(&path).unwrap();
        let second = freeze_plan(
            &conn,
            &TrustedMain::test(),
            &plan.installation_id,
            "p",
            "t",
            &plan.obligation_id,
            plan.spec.clone(),
            crate::models::now_ms() + 120000,
        )
        .unwrap();
        let second_auth = authorize_plan(
            &conn,
            &TrustedMain::test(),
            &second,
            crate::models::now_ms() + 110000,
        )
        .unwrap();
        conn.execute("INSERT INTO execution_verifier_launch(id,planHash,authorizationId,state,createdAt) VALUES('crash-launch',?1,?2,'started',?3)",params![second,second_auth,crate::models::now_ms()]).unwrap();
        assert_eq!(recover_started(&conn).unwrap(), 1);
        let current = query_task_verification(&conn, "p", "t").unwrap();
        assert!(current["delivery"]["blockers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|blocker| blocker == "VERIFIER_RESULT_UNKNOWN_NO_REPLAY"));
        assert!(current["plans"]
            .as_array()
            .unwrap()
            .iter()
            .all(|plan| plan["canRun"] == false));
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &second,
            &second_auth,
            Arc::new(AtomicBool::new(false))
        )
        .unwrap_err()
        .contains("UNKNOWN_NO_REPLAY"));
        assert_eq!(
            conn.query_row(
                "SELECT count(*) FROM execution_verifier_launch",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
    }
    #[test]
    fn launcher_failure_matching_expected_code_is_not_workload_success() {
        let invalid = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join("verification-tools/invalid-workload.exe");
        fs::write(&invalid, b"not a PE executable").unwrap();
        let (_f, path, digest, auth, _) =
            prepare_custom(vec![], 126, 20000, "", invalid.to_string_lossy().into());
        let error = run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap_err();
        assert!(error.contains("WORKLOAD_NOT_STARTED"), "{error}");
        let conn = connect(&path).unwrap();
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM execution_delivery_evidence",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
        fs::remove_file(invalid).unwrap();
    }
    #[test]
    fn timeout_supervision_does_not_wait_for_a_slow_complete_recheck() {
        let (_f, _path, _digest, _auth, plan) = prepare(vec!["tree".into()], 0, 2500);
        let slow = AtomicBool::new(false);
        let child_started = Path::new(&plan.session_root).join("scratch/child-started.txt");
        let monitor = || {
            if child_started.is_file() {
                slow.store(true, Ordering::Release);
                std::thread::sleep(Duration::from_millis(6500));
            }
            Ok(())
        };
        let capture =
            windows::execute(&plan, &monitor, &|| Ok(()), &AtomicBool::new(false)).unwrap();
        assert!(capture.timed_out && capture.tree_stopped);
        assert!(slow.load(Ordering::Acquire));
        assert!(child_started.is_file());
        let supervision = capture.supervision.as_ref().unwrap();
        assert!(supervision.workload_started_at >= supervision.started_at);
        assert!(supervision.tree_stop_elapsed_ms >= plan.spec.timeout_ms);
        assert!(
            supervision.tree_stop_elapsed_ms <= plan.spec.timeout_ms + 750,
            "{supervision:?}"
        );
        println!(
            "slow-recheck timeout: input={}ms; {supervision:?}",
            plan.spec.timeout_ms
        );
        assert!(!Path::new(&plan.session_root)
            .join("scratch/late-marker.txt")
            .exists());
        assert!(String::from_utf8_lossy(&capture.stdout).contains("started-child"));
    }
    #[test]
    fn cancellation_and_frozen_input_locks_survive_a_slow_complete_recheck() {
        use std::sync::atomic::AtomicI64;
        let (_f, _path, _digest, _auth, plan) =
            prepare_custom(vec!["tree".into()], 0, 20000, "packages/api", program());
        let slow = AtomicBool::new(false);
        let cancel = AtomicBool::new(false);
        let cancelled_at = AtomicI64::new(0);
        let child_started = Path::new(&plan.session_root).join("scratch/child-started.txt");
        let monitor = || {
            if child_started.is_file() {
                assert!(fs::OpenOptions::new()
                    .write(true)
                    .open(&plan.program.path)
                    .is_err());
                assert!(fs::OpenOptions::new()
                    .write(true)
                    .open(Path::new(&plan.session_root).join("profile/config.toml"))
                    .is_err());
                assert!(fs::rename(
                    Path::new(&plan.session_root).join("workspace/packages/api"),
                    Path::new(&plan.session_root).join("workspace/packages/api-renamed")
                )
                .is_err());
                slow.store(true, Ordering::Release);
                std::thread::sleep(Duration::from_millis(6500));
            }
            Ok(())
        };
        std::thread::scope(|scope| {
            let cancellation = scope.spawn(|| {
                let deadline = Instant::now() + Duration::from_secs(10);
                while !slow.load(Ordering::Acquire) && Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(5));
                }
                assert!(slow.load(Ordering::Acquire));
                cancelled_at.store(crate::models::now_ms(), Ordering::Release);
                cancel.store(true, Ordering::Release);
            });
            let error = windows::execute(&plan, &monitor, &|| Ok(()), &cancel)
                .err()
                .unwrap();
            cancellation.join().unwrap();
            assert!(error.contains("VERIFIER_CANCELLED"), "{error}");
            assert!(child_started.is_file());
            let stopped: i64 = error
                .split("treeStoppedAt=")
                .nth(1)
                .unwrap()
                .split(';')
                .next()
                .unwrap()
                .parse()
                .unwrap();
            assert!(stopped >= cancelled_at.load(Ordering::Acquire));
            assert!(
                stopped - cancelled_at.load(Ordering::Acquire) <= 750,
                "{error}"
            );
            println!(
                "slow-recheck cancel: signalAt={}; {error}",
                cancelled_at.load(Ordering::Acquire)
            );
            assert!(!Path::new(&plan.session_root)
                .join("scratch/late-marker.txt")
                .exists());
        });
    }
    #[test]
    fn production_output_over_budget_is_unknown_and_never_replayed() {
        let (_f, path, digest, auth, _) = prepare(vec!["flood".into()], 0, 20000);
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .unwrap_err()
        .contains("OUTPUT_BUDGET"));
        assert!(run_authorized(
            &VerificationStore::isolated(&path),
            &digest,
            &auth,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
    }
}

/// Read-only exact snapshot for the explicit main-window confirmation screen.
pub(crate) fn preview_plan(
    conn: &Connection,
    plan_hash: &str,
) -> Result<serde_json::Value, String> {
    let plan = read_plan(conn, plan_hash)?;
    serde_json::to_value(plan).map_err(|e| e.to_string())
}

pub(super) fn table_present(conn: &Connection, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

#[derive(Clone)]
struct LaunchProjection {
    id: String,
    authorization: String,
    state: String,
    created_at: i64,
    ended_at: Option<i64>,
    error: Option<String>,
    evidence: Option<String>,
}
fn launch_projection(conn: &Connection, digest: &str) -> Result<Option<LaunchProjection>, String> {
    conn.query_row("SELECT id,authorizationId,state,createdAt,endedAt,error,evidenceId FROM execution_verifier_launch WHERE planHash=?1",[digest],|row|Ok(LaunchProjection {
        id:row.get(0)?,authorization:row.get(1)?,state:row.get(2)?,created_at:row.get(3)?,ended_at:row.get(4)?,error:row.get(5)?,evidence:row.get(6)?
    })).optional().map_err(|e|e.to_string())
}
fn capture_projection(
    conn: &Connection,
    digest: &str,
    plan: &FrozenPlan,
    launch: &LaunchProjection,
) -> Result<Option<(serde_json::Value, serde_json::Value)>, String> {
    let Some(evidence) = launch.evidence.as_deref() else {
        if matches!(launch.state.as_str(), "passed" | "failed") {
            return Err("VERIFIER_TERMINAL_RECEIPT_MISSING".into());
        }
        return Ok(None);
    };
    let (text, stored_hash, outcome): (String, String, String) = conn.query_row("SELECT payloadJson,evidenceHash,outcome FROM execution_delivery_evidence WHERE id=?1 AND projectId=?2 AND taskId=?3 AND attemptId=?4 AND taskFence=?5 AND bindingHash=?6",params![evidence,plan.context.project_id,plan.context.task_id,plan.context.attempt_id,plan.context.task_fence,plan.binding],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).map_err(|_|"VERIFIER_CAPTURE_RECORD_MISSING")?;
    if hash(text.as_bytes()) != stored_hash || outcome != launch.state {
        return Err("VERIFIER_CAPTURE_RECORD_TAMPERED_OR_UNSETTLED".into());
    }
    let payload: EvidencePayload =
        serde_json::from_str(&text).map_err(|_| "VERIFIER_CAPTURE_RECORD_INVALID")?;
    let proof = payload
        .command
        .as_ref()
        .ok_or("VERIFIER_CAPTURE_COMMAND_PROOF_MISSING")?;
    if payload.binding_hash != plan.binding
        || payload.obligation_id != plan.obligation_id
        || payload.method_ref != command_method_ref(&plan.spec)?
        || payload.outcome != outcome
        || proof.verifier_plan_hash.as_deref() != Some(digest)
        || json_hash(&proof.spec)? != json_hash(&plan.spec)?
        || payload.origin != "trusted-worker-command"
    {
        return Err("VERIFIER_CAPTURE_RECORD_BINDING_MISMATCH".into());
    }
    validate_payload(&payload, &plan.artifacts)?;
    let proof = serde_json::to_value(proof).map_err(|e| e.to_string())?;
    let logs = serde_json::json!({"rootUri":plan.artifacts.root_uri,"files":payload.files});
    Ok(Some((proof, logs)))
}

/// Current host projection, with bounded history. It does not create a schema,
/// authorize, launch, recover uncertain work, or modify any task/evidence row.
pub(crate) fn query_task_verification(
    conn: &Connection,
    project: &str,
    task: &str,
) -> Result<serde_json::Value, String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_task WHERE projectId=?1 AND id=?2)",
            params![project, task],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("VERIFIER_TASK_NOT_IN_PROJECT".into());
    }
    let (delivery, delivery_error) = match query_task_delivery(conn, project, task) {
        Ok(delivery) => (Some(delivery), None),
        Err(error) => (None, Some(error)),
    };
    let current = current_snapshot(conn, project, task).and_then(|(context, artifacts, _, _)| {
        let obligations = validate_current(conn, &context, &artifacts)?;
        Ok((context, artifacts, obligations))
    });
    let business_plan: Option<(String, String, String)> = conn.query_row(
        "SELECT planHash,phase,hashRuleVersion FROM execution_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 1",
        params![project,task], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).optional().map_err(|e|e.to_string())?;
    let business_plan = business_plan.map(|(plan_hash, phase, rule)| {
        let supported = phase == "implement" && rule == WORKTREE_PLAN_VERSION;
        let bound = current.as_ref().ok().filter(|(context,_,_)|context.plan_hash == plan_hash);
        serde_json::json!({"planHash":plan_hash,"phase":phase,"hashRuleVersion":rule,"supported":supported,"current":bound.is_some(),"context":bound.map(|v|&v.0),"artifacts":bound.map(|v|&v.1)})
    });
    let final_result = match &current {
        Ok((context, artifacts, _)) => {
            evidence_for(conn, context, artifacts, FINAL_REVIEW, "review:final-diff")
        }
        Err(error) => Ok(("not-run".into(), vec![], vec![error.clone()])),
    };
    let (final_outcome, final_evidence, final_blockers) =
        final_result.unwrap_or_else(|error| ("invalid".into(), vec![], vec![error]));
    let final_review = serde_json::json!({"obligationId":FINAL_REVIEW,"methodRef":"review:final-diff","required":true,"outcome":final_outcome,"evidenceIds":final_evidence,"blockers":final_blockers});
    for table in [
        "execution_verifier_installation",
        "execution_verifier_plan",
        "execution_verifier_authorization",
        "execution_verifier_launch",
    ] {
        if !table_present(conn, table)? {
            return Ok(
                serde_json::json!({"projectId":project,"taskId":task,"businessPlan":business_plan,"finalReview":final_review,"delivery":delivery,"deliveryError":delivery_error,"installations":[],"plans":[],"history":[],"validatedAt":crate::models::now_ms(),"blockers":["VERIFIER_SCHEMA_NOT_REGISTERED"]}),
            );
        }
    }
    let unresolved:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_verifier_launch l JOIN execution_verifier_plan p ON p.planHash=l.planHash WHERE p.projectId=?1 AND p.taskId=?2 AND l.state IN ('started','unknown')) OR EXISTS(SELECT 1 FROM execution_delivery_command WHERE projectId=?1 AND taskId=?2 AND state IN ('started','unknown'))",params![project,task],|row|row.get(0)).map_err(|e|e.to_string())?;
    let mut installation_cache: BTreeMap<String, Result<Installation, String>> = BTreeMap::new();
    let mut program_cache: BTreeMap<String, Result<FileIdentity, String>> = BTreeMap::new();
    let mut installations = vec![];
    let mut statement = conn.prepare("SELECT id,root,identityJson,createdAt FROM execution_verifier_installation WHERE revokedAt IS NULL ORDER BY createdAt DESC,rowid DESC LIMIT 50").map_err(|e|e.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for (id, root, text, created_at) in rows {
        let checked = read_installation(conn, &id);
        let stored = if hash(text.as_bytes()) == id {
            serde_json::from_str::<Installation>(&text).ok()
        } else {
            None
        };
        installations.push(serde_json::json!({"id":id,"root":root,"createdAt":created_at,"version":stored.as_ref().map(|v|&v.version),"helper":stored.as_ref().map(|v|&v.helper),"runner":stored.as_ref().map(|v|&v.runner),"valid":checked.is_ok(),"blockers":checked.as_ref().err().into_iter().collect::<Vec<_>>()}));
        installation_cache.insert(id, checked);
    }
    let mut statement = conn.prepare("SELECT planHash,createdAt,bindingHash FROM execution_verifier_plan WHERE projectId=?1 AND taskId=?2 ORDER BY createdAt DESC,rowid DESC LIMIT 50").map_err(|e|e.to_string())?;
    let rows = statement
        .query_map(params![project, task], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut plans = vec![];
    for (digest, created_at, row_binding) in rows {
        let checked_plan = read_plan(conn, &digest).and_then(|plan| {
            if plan.context.project_id != project
                || plan.context.task_id != task
                || plan.binding != row_binding
            {
                return Err("VERIFIER_PLAN_ROW_SCOPE_OR_BINDING_CHANGED".into());
            }
            Ok(plan)
        });
        let plan = match checked_plan {
            Ok(plan) => plan,
            Err(error) => {
                plans.push(serde_json::json!({"planHash":digest,"createdAt":created_at,"valid":false,"canRun":false,"blockers":[error],"authorization":null,"launch":null}));
                continue;
            }
        };
        let check = (|| -> Result<(), String> {
            if plan.version != VERSION || crate::models::now_ms() >= plan.expires_at {
                return Err("VERIFIER_PLAN_EXPIRED_OR_VERSION_CHANGED".into());
            }
            let install = installation_cache
                .entry(plan.installation_id.clone())
                .or_insert_with(|| read_installation(conn, &plan.installation_id))
                .as_ref()
                .map_err(Clone::clone)?;
            let program = program_cache
                .entry(plan.program.path.clone())
                .or_insert_with(|| identity(Path::new(&plan.program.path)))
                .as_ref()
                .map_err(Clone::clone)?;
            validate_plan_materials(&plan, install, program)?;
            let (context, artifacts, obligations) = current.as_ref().map_err(Clone::clone)?;
            if *context != plan.context || *artifacts != plan.artifacts {
                return Err("VERIFIER_CURRENT_TASK_BINDING_CHANGED".into());
            }
            if expected_method(obligations, &plan.obligation_id)? != command_method_ref(&plan.spec)?
            {
                return Err("VERIFIER_OBLIGATION_CHANGED".into());
            }
            Ok(())
        })();
        let valid = check.is_ok();
        let mut blockers: Vec<String> = check.err().into_iter().collect();
        let launch = launch_projection(conn, &digest)?;
        let launched_authorization = launch.as_ref().map(|v| v.authorization.as_str());
        let authorization: Option<(String, i64, Option<i64>)> = conn.query_row("SELECT id,expiresAt,revokedAt FROM execution_verifier_authorization WHERE planHash=?1 AND (?2 IS NULL OR id=?2) ORDER BY createdAt DESC,rowid DESC LIMIT 1",params![digest,launched_authorization],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional().map_err(|e|e.to_string())?;
        let authorization_active = authorization
            .as_ref()
            .is_some_and(|(id, _, _)| validate_authorization(conn, &digest, id).is_ok());
        let authorization = authorization.map(|(id, expires_at, revoked_at)| {
            let state = if revoked_at.is_some() {
                "revoked"
            } else if crate::models::now_ms() >= expires_at {
                "expired"
            } else if authorization_active {
                "active"
            } else {
                "invalid"
            };
            serde_json::json!({"id":id,"expiresAt":expires_at,"revokedAt":revoked_at,"state":state})
        });
        if !authorization_active {
            blockers.push("VERIFIER_INDEPENDENT_AUTHORIZATION_REQUIRED_OR_INVALID".into());
        }
        if unresolved {
            blockers.push("VERIFIER_TASK_STARTED_OR_UNKNOWN_NO_REPLAY".into());
        }
        let launch_json = launch.as_ref().map(|launch| {
            let checked = capture_projection(conn, &digest, &plan, launch);
            let proof_current = valid && authorization_active && !unresolved && checked.as_ref().is_ok_and(|proof|proof.is_some()) && matches!(launch.state.as_str(),"passed"|"failed");
            let capture_error = checked.as_ref().err().cloned();
            if let Some(error) = &capture_error {
                blockers.push(error.clone());
            }
            let (proof, log_files) = match checked.ok().flatten() {
                Some((proof, logs)) => (Some(proof), Some(logs)),
                None => (None, None),
            };
            serde_json::json!({"id":launch.id,"state":launch.state,"createdAt":launch.created_at,"endedAt":launch.ended_at,"error":launch.error,"evidenceId":launch.evidence,"proof":proof,"logFiles":log_files,"proofCurrent":proof_current,"captureError":capture_error})
        });
        plans.push(serde_json::json!({"planHash":digest,"createdAt":created_at,"obligationId":plan.obligation_id,"spec":plan.spec,"bindingHash":plan.binding,"context":plan.context,"artifactManifestHash":plan.artifacts.manifest_hash,"installationId":plan.installation_id,"programHash":plan.program.sha256,"configHash":plan.config_hash,"expiresAt":plan.expires_at,"valid":valid,"canRun":valid && authorization_active && launch.is_none() && !unresolved,"blockers":blockers,"authorization":authorization,"launch":launch_json}));
    }
    let mut history = vec![];
    let mut statement = conn.prepare("SELECT l.id,l.createdAt,l.state,l.error,l.planHash,l.evidenceId FROM execution_verifier_launch l JOIN execution_verifier_plan p ON p.planHash=l.planHash WHERE p.projectId=?1 AND p.taskId=?2 ORDER BY l.createdAt DESC,l.rowid DESC LIMIT 100").map_err(|e|e.to_string())?;
    for row in statement
        .query_map(params![project, task], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
    {
        let (id, created_at, outcome, detail, plan, evidence) = row.map_err(|e| e.to_string())?;
        history.push(serde_json::json!({"id":id,"createdAt":created_at,"summary":"受管验证启动记录","outcome":outcome,"detail":detail,"planHash":plan,"evidenceId":evidence,"historical":true}));
    }
    let mut statement = conn.prepare("SELECT e.id,e.createdAt,e.outcome,e.summary,e.evidenceHash,e.payloadJson FROM execution_delivery_evidence e WHERE e.projectId=?1 AND e.taskId=?2 AND NOT EXISTS(SELECT 1 FROM execution_verifier_launch l WHERE l.evidenceId=e.id) ORDER BY e.createdAt DESC,e.rowid DESC LIMIT 100").map_err(|e|e.to_string())?;
    for row in statement
        .query_map(params![project, task], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?
    {
        let (id, created_at, outcome, summary, digest, payload) = row.map_err(|e| e.to_string())?;
        let valid = hash(payload.as_bytes()) == digest;
        history.push(serde_json::json!({"id":id,"createdAt":created_at,"summary":summary,"outcome":if valid {outcome.as_str()}else{"invalid"},"detail":if valid {None}else{Some("EVIDENCE_RECORD_TAMPERED")},"planHash":null,"evidenceId":id,"historical":true}));
    }
    history.sort_by(|left, right| {
        right["createdAt"]
            .as_i64()
            .cmp(&left["createdAt"].as_i64())
            .then_with(|| right["id"].as_str().cmp(&left["id"].as_str()))
    });
    history.truncate(100);
    Ok(
        serde_json::json!({"projectId":project,"taskId":task,"businessPlan":business_plan,"finalReview":final_review,"delivery":delivery,"deliveryError":delivery_error,"installations":installations,"plans":plans,"history":history,"validatedAt":crate::models::now_ms(),"blockers":if unresolved{vec!["VERIFIER_TASK_STARTED_OR_UNKNOWN_NO_REPLAY"]}else{vec![]}}),
    )
}

/// Opaque current certificate for FEAT-019's own short transaction. This service
/// never advances execution_task or signs business acceptance.
pub(crate) struct TechnicalSettlement {
    context: DeliveryContext,
    assessment: DeliveryAssessment,
}
impl TechnicalSettlement {
    pub(crate) fn context(&self) -> &DeliveryContext {
        &self.context
    }
    pub(crate) fn assessment(&self) -> &DeliveryAssessment {
        &self.assessment
    }
}
pub(crate) fn prepare_technical_settlement(
    conn: &Connection,
    _actor: &TrustedMain,
    project: &str,
    task: &str,
    expected_binding: &str,
) -> Result<TechnicalSettlement, String> {
    if conn.is_autocommit() {
        return Err("DELIVERY_TECHNICAL_SETTLEMENT_REQUIRES_SHORT_TRANSACTION".into());
    }
    let (context, artifacts, exit, unknown) = current_snapshot(conn, project, task)?;
    validate_current(conn, &context, &artifacts)?;
    let assessment = assess_current(conn, &context, &artifacts, exit, unknown)?;
    if assessment.binding_hash != expected_binding {
        return Err("DELIVERY_TECHNICAL_SETTLEMENT_STALE_BINDING".into());
    }
    if !assessment.technical_ready {
        return Err(format!(
            "DELIVERY_TECHNICAL_SETTLEMENT_NOT_READY:{}",
            assessment.blockers.join(";")
        ));
    }
    Ok(TechnicalSettlement {
        context,
        assessment,
    })
}

fn checked_directory(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut current = checked_root(root)?;
    if !relative.is_empty() {
        for part in parts(relative)? {
            current.push(part);
            let meta = fs::symlink_metadata(&current).map_err(|e| e.to_string())?;
            if !ordinary(&meta) || !meta.is_dir() {
                return Err("VERIFIER_CWD_ESCAPE_LINK_OR_NOT_DIRECTORY".into());
            }
        }
    }
    Ok(current)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PathStamp {
    path: String,
    bytes: u64,
    modified: u128,
    directory: bool,
}
fn stamp(path: &Path) -> Result<PathStamp, String> {
    let path = windows::ordinary_absolute(path)?;
    let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
    if !ordinary(&meta) {
        return Err("VERIFIER_WATCH_LINK_OR_REPARSE".into());
    }
    Ok(PathStamp {
        path: path.to_string_lossy().into(),
        bytes: if meta.is_dir() { 0 } else { meta.len() },
        modified: meta
            .modified()
            .map_err(|e| e.to_string())?
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos(),
        directory: meta.is_dir(),
    })
}
fn input_stamps(
    conn: &Connection,
    c: &DeliveryContext,
    a: &ArtifactManifest,
) -> Result<Vec<PathStamp>, String> {
    let root: String = conn
        .query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [&c.project_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let root = windows::ordinary_absolute(Path::new(&root))?;
    let feature:String=conn.query_row("SELECT featureId FROM execution_work_package WHERE projectId=?1 AND id=?2 AND revision=?3",params![c.project_id,c.package_id,c.package_revision],|r|r.get(0)).map_err(|e|e.to_string())?;
    let live = crate::commands::projects::compile_feature_manifest(&root, &feature)?;
    let mut paths = BTreeSet::new();
    paths.insert(root.clone());
    for source in live.frozen_sources {
        let path = root.join(source.relative_uri);
        paths.insert(path.clone());
        let mut parent = path.parent();
        while let Some(p) = parent {
            if !p.starts_with(&root) {
                break;
            }
            paths.insert(p.into());
            parent = p.parent();
        }
    }
    for file in &a.files {
        paths.insert(Path::new(&a.root_uri).join(&file.relative_uri));
    }
    paths.into_iter().map(|p| stamp(&p)).collect()
}
fn validate_stamps(watched: &[PathStamp]) -> Result<(), String> {
    for expected in watched {
        if stamp(Path::new(&expected.path))? != *expected {
            return Err("VERIFIER_SOURCE_OR_ARTIFACT_CHANGED".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod projection_tests {
    use super::*;
    #[test]
    fn final_review_is_separate_current_and_audit_only() {
        let f = super::super::tests::fixture();
        let initial = query_task_verification(&f.conn, "p", "t").unwrap();
        assert_eq!(initial["finalReview"]["obligationId"], FINAL_REVIEW);
        assert_eq!(initial["finalReview"]["methodRef"], "review:final-diff");
        assert_eq!(initial["finalReview"]["outcome"], "not-run");
        super::super::tests::complete(&f);
        let before: i64 = f
            .conn
            .query_row("SELECT total_changes()", [], |row| row.get(0))
            .unwrap();
        let ready = query_task_verification(&f.conn, "p", "t").unwrap();
        assert_eq!(ready["delivery"]["technicalReady"], true);
        assert_eq!(ready["finalReview"]["outcome"], "passed");
        assert_eq!(
            ready["finalReview"]["evidenceIds"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(ready["finalReview"]["blockers"]
            .as_array()
            .unwrap()
            .is_empty());
        assert_eq!(ready["businessPlan"]["context"]["taskId"], "t");
        assert_eq!(ready["businessPlan"]["artifacts"]["rootUri"], f.a.root_uri);
        assert!(!ready["delivery"]["obligations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["obligationId"] == FINAL_REVIEW));
        assert_eq!(
            f.conn
                .query_row("SELECT total_changes()", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            before
        );
        fs::write(
            f.worktree.join(".nestcraft-final.patch"),
            "changed final patch",
        )
        .unwrap();
        let stale = query_task_verification(&f.conn, "p", "t").unwrap();
        assert_ne!(stale["finalReview"]["outcome"], "passed");
        assert_eq!(stale["businessPlan"]["current"], false);
        assert!(stale["businessPlan"]["context"].is_null());
        assert!(stale["businessPlan"]["artifacts"].is_null());
    }
    #[test]
    fn a_read_only_query_does_not_bootstrap_verifier_tables_or_accept_another_project() {
        let f = super::super::tests::fixture();
        let before: i64 = f
            .conn
            .query_row("SELECT total_changes()", [], |row| row.get(0))
            .unwrap();
        assert!(!table_present(&f.conn, "execution_verifier_plan").unwrap());
        let result = query_task_verification(&f.conn, "p", "t").unwrap();
        assert!(result["plans"].as_array().unwrap().is_empty());
        assert!(result["installations"].as_array().unwrap().is_empty());
        assert!(result["history"].as_array().unwrap().is_empty());
        assert_eq!(result["businessPlan"]["phase"], "implement");
        assert_eq!(
            result["businessPlan"]["hashRuleVersion"],
            WORKTREE_PLAN_VERSION
        );
        assert_eq!(result["businessPlan"]["supported"], true);
        assert_eq!(result["businessPlan"]["current"], true);
        assert!(!table_present(&f.conn, "execution_verifier_plan").unwrap());
        assert!(query_task_verification(&f.conn, "other", "t").is_err());
        assert_eq!(
            f.conn
                .query_row("SELECT total_changes()", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            before
        );
        // No command obligation is not a pure-evidence phase. The supported
        // business contract is read from the frozen execution plan itself.
        let command_count: i64 = f
            .conn
            .query_row(
                "SELECT count(*) FROM execution_obligation WHERE methodRef LIKE 'command:%'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(command_count, 0);
        f.conn
            .execute(
                "UPDATE execution_plan SET phase='verify' WHERE taskId='t'",
                [],
            )
            .unwrap();
        let unsupported = query_task_verification(&f.conn, "p", "t").unwrap();
        assert_eq!(unsupported["businessPlan"]["phase"], "verify");
        assert_eq!(unsupported["businessPlan"]["supported"], false);
        assert_eq!(unsupported["businessPlan"]["current"], false);
    }
}
