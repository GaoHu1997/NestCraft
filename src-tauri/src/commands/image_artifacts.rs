//! CR-141 / FEAT-023: generated-image references, never an arbitrary file reader.
//! Child scope credentials are issued only by the host and are independent of
//! ToolContext.session_id, so an image handoff cannot inherit a parent's files.
use super::ai_tools::ToolContext;
use super::fs::guard::{self, RootedPath};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

pub(crate) const TOKEN_ENV: &str = "NESTCRAFT_IMAGE_SCOPE_TOKEN";
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PREVIEW_BYTES: u64 = 8 * 1024 * 1024;
const TTL_MS: i64 = 24 * 60 * 60 * 1000;
const DENIED: &str = "IMAGE_ARTIFACT_SCOPE_DENIED: 图片引用不属于当前有效运行";

/// Runtime debug diagnostics use fixed stages and transport/io enum codes only;
/// release and tests keep the original denial text. Never include scope values
/// or raw transport/source error messages.
fn scope_denied(stage: &'static str) -> String {
    format_scope_denied(stage, cfg!(all(debug_assertions, not(test))))
}

fn format_scope_denied(stage: &'static str, diagnostics: bool) -> String {
    if diagnostics {
        format!("{DENIED} [stage={stage}]")
    } else {
        DENIED.to_string()
    }
}

struct HostBroker {
    port: u16,
    pid: u32,
    started: u64,
}
static BROKER: OnceLock<Result<HostBroker, String>> = OnceLock::new();
type LiveLeases = HashMap<String, Option<tokio::sync::watch::Receiver<bool>>>;
static LIVE_LEASES: OnceLock<Mutex<LiveLeases>> = OnceLock::new();
static CHILD_CAPABILITIES: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
static HOST_SCOPES: OnceLock<Mutex<HashMap<String, HostScope>>> = OnceLock::new();

fn host_scopes() -> &'static Mutex<HashMap<String, HostScope>> {
    HOST_SCOPES.get_or_init(Default::default)
}

fn child_capabilities() -> &'static Mutex<HashMap<String, Value>> {
    CHILD_CAPABILITIES.get_or_init(Default::default)
}

fn live_leases() -> &'static Mutex<LiveLeases> {
    LIVE_LEASES.get_or_init(Default::default)
}

fn live_token(token: &str) -> bool {
    let live = live_leases()
        .lock()
        .ok()
        .and_then(|leases| {
            leases.get(&hash(token.as_bytes())).map(|cancel| {
                if let Some(signal) = cancel {
                    return !*signal.borrow() && signal.has_changed().is_ok();
                }
                cfg!(test)
            })
        })
        .unwrap_or(false);
    if !live { return false }
    let binding = host_scopes().lock().ok().and_then(|map| map.get(&hash(token.as_bytes())).cloned());
    let Some(binding) = binding else { return false };
    if binding.requires_parent_turn {
        return super::chat::image_scope_cancel(&binding.scope.session,&binding.scope.turn)
            .is_some_and(|signal| !*signal.borrow() && signal.has_changed().is_ok());
    }
    true
}

