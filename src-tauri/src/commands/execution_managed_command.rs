//! FEAT-020 shared host-owned process launcher for FEAT-031 node terminal/build calls.
//! This module deliberately does not create plans, approvals, sessions, or task states.
use super::verifier;
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf, sync::Arc, time::Instant};

const MAX_MANAGED_OUTPUT: usize = 32 * 1024 * 1024;
const MANAGED_MARKER: &str = "nestcraft-managed-root-v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ManagedCommandStatus {
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
    Blocked,
}

#[derive(Debug, Clone)]
pub(crate) struct ManagedCommandRequest {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub deadline: Instant,
    pub max_output_bytes: usize,
    pub shell: Option<ManagedShellRequest>,
}

#[derive(Debug, Clone)]
pub(crate) struct ManagedShellRequest {
    pub trusted_shell: PathBuf,
    pub input: String,
    pub input_sha256: String,
}

#[derive(Clone)]
pub(crate) struct ManagedNodeAuthority {
    pub live_check: Arc<dyn Fn() -> Result<(), String> + Send + Sync>,
    pub installation_current:
        Arc<dyn Fn(&verifier::VerifiedInstallHandle) -> Result<(), String> + Send + Sync>,
    pub cancel: Arc<dyn Fn() -> bool + Send + Sync>,
    pub installation: verifier::VerifiedInstallHandle,
    pub network: HostNetworkPolicy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostNetworkPolicy {
    Disabled,
    Allowed,
}

#[derive(Debug, Clone)]
pub(crate) struct ManagedCommandReceipt {
    pub status: ManagedCommandStatus,
    pub phase: verifier::ManagedExecutionPhase,
    pub exit_code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub output_complete: bool,
    pub output_truncated: bool,
    pub tree_stopped: bool,
    pub executed: bool,
    pub unknown_reason: Option<String>,
    pub cleanup_complete: bool,
    pub cleanup_error: Option<String>,
}

fn digest(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

fn blocked(reason: impl Into<String>) -> ManagedCommandReceipt {
    ManagedCommandReceipt {
        status: ManagedCommandStatus::Blocked,
        phase: verifier::ManagedExecutionPhase::Preflight,
        exit_code: None,
        stdout: Vec::new(),
        stderr: Vec::new(),
        output_complete: false,
        output_truncated: false,
        tree_stopped: true,
        executed: false,
        unknown_reason: Some(reason.into()),
        cleanup_complete: true,
        cleanup_error: None,
    }
}

fn validate_shell(shell: &ManagedShellRequest) -> Result<Vec<String>, String> {
    let actual = digest(shell.input.as_bytes());
    if actual != shell.input_sha256 {
        return Err("VERIFIER_SHELL_INPUT_HASH_MISMATCH".into());
    }
    verifier::validate_managed_shell(&shell.trusted_shell)?;
    Ok(vec![
        "-NoProfile".into(),
        "-NonInteractive".into(),
        "-Command".into(),
        shell.input.clone(),
    ])
}

fn create_session_root() -> Result<PathBuf, String> {
    let root = verifier::managed_temp_root()?.join(crate::models::new_id("nestcraft-managed"));
    for directory in ["scratch", "profile"] {
        fs::create_dir_all(root.join(directory)).map_err(|e| e.to_string())?;
    }
    fs::write(root.join(".nestcraft-managed-root"), MANAGED_MARKER).map_err(|e| e.to_string())?;
    Ok(root)
}

/// Host-only synchronous launcher. The caller supplies an already checked node authority;
/// this function never derives business authorization from the request.
pub(crate) fn run_managed_command(
    request: ManagedCommandRequest,
    authority: ManagedNodeAuthority,
) -> Result<ManagedCommandReceipt, String> {
    if !cfg!(windows) {
        return Ok(blocked("VERIFIER_REQUIRES_WINDOWS_MXC"));
    }
    if request.program.as_os_str().is_empty()
        || request.program.as_os_str().to_string_lossy().contains('\0')
        || request.args.len() > 256
        || request
            .args
            .iter()
            .any(|arg| arg.contains('\0') || arg.len() > 32768)
        || request.cwd.as_os_str().to_string_lossy().contains('\0')
    {
        return Ok(blocked("VERIFIER_MANAGED_COMMAND_INVALID"));
    }
    if request.deadline <= Instant::now() {
        return Ok(blocked("VERIFIER_DEADLINE_EXPIRED"));
    }
    let max_output_bytes = request.max_output_bytes.min(MAX_MANAGED_OUTPUT);
    if max_output_bytes == 0 {
        return Ok(blocked("VERIFIER_OUTPUT_BUDGET_INVALID"));
    }
    if let Err(error) = (authority.live_check)() {
        return Ok(blocked(format!("VERIFIER_AUTHORITY_BLOCKED:{error}")));
    }
    if let Err(error) = (authority.installation_current)(&authority.installation) {
        return Ok(blocked(format!(
            "VERIFIER_INSTALLATION_NOT_CURRENT:{error}"
        )));
    }
    if (authority.cancel)() {
        return Ok(blocked("VERIFIER_CANCELLED_BEFORE_START"));
    }
    if request.shell.is_none()
        && request
            .program
            .file_stem()
            .and_then(|v| v.to_str())
            .is_some_and(|name| {
                matches!(
                    name.to_ascii_lowercase().as_str(),
                    "powershell" | "pwsh" | "cmd"
                )
            })
    {
        return Ok(blocked("VERIFIER_SHELL_REQUIRES_HOST_FIXED_REQUEST"));
    }
    let cwd = match verifier::validate_managed_cwd(&request.cwd) {
        Ok(cwd) => cwd,
        Err(error) => return Ok(blocked(format!("VERIFIER_PREFLIGHT_CWD:{error}"))),
    };
    let program = if let Some(shell) = &request.shell {
        if let Err(error) = validate_shell(shell) {
            return Ok(blocked(format!("VERIFIER_PREFLIGHT_SHELL:{error}")));
        }
        shell.trusted_shell.clone()
    } else {
        request.program.clone()
    };
    let program = match verifier::validate_managed_program(&program) {
        Ok(program) => program,
        Err(error) => return Ok(blocked(format!("VERIFIER_PREFLIGHT_PROGRAM:{error}"))),
    };
    let args = if let Some(shell) = &request.shell {
        match validate_shell(shell) {
            Ok(args) => args,
            Err(error) => return Ok(blocked(format!("VERIFIER_PREFLIGHT_SHELL:{error}"))),
        }
    } else {
        request.args.clone()
    };
    let session_root = match create_session_root() {
        Ok(root) => root,
        Err(error) => return Ok(blocked(format!("VERIFIER_PREFLIGHT_SESSION:{error}"))),
    };
    let network = match authority.network {
        HostNetworkPolicy::Disabled => false,
        HostNetworkPolicy::Allowed => true,
    };
    let runner = authority.installation.runner_path();
    let profile_path = session_root.join("profile");
    let scratch_path = session_root.join("scratch");
    let profile = match verifier::managed_config(
        &cwd,
        &program,
        &runner,
        &scratch_path,
        &profile_path,
        network,
    ) {
        Ok(profile) => profile,
        Err(error) => {
            let _ = fs::remove_dir_all(&session_root);
            return Ok(blocked(format!("VERIFIER_PREFLIGHT_PROFILE:{error}")));
        }
    };
    if let Err(error) = fs::write(profile_path.join("config.toml"), &profile) {
        let _ = fs::remove_dir_all(&session_root);
        return Ok(blocked(format!("VERIFIER_PREFLIGHT_PROFILE_WRITE:{error}")));
    }
    let environment = match verifier::managed_environment(&session_root) {
        Ok(environment) => environment,
        Err(error) => {
            let _ = fs::remove_dir_all(&session_root);
            return Ok(blocked(format!("VERIFIER_PREFLIGHT_ENVIRONMENT:{error}")));
        }
    };
    let profile_hash = digest(profile.as_bytes());
    let installation = authority.installation.clone();
    let monitor = authority.live_check.clone();
    let installation_current = authority.installation_current.clone();
    let cancel = authority.cancel.clone();
    let execute = verifier::ManagedExecutionPlan {
        installation,
        program,
        args,
        cwd,
        scratch: scratch_path,
        profile: profile_path,
        profile_hash,
        environment,
        deadline: request.deadline,
        max_output_bytes,
        network,
    };
    let combined_monitor = || {
        (monitor)()?;
        (installation_current)(&execute.installation)
    };
    let result = match verifier::execute_managed(&execute, &combined_monitor, cancel.as_ref()) {
        Ok(result) => result,
        Err(error) => {
            let mut receipt = blocked(format!("VERIFIER_MANAGED_NOT_STARTED:{error}"));
            cleanup_receipt(&session_root, &mut receipt);
            return Ok(receipt);
        }
    };
    let mut receipt = receipt_from_result(result);
    cleanup_receipt(&session_root, &mut receipt);
    Ok(receipt)
}

fn cleanup_receipt(root: &std::path::Path, receipt: &mut ManagedCommandReceipt) {
    if let Err(error) = fs::remove_dir_all(root) {
        receipt.cleanup_complete = false;
        receipt.cleanup_error = Some(format!("VERIFIER_MANAGED_CLEANUP_FAILED:{error}"));
    }
}

fn receipt_from_result(result: verifier::ManagedExecutionResult) -> ManagedCommandReceipt {
    use verifier::ManagedStopKind;
    let capture = result.capture;
    let status = if !capture.tree_stopped {
        ManagedCommandStatus::Unknown
    } else if !result.workload_resumed && result.reason == ManagedStopKind::NotStarted {
        ManagedCommandStatus::Blocked
    } else if result.reason == ManagedStopKind::Cancelled {
        ManagedCommandStatus::Cancelled
    } else if result.error.is_some() || capture.timed_out || capture.unknown_side_effects {
        ManagedCommandStatus::Unknown
    } else if capture.exit_code == Some(0) && capture.output_complete {
        ManagedCommandStatus::Succeeded
    } else {
        ManagedCommandStatus::Failed
    };
    ManagedCommandReceipt {
        status,
        phase: result.phase,
        exit_code: capture.exit_code,
        stdout: capture.stdout,
        stderr: capture.stderr,
        output_complete: capture.output_complete,
        output_truncated: result.output_truncated,
        tree_stopped: capture.tree_stopped,
        executed: result.workload_resumed,
        unknown_reason: result.error,
        cleanup_complete: true,
        cleanup_error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(
        resumed: bool,
        stopped: bool,
        reason: verifier::ManagedStopKind,
    ) -> verifier::ManagedExecutionResult {
        verifier::ManagedExecutionResult {
            capture: super::super::CommandCapture {
                exit_code: Some(17),
                stdout: b"partial stdout".to_vec(),
                stderr: b"partial stderr".to_vec(),
                output_complete: false,
                tree_stopped: stopped,
                timed_out: false,
                unknown_side_effects: resumed,
                supervision: None,
            },
            phase: if stopped {
                verifier::ManagedExecutionPhase::TreeStopped
            } else {
                verifier::ManagedExecutionPhase::WorkloadResumed
            },
            workload_resumed: resumed,
            error: Some("arbitrary detail, not a status encoding".into()),
            output_truncated: true,
            reason,
        }
    }

    #[test]
    fn supervisor_failure_preserves_partial_capture_and_structured_state() {
        let receipt =
            receipt_from_result(result(true, true, verifier::ManagedStopKind::OutputBudget));
        assert_eq!(receipt.status, ManagedCommandStatus::Unknown);
        assert_eq!(receipt.exit_code, Some(17));
        assert_eq!(receipt.stdout, b"partial stdout");
        assert_eq!(receipt.stderr, b"partial stderr");
        assert!(receipt.executed && receipt.tree_stopped && receipt.output_truncated);
        assert!(!receipt.output_complete);
    }

    #[test]
    fn stopped_launcher_is_not_a_resumed_workload() {
        let receipt =
            receipt_from_result(result(false, true, verifier::ManagedStopKind::NotStarted));
        assert_eq!(receipt.status, ManagedCommandStatus::Blocked);
        assert!(!receipt.executed);
        assert!(receipt.tree_stopped);
        assert_eq!(receipt.stdout, b"partial stdout");
    }

    #[test]
    fn unconfirmed_stop_is_unknown_even_without_workload_resume() {
        let receipt = receipt_from_result(result(
            false,
            false,
            verifier::ManagedStopKind::SupervisorFailed,
        ));
        assert_eq!(receipt.status, ManagedCommandStatus::Unknown);
        assert!(!receipt.executed || receipt.tree_stopped);
    }

    #[test]
    fn cancellation_uses_structured_kind_not_error_text() {
        let receipt = receipt_from_result(result(true, true, verifier::ManagedStopKind::Cancelled));
        assert_eq!(receipt.status, ManagedCommandStatus::Cancelled);
        assert!(receipt.executed && receipt.tree_stopped);
    }

    #[test]
    fn shell_hash_is_required() {
        let shell = ManagedShellRequest {
            trusted_shell: PathBuf::from(
                r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            ),
            input: "Write-Output ok".into(),
            input_sha256: "sha256:bad".into(),
        };
        assert_eq!(
            validate_shell(&shell).unwrap_err(),
            "VERIFIER_SHELL_INPUT_HASH_MISMATCH"
        );
    }

    #[test]
    fn missing_windows_configuration_is_blocked_without_execution() {
        let receipt = blocked("VERIFIER_CONFIGURATION_UNAVAILABLE:INSTALLATION_NOT_CONFIGURED");
        assert_eq!(receipt.status, ManagedCommandStatus::Blocked);
        assert!(!receipt.executed);
        assert!(receipt.unknown_reason.unwrap().contains("NOT_CONFIGURED"));
    }
}
