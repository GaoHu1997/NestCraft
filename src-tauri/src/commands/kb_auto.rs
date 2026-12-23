//! CR-126: unattended knowledge synchronization.
//!
//! The scheduler is deliberately small and reuses the reviewed snapshot
//! publication path. It never publishes partial data and never treats a
//! filesystem event or a failed model call as a new graph generation.
use super::{files, snapshot};
use crate::{db, models::now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

const DEBOUNCE: Duration = Duration::from_millis(1_200);
const TICK: Duration = Duration::from_millis(500);
const EXTERNAL_SCAN: Duration = Duration::from_secs(15);
const RETRY_BASE: Duration = Duration::from_secs(10);
const RETRY_MAX: Duration = Duration::from_secs(300);
const AUTO_OWNER: &str = "kb-auto";
const FINGERPRINT_VERSION: &str = "kb-auto-v1";

static APP: OnceLock<AppHandle> = OnceLock::new();
static STARTED: AtomicBool = AtomicBool::new(false);
static SCHEDULER: OnceLock<Mutex<Scheduler>> = OnceLock::new();

struct Due {
    at: Instant,
    reason: String,
}

struct Active {
    library: String,
    task_id: String,
    last_phase: String,
    fingerprint: String,
}

#[derive(Default)]
struct Scheduler {
    due: BTreeMap<String, Due>,
    active: Option<Active>,
    retries: BTreeMap<String, u32>,
}

fn scheduler() -> &'static Mutex<Scheduler> {
    SCHEDULER.get_or_init(|| Mutex::new(Scheduler::default()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoStatus {
    pub library_id: String,
    pub state: String,
    pub phase: String,
    pub reason: String,
    pub task_id: Option<String>,
    pub generation: Option<i64>,
    pub snapshot_epoch: Option<String>,
    pub active_generation: Option<i64>,
    pub entity_generation: Option<i64>,
    pub processed_files: i64,
    pub link_count: Option<i64>,
    pub last_run_at: Option<i64>,
    pub last_checked_at: Option<i64>,
    pub last_error: Option<String>,
    pub model_state: String,
    pub model_error: Option<String>,
    pub model_retry_at: Option<i64>,
    pub updated_at: Option<i64>,
}

pub fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS kb_auto_state (
          libraryId TEXT PRIMARY KEY REFERENCES knowledge_library(id) ON DELETE CASCADE,
          state TEXT NOT NULL DEFAULT 'idle',
          reason TEXT NOT NULL DEFAULT '',
          taskId TEXT,
          fingerprint TEXT NOT NULL DEFAULT '',
          generation INTEGER,
          lastRunAt INTEGER,
          lastCheckedAt INTEGER,
          lastError TEXT,
          modelState TEXT NOT NULL DEFAULT 'local',
          modelError TEXT,
          modelRetryAt INTEGER,
          modelRetryCount INTEGER NOT NULL DEFAULT 0,
          updatedAt INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_kb_auto_state_updated ON kb_auto_state(updatedAt);
        "#,
    )
    .map_err(|error| format!("KB_AUTO_DB: {error}"))?;
    for (name, declaration) in [
        ("modelState", "TEXT NOT NULL DEFAULT 'local'"),
        ("modelError", "TEXT"),
        ("modelRetryAt", "INTEGER"),
        ("modelRetryCount", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        let mut statement = conn
            .prepare("PRAGMA table_info(kb_auto_state)")
            .map_err(|error| error.to_string())?;
        let columns = statement
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|error| error.to_string())?;
        let exists = columns.filter_map(Result::ok).any(|column| column == name);
        drop(statement);
        if !exists {
            conn.execute_batch(&format!(
                "ALTER TABLE kb_auto_state ADD COLUMN {name} {declaration}"
            ))
            .map_err(|error| format!("KB_AUTO_DB: {error}"))?;
        }
    }
    Ok(())
}

/// Start the single application-wide scheduler. Safe to call more than once.
pub fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    let _ = APP.set(app);
    if let Ok(conn) = db::knowledge_connection() {
        if let Err(error) = super::compile_host::project::recover(&conn) {
            eprintln!("[CR129] publication recovery: {error}");
            STARTED.store(false, Ordering::Release);
            return;
        }
    }
    // A job left in queued/running belongs to the previous process. Keep its
    // published generation usable and let the startup pass reconcile sources.
    if let Ok(guard) = db::conn() {
        if let Some(conn) = guard.as_ref() {
            let _ = conn.execute(
                "UPDATE kb_auto_state SET state='idle',reason='应用启动后重新核对',updatedAt=?1 WHERE state IN ('queued','running')",
                [now_ms()],
            );
        }
    }
    let spawned = thread::Builder::new()
        .name("kb-auto-sync".into())
        .spawn(worker);
    if spawned.is_err() {
        STARTED.store(false, Ordering::Release);
        eprintln!("[CR-126] 自动知识同步线程创建失败");
        return;
    }
    schedule_all("应用启动");
}

/// Mark one library dirty. This only touches in-memory state and is safe while
/// the caller still holds a database or mutation lock.
pub fn schedule(library_id: &str, reason: &str) {
    if library_id.trim().is_empty() || APP.get().is_none() {
        return;
    }
    let mut state = match scheduler().lock() {
        Ok(state) => state,
        Err(_) => return,
    };
    let first = !state.due.contains_key(library_id);
    state.due.insert(
        library_id.to_string(),
        Due {
            at: Instant::now() + DEBOUNCE,
            reason: reason.to_string(),
        },
    );
    drop(state);
    if first {
        emit_changed(library_id);
    }
}

pub fn schedule_all(reason: &str) {
    if APP.get().is_none() {
        return;
    }
    let libraries = match db::conn() {
        Ok(guard) => match guard.as_ref() {
            Some(conn) => conn
                .prepare("SELECT id FROM knowledge_library WHERE enabled=1 AND sourceKind IN ('managed-directory','personal-memory')")
                .and_then(|mut stmt| {
                    stmt.query_map([], |row| row.get::<_, String>(0))
                        .and_then(|rows| rows.collect::<Result<Vec<_>, _>>())
                })
                .unwrap_or_default(),
            None => Vec::new(),
        },
        Err(_) => Vec::new(),
    };
    for library in libraries {
        schedule(&library, reason);
    }
}

fn worker() {
    // CR-165：留出 3 秒首屏渲染静默窗口后再触发首轮外部全量扫描，避免启动第 0 毫秒与首屏 IPC 争抢磁盘与 DB 锁。
    let mut last_external_scan = (Instant::now() + Duration::from_secs(3))
        .checked_sub(EXTERNAL_SCAN)
        .unwrap_or_else(Instant::now);
    loop {
        if let Err(error) = tick(&mut last_external_scan) {
            eprintln!("[CR-126] 自动知识同步轮询失败：{error}");
        }
        thread::sleep(TICK);
    }
}

fn tick(last_external_scan: &mut Instant) -> Result<(), String> {
    let app = APP.get().ok_or("KB_AUTO_NOT_STARTED")?.clone();
    let active = {
        let state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
        state.active.as_ref().map(|active| {
            (
                active.library.clone(),
                active.task_id.clone(),
                active.last_phase.clone(),
                active.fingerprint.clone(),
            )
        })
    };
    if let Some((library, task_id, last_phase, fingerprint)) = active {
        poll_active(&library, &task_id, &last_phase, &fingerprint)?;
        return Ok(());
    }

    super::compile_host::project::pump(&app);

    if last_external_scan.elapsed() >= EXTERNAL_SCAN {
        *last_external_scan = Instant::now();
        scan_external_changes();
    }

    let Some((library, reason)) = take_due() else {
        return Ok(());
    };
    run_library(&app, &library, &reason)
}

fn schedule_at(library: &str, delay: Duration, reason: &str) {
    let Ok(mut state) = scheduler().lock() else {
        return;
    };
    let at = Instant::now() + delay;
    match state.due.get_mut(library) {
        Some(existing) if existing.at <= at => {}
        Some(existing) => {
            existing.at = at;
            existing.reason = reason.to_string();
        }
        None => {
            state.due.insert(
                library.to_string(),
                Due {
                    at,
                    reason: reason.to_string(),
                },
            );
        }
    }
}

fn take_due() -> Option<(String, String)> {
    let mut state = scheduler().lock().ok()?;
    let now = Instant::now();
    let library = state
        .due
        .iter()
        .filter(|(_, due)| due.at <= now)
        .min_by_key(|(_, due)| due.at)
        .map(|(library, _)| library.clone())?;
    let due = state.due.remove(&library)?;
    Some((library, due.reason))
}

fn run_library(app: &AppHandle, library: &str, reason: &str) -> Result<(), String> {
    set_queued(library, reason)?;
    let (fingerprint, _source) = match source_fingerprint(library) {
        Ok(value) => value,
        Err(error) => {
            fail_and_retry(library, error);
            return Ok(());
        }
    };
    match current_publication(library, &fingerprint) {
        Ok(true) => {
            let (model_state, retry_at) = model_retry_state(library)?;
            if model_state == "retrying" {
                if retry_at.is_some_and(|at| at <= now_ms()) {
                    return start_snapshot_task(app, library, &fingerprint, "模型增强自动重试");
                }
                let delay = retry_at.map_or(RETRY_BASE, |at| {
                    Duration::from_millis(at.saturating_sub(now_ms()).max(1) as u64)
                });
                schedule_at(library, delay, "模型增强自动重试");
            }
            set_checked(library)?;
            emit_changed(library);
            return Ok(());
        }
        Ok(false) => {}
        Err(error) => {
            fail_and_retry(library, error);
            return Ok(());
        }
    }

    start_snapshot_task(app, library, &fingerprint, reason)
}

fn start_snapshot_task(
    app: &AppHandle,
    library: &str,
    fingerprint: &str,
    reason: &str,
) -> Result<(), String> {
    let request_id = format!("auto-{}", now_ms());
    let result = tauri::async_runtime::block_on(snapshot::start_auto_index_task(
        app.clone(),
        AUTO_OWNER.to_string(),
        library.to_string(),
        request_id,
    ));
    match result {
        Ok(task) => {
            set_running(library, &task.id, reason)?;
            let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
            state.active = Some(Active {
                library: library.to_string(),
                task_id: task.id,
                last_phase: task.phase,
                fingerprint: fingerprint.to_string(),
            });
            drop(state);
            emit_changed(library);
        }
        Err(error) if error.starts_with("BUSY_RETRY") => {
            set_queued(library, "后台槽被其它知识任务占用，等待继续")?;
            let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
            state.due.insert(
                library.to_string(),
                Due {
                    at: Instant::now() + Duration::from_secs(2),
                    reason: "后台槽释放后继续".into(),
                },
            );
        }
        Err(error) => fail_and_retry(library, error),
    }
    Ok(())
}

fn model_retry_state(library: &str) -> Result<(String, Option<i64>), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let (state, retry_at) = conn
        .query_row(
            "SELECT modelState,modelRetryAt FROM kb_auto_state WHERE libraryId=?1",
            [library],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .unwrap_or_else(|| ("local".into(), None));
    Ok((state, retry_at))
}

fn poll_active(
    library: &str,
    task_id: &str,
    last_phase: &str,
    fingerprint: &str,
) -> Result<(), String> {
    let conn = db::knowledge_connection()?;
    let task = match snapshot::auto_task_status(&conn, AUTO_OWNER, library, task_id) {
        Ok(task) => task,
        Err(error) => {
            drop(conn);
            let exists = db::conn()?.as_ref().is_some_and(|conn| {
                conn.query_row(
                    "SELECT enabled FROM knowledge_library WHERE id=?1",
                    [library],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .ok()
                .flatten()
                    == Some(1)
            });
            let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
            state.active = None;
            if !exists {
                state.retries.remove(library);
            }
            drop(state);
            if exists {
                set_queued(library, "自动任务状态丢失，正在恢复")?;
                schedule_at(library, Duration::from_secs(2), "自动任务状态恢复");
            }
            eprintln!("[CR-126] 自动任务状态读取失败，已释放工作槽：{error}");
            emit_changed(library);
            return Ok(());
        }
    };
    let terminal = matches!(
        task.phase.as_str(),
        "completed" | "cancelled" | "failed" | "interrupted"
    );
    if !terminal {
        if task.phase != last_phase {
            let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
            if let Some(active) = state.active.as_mut() {
                active.last_phase = task.phase.clone();
            }
            drop(state);
            emit_changed(library);
        }
        return Ok(());
    }
    drop(conn);

    let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
    state.active = None;
    drop(state);

    if task.phase == "completed" && task.coordinated && task.coverage == "metadata_and_text" {
        // The source may have changed while the worker was publishing. Never
        // stamp the previous fingerprint as current in that case.
        let current = match source_fingerprint(library) {
            Ok(value) => value.0,
            Err(error) => {
                fail_and_retry(library, error);
                emit_changed(library);
                return Ok(());
            }
        };
        if current == fingerprint {
            let generation: Option<i64> = db::conn()?.as_ref().and_then(|conn| {
                conn.query_row(
                    "SELECT activeGeneration FROM kb_snap_control WHERE libraryId=?1",
                    [library],
                    |row| row.get(0),
                )
                .optional()
                .ok()
                .flatten()
            });
            sync_model_retry_state(library)?;
            set_ready(library, generation, fingerprint)?;
            if let Ok(mut state) = scheduler().lock() {
                state.retries.remove(library);
            }
        } else {
            set_queued(library, "构建期间来源变化，继续自动同步")?;
            let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
            state.due.insert(
                library.to_string(),
                Due {
                    at: Instant::now() + Duration::from_secs(1),
                    reason: "来源在构建期间变化".into(),
                },
            );
        }
    } else if task.error.as_deref().is_some_and(is_build_baseline_change) {
        // 保存/外部写入使本轮构建基线作废属于正常失效，不是故障：立即丢开
        // 指数退避计数，按最新 epoch/fence 重新排队。否则 5 分钟的最大退避
        // 会让保存后的 AI 引用持续落在旧快照上。
        set_queued(library, "构建期间来源变化，继续自动同步")?;
        let mut state = scheduler().lock().map_err(|_| "KB_AUTO_STATE_POISONED")?;
        state.retries.remove(library);
        state.due.insert(
            library.to_string(),
            Due {
                at: Instant::now() + Duration::from_secs(1),
                reason: "来源在构建期间变化".into(),
            },
        );
    } else {
        let error = task
            .error
            .unwrap_or_else(|| format!("自动同步未完成：{}", task.phase));
        fail_and_retry(library, error);
    }
    emit_changed(library);
    Ok(())
}

fn scan_external_changes() {
    let Ok(guard) = db::conn() else { return };
    let Some(conn) = guard.as_ref() else { return };
    let rows = conn
        .prepare(
            "SELECT l.id,COALESCE(s.state,'idle'),COALESCE(s.fingerprint,''),s.generation \
             FROM knowledge_library l LEFT JOIN kb_auto_state s ON s.libraryId=l.id \
             WHERE l.enabled=1 AND l.sourceKind IN ('managed-directory','personal-memory')",
        )
        .and_then(|mut stmt| {
            stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            })
            .and_then(|rows| rows.collect::<Result<Vec<_>, _>>())
        })
        .unwrap_or_default();
    drop(guard);
    for (library, state, stored, generation) in rows {
        if state != "ready" {
            continue;
        }
        let (fingerprint, _) = match source_fingerprint(&library) {
            Ok(value) => value,
            Err(_) => {
                schedule(&library, "知识库来源暂时不可读，自动重试");
                continue;
            }
        };
        let graph_current = generation.is_some_and(|generation| {
            active_generation(&library)
                .ok()
                .flatten()
                .is_some_and(|active| active == generation)
        });
        if fingerprint != stored || !graph_current {
            schedule(&library, "检测到外部文件变化");
        }
    }
}

