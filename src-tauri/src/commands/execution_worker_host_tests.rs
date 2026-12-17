//! FEAT-019: WH4 libtest driver and WH6 native Codex inside the real worker Job.
//! Freeze/authorize/reserve/claim/install/Lease/configure/activate/resume and all
//! publication reads are production code. WH4 uses its existing libtest router.
//! WH6 keeps native Codex and the ordinary App, with a loopback model only.
use super::*;
use rusqlite::OptionalExtension;
use std::{
    cell::{Cell, RefCell},
    fs,
    io::{BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin},
    sync::mpsc::{self, Receiver},
};

#[path = "execution_worker_real_codex_fixture.rs"]
mod real_codex;

const DRIVER: &str = "NESTCRAFT_WH4_DRIVER";
const APP: &str = "NESTCRAFT_WH4_APP";
const LAUNCH: &str = "NESTCRAFT_WH4_LAUNCH";
const DRIVER_TEST: &str = "commands::execution::worker::worker_host_tests::worker_cli_driver_child";
const APP_TEST: &str = "commands::execution::worker::worker_host_tests::application_stdio_child";
const READ_TOOL: &str = "artifact_publication_read";
const REAL_CODEX_SHA256: &str = "9d563ee4e0441ff9d59d612013e0460ddf8e5709735c2d9f6b98b7ef8ca4eb42";
const V11_APP_SHA256: &str = "452b97cde3c95b035c1511b9386ea4b68a17081b1a5562c41f7e7e23fe46868e";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Fresh,
    RealCodex,
    Disabled,
    Stop,
    Revoke,
    Legacy,
    CliDisabledBeforeLaunch,
    StopBeforeLaunch,
}
thread_local! {
    static MODE: Cell<Option<Mode>> = const { Cell::new(None) };
    static ACTION_CHANNEL: RefCell<Option<ActionChannel>> = const { RefCell::new(None) };
    static PLAIN_COMMANDS: Cell<usize> = const { Cell::new(0) };
    static CONSUMER_COMMANDS: Cell<usize> = const { Cell::new(0) };
    static REAL_FIXTURE: RefCell<Option<real_codex::Peer>> = const { RefCell::new(None) };
}
pub(super) fn active() -> bool {
    MODE.with(Cell::get).is_some()
}
pub(super) fn fresh_freeze() -> bool {
    MODE.with(Cell::get).is_some_and(|m| m != Mode::Legacy)
}

pub(super) fn real_codex_app() -> Option<std::ffi::OsString> {
    (MODE.with(Cell::get) == Some(Mode::RealCodex)).then(|| {
        std::env::var_os("NESTCRAFT_WH5_APP_EXE").expect("sealed runner must pin the v11 app")
    })
}

fn run(mode: Mode) {
    MODE.with(|v| assert!(v.replace(Some(mode)).is_none()));
    PLAIN_COMMANDS.with(|v| v.set(0));
    CONSUMER_COMMANDS.with(|v| v.set(0));
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            REAL_FIXTURE.with(|slot| drop(slot.take()));
            MODE.with(|v| v.set(None));
            ACTION_CHANNEL.with(|v| v.replace(None));
        }
    }
    let _reset = Reset;
    if mode == Mode::RealCodex {
        REAL_FIXTURE.with(|slot| assert!(slot.replace(Some(real_codex::Peer::start())).is_none()));
    }
    // Full real producer worker + CAS publication + producer-tree deletion,
    // followed by another Feature's selected/frozen consumer worker.
    super::cr107_tests::published_worker_case("success", true);
    PLAIN_COMMANDS.with(|v| assert_eq!(v.get(), 1, "ordinary producer remains no-MCP"));
    CONSUMER_COMMANDS.with(|v| {
        assert_eq!(
            v.get(),
            usize::from(!matches!(
                mode,
                Mode::CliDisabledBeforeLaunch | Mode::StopBeforeLaunch
            )),
            "refused runs cannot reach command construction or ticket configuration"
        )
    });
    if mode == Mode::RealCodex {
        REAL_FIXTURE.with(|slot| slot.borrow().as_ref().unwrap().proof().unwrap());
    }
}

#[test]
fn frozen_host_job_application_stdio_three_reads_exact_archived_bytes() {
    run(Mode::Fresh);
}
#[test]
#[ignore = "requires pinned installed Codex and ordinary v11 App; use the sealed exact runner"]
fn frozen_host_real_codex_cli_consumes_three_reads_exact_archived_bytes() {
    run(Mode::RealCodex);
}
#[test]
fn frozen_host_live_stdio_respects_item_and_master_disable() {
    run(Mode::Disabled);
}
#[test]
fn frozen_host_stop_refuses_more_bytes_then_reaps_job_tree() {
    run(Mode::Stop);
}
#[test]
fn frozen_host_original_authorization_revoke_refuses_more_bytes() {
    run(Mode::Revoke);
}
#[test]
fn old_frozen_host_policy_never_acquires_mcp_or_ticket() {
    run(Mode::Legacy);
}
#[test]
fn frozen_host_disabled_cli_refuses_before_install_job_mcp_or_ticket() {
    run(Mode::CliDisabledBeforeLaunch);
}
#[test]
fn frozen_host_prelaunch_stop_refuses_before_install_job_mcp_or_ticket() {
    run(Mode::StopBeforeLaunch);
}

pub(super) fn before_run_if_requested(conn: &Connection, task: &str, receipt: &str) {
    match MODE.with(Cell::get) {
        Some(Mode::CliDisabledBeforeLaunch) => {
            assert_eq!(
                conn.execute("UPDATE cli_sdk SET enabled=0 WHERE id='codex'", [])
                    .unwrap(),
                1
            );
        }
        Some(Mode::StopBeforeLaunch) => {
            request_worker_stop(conn, "p", task, Some(receipt)).unwrap();
        }
        _ => {}
    }
}

