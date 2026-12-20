//! Host-owned current-run identity. No model/IPC constructor or business route.
use super::{InstalledGuard, RunBinding};
use crate::commands::{
    ai_tools::ToolContext, execution,
    execution_artifact_publications::consumer_read::ExecutionScope,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

const DENIED: &str = "EXECUTION_SCOPE_NOT_AUTHORIZED";
pub(crate) const TICKET_ENV: &str = "NESTCRAFT_CONSUMER_TICKET";
const IDENTITY_LIMIT: usize = 16 * 1024;

// Disk DTO is authenticated as a whole, then rechecked against actual 019
// records and files. It is never accepted as a model argument or a scope DTO.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Identity {
    version: u8,
    session: String,
    feature: String,
    feature_hash: String,
    receipt: String,
    data_root: PathBuf,
    store_root: PathBuf,
    project_root: PathBuf,
    run: RunBinding,
    issuer: ProcessIdentity,
    child: Option<ProcessIdentity>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct ProcessIdentity {
    pid: u32,
    created: u64,
}
#[cfg(windows)]
fn process_identity(pid: u32) -> Result<ProcessIdentity, String> {
    use std::ffi::c_void;
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn GetProcessTimes(
            h: *mut c_void,
            c: *mut FileTime,
            e: *mut FileTime,
            k: *mut FileTime,
            u: *mut FileTime,
        ) -> i32;
        fn WaitForSingleObject(h: *mut c_void, timeout_ms: u32) -> u32;
        fn CloseHandle(h: *mut c_void) -> i32;
    }
    unsafe {
        // PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE
        let h = OpenProcess(0x0010_1000, 0, pid);
        if h.is_null() {
            return Err(DENIED.into());
        }
        let mut c = FileTime { low: 0, high: 0 };
        let mut e = FileTime { low: 0, high: 0 };
        let mut k = FileTime { low: 0, high: 0 };
        let mut u = FileTime { low: 0, high: 0 };
        let ok = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0
            && WaitForSingleObject(h, 0) == 258; // WAIT_TIMEOUT: process still live
        CloseHandle(h);
        if !ok {
            return Err(DENIED.into());
        }
        Ok(ProcessIdentity {
            pid,
            created: ((c.high as u64) << 32) | c.low as u64,
        })
    }
}
#[cfg(not(windows))]
fn process_identity(_: u32) -> Result<ProcessIdentity, String> {
    Err(DENIED.into())
}

#[derive(Clone)]
struct Held {
    identity: Identity,
    text: String,
    authenticator: String,
    stdio_configured: bool,
}
type Key = (PathBuf, String);
static HELD: OnceLock<Mutex<HashMap<Key, Held>>> = OnceLock::new();
thread_local! {
    // Only a synchronous three-read stdio call may hold this proof. It expires
    // before the transport's full return fence, never across requests.
    static REQUEST_MATERIAL: RefCell<Option<(Key, Held)>> = const { RefCell::new(None) };
}

pub(crate) struct RequestMaterialProof {
    // The proof and its Drop must remain on the issuing thread's scope stack.
    _thread_bound: std::marker::PhantomData<std::rc::Rc<()>>,
}
impl RequestMaterialProof {
    pub(crate) fn start(conn: &Connection, ctx: &ToolContext) -> Result<Self, String> {
        if REQUEST_MATERIAL.with(|slot| slot.borrow().is_some()) {
            return Err(DENIED.into());
        }
        let k = key(ctx)?;
        let record = held()
            .lock()
            .map_err(|_| DENIED)?
            .get(&k)
            .cloned()
            .ok_or(DENIED)?;
        // Mint only for the same record that passed the complete current
        // installation/source check. A concurrent replacement cannot borrow it.
        scope_for(conn, ctx)?.ok_or(DENIED)?;
        let unchanged = held()
            .lock()
            .map_err(|_| DENIED)?
            .get(&k)
            .is_some_and(|current| {
                current.identity == record.identity
                    && current.text == record.text
                    && current.authenticator == record.authenticator
            });
        if !unchanged {
            return Err(DENIED.into());
        }
        REQUEST_MATERIAL.with(|slot| *slot.borrow_mut() = Some((k, record)));
        Ok(Self {
            _thread_bound: std::marker::PhantomData,
        })
    }
}
impl Drop for RequestMaterialProof {
    fn drop(&mut self) {
        REQUEST_MATERIAL.with(|slot| *slot.borrow_mut() = None);
    }
}