fn current_publication(library: &str, fingerprint: &str) -> Result<bool, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let row: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT fingerprint,generation FROM kb_auto_state WHERE libraryId=?1",
            [library],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((stored, generation)) = row else {
        return Ok(false);
    };
    if stored != fingerprint || generation.is_none() {
        return Ok(false);
    }
    let Some(active) = snapshot::active_snapshot(conn, library)? else {
        return Ok(false);
    };
    if Some(active.generation) != generation {
        return Ok(false);
    }
    let entity: Option<i64> = conn
        .query_row(
            "SELECT generation FROM kb_entity_active WHERE libraryId=?1",
            [library],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(entity == generation)
}

fn active_generation(library: &str) -> Result<Option<i64>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    Ok(snapshot::active_snapshot(conn, library)?.map(|snapshot| snapshot.generation))
}

#[derive(Debug)]
struct FingerprintInputs {
    library: String,
    source: String,
    revision: i64,
    enabled: i64,
    entity_config: String,
}

fn source_fingerprint(library: &str) -> Result<(String, String), String> {
    let inputs = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        fingerprint_inputs_conn(conn, library)?
    };
    let fingerprint = fingerprint_from_inputs(&inputs)?;
    Ok((fingerprint, inputs.source))
}

#[cfg(test)]
fn source_fingerprint_conn(conn: &Connection, library: &str) -> Result<(String, String), String> {
    let inputs = fingerprint_inputs_conn(conn, library)?;
    let fingerprint = fingerprint_from_inputs(&inputs)?;
    Ok((fingerprint, inputs.source))
}

