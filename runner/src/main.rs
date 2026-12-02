//! Durable Linux runner. This file is a proposal, not a deployed binary.
#[path = "../../src-tauri/src/commands/server_deployment_contract.rs"]
mod contract;
#[path = "../../src-tauri/src/commands/server_deployment_health.rs"]
mod health;
use contract::*;
use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::os::unix::fs::{symlink, PermissionsExt};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
type R<T> = Result<T, String>;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn read(path: &Path, max: usize) -> R<Vec<u8>> {
    let m = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !m.is_file() || m.file_type().is_symlink() || m.len() > max as u64 {
        return Err("unsafe_or_large_file".into());
    }
    let mut b = Vec::new();
    File::open(path)
        .map_err(|e| e.to_string())?
        .take(max as u64 + 1)
        .read_to_end(&mut b)
        .map_err(|e| e.to_string())?;
    if b.len() > max {
        return Err("file_grew".into());
    }
    Ok(b)
}
fn json<T: serde::de::DeserializeOwned>(p: &Path, max: usize) -> R<T> {
    serde_json::from_slice(&read(p, max)?).map_err(|e| e.to_string())
}
fn new_file(path: &Path, bytes: &[u8], mode: u32) -> R<()> {
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    #[cfg(unix)]
    f.set_permissions(fs::Permissions::from_mode(mode))
        .map_err(|e| e.to_string())?;
    f.write_all(bytes)
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())
}
fn sync_dir(p: &Path) -> R<()> {
    File::open(p)
        .and_then(|f| f.sync_all())
        .map_err(|e| e.to_string())
}
fn atomic(path: &Path, bytes: &[u8]) -> R<()> {
    let temp = path.with_extension(format!("tmp-{}", std::process::id()));
    new_file(&temp, bytes, 0o600)?;
    fs::rename(&temp, path).map_err(|e| e.to_string())?;
    sync_dir(path.parent().ok_or("parent")?)
}
fn canonical_dir(p: &Path) -> R<PathBuf> {
    let c = p.canonicalize().map_err(|e| e.to_string())?;
    if c != p || !p.is_dir() {
        return Err("noncanonical_directory".into());
    }
    Ok(c)
}
fn mkdir(p: &Path) -> R<()> {
    fs::create_dir(p).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    fs::set_permissions(p, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    Ok(())
}
fn process(pid: u32) -> R<ProcessIdentity> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).map_err(|_| "process_unverified")?;
    let ticks = health::proc_start_ticks(&stat, pid).ok_or("process_stat")?;
    let boot =
        fs::read_to_string("/proc/sys/kernel/random/boot_id").map_err(|_| "boot_unverified")?;
    Ok(ProcessIdentity {
        pid,
        start_ticks: ticks,
        boot_id: boot.trim().to_string(),
    })
}
fn env_owned(pid: u32, b: &RunBinding, instance: &Path) -> R<bool> {
    let bytes = read_proc(&format!("/proc/{pid}/environ"), 64 * 1024)?;
    let required = [
        ("NESTCRAFT_DEPLOYMENT_RUN_ID", b.remote_run_id.as_str()),
        (
            "NESTCRAFT_DEPLOYMENT_MANIFEST_HASH",
            b.manifest_hash.as_str(),
        ),
        (
            "NESTCRAFT_DEPLOYMENT_INSTANCE_NONCE",
            b.instance_nonce.as_str(),
        ),
        (
            "NESTCRAFT_DEPLOYMENT_INSTANCE_FILE",
            instance.to_str().ok_or("instance_encoding")?,
        ),
    ];
    Ok(required.iter().all(|(k, v)| {
        bytes
            .split(|b| *b == 0)
            .any(|entry| entry == format!("{k}={v}").as_bytes())
    }))
}
fn read_proc(p: &str, max: usize) -> R<Vec<u8>> {
    let mut b = Vec::new();
    File::open(p)
        .and_then(|f| f.take(max as u64 + 1).read_to_end(&mut b))
        .map_err(|_| "proc_unreadable")?;
    if b.len() > max {
        Err("proc_large".into())
    } else {
        Ok(b)
    }
}
fn group_alive(pgid: u32) -> R<bool> {
    for e in fs::read_dir("/proc").map_err(|_| "proc_unreadable")? {
        let e = e.map_err(|_| "proc_unreadable")?;
        let name = e.file_name();
        let Some(n) = name.to_str().and_then(|n| n.parse::<u32>().ok()) else {
            continue;
        };
        let stat = match fs::read_to_string(format!("/proc/{n}/stat")) {
            Ok(s) => s,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err("proc_group_unverified".into()),
        };
        let Some(end) = stat.rfind(") ") else {
            return Err("proc_stat".into());
        };
        let f = stat[end + 2..].split_whitespace().collect::<Vec<_>>();
        if f.len() < 3 {
            return Err("proc_stat".into());
        }
        if f[2].parse::<u32>().ok() == Some(pgid) && f[0] != "Z" {
            return Ok(true);
        }
    }
    Ok(false)
}
fn signal_group(
    identity: &ProcessIdentity,
    b: &RunBinding,
    instance: &Path,
    signal: &str,
) -> R<()> {
    if &process(identity.pid)? != identity || !env_owned(identity.pid, b, instance)? {
        return Err("pid_identity_changed_no_signal".into());
    }
    let s = Command::new("kill")
        .args([signal, "--", &format!("-{}", identity.pid)])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "signal_failed")?;
    if !s.success() {
        return Err("signal_failed".into());
    }
    Ok(())
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LogFrame {
    sequence: u64,
    stream: String,
    output: String,
    occurred_at_ms: u64,
    output_truncated: bool,
}
struct Ring {
    dir: PathBuf,
    sequence: u64,
    stdout: u64,
    stderr: u64,
    truncated: bool,
}
impl Ring {
    fn append(&mut self, stream: &str, bytes: &[u8]) -> R<()> {
        self.sequence += 1;
        if stream == "stdout" {
            self.stdout += bytes.len() as u64
        } else {
            self.stderr += bytes.len() as u64
        };
        self.truncated |= self.sequence > 512;
        let text = String::from_utf8_lossy(bytes)
            .chars()
            .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
            .collect::<String>();
        let frame = LogFrame {
            sequence: self.sequence,
            stream: stream.into(),
            output: text,
            occurred_at_ms: now(),
            output_truncated: self.truncated,
        };
        let bytes = canonical(&frame)?;
        if bytes.len() > 8192 {
            return Err("log_frame_large".into());
        }
        atomic(
            &self.dir.join(format!("{:03}.json", self.sequence % 512)),
            &bytes,
        )
    }
}
struct Running {
    directory: PathBuf,
    root: PathBuf,
    release: PathBuf,
    manifest: FrozenManifest,
    binding: RunBinding,
    receipt: RemoteReceipt,
    ring: Arc<Mutex<Ring>>,
    deadline: Instant,
    lock_owned: bool,
    activated: bool,
    previous: Option<Previous>,
    recovery_deadline: Option<Instant>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Previous {
    link: String,
    binding: RunBinding,
    manifest: FrozenManifest,
    unit_path: Option<String>,
    unit_bytes: Option<Vec<u8>>,
}
struct Exit {
    code: Option<i32>,
    stopped: bool,
    cancelled: bool,
    stdout: Vec<u8>,
}
impl Running {
    fn load(directory: &Path) -> R<Self> {
        if std::env::consts::OS != "linux" {
            return Err("linux_only".into());
        }
        canonical_dir(directory)?;
        let bytes = read(&directory.join("manifest.json"), MAX_MANIFEST)?;
        let m: FrozenManifest = serde_json::from_slice(&bytes).map_err(|_| "manifest_json")?;
        validate_spec(&m.spec)?;
        let b: RunBinding = json(&directory.join("instance.json"), 8192)?;
        if b.schema_version != 1
            || !id(&b.remote_run_id)
            || !id(&b.job_id)
            || !id(&b.plan_id)
            || !hex(&b.instance_nonce)
            || sha(&bytes) != b.manifest_hash
            || m.target_hash != b.target_hash
            || m.runner_hash != b.runner_hash
            || m.spec.release_id != b.release_id
            || sha(&read(&directory.join("runner"), MAX_PAYLOAD)?) != b.runner_hash
        {
            return Err("manifest_binding_mismatch".into());
        }
        let root = canonical_dir(Path::new(&m.spec.remote_root))?;
        if directory != root.join(".nestcraft-deploy/runs").join(&b.remote_run_id) {
            return Err("run_path_mismatch".into());
        }
        // A crashed runner is never relaunched to continue an uncertain install.
        new_file(
            &directory.join("executor.claim"),
            std::process::id().to_string().as_bytes(),
            0o600,
        )?;
        let runner = process(std::process::id())?;
        let empty = StageResult::new("not-started", "not_started");
        let receipt = RemoteReceipt {
            schema_version: 1,
            binding: b.clone(),
            revision: 0,
            sequence: 0,
            state: "starting".into(),
            phase: "dispatch".into(),
            step_id: None,
            occurred_at_ms: now(),
            runner,
            child: None,
            service: None,
            child_exit_confirmed: true,
            cancel_ack: None,
            lock_released: false,
            install_result: empty.clone(),
            service_result: empty.clone(),
            health_result: empty.clone(),
            compensation_result: empty,
            changes: vec![],
            residual_changes: vec![],
            reason_code: None,
            lock_error: None,
            stdout_bytes: 0,
            stderr_bytes: 0,
            output_truncated: false,
            log_sequence: 0,
            health_attempts: 0,
            health_observations: vec![],
            health_check_results: BTreeMap::new(),
        };
        mkdir(&directory.join("logs"))?;
        let budget = m.spec.execution_budget_ms;
        let mut r = Self {
            directory: directory.into(),
            release: root.join("releases").join(&m.spec.release_id),
            root,
            manifest: m,
            binding: b,
            receipt,
            ring: Arc::new(Mutex::new(Ring {
                dir: directory.join("logs"),
                sequence: 0,
                stdout: 0,
                stderr: 0,
                truncated: false,
            })),
            deadline: Instant::now() + Duration::from_millis(budget),
            lock_owned: false,
            activated: false,
            previous: None,
            recovery_deadline: None,
        };
        r.emit("starting", "dispatch", None)?;
        Ok(r)
    }
    fn emit(&mut self, state: &str, phase: &str, reason: Option<&str>) -> R<()> {
        self.receipt.revision += 1;
        self.receipt.sequence = self.receipt.revision;
        self.receipt.state = state.into();
        self.receipt.phase = phase.into();
        self.receipt.reason_code = reason.map(str::to_string);
        self.receipt.occurred_at_ms = now();
        {
            let ring = self.ring.lock().map_err(|_| "ring_poisoned")?;
            self.receipt.stdout_bytes = ring.stdout;
            self.receipt.stderr_bytes = ring.stderr;
            self.receipt.output_truncated = ring.truncated;
            self.receipt.log_sequence = ring.sequence;
        }
        let bytes = canonical(&self.receipt)?;
        if bytes.len() > MAX_RECEIPT {
            return Err("receipt_size".into());
        }
        atomic(&self.directory.join("receipt.json"), &bytes)
    }
    fn cancel(&mut self) -> R<bool> {
        let path = self.directory.join("cancel.json");
        if !path.exists() {
            return Ok(false);
        }
        let q: CancelRequest = json(&path, 16384)?;
        if q.schema_version != 1
            || q.binding != self.binding
            || !hex(&q.nonce)
            || q.request_revision == 0
        {
            return Err("cancel_identity".into());
        }
        if self
            .receipt
            .cancel_ack
            .as_ref()
            .is_some_and(|n| n != &q.nonce)
        {
            return Err("cancel_nonce_changed".into());
        }
        self.receipt.cancel_ack = Some(q.nonce);
        Ok(true)
    }
    fn acquire(&mut self) -> R<()> {
        self.emit("waiting-lock", "lock", None)?;
        let path = self.root.join(".nestcraft-deploy/root.lock");
        loop {
            match mkdir(&path) {
                Ok(()) => {
                    self.lock_owned = true;
                    new_file(
                        &path.join("owner.json"),
                        &canonical(&(self.binding.clone(), self.receipt.runner.clone()))?,
                        0o600,
                    )?;
                    sync_dir(&path)?;
                    self.lock_owned = true;
                    return Ok(());
                }
                Err(_) if path.exists() => {
                    // Inspect the actual owner; neither age nor mtime confers permission to steal.
                    if let Ok((b, p)) =
                        json::<(RunBinding, ProcessIdentity)>(&path.join("owner.json"), 16384)
                    {
                        let _live = process(p.pid).map(|q| q == p).unwrap_or(false);
                        if b.remote_run_id == self.binding.remote_run_id {
                            return Err("same_run_lock_without_resumable_executor".into());
                        }
                    }
                    if self.cancel()? {
                        return Err("cancelled_before_lock".into());
                    }
                    if Instant::now() >= self.deadline {
                        return Err("lock_busy".into());
                    }
                    thread::sleep(Duration::from_millis(250));
                }
                Err(e) => return Err(e),
            }
        }
    }
    fn release_lock(&mut self) -> R<()> {
        if !self.lock_owned {
            self.receipt.lock_released = true; // this run never owned it; do not touch another owner
            return Ok(());
        }
        let path = self.root.join(".nestcraft-deploy/root.lock");
        let owner: (RunBinding, ProcessIdentity) = json(&path.join("owner.json"), 16384)?;
        if owner != (self.binding.clone(), self.receipt.runner.clone()) {
            return Err("lock_owner_changed".into());
        }
        fs::remove_file(path.join("owner.json")).map_err(|e| e.to_string())?;
        fs::remove_dir(&path).map_err(|e| e.to_string())?;
        sync_dir(path.parent().unwrap())?;
        self.lock_owned = false;
        self.receipt.lock_released = true;
        Ok(())
    }
    fn environment(
        &self,
        b: &RunBinding,
        instance: &Path,
        extra: &BTreeMap<String, String>,
    ) -> BTreeMap<String, String> {
        let mut env = BTreeMap::new();
        for k in [
            "PATH",
            "HOME",
            "USER",
            "LOGNAME",
            "LANG",
            "XDG_RUNTIME_DIR",
            "DBUS_SESSION_BUS_ADDRESS",
        ] {
            if let Ok(v) = std::env::var(k) {
                env.insert(k.into(), v);
            }
        }
        env.extend(extra.clone());
        env.insert(
            "NESTCRAFT_DEPLOYMENT_RUN_ID".into(),
            b.remote_run_id.clone(),
        );
        env.insert(
            "NESTCRAFT_DEPLOYMENT_MANIFEST_HASH".into(),
            b.manifest_hash.clone(),
        );
        env.insert(
            "NESTCRAFT_DEPLOYMENT_RELEASE_ID".into(),
            b.release_id.clone(),
        );
        env.insert(
            "NESTCRAFT_DEPLOYMENT_INSTANCE_NONCE".into(),
            b.instance_nonce.clone(),
        );
        env.insert(
            "NESTCRAFT_DEPLOYMENT_INSTANCE_FILE".into(),
            instance.display().to_string(),
        );
        env
    }
    fn execute(
        &mut self,
        label: &str,
        script: &str,
        cwd: &Path,
        extra: &BTreeMap<String, String>,
        timeout: u64,
        policy: &str,
        capture: bool,
        binding: &RunBinding,
        compensating: bool,
    ) -> R<Exit> {
        let timeout = if compensating {
            let end = self.recovery_deadline.ok_or("compensation_clock")?;
            let remaining = end.saturating_duration_since(Instant::now()).as_millis() as u64;
            if remaining == 0 {
                return Err("compensation_timeout".into());
            }
            timeout.min(remaining)
        } else {
            timeout
        };
        if !id(label) {
            return Err("script_id".into());
        }
        let path = self.directory.join(format!("script-{label}.sh"));
        new_file(&path, script.as_bytes(), 0o700)?;
        let instance = self
            .root
            .join(".nestcraft-deploy/runs")
            .join(&binding.remote_run_id)
            .join("instance.json");
        let mut cmd = Command::new("setsid");
        if self.manifest.spec.target_requirements.privilege == "sudo-noninteractive" {
            cmd.args(["sudo", "-n", "-E", "--", "sh"]);
        } else {
            cmd.arg("sh");
        }
        cmd.arg(&path)
            .current_dir(cwd)
            .env_clear()
            .envs(self.environment(binding, &instance, extra))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|_| "spawn_failed")?;
        let identity = match process(child.id()) {
            Ok(p) => p,
            Err(e) => {
                self.receipt.child_exit_confirmed = false;
                return Err(e);
            }
        };
        self.receipt.child = Some(identity.clone());
        self.receipt.child_exit_confirmed = false;
        let state = self.receipt.state.clone();
        let phase = self.receipt.phase.clone();
        self.emit(&state, &phase, None)?;
        let captured = Arc::new(Mutex::new(Vec::<u8>::new()));
        let errors = Arc::new(Mutex::new(Vec::<String>::new()));
        let mut threads = vec![];
        for (stream, pipe) in [
            (
                "stdout",
                Box::new(child.stdout.take().ok_or("stdout")?) as Box<dyn Read + Send>,
            ),
            (
                "stderr",
                Box::new(child.stderr.take().ok_or("stderr")?) as Box<dyn Read + Send>,
            ),
        ] {
            let ring = self.ring.clone();
            let captured = captured.clone();
            let errors = errors.clone();
            threads.push(thread::spawn(move || {
                let mut pipe = pipe;
                let mut chunk = [0; 2048];
                loop {
                    match pipe.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            if capture && stream == "stdout" {
                                let mut c = captured.lock().unwrap();
                                if c.len() + n <= 8193 {
                                    c.extend_from_slice(&chunk[..n])
                                } else {
                                    c.resize(8193, 0)
                                }
                            }
                            if let Err(e) = if capture && stream == "stdout" {
                                Ok(())
                            } else {
                                ring.lock().unwrap().append(stream, &chunk[..n])
                            } {
                                errors.lock().unwrap().push(e);
                                break;
                            }
                        }
                        Err(_) => {
                            errors.lock().unwrap().push("pipe_read".into());
                            break;
                        }
                    }
                }
            }));
        }
        let limit = Instant::now() + Duration::from_millis(timeout);
        let mut cancelled = false;
        let mut signalled = false;
        let mut signal_at = None;
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|_| "child_wait")? {
                break s;
            }
            if !compensating && self.cancel()? {
                cancelled = true;
            }
            let timeout =
                Instant::now() >= limit || (!compensating && Instant::now() >= self.deadline);
            if timeout || (cancelled && policy == "process-group") {
                if !signalled {
                    signal_group(&identity, binding, &instance, "-TERM")?;
                    signalled = true;
                    signal_at = Some(Instant::now());
                }
                let since = signal_at.ok_or("signal_clock")?.elapsed();
                if since >= Duration::from_secs(2) {
                    signal_group(&identity, binding, &instance, "-KILL")?;
                }
                if since >= Duration::from_secs(4) {
                    return Err("child_stop_unverified".into());
                }
            }
            thread::sleep(Duration::from_millis(25));
        };
        // Never join pipe threads while a grandchild might still hold the pipe.
        if group_alive(identity.pid)? {
            return Err("descendant_exit_unverified".into());
        }
        for t in threads {
            t.join().map_err(|_| "pipe_thread")?;
        }
        if !errors.lock().unwrap().is_empty() {
            return Err("output_persistence_failed".into());
        }
        self.receipt.child_exit_confirmed = true;
        self.receipt.child = None;
        let stdout = captured.lock().unwrap().clone();
        Ok(Exit {
            code: if signalled { None } else { status.code() },
            stopped: true,
            cancelled,
            stdout,
        })
    }
    fn preflight(&mut self) -> R<()> {
        self.emit("preflight", "preflight", None)?;
        let q = self.manifest.spec.target_requirements.clone();
        if !q.architectures.iter().any(|a| a == std::env::consts::ARCH) {
            return Err("architecture_blocked".into());
        }
        let mut tools = q.required_tools.clone();
        for x in ["sh", "setsid", "kill", "df", "uname"] {
            if !tools.iter().any(|t| t == x) {
                tools.push(x.into());
            }
        }
        if self
            .manifest
            .spec
            .health_checks
            .iter()
            .any(|h| h.kind == "loopback-http")
        {
            tools.push("curl".into());
        }
        if self.manifest.spec.service.kind != "custom" {
            tools.push("systemctl".into());
        }
        let mut script = String::from("set -eu\n");
        for t in tools {
            if !id(&t) {
                return Err("tool_name".into());
            }
            script.push_str(&format!("command -v '{t}' >/dev/null\n"));
        }
        script.push_str("test \"$(uname -s)\" = Linux\nsetsid sh -c 'test -r /proc/self/stat'\ndf -Pk . | tail -1\n");
        let cwd = self.directory.clone();
        let b = self.binding.clone();
        let e = self.execute(
            "runner-preflight",
            &script,
            &cwd,
            &BTreeMap::new(),
            10_000,
            "after-current-step",
            true,
            &b,
            false,
        )?;
        if e.code != Some(0) {
            return Err("environment_blocked".into());
        }
        let text = String::from_utf8(e.stdout).map_err(|_| "disk_probe")?;
        let free = text
            .lines()
            .last()
            .and_then(|s| s.split_whitespace().nth(3))
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or("disk_probe")?
            .checked_mul(1024)
            .ok_or("disk_probe")?;
        if free < q.minimum_free_bytes {
            return Err("disk_budget".into());
        }
        if self.manifest.spec.service.kind == "systemd-system" {
            let uid = fs::read_to_string("/proc/self/status").map_err(|_| "uid_probe")?;
            if !uid
                .lines()
                .any(|l| l.starts_with("Uid:") && l.split_whitespace().nth(2) == Some("0"))
            {
                return Err("system_unit_write_permission_blocked".into());
            }
        }
        self.capture_previous()?;
        Ok(())
    }
    fn stage(&mut self) -> R<()> {
        self.emit("staging", "staging", None)?;
        let releases = self.root.join("releases");
        if releases.exists() {
            canonical_dir(&releases)?;
        } else {
            mkdir(&releases)?;
        }
        mkdir(&self.release)?;
        let mut total = 0usize;
        for (i, a) in self.manifest.artifacts.iter().enumerate() {
            let bytes = read(
                &self.directory.join("payloads").join(format!("{i:03}")),
                MAX_PAYLOAD,
            )?;
            total += bytes.len();
            if total > MAX_PAYLOAD || bytes.len() as u64 != a.size_bytes || sha(&bytes) != a.sha256
            {
                return Err("artifact_hash".into());
            }
            let dest = self.release.join(&a.relative_path);
            let mut cursor = self.release.clone();
            let parts = a.relative_path.split('/').collect::<Vec<_>>();
            for p in &parts[..parts.len() - 1] {
                cursor.push(p);
                if cursor.exists() {
                    canonical_dir(&cursor)?;
                } else {
                    mkdir(&cursor)?;
                }
            }
            new_file(&dest, &bytes, if a.mode == "0700" { 0o700 } else { 0o600 })?;
        }
        new_file(
            &self.release.join(".nestcraft-instance.json"),
            &canonical(&self.binding)?,
            0o400,
        )?;
        sync_dir(&self.release)?;
        Ok(())
    }
    fn unit_path(&self) -> R<Option<PathBuf>> {
        Ok(match self.manifest.spec.service.kind.as_str() {
            "systemd-user" => Some(
                PathBuf::from(std::env::var("HOME").map_err(|_| "home_missing")?)
                    .join(".config/systemd/user")
                    .join(&self.manifest.spec.service.identity),
            ),
            "systemd-system" => Some(
                PathBuf::from("/etc/systemd/system").join(&self.manifest.spec.service.identity),
            ),
            _ => None,
        })
    }
    fn capture_previous(&mut self) -> R<()> {
        let current = self.root.join("current");
        let meta = match fs::symlink_metadata(&current) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        if !meta.file_type().is_symlink() {
            return Err("current_not_link".into());
        }
        let link = fs::read_link(&current).map_err(|e| e.to_string())?;
        let name = link.to_str().ok_or("current_encoding")?;
        if !name.starts_with("releases/") || !id(&name[9..]) {
            return Err("previous_release_scope".into());
        }
        let release = canonical_dir(&self.root.join(&link))?;
        let b: RunBinding = json(&release.join(".nestcraft-instance.json"), 8192)?;
        let run = self
            .root
            .join(".nestcraft-deploy/runs")
            .join(&b.remote_run_id);
        let bytes = read(&run.join("manifest.json"), MAX_MANIFEST)?;
        let m: FrozenManifest = serde_json::from_slice(&bytes).map_err(|_| "previous_manifest")?;
        if sha(&bytes) != b.manifest_hash
            || m.target_hash != self.binding.target_hash
            || m.spec.remote_root != self.manifest.spec.remote_root
            || m.spec.service.identity != self.manifest.spec.service.identity
            || m.spec.service.kind != self.manifest.spec.service.kind
        {
            return Err("previous_identity_mismatch".into());
        }
        let prior = validate_receipt(&read(&run.join("receipt.json"), MAX_RECEIPT)?, &b, None)?;
        if prior.state != "succeeded" {
            return Err("previous_not_verified".into());
        }
        // Verify the old service before mutating it. Never invent a rollback baseline.
        self.recovery_deadline = Some(self.deadline);
        let previous_health = self.health_for(&m, &b, &release, true);
        self.recovery_deadline = None;
        previous_health?;
        let unit = self.unit_path()?;
        let unit_bytes = unit.as_ref().map(|p| read(p, 32768)).transpose()?;
        let p = Previous {
            link: name.into(),
            binding: b,
            manifest: m,
            unit_path: unit.map(|p| p.display().to_string()),
            unit_bytes,
        };
        new_file(
            &self.directory.join("previous.json"),
            &canonical(&p)?,
            0o600,
        )?;
        self.previous = Some(p);
        Ok(())
    }
    fn observe(
        &mut self,
        m: &FrozenManifest,
        b: &RunBinding,
        release: &Path,
        recovery: bool,
    ) -> R<health::ProcessObservation> {
        let pid = if m.spec.service.kind == "custom" {
            let cwd = release.to_path_buf();
            let e = self.execute(
                &format!("status-{}", self.receipt.revision),
                &m.spec.service.status_script,
                &cwd,
                &BTreeMap::new(),
                10_000,
                "after-current-step",
                true,
                b,
                recovery,
            )?;
            if e.code != Some(0) {
                return Err("service_status_failed".into());
            }
            let identity: health::ServiceIdentity =
                serde_json::from_slice(&e.stdout).map_err(|_| "service_status_shape")?;
            identity.service_pid
        } else {
            let script = format!(
                "exec systemctl {} show --property=MainPID --value -- '{}'\n",
                if m.spec.service.kind == "systemd-user" {
                    "--user"
                } else {
                    ""
                },
                m.spec.service.identity
            );
            let e = self.execute(
                &format!("mainpid-{}", self.receipt.revision),
                &script,
                release,
                &BTreeMap::new(),
                10_000,
                "after-current-step",
                true,
                b,
                recovery,
            )?;
            if e.code != Some(0) {
                return Err("service_mainpid_failed".into());
            }
            String::from_utf8(e.stdout)
                .map_err(|_| "service_mainpid")?
                .trim()
                .parse::<u32>()
                .map_err(|_| "service_mainpid")?
        };
        let p = process(pid)?;
        let instance = self
            .root
            .join(".nestcraft-deploy/runs")
            .join(&b.remote_run_id)
            .join("instance.json");
        let owned = env_owned(pid, b, &instance)?;
        let cwd = fs::read_link(format!("/proc/{pid}/cwd")).map_err(|_| "service_cwd")?;
        let exe = fs::read_link(format!("/proc/{pid}/exe")).map_err(|_| "service_exe")?;
        if !owned || (!cwd.starts_with(release) && !exe.starts_with(release)) {
            return Err("service_instance_not_owned".into());
        }
        self.receipt.service = Some(p.clone());
        Ok(health::ProcessObservation {
            pid,
            start_ticks: p.start_ticks,
            boot_id: p.boot_id,
            instance_owned: true,
        })
    }
    fn activate(&mut self) -> R<()> {
        self.emit("activating", "activate", None)?;
        self.activated = true;
        if let Some(unit) = self.unit_path()? {
            let parent = unit.parent().ok_or("unit_parent")?;
            canonical_dir(parent)?;
            let instance = self.directory.join("instance.json");
            let runtime = self.environment(&self.binding, &instance, &BTreeMap::new());
            let quote = |s: &str| {
                s.replace('\\', "\\\\")
                    .replace('"', "\\\"")
                    .replace('%', "%%")
            };
            let mut text = self.manifest.spec.service.definition.clone();
            text.push_str("\n[Service]\n");
            for (k, v) in runtime
                .iter()
                .filter(|(k, _)| k.starts_with("NESTCRAFT_DEPLOYMENT_"))
            {
                text.push_str(&format!("Environment=\"{}={}\"\n", k, quote(v)));
            }
            atomic(&unit, text.as_bytes())?;
        }
        let temp = self
            .root
            .join(format!(".current-{}", self.binding.remote_run_id));
        #[cfg(unix)]
        symlink(format!("releases/{}", self.binding.release_id), &temp)
            .map_err(|e| e.to_string())?;
        fs::rename(temp, self.root.join("current")).map_err(|e| e.to_string())?;
        sync_dir(&self.root)?;
        let m = self.manifest.clone();
        let b = self.binding.clone();
        let cwd = self.release.clone();
        let e = self.execute(
            "service-start",
            &m.spec.service.start_script,
            &cwd,
            &BTreeMap::new(),
            30_000,
            "after-current-step",
            false,
            &b,
            false,
        )?;
        if e.code != Some(0) {
            return Err("service_start_failed".into());
        }
        let _ = self.observe(&m, &b, &cwd, false)?;
        self.receipt.service_result = StageResult::new("passed", "process_instance_verified");
        Ok(())
    }
    fn health_for(
        &mut self,
        m: &FrozenManifest,
        b: &RunBinding,
        release: &Path,
        recovery: bool,
    ) -> R<()> {
        let expected = health::ExpectedServiceIdentity {
            release_id: b.release_id.clone(),
            remote_run_id: b.remote_run_id.clone(),
            manifest_hash: b.manifest_hash.clone(),
            instance_nonce: b.instance_nonce.clone(),
        };
        for h in &m.spec.health_checks {
            let end = Instant::now() + Duration::from_millis(h.total_timeout_ms);
            let mut count = 0;
            let mut last: Option<health::ProcessObservation> = None;
            loop {
                if recovery
                    && self
                        .recovery_deadline
                        .is_some_and(|end| Instant::now() >= end)
                {
                    return Err("compensation_timeout".into());
                }
                if Instant::now() > end || (!recovery && Instant::now() > self.deadline) {
                    return Err("health_timeout".into());
                }
                if !recovery && self.cancel()? {
                    return Err("cancel_requested".into());
                }
                self.receipt.health_attempts += 1;
                let mut audit = HealthObservation {
                    check_id: h.check_id.clone(),
                    attempt: self.receipt.health_attempts,
                    expected: b.clone(),
                    before: None,
                    after: None,
                    instance_owned: false,
                    actual: None,
                    body_sha256: None,
                    http_status: None,
                    content_type: None,
                    script_exit: None,
                    code: "unknown".into(),
                    consecutive: 0,
                    recovery,
                };
                let result = (|| -> R<health::ProcessObservation> {
                    let before = self.observe(m, b, release, recovery)?;
                    audit.before = Some(ProcessIdentity {
                        pid: before.pid,
                        start_ticks: before.start_ticks.clone(),
                        boot_id: before.boot_id.clone(),
                    });
                    audit.instance_owned = before.instance_owned;
                    let body = if h.kind == "loopback-http" {
                        let header = self
                            .directory
                            .join(format!("headers-{}.txt", self.receipt.revision));
                        let script=format!("exec curl --noproxy '*' --proxy '' --proto '=http' --max-redirs 0 --max-time {} --silent --show-error --max-filesize 8192 --dump-header '{}' -- '{}'\n",(h.attempt_timeout_ms+999)/1000,header.display().to_string().replace('\'',"'\\''"),h.url.as_deref().ok_or("health_url")?);
                        let e = self.execute(
                            &format!("health-{}", self.receipt.revision),
                            &script,
                            release,
                            &BTreeMap::new(),
                            h.attempt_timeout_ms,
                            "after-current-step",
                            true,
                            b,
                            recovery,
                        )?;
                        if e.code != Some(0) {
                            return Err("health_transport_retry".into());
                        }
                        let headers = String::from_utf8(read(&header, 16384)?)
                            .map_err(|_| "health_headers")?;
                        let (status, ct) = parse_headers(&headers)?;
                        audit.http_status = Some(status);
                        audit.content_type = Some(ct);
                        e.stdout
                    } else {
                        let e = self.execute(
                            &format!("health-{}", self.receipt.revision),
                            h.script.as_deref().ok_or("health_script")?,
                            release,
                            &BTreeMap::new(),
                            h.attempt_timeout_ms,
                            "after-current-step",
                            true,
                            b,
                            recovery,
                        )?;
                        audit.script_exit = e.code;
                        if e.code != Some(0) {
                            return Err("health_transport_retry".into());
                        }
                        e.stdout
                    };
                    audit.body_sha256 = Some(sha(&body));
                    audit.actual = serde_json::from_slice(&body).ok();
                    let after = self.observe(m, b, release, recovery)?;
                    audit.after = Some(ProcessIdentity {
                        pid: after.pid,
                        start_ticks: after.start_ticks.clone(),
                        boot_id: after.boot_id.clone(),
                    });
                    audit.instance_owned &= after.instance_owned;
                    let envelope = if let Some(status) = audit.http_status {
                        health::HealthEnvelope::Http {
                            status,
                            expected_status: h.expected_status.ok_or("expected_status")?,
                            content_type: audit.content_type.as_deref().ok_or("content_type")?,
                            followed_redirect: false,
                            proxy_used: false,
                        }
                    } else {
                        health::HealthEnvelope::Script { exit_code: 0 }
                    };
                    if h.expected_body_sha256
                        .as_ref()
                        .is_some_and(|v| sha(&body) != *v)
                    {
                        return Err("health_body_hash".into());
                    }
                    match health::verify_health_identity(
                        &body, envelope, &expected, &before, &after,
                    ) {
                        Ok(actual) => audit.actual = Some(actual),
                        Err(health::HealthIdentityError::ProcessChanged) => {
                            return Err("health_process_changed_retry".into())
                        }
                        Err(e) => return Err(format!("health_identity_{e:?}")),
                    };
                    Ok(before)
                })();
                match &result {
                    Ok(before) => {
                        count = if last.as_ref() == Some(before) {
                            count + 1
                        } else {
                            1
                        };
                        last = Some(before.clone());
                        audit.code = "passed".into();
                        audit.consecutive = count;
                    }
                    Err(code) => {
                        count = 0;
                        last = None;
                        audit.code = code.clone();
                    }
                }
                if !recovery {
                    self.receipt
                        .health_check_results
                        .insert(h.check_id.clone(), audit.clone());
                }
                self.receipt.health_observations.push(audit);
                if self.receipt.health_observations.len() > 5 {
                    self.receipt.health_observations.remove(0);
                }
                let state = self.receipt.state.clone();
                let phase = self.receipt.phase.clone();
                self.emit(&state, &phase, None)?;
                match result {
                    Ok(_) => {
                        if count >= h.consecutive_successes {
                            break;
                        }
                    }
                    Err(code) if code.ends_with("_retry") => {}
                    Err(code) => return Err(code),
                }
                thread::sleep(Duration::from_millis(250));
            }
        }
        Ok(())
    }
    fn compensate(&mut self, cancelled: bool, reason: &str) -> R<String> {
        self.recovery_deadline =
            Some(Instant::now() + Duration::from_millis(self.manifest.spec.rollback.timeout_ms));
        self.emit(
            if cancelled {
                "cancelling"
            } else {
                "compensating"
            },
            "compensate",
            Some(reason),
        )?;
        if !self.receipt.child_exit_confirmed {
            return Err("child_exit_unverified_no_compensation".into());
        }
        let m = self.manifest.clone();
        let b = self.binding.clone();
        let cwd = if self.release.is_dir() {
            self.release.clone()
        } else {
            self.root.clone()
        };
        if self.activated {
            // Stop only a process independently observed as this run. A reused PID/old
            // listener is never killed merely because it occupies the service port.
            if self.observe(&m, &b, &self.release.clone(), true).is_ok() {
                let e = self.execute(
                    "service-stop",
                    &m.spec.service.stop_script,
                    &cwd,
                    &BTreeMap::new(),
                    30_000,
                    "after-current-step",
                    false,
                    &b,
                    true,
                )?;
                if e.code != Some(0) {
                    return Err("service_stop_failed".into());
                }
            } else if self.receipt.service.is_some() {
                return Err("service_stop_identity_unverified".into());
            }
            if let Some(p) = self.receipt.service.clone() {
                if process(p.pid).map(|q| q == p).unwrap_or(false) {
                    return Err("new_service_still_running".into());
                }
            }
            let current = self.root.join("current");
            let target = fs::read_link(&current).map_err(|_| "current_recovery_unverified")?;
            if target != PathBuf::from(format!("releases/{}", b.release_id)) {
                return Err("current_changed_no_recovery_write".into());
            }
            if let Some(prev) = &self.previous {
                let tmp = self.root.join(format!(".restore-{}", b.remote_run_id));
                #[cfg(unix)]
                symlink(&prev.link, &tmp).map_err(|e| e.to_string())?;
                fs::rename(tmp, &current).map_err(|e| e.to_string())?;
                if let (Some(path), Some(bytes)) = (&prev.unit_path, &prev.unit_bytes) {
                    atomic(Path::new(path), bytes)?;
                }
            } else {
                fs::remove_file(&current).map_err(|e| e.to_string())?;
                if let Some(unit) = self.unit_path()? {
                    fs::remove_file(unit).map_err(|e| e.to_string())?;
                }
            }
            sync_dir(&self.root)?;
        }
        let mut env = BTreeMap::new();
        if let Some(p) = &self.previous {
            env.insert(
                "NESTCRAFT_DEPLOYMENT_PREVIOUS_INSTANCE_FILE".into(),
                self.root
                    .join(".nestcraft-deploy/runs")
                    .join(&p.binding.remote_run_id)
                    .join("instance.json")
                    .display()
                    .to_string(),
            );
        }
        let mut compensated = true;
        if !m.spec.rollback.script.trim().is_empty() {
            let e = self.execute(
                "rollback",
                &m.spec.rollback.script,
                &cwd,
                &env,
                m.spec.rollback.timeout_ms,
                "after-current-step",
                false,
                &b,
                true,
            )?;
            compensated = e.code == Some(0);
        } else if !self.receipt.changes.is_empty() {
            compensated = false;
        }
        if !compensated {
            return Err("compensation_script_failed".into());
        }
        if self.activated {
            if let Some(p) = self.previous.take() {
                let old_release = self.root.join(&p.link);
                let result = self.health_for(&p.manifest, &p.binding, &old_release, true);
                self.previous = Some(p);
                result?;
            } else if self.root.join("current").exists() {
                return Err("previous_absence_not_restored".into());
            }
        }
        self.receipt.residual_changes = m.spec.rollback.residual_changes.clone();
        for s in &m.spec.steps {
            if s.reversibility == "irreversible"
                && self.receipt.changes.contains(&s.changes)
                && !self.receipt.residual_changes.contains(&s.changes)
            {
                self.receipt.residual_changes.push(s.changes.clone());
            }
        }
        self.receipt.compensation_result =
            StageResult::new("passed", "approved_compensation_completed");
        if self.activated {
            self.receipt.compensation_result.verified_release_id =
                self.previous.as_ref().map(|p| p.binding.release_id.clone());
        }
        Ok(if !self.receipt.residual_changes.is_empty() {
            "failed-partial"
        } else if cancelled {
            "cancelled"
        } else if self.previous.is_some() && self.activated {
            "failed-restored"
        } else {
            "failed"
        }
        .into())
    }
    fn run(&mut self) -> R<()> {
        let result = (|| -> R<()> {
            self.acquire()?;
            self.preflight()?;
            let steps = self.manifest.spec.steps.clone();
            let mut staged = false;
            for step in steps {
                if self.cancel()? {
                    return Err("cancel_requested".into());
                }
                if !staged && step.phase != "preflight" {
                    self.stage()?;
                    staged = true;
                }
                let state = match step.phase.as_str() {
                    "preflight" => "preflight",
                    "install" => "installing",
                    "configure" => "configuring",
                    _ => "activating",
                };
                self.receipt.step_id = Some(step.step_id.clone());
                self.emit(state, &step.phase, None)?;
                if step.phase != "preflight" && !self.receipt.changes.contains(&step.changes) {
                    self.receipt.changes.push(step.changes.clone());
                }
                let cwd = if step.cwd == "release" {
                    self.release.clone()
                } else {
                    self.root.clone()
                };
                let b = self.binding.clone();
                let e = self.execute(
                    &format!("step-{}", step.step_id),
                    &step.script,
                    &cwd,
                    &step.env,
                    step.timeout_ms,
                    &step.cancel_policy,
                    false,
                    &b,
                    false,
                )?;
                if !e.stopped {
                    return Err("child_exit_unverified".into());
                }
                if e.cancelled {
                    return Err("cancel_requested".into());
                }
                if !e
                    .code
                    .is_some_and(|c| step.expected_exit_codes.contains(&c))
                {
                    self.receipt.install_result =
                        StageResult::new("failed", "step_nonzero_or_timeout");
                    self.receipt.install_result.exit_code = e.code;
                    self.receipt.install_result.step_id = Some(step.step_id);
                    return Err("step_failed".into());
                }
            }
            self.receipt.install_result = StageResult::new("passed", "all_install_steps_passed");
            self.activate()?;
            self.emit("checking", "health", None)?;
            let m = self.manifest.clone();
            let b = self.binding.clone();
            let release = self.release.clone();
            self.health_for(&m, &b, &release, false)?;
            self.receipt.health_result =
                StageResult::new("passed", "service_identity_and_health_verified");
            self.receipt.health_result.verified_release_id = Some(self.binding.release_id.clone());
            Ok(())
        })();
        let primary_failure = result.as_ref().err().cloned();
        let state = match result {
            Ok(()) => "succeeded".to_string(),
            Err(reason) => {
                if self.receipt.phase == "health" {
                    self.receipt.health_result = StageResult::new("failed", &reason);
                } else if self.receipt.phase == "activate" {
                    self.receipt.service_result = StageResult::new("failed", &reason);
                } else if self.receipt.install_result.state == "not-started" {
                    self.receipt.install_result = StageResult::new("failed", &reason);
                }
                let cancelled = self.receipt.cancel_ack.is_some();
                if !self.receipt.child_exit_confirmed
                    || [
                        "process_unverified",
                        "boot_unverified",
                        "service_cwd",
                        "service_exe",
                        "proc_unreadable",
                        "service_mainpid_failed",
                    ]
                    .iter()
                    .any(|c| reason.contains(c))
                {
                    "unknown".into()
                } else if self.activated || !self.receipt.changes.is_empty() {
                    match self.compensate(cancelled, &reason) {
                        Ok(s) => s,
                        Err(_) => {
                            self.receipt.compensation_result =
                                StageResult::new("failed", "compensation_not_verified");
                            self.receipt.residual_changes = self.receipt.changes.clone();
                            "recovery-failed".into()
                        }
                    }
                } else {
                    self.receipt.compensation_result =
                        StageResult::new("passed", "no_business_changes");
                    if cancelled {
                        "cancelled".into()
                    } else if reason == "lock_busy" {
                        "unknown".into()
                    } else {
                        "failed".into()
                    }
                }
            }
        };
        // An uncertain child keeps the owner lock; a later observer may query it,
        // but neither this process nor another run can infer safe takeover.
        let lock_error = if self.receipt.child_exit_confirmed && state != "unknown" {
            self.release_lock().err()
        } else {
            Some("child_unconfirmed_lock_retained".into())
        };
        let state = if lock_error.is_some() {
            "unknown"
        } else {
            &state
        };
        self.receipt.lock_error = lock_error.clone();
        self.emit(
            state,
            "terminal",
            primary_failure.as_deref().or(lock_error.as_deref()),
        )
    }
}
fn parse_headers(text: &str) -> R<(u16, String)> {
    // curl is not allowed to follow redirects, use proxies, or accept multiple
    // response blocks. Reject ambiguous/duplicate content-type instead of guessing.
    if text.len() > 16384 {
        return Err("health_headers_size".into());
    }
    let lines = text.lines().collect::<Vec<_>>();
    let first = lines.first().ok_or("health_headers")?;
    if !first.starts_with("HTTP/") {
        return Err("health_headers".into());
    }
    let status = first
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or("health_status")?;
    let types = lines
        .iter()
        .skip(1)
        .filter_map(|s| s.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("content-type"))
        .map(|(_, v)| v.trim().to_string())
        .collect::<Vec<_>>();
    if types.len() != 1
        || lines
            .iter()
            .skip(1)
            .any(|s| s.starts_with("HTTP/") || s.starts_with(' ') || s.starts_with('\t'))
    {
        return Err("health_headers_ambiguous".into());
    }
    Ok((status, types[0].clone()))
}
fn entry() -> R<()> {
    let args = std::env::args().collect::<Vec<_>>();
    if args.len() < 3 {
        return Err("usage: runner run|query|cancel absolute-run-dir [request-file]".into());
    }
    let directory = Path::new(&args[2]);
    canonical_dir(directory)?;
    match args[1].as_str() {
        "run" => Running::load(directory)?.run(),
        "query" => {
            let b: RunBinding = json(&directory.join("instance.json"), 8192)?;
            let bytes = read(&directory.join("receipt.json"), MAX_RECEIPT)?;
            validate_receipt(&bytes, &b, None)?;
            std::io::stdout()
                .write_all(&bytes)
                .map_err(|e| e.to_string())
        }
        "cancel" => {
            let q: CancelRequest = json(Path::new(args.get(3).ok_or("request_file")?), 16384)?;
            let b: RunBinding = json(&directory.join("instance.json"), 8192)?;
            if q.binding != b || !hex(&q.nonce) {
                return Err("cancel_identity".into());
            }
            new_file(&directory.join("cancel.json"), &canonical(&q)?, 0o600)
        }
        _ => Err("unknown_command".into()),
    }
}
fn main() {
    if let Err(code) = entry() {
        eprintln!("deployment runner: {code}");
        std::process::exit(1);
    }
}