#[cfg(test)]
thread_local! {
    static SCOPE_PATH_COUNTS: std::cell::Cell<(usize, usize)> = const { std::cell::Cell::new((0, 0)) };
}
#[cfg(test)]
pub(crate) fn has_request_material_proof_for_test() -> bool {
    REQUEST_MATERIAL.with(|slot| slot.borrow().is_some())
}
#[cfg(test)]
pub(crate) fn scope_path_counts_for_test() -> (usize, usize) {
    SCOPE_PATH_COUNTS.with(|c| c.get())
}
#[cfg(test)]
pub(crate) fn reset_scope_path_counts_for_test() {
    SCOPE_PATH_COUNTS.with(|c| c.set((0, 0)));
}

#[cfg(test)]
pub(super) fn replace_held_session_for_test(ctx: &ToolContext) -> Result<String, String> {
    let k = key(ctx)?;
    let mut map = held().lock().map_err(|_| DENIED)?;
    let record = map.get_mut(&k).ok_or(DENIED)?;
    let previous = record.identity.session.clone();
    record.identity.session = format!("{previous}-held-b");
    Ok(previous)
}

#[cfg(test)]
pub(super) fn restore_held_session_for_test(
    ctx: &ToolContext,
    previous: String,
) -> Result<(), String> {
    let k = key(ctx)?;
    let mut map = held().lock().map_err(|_| DENIED)?;
    let record = map.get_mut(&k).ok_or(DENIED)?;
    record.identity.session = previous;
    Ok(())
}
fn held() -> &'static Mutex<HashMap<Key, Held>> {
    HELD.get_or_init(Default::default)
}
fn canonical(path: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path).map_err(|_| DENIED.to_string())
}
fn check_database(conn: &Connection, data: &Path) -> Result<(), String> {
    let actual = conn.path().filter(|p| !p.is_empty()).ok_or(DENIED)?;
    if canonical(Path::new(actual))? != canonical(&data.join("db/workbench.db"))? {
        return Err(DENIED.into());
    }
    Ok(())
}
fn key(ctx: &ToolContext) -> Result<Key, String> {
    Ok((
        canonical(&ctx.data_dir)?,
        ctx.session_id.clone().ok_or(DENIED)?,
    ))
}
fn authenticator(ticket: &str, text: &str) -> String {
    // HMAC-SHA256 with the fixed 64-byte ASCII ticket as the block-sized key.
    let mut ipad = [0x36; 64];
    let mut opad = [0x5c; 64];
    for ((inner, outer), byte) in ipad.iter_mut().zip(&mut opad).zip(ticket.bytes()) {
        *inner ^= byte;
        *outer ^= byte;
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(b"nestcraft/current-consumer-session/v1\0");
    inner.update(text.as_bytes());
    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner.finalize());
    format!("{:x}", outer.finalize())
}
fn matches_context(ctx: &ToolContext, id: &Identity) -> Result<(), String> {
    if id.version != 1
        || ctx.session_id.as_deref() != Some(&id.session)
        || ctx.project_id.as_deref() != Some(&id.run.project_id)
        || ctx.execution_feature_id.as_deref() != Some(&id.feature)
        || canonical(&ctx.data_dir)? != id.data_root
    {
        return Err(DENIED.into());
    }
    Ok(())
}
fn recheck(conn: &Connection, ctx: &ToolContext, record: &Held) -> Result<(), String> {
    recheck_identity(conn, ctx, record)?;
    let id = &record.identity;
    super::recheck_consumer_run(
        conn,
        &id.receipt,
        &id.feature,
        &id.run,
        &id.store_root,
        false,
    )
}