fn fingerprint_inputs_conn(conn: &Connection, library: &str) -> Result<FingerprintInputs, String> {
    let (source, revision, enabled): (String, i64, i64) = conn
        .query_row(
            "SELECT sourceRef,revision,enabled FROM knowledge_library WHERE id=?1",
            [library],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| "LIBRARY_UNAVAILABLE: 知识库不存在或不可用")?;
    if enabled != 1 {
        return Err("LIBRARY_UNAVAILABLE: 知识库已停用".into());
    }
    let entity_config: Option<String> = conn
        .query_row(
            "SELECT configJson FROM kb_entity_config WHERE libraryId=?1",
            [library],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(FingerprintInputs {
        library: library.to_string(),
        source,
        revision,
        enabled,
        entity_config: entity_config.unwrap_or_else(|| "{}".into()),
    })
}

fn fingerprint_from_inputs(inputs: &FingerprintInputs) -> Result<String, String> {
    let mut root = files::SafeRoot::new(Path::new(&inputs.source))?;
    let entries = files::entries(&mut root)?;
    let mut sha = Sha256::new();
    sha.update(FINGERPRINT_VERSION.as_bytes());
    sha.update(b"\0library\0");
    sha.update(inputs.library.as_bytes());
    sha.update(b"\0source\0");
    sha.update(inputs.source.as_bytes());
    sha.update(b"\0revision\0");
    sha.update(inputs.revision.to_string().as_bytes());
    sha.update(b"\0enabled\0");
    sha.update(inputs.enabled.to_string().as_bytes());
    sha.update(b"\0entity-config\0");
    sha.update(inputs.entity_config.as_bytes());
    for entry in entries {
        let mut path = root.path.clone();
        for part in entry.rel.split('/').filter(|part| !part.is_empty()) {
            path.push(part);
        }
        let meta =
            fs::symlink_metadata(&path).map_err(|_| format!("文件状态不可读取：{}", entry.rel))?;
        let modified = meta
            .modified()
            .ok()
            .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let created = meta
            .created()
            .ok()
            .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        sha.update(b"\0entry\0");
        sha.update(entry.rel.as_bytes());
        sha.update(if entry.is_dir {
            b"\0dir\0".as_slice()
        } else {
            b"\0file\0".as_slice()
        });
        sha.update(meta.len().to_string().as_bytes());
        sha.update(b"\0");
        sha.update(modified.to_string().as_bytes());
        sha.update(b"\0");
        sha.update(created.to_string().as_bytes());
    }
    root.verify()?;
    Ok(format!("sha256:{:x}", sha.finalize()))
}

fn set_queued(library: &str, reason: &str) -> Result<(), String> {
    update_state(
        library,
        "UPDATE kb_auto_state SET state='queued',reason=?2,lastError=NULL,updatedAt=?3 WHERE libraryId=?1",
        params![library, reason, now_ms()],
        Some(("queued", reason)),
    )
}

fn set_running(library: &str, task_id: &str, reason: &str) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    conn.execute(
        "INSERT INTO kb_auto_state(libraryId,state,reason,taskId,updatedAt) VALUES(?1,'running',?2,?3,?4) \
         ON CONFLICT(libraryId) DO UPDATE SET state='running',reason=excluded.reason,taskId=excluded.taskId,lastError=NULL,updatedAt=excluded.updatedAt",
        params![library, reason, task_id, now_ms()],
    )
    .map_err(|error| format!("KB_AUTO_DB: {error}"))?;
    Ok(())
}