#[cfg(test)]
#[path = "../../src-tauri/src/commands/server_deployment_release_file.rs"]
mod release_file;
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn host_release_metadata_rejects_real_linux_file_symlink() {
        let root = std::env::temp_dir().join(format!("nc-release-link-{}", now()));
        fs::create_dir(&root).unwrap();
        let target = root.join("runner");
        fs::write(&target, b"ELF test fixture").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o700)).unwrap();
        let link = root.join("link");
        symlink(&target, &link).unwrap();
        assert_eq!(release_file::check_metadata(&link, MAX_PAYLOAD as u64), Err("runner_release_invalid"));
        assert_eq!(release_file::check_metadata(&target, MAX_PAYLOAD as u64), Ok(16));
    }
    #[test]
    fn host_release_metadata_rejects_missing_execute_bit_and_budget() {
        let root = std::env::temp_dir().join(format!("nc-release-mode-{}", now()));
        fs::create_dir(&root).unwrap();
        let target = root.join("runner");
        fs::write(&target, b"ELF test fixture").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(release_file::check_metadata(&target, MAX_PAYLOAD as u64), Err("runner_release_not_executable"));
        fs::set_permissions(&target, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(release_file::check_metadata(&target, 1), Err("runner_release_invalid"));
    }
    #[test]
    fn no_200_or_duplicate_header_shortcut() {
        assert!(parse_headers("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n").is_ok());
        for h in ["HTTP/1.1 200 OK\r\n\r\n","HTTP/1.1 200 OK\r\nContent-Type: application/json\r\ncontent-type: text/plain\r\n\r\n","HTTP/1.1 301 Found\r\nLocation: /new\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n"]{assert!(parse_headers(h).is_err());}
    }
    #[test]
    fn atomic_write_never_truncates_existing_receipt_on_failed_new_file() {
        let p = std::env::temp_dir().join(format!("nc-atomic-{}", now()));
        fs::create_dir(&p).unwrap();
        let f = p.join("receipt.json");
        new_file(&f, b"old", 0o600).unwrap();
        let temp = f.with_extension(format!("tmp-{}", std::process::id()));
        new_file(&temp, b"incomplete", 0o600).unwrap();
        assert!(atomic(&f, b"new").is_err());
        assert_eq!(fs::read(&f).unwrap(), b"old");
        fs::remove_file(temp).unwrap();
        fs::remove_file(f).unwrap();
        fs::remove_dir(p).unwrap();
    }
}