pub(super) fn check_prelaunch_refusal_if_requested(
    conn: &Connection,
    receipt: &str,
    result: &Result<(), String>,
) -> bool {
    let Some(mode @ (Mode::CliDisabledBeforeLaunch | Mode::StopBeforeLaunch)) =
        MODE.with(Cell::get)
    else {
        return false;
    };
    let error = result.as_ref().unwrap_err();
    assert!(
        error.contains(if mode == Mode::StopBeforeLaunch {
            "STOP_BEFORE_LAUNCH"
        } else {
            "CLI_NOT_REGISTERED"
        }),
        "{error}"
    );
    let (attempt, worktree, identity, installed): (Option<String>,Option<String>,Option<String>,Option<String>) =
        conn.query_row("SELECT attemptId,worktree,processIdentity,dependencyJson FROM execution_worker_receipt WHERE id=?1",
            [receipt], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
    assert!(attempt.is_none() && worktree.is_none() && identity.is_none() && installed.is_none());
    let task = read_receipt_task(conn, receipt);
    assert!(read_task(conn, "p", &task)
        .unwrap()
        .current_attempt_id
        .is_none());
    assert!(preflight(conn, "p", &task).is_err());
    CONSUMER_COMMANDS.with(|v| assert_eq!(v.get(), 0));
    let mapped: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_consumer_session_v1')",
        [], |r|r.get(0)).unwrap();
    if mapped {
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM execution_consumer_session_v1 WHERE receiptId=?1",
                [receipt],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0, "no Lease, MCP locator, or ticket can be prepared");
    }
    println!(
        "WH4_HOST_RESULT:{}",
        json!({"mode":format!("{mode:?}"),"receipt":receipt,
        "error":error,"attempt":null,"worktree":null,"installation":null,"consumerCommandCount":0,"mcp":false})
    );
    true
}

pub(super) fn prepare_if_requested(conn: &Connection) {
    if !active() {
        return;
    }
    if MODE.with(Cell::get) == Some(Mode::RealCodex) {
        let codex = PathBuf::from(
            std::env::var_os("NESTCRAFT_REAL_CODEX_EXE")
                .expect("NESTCRAFT_REAL_CODEX_EXE must be supplied by the sealed runner"),
        );
        assert!(codex.is_absolute() && codex.file_name().is_some_and(|e| e == "codex.exe"));
        assert_eq!(real_codex::sha256_file(&codex).unwrap(), REAL_CODEX_SHA256);
        assert_eq!(
            conn.execute(
                "UPDATE cli_sdk SET path=?1 WHERE id='codex' AND version='0.166.0' AND enabled=1",
                [codex.to_string_lossy().as_ref()],
            )
            .unwrap(),
            1
        );
        let endpoint = REAL_FIXTURE.with(|slot| slot.borrow().as_ref().unwrap().endpoint());
        // Freeze the same local endpoint the launcher will use. The producer
        // is already settled; this changes only the synthetic route address.
        assert_eq!(conn.execute(
            "UPDATE provider_endpoint SET baseUrl=?1 WHERE id='ep' AND providerId='route' AND protocol='openai' AND enabled=1",
            [&endpoint],
        ).unwrap(), 1);
    } else {
        // The test CLI is the currently hashed EXE, not a wrapper downloaded
        // from PATH. Version/route records remain synthetic in these modes.
        conn.execute(
            "UPDATE cli_sdk SET path=?1 WHERE id='codex'",
            [std::env::current_exe().unwrap().to_string_lossy().as_ref()],
        )
        .unwrap();
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS capability(kind TEXT,name TEXT,enabled INTEGER,
           PRIMARY KEY(kind,name));
         CREATE TABLE IF NOT EXISTS setting_default(scope TEXT,key TEXT,value TEXT,
           PRIMARY KEY(scope,key));",
    )
    .unwrap();
}