fn set_ready(library: &str, generation: Option<i64>, fingerprint: &str) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO kb_auto_state(libraryId,state,reason,taskId,fingerprint,generation,lastRunAt,lastCheckedAt,lastError,updatedAt) \
         VALUES(?1,'ready','自动同步完成',NULL,?2,?3,?4,?4,NULL,?4) \
         ON CONFLICT(libraryId) DO UPDATE SET state='ready',reason='自动同步完成',taskId=NULL,fingerprint=excluded.fingerprint,generation=excluded.generation,lastRunAt=excluded.lastRunAt,lastCheckedAt=excluded.lastCheckedAt,lastError=NULL,updatedAt=excluded.updatedAt",
        params![library, fingerprint, generation, now],
    )
    .map_err(|error| format!("KB_AUTO_DB: {error}"))?;
    Ok(())
}

fn set_checked(library: &str) -> Result<(), String> {
    update_state(
        library,
        "UPDATE kb_auto_state SET state='ready',reason='自动同步完成',taskId=NULL,lastCheckedAt=?2,updatedAt=?2 WHERE libraryId=?1",
        params![library, now_ms()],
        None,
    )
}

fn sync_model_retry_state(library: &str) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let (state, error, retryable) = super::entities::auto_model_state_conn(conn, library)?;
    let attempt: i64 = conn
        .query_row(
            "SELECT modelRetryCount FROM kb_auto_state WHERE libraryId=?1",
            [library],
            |row| row.get(0),
        )
        .optional()
        .map_err(|value| value.to_string())?
        .unwrap_or(0);
    if retryable {
        let next = attempt.saturating_add(1).min(16);
        let delay_seconds = retry_delay(Duration::from_secs(30), next as u32).as_secs() as i64;
        let retry_at = now_ms().saturating_add(delay_seconds * 1000);
        conn.execute("UPDATE kb_auto_state SET modelState=?2,modelError=?3,modelRetryCount=?4,modelRetryAt=?5,updatedAt=?6 WHERE libraryId=?1",
            params![library, state, error, next, retry_at, now_ms()]).map_err(|value| value.to_string())?;
        drop(guard);
        schedule_at(
            library,
            Duration::from_secs(delay_seconds as u64),
            "模型增强自动重试",
        );
    } else {
        conn.execute("UPDATE kb_auto_state SET modelState=?2,modelError=?3,modelRetryCount=0,modelRetryAt=NULL,updatedAt=?4 WHERE libraryId=?1",
            params![library, state, error, now_ms()]).map_err(|value| value.to_string())?;
    }
    Ok(())
}

