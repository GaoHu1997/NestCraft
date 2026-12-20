//! Node-only MXC supervision. After spawn every return retains structured state/capture.
use super::*;
use std::sync::Mutex;

fn drain_managed<T: Read + AsRawHandle>(
    pipe: &mut T,
    output: &mut Vec<u8>,
    eof: &mut bool,
    remaining: usize,
) -> Result<bool, String> {
    if *eof {
        return Ok(false);
    }
    let mut available = 0;
    let ok = unsafe {
        PeekNamedPipe(
            pipe.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut available,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        let error = std::io::Error::last_os_error();
        if matches!(error.raw_os_error(), Some(109) | Some(232)) {
            *eof = true;
            return Ok(false);
        }
        return Err(format!("VERIFIER_PIPE_QUERY_FAILED:{error}"));
    }
    if available == 0 {
        return Ok(false);
    }
    if remaining == 0 {
        return Ok(true);
    }
    let mut bytes = [0u8; 65536];
    let len = bytes.len().min(available as usize).min(remaining);
    let read = pipe
        .read(&mut bytes[..len])
        .map_err(|e| format!("VERIFIER_PIPE_READ_FAILED:{e}"))?;
    if read == 0 {
        *eof = true;
    } else {
        output.extend_from_slice(&bytes[..read]);
    }
    Ok(available as usize > remaining)
}

fn set_reason(
    shared: &Mutex<Option<(ManagedStopKind, String)>>,
    kind: ManagedStopKind,
    detail: String,
) {
    if let Ok(mut value) = shared.lock() {
        if value.is_none() {
            *value = Some((kind, detail));
        }
    }
}

pub(super) fn execute(
    plan: &ManagedExecutionPlan,
    monitor: &(dyn Fn() -> Result<(), String> + Sync),
    cancel: &(dyn Fn() -> bool + Sync),
) -> Result<ManagedExecutionResult, String> {
    // Immutable launch material cannot be overwritten/replaced between PIN and resume.
    let install = &plan.installation.installation;
    let mut paths = vec![
        PathBuf::from(&install.helper.path),
        PathBuf::from(&install.runner.path),
        PathBuf::from(&install.package.path),
        PathBuf::from(&plan.program.path),
        plan.profile.join("config.toml"),
        plan.cwd.clone(),
        plan.scratch.clone(),
        plan.profile.clone(),
    ];
    paths.extend(
        install
            .companions
            .iter()
            .map(|item| PathBuf::from(&item.path)),
    );
    let stamps = paths
        .iter()
        .map(|path| stamp(path))
        .collect::<Result<Vec<_>, _>>()?;
    let _locks = lock_inputs(&stamps)?;
    validate_identity(&install.helper)?;
    validate_identity(&install.runner)?;
    validate_identity(&install.package)?;
    for companion in &install.companions {
        validate_identity(companion)?;
    }
    validate_identity(&plan.program)?;
    if hash(&fs::read(plan.profile.join("config.toml")).map_err(|e| e.to_string())?)
        != plan.profile_hash
    {
        return Err("VERIFIER_MANAGED_PROFILE_CHANGED".into());
    }
    monitor()?;
    if cancel() || Instant::now() >= plan.deadline {
        return Err("VERIFIER_CANCELLED_OR_EXPIRED_BEFORE_LAUNCH".into());
    }
    let mut command = Command::new(&install.helper.path);
    command
        .env_clear()
        .envs(&plan.environment)
        .args([
            "-c",
            "windows.sandbox=\"mxc\"",
            "sandbox",
            "--permission-profile",
            "nestcraft-managed",
            "--cd",
        ])
        .arg(&plan.cwd)
        .arg("--")
        .arg(&install.runner.path)
        .arg("--nestcraft-managed-workload-v1")
        .arg(&plan.program.path)
        .arg(&plan.scratch)
        .arg(&plan.profile)
        .args(&plan.args)
        .current_dir(&plan.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x4 | 0x08000000);
    // CREATE failure proves no helper process was created.
    let mut child = command
        .spawn()
        .map_err(|e| format!("VERIFIER_HELPER_CREATE_FAILED:{e}"))?;
    let started = Instant::now();
    let started_at = crate::models::now_ms();
    let mut capture = CommandCapture {
        exit_code: None,
        stdout: Vec::new(),
        stderr: Vec::new(),
        output_complete: false,
        tree_stopped: false,
        timed_out: false,
        unknown_side_effects: false,
        supervision: None,
    };
    let job = match Job::attach(&child) {
        Ok(job) => job,
        Err(error) => {
            // Helper is still suspended: no workload can have run.
            let stopped = child.kill().is_ok() && child.wait().is_ok();
            capture.tree_stopped = stopped;
            capture.unknown_side_effects = !stopped;
            return Ok(ManagedExecutionResult {
                capture,
                phase: ManagedExecutionPhase::NotStarted,
                workload_resumed: false,
                error: Some(error),
                output_truncated: false,
                reason: ManagedStopKind::NotStarted,
            });
        }
    };
    let done = AtomicBool::new(false);
    let stop_reason = Mutex::new(None::<(ManagedStopKind, String)>);
    let mut actual: Option<Owned> = None;
    let mut workload_started_at = 0;
    let mut phase = ManagedExecutionPhase::LauncherStarted;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let mut out_eof = false;
    let mut err_eof = false;
    let mut truncated = false;
    let mut launcher_exit = None;
    let mut local_reason = None::<(ManagedStopKind, String)>;
    let execution: Result<(), String> = std::thread::scope(|scope| {
        struct Completion<'a>(&'a AtomicBool);
        impl Drop for Completion<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Release);
            }
        }
        let _completion = Completion(&done);
        // Cancellation/deadline remains independent of host DB/live checks.
        scope.spawn(|| {
            while !done.load(Ordering::Acquire) {
                let reason = if cancel() {
                    Some((ManagedStopKind::Cancelled, "VERIFIER_CANCELLED"))
                } else if Instant::now() >= plan.deadline {
                    Some((ManagedStopKind::TimedOut, "VERIFIER_TIMEOUT"))
                } else {
                    None
                };
                if let Some((kind, detail)) = reason {
                    set_reason(&stop_reason, kind, detail.into());
                    if let Err(error) = job.stop() {
                        set_reason(&stop_reason, ManagedStopKind::SupervisorFailed, error);
                    }
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        scope.spawn(|| {
            while !done.load(Ordering::Acquire) {
                if let Err(error) = monitor() {
                    set_reason(&stop_reason, ManagedStopKind::AuthorityChanged, error);
                    let _ = job.stop();
                    return;
                }
                for _ in 0..10 {
                    if done.load(Ordering::Acquire) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        });
        if stdout.is_none() || stderr.is_none() {
            return Err("VERIFIER_OUTPUT_PIPE_MISSING".into());
        }
        resume(child.as_raw_handle())?;
        loop {
            if stop_reason
                .lock()
                .map_err(|_| "VERIFIER_WATCHDOG_LOCK")?
                .is_some()
            {
                break;
            }
            let remaining = plan
                .max_output_bytes
                .saturating_sub(capture.stdout.len() + capture.stderr.len());
            truncated |= drain_managed(
                stdout.as_mut().unwrap(),
                &mut capture.stdout,
                &mut out_eof,
                remaining,
            )?;
            let remaining = plan
                .max_output_bytes
                .saturating_sub(capture.stdout.len() + capture.stderr.len());
            truncated |= drain_managed(
                stderr.as_mut().unwrap(),
                &mut capture.stderr,
                &mut err_eof,
                remaining,
            )?;
            if truncated {
                local_reason = Some((
                    ManagedStopKind::OutputBudget,
                    "VERIFIER_OUTPUT_BUDGET_EXCEEDED".into(),
                ));
                break;
            }
            if actual.is_none() {
                if let Some(handle) = managed_workload(&job, plan)? {
                    monitor()?;
                    if cancel()
                        || Instant::now() >= plan.deadline
                        || stop_reason
                            .lock()
                            .map_err(|_| "VERIFIER_WATCHDOG_LOCK")?
                            .is_some()
                    {
                        break;
                    }
                    // Publish handle before resume: a resume failure is not mistaken for a CREATE failure.
                    actual = Some(handle);
                    resume(actual.as_ref().unwrap().0)?;
                    workload_started_at = crate::models::now_ms();
                    phase = ManagedExecutionPhase::WorkloadResumed;
                }
            }
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                launcher_exit = status.code();
                if job.processes()?.is_empty() {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(())
    });
    if let Err(error) = execution {
        local_reason = Some((ManagedStopKind::SupervisorFailed, error));
    }
    if let Ok(value) = stop_reason.into_inner() {
        if value.is_some() {
            local_reason = value;
        }
    } else {
        local_reason = Some((
            ManagedStopKind::SupervisorFailed,
            "VERIFIER_WATCHDOG_LOCK".into(),
        ));
    }
    let workload_resumed = workload_started_at != 0;
    // Always settle the same tree, even after pipe/hash/monitor/resume errors.
    match job.stop() {
        Ok(()) => {
            capture.tree_stopped = true;
            phase = ManagedExecutionPhase::TreeStopped;
        }
        Err(error) => {
            local_reason = Some((ManagedStopKind::SupervisorFailed, error));
        }
    }
    if capture.tree_stopped {
        if let Err(error) = child.wait() {
            local_reason = Some((
                ManagedStopKind::SupervisorFailed,
                format!("VERIFIER_HELPER_WAIT_FAILED:{error}"),
            ));
        }
    } else {
        let _ = child.kill();
        let _ = child.try_wait();
    }
    let tree_stopped_at = crate::models::now_ms();
    let drain_until = Instant::now() + Duration::from_secs(3);
    while capture.tree_stopped
        && !truncated
        && (!out_eof || !err_eof)
        && stdout.is_some()
        && stderr.is_some()
    {
        let remaining = plan
            .max_output_bytes
            .saturating_sub(capture.stdout.len() + capture.stderr.len());
        match drain_managed(
            stdout.as_mut().unwrap(),
            &mut capture.stdout,
            &mut out_eof,
            remaining,
        ) {
            Ok(value) => truncated |= value,
            Err(error) => {
                local_reason = Some((ManagedStopKind::CaptureFailed, error));
                break;
            }
        }
        let remaining = plan
            .max_output_bytes
            .saturating_sub(capture.stdout.len() + capture.stderr.len());
        match drain_managed(
            stderr.as_mut().unwrap(),
            &mut capture.stderr,
            &mut err_eof,
            remaining,
        ) {
            Ok(value) => truncated |= value,
            Err(error) => {
                local_reason = Some((ManagedStopKind::CaptureFailed, error));
                break;
            }
        }
        if Instant::now() >= drain_until {
            local_reason = Some((
                ManagedStopKind::CaptureFailed,
                "VERIFIER_OUTPUT_DRAIN_UNKNOWN".into(),
            ));
            break;
        }
        if !out_eof || !err_eof {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    if truncated {
        local_reason = Some((
            ManagedStopKind::OutputBudget,
            "VERIFIER_OUTPUT_BUDGET_EXCEEDED".into(),
        ));
    }
    capture.output_complete = out_eof && err_eof && !truncated;
    if let Some(handle) = actual.as_ref() {
        let mut code = 0;
        if unsafe { GetExitCodeProcess(handle.0, &mut code) } != 0 && code != 259 {
            capture.exit_code = Some(code as i32);
        } else {
            local_reason = Some((
                ManagedStopKind::SupervisorFailed,
                "VERIFIER_WORKLOAD_EXIT_UNKNOWN".into(),
            ));
        }
    }
    if local_reason.is_none() {
        if !workload_resumed {
            local_reason = Some((
                ManagedStopKind::NotStarted,
                "VERIFIER_WORKLOAD_NOT_STARTED".into(),
            ));
        } else if launcher_exit != capture.exit_code {
            local_reason = Some((
                ManagedStopKind::SupervisorFailed,
                "VERIFIER_LAUNCHER_WORKLOAD_EXIT_MISMATCH".into(),
            ));
        } else if capture.tree_stopped && capture.output_complete {
            phase = ManagedExecutionPhase::Complete;
        }
    }
    let (reason, error) = match local_reason {
        Some((kind, detail)) => (kind, Some(detail)),
        None => (ManagedStopKind::Exited, None),
    };
    capture.timed_out = reason == ManagedStopKind::TimedOut;
    capture.unknown_side_effects = workload_resumed && (error.is_some() || !capture.tree_stopped);
    capture.supervision = Some(CommandSupervision {
        started_at,
        workload_started_at,
        tree_stopped_at,
        tree_stop_elapsed_ms: started.elapsed().as_millis() as u64,
    });
    Ok(ManagedExecutionResult {
        capture,
        phase,
        workload_resumed,
        error,
        output_truncated: truncated,
        reason,
    })
}