fn recheck_identity(conn: &Connection, ctx: &ToolContext, record: &Held) -> Result<(), String> {
    let id = &record.identity;
    matches_context(ctx, id)?;
    check_database(conn, &id.data_root)?;
    let child = id.child.as_ref().ok_or(DENIED)?;
    if process_identity(id.issuer.pid)? != id.issuer || process_identity(child.pid)? != *child {
        return Err(DENIED.into());
    }
    let registered: String = conn
        .query_row(
            "SELECT processIdentity FROM execution_worker_receipt WHERE id=?1",
            [&id.receipt],
            |r| r.get(0),
        )
        .map_err(|_| DENIED)?;
    if registered != format!("{}:{}:{}", id.issuer.pid, child.pid, id.receipt) {
        return Err(DENIED.into());
    }
    let persisted: (String, String) = conn.query_row(
        "SELECT identityJson,authenticator FROM execution_consumer_session_v1 WHERE sessionId=?1 AND receiptId=?2",
        params![id.session,id.receipt], |r| Ok((r.get(0)?,r.get(1)?)),
    ).map_err(|_| DENIED)?;
    if persisted != (record.text.clone(), record.authenticator.clone()) {
        return Err(DENIED.into());
    }
    let session: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM session WHERE id=?1 AND projectId=?2 AND featureId=?3 AND sessionRole='executor' AND featureSourceHash=?4 AND runner='platform' AND permissionMode='readonly')",
        params![id.session,id.run.project_id,id.feature,id.feature_hash], |r|r.get(0),
    ).map_err(|_| DENIED)?;
    if !session || execution::authority::project_root(conn, &id.run.project_id)? != id.project_root
    {
        return Err(DENIED.into());
    }
    Ok(())
}

/// Only the supervised worker keeps this lease alive. It carries no API which
/// can approve, choose a task, replace a binding or deserialize a scope.
pub(super) struct Lease {
    key: Key,
    ticket: String,
    receipt: String,
}

