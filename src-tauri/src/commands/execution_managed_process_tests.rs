//! Real MXC integration tests. They require the exact preinstalled trusted helper;
//! missing configuration is a test failure, never a simulated sandbox success.
use super::*;
use crate::commands::execution::delivery::managed_command::{
    run_managed_command, HostNetworkPolicy, ManagedCommandRequest, ManagedCommandStatus,
    ManagedNodeAuthority, ManagedShellRequest,
};

struct Fixture {
    root: PathBuf,
    db: PathBuf,
    handle: VerifiedInstallHandle,
    shell: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let helper = std::env::var_os("NESTCRAFT_VERIFIER_HELPER_ROOT")
            .expect("real MXC tests require NESTCRAFT_VERIFIER_HELPER_ROOT; missing is not pass");
        let root = windows::ordinary_absolute(&std::env::temp_dir())
            .unwrap()
            .join(crate::models::new_id("nestcraft-managed-test"));
        fs::create_dir_all(root.join("node")).unwrap();
        let db = root.join("isolated.sqlite");
        let conn = Connection::open(&db).unwrap();
        ensure_schema(&conn).unwrap();
        let id = register_installation(&conn, &TrustedMain::test(), Path::new(&helper)).unwrap();
        let handle = verified_installation_handle(&conn, &id).unwrap();
        let shell = windows::system_root()
            .unwrap()
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        validate_managed_shell(&shell).unwrap();
        Self {
            root,
            db,
            handle,
            shell,
        }
    }
    fn authority(&self, network: HostNetworkPolicy) -> ManagedNodeAuthority {
        let db = self.db.clone();
        ManagedNodeAuthority {
            live_check: Arc::new(|| Ok(())),
            installation_current: Arc::new(move |handle| {
                let conn = Connection::open(&db).map_err(|e| e.to_string())?;
                installation_is_current(&conn, handle)
            }),
            cancel: Arc::new(|| false),
            installation: self.handle.clone(),
            network,
        }
    }
    fn request(&self, input: &str, millis: u64, budget: usize) -> ManagedCommandRequest {
        ManagedCommandRequest {
            program: self.shell.clone(),
            args: Vec::new(),
            cwd: self.root.join("node"),
            deadline: Instant::now() + Duration::from_millis(millis),
            max_output_bytes: budget,
            shell: Some(ManagedShellRequest {
                trusted_shell: self.shell.clone(),
                input: input.into(),
                input_sha256: hash(input.as_bytes()),
            }),
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn real_mxc_managed_exit_streams_cwd_scratch_and_environment() {
    let f = Fixture::new();
    // This nonzero actual exit must survive helper/runner and no private user env is inherited.
    // A non-terminating PowerShell write error must not masquerade as scratch success.
    let input = "$ErrorActionPreference='Stop'; [IO.File]::WriteAllText((Join-Path (Get-Location) 'node.txt'),'node'); $scratch=Join-Path $env:TEMP 'scratch.txt'; [IO.File]::WriteAllText($scratch,'scratch'); if ([IO.File]::ReadAllText($scratch) -ne 'scratch') { exit 94 }; [Console]::Out.Write('SCRATCH-VERIFIED;ACTUAL-OUT'); [Console]::Error.Write('ACTUAL-ERR'); if ($env:NESTCRAFT_VERIFIER_PRIVATE_SENTINEL) { exit 93 }; exit 7";
    let receipt = run_managed_command(
        f.request(input, 20000, 65536),
        f.authority(HostNetworkPolicy::Disabled),
    )
    .unwrap();
    eprintln!("real MXC exit/scratch receipt: {receipt:?}");
    assert!(
        receipt.executed && receipt.tree_stopped && receipt.output_complete,
        "{receipt:?}"
    );
    assert_eq!(receipt.status, ManagedCommandStatus::Failed, "{receipt:?}");
    assert_eq!(receipt.exit_code, Some(7), "{receipt:?}");
    assert!(String::from_utf8_lossy(&receipt.stdout).contains("SCRATCH-VERIFIED;"));
    assert!(String::from_utf8_lossy(&receipt.stdout).contains("ACTUAL-OUT"));
    assert!(String::from_utf8_lossy(&receipt.stderr).contains("ACTUAL-ERR"));
    assert_eq!(fs::read(f.root.join("node/node.txt")).unwrap(), b"node");
}

#[test]
fn real_mxc_managed_cancel_after_positive_start_stops_late_tree_write() {
    let f = Fixture::new();
    let marker = f.root.join("node/started.txt");
    let mut authority = f.authority(HostNetworkPolicy::Disabled);
    authority.cancel = Arc::new(move || marker.exists());
    let input = "[IO.File]::WriteAllText((Join-Path (Get-Location) 'started.txt'),'started'); [Console]::Out.Write('STARTED'); Start-Sleep -Seconds 5; [IO.File]::WriteAllText((Join-Path (Get-Location) 'late.txt'),'late')";
    let receipt = run_managed_command(f.request(input, 20000, 65536), authority).unwrap();
    assert!(
        f.root.join("node/started.txt").is_file(),
        "positive workload marker missing: {receipt:?}"
    );
    assert!(receipt.executed && receipt.tree_stopped, "{receipt:?}");
    assert_eq!(
        receipt.status,
        ManagedCommandStatus::Cancelled,
        "{receipt:?}"
    );
    assert!(!f.root.join("node/late.txt").exists());
}

#[test]
fn real_mxc_managed_registry_revoke_stops_original_workload() {
    let f = Fixture::new();
    let marker = f.root.join("node/started.txt");
    let db = f.db.clone();
    let id = f.handle.installation_id().to_owned();
    let mut authority = f.authority(HostNetworkPolicy::Disabled);
    authority.live_check = Arc::new(move || {
        if marker.exists() {
            let conn = Connection::open(&db).map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE execution_verifier_installation SET revokedAt=1 WHERE id=?1",
                [&id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    });
    let input = "[IO.File]::WriteAllText((Join-Path (Get-Location) 'started.txt'),'started'); Start-Sleep -Seconds 5; [IO.File]::WriteAllText((Join-Path (Get-Location) 'late.txt'),'late')";
    let receipt = run_managed_command(f.request(input, 20000, 65536), authority).unwrap();
    assert!(f.root.join("node/started.txt").is_file(), "{receipt:?}");
    assert!(receipt.executed && receipt.tree_stopped, "{receipt:?}");
    assert_eq!(receipt.status, ManagedCommandStatus::Unknown, "{receipt:?}");
    assert!(!f.root.join("node/late.txt").exists());
    let conn = Connection::open(&f.db).unwrap();
    assert!(installation_is_current(&conn, &f.handle).is_err());
}

#[test]
fn real_mxc_managed_output_limit_preserves_prefix_and_bounds_total_capture() {
    let f = Fixture::new();
    let input = "[Console]::Out.Write('PREFIX-'); [Console]::Out.Write(('x' * 65536)); Start-Sleep -Seconds 5";
    let receipt = run_managed_command(
        f.request(input, 20000, 1024),
        f.authority(HostNetworkPolicy::Disabled),
    )
    .unwrap();
    assert!(
        receipt.executed && receipt.tree_stopped && receipt.output_truncated,
        "{receipt:?}"
    );
    assert!(!receipt.output_complete);
    assert!(receipt.stdout.len() + receipt.stderr.len() <= 1024);
    assert!(receipt.stdout.starts_with(b"PREFIX-"), "{receipt:?}");
    assert_eq!(receipt.status, ManagedCommandStatus::Unknown);
}

#[test]
fn real_mxc_managed_timeout_after_positive_start_stops_tree() {
    let f = Fixture::new();
    let input = "[IO.File]::WriteAllText((Join-Path (Get-Location) 'started.txt'),'started'); Start-Sleep -Seconds 30";
    let receipt = run_managed_command(
        f.request(input, 7000, 65536),
        f.authority(HostNetworkPolicy::Disabled),
    )
    .unwrap();
    assert!(f.root.join("node/started.txt").is_file(), "{receipt:?}");
    assert!(receipt.executed && receipt.tree_stopped, "{receipt:?}");
    assert_eq!(receipt.status, ManagedCommandStatus::Unknown);
}

#[test]
fn real_mxc_managed_network_disabled_and_host_allowed_loopback() {
    use std::net::TcpListener;
    let f = Fixture::new();
    for (policy, expected) in [
        (HostNetworkPolicy::Disabled, 43),
        (HostNetworkPolicy::Allowed, 0),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let input = format!("$c=New-Object Net.Sockets.TcpClient; try {{ $a=$c.BeginConnect('127.0.0.1',{port},$null,$null); if (-not $a.AsyncWaitHandle.WaitOne(600)) {{ exit 43 }}; $c.EndConnect($a); $c.Close(); exit 0 }} catch {{ exit 43 }}");
        let receipt =
            run_managed_command(f.request(&input, 20000, 65536), f.authority(policy)).unwrap();
        assert!(
            receipt.executed && receipt.tree_stopped && receipt.output_complete,
            "{policy:?}: {receipt:?}"
        );
        assert_eq!(receipt.exit_code, Some(expected), "{policy:?}: {receipt:?}");
        let connected = listener.accept().is_ok();
        assert_eq!(
            connected,
            policy == HostNetworkPolicy::Allowed,
            "{policy:?}: {receipt:?}"
        );
    }
}

#[test]
fn current_registry_rejects_revoke_payload_mutation_and_missing_id_without_launch() {
    let f = Fixture::new();
    let conn = Connection::open(&f.db).unwrap();
    assert!(verified_installation_handle(&conn, "").is_err());
    assert!(verified_installation_handle(&conn, "missing").is_err());
    installation_is_current(&conn, &f.handle).unwrap();
    conn.execute(
        "UPDATE execution_verifier_installation SET identityJson='{}' WHERE id=?1",
        [f.handle.installation_id()],
    )
    .unwrap();
    assert!(installation_is_current(&conn, &f.handle).is_err());
}