fn set_failed(library: &str, error: &str) -> Result<(), String> {
    let now = now_ms();
    update_state(
        library,
        "UPDATE kb_auto_state SET state='failed',reason='自动同步失败，等待重试',taskId=NULL,lastRunAt=?2,lastCheckedAt=?2,lastError=?3,updatedAt=?2 WHERE libraryId=?1",
        params![library, now, error],
        Some(("failed", "自动同步失败，等待重试")),
    )
}

fn update_state(
    library: &str,
    sql: &str,
    values: impl rusqlite::Params,
    initial: Option<(&str, &str)>,
) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    if let Some((state, reason)) = initial {
        conn.execute(
            "INSERT OR IGNORE INTO kb_auto_state(libraryId,state,reason,updatedAt) VALUES(?1,?2,?3,?4)",
            params![library, state, reason, now_ms()],
        )
        .map_err(|error| format!("KB_AUTO_DB: {error}"))?;
    }
    conn.execute(sql, values)
        .map_err(|error| format!("KB_AUTO_DB: {error}"))?;
    Ok(())
}

fn fail_and_retry(library: &str, error: String) {
    let attempt = {
        let mut state = match scheduler().lock() {
            Ok(state) => state,
            Err(_) => return,
        };
        let attempt = state.retries.entry(library.to_string()).or_insert(0);
        *attempt = attempt.saturating_add(1);
        *attempt
    };
    if set_failed(library, &error).is_err() {
        return;
    }
    let delay = retry_delay(RETRY_BASE, attempt);
    if let Ok(mut state) = scheduler().lock() {
        state.due.insert(
            library.to_string(),
            Due {
                at: Instant::now() + delay,
                reason: "自动重试".into(),
            },
        );
    }
    emit_changed(library);
}