pub(super) fn check_frozen_if_requested(conn: &Connection, frozen: &FrozenRuntimePlan) {
    let Some(mode) = MODE.with(Cell::get) else {
        return;
    };
    let launch = frozen_launch_mode(&frozen.plan).unwrap();
    assert_eq!(
        launch,
        if mode == Mode::Legacy {
            LaunchMode::LegacyNoMcp
        } else {
            LaunchMode::FrozenPublicationRead
        }
    );
    assert_eq!(frozen.runtime.consumer_app.is_some(), mode != Mode::Legacy);
    let candidate = runtime_candidate(conn, "p", &frozen.plan.id, "route").unwrap();
    assert_eq!(candidate.policy_hash, frozen.runtime.policy_hash);
    assert_eq!(candidate.capability_hash, frozen.runtime.capability_hash);
    assert_eq!(candidate.consumer_app.is_some(), mode != Mode::Legacy);
    if mode == Mode::RealCodex {
        assert_eq!(
            candidate.executable_hash,
            format!("sha256:{REAL_CODEX_SHA256}")
        );
        let providers = crate::commands::providers::load_providers_inner(conn).unwrap();
        let route =
            crate::commands::model_route::resolve_for_cli(&providers, "route", "codex", "fixture")
                .unwrap();
        assert_eq!(
            route.endpoint.base_url,
            REAL_FIXTURE.with(|slot| slot.borrow().as_ref().unwrap().endpoint())
        );
        let app = candidate.consumer_app.as_ref().unwrap();
        assert_eq!(app.sha256(), V11_APP_SHA256);
        assert_eq!(
            app.executable(),
            fs::canonicalize(real_codex_app().unwrap()).unwrap()
        );
        assert_eq!(frozen.runtime.consumer_app.as_ref().unwrap(), app);
    }
    assert!(
        preflight(conn, "p", &frozen.plan.task_id).is_err(),
        "a frozen plan alone cannot launch before the real user authorization"
    );
    let runs: i64 = conn
        .query_row(
            "SELECT count(*) FROM execution_worker_receipt WHERE projectId='p' AND taskId=?1",
            [&frozen.plan.task_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(runs, 0, "freeze itself must not reserve or spawn a worker");
}

pub(super) fn command_if_requested(
    p: &Prepared,
    worktree: &Path,
    story: &str,
) -> Result<Option<Command>, String> {
    let Some(mode) = MODE.with(Cell::get) else {
        return Ok(None);
    };
    if story != "STORY-002" {
        return Ok(None);
    }
    CONSUMER_COMMANDS.with(|v| v.set(v.get() + 1));
    if mode == Mode::RealCodex {
        let endpoint = REAL_FIXTURE.with(|slot| {
            let slot = slot.borrow();
            let fixture = slot.as_ref().unwrap();
            fixture.arm(worktree);
            fixture.endpoint()
        });
        let fixture_root = worktree.parent().ok_or("WH6_WORKTREE_NO_PARENT")?;
        let profile = consumer_transport::create_profile(&fixture_root.join("wh6"), &p.receipt)?;
        let temp = fixture_root.join("wh6-temp");
        fs::create_dir(&temp).map_err(|e| e.to_string())?;
        let mut dispatch = crate::commands::dispatch::empty_config();
        dispatch.env = std::collections::BTreeMap::from([(
            "AGENT_WORKBENCH_PROVIDER_KEY".into(),
            "SYNTHETIC_LOOPBACK_ONLY_NOT_A_CREDENTIAL".into(),
        )]);
        dispatch.codex_overrides = vec![
            "model=\"fixture\"".into(),
            "model_provider=\"agent_workbench\"".into(),
            "model_providers.agent_workbench.name=\"agent-workbench\"".into(),
            format!("model_providers.agent_workbench.base_url=\"{endpoint}\""),
            "model_providers.agent_workbench.env_key=\"AGENT_WORKBENCH_PROVIDER_KEY\"".into(),
            "model_providers.agent_workbench.wire_api=\"responses\"".into(),
        ];
        dispatch.ignore_user_config = true;
        let mut command = build_managed_command(p, worktree, &profile, &dispatch);
        command.args([
            "--ephemeral",
            "--skip-git-repo-check",
            "-c",
            "web_search=\"disabled\"",
            "-c",
            "check_for_update_on_startup=false",
        ]);
        for key in ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
            command.env(key, &profile);
        }
        command.env("TEMP", &temp).env("TMP", &temp);
        command.env("GIT_CONFIG_NOSYSTEM", "1");
        command.env("GIT_CONFIG_GLOBAL", profile.join("nonexistent.gitconfig"));
        command.env(
            "PATH",
            PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32"),
        );
        return Ok(Some(command));
    }
    let mut dispatch = crate::commands::dispatch::empty_config();
    dispatch.env = std::collections::BTreeMap::from([(
        "AGENT_WORKBENCH_PROVIDER_KEY".into(),
        "synthetic-never-a-real-provider-key".into(),
    )]);
    dispatch.codex_overrides = vec![
        "model=\"fixture\"".into(),
        "mcp_servers.must_not_survive={command=\"invalid\"}".into(),
    ];
    dispatch.ignore_user_config = true;
    let profile = consumer_transport::create_profile(&worktree.join("wh4-profiles"), &p.receipt)?;
    // Exercise exactly the production argument/environment builder. The real
    // run_worker adds its frozen App override + configure_stdio ticket NEXT.
    let mut command = build_managed_command(p, worktree, &profile, &dispatch);
    // Register the test fixture from trusted Prepared, not from a child request.
    if !mode_actions(mode).is_empty() {
        assert_eq!(p.project, "p");
        assert_eq!(p.plan.task_id, p.task);
        assert_eq!(
            worktree.file_name().and_then(|s| s.to_str()),
            Some(p.receipt.as_str())
        );
        assert!(pending_action(worktree, mode, &[false; 6])?.is_none());
        let channel = ActionChannel {
            root: worktree.to_path_buf(),
            canonical_root: fs::canonicalize(worktree).map_err(|e| e.to_string())?,
            receipt: p.receipt.clone(),
            task: p.task.clone(),
            plan_hash: p.plan.plan_hash.clone(),
            authorization: p.authorization_id.clone(),
            applied: [false; 6],
            proof: Vec::with_capacity(4),
        };
        ACTION_CHANNEL.with(|v| assert!(v.replace(Some(channel)).is_none()));
        command.env(ACTION_RECEIPT, &p.receipt);
    }
    command.env(DRIVER, format!("{mode:?}"));
    Ok(Some(command))
}

pub(super) fn finish_command_if_requested(command: &mut Command) {
    if !active() {
        return;
    }
    let original: Vec<String> = command
        .get_args()
        .map(|s| s.to_str().unwrap().into())
        .collect();
    let env: Vec<_> = command
        .get_envs()
        .map(|(k, v)| (k.to_os_string(), v.map(|s| s.to_os_string())))
        .collect();
    let mode = env
        .iter()
        .find_map(|(k, v)| (k == DRIVER).then(|| v.as_ref().unwrap().to_str().unwrap().to_owned()));
    let has_ticket = env
        .iter()
        .any(|(k, v)| k == consumer_scope::TICKET_ENV && v.is_some());
    let configs: Vec<_> = original
        .windows(2)
        .filter(|w| w[0] == "-c" && w[1].starts_with("mcp_servers="))
        .collect();
    if MODE.with(Cell::get) == Some(Mode::RealCodex) && has_ticket {
        assert!(mode.is_none(), "RealCodex has no WH4 subprocess router");
        assert_eq!(configs.len(), 1);
        let config = &configs[0][1];
        assert!(config.starts_with("mcp_servers={nestcraft_consumer={"));
        let executable: String = json_prefix(config, "command=");
        assert_eq!(
            PathBuf::from(executable),
            fs::canonicalize(real_codex_app().unwrap()).unwrap()
        );
        let tools: Vec<String> = json_prefix(config, "enabled_tools=");
        assert_eq!(tools, consumer_transport::TOOLS.map(str::to_string));
        let env_keys: Vec<String> = json_prefix(config, "env_vars=");
        assert_eq!(env_keys, vec![consumer_scope::TICKET_ENV]);
        for knob in [
            "--ignore-user-config",
            "--ignore-rules",
            "--ephemeral",
            "features.plugins=false",
            "sandbox_workspace_write.network_access=false",
            "approval_policy=\"never\"",
            "model_provider=\"agent_workbench\"",
            "web_search=\"disabled\"",
        ] {
            assert!(original.iter().any(|arg| arg == knob), "missing {knob}");
        }
        assert_eq!(
            real_codex::sha256_file(Path::new(command.get_program())).unwrap(),
            REAL_CODEX_SHA256
        );
        // Keep the real executable and production-generated override and ticket.
        command.arg("-");
        return;
    }
    if mode.is_none() {
        assert!(!has_ticket);
        assert!(configs.is_empty());
        PLAIN_COMMANDS.with(|v| v.set(v.get() + 1));
        return;
    }
    assert_eq!(has_ticket, mode.as_deref() != Some("Legacy"));
    assert_eq!(configs.len(), usize::from(has_ticket));
    assert!(original.iter().any(|s| s == "--ignore-user-config"));
    assert!(original.iter().any(|s| s == "--ignore-rules"));
    assert!(original
        .iter()
        .any(|s| s == "sandbox_workspace_write.network_access=false"));
    assert!(original.iter().any(|s| s == "features.plugins=false"));
    assert!(!original.iter().any(|s| s.contains("must_not_survive")));
    let cwd = command.get_current_dir().unwrap().to_path_buf();
    let executable = command.get_program().to_os_string();
    let mut routed = Command::new(executable);
    routed.args([
        "--exact",
        DRIVER_TEST,
        "--ignored",
        "--nocapture",
        "--test-threads=1",
    ]);
    routed.current_dir(cwd).env_clear();
    // Preserve the actual launch environment, including the one minted ticket.
    // It is forwarded unchanged, never parsed, generated, printed or persisted.
    for (k, v) in env {
        if let Some(v) = v {
            routed.env(k, v);
        }
    }
    routed.env(LAUNCH, serde_json::to_string(&original).unwrap());
    *command = routed;
}

fn wait_file(path: &Path) -> Result<(), String> {
    let start = Instant::now();
    while !path.is_file() {
        if start.elapsed() > Duration::from_secs(12) {
            return Err(format!(
                "WH4_BARRIER_TIMEOUT:{}",
                path.file_name().unwrap().to_string_lossy()
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Ok(())
}

// One-shot, positive-only test channel: no payload, replacement, or recycling.
const ACTION_RECEIPT: &str = "NESTCRAFT_WH4_ACTION_RECEIPT";
const ACTION_NAMES: [&str; 6] = [
    "disable-read",
    "enable-read",
    "disable-master",
    "enable-master",
    "stop",
    "revoke",
];
const MARKER_ENTRY_LIMIT: usize = 64;

struct ActionChannel {
    root: PathBuf,
    canonical_root: PathBuf,
    receipt: String,
    task: String,
    plan_hash: String,
    authorization: String,
    applied: [bool; 6],
    proof: Vec<Value>,
}

fn mode_actions(mode: Mode) -> &'static [&'static str] {
    match mode {
        Mode::Disabled => &ACTION_NAMES[..4],
        Mode::Stop => &ACTION_NAMES[4..5],
        Mode::Revoke => &ACTION_NAMES[5..6],
        _ => &[],
    }
}

fn empty_marker(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() && ordinary_file_metadata(&meta) && meta.len() == 0 => Ok(true),
        Ok(_) => Err(format!("WH4_MARKER_INVALID:{}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("WH4_MARKER_STAT:{}:{e}", path.display())),
    }
}

fn create_marker(path: &Path) -> Result<(), String> {
    // The name itself is the entire message. There is no partially written body.
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("WH4_MARKER_CREATE:{}:{e}", path.display()))?;
    drop(file);
    Ok(())
}

fn pending_action(root: &Path, mode: Mode, applied: &[bool; 6]) -> Result<Option<usize>, String> {
    let meta = fs::symlink_metadata(root).map_err(|e| e.to_string())?;
    if !meta.is_dir() || !ordinary_file_metadata(&meta) {
        return Err("WH4_CHANNEL_ROOT_INVALID".into());
    }
    // Inspect at most 65 entries. An oversized fixture fails closed, including
    // when an unknown marker would lie beyond the bounded enumeration.
    for (index, entry) in fs::read_dir(root)
        .map_err(|e| e.to_string())?
        .take(MARKER_ENTRY_LIMIT + 1)
        .enumerate()
    {
        if index == MARKER_ENTRY_LIMIT {
            return Err("WH4_CHANNEL_ENTRY_BUDGET".into());
        }
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name = name.to_str().ok_or("WH4_CHANNEL_NON_UTF8_NAME")?;
        let lower = name.to_ascii_lowercase();
        if lower.starts_with("wh4-request-") || lower.starts_with("wh4-ack-") {
            let known = ACTION_NAMES.iter().any(|action| {
                name == format!("wh4-request-{action}") || name == format!("wh4-ack-{action}")
            });
            if !known {
                return Err(format!("WH4_FORGED_MARKER:{name}"));
            }
        } else if lower == "wh4-action" || lower == "wh4-action-next" {
            return Err("WH4_OLD_ACTION_PROTOCOL".into());
        }
    }
    let allowed = mode_actions(mode);
    let mut pending = None;
    for (index, action) in ACTION_NAMES.iter().enumerate() {
        let request = empty_marker(&root.join(format!("wh4-request-{action}")))?;
        let ack = empty_marker(&root.join(format!("wh4-ack-{action}")))?;
        if (request || ack || applied[index]) && !allowed.contains(action) {
            return Err(format!("WH4_ACTION_MODE_MISMATCH:{action}"));
        }
        if ack && (!request || !applied[index]) {
            return Err(format!("WH4_FORGED_ACK:{action}"));
        }
        if applied[index] && (!request || !ack) {
            return Err(format!("WH4_APPLIED_MARKER_CHANGED:{action}"));
        }
        if request && !ack && pending.replace(index).is_some() {
            return Err("WH4_MULTIPLE_UNACKED_MARKERS".into());
        }
    }
    if let Some(index) = pending {
        let expected = ACTION_NAMES
            .iter()
            .enumerate()
            .position(|(i, action)| allowed.contains(action) && !applied[i]);
        if expected != Some(index) {
            return Err("WH4_ACTION_OUT_OF_ORDER".into());
        }
    }
    Ok(pending)
}

pub(super) fn poll_if_requested(conn: &Connection) -> Result<(), String> {
    let Some(mode) = MODE.with(Cell::get) else {
        return Ok(());
    };
    if MODE.with(Cell::get) == Some(Mode::RealCodex) {
        let expired = REAL_FIXTURE.with(|slot| slot.borrow().as_ref().unwrap().expired());
        if expired {
            // Stop via the real user stop path, only once an actual receipt is
            // running. The worker still owns termination and all DB finalizers.
            let run: Option<(String, String)> = conn.query_row(
                "SELECT r.id,r.taskId FROM execution_worker_receipt r
                 JOIN execution_task t ON t.id=r.taskId AND t.projectId=r.projectId
                 WHERE t.projectId='p' AND t.storyId='STORY-002' AND r.state='running' AND r.stopRequested=0",
                [], |r| Ok((r.get(0)?, r.get(1)?)),
            ).optional().map_err(|e| e.to_string())?;
            if let Some((receipt, task)) = run {
                request_worker_stop(conn, "p", &task, Some(&receipt))?;
            }
        }
        return Ok(());
    }
    ACTION_CHANNEL.with(|slot| {
        let mut slot = slot.borrow_mut();
        let Some(channel) = slot.as_mut() else { return Ok(()); };
        if fs::canonicalize(&channel.root).map_err(|e| e.to_string())? != channel.canonical_root {
            return Err("WH4_CHANNEL_ROOT_CHANGED".into());
        }
        let Some(index) = pending_action(&channel.root, mode, &channel.applied)? else {
            return Ok(());
        };
        let action = ACTION_NAMES[index];
        // Binding originates only in the test's trusted Prepared, never env or
        // directory contents. Do not pick a different running receipt/latest auth.
        let bound: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_worker_receipt r
             JOIN execution_task t ON t.id=r.taskId AND t.projectId=r.projectId
             JOIN execution_plan_authorization a ON a.id=?5 AND a.projectId=r.projectId AND a.planHash=r.planHash
             WHERE r.id=?1 AND r.taskId=?2 AND r.planHash=?3 AND r.worktree=?4
             AND r.projectId='p' AND t.storyId='STORY-002' AND r.state='running'
             AND r.attemptId=t.currentAttemptId AND r.taskFence=t.fencingToken
             AND r.stopRequested=0 AND t.stopPending=0 AND r.unknownSideEffects=0 AND a.revokedAt IS NULL
             AND a.source='user' AND a.scope='task' AND (a.expiresAt IS NULL OR a.expiresAt>?6))",
            rusqlite::params![channel.receipt, channel.task, channel.plan_hash,
                channel.root.to_string_lossy().as_ref(), channel.authorization, now_ms()],
            |r| r.get(0),
        ).map_err(|e| e.to_string())?;
        if !bound || !conn.is_autocommit() {
            return Err("WH4_ACTION_RECEIPT_NOT_BOUND_OR_UNCOMMITTED".into());
        }
        let observed = match action {
            "disable-read" | "enable-read" => {
                let enabled = i64::from(action == "enable-read");
                let before: Option<i64> = conn.query_row(
                    "SELECT enabled FROM capability WHERE kind='tool' AND name='workbench.artifact_publication_read'",
                    [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
                if before.unwrap_or(1) == enabled { return Err("WH4_ITEM_NOT_A_CHANGE".into()); }
                let changed = conn.execute("INSERT INTO capability(kind,name,enabled) VALUES('tool','workbench.artifact_publication_read',?1)
                    ON CONFLICT(kind,name) DO UPDATE SET enabled=excluded.enabled", [enabled]).map_err(|e| e.to_string())?;
                let after: i64 = conn.query_row("SELECT enabled FROM capability WHERE kind='tool' AND name='workbench.artifact_publication_read'",
                    [], |r| r.get(0)).map_err(|e| e.to_string())?;
                if changed != 1 || after != enabled { return Err("WH4_ITEM_CHANGE_NOT_APPLIED".into()); }
                json!({"before":before,"after":after,"changedRows":changed})
            }
            "disable-master" | "enable-master" => {
                let enabled = if action == "enable-master" { "1" } else { "0" };
                let before: Option<String> = conn.query_row("SELECT value FROM setting_default WHERE scope='global' AND key='aiTools.enabled'",
                    [], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
                if before.as_deref().unwrap_or("1") == enabled { return Err("WH4_MASTER_NOT_A_CHANGE".into()); }
                let changed = conn.execute("INSERT INTO setting_default(scope,key,value) VALUES('global','aiTools.enabled',?1)
                    ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value", [enabled]).map_err(|e| e.to_string())?;
                let after: String = conn.query_row("SELECT value FROM setting_default WHERE scope='global' AND key='aiTools.enabled'",
                    [], |r| r.get(0)).map_err(|e| e.to_string())?;
                if changed != 1 || after != enabled { return Err("WH4_MASTER_CHANGE_NOT_APPLIED".into()); }
                json!({"before":before,"after":after,"changedRows":changed})
            }
            "stop" => {
                request_worker_stop(conn, "p", &channel.task, Some(&channel.receipt))?;
                let applied: bool = conn.query_row("SELECT r.stopRequested=1 AND r.state='stop_requested' AND t.stopPending=1
                    FROM execution_worker_receipt r JOIN execution_task t ON t.id=r.taskId AND t.projectId=r.projectId
                    WHERE r.id=?1 AND r.projectId='p' AND r.taskId=?2", rusqlite::params![channel.receipt,channel.task],
                    |r| r.get(0)).map_err(|e| e.to_string())?;
                if !applied { return Err("WH4_STOP_NOT_APPLIED".into()); }
                json!({"beforeStopRequested":false,"stopRequested":true,"state":"stop_requested","stopPending":true})
            }
            "revoke" => {
                revoke_plan_authorization(conn, "p", &channel.authorization)?;
                let revoked_at: Option<i64> = conn.query_row("SELECT revokedAt FROM execution_plan_authorization
                    WHERE id=?1 AND projectId='p' AND planHash=?2", rusqlite::params![channel.authorization,channel.plan_hash],
                    |r| r.get(0)).map_err(|e| e.to_string())?;
                if revoked_at.is_none() { return Err("WH4_ORIGINAL_AUTH_NOT_REVOKED".into()); }
                json!({"beforeRevokedAt":null,"revokedAt":revoked_at})
            }
            _ => return Err("WH4_UNEXPECTED_ACTION".into()),
        };
        if !conn.is_autocommit() { return Err("WH4_HOST_CHANGE_NOT_COMMITTED".into()); }
        let proof = json!({"action":action,"receipt":channel.receipt,"task":channel.task,
            "planHash":channel.plan_hash,"authorizationId":channel.authorization,"hostState":observed});
        // Only the trusted parent creates ACK, after the actual state readback.
        create_marker(&channel.root.join(format!("wh4-ack-{action}")))?;
        channel.applied[index] = true;
        println!("WH4_HOST_ACTION_APPLIED:{proof}");
        channel.proof.push(proof);
        if matches!(action, "stop" | "revoke") {
            // Original test-only pre-release barrier: real stdio refusal must be
            // observed before the worker's ordinary poll terminates its Job.
            wait_file(&channel.root.join("wh4-refused-before-job-stop"))?;
        }
        Ok(())
    })
}

pub(super) fn check_outcome_if_requested(
    conn: &Connection,
    receipt: &str,
    root: &Path,
    state: &str,
    unknown: bool,
    error: Option<&str>,
) -> bool {
    let Some(mode) = MODE.with(Cell::get) else {
        return false;
    };
    if mode == Mode::RealCodex {
        let proof = REAL_FIXTURE
            .with(|slot| slot.borrow().as_ref().unwrap().proof())
            .unwrap();
        assert!(!unknown);
        assert_eq!(state, "verifying", "{error:?}");
        assert!(error.is_none(), "{error:?}");
        assert!(!root.join("wh4-result.json").exists());
        let (cli_hash, exit, identity): (String, i64, String) = conn.query_row(
            "SELECT executableHash,exitCode,processIdentity FROM execution_worker_receipt WHERE id=?1",
            [receipt], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).unwrap();
        assert_eq!(cli_hash, format!("sha256:{REAL_CODEX_SHA256}"));
        assert_eq!(exit, 0);
        assert!(!identity.is_empty());
        let cli_events =
            real_codex::verify_cli_events(&root.join(".nestcraft-evidence/stdout.log"), &proof)
                .unwrap();
        // The enclosing fixture already compared original, install and HTTP
        // output bytes, and asserted producer-tree removal before freezing.
        println!(
            "WH6_REAL_CODEX_RESULT:{}",
            json!({"receipt":receipt,"state":state,
            "unknown":unknown,"processIdentity":identity,"codexSha256":REAL_CODEX_SHA256,
            "appSha256":V11_APP_SHA256,"producerTreeGone":true,"installedBytesEqual":true,
            "archivedBytesEqual":true,"cliEvents":cli_events,"proof":proof})
        );
        // Preserve the ordinary success path and its missing-install check.
        return false;
    }
    if mode == Mode::Disabled {
        let stderr = fs::read(root.join(".nestcraft-evidence/stderr.log")).unwrap();
        for line in String::from_utf8_lossy(&stderr)
            .lines()
            .filter(|line| line.starts_with("WH4_RPC "))
        {
            println!("{line}");
        }
    }
    let proof: Value =
        serde_json::from_slice(&fs::read(root.join("wh4-result.json")).unwrap()).unwrap();
    assert_eq!(proof["mode"], format!("{mode:?}"));
    assert_eq!(proof["threeRead"], mode != Mode::Legacy);
    assert!(
        !unknown,
        "known local stop cannot be laundered into success"
    );
    assert!(!root.join("wh4-late-bytes").exists());
    if mode == Mode::Stop {
        assert_eq!(state, "cancelled", "{error:?}");
        assert!(preflight(conn, "p", &read_receipt_task(conn, receipt)).is_err());
    } else if mode == Mode::Revoke {
        assert_eq!(state, "blocked", "{error:?}");
        assert!(
            error.is_some_and(|s| s.contains("AUTHORIZATION")),
            "{error:?}"
        );
        assert!(preflight(conn, "p", &read_receipt_task(conn, receipt)).is_err());
    } else {
        assert_eq!(state, "verifying", "{error:?}");
        validate_task_dependency_files(conn, "p", &read_receipt_task(conn, receipt)).unwrap();
    }
    // The app child checks its read-only connection after production stdio
    // returns. A child killed by Job termination cannot make that observation.
    assert_eq!(
        proof["readonlyAppDatabase"],
        matches!(mode, Mode::Fresh | Mode::Disabled)
    );
    if mode == Mode::Disabled {
        assert_eq!(proof["itemDisabledRefused"], true);
        assert_eq!(proof["masterDisabledRefused"], true);
    }
    if matches!(mode, Mode::Stop | Mode::Revoke) {
        assert_eq!(proof["scopeRefusedBeforeStop"], true);
        assert!(root.join("wh4-refused-before-job-stop").is_file());
    }
    // Append host-owned state proof; every original outcome assertion remains.
    let host_actions = ACTION_CHANNEL.with(|slot| {
        let slot = slot.borrow();
        let Some(channel) = slot.as_ref() else {
            assert!(
                mode_actions(mode).is_empty(),
                "WH4_CHANNEL_MISSING_AT_OUTCOME"
            );
            return Vec::new();
        };
        assert_eq!(channel.receipt, receipt);
        assert_eq!(channel.root, root);
        assert!(pending_action(root, mode, &channel.applied)
            .unwrap()
            .is_none());
        let observed: Vec<&str> = channel
            .proof
            .iter()
            .map(|p| p["action"].as_str().unwrap())
            .collect();
        assert_eq!(observed, mode_actions(mode));
        assert!(channel.proof.iter().all(|p| p["receipt"] == receipt
            && p["task"] == channel.task
            && p["planHash"] == channel.plan_hash
            && p["authorizationId"] == channel.authorization));
        channel.proof.clone()
    });
    println!(
        "WH4_HOST_RESULT:{}",
        json!({"mode":format!("{mode:?}"),"receipt":receipt,
        "state":state,"unknown":unknown,"error":error,"proof":proof,"hostActions":host_actions})
    );
    true
}
fn read_receipt_task(conn: &Connection, receipt: &str) -> String {
    conn.query_row(
        "SELECT taskId FROM execution_worker_receipt WHERE id=?1",
        [receipt],
        |r| r.get(0),
    )
    .unwrap()
}

// The remaining helpers live only in child test processes. The driver never
// reads the database or calls publication readers, scope constructors or signing
// functions. The App router calls production stdio and checks its DB mode.
struct Rpc {
    child: Child,
    input: Option<ChildStdin>,
    output: Receiver<Value>,
    reader: Option<std::thread::JoinHandle<()>>,
    next: u64,
}
impl Rpc {
    fn open(executable: &Path, args: &[String], ticket_key: &str) -> Self {
        use std::os::windows::process::CommandExt;
        assert_eq!(
            fs::canonicalize(executable).unwrap(),
            fs::canonicalize(std::env::current_exe().unwrap()).unwrap()
        );
        assert_eq!(ticket_key, consumer_scope::TICKET_ENV);
        let mut command = Command::new(executable);
        command
            .args([
                "--exact",
                APP_TEST,
                "--ignored",
                "--nocapture",
                "--test-threads=1",
            ])
            .env_clear()
            .env(APP, "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .creation_flags(0x08000000);
        // Forward only the exact ticket key named by the REAL frozen override.
        for key in consumer_transport::SYSTEM_ENV
            .into_iter()
            .chain([ticket_key])
        {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
        let mut child = command.spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        writeln!(input, "{}", serde_json::to_string(args).unwrap()).unwrap();
        input.flush().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, output) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else {
                    break;
                };
                // libtest prints its test-name prefix without a newline. Keep
                // the production JSON intact from its first opening brace.
                if let Some(at) = line.find('{') {
                    if let Ok(value) = serde_json::from_str::<Value>(&line[at..]) {
                        if sender.send(value).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        Self {
            child,
            input: Some(input),
            output,
            reader: Some(reader),
            next: 0,
        }
    }
    fn call(&mut self, method: &str, params: Value) -> Value {
        self.next += 1;
        let id = self.next;
        let started = Instant::now();
        let tool = params.get("name").and_then(Value::as_str).unwrap_or("-");
        let input = self.input.as_mut().unwrap();
        writeln!(
            input,
            "{}",
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
        )
        .unwrap();
        input.flush().unwrap();
        let value = self.output.recv_timeout(Duration::from_secs(12));
        eprintln!(
            "WH4_RPC id={id} method={method} tool={tool} elapsedMs={} reply={}",
            started.elapsed().as_millis(),
            value.is_ok()
        );
        let value = value.unwrap_or_else(|error| {
            panic!("real app stdio did not reply to {method} ({tool}, id {id}): {error}")
        });
        assert_eq!(value["id"], id);
        assert!(value.get("error").is_none(), "{value}");
        value["result"].clone()
    }
    fn tool(&mut self, name: &str, arguments: Value) -> Value {
        self.call("tools/call", json!({"name":name,"arguments":arguments}))
    }
    fn ok_tool(&mut self, name: &str, arguments: Value) -> Value {
        let result = self.tool(name, arguments);
        assert_eq!(result["isError"], false, "{result}");
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    }
    fn refused(&mut self, name: &str, arguments: Value) {
        let result = self.tool(name, arguments);
        assert_eq!(result["isError"], true, "{result}");
        assert!(!result.to_string().contains("exact-published-bytes"));
        assert!(!result.to_string().contains("fileSha256"));
    }
    fn close(&mut self) {
        self.input.take();
        let start = Instant::now();
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                assert!(status.success());
                self.reader.take().unwrap().join().unwrap();
                return;
            }
            assert!(
                start.elapsed() < Duration::from_secs(12),
                "stdio EOF did not exit"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
impl Drop for Rpc {
    fn drop(&mut self) {
        self.input.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

fn json_prefix<T: serde::de::DeserializeOwned>(text: &str, marker: &str) -> T {
    let rest = text.split_once(marker).unwrap().1;
    serde_json::Deserializer::from_str(rest)
        .into_iter::<T>()
        .next()
        .unwrap()
        .unwrap()
}
fn action(root: &Path, name: &str) {
    let start = Instant::now();
    let mode = match std::env::var(DRIVER).as_deref() {
        Ok("Disabled") => Mode::Disabled,
        Ok("Stop") => Mode::Stop,
        Ok("Revoke") => Mode::Revoke,
        _ => panic!("WH4_ACTION_DRIVER_MODE_INVALID"),
    };
    assert!(
        mode_actions(mode).contains(&name),
        "WH4_ACTION_NOT_ALLOWED:{name}"
    );
    assert!(std::env::var(LAUNCH).is_ok(), "WH4_ACTION_LAUNCH_MISSING");
    let receipt = std::env::var(ACTION_RECEIPT).expect("WH4_ACTION_RECEIPT_MISSING");
    assert_eq!(
        root.file_name().and_then(|s| s.to_str()),
        Some(receipt.as_str()),
        "WH4_ACTION_RECEIPT_MISMATCH"
    );
    let request = root.join(format!("wh4-request-{name}"));
    let ack = root.join(format!("wh4-ack-{name}"));
    assert!(!empty_marker(&request).unwrap(), "WH4_ACTION_REPLAY:{name}");
    assert!(
        !empty_marker(&ack).unwrap(),
        "WH4_ACTION_ACK_PREEXISTS:{name}"
    );
    create_marker(&request).unwrap();
    // One original 12s deadline, including publication. Only this test child
    // waits; the product path acquires no artificial delay or retry window.
    loop {
        assert!(
            start.elapsed() < Duration::from_secs(12),
            "WH4_ACTION_TIMEOUT action={name} request={} ack={}",
            request.display(),
            ack.display()
        );
        if empty_marker(&ack).unwrap() {
            assert!(
                empty_marker(&request).unwrap(),
                "WH4_ACTION_REQUEST_CHANGED:{name}"
            );
            assert!(
                start.elapsed() < Duration::from_secs(12),
                "WH4_ACTION_ACK_TOO_LATE:{name}"
            );
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn tool_names(result: &Value) -> std::collections::BTreeSet<String> {
    result["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["name"].as_str().unwrap().into())
        .collect()
}
fn chunk_bytes(value: &Value) -> Vec<u8> {
    match value["encoding"].as_str().unwrap() {
        "utf8" => value["content"].as_str().unwrap().as_bytes().to_vec(),
        "base64" => {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD
                .decode(value["content"].as_str().unwrap())
                .unwrap()
        }
        other => panic!("unexpected encoding {other}"),
    }
}

#[test]
#[ignore = "worker Job subprocess entry; invoked only by this suite"]
fn worker_cli_driver_child() {
    let Ok(mode) = std::env::var(DRIVER) else {
        return;
    };
    let mut prompt = String::new();
    std::io::stdin().read_to_string(&mut prompt).unwrap();
    assert!(prompt.contains("report.final"));
    let root = std::env::current_dir().unwrap();
    let args: Vec<String> = serde_json::from_str(&std::env::var(LAUNCH).unwrap()).unwrap();
    let configs: Vec<&String> = args
        .windows(2)
        .filter(|w| w[0] == "-c" && w[1].starts_with("mcp_servers="))
        .map(|w| &w[1])
        .collect();
    let mut proof = json!({"mode":mode,"threeRead":false,"readonlyAppDatabase":false});
    if mode == "Legacy" {
        assert!(configs.is_empty());
        assert!(std::env::var_os(consumer_scope::TICKET_ENV).is_none());
        let bytes = fs::read(
            root.join(".nestcraft-dependencies/STORY-001/report.final/outputs/report.txt"),
        )
        .unwrap();
        fs::write(root.join("consumed-output.txt"), &bytes).unwrap();
        proof["fileSha256"] = json!(digest(&bytes));
    } else {
        assert_eq!(configs.len(), 1);
        let config = configs[0];
        let executable: String = json_prefix(config, "command=");
        let app_args: Vec<String> = json_prefix(config, "args=");
        let ticket_keys: Vec<String> = json_prefix(config, "env_vars=");
        let tools: Vec<String> = json_prefix(config, "enabled_tools=");
        assert_eq!(tools, consumer_transport::TOOLS.map(str::to_string));
        assert_eq!(ticket_keys, vec![consumer_scope::TICKET_ENV]);
        assert_eq!(config.matches("command=").count(), 1);
        let mut rpc = Rpc::open(Path::new(&executable), &app_args, &ticket_keys[0]);
        let init = rpc.call("initialize", json!({"protocolVersion":"2024-11-05"}));
        assert_eq!(init["serverInfo"]["name"], "workbench");
        let expected_names: std::collections::BTreeSet<String> = tools.into_iter().collect();
        assert_eq!(
            tool_names(&rpc.call("tools/list", json!({}))),
            expected_names
        );
        let page = rpc.ok_tool("artifact_publication_list", json!({}));
        let items = page["items"].as_array().unwrap();
        assert_eq!(
            items.len(),
            1,
            "only the current frozen selection is visible"
        );
        let selected = &items[0];
        assert_eq!(selected["producerFeatureId"], "FEAT-001");
        assert_eq!(selected["producerStoryId"], "STORY-001");
        assert_eq!(selected["status"], "historical");
        let identity = json!({"publicationId":selected["publicationId"],
            "expectedPublicationHash":selected["publicationHash"],"expectedRevision":selected["revisionId"]});
        let detail = rpc.ok_tool("artifact_publication_detail", identity.clone());
        assert_eq!(detail["readAllowed"], true);
        let entries = detail["entries"].as_array().unwrap();
        assert_eq!(
            entries.len(),
            1,
            "proofs/source are never exported as artifact files"
        );
        assert_eq!(entries[0]["relativeUri"], "outputs/report.txt");
        let mut read = identity.clone();
        read["fileId"] = entries[0]["fileId"].clone();
        read["offset"] = json!(0);
        read["length"] = json!(5);
        let mut bytes = Vec::new();
        let first_chunk = rpc.ok_tool(READ_TOOL, read.clone());
        let mut chunk = first_chunk.clone();
        loop {
            assert_eq!(chunk["fileSha256"], entries[0]["sha256"]);
            assert_eq!(chunk["fileBytes"], entries[0]["bytes"]);
            assert_eq!(chunk["publicationId"], selected["publicationId"]);
            assert_eq!(chunk["publicationHash"], selected["publicationHash"]);
            assert_eq!(chunk["revisionId"], selected["revisionId"]);
            assert_eq!(chunk["fileId"], entries[0]["fileId"]);
            assert_eq!(chunk["offset"].as_u64().unwrap(), bytes.len() as u64);
            bytes.extend(chunk_bytes(&chunk));
            if chunk["nextOffset"].is_null() {
                break;
            }
            assert!(bytes.len() < 1024, "bounded synthetic original");
            read["offset"] = chunk["nextOffset"].clone();
            chunk = rpc.ok_tool(READ_TOOL, read.clone());
        }
        assert_eq!(digest(&bytes), entries[0]["sha256"]);
        assert_eq!(bytes.len() as u64, entries[0]["bytes"].as_u64().unwrap());
        // This output comes ONLY from the real stdio chunks. The fixture later
        // compares it to bytes captured before producer-tree cleanup.
        fs::write(root.join("consumed-output.txt"), &bytes).unwrap();
        read["offset"] = json!(0);
        rpc.refused("create_project", json!({"name":"must-not-write"}));
        let mut forged = read.clone();
        forged["taskId"] = json!("model-supplied-task");
        rpc.refused(READ_TOOL, forged);
        let mut wrong = read.clone();
        wrong["fileId"] = json!(format!("sha256:{}", "f".repeat(64)));
        rpc.refused(READ_TOOL, wrong);
        let mut wrong = read.clone();
        wrong["expectedRevision"] = json!(format!("sha256:{}", "0".repeat(64)));
        rpc.refused(READ_TOOL, wrong);
        proof["threeRead"] = json!(true);
        proof["fileSha256"] = json!(digest(&bytes));
        proof["fileBytes"] = json!(bytes.len());
        proof["publicationId"] = selected["publicationId"].clone();
        proof["publicationHash"] = selected["publicationHash"].clone();
        proof["revisionId"] = selected["revisionId"].clone();
        if mode == "Disabled" {
            action(&root, "disable-read");
            let mut allowed = expected_names.clone();
            allowed.remove(READ_TOOL);
            assert_eq!(tool_names(&rpc.call("tools/list", json!({}))), allowed);
            rpc.refused(READ_TOOL, read.clone());
            proof["itemDisabledRefused"] = json!(true);
            action(&root, "enable-read");
            assert_eq!(
                tool_names(&rpc.call("tools/list", json!({}))),
                expected_names
            );
            assert_eq!(rpc.ok_tool(READ_TOOL, read.clone()), first_chunk);
            action(&root, "disable-master");
            assert!(tool_names(&rpc.call("tools/list", json!({}))).is_empty());
            for name in consumer_transport::TOOLS {
                rpc.refused(
                    name,
                    if name == READ_TOOL {
                        read.clone()
                    } else if name.ends_with("detail") {
                        identity.clone()
                    } else {
                        json!({})
                    },
                );
            }
            proof["masterDisabledRefused"] = json!(true);
            action(&root, "enable-master");
            assert_eq!(
                tool_names(&rpc.call("tools/list", json!({}))),
                expected_names
            );
            assert_eq!(rpc.ok_tool(READ_TOOL, read.clone()), first_chunk);
        }
        if mode == "Stop" || mode == "Revoke" {
            action(&root, if mode == "Stop" { "stop" } else { "revoke" });
            rpc.refused(READ_TOOL, read);
            let names = rpc.call("tools/list", json!({}));
            assert_eq!(names["isError"], true);
            proof["scopeRefusedBeforeStop"] = json!(true);
            fs::write(
                root.join("wh4-result.json"),
                serde_json::to_vec(&proof).unwrap(),
            )
            .unwrap();
            fs::write(
                root.join("wh4-refused-before-job-stop"),
                b"actual-stdio-denied",
            )
            .unwrap();
            // Both this driver and its still-alive App child must be reaped by
            // the actual Job. Successful worker exit alone cannot pass.
            std::thread::sleep(Duration::from_secs(20));
            fs::write(root.join("wh4-late-bytes"), b"must-never-run").unwrap();
            panic!("real worker Job did not stop the driver and App stdio tree");
        }
        rpc.close();
        // close() requires the child's post-stdio connection assertion and
        // successful process exit; it is not inferred from a codepath name.
        proof["readonlyAppDatabase"] = json!(true);
    }
    fs::write(
        root.join("wh4-result.json"),
        serde_json::to_vec(&proof).unwrap(),
    )
    .unwrap();
}

#[test]
#[ignore = "application stdio test-binary router; invokes the actual production entry"]
fn application_stdio_child() {
    if std::env::var(APP).as_deref() != Ok("1") {
        return;
    }
    assert!(std::env::var_os("AGENT_WORKBENCH_PROVIDER_KEY").is_none());
    assert!(std::env::var_os("CODEX_HOME").is_none());
    let mut bootstrap = String::new();
    std::io::stdin().lock().read_line(&mut bootstrap).unwrap();
    let mut args: Vec<String> = serde_json::from_str(&bootstrap).unwrap();
    args.insert(0, std::env::current_exe().unwrap().to_string_lossy().into());
    crate::commands::ai_tools::run_stdio_server(&args).unwrap();
    let guard = crate::db::conn().unwrap();
    assert!(guard
        .as_ref()
        .unwrap()
        .is_readonly(rusqlite::DatabaseName::Main)
        .unwrap());
}
