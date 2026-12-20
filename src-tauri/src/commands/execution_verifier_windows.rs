//! Windows-only process boundary. Every launcher is suspended before Job attach.
use super::*;
#[cfg(windows)]
use std::{
    ffi::c_void,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, RawHandle},
        process::CommandExt,
    },
};
#[cfg(windows)]
type Handle = *mut c_void;
#[cfg(windows)]
fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}
#[cfg(windows)]
pub(super) fn system_root() -> Result<PathBuf, String> {
    let mut buf = [0u16; 32768];
    let n = unsafe { GetWindowsDirectoryW(buf.as_mut_ptr(), buf.len() as u32) };
    if n == 0 || n as usize >= buf.len() {
        return Err("VERIFIER_SYSTEM_ROOT_UNAVAILABLE".into());
    }
    ordinary_absolute(Path::new(&std::ffi::OsString::from_wide(
        &buf[..n as usize],
    )))
}
#[cfg(not(windows))]
pub(super) fn system_root() -> Result<PathBuf, String> {
    Err("VERIFIER_REQUIRES_WINDOWS_MXC".into())
}
pub(super) fn ordinary_absolute(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("VERIFIER_ABSOLUTE_PATH_REQUIRED".into());
    }
    let mut prefix = PathBuf::new();
    for part in path.components() {
        prefix.push(part);
        if matches!(part, Component::Prefix(_) | Component::RootDir) {
            continue;
        }
        if let Component::Normal(name) = part {
            super::super::parts(name.to_str().ok_or("VERIFIER_NON_UNICODE_PATH")?)?;
        }
        if !matches!(part, Component::Normal(_)) {
            return Err("VERIFIER_PATH_TRAVERSAL".into());
        }
        let meta = fs::symlink_metadata(&prefix).map_err(|e| e.to_string())?;
        if !ordinary(&meta) {
            return Err("VERIFIER_PATH_LINK_OR_REPARSE".into());
        }
    }
    let canonical = fs::canonicalize(path).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        let text = canonical.to_string_lossy();
        if text.starts_with("\\\\?\\UNC\\") {
            return Err("VERIFIER_UNC_ROOT_NOT_SUPPORTED".into());
        }
        return Ok(PathBuf::from(text.strip_prefix("\\\\?\\").unwrap_or(&text)));
    }
    #[cfg(not(windows))]
    {
        Ok(canonical)
    }
}
#[cfg(windows)]
pub(super) fn valid_openai_signature(path: &Path) -> Result<(), String> {
    let path = wide(path);
    let mut file = TrustFile {
        size: std::mem::size_of::<TrustFile>() as u32,
        path: path.as_ptr(),
        file: std::ptr::null_mut(),
        known_subject: std::ptr::null(),
    };
    let mut data = TrustData {
        size: std::mem::size_of::<TrustData>() as u32,
        policy_callback: std::ptr::null_mut(),
        sip: std::ptr::null_mut(),
        ui_choice: 2,
        revocation: 0,
        union_choice: 1,
        file: &mut file,
        state_action: 1,
        state: std::ptr::null_mut(),
        url: std::ptr::null(),
        flags: 0x1000,
        ui_context: 0,
        signature: std::ptr::null_mut(),
    };
    let action = Guid {
        a: 0x00aac56b,
        b: 0xcd44,
        c: 0x11d0,
        d: [0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0x95, 0xee],
    };
    let status = unsafe { WinVerifyTrust(-1isize as Handle, &action, &mut data) };
    data.state_action = 2;
    unsafe { WinVerifyTrust(-1isize as Handle, &action, &mut data) };
    if status != 0 {
        return Err(format!("VERIFIER_HELPER_AUTHENTICODE_INVALID:{status:x}"));
    }
    Ok(())
}
#[cfg(not(windows))]
pub(super) fn valid_openai_signature(_: &Path) -> Result<(), String> {
    Err("VERIFIER_REQUIRES_WINDOWS_MXC".into())
}
#[cfg(windows)]
#[repr(C)]
struct Guid {
    a: u32,
    b: u16,
    c: u16,
    d: [u8; 8],
}
#[cfg(windows)]
#[repr(C)]
struct TrustFile {
    size: u32,
    path: *const u16,
    file: Handle,
    known_subject: *const Guid,
}
#[cfg(windows)]
#[repr(C)]
struct TrustData {
    size: u32,
    policy_callback: Handle,
    sip: Handle,
    ui_choice: u32,
    revocation: u32,
    union_choice: u32,
    file: *mut TrustFile,
    state_action: u32,
    state: Handle,
    url: *const u16,
    flags: u32,
    ui_context: u32,
    signature: Handle,
}
#[cfg(windows)]
struct Owned(Handle);
#[cfg(windows)]
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
struct Job(Owned);
// Windows Job query/terminate are thread safe; scoped observers borrow its owned handle.
#[cfg(windows)]
unsafe impl Sync for Job {}
#[cfg(windows)]
impl Job {
    fn attach(child: &std::process::Child) -> Result<Self, String> {
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err("VERIFIER_JOB_CREATE_FAILED".into());
            }
            let job = Self(Owned(handle));
            let mut limits = JobLimits::default();
            limits.basic.flags = 0x2000;
            if SetInformationJobObject(
                handle,
                9,
                &limits as *const _ as *const _,
                std::mem::size_of::<JobLimits>() as u32,
            ) == 0
                || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
            {
                let _ = TerminateJobObject(handle, 1);
                return Err("VERIFIER_JOB_ATTACH_FAILED".into());
            }
            Ok(job)
        }
    }
    fn processes(&self) -> Result<Vec<usize>, String> {
        let mut buf = vec![0usize; 4098];
        unsafe {
            if QueryInformationJobObject(
                self.0 .0,
                3,
                buf.as_mut_ptr() as *mut _,
                (buf.len() * std::mem::size_of::<usize>()) as u32,
                std::ptr::null_mut(),
            ) == 0
            {
                return Err("VERIFIER_JOB_PROCESS_QUERY_FAILED".into());
            }
        }
        let header = unsafe { *(buf.as_ptr() as *const u64) };
        let assigned = (header as u32) as usize;
        let count = (header >> 32) as usize;
        if count > 4096 || assigned != count {
            return Err("VERIFIER_JOB_PROCESS_QUERY_INCOMPLETE".into());
        }
        Ok(buf[1..1 + count].to_vec())
    }
    fn stop(&self) -> Result<(), String> {
        unsafe {
            if TerminateJobObject(self.0 .0, 1) == 0 {
                return Err("VERIFIER_JOB_STOP_FAILED".into());
            }
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if self.processes()?.is_empty() {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err("VERIFIER_JOB_TREE_STOP_UNKNOWN".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}
#[cfg(windows)]
fn resume(handle: Handle) -> Result<(), String> {
    if unsafe { NtResumeProcess(handle) } < 0 {
        Err("VERIFIER_PROCESS_RESUME_FAILED".into())
    } else {
        Ok(())
    }
}
#[cfg(windows)]
fn workload(job: &Job, plan: &FrozenPlan) -> Result<Option<Owned>, String> {
    for pid in job.processes()? {
        let handle = unsafe { OpenProcess(0x1000 | 0x00100000 | 0x0800, 0, pid as u32) };
        if handle.is_null() {
            continue;
        }
        let handle = Owned(handle);
        let mut path = [0u16; 32768];
        let mut len = path.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle.0, 0, path.as_mut_ptr(), &mut len) } == 0 {
            continue;
        }
        use std::os::windows::ffi::OsStringExt;
        let path = PathBuf::from(std::ffi::OsString::from_wide(&path[..len as usize]));
        if ordinary_absolute(&path)? == PathBuf::from(&plan.program.path) {
            validate_identity(&plan.program)?;
            return Ok(Some(handle));
        }
    }
    Ok(None)
}

#[cfg(windows)]
fn managed_workload(job: &Job, plan: &ManagedExecutionPlan) -> Result<Option<Owned>, String> {
    for pid in job.processes()? {
        let handle = unsafe { OpenProcess(0x1000 | 0x00100000 | 0x0800, 0, pid as u32) };
        if handle.is_null() {
            continue;
        }
        let handle = Owned(handle);
        let mut path = [0u16; 32768];
        let mut len = path.len() as u32;
        if unsafe { QueryFullProcessImageNameW(handle.0, 0, path.as_mut_ptr(), &mut len) } == 0 {
            continue;
        }
        use std::os::windows::ffi::OsStringExt;
        let path = PathBuf::from(std::ffi::OsString::from_wide(&path[..len as usize]));
        if ordinary_absolute(&path)? == PathBuf::from(&plan.program.path) {
            validate_identity(&plan.program)?;
            return Ok(Some(handle));
        }
    }
    Ok(None)
}
#[cfg(windows)]
fn drain<T: Read + AsRawHandle>(
    pipe: &mut T,
    out: &mut Vec<u8>,
    eof: &mut bool,
    budget: usize,
) -> Result<(), String> {
    if *eof {
        return Ok(());
    }
    loop {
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
            let e = std::io::Error::last_os_error();
            if matches!(e.raw_os_error(), Some(109) | Some(232)) {
                *eof = true;
                return Ok(());
            }
            return Err(format!("VERIFIER_PIPE_QUERY_FAILED:{e}"));
        }
        if available == 0 {
            return Ok(());
        }
        let mut buf = [0u8; 65536];
        let len = buf.len().min(available as usize);
        let n = pipe
            .read(&mut buf[..len])
            .map_err(|e| format!("VERIFIER_PIPE_READ_FAILED:{e}"))?;
        if n == 0 {
            *eof = true;
            return Ok(());
        }
        if out.len() + n > budget {
            return Err("VERIFIER_OUTPUT_BUDGET_EXCEEDED".into());
        }
        out.extend_from_slice(&buf[..n]);
    }
}
#[cfg(windows)]
pub(super) fn execute(
    plan: &FrozenPlan,
    monitor: &(dyn Fn() -> Result<(), String> + Sync),
    fast_monitor: &(dyn Fn() -> Result<(), String> + Sync),
    cancel: &AtomicBool,
) -> Result<CommandCapture, String> {
    // Deny mutation/deletion of frozen ordinary files while the helper and its
    // workload run. Directories allow child writes but cannot be renamed away.
    // These handles also close the replacement window between identity checks
    // and CreateProcess; they remain owned until supervision and drains finish.
    let _input_locks = lock_inputs(&plan.watched_inputs)?;
    monitor()?;
    validate_identity(&plan.installation.helper)?;
    validate_identity(&plan.installation.runner)?;
    validate_identity(&plan.program)?;
    let root = Path::new(&plan.session_root);
    let cwd = checked_directory(&root.join("workspace"), &plan.spec.cwd_relative)?;
    let mut command = Command::new(&plan.installation.helper.path);
    command
        .env_clear()
        .envs(&plan.environment)
        .args([
            "-c",
            "windows.sandbox=\"mxc\"",
            "sandbox",
            "--permission-profile",
            PROFILE,
            "--cd",
        ])
        .arg(&cwd)
        .arg("--")
        .arg(&plan.installation.runner.path)
        .arg("--nestcraft-frozen-workload-v2")
        .arg(&plan.program.path)
        .arg(root.join("scratch"))
        .arg(root.join("profile"))
        .args(&plan.spec.args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x4 | 0x08000000);
    let mut child = command
        .spawn()
        .map_err(|e| format!("VERIFIER_HELPER_CREATE_FAILED:{e}"))?;
    let job = match Job::attach(&child) {
        Ok(job) => job,
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
    };
    let done = AtomicBool::new(false);
    let watchdog_reason = std::sync::Mutex::new(None::<String>);
    let supervision_started = Instant::now();
    let supervision_started_at = crate::models::now_ms();
    let stop_observation = std::sync::Mutex::new(None::<(i64, u64)>);
    let observe_stopped = || {
        if let Ok(mut value) = stop_observation.lock() {
            if value.is_none() {
                *value = Some((
                    crate::models::now_ms(),
                    supervision_started.elapsed().as_millis() as u64,
                ));
            }
        }
    };
    let watchdog_deadline = supervision_started + Duration::from_millis(plan.spec.timeout_ms);
    std::thread::scope(|scope| {
        struct Completion<'a>(&'a AtomicBool);
        impl Drop for Completion<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Release);
            }
        }
        let _completion = Completion(&done);
        scope.spawn(|| {
            while !done.load(Ordering::Acquire) {
                let reason = if cancel.load(Ordering::Acquire) {
                    Some("VERIFIER_CANCELLED")
                } else if Instant::now() >= watchdog_deadline {
                    Some("VERIFIER_TIMEOUT")
                } else {
                    None
                };
                if let Some(reason) = reason {
                    if let Ok(mut value) = watchdog_reason.lock() {
                        *value = Some(reason.into());
                    }
                    let stop = job.stop();
                    match stop {
                        Ok(()) => observe_stopped(),
                        Err(error) => {
                            if let Ok(mut value) = watchdog_reason.lock() {
                                *value = Some(error);
                            }
                        }
                    }
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        scope.spawn(|| {
            while !done.load(Ordering::Acquire) {
                if let Err(reason) = fast_monitor() {
                    if let Ok(mut value) = watchdog_reason.lock() {
                        if value.is_none() {
                            *value = Some(reason);
                        }
                    }
                    match job.stop() {
                        Ok(()) => observe_stopped(),
                        Err(error) => {
                            if let Ok(mut value) = watchdog_reason.lock() {
                                *value = Some(error);
                            }
                        }
                    }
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
        resume(child.as_raw_handle())?;
        let mut stdout = child.stdout.take().ok_or("VERIFIER_STDOUT_PIPE_MISSING")?;
        let mut stderr = child.stderr.take().ok_or("VERIFIER_STDERR_PIPE_MISSING")?;
        let mut out = vec![];
        let mut err = vec![];
        let mut out_eof = false;
        let mut err_eof = false;
        let mut actual: Option<Owned> = None;
        let mut workload_started_at = 0;
        let deadline = watchdog_deadline;
        let mut next_check = Instant::now();
        let mut timed_out = false;
        let mut stopped_reason = None;
        let mut launcher_exit = None;
        loop {
            if let Some(reason) = watchdog_reason
                .lock()
                .map_err(|_| "VERIFIER_WATCHDOG_LOCK")?
                .clone()
            {
                if reason == "VERIFIER_TIMEOUT" {
                    timed_out = true;
                } else {
                    stopped_reason = Some(reason);
                }
                break;
            }
            if let Err(error) = drain(&mut stdout, &mut out, &mut out_eof, MAX_LOG)
                .and_then(|_| drain(&mut stderr, &mut err, &mut err_eof, MAX_LOG))
            {
                stopped_reason = Some(error);
                break;
            }
            if actual.is_none() {
                if let Some(handle) = workload(&job, plan)? {
                    // Frozen input handles have denied writes/replacement since
                    // the full pre-launch check. Recheck live authority here;
                    // do not spend the workload's deadline rehashing the helper
                    // while the real child is still suspended.
                    fast_monitor()?;
                    validate_stamps(&plan.watched_inputs)?;
                    if let Some(reason) = watchdog_reason
                        .lock()
                        .map_err(|_| "VERIFIER_WATCHDOG_LOCK")?
                        .clone()
                    {
                        if reason == "VERIFIER_TIMEOUT" {
                            timed_out = true;
                        } else {
                            stopped_reason = Some(reason);
                        }
                        break;
                    }
                    resume(handle.0)?;
                    workload_started_at = crate::models::now_ms();
                    actual = Some(handle);
                }
            }
            if actual.is_some() && Instant::now() >= next_check {
                if let Err(error) = monitor() {
                    stopped_reason = Some(error);
                    break;
                }
                next_check = Instant::now() + Duration::from_millis(150);
            }
            if Instant::now() >= deadline {
                timed_out = true;
                break;
            }
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                launcher_exit = status.code();
                if job.processes()?.is_empty() {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        job.stop()?;
        observe_stopped();
        done.store(true, Ordering::Release);
        // A watchdog may have stopped the tree while the full monitor was
        // blocked. Reconcile its reason before treating the observed launcher
        // exit as an ordinary workload completion.
        if let Some(reason) = watchdog_reason
            .lock()
            .map_err(|_| "VERIFIER_WATCHDOG_LOCK")?
            .clone()
        {
            if reason == "VERIFIER_TIMEOUT" {
                timed_out = true;
            } else {
                stopped_reason = Some(reason);
            }
        }
        let _ = child.wait();
        let drain_deadline = Instant::now() + Duration::from_secs(3);
        while !out_eof || !err_eof {
            drain(&mut stdout, &mut out, &mut out_eof, MAX_LOG)?;
            drain(&mut stderr, &mut err, &mut err_eof, MAX_LOG)?;
            if Instant::now() >= drain_deadline {
                return Err("VERIFIER_OUTPUT_DRAIN_UNKNOWN".into());
            }
            if !out_eof || !err_eof {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        let (tree_stopped_at, tree_stop_elapsed_ms) = stop_observation
            .lock()
            .map_err(|_| "VERIFIER_STOP_OBSERVATION_LOCK")?
            .ok_or("VERIFIER_STOP_OBSERVATION_MISSING")?;
        if let Some(reason) = stopped_reason {
            return Err(format!(
                "{reason}:treeStoppedAt={};treeStopElapsedMs={}",
                tree_stopped_at, tree_stop_elapsed_ms
            ));
        }
        let Some(actual) = actual else {
            return Err(format!(
                "VERIFIER_WORKLOAD_NOT_STARTED:launcher={launcher_exit:?}:{}",
                String::from_utf8_lossy(&err)
            ));
        };
        let mut code = 0;
        unsafe {
            if GetExitCodeProcess(actual.0, &mut code) == 0 || code == 259 {
                return Err("VERIFIER_WORKLOAD_EXIT_UNKNOWN".into());
            }
        }
        if !timed_out && launcher_exit != Some(code as i32) {
            return Err("VERIFIER_LAUNCHER_WORKLOAD_EXIT_MISMATCH".into());
        }
        Ok(CommandCapture {
            exit_code: Some(code as i32),
            stdout: out,
            stderr: err,
            output_complete: out_eof && err_eof,
            tree_stopped: job.processes()?.is_empty(),
            timed_out,
            unknown_side_effects: false,
            supervision: Some(CommandSupervision {
                started_at: supervision_started_at,
                workload_started_at,
                tree_stopped_at,
                tree_stop_elapsed_ms,
            }),
        })
    })
}

#[cfg(windows)]
#[path = "execution_managed_windows.rs"]
mod managed;

#[cfg(windows)]
pub(super) fn execute_managed(
    plan: &ManagedExecutionPlan,
    monitor: &(dyn Fn() -> Result<(), String> + Sync),
    cancel: &(dyn Fn() -> bool + Sync),
) -> Result<ManagedExecutionResult, String> {
    managed::execute(plan, monitor, cancel)
}

#[cfg(windows)]
fn lock_inputs(watched: &[PathStamp]) -> Result<Vec<fs::File>, String> {
    use std::os::windows::fs::OpenOptionsExt;
    let mut files = Vec::with_capacity(watched.len());
    let mut seen = BTreeSet::new();
    for expected in watched {
        if !seen.insert(expected.path.as_str()) {
            continue;
        }
        let path = ordinary_absolute(Path::new(&expected.path))?;
        let file = fs::OpenOptions::new()
            .read(true)
            .share_mode(if expected.directory { 1 | 2 } else { 1 })
            .custom_flags(0x02000000 | 0x00200000) // backup semantics, open reparse point
            .open(&path)
            .map_err(|e| format!("VERIFIER_FROZEN_INPUT_LOCK_FAILED:{e}"))?;
        let metadata = file.metadata().map_err(|e| e.to_string())?;
        if !ordinary(&metadata) || metadata.is_dir() != expected.directory {
            return Err("VERIFIER_FROZEN_INPUT_LOCK_IDENTITY_CHANGED".into());
        }
        if stamp(&path)? != *expected {
            return Err("VERIFIER_SOURCE_OR_ARTIFACT_CHANGED".into());
        }
        files.push(file);
    }
    Ok(files)
}
#[cfg(not(windows))]
pub(super) fn execute(
    _: &FrozenPlan,
    _: &(dyn Fn() -> Result<(), String> + Sync),
    _: &(dyn Fn() -> Result<(), String> + Sync),
    _: &AtomicBool,
) -> Result<CommandCapture, String> {
    Err("VERIFIER_REQUIRES_WINDOWS_MXC".into())
}
#[cfg(not(windows))]
pub(super) fn execute_managed(
    _: &ManagedExecutionPlan,
    _: &(dyn Fn() -> Result<(), String> + Sync),
    _: &(dyn Fn() -> bool + Sync),
) -> Result<ManagedExecutionResult, String> {
    Err("VERIFIER_REQUIRES_WINDOWS_MXC".into())
}
#[cfg(windows)]
#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min: usize,
    max: usize,
    active: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[cfg(windows)]
#[repr(C)]
#[derive(Default)]
struct JobLimits {
    basic: BasicLimits,
    io: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process: usize,
    peak_job: usize,
}
#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetWindowsDirectoryW(buf: *mut u16, size: u32) -> u32;
    fn CreateJobObjectW(attr: *const c_void, name: *const u16) -> Handle;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn SetInformationJobObject(job: Handle, class: u32, info: *const c_void, len: u32) -> i32;
    fn QueryInformationJobObject(
        job: Handle,
        class: u32,
        info: *mut c_void,
        len: u32,
        returned: *mut u32,
    ) -> i32;
    fn TerminateJobObject(job: Handle, exit: u32) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn QueryFullProcessImageNameW(
        process: Handle,
        flags: u32,
        path: *mut u16,
        size: *mut u32,
    ) -> i32;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn PeekNamedPipe(
        pipe: RawHandle,
        buf: *mut c_void,
        size: u32,
        read: *mut u32,
        available: *mut u32,
        left: *mut u32,
    ) -> i32;
}
#[cfg(windows)]
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtResumeProcess(process: Handle) -> i32;
}
#[cfg(windows)]
#[link(name = "wintrust")]
unsafe extern "system" {
    fn WinVerifyTrust(window: Handle, action: *const Guid, data: *mut TrustData) -> i32;
}

#[cfg(windows)]
pub(super) fn file_sha256(path: &Path) -> Result<String, String> {
    let mut provider = 0usize;
    let mut digest = 0usize;
    unsafe {
        if CryptAcquireContextW(
            &mut provider,
            std::ptr::null(),
            std::ptr::null(),
            24,
            0xf0000000,
        ) == 0
        {
            return Err("VERIFIER_SHA_PROVIDER_FAILED".into());
        }
    }
    struct Crypto(usize, usize);
    impl Drop for Crypto {
        fn drop(&mut self) {
            unsafe {
                if self.1 != 0 {
                    CryptDestroyHash(self.1);
                }
                CryptReleaseContext(self.0, 0);
            }
        }
    }
    let mut crypto = Crypto(provider, 0);
    unsafe {
        if CryptCreateHash(provider, 0x800c, 0, 0, &mut digest) == 0 {
            return Err("VERIFIER_SHA_CREATE_FAILED".into());
        }
    }
    crypto.1 = digest;
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        unsafe {
            if CryptHashData(digest, buf.as_ptr(), n as u32, 0) == 0 {
                return Err("VERIFIER_SHA_UPDATE_FAILED".into());
            }
        }
    }
    let mut result = [0u8; 32];
    let mut len = 32;
    unsafe {
        if CryptGetHashParam(digest, 2, result.as_mut_ptr(), &mut len, 0) == 0 || len != 32 {
            return Err("VERIFIER_SHA_RESULT_FAILED".into());
        }
    }
    Ok(format!(
        "sha256:{}",
        result
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    ))
}
#[cfg(windows)]
#[link(name = "advapi32")]
unsafe extern "system" {
    fn CryptAcquireContextW(
        provider: *mut usize,
        container: *const u16,
        name: *const u16,
        type_: u32,
        flags: u32,
    ) -> i32;
    fn CryptCreateHash(
        provider: usize,
        algorithm: u32,
        key: usize,
        flags: u32,
        hash: *mut usize,
    ) -> i32;
    fn CryptHashData(hash: usize, data: *const u8, len: u32, flags: u32) -> i32;
    fn CryptGetHashParam(hash: usize, param: u32, data: *mut u8, len: *mut u32, flags: u32) -> i32;
    fn CryptDestroyHash(hash: usize) -> i32;
    fn CryptReleaseContext(provider: usize, flags: u32) -> i32;
}