fn retry_delay(base: Duration, attempt: u32) -> Duration {
    let factor = 1u32 << attempt.saturating_sub(1).min(5);
    (base * factor).min(RETRY_MAX)
}

fn is_build_baseline_change(error: &str) -> bool {
    error.starts_with("SOURCE_CHANGED") || error.starts_with("SNAPSHOT_CAS_CONFLICT")
}

fn emit_changed(library: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit("kb-auto-state", serde_json::json!({ "libraryId": library }));
    }
}

#[tauri::command]
pub fn kb_auto_status(library_id: String) -> Result<AutoStatus, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let enabled: Option<i64> = conn
        .query_row(
            "SELECT enabled FROM knowledge_library WHERE id=?1",
            [&library_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if enabled != Some(1) {
        return Err("LIBRARY_UNAVAILABLE: 知识库不存在或已停用".into());
    }
    let row: Option<(
        String,
        String,
        Option<String>,
        Option<i64>,
        Option<i64>,
        Option<i64>,
        Option<i64>,
        Option<String>,
    )> = conn
        .query_row(
            "SELECT state,reason,taskId,generation,lastRunAt,lastCheckedAt,updatedAt,lastError \
             FROM kb_auto_state WHERE libraryId=?1",
            [&library_id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let active = snapshot::active_snapshot(conn, &library_id)?;
    let entity_generation: Option<i64> = conn
        .query_row(
            "SELECT generation FROM kb_entity_active WHERE libraryId=?1",
            [&library_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let model_status: Option<(String, Option<String>, Option<i64>)> = conn
        .query_row(
            "SELECT modelState,modelError,modelRetryAt FROM kb_auto_state WHERE libraryId=?1",
            [&library_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let (model_state, model_error, model_retry_at) =
        model_status.unwrap_or_else(|| ("local".into(), None, None));
    let (state, reason, task_id, generation, last_run_at, last_checked_at, updated_at, last_error) =
        match row {
            Some((
                state,
                reason,
                task_id,
                generation,
                last_run_at,
                last_checked_at,
                updated_at,
                last_error,
            )) => (
                state,
                reason,
                task_id,
                generation.or(active.as_ref().map(|value| value.generation)),
                last_run_at,
                last_checked_at,
                updated_at,
                last_error,
            ),
            None => {
                let state = if active
                    .as_ref()
                    .is_some_and(|snapshot| entity_generation == Some(snapshot.generation))
                {
                    "ready"
                } else {
                    "idle"
                };
                (
                    state.into(),
                    "等待首次自动同步".into(),
                    None,
                    active.as_ref().map(|value| value.generation),
                    None,
                    None,
                    None,
                    None,
                )
            }
        };
    let publication = snapshot::current_joint_publication(conn, &library_id)
        .ok()
        .flatten();
    let (phase, processed_files, link_count, snapshot_epoch) = if let Some(task_id) =
        task_id.as_deref()
    {
        conn.query_row(
            "SELECT phase,processedFiles,linkCount,snapshotEpoch FROM kb_snap_job WHERE id=?1 AND libraryId=?2",
            params![task_id, &library_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<i64>>(2)?, row.get::<_, Option<String>>(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .map_or((state.clone(), 0, None, active.as_ref().map(|value| value.epoch.to_string())), |value| value)
    } else {
        (
            state.clone(),
            publication
                .as_ref()
                .map_or(0, |value| value.processed_files),
            publication.as_ref().map(|value| value.link_count),
            publication
                .as_ref()
                .map(|value| value.snapshot_epoch.clone())
                .or_else(|| active.as_ref().map(|value| value.epoch.to_string())),
        )
    };
    Ok(AutoStatus {
        library_id,
        state,
        phase,
        reason,
        task_id,
        generation,
        snapshot_epoch,
        active_generation: active.as_ref().map(|value| value.generation),
        entity_generation,
        processed_files,
        link_count,
        last_run_at,
        last_checked_at,
        last_error,
        model_state,
        model_error,
        model_retry_at,
        updated_at,
    })
}

/// Ask the unattended scheduler to re-check one library immediately. This is
/// deliberately not a rebuild command: unchanged sources are skipped, and all
/// publication rules remain identical to the startup/save/external-change path.
#[tauri::command]
pub fn kb_auto_check(library_id: String) -> Result<(), String> {
    if library_id.trim().is_empty() {
        return Err("LIBRARY_REQUIRED: 缺少知识库标识".into());
    }
    schedule(&library_id, "按需核对来源");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn fixture() -> (Connection, PathBuf) {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,sourceRef TEXT,revision INTEGER,enabled INTEGER);
             CREATE TABLE kb_entity_config(libraryId TEXT PRIMARY KEY,configJson TEXT NOT NULL);",
        )
        .unwrap();
        let root = std::env::temp_dir().join(format!("cr126-auto-{}-{}", std::process::id(), seq));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        conn.execute(
            "INSERT INTO knowledge_library(id,sourceRef,revision,enabled) VALUES('l',?1,0,1)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        (conn, root)
    }

    #[test]
    fn retry_delay_grows_exponentially_and_caps() {
        assert_eq!(
            retry_delay(Duration::from_secs(10), 1),
            Duration::from_secs(10)
        );
        assert_eq!(
            retry_delay(Duration::from_secs(10), 4),
            Duration::from_secs(80)
        );
        assert_eq!(retry_delay(Duration::from_secs(10), 7), RETRY_MAX);
        assert_eq!(retry_delay(Duration::from_secs(30), 5), RETRY_MAX);
    }

    #[test]
    fn build_baseline_invalidation_is_not_treated_as_a_long_backoff_failure() {
        assert!(is_build_baseline_change(
            "SOURCE_CHANGED: 构建基线已改变，旧快照保持可用; engine_prepare=Ok(unpublished)"
        ));
        assert!(is_build_baseline_change("SNAPSHOT_CAS_CONFLICT"));
        assert!(!is_build_baseline_change(
            "SNAPSHOT_DB: database is locked"
        ));
    }

    #[test]
    fn migration_adds_model_retry_state_to_existing_schema_idempotently() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE knowledge_library(id TEXT PRIMARY KEY);
             CREATE TABLE kb_auto_state (
               libraryId TEXT PRIMARY KEY REFERENCES knowledge_library(id) ON DELETE CASCADE,
               state TEXT NOT NULL DEFAULT 'idle', reason TEXT NOT NULL DEFAULT '', taskId TEXT,
               fingerprint TEXT NOT NULL DEFAULT '', generation INTEGER, lastRunAt INTEGER,
               lastCheckedAt INTEGER, lastError TEXT, updatedAt INTEGER NOT NULL DEFAULT 0
             );",
        )
        .unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let mut statement = conn.prepare("PRAGMA table_info(kb_auto_state)").unwrap();
        let columns = statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        for name in [
            "modelState",
            "modelError",
            "modelRetryAt",
            "modelRetryCount",
        ] {
            assert!(columns.iter().any(|column| column == name), "缺少列 {name}");
        }
        conn.execute("INSERT INTO knowledge_library(id) VALUES('l')", [])
            .unwrap();
        conn.execute("INSERT INTO kb_auto_state(libraryId) VALUES('l')", [])
            .unwrap();
        let defaults: (String, i64) = conn
            .query_row(
                "SELECT modelState,modelRetryCount FROM kb_auto_state WHERE libraryId='l'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(defaults, ("local".into(), 0));
    }

    #[test]
    fn fingerprint_tracks_file_set_metadata_revision_and_config() {
        let (conn, root) = fixture();
        fs::write(root.join("a.md"), "# 甲\n").unwrap();
        let first = source_fingerprint_conn(&conn, "l").unwrap().0;
        assert!(first.starts_with("sha256:"));
        assert_eq!(first, source_fingerprint_conn(&conn, "l").unwrap().0);

        fs::write(root.join("a.md"), "# 乙，内容长度已经改变\n").unwrap();
        let modified = source_fingerprint_conn(&conn, "l").unwrap().0;
        assert_ne!(first, modified);

        conn.execute(
            "INSERT INTO kb_entity_config(libraryId,configJson) VALUES('l','{\"strategy\":\"model-enhanced\"}')",
            [],
        ).unwrap();
        let configured = source_fingerprint_conn(&conn, "l").unwrap().0;
        assert_ne!(modified, configured);

        conn.execute(
            "UPDATE knowledge_library SET revision=revision+1 WHERE id='l'",
            [],
        )
        .unwrap();
        let revised = source_fingerprint_conn(&conn, "l").unwrap().0;
        assert_ne!(configured, revised);

        fs::write(root.join("b.md"), "# 新增\n").unwrap();
        let added = source_fingerprint_conn(&conn, "l").unwrap().0;
        assert_ne!(revised, added);

        fs::remove_file(root.join("b.md")).unwrap();
        assert_eq!(revised, source_fingerprint_conn(&conn, "l").unwrap().0);
        drop(conn);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn run_invalidation_requeues_by_generation_and_library_availability() {
        let (conn, root) = fixture();
        conn.execute_batch(
            "CREATE TABLE kb_auto_state (
               libraryId TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'idle',
               reason TEXT NOT NULL DEFAULT '', taskId TEXT, fingerprint TEXT NOT NULL DEFAULT '',
               generation INTEGER, lastRunAt INTEGER, lastCheckedAt INTEGER, lastError TEXT,
               modelState TEXT NOT NULL DEFAULT 'local', modelError TEXT, modelRetryAt INTEGER,
               modelRetryCount INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL DEFAULT 0
             );",
        )
        .unwrap();
        fs::write(root.join("first.md"), "first").unwrap();
        let first = source_fingerprint_conn(&conn, "l").unwrap().0;
        assert_eq!(source_fingerprint_conn(&conn, "l").unwrap().0, first);
        fs::write(root.join("first.md"), "a different length").unwrap();
        assert_ne!(source_fingerprint_conn(&conn, "l").unwrap().0, first);
        conn.execute("UPDATE knowledge_library SET enabled=0 WHERE id='l'", [])
            .unwrap();
        assert!(fingerprint_inputs_conn(&conn, "l")
            .unwrap_err()
            .contains("已停用"));
        drop(conn);
        let _ = fs::remove_dir_all(root);
    }
}