pub(super) struct LaunchLocators {
    pub(super) data_root: PathBuf,
    pub(super) project: String,
    pub(super) feature: String,
    pub(super) session: String,
}
impl Lease {
    /// Only 019's newly frozen, managed launch may call this on its clean Command.
    /// The ticket never leaves this module as a return value or argument.
    pub(super) fn configure_stdio(
        &self,
        conn: &Connection,
        command: &mut std::process::Command,
    ) -> Result<LaunchLocators, String> {
        if command.get_envs().any(|(key, _)| {
            key.to_str()
                .is_some_and(|key| key.eq_ignore_ascii_case(TICKET_ENV))
        }) {
            return Err(DENIED.into());
        }
        let mut map = held().lock().map_err(|_| DENIED)?;
        let record = map.get_mut(&self.key).ok_or(DENIED)?;
        let id = &record.identity;
        if record.stdio_configured
            || id.child.is_some()
            || id.receipt != self.receipt
            || id.session != self.key.1
            || id.data_root != self.key.0
            || id.issuer.pid != std::process::id()
            || process_identity(id.issuer.pid)? != id.issuer
            || authenticator(&self.ticket, &record.text) != record.authenticator
        {
            return Err(DENIED.into());
        }
        check_database(conn, &id.data_root)?;
        let prepared: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM execution_consumer_session_v1 m JOIN session s ON s.id=m.sessionId
              WHERE m.sessionId=?1 AND m.receiptId=?2 AND m.identityJson=?3 AND m.authenticator=?4
              AND s.projectId=?5 AND s.featureId=?6 AND s.featureSourceHash=?7
              AND s.sessionRole='executor' AND s.runner='platform' AND s.permissionMode='readonly')",
            params![id.session, id.receipt, record.text, record.authenticator,
                id.run.project_id, id.feature, id.feature_hash], |r| r.get(0)
        ).map_err(|_| DENIED)?;
        if !prepared
            || execution::authority::project_root(conn, &id.run.project_id)? != id.project_root
        {
            return Err(DENIED.into());
        }
        super::recheck_consumer_run(
            conn,
            &id.receipt,
            &id.feature,
            &id.run,
            &id.store_root,
            true,
        )?;
        let locators = LaunchLocators {
            data_root: id.data_root.clone(),
            project: id.run.project_id.clone(),
            feature: id.feature.clone(),
            session: id.session.clone(),
        };
        record.stdio_configured = true;
        command.env(TICKET_ENV, &self.ticket);
        Ok(locators)
    }

    #[cfg(test)] // Only the fixture inspects the ticket directly.
    pub(super) fn ticket(&self) -> &str {
        &self.ticket
    }
    #[cfg(test)]
    pub(super) fn session_id(&self) -> &str {
        &self.key.1
    }
    // Only the real supervised child can activate a prepared session.
    pub(super) fn activate(
        &self,
        conn: &Connection,
        child: &std::process::Child,
    ) -> Result<(), String> {
        let mut map = held().lock().map_err(|_| DENIED)?;
        let record = map.get_mut(&self.key).ok_or(DENIED)?;
        if record.identity.child.is_some() {
            return Err(DENIED.into());
        }
        record.identity.child = Some(process_identity(child.id())?);
        let text = serde_json::to_string(&record.identity).map_err(|_| DENIED)?;
        let auth = authenticator(&self.ticket, &text);
        let n=conn.execute("UPDATE execution_consumer_session_v1 SET identityJson=?1,authenticator=?2 WHERE sessionId=?3 AND receiptId=?4 AND identityJson=?5 AND authenticator=?6",
            params![text,auth,self.key.1,self.receipt,record.text,record.authenticator]).map_err(|e|e.to_string())?;
        if n != 1 {
            return Err(DENIED.into());
        }
        record.text = text;
        record.authenticator = auth;
        Ok(())
    }
    pub(super) fn recheck(&self, conn: &Connection) -> Result<(), String> {
        let record = held()
            .lock()
            .map_err(|_| DENIED)?
            .get(&self.key)
            .cloned()
            .ok_or(DENIED)?;
        let id = &record.identity;
        let ctx = ToolContext {
            project_id: Some(id.run.project_id.clone()),
            data_dir: id.data_root.clone(),
            execution_feature_id: Some(id.feature.clone()),
            session_id: Some(id.session.clone()),
        };
        recheck(conn, &ctx, &record)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut map) = held().lock() {
            if map
                .get(&self.key)
                .is_some_and(|r| r.identity.receipt == self.receipt)
            {
                map.remove(&self.key);
            }
        }
    }
}