/// A live host registry, independent of SQLite's write availability. A dropped
/// lease is revoked here first; a crashed host cannot answer this loopback probe.
fn host_broker() -> Result<&'static HostBroker, String> {
    BROKER
        .get_or_init(|| {
            let server = tiny_http::Server::http("127.0.0.1:0")
                .map_err(|_| "IMAGE_ARTIFACT_HOST_UNAVAILABLE".to_string())?;
            let port = server
                .server_addr()
                .to_ip()
                .ok_or("IMAGE_ARTIFACT_HOST_UNAVAILABLE")?
                .port();
            let pid = std::process::id();
            let started = process_started(pid)?;
            std::thread::Builder::new()
                .name("image-scope-host".into())
                .spawn(move || {
                    while let Ok(request) = server.recv() {
                        let token = request.headers().iter().find_map(|header| {
                            header.field.equiv("Authorization").then(|| {
                                header.value.as_str().strip_prefix("Bearer ")
                            }).flatten()
                        });
                        let authorized = request.method() == &tiny_http::Method::Get
                            && matches!(request.url(), "/image-scope/live" | "/image-scope/capabilities" | "/image-scope/scope")
                            && request
                                .remote_addr()
                                .is_some_and(|peer| peer.ip().is_loopback())
                            && request
                                .headers()
                                .iter()
                                .find_map(|header| {
                                    if header.field.equiv("Authorization") {
                                        header.value.as_str().strip_prefix("Bearer ")
                                    } else {
                                        None
                                    }
                                })
                                .is_some_and(|token| {
                                    !token.is_empty()
                                        && token.len() <= 128
                                        && token.bytes().all(|b| b.is_ascii_graphic())
                                        && live_token(token)
                                });
                        if authorized && request.url() == "/image-scope/capabilities" {
                            let manifest = token.and_then(|token| {
                                child_capabilities().lock().ok()?.get(&hash(token.as_bytes())).cloned()
                            });
                            let _ = request.respond(tiny_http::Response::from_string(
                                json!({"manifest": manifest}).to_string()
                            ));
                            continue;
                        }
                        if authorized && request.url() == "/image-scope/scope" {
                            let scope = token.and_then(|token| host_scopes().lock().ok()?.get(&hash(token.as_bytes())).cloned());
                            let _ = request.respond(tiny_http::Response::from_string(json!({"scope":scope}).to_string()));
                            continue;
                        }
                        let _ = request.respond(tiny_http::Response::empty(if authorized {
                            204
                        } else {
                            403
                        }));
                    }
                })
                .map_err(|_| "IMAGE_ARTIFACT_HOST_UNAVAILABLE".to_string())?;
            Ok(HostBroker { port, pid, started })
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn process_started(pid: u32) -> Result<u64, String> {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        #[repr(C)]
        struct FileTime {
            low: u32,
            high: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn GetProcessTimes(
                handle: *mut c_void,
                created: *mut FileTime,
                exited: *mut FileTime,
                kernel: *mut FileTime,
                user: *mut FileTime,
            ) -> i32;
            fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
            fn CloseHandle(handle: *mut c_void) -> i32;
        }
        let handle = unsafe { OpenProcess(0x1000 | 0x0010_0000, 0, pid) };
        if handle.is_null() {
            return Err(DENIED.into());
        }
        let mut times: [FileTime; 4] = std::array::from_fn(|_| FileTime { low: 0, high: 0 });
        let alive = unsafe { WaitForSingleObject(handle, 0) } == 258;
        let [created, exited, kernel, user] = &mut times;
        let read = unsafe { GetProcessTimes(handle, created, exited, kernel, user) } != 0;
        unsafe {
            CloseHandle(handle);
        }
        if !alive || !read {
            return Err(DENIED.into());
        }
        Ok((times[0].high as u64) << 32 | times[0].low as u64)
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
        Err("SAFE_PLATFORM_UNAVAILABLE".into())
    }
}

fn verify_live_host(token: &str, pid: u32, started: u64, port: u16) -> Result<(), String> {
    let parts = token.split('.').collect::<Vec<_>>();
    if parts.len() == 4 {
        if u32::from_str_radix(parts[1],16).ok() != Some(pid)
            || u64::from_str_radix(parts[2],16).ok() != Some(started)
            || u16::from_str_radix(parts[3],16).ok() != Some(port) {
            return Err(scope_denied("host_endpoint_mismatch"));
        }
    } else if !cfg!(test) {
        return Err(scope_denied("host_endpoint_missing"));
    }
    if pid == 0
        || port == 0
        || started == 0
        || process_started(pid).map_err(|error| {
            if error == DENIED {
                scope_denied("host_process")
            } else {
                error
            }
        })? != started
    {
        return Err(scope_denied("live_host_identity"));
    }
    // This bounded startup RPC window allows host/MCP initialization; it is not
    // the CLI lifetime. The connect limit remains shorter than the whole request.
    let response = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout_connect(Duration::from_secs(2))
        .build()
        .get(&format!("http://127.0.0.1:{port}/image-scope/live"))
        .timeout(Duration::from_secs(10))
        .set("Authorization", &format!("Bearer {token}"))
        .call()
        .map_err(|error| match error {
            ureq::Error::Status(_, _) => scope_denied("live_host_status"),
            ureq::Error::Transport(transport) => live_host_transport_denied(&transport),
        })?;
    if response.status() != 204 {
        return Err(scope_denied("live_host_status"));
    }
    Ok(())
}

fn fetch_host_scope(token: &str, port: u16) -> Result<HostScope,String> {
    let response = ureq::AgentBuilder::new().try_proxy_from_env(false).redirects(0)
        .timeout_connect(Duration::from_secs(2)).timeout_read(Duration::from_secs(5)).build()
        .get(&format!("http://127.0.0.1:{port}/image-scope/scope"))
        .set("Authorization",&format!("Bearer {token}"))
        .call().map_err(|_|scope_denied("host_scope_request"))?;
    let mut bytes = Vec::new();
    response.into_reader().take(16 * 1024 + 1).read_to_end(&mut bytes)
        .map_err(|_|scope_denied("host_scope_read"))?;
    if bytes.len() > 16 * 1024 { return Err(scope_denied("host_scope_size")) }
    let value: Value = serde_json::from_slice(&bytes).map_err(|_|scope_denied("host_scope_json"))?;
    serde_json::from_value(value["scope"].clone()).map_err(|_|scope_denied("host_scope_missing"))
}

fn live_host_transport_denied(transport: &ureq::Transport) -> String {
    format_live_host_transport_denied(transport, cfg!(all(debug_assertions, not(test))))
}

fn format_live_host_transport_denied(transport: &ureq::Transport, diagnostics: bool) -> String {
    if !diagnostics {
        return DENIED.to_string();
    }
    use std::error::Error;
    // Inspect only enum/numeric codes. Never format the transport or its sources.
    // Bound traversal even if an unexpected source chain contains a cycle.
    let mut source = transport.source();
    let mut io_codes = None;
    for _ in 0..16 {
        let Some(error) = source else {
            break;
        };
        source = if let Some(io) = error.downcast_ref::<std::io::Error>() {
            io_codes = Some((io.kind(), io.raw_os_error()));
            io.get_ref()
                .map(|inner| inner as &(dyn Error + 'static))
                .or_else(|| error.source())
        } else {
            error.source()
        };
    }
    let mut diagnostic = format!(
        "{DENIED} [stage=live_host_transport kind={:?}",
        transport.kind()
    );
    if let Some((kind, os_error)) = io_codes {
        diagnostic.push_str(&format!(" io_kind={kind:?}"));
        if let Some(code) = os_error {
            diagnostic.push_str(&format!(" os_error={code}"));
        }
    }
    diagnostic.push(']');
    diagnostic
}

/// Tests inject an initial wall time while the production clock still advances
/// monotonically throughout one operation, including all post-write checks.
struct OperationClock {
    initial: i64,
    started: Instant,
}
impl OperationClock {
    fn new(initial: i64) -> Self {
        Self {
            initial,
            started: Instant::now(),
        }
    }
    fn now(&self) -> i64 {
        self.initial
            .saturating_add(self.started.elapsed().as_millis().min(i64::MAX as u128) as i64)
    }
}

fn hash(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}

pub(crate) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS generated_image_scope(
        tokenHash TEXT PRIMARY KEY,parentSessionId TEXT NOT NULL,turnId TEXT NOT NULL,
        projectId TEXT NOT NULL,featureId TEXT,agentId TEXT NOT NULL,generation INTEGER NOT NULL,
        permissionSnapshot TEXT NOT NULL,childPermission TEXT NOT NULL,createdAt INTEGER NOT NULL,
        expiresAt INTEGER NOT NULL,revokedAt INTEGER,hostPid INTEGER NOT NULL DEFAULT 0,
        hostStarted INTEGER NOT NULL DEFAULT 0,hostPort INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS generated_image_scope_agent ON generated_image_scope(parentSessionId,agentId,generation);
        CREATE TABLE IF NOT EXISTS generated_image_artifact(
        artifactRef TEXT PRIMARY KEY,parentSessionId TEXT NOT NULL,turnId TEXT NOT NULL,
        projectId TEXT NOT NULL,featureId TEXT,producerAgentId TEXT,producerGeneration INTEGER,
        filePath TEXT NOT NULL,fileIdentity TEXT NOT NULL,sha256 TEXT NOT NULL,byteSize INTEGER NOT NULL,
        mime TEXT NOT NULL,width INTEGER,height INTEGER,createdAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL);")
        .map_err(|error| error.to_string())?;
    let mut stmt = conn
        .prepare("PRAGMA table_info(generated_image_scope)")
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|e| e.to_string())?;
    for column in ["hostPid", "hostStarted", "hostPort"] {
        if !columns.contains(column) {
            conn.execute_batch(&format!(
                "ALTER TABLE generated_image_scope ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"
            ))
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Scope {
    session: String,
    turn: String,
    project: String,
    feature: Option<String>,
    agent: Option<String>,
    generation: Option<u64>,
    permission: String,
    child_permission: Option<String>,
}

/// Authority is fixed only in the host. SQLite and child argv are not a replacement.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct HostScope {
    scope: Scope,
    expires_at: i64,
    requires_parent_turn: bool,
    parent_permission: super::platform_agent::ParentPermissionSnapshot,
    parent_cli: Option<String>,
}

/// Keep this lease with the corresponding DispatchConfig. Its environment may
/// enter only the CLI and that CLI's built-in workbench MCP, never model args.
pub(crate) struct ChildScopeLease {
    token: String,
    database: PathBuf,
}
impl ChildScopeLease {
    pub(crate) fn token(&self) -> &str {
        &self.token
    }

    pub(crate) fn environment(&self) -> BTreeMap<String, String> {
        BTreeMap::from([(TOKEN_ENV.into(), self.token.clone())])
    }

    /// Store only on the live host. JSON/argv in the child is never the source of grants.
    pub(crate) fn bind_capabilities(&self, manifest: Value) -> Result<(), String> {
        if manifest.to_string().len() > 256 * 1024 || !live_token(&self.token) {
            return Err(scope_denied("capabilities_bind"));
        }
        let mut manifests = child_capabilities().lock().map_err(|_| DENIED)?;
        if manifests.insert(hash(self.token.as_bytes()), manifest).is_some() {
            return Err(scope_denied("capabilities_already_bound"));
        }
        Ok(())
    }

    pub(crate) fn bind_cancel(
        &self,
        signal: tokio::sync::watch::Receiver<bool>,
    ) -> Result<(), String> {
        let mut leases = live_leases().lock().map_err(|_| DENIED.to_string())?;
        let entry = leases.get_mut(&hash(self.token.as_bytes())).ok_or(DENIED)?;
        if *signal.borrow() || signal.has_changed().is_err() {
            return Err(DENIED.into());
        }
        *entry = Some(signal);
        Ok(())
    }
}
impl Drop for ChildScopeLease {
    fn drop(&mut self) {
        if let Ok(mut scopes) = host_scopes().lock() { scopes.remove(&hash(self.token.as_bytes())); }
        if let Ok(mut manifests) = child_capabilities().lock() {
            manifests.remove(&hash(self.token.as_bytes()));
        }
        if let Ok(mut active) = live_leases().lock() {
            active.remove(&hash(self.token.as_bytes()));
        }
        if let Ok(conn) =
            Connection::open_with_flags(&self.database, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        {
            let _ = conn.busy_timeout(std::time::Duration::from_secs(5));
            let _ = conn.execute("UPDATE generated_image_scope SET revokedAt=?2 WHERE tokenHash=?1 AND revokedAt IS NULL",
                params![hash(self.token.as_bytes()), crate::models::now_ms()]);
        }
    }
}

/// Ordinary native CLI parents have no platform lifecycle row. Their actual
/// reserved turn is supplied by the host and the live lease expires with it.
pub(crate) fn issue_parent_scope(
    data_dir: &Path,
    parent_session: &str,
    turn_id: &str,
    project_id: &str,
    feature_id: Option<&str>,
    parent: &super::platform_agent::ParentPermissionSnapshot,
) -> Result<ChildScopeLease, String> {
    issue_scope(
        data_dir,
        parent_session,
        turn_id,
        "",
        0,
        project_id,
        feature_id,
        "",
        Some((parent, None)),
    )
}

/// Host-only issuance. `turn_id` is the actual reserved parent turn, never a
/// value accepted from a tool argument. Platform turns may supply their user id.
pub(crate) fn issue_child_scope(
    data_dir: &Path,
    parent_session: &str,
    turn_id: &str,
    agent_id: &str,
    generation: u64,
    project_id: &str,
    feature_id: Option<&str>,
    child_permission: &str,
    cli: &str,
    parent: &super::platform_agent::ParentPermissionSnapshot,
) -> Result<ChildScopeLease, String> {
    if turn_id.is_empty() || agent_id.is_empty() || generation == 0 || generation > i64::MAX as u64
    {
        return Err(DENIED.into());
    }
    if !matches!(
        child_permission,
        "default" | "plan" | "readonly" | "agent" | "auto" | "full"
    ) {
        return Err(DENIED.into());
    }
    issue_scope(
        data_dir,
        parent_session,
        turn_id,
        agent_id,
        generation,
        project_id,
        feature_id,
        child_permission,
        Some((parent, Some(cli))),
    )
}

fn issue_scope(
    data_dir: &Path,
    parent_session: &str,
    turn_id: &str,
    agent_id: &str,
    generation: u64,
    project_id: &str,
    feature_id: Option<&str>,
    child_permission: &str,
    authority: Option<(
        &super::platform_agent::ParentPermissionSnapshot,
        Option<&str>,
    )>,
) -> Result<ChildScopeLease, String> {
    if [parent_session, turn_id, project_id]
        .iter()
        .any(|value| value.is_empty() || value.len() > 512 || value.chars().any(char::is_control))
    {
        return Err(DENIED.into());
    }
    let conn = Connection::open_with_flags(
        data_dir.join("db/workbench.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
    )
    .map_err(|_| DENIED.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    ensure_schema(&conn)?;
    let host = host_broker()?;
    let token = format!(
        "{}{}.{:x}.{:x}.{:x}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple(),host.pid,host.started,host.port
    );
    let lease = ChildScopeLease {
        token,
        database: data_dir.join("db/workbench.db"),
    };
    issue_with_authority_on(
        &conn,
        &lease.token,
        parent_session,
        turn_id,
        agent_id,
        generation,
        project_id,
        feature_id,
        child_permission,
        crate::models::now_ms(),
        authority,
    )?;
    Ok(lease)
}

#[cfg(test)]
fn issue_on(
    conn: &Connection,
    token: &str,
    session: &str,
    turn: &str,
    agent: &str,
    generation: u64,
    project: &str,
    feature: Option<&str>,
    child_permission: &str,
    now: i64,
) -> Result<(), String> {
    issue_with_authority_on(
        conn,
        token,
        session,
        turn,
        agent,
        generation,
        project,
        feature,
        child_permission,
        now,
        None,
    )
}

fn issue_with_authority_on(
    conn: &Connection,
    token: &str,
    session: &str,
    turn: &str,
    agent: &str,
    generation: u64,
    project: &str,
    feature: Option<&str>,
    child_permission: &str,
    now: i64,
    authority: Option<(
        &super::platform_agent::ParentPermissionSnapshot,
        Option<&str>,
    )>,
) -> Result<(), String> {
    let current: (Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT projectId,featureId,permissionMode FROM session WHERE id=?1",
            [session],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| DENIED)?;
    if current.0.as_deref() != Some(project) || current.1.as_deref() != feature {
        return Err(DENIED.into());
    }
    let parent_permission = match authority {
        Some((parent, _)) => parent.clone(),
        // 未知或历史遗留的权限串不阻断签发：本函数只冻结宿主作用域，父权限的有效性
        // 由 scope_for / ParentPermissionSnapshot::recheck 在使用时重新核对并 fail-closed
        // （CR-141 起的既有语义，cr141 用例以 future-mode 覆盖该分支）。
        None => super::platform_agent::ParentPermissionSnapshot::capture(conn, session, None)
            .unwrap_or_else(|_| super::platform_agent::ParentPermissionSnapshot {
                runner: conn
                    .query_row("SELECT runner FROM session WHERE id=?1", [session], |row| {
                        row.get(0)
                    })
                    .unwrap_or_else(|_| "platform".into()),
                stored_permission: current.2.clone(),
                effective_permission: current.2.clone().unwrap_or_default(),
            }),
    };
    let parent_cli = authority.and_then(|(_, cli)| cli.map(str::to_string));
    let permission_snapshot = match authority {
        Some((parent, cli)) => {
            parent.recheck(conn, session)?;
            if let Some(cli) = cli {
                super::subagent::require_current_cli_permission(
                    conn,
                    session,
                    cli,
                    child_permission,
                    parent,
                )?;
            }
            json!({"version":1,"runner":parent.runner,"stored":parent.stored_permission,
                "effective":parent.effective_permission,"cli":cli})
            .to_string()
        }
        None => current.2.unwrap_or_default(),
    };
    let host = host_broker()?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE generated_image_scope SET revokedAt=?3 WHERE parentSessionId=?1 AND agentId=?2 AND revokedAt IS NULL",
        params![session, agent, now]).map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO generated_image_scope(tokenHash,parentSessionId,turnId,projectId,featureId,agentId,generation,permissionSnapshot,childPermission,createdAt,expiresAt,hostPid,hostStarted,hostPort)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        params![hash(token.as_bytes()),session,turn,project,feature,agent,generation as i64,permission_snapshot,child_permission,now,now.saturating_add(TTL_MS),host.pid,host.started,host.port])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    let frozen = HostScope {
        scope: Scope {
            session:session.into(),turn:turn.into(),project:project.into(),feature:feature.map(str::to_string),
            agent:(!agent.is_empty()).then(||agent.to_string()), generation:(generation > 0).then_some(generation),
            permission:permission_snapshot,child_permission:(!child_permission.is_empty()).then(||child_permission.to_string()),
        },
        expires_at:now.saturating_add(TTL_MS),
        requires_parent_turn:authority.is_some_and(|(parent,_)|parent.runner == "cli"),
        parent_permission,
        parent_cli,
    };
    host_scopes().lock().map_err(|_|DENIED)?.insert(hash(token.as_bytes()),frozen);
    live_leases()
        .lock()
        .map_err(|_| DENIED.to_string())?
        .insert(hash(token.as_bytes()), None);
    Ok(())
}

fn recheck_scope_lease(conn: &Connection, token_hash: &str, now: i64) -> Result<(), String> {
    let valid: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM generated_image_scope
             WHERE tokenHash=?1 AND revokedAt IS NULL AND expiresAt>?2)",
            params![token_hash, now],
            |row| row.get(0),
        )
        .map_err(|_| scope_denied("scope_sql_row"))?;
    if !valid {
        return Err(scope_denied("scope_row_missing"));
    }
    Ok(())
}

fn scope_for(
    conn: &Connection,
    ctx: &ToolContext,
    token: Option<&str>,
    now: i64,
) -> Result<Scope, String> {
    let clock = OperationClock::new(now);
    let project = ctx
        .project_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| scope_denied("scope_project_missing"))?;
    let leased = token.filter(|token| !token.is_empty());
    let token_hash = leased.map(|token| hash(token.as_bytes()));
    let mut frozen_host_scope = None;
    let scope = if let Some(token) = leased {
        let value: Option<(Scope, u32, u64, u16)> = conn.query_row(
            "SELECT parentSessionId,turnId,projectId,featureId,NULLIF(agentId,''),CASE WHEN generation>0 THEN generation END,
                permissionSnapshot,NULLIF(childPermission,''),hostPid,hostStarted,hostPort FROM generated_image_scope
             WHERE tokenHash=?1 AND revokedAt IS NULL AND expiresAt>?2", params![token_hash.as_deref(), now],
            |row| Ok((Scope { session: row.get(0)?, turn: row.get(1)?, project: row.get(2)?, feature: row.get(3)?,
                agent: row.get(4)?, generation: row.get(5)?, permission: row.get(6)?, child_permission: row.get(7)? },
                row.get(8)?,row.get(9)?,row.get(10)?)))
            .optional().map_err(|_| scope_denied("scope_sql_row"))?;
        let (scope, pid, started, port) = value.ok_or_else(|| scope_denied("scope_row_missing"))?;
        verify_live_host(token, pid, started, port)?;
        let frozen = fetch_host_scope(token, port)?;
        if frozen.scope != scope || frozen.expires_at <= clock.now() {
            return Err(scope_denied("scope_host_mismatch"));
        }
        frozen_host_scope = Some(frozen);
        scope
    } else {
        let session = ctx
            .session_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| scope_denied("scope_session_missing"))?;
        let turn: String = conn.query_row("SELECT turnId FROM platform_turn_lifecycle WHERE sessionId=?1 AND state='accepted' AND ownerEpoch=?2",
            params![session, super::platform_turn_lifecycle::owner_epoch()], |row| row.get(0)).map_err(|_| scope_denied("scope_sql_turn"))?;
        let permission: Option<String> = conn
            .query_row(
                "SELECT permissionMode FROM session WHERE id=?1",
                [session],
                |row| row.get(0),
            )
            .map_err(|_| scope_denied("scope_sql_permission"))?;
        Scope {
            session: session.into(),
            turn,
            project: project.into(),
            feature: ctx.execution_feature_id.clone(),
            agent: None,
            generation: None,
            permission: permission.unwrap_or_default(),
            child_permission: None,
        }
    };
    if scope.project != project
        || scope.feature != ctx.execution_feature_id
        || ctx
            .session_id
            .as_deref()
            .is_some_and(|session| session != scope.session)
    {
        return Err(scope_denied("scope_ctx_mismatch"));
    }
    let current: (Option<String>, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT projectId,featureId,permissionMode FROM session WHERE id=?1",
            [&scope.session],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| scope_denied("scope_sql_session"))?;
    if current.0.as_deref() != Some(scope.project.as_str()) || current.1 != scope.feature {
        return Err(scope_denied("scope_session_mismatch"));
    }
    let (parent, cli) = scope_authority(conn, &scope).map_err(|error| {
        if error == DENIED {
            scope_denied("authority")
        } else {
            error
        }
    })?;
    if let Some(frozen) = frozen_host_scope.as_ref() {
        if frozen.parent_permission != parent || frozen.parent_cli != cli {
            return Err(scope_denied("scope_host_authority_mismatch"));
        }
    }
    parent.recheck(conn, &scope.session)?;
    if let Some(cli) = cli.as_deref() {
        let permission = scope
            .child_permission
            .as_deref()
            .ok_or_else(|| scope_denied("scope_child_permission_missing"))?;
        super::subagent::require_current_cli_permission(
            conn,
            &scope.session,
            cli,
            permission,
            &parent,
        )?;
    }
    // Platform parents have a durable accepted turn. Native CLI parents use the
    // host lease lifetime; they cannot be inferred from a latest-message query.
    let runner: String = conn
        .query_row(
            "SELECT runner FROM session WHERE id=?1",
            [&scope.session],
            |r| r.get(0),
        )
        .map_err(|_| scope_denied("scope_sql_runner"))?;
    if runner == "platform" {
        let live: bool = if leased.is_some() {
            conn.query_row("SELECT EXISTS(SELECT 1 FROM platform_turn_lifecycle WHERE sessionId=?1 AND turnId=?2 AND state='accepted')",
                params![scope.session, scope.turn], |r| r.get(0)).map_err(|_| scope_denied("scope_sql_live"))?
        } else {
            conn.query_row("SELECT EXISTS(SELECT 1 FROM platform_turn_lifecycle WHERE sessionId=?1 AND turnId=?2 AND state='accepted' AND ownerEpoch=?3)",
                params![scope.session, scope.turn, super::platform_turn_lifecycle::owner_epoch()], |r| r.get(0)).map_err(|_| scope_denied("scope_sql_live"))?
        };
        #[cfg(not(test))]
        let running = leased.is_some()
            || super::chat::image_scope_cancel(&scope.session, &scope.turn)
                .is_some_and(|signal| !*signal.borrow() && signal.has_changed().is_ok());
        // Isolated unit fixtures make accepted state explicit without a global
        // desktop run. Production additionally checks the host's exact live turn.
        #[cfg(test)]
        let running = true;
        if !live || !running {
            return Err(scope_denied("scope_live"));
        }
    } else if runner != "cli" || leased.is_none() {
        return Err(scope_denied("scope_cli_lease"));
    }
    // Even a successful 204 cannot authorize a lease revoked or expired during
    // the bounded live RPC or the subsequent authority checks.
    if let Some(token_hash) = token_hash.as_deref() {
        recheck_scope_lease(conn, token_hash, clock.now())?;
    }
    Ok(scope)
}

fn environment_token() -> Option<String> {
    #[cfg(test)]
    if let Some(token) = TEST_SCOPE_TOKEN.with(|token| token.borrow().clone()) {
        return Some(token);
    }
    std::env::var(TOKEN_ENV)
        .ok()
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
thread_local! {
    static TEST_SCOPE_TOKEN: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn with_test_scope_token<T>(token: &str, run: impl FnOnce() -> T) -> T {
    struct Restore(Option<String>);
    impl Drop for Restore {
        fn drop(&mut self) { TEST_SCOPE_TOKEN.with(|token| *token.borrow_mut() = self.0.take()); }
    }
    let _restore = Restore(TEST_SCOPE_TOKEN.with(|value| value.replace(Some(token.to_string()))));
    run()
}

pub(super) fn requires_scope(ctx: &ToolContext) -> bool {
    ctx.project_id.is_some() || has_scope_environment()
}

pub(super) fn has_scope_environment() -> bool {
    environment_token().is_some()
}

pub(super) struct GenerationAuthorization {
    scope: Scope,
    token: Option<String>,
}

/// Register only the paths returned by the real image service; callers cannot
/// reach this function through a tool schema or register a model-supplied path.
pub(super) fn register_generated(
    ctx: &ToolContext,
    images: &[super::image_gen::ImageArtifact],
    authorization: &GenerationAuthorization,
) -> Result<Vec<Value>, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    register_for_scope(
        conn,
        ctx,
        images,
        authorization.token.as_deref(),
        crate::models::now_ms(),
        Some(&authorization.scope),
    )
}
#[cfg(test)]
fn register_on(
    conn: &Connection,
    ctx: &ToolContext,
    images: &[super::image_gen::ImageArtifact],
    token: Option<&str>,
    now: i64,
) -> Result<Vec<Value>, String> {
    register_for_scope(conn, ctx, images, token, now, None)
}

fn register_for_scope(
    conn: &Connection,
    ctx: &ToolContext,
    images: &[super::image_gen::ImageArtifact],
    token: Option<&str>,
    now: i64,
    original: Option<&Scope>,
) -> Result<Vec<Value>, String> {
    let clock = OperationClock::new(now);
    ensure_schema(conn)?;
    let scope = scope_for(conn, ctx, token, clock.now())?;
    if original.is_some_and(|saved| saved != &scope) {
        return Err(DENIED.into());
    }
    if images.is_empty() {
        return Err("IMAGE_ARTIFACT_MISSING: 生图服务未返回可核验文件".into());
    }
    ensure_enabled(conn, "workbench.generate_image")?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for image in images {
        let source = RootedPath::new(
            ctx.data_dir.to_str().ok_or(DENIED)?,
            &image.file_path,
            false,
        )?;
        let file = source.read()?;
        reject_hardlink(&file)?;
        let identity = guard::identity(&file)?;
        let bytes = read_bytes(&file, MAX_BYTES)?;
        let actual = super::image_gen::inspect_artifact_bytes(&bytes, &image.file_path)?;
        if &actual != image {
            return Err("IMAGE_ARTIFACT_SOURCE_CHANGED: 生成文件已经变化".into());
        }
        source.verify()?;
        if guard::identity(&source.read()?)? != identity {
            return Err("IMAGE_ARTIFACT_SOURCE_CHANGED".into());
        }
        ensure_current_scope(conn, ctx, token, clock.now(), &scope)?;
        ensure_enabled(conn, "workbench.generate_image")?;
        let reference = format!("image-{}", uuid::Uuid::new_v4().simple());
        tx.execute("INSERT INTO generated_image_artifact(artifactRef,parentSessionId,turnId,projectId,featureId,producerAgentId,producerGeneration,
            filePath,fileIdentity,sha256,byteSize,mime,width,height,createdAt,expiresAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![reference,scope.session,scope.turn,scope.project,scope.feature,scope.agent,scope.generation.map(|n|n as i64),
                source.path.to_string_lossy(),identity,actual.sha256,actual.byte_size as i64,actual.mime,actual.width,actual.height,clock.now(),clock.now().saturating_add(TTL_MS)])
            .map_err(|e| e.to_string())?;
        let mut value = serde_json::to_value(&actual).map_err(|e| e.to_string())?;
        value["filePath"] = json!(display_path(&actual.file_path));
        value["artifactRef"] = json!(reference);
        result.push(value);
    }
    ensure_current_scope(conn, ctx, token, clock.now(), &scope)?;
    ensure_enabled(conn, "workbench.generate_image")?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn ensure_current_scope(
    conn: &Connection,
    ctx: &ToolContext,
    token: Option<&str>,
    now: i64,
    initial: &Scope,
) -> Result<(), String> {
    if &scope_for(conn, ctx, token, now)? != initial {
        return Err(DENIED.into());
    }
    Ok(())
}

struct Artifact {
    reference: String,
    scope: Scope,
    path: String,
    identity: String,
    digest: String,
    size: u64,
    mime: String,
    width: Option<u32>,
    height: Option<u32>,
}
fn resolve(
    conn: &Connection,
    scope: &Scope,
    reference: &str,
    now: i64,
) -> Result<Artifact, String> {
    if reference.len() != 38
        || !reference.starts_with("image-")
        || !reference[6..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(DENIED.into());
    }
    let value: Option<Artifact> = conn.query_row("SELECT parentSessionId,turnId,projectId,featureId,producerAgentId,producerGeneration,
        filePath,fileIdentity,sha256,byteSize,mime,width,height FROM generated_image_artifact WHERE artifactRef=?1 AND expiresAt>?2",
        params![reference,now], |r| Ok(Artifact { reference:reference.into(), scope:Scope { session:r.get(0)?,turn:r.get(1)?,project:r.get(2)?,feature:r.get(3)?,
            agent:r.get(4)?,generation:r.get(5)?,permission:String::new(),child_permission:None },path:r.get(6)?,identity:r.get(7)?,digest:r.get(8)?,size:r.get(9)?,
            mime:r.get(10)?,width:r.get(11)?,height:r.get(12)? })).optional().map_err(|_| DENIED)?;
    let value = value.ok_or(DENIED)?;
    if value.scope.session != scope.session
        || value.scope.turn != scope.turn
        || value.scope.project != scope.project
        || value.scope.feature != scope.feature
        || scope.agent.is_some()
            && (value.scope.agent != scope.agent || value.scope.generation != scope.generation)
    {
        return Err(DENIED.into());
    }
    Ok(value)
}
fn read_bytes(file: &File, max: u64) -> Result<Vec<u8>, String> {
    if file.metadata().map_err(|e| e.to_string())?.len() > max {
        return Err("IMAGE_ARTIFACT_TOO_LARGE".into());
    }
    let mut bytes = Vec::new();
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max {
        return Err("IMAGE_ARTIFACT_TOO_LARGE".into());
    }
    Ok(bytes)
}
fn verified_bytes(ctx: &ToolContext, artifact: &Artifact) -> Result<Vec<u8>, String> {
    let source = RootedPath::new(ctx.data_dir.to_str().ok_or(DENIED)?, &artifact.path, false)?;
    let file = source.read()?;
    reject_hardlink(&file)?;
    if guard::identity(&file)? != artifact.identity {
        return Err("IMAGE_ARTIFACT_SOURCE_CHANGED".into());
    }
    let bytes = read_bytes(&file, MAX_BYTES)?;
    if bytes.len() as u64 != artifact.size || hash(&bytes) != artifact.digest {
        return Err("IMAGE_ARTIFACT_SOURCE_CHANGED".into());
    }
    source.verify()?;
    if guard::identity(&source.read()?)? != artifact.identity {
        return Err("IMAGE_ARTIFACT_SOURCE_CHANGED".into());
    }
    Ok(bytes)
}
fn metadata(artifact: &Artifact) -> Value {
    json!({"artifactRef":artifact.reference,"filePath":display_path(&artifact.path),"mime":artifact.mime,"byteSize":artifact.size,
        "width":artifact.width,"height":artifact.height,"sha256":artifact.digest,"source":"workbench.generate_image","verified":true})
}

pub(super) fn display_path(path: &str) -> String {
    match path.strip_prefix(r"\\?\UNC\") {
        Some(tail) => format!(r"\\{tail}"),
        None => path.strip_prefix(r"\\?\").unwrap_or(path).to_owned(),
    }
}

fn ensure_enabled(conn: &Connection, registry: &str) -> Result<(), String> {
    let enabled = super::ai_tools::workbench_master_enabled(conn)
        .map_err(|_| "AI 工作台工具开关不可核验".to_string())?;
    if !enabled {
        return Err("AI 工作台工具已在设置中停用".into());
    }
    let image_enabled: Option<i64> = conn
        .query_row(
            "SELECT enabled FROM image_gen_config WHERE id='default'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "图片生成开关不可核验".to_string())?;
    if image_enabled.is_some_and(|value| value != 1) {
        return Err("图片生成能力已撤销".into());
    }
    if !super::ai_tools::tool_enabled(conn, "workbench.generate_image")
        || !super::ai_tools::tool_enabled(conn, registry)
    {
        return Err("图片产物工具已撤销".into());
    }
    Ok(())
}

pub(super) fn settings_enabled(conn: &Connection, registry: &str) -> bool {
    ensure_enabled(conn, registry).is_ok()
}
pub(crate) fn read(ctx: &ToolContext, args: &Value) -> Result<Value, String> {
    let token = environment_token();
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    read_on(conn, ctx, args, token.as_deref(), crate::models::now_ms())
}
fn read_on(
    conn: &Connection,
    ctx: &ToolContext,
    args: &Value,
    token: Option<&str>,
    now: i64,
) -> Result<Value, String> {
    let clock = OperationClock::new(now);
    let reference = args["artifactRef"].as_str().ok_or(DENIED)?;
    let scope = scope_for(conn, ctx, token, clock.now())?;
    ensure_enabled(conn, "workbench.image_artifact_read")?;
    let artifact = resolve(conn, &scope, reference, clock.now())?;
    verified_bytes(ctx, &artifact)?;
    ensure_current_scope(conn, ctx, token, clock.now(), &scope)?;
    ensure_enabled(conn, "workbench.image_artifact_read")?;
    resolve(conn, &scope, reference, clock.now())?;
    Ok(metadata(&artifact))
}

/// An MCP image block is attached only after the same live-reference check;
/// never interpret an arbitrary tool JSON `filePath` as an image capability.
pub(crate) fn mcp_content(ctx: &ToolContext, value: &Value) -> Result<Vec<Value>, String> {
    let token = environment_token();
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    mcp_content_on(conn, ctx, value, token.as_deref(), crate::models::now_ms())
}

pub(super) fn mcp_content_on(
    conn: &Connection,
    ctx: &ToolContext,
    value: &Value,
    token: Option<&str>,
    now: i64,
) -> Result<Vec<Value>, String> {
    use base64::Engine;
    let clock = OperationClock::new(now);
    let scope = scope_for(conn, ctx, token, clock.now())?;
    ensure_enabled(conn, "workbench.image_artifact_read")?;
    let artifact = resolve(
        conn,
        &scope,
        value["artifactRef"].as_str().ok_or(DENIED)?,
        clock.now(),
    )?;
    let mut content = vec![json!({"type":"text","text":metadata(&artifact).to_string()})];
    let bytes = verified_bytes(ctx, &artifact)?;
    if bytes.len() as u64 <= MAX_PREVIEW_BYTES {
        content.push(json!({"type":"image","mimeType":artifact.mime,"data":base64::engine::general_purpose::STANDARD.encode(bytes)}));
    } else {
        content.push(
            json!({"type":"text","text":"图片已核验，超过8MiB内联预览上限；可导出后查看原件。"}),
        );
    }
    ensure_current_scope(conn, ctx, token, clock.now(), &scope)?;
    ensure_enabled(conn, "workbench.image_artifact_read")?;
    resolve(conn, &scope, &artifact.reference, clock.now())?;
    Ok(content)
}

fn safe_relative(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.len() > 4096
        || path.contains(['\\', ':', '\0'])
        || Path::new(path).is_absolute()
        || Path::new(path)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("PATH_ESCAPE".into());
    }
    for part in path.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part.ends_with(['.', ' '])
            || part.is_empty()
            || matches!(
                stem.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || ["COM", "LPT"].iter().any(|p| {
                stem.strip_prefix(p)
                    .is_some_and(|n| n.len() == 1 && matches!(n.as_bytes()[0], b'1'..=b'9'))
            })
        {
            return Err("PATH_DEVICE_OR_STREAM".into());
        }
    }
    Ok(())
}
fn ensure_export_allowed(conn: &Connection, scope: &Scope, trusted: bool) -> Result<(), String> {
    ensure_write_allowed(conn, scope, trusted)?;
    ensure_enabled(conn, "workbench.image_artifact_export")?;
    Ok(())
}

fn ensure_write_allowed(conn: &Connection, scope: &Scope, trusted: bool) -> Result<(), String> {
    // Both authorities apply: a more permissive child can never erase a
    // readonly parent or the parent's trusted single-use approval requirement.
    let (authority, _) = scope_authority(conn, scope)?;
    for (mode, parent) in std::iter::once((authority.effective_permission.as_str(), true))
        .chain(scope.child_permission.as_deref().map(|mode| (mode, false)))
    {
        let platform = mode.starts_with("platform:") || parent && authority.runner == "platform";
        let mode = mode.strip_prefix("platform:").unwrap_or(mode);
        if matches!(mode, "plan" | "readonly")
            || !matches!(mode, "" | "default" | "limited" | "agent" | "auto" | "full")
        {
            return Err("PERMISSION_MODE_DENIED".into());
        }
        if !trusted && (mode == "limited" || platform && mode != "full") {
            return Err("PERMISSION_APPROVAL_REQUIRED".into());
        }
    }
    Ok(())
}

fn scope_authority(
    conn: &Connection,
    scope: &Scope,
) -> Result<
    (
        super::platform_agent::ParentPermissionSnapshot,
        Option<String>,
    ),
    String,
> {
    use super::platform_agent::ParentPermissionSnapshot;
    if scope.permission.starts_with('{') {
        let value: Value = serde_json::from_str(&scope.permission).map_err(|_| DENIED)?;
        if value["version"] != 1 {
            return Err(DENIED.into());
        }
        let runner = value["runner"].as_str().ok_or(DENIED)?;
        let stored = match &value["stored"] {
            Value::Null => None,
            Value::String(value) => Some(value.as_str()),
            _ => return Err(DENIED.into()),
        };
        let effective = value["effective"].as_str().ok_or(DENIED)?;
        let cli = match &value["cli"] {
            Value::Null => None,
            Value::String(value) if matches!(value.as_str(), "codex" | "claude" | "grok") => {
                Some(value.clone())
            }
            _ => return Err(DENIED.into()),
        };
        let authority = ParentPermissionSnapshot::from_values(runner, stored, Some(effective))?;
        return Ok((authority, cli));
    }
    let authority = ParentPermissionSnapshot::capture(conn, &scope.session, None)?;
    if authority.stored_permission.as_deref().unwrap_or_default() != scope.permission {
        return Err(DENIED.into());
    }
    Ok((authority, None))
}

/// The inherited token narrows every built-in workbench call. It never lends
/// the child a parent's session_id, files, history or extra directory grants.
pub(super) fn authorize_stdio_tool(
    ctx: &ToolContext,
    write: bool,
    proposal_only: bool,
) -> Result<(), String> {
    let Some(token) = environment_token() else {
        return Ok(());
    };
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    authorize_stdio_tool_on(
        conn,
        ctx,
        &token,
        write,
        proposal_only,
        crate::models::now_ms(),
    )
}

pub(super) fn inherited_authority_on(
    conn: &Connection,
    ctx: &ToolContext,
) -> Result<
    Option<(
        super::platform_agent::ParentPermissionSnapshot,
        Option<String>,
        String,
    )>,
    String,
> {
    let Some(token) = environment_token() else {
        return Ok(None);
    };
    let scope = scope_for(conn, ctx, Some(&token), crate::models::now_ms())?;
    let (parent, _) = scope_authority(conn, &scope)?;
    Ok(Some((parent, scope.child_permission, scope.session)))
}

/// 校验宿主签发的搜索范围快照仍绑定当前 ChildScope、父会话与代次。
/// 搜索快照只扩大经过宿主签发的只读根目录，不能脱离图片/工具 ChildScope 独立授权。
pub(crate) fn verify_search_scope_identity(
    conn: &Connection,
    ctx: &ToolContext,
    snapshot: &Value,
) -> Result<(), String> {
    let token = environment_token().ok_or_else(|| scope_denied("search_scope_token"))?;
    verify_search_scope_with_token_on(conn, ctx, snapshot, &token)
}

fn verify_search_scope_with_token_on(conn: &Connection, ctx: &ToolContext, snapshot: &Value, token: &str) -> Result<(), String> {
    let scope = scope_for(conn, ctx, Some(&token), crate::models::now_ms())?;
    let parent = snapshot
        .get("parentSessionId")
        .and_then(Value::as_str)
        .ok_or_else(|| scope_denied("search_scope_parent"))?;
    let project = snapshot
        .get("projectId")
        .and_then(Value::as_str)
        .ok_or_else(|| scope_denied("search_scope_project"))?;
    let agent = snapshot
        .get("agentId")
        .and_then(Value::as_str)
        .ok_or_else(|| scope_denied("search_scope_agent"))?;
    let generation = snapshot
        .get("generation")
        .and_then(Value::as_u64)
        .ok_or_else(|| scope_denied("search_scope_generation"))?;
    let permission = snapshot
        .get("permission")
        .and_then(Value::as_str)
        .ok_or_else(|| scope_denied("search_scope_permission"))?;
    if scope.session != parent
        || scope.project != project
        || snapshot["turnId"].as_str() != Some(scope.turn.as_str())
        || snapshot["featureId"].as_str() != scope.feature.as_deref()
        || scope.agent.as_deref() != Some(agent)
        || scope.generation != Some(generation)
        || scope.child_permission.as_deref() != Some(permission)
    {
        return Err(scope_denied("search_scope_identity"));
    }
    Ok(())
}

/// Fetch the immutable host declaration after rechecking the live token, parent turn,
/// current CLI permission, project and generation. Legacy leases have no declaration.
pub(crate) fn child_capabilities_on(
    conn: &Connection,
    ctx: &ToolContext,
) -> Result<Option<Value>, String> {
    let Some(token) = environment_token() else { return Ok(None) };
    child_capabilities_with_token_on(conn, ctx, &token)
}

fn child_capabilities_with_token_on(conn: &Connection, ctx: &ToolContext, token: &str) -> Result<Option<Value>, String> {
    let scope = scope_for(conn, ctx, Some(&token), crate::models::now_ms())?;
    if scope.agent.is_none() { return Ok(None) }
    let port: u16 = conn.query_row(
        "SELECT hostPort FROM generated_image_scope WHERE tokenHash=?1 AND revokedAt IS NULL",
        [hash(token.as_bytes())], |row| row.get(0),
    ).map_err(|_| scope_denied("capabilities_lease"))?;
    let response = ureq::AgentBuilder::new().try_proxy_from_env(false).redirects(0)
        .timeout_connect(Duration::from_secs(2)).timeout_read(Duration::from_secs(5)).build()
        .get(&format!("http://127.0.0.1:{port}/image-scope/capabilities"))
        .set("Authorization", &format!("Bearer {token}"))
        .call().map_err(|_| scope_denied("capabilities_host"))?;
    let mut bytes = Vec::new();
    response.into_reader().take(256 * 1024 + 1).read_to_end(&mut bytes)
        .map_err(|_| scope_denied("capabilities_read"))?;
    if bytes.len() > 256 * 1024 { return Err(scope_denied("capabilities_size")) }
    let envelope: Value = serde_json::from_slice(&bytes)
        .map_err(|_| scope_denied("capabilities_json"))?;
    let Some(manifest) = envelope.get("manifest").filter(|value| !value.is_null()).cloned() else {
        return Ok(None);
    };
    verify_search_scope_with_token_on(conn, ctx, &manifest["searchScope"], token)?;
    recheck_scope_lease(conn, &hash(token.as_bytes()), crate::models::now_ms())?;
    Ok(Some(manifest))
}

pub(crate) fn authorize_host_tool_on(
    conn: &Connection,
    ctx: &ToolContext,
    token: &str,
    parent: &super::platform_agent::ParentPermissionSnapshot,
    child: Option<(&str, u64, &str)>,
    write: bool,
) -> Result<(), String> {
    let scope = scope_for(conn, ctx, Some(token), crate::models::now_ms())?;
    let (current, _) = scope_authority(conn, &scope)?;
    if &current != parent
        || child.is_some_and(|(agent, generation, permission)| {
            scope.agent.as_deref() != Some(agent)
                || scope.generation != Some(generation)
                || scope.child_permission.as_deref() != Some(permission)
        })
    {
        return Err(DENIED.into());
    }
    if write {
        ensure_write_allowed(conn, &scope, true)?;
    }
    Ok(())
}

fn authorize_stdio_tool_on(
    conn: &Connection,
    ctx: &ToolContext,
    token: &str,
    write: bool,
    proposal_only: bool,
    now: i64,
) -> Result<(), String> {
    let scope = scope_for(conn, ctx, Some(token), now)?;
    if write {
        // Proposals cannot execute their requested side effect. Limited modes
        // may ask, but readonly/plan and unknown modes still cannot file one.
        ensure_write_allowed(conn, &scope, proposal_only)?;
    }
    Ok(())
}

/// Fail before a potentially paid request if its generated output cannot be
/// attributed to the currently authorized run. This is not a generation retry.
pub(super) fn authorize_generate(
    ctx: &ToolContext,
    trusted: bool,
) -> Result<GenerationAuthorization, String> {
    authorize_generate_with_token(ctx, trusted, None)
}

pub(super) fn authorize_generate_with_token(
    ctx: &ToolContext,
    trusted: bool,
    scope_token: Option<&str>,
) -> Result<GenerationAuthorization, String> {
    let token = scope_token.map(str::to_owned).or_else(environment_token);
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    ensure_schema(conn)?;
    let scope = scope_for(conn, ctx, token.as_deref(), crate::models::now_ms())?;
    ensure_write_allowed(conn, &scope, trusted)?;
    ensure_enabled(conn, "workbench.generate_image")?;
    Ok(GenerationAuthorization { scope, token })
}
pub(crate) fn export(ctx: &ToolContext, args: &Value, trusted: bool) -> Result<Value, String> {
    export_with_token(ctx, args, trusted, None)
}

pub(super) fn export_with_token(
    ctx: &ToolContext,
    args: &Value,
    trusted: bool,
    scope_token: Option<&str>,
) -> Result<Value, String> {
    let token = scope_token.map(str::to_owned).or_else(environment_token);
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    export_on(
        conn,
        ctx,
        args,
        trusted,
        token.as_deref(),
        crate::models::now_ms(),
    )
}
fn export_on(
    conn: &Connection,
    ctx: &ToolContext,
    args: &Value,
    trusted: bool,
    token: Option<&str>,
    now: i64,
) -> Result<Value, String> {
    let clock = OperationClock::new(now);
    let target = args["path"].as_str().ok_or("缺少项目内相对path")?;
    safe_relative(target)?;
    let scope = scope_for(conn, ctx, token, clock.now())?;
    ensure_export_allowed(conn, &scope, trusted)?;
    let artifact = resolve(
        conn,
        &scope,
        args["artifactRef"].as_str().ok_or(DENIED)?,
        clock.now(),
    )?;
    let bytes = verified_bytes(ctx, &artifact)?;
    let root = project_root(conn, &scope)?;
    let rooted = RootedPath::new(&root, target, true)?;
    protect_target(conn, ctx, &scope, &rooted.path)?;
    let mut output = guard::exclusive(&rooted.path, true)?;
    let write = (|| -> Result<(), String> {
        rooted.verify()?;
        ensure_current_scope(conn, ctx, token, clock.now(), &scope)?;
        ensure_export_allowed(conn, &scope, trusted)?;
        ensure_project_root(conn, &scope, &root)?;
        protect_target(conn, ctx, &scope, &rooted.path)?;
        output.write_all(&bytes).map_err(|e| e.to_string())?;
        output.sync_all().map_err(|e| e.to_string())?;
        rooted.verify()?;
        ensure_current_scope(conn, ctx, token, clock.now(), &scope)?;
        resolve(conn, &scope, &artifact.reference, clock.now())?;
        ensure_export_allowed(conn, &scope, trusted)?;
        ensure_project_root(conn, &scope, &root)?;
        protect_target(conn, ctx, &scope, &rooted.path)?;
        reject_hardlink(&output)?;
        Ok(())
    })();
    if let Err(error) = write {
        // The exclusive handle still names exactly the side effect we created.
        // Path-based cleanup would permit a replacement between close and delete.
        if let Err(cleanup) = discard_created(&output) {
            return Err(format!(
                "IMAGE_ARTIFACT_EXPORT_INCOMPLETE: {error}；清理新文件失败：{cleanup}"
            ));
        }
        return Err(error);
    }
    drop(output);
    let mut value = metadata(&artifact);
    value["exportedPath"] = json!(display_path(&rooted.path.to_string_lossy()));
    value["projectRelativePath"] = json!(target);
    value["overwritten"] = json!(false);
    Ok(value)
}

fn project_root(conn: &Connection, scope: &Scope) -> Result<String, String> {
    conn.query_row(
        "SELECT rootUri FROM project WHERE id=?1",
        [&scope.project],
        |row| row.get(0),
    )
    .map_err(|_| DENIED.into())
}

fn ensure_project_root(conn: &Connection, scope: &Scope, expected: &str) -> Result<(), String> {
    if project_root(conn, scope)? != expected {
        return Err("IMAGE_ARTIFACT_PROJECT_ROOT_CHANGED".into());
    }
    Ok(())
}

fn discard_created(file: &File) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};
        #[link(name = "kernel32")]
        extern "system" {
            fn SetFileInformationByHandle(
                handle: *mut c_void,
                class: i32,
                data: *const c_void,
                size: u32,
            ) -> i32;
        }
        // FileDispositionInfo contains one Windows BOOL. DELETE access is
        // requested by the existing exclusive file helper.
        let delete: i32 = 1;
        if unsafe {
            SetFileInformationByHandle(file.as_raw_handle(), 4, (&delete as *const i32).cast(), 4)
        } == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = file;
        Err("SAFE_PLATFORM_UNAVAILABLE".into())
    }
}

fn protect_target(
    conn: &Connection,
    ctx: &ToolContext,
    scope: &Scope,
    target: &Path,
) -> Result<(), String> {
    let data = fs::canonicalize(&ctx.data_dir).map_err(|_| DENIED)?;
    if super::ai_tools::file_scope::within(target, &data) {
        // Portable demonstration projects are ordinary explicit projects; the
        // private data root and other internal categories are never export roots.
        let demos = data.join("demo-projects");
        if !super::ai_tools::file_scope::within(target, &demos) {
            return Err("PRIVATE_DATA_DENIED".into());
        }
    }
    let mut stmt = conn.prepare("SELECT l.sourceRef,l.sourceKind,l.enabled,COALESCE(g.writeAllowed,0)
        FROM knowledge_library l LEFT JOIN project_library_grant g ON g.libraryId=l.id AND g.projectId=?1").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map([&scope.project], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, bool>(2)?,
                r.get::<_, bool>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (source, source_kind, enabled, write) = row.map_err(|e| e.to_string())?;
        let Ok(root) = fs::canonicalize(&source) else {
            let Ok(lexical) = super::ai_tools::file_scope::lexical_absolute(Path::new(&source))
            else {
                continue;
            };
            if super::ai_tools::file_scope::within(target, &lexical) {
                return Err("KNOWLEDGE_SCOPE_UNVERIFIABLE".into());
            }
            continue;
        };
        if super::ai_tools::file_scope::within(target, &root)
            && (source_kind != "managed-directory" || !enabled || !write)
        {
            return Err("KNOWLEDGE_WRITE_DENIED".into());
        }
    }
    Ok(())
}

fn reject_hardlink(file: &File) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Info {
            attributes: u32,
            created: [u32; 2],
            accessed: [u32; 2],
            written: [u32; 2],
            volume: u32,
            size_hi: u32,
            size_lo: u32,
            links: u32,
            index_hi: u32,
            index_lo: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut Info) -> i32;
        }
        let mut info: Info = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.links != 1
        {
            return Err("FILE_HARDLINK_ALIAS_DENIED".into());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata().map_err(|e| e.to_string())?.nlink() != 1 {
            return Err("FILE_HARDLINK_ALIAS_DENIED".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod scope_diagnostic_tests {
    use super::{format_scope_denied, scope_denied, DENIED};

    #[test]
    fn stages_are_static_redacted_and_preserve_denial_text() {
        for stage in [
            "host_process",
            "authority",
            "live_host_identity",
            "live_host_transport",
            "live_host_status",
            "scope_project_missing",
            "scope_sql_row",
            "scope_row_missing",
            "scope_session_missing",
            "scope_sql_turn",
            "scope_sql_permission",
            "scope_ctx_mismatch",
            "scope_sql_session",
            "scope_session_mismatch",
            "scope_child_permission_missing",
            "scope_sql_runner",
            "scope_sql_live",
            "scope_live",
            "scope_cli_lease",
        ] {
            assert!(stage.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
            assert_eq!(format_scope_denied(stage, false), DENIED);
            let diagnostic = format_scope_denied(stage, true);
            assert_eq!(diagnostic, format!("{DENIED} [stage={stage}]"));
            assert!(diagnostic.starts_with(DENIED));
            assert_eq!(scope_denied(stage), DENIED);
        }
    }
}

#[cfg(test)]
mod live_host_regression_tests {
    use super::*;

    #[test]
    fn cr148_final_lease_check_rejects_revocation_expiry_and_other_hash() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE generated_image_scope(
                tokenHash TEXT PRIMARY KEY, revokedAt INTEGER, expiresAt INTEGER NOT NULL);
             INSERT INTO generated_image_scope VALUES('target-hash',NULL,101),
                ('other-hash',NULL,1000);",
        )
        .unwrap();
        assert!(recheck_scope_lease(&conn, "target-hash", 100).is_ok());
        // A successful live response does not change this final SQL predicate.
        assert_eq!(
            recheck_scope_lease(&conn, "target-hash", 101),
            Err(DENIED.into())
        );
        assert_eq!(
            recheck_scope_lease(&conn, "target-hash", 102),
            Err(DENIED.into())
        );
        conn.execute(
            "UPDATE generated_image_scope SET revokedAt=100 WHERE tokenHash='target-hash'",
            [],
        )
        .unwrap();
        assert_eq!(
            recheck_scope_lease(&conn, "target-hash", 100),
            Err(DENIED.into())
        );
        assert!(recheck_scope_lease(&conn, "other-hash", 100).is_ok());
        assert_eq!(
            recheck_scope_lease(&conn, "missing-hash", 100),
            Err(DENIED.into())
        );
        conn.execute_batch("DROP TABLE generated_image_scope")
            .unwrap();
        assert_eq!(
            recheck_scope_lease(&conn, "target-hash", 100),
            Err(DENIED.into())
        );
    }

    #[test]
    fn cr148_operation_clock_advances_original_now_for_final_lease_check() {
        let clock = OperationClock {
            initial: 100,
            started: Instant::now() - Duration::from_millis(25),
        };
        assert!(clock.now() >= 125);
    }

    #[test]
    fn cr148_transport_diagnostic_exposes_only_enum_and_os_codes() {
        let error = ureq::Error::from(std::io::Error::new(
            std::io::ErrorKind::Other,
            std::io::Error::from_raw_os_error(10061),
        ));
        let ureq::Error::Transport(transport) = error else {
            panic!("expected transport");
        };
        let diagnostic = format_live_host_transport_denied(&transport, true);
        assert!(diagnostic.contains("kind=Io"));
        assert!(diagnostic.contains("io_kind="));
        assert!(diagnostic.contains("os_error=10061"));
        assert_eq!(format_live_host_transport_denied(&transport, false), DENIED);
        assert_eq!(live_host_transport_denied(&transport), DENIED);

        let error = ureq::Error::from(std::io::Error::new(
            std::io::ErrorKind::TimedOut,
            "private-message http://private.invalid/path?token=secret",
        ));
        let ureq::Error::Transport(transport) = error else {
            panic!("expected transport");
        };
        assert_eq!(
            format_live_host_transport_denied(&transport, true),
            format!("{DENIED} [stage=live_host_transport kind=Io io_kind=TimedOut]")
        );
        assert_eq!(live_host_transport_denied(&transport), DENIED);
    }
}

#[cfg(test)]
#[path = "image_artifacts_tests.rs"]
mod tests;