/// Called after task/attempt/receipt are running and before Job resume, with
/// the very InstalledGuard produced by the true claim/freeze/install path.
pub(super) fn install(
    conn: &Connection,
    receipt: &str,
    guard: &InstalledGuard,
    data_root: &Path,
    store_root: &Path,
) -> Result<Lease, String> {
    check_database(conn, data_root)?;
    let run = &guard.installation.binding;
    let task = execution::read_task(conn, &run.project_id, &run.task_id)?;
    let feature = task.feature_id.clone().ok_or(DENIED)?;
    super::recheck_consumer_run(conn, receipt, &feature, run, store_root, true)?;
    let project_root = execution::authority::project_root(conn, &run.project_id)?;
    let sources = crate::commands::projects::collect_requirement_sources(&project_root)?;
    let features = sources
        .sources
        .iter()
        .filter(|s| {
            s.node
                .as_ref()
                .is_some_and(|n| n.kind == "feature" && n.entity_id == feature)
        })
        .collect::<Vec<_>>();
    if !sources.complete || features.len() != 1 {
        return Err(DENIED.into());
    }
    let feature_hash = features[0].document_hash.clone().ok_or(DENIED)?;
    let session = crate::models::new_id("agent");
    let ticket = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let id = Identity {
        version: 1,
        session: session.clone(),
        feature: feature.clone(),
        feature_hash: feature_hash.clone(),
        receipt: receipt.into(),
        data_root: canonical(data_root)?,
        store_root: canonical(store_root)?,
        project_root,
        run: run.clone(),
        issuer: process_identity(std::process::id())?,
        child: None,
    };
    let text = serde_json::to_string(&id).map_err(|_| DENIED)?;
    if text.len() > IDENTITY_LIMIT {
        return Err(DENIED.into());
    }
    let auth = authenticator(&ticket, &text);
    // No public schema migration/stdio writes: only this host installation owns
    // the additive identity table; no business authorization lives in it.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS execution_consumer_session_v1(
        sessionId TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
        receiptId TEXT NOT NULL UNIQUE REFERENCES execution_worker_receipt(id),
        identityJson TEXT NOT NULL CHECK(json_valid(identityJson)),authenticator TEXT NOT NULL)",
    )
    .map_err(|e| e.to_string())?;
    let now = crate::models::now_ms();
    tx.execute("INSERT INTO session(id,projectId,title,cliId,providerId,modelId,draft,createdAt,updatedAt,featureId,featureTitle,featureSourceHash,sessionRole,runner,permissionMode)
        SELECT ?1,?2,?3,'codex',r.providerId,p.modelRef,'',?4,?4,?5,?3,?6,'executor','platform','readonly'
        FROM execution_plan p JOIN execution_runtime_binding r ON r.planId=p.id AND r.projectId=p.projectId AND r.planHash=p.planHash
        WHERE p.projectId=?2 AND p.taskId=?7 AND p.planHash=?8",
        params![session,run.project_id,feature,now,feature,feature_hash,run.task_id,run.plan_hash]).map_err(|e|e.to_string())?;
    tx.execute(
        "INSERT INTO execution_consumer_session_v1 VALUES(?1,?2,?3,?4)",
        params![session, receipt, text, auth],
    )
    .map_err(|e| e.to_string())?;
    let ctx = ToolContext {
        project_id: Some(run.project_id.clone()),
        data_dir: id.data_root.clone(),
        execution_feature_id: Some(feature),
        session_id: Some(session.clone()),
    };
    let record = Held {
        identity: id,
        text,
        authenticator: auth,
        stdio_configured: false,
    };
    // Identity may be prepared while the true claimed worker is still suspended.
    // Getters/admission remain closed until the receipt/task/attempt are running.
    let map_key = key(&ctx)?;
    let mut map = held().lock().map_err(|_| DENIED)?;
    if map.contains_key(&map_key) {
        return Err(DENIED.into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    map.insert(map_key.clone(), record);
    drop(map);
    let lease = Lease {
        key: map_key,
        ticket,
        receipt: receipt.into(),
    };
    #[cfg(test)]
    super::consumer_scope_tests::audit_prepared_if_requested(conn, &lease, &ctx);
    Ok(lease)
}

/// Authentication happens before any stdio request, never from tool args.
pub(crate) fn admit_stdio(
    conn: &Connection,
    ctx: &ToolContext,
    ticket: Option<&str>,
) -> Result<(), String> {
    let Some(ticket) = ticket else {
        return Ok(());
    }; // no identity is installed
    if ticket.len() != 64 || !ticket.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(DENIED.into());
    }
    let session = ctx.session_id.as_deref().ok_or(DENIED)?;
    let (text,auth):(String,String)=conn.query_row("SELECT identityJson,authenticator FROM execution_consumer_session_v1 WHERE sessionId=?1 AND length(CAST(identityJson AS BLOB))<=?2",
        params![session,IDENTITY_LIMIT],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|DENIED)?;
    let expected = authenticator(ticket, &text);
    if auth.len() != expected.len()
        || auth
            .bytes()
            .zip(expected.bytes())
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            != 0
    {
        return Err(DENIED.into());
    }
    let identity: Identity = serde_json::from_str(&text).map_err(|_| DENIED)?;
    let record = Held {
        identity,
        text,
        authenticator: auth,
        stdio_configured: false,
    };
    recheck(conn, ctx, &record)?;
    let mut map = held().lock().map_err(|_| DENIED)?;
    let k = key(ctx)?;
    if map.get(&k).is_some_and(|v| v.identity != record.identity) {
        return Err(DENIED.into());
    }
    map.insert(k, record);
    Ok(())
}

/// Ordinary/legacy executor behavior is unchanged. A mapped session cannot
/// keep sending its transcript to a model after the current run loses scope.
pub(crate) fn recheck_platform_if_managed(
    conn: &Connection,
    ctx: &ToolContext,
) -> Result<(), String> {
    if is_managed_session(ctx) && scope_for(conn, ctx)?.is_none() {
        return Err(DENIED.into());
    }
    Ok(())
}

pub(crate) fn allows_managed_tool(name: &str) -> bool {
    matches!(
        name,
        "artifact_publication_list" | "artifact_publication_detail" | "artifact_publication_read"
    )
}

pub(crate) fn is_managed_session(ctx: &ToolContext) -> bool {
    ctx.session_id
        .as_deref()
        .is_some_and(|id| id.starts_with("agent-") || id.starts_with("consumer-session-"))
}

pub(crate) fn scope_for(
    conn: &Connection,
    ctx: &ToolContext,
) -> Result<Option<ExecutionScope>, String> {
    let Some(session) = ctx.session_id.as_deref() else {
        return if ctx.execution_feature_id.is_some() {
            Err(DENIED.into())
        } else {
            Ok(None)
        };
    };
    let row: Option<(Option<String>, Option<String>, String)> = conn
        .query_row(
            "SELECT projectId,featureId,sessionRole FROM session WHERE id=?1",
            [session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| DENIED)?;
    let (project, feature, role) = row.ok_or(DENIED)?;
    if project != ctx.project_id || feature != ctx.execution_feature_id {
        return Err(DENIED.into());
    }
    if role == "ordinary" && feature.is_none() && !is_managed_session(ctx) {
        return Ok(None);
    }
    if role != "executor" {
        return Err(DENIED.into());
    }
    let record = held()
        .lock()
        .map_err(|_| DENIED)?
        .get(&key(ctx)?)
        .cloned()
        .ok_or(DENIED)?;
    let material_is_current = REQUEST_MATERIAL.with(|slot| {
        slot.borrow().as_ref().is_some_and(|(k, proof)| {
            k == &(record.identity.data_root.clone(), session.to_string())
                && proof.identity == record.identity
                && proof.text == record.text
                && proof.authenticator == record.authenticator
        })
    });
    if material_is_current {
        #[cfg(test)]
        SCOPE_PATH_COUNTS.with(|c| {
            let (hot, full) = c.get();
            c.set((hot + 1, full));
        });
        // Domain reads keep their own pre/post source, selection and CAS gates.
        // Revalidate every mutable identity/lease/authorization field here too.
        recheck_identity(conn, ctx, &record)?;
        let id = &record.identity;
        super::recheck_consumer_run_live(conn, &id.receipt, &id.feature, &id.run, false)?;
    } else {
        #[cfg(test)]
        SCOPE_PATH_COUNTS.with(|c| {
            let (hot, full) = c.get();
            c.set((hot, full + 1));
        });
        recheck(conn, ctx, &record)?;
    }
    Ok(Some(ExecutionScope::from_trusted_run(
        session,
        &record.identity.feature,
        &record.identity.run,
    )))
}

/// Compile-time negative trait check: if `RequestMaterialProof` ever becomes
/// `Send` or `Sync`, trait resolution becomes ambiguous and fails compilation.
#[cfg(test)]
#[test]
fn request_material_proof_is_not_send_or_sync() {
    struct Invalid;
    trait AmbiguousIfSend<A> {
        fn assert_not_send() {}
    }
    impl<T: ?Sized> AmbiguousIfSend<()> for T {}
    impl<T: ?Sized + Send> AmbiguousIfSend<Invalid> for T {}

    trait AmbiguousIfSync<A> {
        fn assert_not_sync() {}
    }
    impl<T: ?Sized> AmbiguousIfSync<()> for T {}
    impl<T: ?Sized + Sync> AmbiguousIfSync<Invalid> for T {}

    <RequestMaterialProof as AmbiguousIfSend<_>>::assert_not_send();
    <RequestMaterialProof as AmbiguousIfSync<_>>::assert_not_sync();
}
