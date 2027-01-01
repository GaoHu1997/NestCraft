//! AI 会话：CLI 适配器（spawn claude/codex/grok 非交互模式）+ 会话/消息持久化 + 流式事件。
//!
//! 桥接协议对照 jetbrains-cc-gui 的 ai-bridge（见 docs/tmp/ref-analysis-jetbrains-cc-gui.md）：
//! - claude：`claude -p --output-format stream-json --verbose --include-partial-messages`
//!   stdout JSONL：system/assistant/user/result；stream_event 携带增量
//! - codex：`codex exec --json -m <model>`，`-c model_reasoning_effort="<effort>"`
//! - grok：`grok agent stdio`，ACP 流式输出与一次性工具审批。
//!
//! 运行快照语义（CR-012）：会话开始时锁定 cli/model/effort；运行中禁止原地切换。

use super::platform_turn_lifecycle as lifecycle;
use crate::db;
use crate::models::*;
use regex::Regex;

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tokio::process::{Child, Command};
use tokio::sync::watch;

#[path = "chat_approval_history.rs"]
mod approval_history;
#[path = "chat_codex_dispatch.rs"]
mod codex_dispatch;
#[path = "chat_cr200.rs"]
mod cr200;
#[path = "chat_cr130.rs"]
mod defaults;
pub use cr200::NewSessionDraft;
#[path = "external_chat/bridge.rs"]
pub(crate) mod external_bridge;
#[path = "chat_stats.rs"]
pub(crate) mod stats;
#[path = "chat_title.rs"]
mod task_title;
#[path = "chat_title_sidecar.rs"]
mod title_sidecar;
#[path = "chat_work_timing.rs"]
mod work_timing;
pub(crate) use defaults::stored_platform_permission;

/// 每个注册项带独立 turn ID；旧任务的清理不得移除新代次。
struct RunningEntry {
    turn_id: String,
    /// 平台主会话使用接纳的用户消息ID作为流式轮次ID；CLI直接使用turn_id。
    approval_turn_id: Option<String>,
    abort: watch::Sender<bool>,
}
static RUNNING: Mutex<BTreeMap<String, RunningEntry>> = Mutex::new(BTreeMap::new());
/// CR-119：浏览器收栏守卫只读当前轮次，不改变会话执行状态。
pub(crate) fn browser_turn(session: &str) -> Option<String> {
    RUNNING
        .lock()
        .ok()
        .and_then(|r| r.get(session).map(|e| e.turn_id.clone()))
}
pub(crate) fn browser_cancelled(session: &str) -> bool {
    RUNNING
        .lock()
        .map(|r| r.get(session).is_some_and(|entry| *entry.abort.borrow()))
        .unwrap_or(true)
}

fn approval_turn(session: &str) -> Option<String> {
    RUNNING.lock().ok()?.get(session).map(|entry| {
        entry
            .approval_turn_id
            .as_ref()
            .unwrap_or(&entry.turn_id)
            .clone()
    })
}

/// 产物scope只接宿主正在持有的同一轮取消信号；不存在或轮次不符时失败关闭。
pub(crate) fn image_scope_cancel(session: &str, turn: &str) -> Option<watch::Receiver<bool>> {
    let running = RUNNING.lock().ok()?;
    let entry = running.get(session)?;
    let current = entry.approval_turn_id.as_deref().unwrap_or(&entry.turn_id);
    if current != turn {
        return None;
    }
    Some(entry.abort.subscribe())
}

/// CR-141 隔离屏障只取得真实原轮 sender；不会编入普通或发布软件。
#[cfg(test)]
pub(crate) fn test_turn_cancel_sender(session: &str, turn: &str) -> Option<watch::Sender<bool>> {
    let running = RUNNING.lock().ok()?;
    let entry = running.get(session)?;
    if entry.approval_turn_id.as_deref().unwrap_or(&entry.turn_id) != turn {
        return None;
    }
    Some(entry.abort.clone())
}

fn release_turn(running: &mut BTreeMap<String, RunningEntry>, session_id: &str, turn_id: &str) {
    if running.get(session_id).map(|entry| entry.turn_id.as_str()) == Some(turn_id) {
        running.remove(session_id);
    }
}

pub(crate) struct RunningTurn {
    session_id: String,
    turn_id: String,
    platform_user_id: Option<String>,
}
impl RunningTurn {
    fn turn_id(&self) -> &str {
        &self.turn_id
    }
    pub(crate) fn bind_platform_user(&mut self, user_id: &str) {
        self.platform_user_id = Some(user_id.to_owned());
        if let Ok(mut running) = RUNNING.lock() {
            if let Some(entry) = running
                .get_mut(&self.session_id)
                .filter(|entry| entry.turn_id == self.turn_id)
            {
                entry.approval_turn_id = Some(user_id.to_owned());
            }
        }
    }

    fn release(&self) {
        if let Ok(mut running) = RUNNING.lock() {
            release_turn(&mut running, &self.session_id, &self.turn_id);
        }
    }

    fn close_then_release(
        &self,
        close: impl FnOnce() -> Result<bool, String>,
    ) -> Result<bool, String> {
        let result = close();
        self.release();
        result
    }
}
impl Drop for RunningTurn {
    fn drop(&mut self) {
        if let Some(user_id) = self.platform_user_id.as_deref() {
            if let Ok(guard) = db::conn() {
                if let Some(conn) = guard.as_ref() {
                    // Keep the DB -> RUNNING order and the DB guard through release.
                    // If this write fails, admission rejects the durable accepted row.
                    let _ = self.close_then_release(|| {
                        lifecycle::interrupt_aborted(
                            conn,
                            &self.session_id,
                            user_id,
                            lifecycle::owner_epoch(),
                        )
                    });
                    return;
                }
            }
        }
        self.release();
    }
}

fn insert_turn(
    running: &mut BTreeMap<String, RunningEntry>,
    session_id: &str,
    entry: RunningEntry,
) -> Result<(), String> {
    if running.contains_key(session_id) {
        return Err("会话已有进行中的发送，请等待或停止".into());
    }
    running.insert(session_id.to_string(), entry);
    Ok(())
}

pub(crate) fn reserve_turn(
    session_id: &str,
) -> Result<(RunningTurn, watch::Receiver<bool>), String> {
    // 锁顺序统一 DB -> RUNNING，与修改/删除会话及项目更换根目录互斥。
    let guard = db::conn()?;
    reserve_turn_on(guard.as_ref().ok_or("db not initialized")?, session_id)
}

fn reserve_turn_on(
    conn: &rusqlite::Connection,
    session_id: &str,
) -> Result<(RunningTurn, watch::Receiver<bool>), String> {
    let mut running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?;
    if running.contains_key(session_id) {
        return Err("会话已有进行中的发送，请等待或停止".into());
    }
    lifecycle::require_settled_current_epoch(conn, session_id)?;
    let turn_id = new_id("turn");
    let (abort, receiver) = watch::channel(false);
    insert_turn(
        &mut running,
        session_id,
        RunningEntry {
            turn_id: turn_id.clone(),
            approval_turn_id: None,
            abort,
        },
    )?;
    Ok((
        RunningTurn {
            session_id: session_id.to_string(),
            turn_id,
            platform_user_id: None,
        },
        receiver,
    ))
}

#[tauri::command]
pub fn chat_status(id: String) -> bool {
    if db::conn()
        .and_then(|guard| require_user_session(guard.as_ref().ok_or("db not initialized")?, &id))
        .is_err()
    {
        return false;
    }
    is_running(&id)
}

/// BUG-004：绑定派生用的运行态。锁失败时按「运行中」保守处理，宁可不显示阻塞也不误锁输入。
pub(crate) fn is_running(session_id: &str) -> bool {
    RUNNING
        .lock()
        .map(|r| r.contains_key(session_id))
        .unwrap_or(true)
}

pub(crate) fn project_is_running(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> Result<bool, String> {
    let mut statement = conn
        .prepare("SELECT id FROM session WHERE projectId=?1")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([project_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let ids = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?;
    Ok(ids.iter().any(|id| running.contains_key(id)))
}

struct DispatchHolder(Option<crate::commands::dispatch::DispatchConfig>);
impl Drop for DispatchHolder {
    fn drop(&mut self) {
        if let Some(config) = &self.0 {
            crate::commands::dispatch::cleanup(config);
        }
    }
}

fn spawn_cmd(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
}

#[derive(Default, Debug)]
pub(crate) struct FeatureBinding {
    pub feature_id: Option<String>,
    pub feature_title: Option<String>,
    pub feature_source_hash: Option<String>,
}

/// CR-047：执行会话必须绑定本项目中可解析的唯一Feature；普通会话保持无Feature。
pub(crate) fn resolve_execution_feature(
    conn: &rusqlite::Connection,
    project_id: Option<&str>,
    feature_id: Option<&str>,
) -> Result<FeatureBinding, String> {
    let feature_id = feature_id.map(str::trim).filter(|value| !value.is_empty());
    let Some(feature_id) = feature_id else {
        return Ok(FeatureBinding::default());
    };
    let project_id = project_id.ok_or("执行会话必须指定所属项目")?;
    let (kind, parent, title, hash): (String, Option<String>, String, String) = conn.query_row(
        "SELECT type, parentId, title, contentHash FROM requirement_index WHERE projectId=?1 AND entityId=?2",
        rusqlite::params![project_id, feature_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    ).map_err(|_| format!("执行特性 {feature_id} 不存在或不属于该项目"))?;
    if kind != "feature" {
        return Err(format!(
            "{feature_id} 不是特性（Feature），不能创建执行会话"
        ));
    }
    let parent = parent
        .ok_or_else(|| format!("特性 {feature_id} 缺少所属Epic；源关系不完整，不能创建执行会话"))?;
    let parent_kind: String = conn
        .query_row(
            "SELECT type FROM requirement_index WHERE projectId=?1 AND entityId=?2",
            rusqlite::params![project_id, parent],
            |row| row.get(0),
        )
        .map_err(|_| format!("特性 {feature_id} 的父项 {parent} 不在本项目源索引中"))?;
    if parent_kind != "epic" {
        return Err(format!(
            "特性 {feature_id} 的父项 {parent} 不是Epic；源关系异常，不能创建执行会话"
        ));
    }
    Ok(FeatureBinding {
        feature_id: Some(feature_id.to_string()),
        feature_title: Some(title),
        feature_source_hash: Some(hash),
    })
}

fn session_row(row: &rusqlite::Row) -> rusqlite::Result<SessionMeta> {
    let id: String = row.get(0)?;
    // BUG-004：运行态参与绑定派生；运行中的会话不显示「待确认重建」也不锁输入。
    let running = is_running(&id);
    session_row_with_running(row, id, running)
}

// 调用方持有 RUNNING guard 时传入已核验的状态，防止重复获取同一把锁。
fn session_row_with_running(
    row: &rusqlite::Row,
    id: String,
    running: bool,
) -> rusqlite::Result<SessionMeta> {
    let session_role = row
        .get::<_, Option<String>>(16)?
        .unwrap_or_else(|| "ordinary".into());
    // CR-037：绑定派生视图只含状态/原因/脱敏指纹/期望修订，原引用永不出后端。
    let thread_ref: Option<String> = row.get(17)?;
    let binding_revision: i64 = row.get(18)?;
    let confirmed_turn_id: Option<String> = row.get(19)?;
    let last_outcome: Option<String> = row.get(20)?;
    let last_reason: Option<String> = row.get(21)?;
    let message_count: i64 = row.get(12)?;
    // BUG-003：绑定派生必须按运行通道分流；runner 列与 SessionMeta.runner 同源（下标 23）。
    let cli_id: String = row.get::<_, Option<String>>(4)?.unwrap_or_default();
    let runner: String = row
        .get::<_, Option<String>>(23)?
        .unwrap_or_else(|| "cli".into());
    let binding = crate::commands::chat_binding::derive_view(
        &session_role,
        &runner,
        running,
        cli_id.as_str(),
        thread_ref.as_deref(),
        binding_revision,
        confirmed_turn_id.as_deref(),
        last_outcome.as_deref(),
        last_reason.as_deref(),
        message_count,
    );
    Ok(SessionMeta {
        id,
        project_id: row.get(1)?,
        server_id: row.get(2)?,
        title: row.get(3)?,
        cli_id: row.get(4)?,
        provider_id: row.get(5)?,
        model_id: row.get(6)?,
        effort: row.get(7)?,
        draft: row.get(8)?,
        unread: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        message_count,
        feature_id: row.get(13)?,
        feature_title: row.get(14)?,
        feature_source_hash: row.get(15)?,
        session_role,
        binding,
        pinned_at: row.get(22)?,
        // CR-069：会话运行通道；列序见 SESSION_COLUMNS（pinnedAt=22，runner=23）。
        runner,
        // CR-104：会话权限档位；列序见 SESSION_COLUMNS（permissionMode=24）。
        permission_mode: row.get::<_, Option<String>>(24)?,
    })
}

const SESSION_COLUMNS: &str = "s.id, s.projectId, s.serverId, s.title, s.cliId, s.providerId, s.modelId, s.effort, s.draft, s.unread, s.createdAt, s.updatedAt, (SELECT COUNT(*) FROM message m WHERE m.sessionId = s.id) AS cnt, s.featureId, s.featureTitle, s.featureSourceHash, s.sessionRole, \
    s.nativeThreadRef, s.nativeBindingRevision, s.nativeConfirmedTurnId, \
    (SELECT t.outcome FROM execution_session_turn t WHERE t.sessionId = s.id ORDER BY t.createdAt DESC, t.rowid DESC LIMIT 1), \
    (SELECT t.reasonCode FROM execution_session_turn t WHERE t.sessionId = s.id ORDER BY t.createdAt DESC, t.rowid DESC LIMIT 1), \
    s.pinnedAt, s.runner, s.permissionMode";

/* ---------- CR-196：会话归档（独立 session_archive 表，不改 session 表结构） ---------- */

/// CR-196：归档表幂等建表；独立表让既有会话单测夹具（未建该表）保持原行为。
pub(crate) fn ensure_session_archive_table(conn: &rusqlite::Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_archive (
            sessionId TEXT PRIMARY KEY,
            archivedAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_session_archive_archived ON session_archive(archivedAt DESC);",
    )
    .map_err(|e| e.to_string())
}

fn has_session_archive_table(conn: &rusqlite::Connection) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='session_archive')",
        [],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

/// CR-196：历史列表（含分页、全量、搜索）排除已归档会话；旧夹具无归档表时不追加任何条件。
fn active_session_archive_predicate(conn: &rusqlite::Connection) -> Result<&'static str, String> {
    Ok(if has_session_archive_table(conn)? {
        " AND NOT EXISTS (SELECT 1 FROM session_archive arch WHERE arch.sessionId = s.id)"
    } else {
        ""
    })
}

pub(crate) fn archive_session_on(
    conn: &rusqlite::Connection,
    id: &str,
    archived_at: i64,
) -> Result<(), String> {
    ensure_session_archive_table(conn)?;
    conn.execute(
        "INSERT INTO session_archive(sessionId, archivedAt) VALUES(?1, ?2)
         ON CONFLICT(sessionId) DO UPDATE SET archivedAt=?2",
        rusqlite::params![id, archived_at],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn restore_session_on(conn: &rusqlite::Connection, id: &str) -> Result<(), String> {
    if !has_session_archive_table(conn)? {
        return Ok(());
    }
    conn.execute("DELETE FROM session_archive WHERE sessionId=?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn archived_sessions_query(
    conn: &rusqlite::Connection,
) -> Result<Vec<ArchivedSession>, String> {
    if !has_session_archive_table(conn)? {
        return Ok(Vec::new());
    }
    let predicate = user_session_predicate(conn)?;
    let sql = format!(
        "SELECT {}, a.archivedAt FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE {predicate} ORDER BY a.archivedAt DESC, s.updatedAt DESC, s.id DESC",
        SESSION_COLUMNS
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let session = session_row(row)?;
            let archived_at: i64 = row.get(25)?;
            Ok(ArchivedSession {
                session,
                archived_at,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

/// CR-196 v1.2：归档会话每批默认条数与上限（展开分组懒加载）。
const ARCHIVED_PAGE_DEFAULT: i64 = 20;
const ARCHIVED_PAGE_MAX: i64 = 100;

/// CR-196 v1.2：按项目汇总归档会话数量（支持标题关键字，复用 LIKE 转义与用户会话过滤）。
pub(crate) fn archived_project_counts_query(
    conn: &rusqlite::Connection,
    keyword: Option<&str>,
) -> Result<Vec<ArchivedProjectCount>, String> {
    if !has_session_archive_table(conn)? {
        return Ok(Vec::new());
    }
    let predicate = user_session_predicate(conn)?;
    let keyword = keyword.map(str::trim).filter(|k| !k.is_empty());
    let base = format!(
        "SELECT s.projectId, COUNT(*) FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE {predicate}"
    );
    let mapper = |row: &rusqlite::Row<'_>| -> rusqlite::Result<ArchivedProjectCount> {
        Ok(ArchivedProjectCount {
            project_id: row.get(0)?,
            count: row.get(1)?,
        })
    };
    if let Some(kw) = keyword {
        let sql = format!("{base} AND s.title LIKE ? ESCAPE '\\' GROUP BY s.projectId ORDER BY COUNT(*) DESC, s.projectId ASC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([format!("%{}%", escape_like(kw))], mapper)
            .map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    } else {
        let sql = format!("{base} GROUP BY s.projectId ORDER BY COUNT(*) DESC, s.projectId ASC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], mapper).map_err(|e| e.to_string())?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }
}

/// CR-196 v1.2：归档会话分页查询（项目 / 未归属 / 标题关键字过滤，按归档时刻倒序）。
pub(crate) fn archived_sessions_page_query(
    conn: &rusqlite::Connection,
    project_id: Option<&str>,
    unassigned_only: bool,
    keyword: Option<&str>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<ArchivedSessionPage, String> {
    if !has_session_archive_table(conn)? {
        return Ok(ArchivedSessionPage {
            items: Vec::new(),
            total: 0,
            has_more: false,
        });
    }
    use rusqlite::types::Value;
    let predicate = user_session_predicate(conn)?;
    let keyword = keyword.map(str::trim).filter(|k| !k.is_empty());
    let offset = offset.unwrap_or(0).max(0);
    let limit = limit
        .unwrap_or(ARCHIVED_PAGE_DEFAULT)
        .clamp(1, ARCHIVED_PAGE_MAX);

    let mut where_sql = predicate.to_string();
    let mut params: Vec<Value> = Vec::new();
    if let Some(pid) = project_id.filter(|p| !p.is_empty()) {
        where_sql.push_str(" AND s.projectId = ?");
        params.push(Value::Text(pid.to_string()));
    } else if unassigned_only {
        where_sql.push_str(" AND s.projectId IS NULL");
    }
    if let Some(kw) = keyword {
        where_sql.push_str(" AND s.title LIKE ? ESCAPE '\\'");
        params.push(Value::Text(format!("%{}%", escape_like(kw))));
    }

    let total: i64 = conn
        .query_row(
            &format!("SELECT COUNT(*) FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE {where_sql}"),
            rusqlite::params_from_iter(params.iter()),
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;

    let sql = format!(
        "SELECT {}, a.archivedAt FROM session s JOIN session_archive a ON a.sessionId = s.id WHERE {where_sql} ORDER BY a.archivedAt DESC, s.updatedAt DESC, s.id DESC LIMIT ? OFFSET ?",
        SESSION_COLUMNS
    );
    let mut list_params = params;
    list_params.push(Value::Integer(limit));
    list_params.push(Value::Integer(offset));
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let items: Vec<ArchivedSession> = stmt
        .query_map(rusqlite::params_from_iter(list_params.iter()), |row| {
            let session = session_row(row)?;
            let archived_at: i64 = row.get(25)?;
            Ok(ArchivedSession {
                session,
                archived_at,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    let loaded = offset.saturating_add(items.len() as i64);
    let has_more = loaded < total;
    Ok(ArchivedSessionPage {
        items,
        total,
        has_more,
    })
}

// ---------- 会话 CRUD ----------

/// 受管运行由宿主建立回执绑定，旧会话没有绑定时保留原有归属。
fn user_session_predicate(conn: &rusqlite::Connection) -> Result<&'static str, String> {
    let has_bindings: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='execution_consumer_session_v1')",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if !has_bindings {
        return Ok("s.id NOT GLOB 'agent-*'");
    }
    Ok("s.id NOT GLOB 'agent-*' AND NOT EXISTS (
        SELECT 1 FROM execution_consumer_session_v1 binding
        JOIN execution_worker_receipt receipt ON receipt.id=binding.receiptId AND receipt.projectId=s.projectId
        WHERE binding.sessionId=s.id
          AND json_extract(binding.identityJson, '$.session')=s.id
          AND json_extract(binding.identityJson, '$.receipt')=receipt.id
          AND json_extract(binding.identityJson, '$.run.projectId')=receipt.projectId
          AND json_extract(binding.identityJson, '$.run.taskId')=receipt.taskId
          AND json_extract(binding.identityJson, '$.run.attemptId')=receipt.attemptId
          AND json_extract(binding.identityJson, '$.run.taskFence')=receipt.taskFence
          AND json_extract(binding.identityJson, '$.run.planHash')=receipt.planHash
    )")
}

pub(crate) fn require_user_session(conn: &rusqlite::Connection, id: &str) -> Result<(), String> {
    let predicate = user_session_predicate(conn)?;
    let visible: bool = conn
        .query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM session s WHERE s.id=?1 AND {predicate})"),
            [id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if visible {
        Ok(())
    } else {
        Err("会话不存在".into())
    }
}

#[tauri::command]
pub fn chat_sessions(project_id: Option<String>) -> Result<Vec<SessionMeta>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let predicate = user_session_predicate(conn)?;
    let archive = active_session_archive_predicate(conn)?;
    let sql = format!(
        "SELECT {} FROM session s WHERE {predicate}{archive} {} ORDER BY s.updatedAt DESC",
        SESSION_COLUMNS,
        match &project_id {
            Some(_) => "AND s.projectId = ?1",
            None => "",
        }
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = if let Some(pid) = &project_id {
        stmt.query_map([pid], session_row)
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect()
    } else {
        stmt.query_map([], session_row)
            .map_err(|e| e.to_string())?
            .filter_map(|r| r.ok())
            .collect()
    };
    Ok(rows)
}

/// CR-063：会话历史每批默认条数与上限。
const SESSION_PAGE_DEFAULT: i64 = 20;
const SESSION_PAGE_MAX: i64 = 100;

/// CR-063：LIKE 关键词转义，避免 % / _ / \ 被当作通配符。
fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '%' => out.push_str("\\%"),
            '_' => out.push_str("\\_"),
            _ => out.push(ch),
        }
    }
    out
}

/// CR-063：会话历史游标分页 + 当前作用域标题搜索。
/// 作用域与 `ChatPanel.filterSessions` 逐分支一致；游标为 (updatedAt, id) 键集，避免 OFFSET 漂移。
#[tauri::command]
pub fn chat_sessions_page(
    project_id: Option<String>,
    server_id: Option<String>,
    keyword: Option<String>,
    cursor_pinned_at: Option<i64>,
    cursor_updated_at: Option<i64>,
    cursor_id: Option<String>,
    limit: Option<i64>,
) -> Result<SessionPage, String> {
    let cursor = match (cursor_pinned_at, cursor_updated_at, cursor_id) {
        (None, None, None) => None,
        (Some(pinned_at), Some(updated_at), Some(id)) => Some((pinned_at, updated_at, id)),
        _ => return Err("分页游标不完整".into()),
    };
    let keyword = keyword
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());

    db::with_read_conn(|conn| {
        sessions_page_query(
            conn,
            project_id.as_deref(),
            server_id.as_deref(),
            keyword.as_deref(),
            cursor,
            limit,
        )
    })
}

/// CR-063/CR-065：分页查询主体（命令与单测共用）。
pub(crate) fn sessions_page_query(
    conn: &rusqlite::Connection,
    project_id: Option<&str>,
    server_id: Option<&str>,
    keyword: Option<&str>,
    cursor: Option<(i64, i64, String)>,
    limit: Option<i64>,
) -> Result<SessionPage, String> {
    use rusqlite::types::Value;

    let limit = limit
        .unwrap_or(SESSION_PAGE_DEFAULT)
        .clamp(1, SESSION_PAGE_MAX);
    // 纯空白等价于无关键词（命令层已 trim，这里再防御一次，便于单测直接调用）。
    let keyword = keyword.map(str::trim).filter(|k| !k.is_empty());

    let (scope_sql, scope_params): (&str, Vec<Value>) = match (project_id, server_id) {
        (Some(p), Some(s)) => (
            "s.projectId = ? AND s.serverId = ?",
            vec![Value::Text(p.into()), Value::Text(s.into())],
        ),
        (Some(p), None) => ("s.projectId = ?", vec![Value::Text(p.into())]),
        (None, Some(s)) => ("s.serverId = ?", vec![Value::Text(s.into())]),
        (None, None) => ("s.projectId IS NULL AND s.serverId IS NULL", vec![]),
    };

    let mut where_sql = format!(
        "{scope_sql} AND {}{}",
        user_session_predicate(conn)?,
        active_session_archive_predicate(conn)?
    );
    let mut where_params = scope_params;
    if let Some(kw) = keyword {
        where_sql.push_str(" AND s.title LIKE ? ESCAPE '\\'");
        where_params.push(Value::Text(format!("%{}%", escape_like(kw))));
    }

    // 单连接 + Mutex 串行：两条查询之间没有并发写插入，total 与 items 同源。
    let total: i64 = {
        let sql = format!("SELECT COUNT(*) FROM session s WHERE {where_sql}");
        conn.query_row(
            &sql,
            rusqlite::params_from_iter(where_params.iter()),
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?
    };

    let mut list_sql = format!(
        "SELECT {} FROM session s WHERE {where_sql}",
        SESSION_COLUMNS
    );
    let mut list_params = where_params;
    if let Some((pinned_at, updated_at, id)) = &cursor {
        list_sql.push_str(" AND (s.pinnedAt < ? OR (s.pinnedAt = ? AND s.updatedAt < ?) OR (s.pinnedAt = ? AND s.updatedAt = ? AND s.id < ?))");
        list_params.push(Value::Integer(*pinned_at));
        list_params.push(Value::Integer(*pinned_at));
        list_params.push(Value::Integer(*updated_at));
        list_params.push(Value::Integer(*pinned_at));
        list_params.push(Value::Integer(*updated_at));
        list_params.push(Value::Text(id.clone()));
    }
    list_sql.push_str(" ORDER BY s.pinnedAt DESC, s.updatedAt DESC, s.id DESC LIMIT ?");
    list_params.push(Value::Integer(limit + 1));

    let mut stmt = conn.prepare(&list_sql).map_err(|e| e.to_string())?;
    let mut items: Vec<SessionMeta> = stmt
        .query_map(rusqlite::params_from_iter(list_params.iter()), session_row)
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    let has_more = items.len() as i64 > limit;
    if has_more {
        items.truncate(limit as usize);
    }
    let next_cursor = if has_more {
        items.last().map(|s| SessionCursor {
            pinned_at: s.pinned_at,
            updated_at: s.updated_at,
            id: s.id.clone(),
        })
    } else {
        None
    };

    Ok(SessionPage {
        items,
        total,
        has_more,
        next_cursor,
    })
}

#[tauri::command]
pub fn chat_session_create(
    project_id: Option<String>,
    server_id: Option<String>,
    cli_id: Option<String>,
    provider_id: Option<String>,
    model_id: Option<String>,
    effort: Option<String>,
    feature_id: Option<String>,
    runner: Option<String>,
    ordinary_defaults: Option<bool>,
    permission_id: Option<String>,
) -> Result<SessionMeta, String> {
    let id = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        create_or_reuse_session(
            conn,
            SessionCreateOptions {
                project_id: project_id.as_deref(),
                server_id: server_id.as_deref(),
                cli_id: cli_id.as_deref(),
                provider_id: provider_id.as_deref(),
                model_id: model_id.as_deref(),
                effort: effort.as_deref(),
                feature_id: feature_id.as_deref(),
                runner: runner.as_deref(),
                permission_id: permission_id.as_deref(),
                ordinary_defaults: ordinary_defaults == Some(true),
            },
        )?
    };
    chat_session_get(id)
}

/* ---------- CR-200：项目新会话草稿与首条消息提升 ---------- */

#[tauri::command]
pub fn chat_new_draft_get(project_id: String) -> Result<Option<NewSessionDraft>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    cr200::read_project_draft(conn, &project_id)
}

#[tauri::command]
pub fn chat_new_draft_save(
    project_id: String,
    draft: NewSessionDraft,
    expected_revision: Option<i64>,
) -> Result<Option<NewSessionDraft>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    cr200::save_project_draft(conn, &project_id, draft, expected_revision)
}

#[tauri::command]
pub fn chat_new_draft_clear(project_id: String) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    cr200::clear_project_draft(conn, &project_id)
}

#[tauri::command]
pub fn chat_session_promote_draft(
    project_id: String,
    expected_revision: Option<i64>,
    runner: Option<String>,
    cli_id: Option<String>,
    provider_id: Option<String>,
    model_id: Option<String>,
    effort: Option<String>,
    permission_id: Option<String>,
) -> Result<SessionMeta, String> {
    let id = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        cr200::promote_project_draft(
            conn,
            cr200::PromoteDraftOptions {
                project_id: &project_id,
                expected_revision,
                runner: runner.as_deref(),
                cli_id: cli_id.as_deref(),
                provider_id: provider_id.as_deref(),
                model_id: model_id.as_deref(),
                effort: effort.as_deref(),
                permission_id: permission_id.as_deref(),
            },
        )?
    };
    chat_session_get(id)
}

#[tauri::command]
pub fn chat_restore_cr200_backup(path: String) -> Result<usize, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    cr200::restore_cr200_backup(conn, std::path::Path::new(&path))
}

pub(crate) fn migrate_cr200_drafts(
    conn: &rusqlite::Connection,
    data_dir: &std::path::Path,
) -> Result<(usize, usize, usize, Option<std::path::PathBuf>), String> {
    cr200::migrate_cr200(conn, data_dir)
}

#[derive(Default)]
struct SessionCreateOptions<'a> {
    project_id: Option<&'a str>,
    server_id: Option<&'a str>,
    cli_id: Option<&'a str>,
    provider_id: Option<&'a str>,
    model_id: Option<&'a str>,
    effort: Option<&'a str>,
    feature_id: Option<&'a str>,
    runner: Option<&'a str>,
    permission_id: Option<&'a str>,
    ordinary_defaults: bool,
}

fn create_or_reuse_session(
    conn: &rusqlite::Connection,
    options: SessionCreateOptions<'_>,
) -> Result<String, String> {
    let SessionCreateOptions {
        project_id,
        server_id,
        cli_id,
        provider_id,
        model_id,
        effort,
        feature_id,
        runner,
        permission_id,
        ordinary_defaults,
    } = options;
    super::external_chat::policy::require_active(cli_id)?;
    let binding = resolve_execution_feature(conn, project_id, feature_id)?;
    // CR-200：普通项目新会话不再立即落 session 行，也不复用旧持久化空白会话；
    // 未发送内容由项目草稿态保存，首条消息发送时通过 chat_session_promote_draft 提升。
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let role = if binding.feature_id.is_some() {
        "executor"
    } else {
        "ordinary"
    };
    let title = binding
        .feature_id
        .as_ref()
        .map(|id| match &binding.feature_title {
            Some(name) => format!("执行 {id} · {name}"),
            None => format!("执行 {id}"),
        })
        .unwrap_or_else(|| "新会话".into());
    // CR-069：未传通道的既有调用继续默认为 CLI。
    let use_defaults = role == "ordinary" && ordinary_defaults;
    let runner = match runner {
        None | Some("") if use_defaults => "platform",
        None | Some("") => "cli",
        Some("cli") => "cli",
        Some("platform") => "platform",
        Some(other) => return Err(format!("未知会话运行通道：{other}")),
    };
    let cli_id = if use_defaults && runner == "platform" {
        None
    } else {
        cli_id
    };
    let default_choice = if use_defaults {
        let choice = match (provider_id, model_id) {
            (Some(provider), Some(model)) => Some(defaults::ModelChoice {
                provider_id: provider.into(),
                model_id: model.into(),
                effort: effort.map(str::to_string),
            }),
            _ => defaults::last_model(&tx)?,
        };
        defaults::initialize_model(&defaults::candidates(&tx)?, runner, cli_id, choice)
    } else {
        None
    };
    let (provider_id, model_id, effort) = if use_defaults {
        (
            default_choice.as_ref().map(|c| c.provider_id.as_str()),
            default_choice.as_ref().map(|c| c.model_id.as_str()),
            default_choice.as_ref().and_then(|c| c.effort.as_deref()),
        )
    } else {
        (provider_id, model_id, effort)
    };
    let permission_mode = if use_defaults {
        Some(defaults::default_permission(&tx, runner, cli_id)?)
    } else {
        permission_id
            .map(|mode| session_permission_snapshot(runner, mode).map(str::to_string))
            .transpose()?
    };
    let id = new_id("user");
    let now = now_ms();
    tx.execute(
        "INSERT INTO session (id, projectId, serverId, title, cliId, providerId, modelId, effort, draft, createdAt, updatedAt, featureId, featureTitle, featureSourceHash, sessionRole, runner, permissionMode)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'',?9,?9,?10,?11,?12,?13,?14,?15)",
        rusqlite::params![id, project_id, server_id, title, cli_id, provider_id, model_id, effort, now, binding.feature_id, binding.feature_title, binding.feature_source_hash, role, runner, permission_mode],
    )
    .map_err(|e| e.to_string())?;
    if role == "ordinary" {
        task_title::initialize(&tx, &id, now)?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub fn chat_session_get(id: String) -> Result<SessionMeta, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &id)?;
    load_session(conn, &id)
}

pub(super) fn load_session(conn: &rusqlite::Connection, id: &str) -> Result<SessionMeta, String> {
    // BUG-024：只恢复本会话已核验的遗留停止线程；失败不影响历史查看。
    if !is_running(id) {
        if let Ok(root) = crate::storage_layout::root() {
            let _ = crate::commands::chat_recovery::recover_codex_binding(conn, id, &root, None);
        }
    }
    conn.query_row(
        &format!("SELECT {} FROM session s WHERE s.id=?1", SESSION_COLUMNS),
        [id],
        session_row,
    )
    .map_err(|e| e.to_string())
}

fn session_permission_snapshot<'a>(
    runner: &str,
    permission_id: &'a str,
) -> Result<&'a str, String> {
    let next = permission_id.trim();
    if runner == "platform" {
        return defaults::platform_snapshot(next);
    }
    if matches!(next, "default" | "plan" | "agent" | "auto" | "full") {
        Ok(next)
    } else {
        Err(format!("未知会话权限档位：{next}"))
    }
}

/// CR-104：把对应运行通道的会话权限档位持久化到 session，拒绝未知值。
#[tauri::command]
pub fn chat_session_set_permission(
    id: String,
    permission_id: String,
) -> Result<SessionMeta, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &id)?;
    let running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?;
    if running.contains_key(&id) {
        return Err("会话运行中或有待审操作，禁止修改执行配置".into());
    }
    let sql = format!("SELECT {} FROM session s WHERE s.id=?1", SESSION_COLUMNS);
    let current = conn
        .query_row(&sql, [&id], |row| {
            session_row_with_running(row, row.get(0)?, false)
        })
        .map_err(|e| e.to_string())?;
    let next = permission_id.trim();
    let stored = if current.runner == "platform" {
        if current.session_role != "ordinary" {
            return Err("执行会话权限由执行计划决定".into());
        }
        defaults::platform_snapshot(next)?
    } else {
        validate_permission(
            current.cli_id.as_deref().ok_or("会话未选择 CLI")?,
            Some(next),
        )?;
        next
    };
    crate::commands::platform_agent::invalidate_approvals(&id);
    conn.execute(
        "UPDATE session SET permissionMode=?2 WHERE id=?1",
        rusqlite::params![id, stored],
    )
    .map_err(|e| e.to_string())?;
    conn.query_row(&sql, [&id], |row| {
        session_row_with_running(row, row.get(0)?, false)
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_session_update(
    id: String,
    title: Option<String>,
    draft: Option<String>,
    cli_id: Option<String>,
    provider_id: Option<String>,
    model_id: Option<String>,
    effort: Option<String>,
    unread: Option<String>,
    runner: Option<String>,
    ordinary_configuration: Option<bool>,
    expected_provider_id: Option<String>,
    expected_model_id: Option<String>,
) -> Result<Option<SessionMeta>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &id)?;
    let running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?;
    if ordinary_configuration == Some(true) {
        if running.contains_key(&id) {
            return Err("会话运行中或有待审操作，禁止修改执行配置".into());
        }
        return configure_ordinary_session_with_expected(
            conn,
            &id,
            runner,
            cli_id,
            provider_id,
            model_id,
            effort,
            expected_provider_id.as_deref(),
            expected_model_id.as_deref(),
        )
        .map(Some);
    }
    if cli_id.is_some()
        || provider_id.is_some()
        || model_id.is_some()
        || effort.is_some()
        || runner.is_some()
    {
        use rusqlite::OptionalExtension;
        let current_cli: Option<String> = conn
            .query_row(
                "SELECT cliId FROM session WHERE id=?1 AND COALESCE(runner,'cli')='cli'",
                [&id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();
        super::external_chat::policy::require_active(current_cli.as_deref())?;
    }
    // 运行中禁止修改执行配置（运行快照锁定）
    if running.contains_key(&id)
        && (cli_id.is_some()
            || provider_id.is_some()
            || model_id.is_some()
            || effort.is_some()
            || runner.is_some())
    {
        return Err("会话运行中或有待审操作，禁止修改执行配置".into());
    }
    // CR-069：只有在会话没有消息且未运行时才允许切换运行通道。中途切换会让上下文
    // 格式与续接语义完全不同（CLI 有原生线程引用，平台通道没有），混合状态无法保证一致。
    if let Some(next) = runner.as_deref() {
        let msg_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM message WHERE sessionId=?1",
                [&id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if msg_count > 0 {
            return Err("已有消息的会话不能切换运行通道；请新建会话".into());
        }
        if running.contains_key(&id) {
            return Err("会话正在运行，不能切换运行通道".into());
        }
        match next {
            "cli" | "platform" => {}
            other => return Err(format!("未知会话运行通道：{other}")),
        }
    }
    // CR-037 / STORY-011 AC-05：非空会话（有消息或已有原生绑定）禁止原地换 CLI——
    // 前端改为确认后另建会话；空会话维持原地修改。
    if let Some(new_cli) = cli_id.as_deref() {
        super::external_chat::policy::require_active(Some(new_cli))?;
        let (current_cli, msg_count, has_binding): (Option<String>, i64, i64) = conn.query_row(
            "SELECT cliId,
                    (SELECT COUNT(*) FROM message WHERE sessionId=?1),
                    (SELECT COUNT(*) FROM session WHERE id=?1 AND (nativeThreadRef IS NOT NULL OR nativeConfirmedTurnId IS NOT NULL))
             FROM session WHERE id=?1",
            [&id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
        if current_cli.as_deref() != Some(new_cli) && (msg_count > 0 || has_binding > 0) {
            return Err(format!(
                "会话已有 {} 条消息或原生绑定，切换 CLI 须另建会话（历史保留在原会话）",
                msg_count
            ));
        }
    }
    if expected_provider_id.is_some() || expected_model_id.is_some() {
        let current: Option<defaults::ModelChoice> = conn
            .query_row(
                "SELECT providerId,modelId,effort FROM session WHERE id=?1",
                [&id],
                |row| {
                    let provider_id: Option<String> = row.get(0)?;
                    let model_id: Option<String> = row.get(1)?;
                    let effort: Option<String> = row.get(2)?;
                    Ok(provider_id.zip(model_id).map(|(provider_id, model_id)| {
                        defaults::ModelChoice {
                            provider_id,
                            model_id,
                            effort,
                        }
                    }))
                },
            )
            .map_err(|e| e.to_string())?;
        defaults::verify_expected_model(
            current.as_ref(),
            expected_provider_id.as_deref(),
            expected_model_id.as_deref(),
        )?;
    }
    // 旧调用／执行会话不写普通模型记忆，但模型切换也不能把上一个模型的档位留给目标。
    let effort = if effort.is_none() && (provider_id.is_some() || model_id.is_some()) {
        let sql = format!("SELECT {} FROM session s WHERE s.id=?1", SESSION_COLUMNS);
        let current = conn
            .query_row(&sql, [&id], |row| {
                session_row_with_running(row, row.get(0)?, false)
            })
            .map_err(|e| e.to_string())?;
        let choice = defaults::ModelChoice {
            provider_id: provider_id
                .clone()
                .or_else(|| current.provider_id.clone())
                .ok_or("请先选择可用模型")?,
            model_id: model_id
                .clone()
                .or_else(|| current.model_id.clone())
                .ok_or("请先选择可用模型")?,
            effort: None,
        };
        let rows = defaults::candidates(conn)?;
        let model = defaults::match_model(
            &rows,
            runner.as_deref().unwrap_or(&current.runner),
            cli_id.as_deref().or(current.cli_id.as_deref()),
            &choice,
        )
        .ok_or("会话模型已失效，请重新选择可用模型")?;
        defaults::require_usable_efforts(model)?;
        let previous = current
            .provider_id
            .zip(current.model_id)
            .map(|(provider_id, model_id)| defaults::ModelChoice {
                provider_id,
                model_id,
                effort: current.effort,
            });
        let keep = previous
            .filter(|previous| defaults::same_model(previous, &choice))
            .and_then(|previous| previous.effort);
        Some(defaults::normalize_effort(model, keep).unwrap_or_default())
    } else {
        effort
    };
    // COALESCE：None 表示保持原值；draft 传空串即清空
    // CR-047：featureId/featureTitle/featureSourceHash/sessionRole 不在更新白名单内，绑定不可改。
    let rename_tx = if title.is_some() {
        Some(
            rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    let writer: &rusqlite::Connection = rename_tx.as_deref().unwrap_or(conn);
    if title.is_some() {
        task_title::mark_manual(writer, &id)?;
    }
    writer
        .execute(
            "UPDATE session SET
            updatedAt = ?2,
            title = COALESCE(?3, title),
            draft = COALESCE(?4, draft),
            cliId = COALESCE(?5, cliId),
            providerId = COALESCE(?6, providerId),
            modelId = COALESCE(?7, modelId),
            effort = COALESCE(?8, effort),
            unread = COALESCE(?9, unread),
            runner = COALESCE(?10, runner)
         WHERE id = ?1",
            rusqlite::params![
                id,
                now_ms(),
                title,
                draft,
                cli_id,
                provider_id,
                model_id,
                effort,
                unread,
                runner
            ],
        )
        .map_err(|e| e.to_string())?;
    if let Some(tx) = rename_tx {
        tx.commit().map_err(|e| e.to_string())?;
    }
    Ok(None)
}

/// CR-141：本地摘要和条件写入独立于主轮答复结算，失败不回滚任务结果。
#[tauri::command]
pub fn chat_session_generate_title(
    app: tauri::AppHandle,
    id: String,
) -> Result<SessionMeta, String> {
    let generated = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        require_user_session(conn, &id)?;
        task_title::generate(conn, &id, now_ms(), task_title::Source::Retry)?.is_some()
    };
    if generated {
        title_sidecar::start(app, id.clone());
    }
    chat_session_get(id)
}

/// 启动后分批处理旧占位标题，每次释放业务库连接，列表查询保持只读。
pub(crate) fn start_title_backfill(app: tauri::AppHandle) {
    use tauri::Emitter;
    std::thread::spawn(move || {
        let run = || -> Result<(), String> {
            let mut after = String::new();
            loop {
                let ids = {
                    let guard = db::conn()?;
                    let conn = guard.as_ref().ok_or("会话数据库不可用")?;
                    task_title::backfill_candidates(conn, &after, 20)?
                };
                if ids.is_empty() {
                    return Ok(());
                }
                let mut changed = Vec::new();
                for id in ids {
                    let result = {
                        let guard = db::conn()?;
                        let conn = guard.as_ref().ok_or("会话数据库不可用")?;
                        task_title::generate(conn, &id, now_ms(), task_title::Source::Backfill)
                    };
                    match result {
                        Ok(Some(_)) => changed.push(id.clone()),
                        Ok(None) => {}
                        Err(error) => eprintln!("[BUG-047] 历史标题补齐暂未写入：{error}"),
                    }
                    after = id;
                }
                if !changed.is_empty() {
                    let _ = app.emit("chat-history-titles-saved", changed);
                }
                std::thread::yield_now();
            }
        };
        if let Err(error) = run() {
            eprintln!("[BUG-047] 历史标题补齐中断：{error}");
        }
    });
}

/// CR-130：配置和全局模型偏好在同一事务提交，回执读取同一快照。
#[cfg(test)]
fn configure_ordinary_session(
    conn: &rusqlite::Connection,
    id: &str,
    runner: Option<String>,
    cli_id: Option<String>,
    provider_id: Option<String>,
    model_id: Option<String>,
    effort: Option<String>,
) -> Result<SessionMeta, String> {
    configure_ordinary_session_with_expected(
        conn,
        id,
        runner,
        cli_id,
        provider_id,
        model_id,
        effort,
        None,
        None,
    )
}

fn configure_ordinary_session_with_expected(
    conn: &rusqlite::Connection,
    id: &str,
    runner: Option<String>,
    cli_id: Option<String>,
    provider_id: Option<String>,
    model_id: Option<String>,
    effort: Option<String>,
    expected_provider_id: Option<&str>,
    expected_model_id: Option<&str>,
) -> Result<SessionMeta, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let sql = format!("SELECT {} FROM session s WHERE s.id=?1", SESSION_COLUMNS);
    let current = tx
        .query_row(&sql, [id], |row| {
            session_row_with_running(row, row.get(0)?, false)
        })
        .map_err(|e| e.to_string())?;
    if current.session_role != "ordinary" || current.feature_id.is_some() {
        return Err("该会话不使用普通会话默认设置".into());
    }
    let current_runner = current.runner.as_str();
    if current_runner == "cli" {
        super::external_chat::policy::require_active(current.cli_id.as_deref())?;
    }
    let target_runner = runner.as_deref().unwrap_or(current_runner);
    let target_cli = match target_runner {
        "platform" => None,
        "cli" => cli_id.as_deref().or(current.cli_id.as_deref()),
        _ => return Err("未知会话运行通道".into()),
    };
    super::external_chat::policy::require_active(target_cli)?;
    let switching = current_runner != target_runner
        || target_runner == "cli" && target_cli != current.cli_id.as_deref();
    if switching {
        let bound: bool = tx.query_row("SELECT nativeThreadRef IS NOT NULL OR nativeConfirmedTurnId IS NOT NULL FROM session WHERE id=?1", [id], |r| r.get(0)).map_err(|e| e.to_string())?;
        if current.message_count > 0 || bound {
            return Err("已有消息或绑定的会话不能切换运行时，请新建会话".into());
        }
        if target_runner == "cli" && !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM cli_sdk WHERE id=?1 AND enabled=1 AND installState='installed')",
            [target_cli], |r| r.get::<_, bool>(0),
        ).map_err(|e| e.to_string())? {
            return Err("请重新选择已安装且启用的 CLI".into());
        }
    }
    let explicit_model = provider_id.is_some() || model_id.is_some() || effort.is_some();
    let current_model = current
        .provider_id
        .clone()
        .zip(current.model_id.clone())
        .map(|(provider_id, model_id)| defaults::ModelChoice {
            provider_id,
            model_id,
            effort: current.effort.clone(),
        });
    defaults::verify_expected_model(
        current_model.as_ref(),
        expected_provider_id,
        expected_model_id,
    )?;
    let choice = if explicit_model {
        let has_explicit_effort = effort.is_some();
        let mut choice = defaults::ModelChoice {
            provider_id: provider_id
                .or_else(|| current.provider_id.clone())
                .ok_or("请先选择可用模型")?,
            model_id: model_id
                .or_else(|| current.model_id.clone())
                .ok_or("请先选择可用模型")?,
            effort: effort.filter(|s| !s.is_empty()),
        };
        let models = defaults::candidates(&tx)?;
        let model = defaults::match_model(&models, target_runner, target_cli, &choice)
            .ok_or("会话模型已失效，请重新选择可用模型")?;
        defaults::require_usable_efforts(model)?;
        if choice
            .effort
            .as_deref()
            .is_some_and(|value| !defaults::supports_effort(model, value))
        {
            return Err("思考档位已失效，请重新选择".into());
        }
        // 切模型只提交身份：同模型保持当前有效档位，切回其它模型恢复各自记忆。
        // 显式选择档位才覆盖该模型的记忆；读取历史和仅变更权限不会进入这里。
        let selected_effort = if has_explicit_effort {
            choice.effort.clone()
        } else if current_model
            .as_ref()
            .is_some_and(|current| defaults::same_model(current, &choice))
        {
            current_model
                .as_ref()
                .and_then(|current| current.effort.clone())
        } else {
            defaults::remembered_model(&tx, &choice)?.and_then(|remembered| remembered.effort)
        };
        choice.effort = defaults::normalize_effort(model, selected_effort);
        defaults::remember_selection(&tx, &choice, has_explicit_effort)?;
        Some(choice)
    } else if switching {
        defaults::initialize_model(
            &defaults::candidates(&tx)?,
            target_runner,
            target_cli,
            current_model,
        )
    } else {
        current_model
    };
    let permission = if switching {
        Some(defaults::default_permission(
            &tx,
            target_runner,
            target_cli,
        )?)
    } else {
        current.permission_mode.clone()
    };
    tx.execute("UPDATE session SET updatedAt=?2, runner=?3, cliId=?4, providerId=?5, modelId=?6, effort=?7, permissionMode=?8 WHERE id=?1",
        rusqlite::params![id, now_ms(), target_runner, target_cli, choice.as_ref().map(|m| &m.provider_id),
            choice.as_ref().map(|m| &m.model_id), choice.as_ref().and_then(|m| m.effort.as_deref()), permission])
        .map_err(|e| e.to_string())?;
    let updated = tx
        .query_row(&sql, [id], |row| {
            session_row_with_running(row, row.get(0)?, false)
        })
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

#[tauri::command]
pub fn chat_session_delete(id: String) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &id)?;
    let running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?;
    if running.contains_key(&id) {
        return Err("会话运行中，先停止再删除".into());
    }
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    super::external_chat::ledger::forget_session(&tx, &id)?;
    task_title::mark_manual(&tx, &id)?;
    approval_history::forget(&tx, &id)?;
    // CR-196：永久删除会话时同步清理归档记录（旧夹具无归档表时忽略）。
    if has_session_archive_table(&tx)? {
        tx.execute("DELETE FROM session_archive WHERE sessionId=?1", [&id])
            .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "DELETE FROM setting_default WHERE scope=?1 AND key='chat.title.source.v1'",
        [format!("session:{id}")],
    )
    .map_err(|e| e.to_string())?;
    // CR-167：会话删除时联动物理清除仅隶属于本会话的临时记忆（`session:<id>`），项目与个人记忆保留不变。
    let _ = crate::commands::memory_store::delete_by_scope(&tx, &format!("session:{id}"), true);
    tx.execute("DELETE FROM session WHERE id=?1", [&id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

/// CR-196：归档会话（从工作区与项目历史隐藏，不删除消息）。
#[tauri::command]
pub fn chat_session_archive(id: String) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &id)?;
    let running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?;
    if running.contains_key(&id) {
        return Err("会话运行中，停止后再归档".into());
    }
    archive_session_on(conn, &id, now_ms())
}

/// CR-196：恢复已归档会话回到原项目历史（保持原 id、项目归属与消息）。
#[tauri::command]
pub fn chat_session_restore(id: String) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &id)?;
    restore_session_on(conn, &id)
}

/// CR-196 v1.2：按项目汇总已归档会话数量（可选标题关键字），供设置徽标与归档筛选。
#[tauri::command]
pub fn chat_archived_projects(
    keyword: Option<String>,
) -> Result<Vec<ArchivedProjectCount>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    archived_project_counts_query(conn, keyword.as_deref())
}

/// CR-196 v1.2：归档会话分页查询（默认每批 20 条；可按项目 / 未归属 / 标题关键字过滤）。
#[tauri::command]
pub fn chat_archived_sessions(
    project_id: Option<String>,
    unassigned_only: Option<bool>,
    keyword: Option<String>,
    offset: Option<i64>,
    limit: Option<i64>,
) -> Result<ArchivedSessionPage, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    archived_sessions_page_query(
        conn,
        project_id.as_deref(),
        unassigned_only.unwrap_or(false),
        keyword.as_deref(),
        offset,
        limit,
    )
}

/// CR-065：置顶/取消置顶。只改 pinnedAt，不动 updatedAt（置顶不是内容更新）。
///
/// 注意：`db::conn()` 是全局不可重入 `Mutex`，持锁期间不得调用任何自己会
/// `db::conn()` 的命令（如 `chat_session_get`），否则同线程二次加锁会永久死锁。
/// 因此写操作先用块作用域释放 guard，再单独读取回执。
#[tauri::command]
pub fn chat_session_pin(id: String, pinned: bool) -> Result<SessionMeta, String> {
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        require_user_session(conn, &id)?;
        let value = if pinned { now_ms() } else { 0 };
        let changed = conn
            .execute(
                "UPDATE session SET pinnedAt=?1 WHERE id=?2",
                rusqlite::params![value, &id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("会话不存在".into());
        }
    }
    chat_session_get(id)
}

/// CR-065：分叉会话——复制元信息与消息上下文，不继承原生线程绑定。
/// 同上：先释放 guard 再读回执，避免 `db::conn()` 重入死锁。
#[tauri::command]
pub fn chat_session_fork(id: String) -> Result<SessionMeta, String> {
    let new_session_id = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        {
            let running = RUNNING
                .lock()
                .map_err(|_| "会话运行状态不可用".to_string())?;
            if running.contains_key(&id) {
                return Err("会话正在运行，结束或停止后再分叉".into());
            }
        }
        fork_session(conn, &id)?
    };
    chat_session_get(new_session_id)
}

/// CR-065：分叉实现（命令与单测共用）。复制元信息与消息，不继承原生线程绑定。
fn fork_session(conn: &rusqlite::Connection, id: &str) -> Result<String, String> {
    require_user_session(conn, id)?;
    if super::chat_worktree::selected(conn, id)? {
        return Err("Worktree 会话暂不支持分叉；请新建 Worktree 会话。".into());
    }
    let (role, project_id, server_id, cli_id, provider_id, model_id, effort, title, feature_id, feature_title, feature_hash, runner, permission_mode): (
        String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>,
    ) = conn
        .query_row(
            "SELECT sessionRole, projectId, serverId, cliId, providerId, modelId, effort, title, featureId, featureTitle, featureSourceHash, runner, permissionMode FROM session WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?, row.get(9)?, row.get(10)?, row.get(11)?, row.get(12)?)),
        )
        .map_err(|_| "会话不存在".to_string())?;
    if role != "ordinary" {
        return Err("执行会话暂不支持分叉".into());
    }
    super::external_chat::policy::require_active(cli_id.as_deref())?;
    lifecycle::reconcile_old_epoch(conn, id, lifecycle::owner_epoch())?;
    lifecycle::require_settled_current_epoch(conn, id)?;

    let new_session_id = new_id("user");
    let now = now_ms();
    let forked_title = format!("分叉 · {title}");

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let interruptions: BTreeMap<_, _> = lifecycle::interrupted_for_session(&tx, id)?
        .into_iter()
        .map(|record| (record.turn_id.clone(), record))
        .collect();
    tx.execute(
        "INSERT INTO session (id, projectId, serverId, title, cliId, providerId, modelId, effort, draft, unread, createdAt, updatedAt, featureId, featureTitle, featureSourceHash, sessionRole, nativeBindingRevision, runner, permissionMode)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'',NULL,?9,?9,?10,?11,?12,'ordinary',0,?13,?14)",
        rusqlite::params![&new_session_id, project_id, server_id, forked_title, cli_id, provider_id, model_id, effort, now, feature_id, feature_title, feature_hash, runner.as_deref().unwrap_or("cli"), permission_mode],
    )
    .map_err(|e| e.to_string())?;

    {
        let mut stmt = tx
            .prepare("SELECT id, role, content, metaJson, refsJson, gitContextJson, createdAt FROM message WHERE sessionId=?1 ORDER BY createdAt, rowid")
            .map_err(|e| e.to_string())?;
        let rows: Vec<(
            String,
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            i64,
        )> = stmt
            .query_map([id], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);
        for (source_id, role, content, meta_json, refs_json, git_json, created_at) in rows {
            let message_id = new_id("msg");
            tx.execute(
                "INSERT INTO message (id, sessionId, role, content, metaJson, refsJson, gitContextJson, createdAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                rusqlite::params![&message_id, &new_session_id, role, content, meta_json, refs_json, git_json, created_at],
            )
            .map_err(|e| e.to_string())?;
            if let Some(record) = interruptions.get(&source_id) {
                lifecycle::copy_interruption(&tx, &new_session_id, &message_id, record)?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;

    Ok(new_session_id)
}

#[tauri::command]
pub fn chat_messages(session_id: String) -> Result<Vec<ChatMessage>, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    require_user_session(conn, &session_id)?;
    let mut messages = load_messages(conn, &session_id)?;
    messages.extend(approval_history::messages(
        conn,
        &session_id,
        approval_turn(&session_id).as_deref(),
    )?);
    messages.sort_by_key(|message| message.created_at);
    let legacy_timing = work_timing::legacy_timing_input(conn, &session_id, &messages);
    drop(guard);
    if let (Some(input), Ok(root)) = (legacy_timing, crate::storage_layout::root()) {
        work_timing::restore_legacy_duration(input, &session_id, &root, &mut messages);
    }
    Ok(messages)
}

pub(super) fn load_messages(
    conn: &rusqlite::Connection,
    session_id: &str,
) -> Result<Vec<ChatMessage>, String> {
    lifecycle::reconcile_old_epoch(conn, session_id, lifecycle::owner_epoch())?;
    let interrupted: BTreeMap<_, _> = lifecycle::interrupted_for_session(conn, session_id)?
        .into_iter()
        .map(|record| (record.turn_id.clone(), record))
        .collect();
    let mut stmt = conn
        .prepare("SELECT id, sessionId, role, content, metaJson, refsJson, gitContextJson, createdAt FROM message WHERE sessionId=?1 ORDER BY createdAt, rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([session_id], |r| {
            Ok(ChatMessage {
                content: r.get(3)?,
                created_at: r.get(7)?,
                git_context_json: r.get(6)?,
                id: r.get(0)?,
                meta_json: r.get(4)?,
                refs_json: r.get(5)?,
                role: r.get(2)?,
                session_id: r.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let rows = rows.filter_map(|r| r.ok()).collect::<Vec<_>>();
    let mut messages = Vec::with_capacity(rows.len() + interrupted.len());
    for message in rows {
        let turn = if message.role == "user" {
            interrupted.get(&message.id)
        } else {
            None
        };
        messages.push(message.clone());
        if let Some(record) = turn {
            messages.push(lifecycle::projection_message(conn, session_id, record)?);
        }
    }
    Ok(messages)
}

#[tauri::command]
pub fn chat_abort(session_id: String) -> Result<(), String> {
    {
        let guard = db::conn()?;
        require_user_session(guard.as_ref().ok_or("db not initialized")?, &session_id)?;
    }
    crate::commands::model_routing_gateway::cancel_session(&session_id);
    if let Some(entry) = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?
        .get(&session_id)
    {
        let _ = entry.abort.send(true);
    }
    crate::commands::platform_agent::invalidate_approvals(&session_id);
    Ok(())
}

/// 一次性工具审批。请求只在当前运行实例存活时有效。
#[tauri::command]
pub fn chat_approve_tool(
    session_id: String,
    request_id: String,
    decision: String,
    turn_id: Option<String>,
    tool_id: Option<String>,
) -> Result<(), String> {
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        require_user_session(conn, &session_id)?;
        let active_turn = approval_turn(&session_id).ok_or("该审批原轮已结束")?;
        match (turn_id.as_deref(), tool_id.as_deref()) {
            (Some(turn), Some(tool)) if turn == active_turn => {
                approval_history::require_pending(conn, &session_id, turn, tool, &request_id)?
            }
            (Some(_), _) | (_, Some(_)) => return Err("该审批不属于当前轮次或原工具调用".into()),
            (None, None) => {
                // 兼容原三字段IPC调用。即使调用方未传轮次，也必须匹配宿主当前轮的留存请求。
                approval_history::require_pending_request(
                    conn,
                    &session_id,
                    &active_turn,
                    &request_id,
                )?;
            }
        }
    }
    if request_id.starts_with("platform-approval-") {
        let legacy_decision = match decision.as_str() {
            "allowOnce" => "approve",
            "deny" => "reject",
            existing => existing,
        };
        super::platform_agent::approve_platform_tool(&session_id, &request_id, legacy_decision)
    } else if super::platform_agent::uses_platform_approval(&request_id) {
        super::platform_agent::answer_platform_approval(&session_id, &request_id, &decision)
    } else if request_id.starts_with("external-approval-") {
        external_bridge::answer(&session_id, &request_id, &decision)
    } else {
        super::grok::answer(&session_id, &request_id, &decision)
    }
}

/// Trusted UI query/reconciliation. Never part of the AI tool registry.
#[tauri::command]
pub fn chat_platform_operations(session_id: String) -> Result<Vec<serde_json::Value>, String> {
    if chat_session_get(session_id.clone())?.runner != "platform" {
        return Err("仅平台助理会话支持操作对账".into());
    }
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    crate::commands::platform_agent::unknown_operations(conn, &session_id)
}
#[tauri::command]
pub fn chat_platform_operation_reconcile(
    session_id: String,
    turn_id: String,
    operation_hash: String,
    evidence: String,
    confirmed: bool,
) -> Result<(), String> {
    if chat_session_get(session_id.clone())?.runner != "platform" {
        return Err("仅平台助理会话支持操作对账".into());
    }
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let running = RUNNING.lock().map_err(|_| "会话运行状态不可用")?;
    if running.contains_key(&session_id) {
        return Err("会话仍在执行，请先停止并等待本轮结束".into());
    }
    crate::commands::platform_agent::reconcile_operation(
        conn,
        &session_id,
        &turn_id,
        &operation_hash,
        &evidence,
        confirmed,
    )
}

// ---------- 发送 ----------

#[tauri::command]
pub async fn chat_send(
    app: tauri::AppHandle,
    payload: SendPayload,
    channel: tauri::ipc::Channel<serde_json::Value>,
    worktree_expected: Option<bool>,
) -> Result<(), String> {
    // CR-141：所有宿主主/子审批均经同一通知通道留存。请求未成功留存时失败关闭；
    // 终态存储失败仍把真实状态送到前端，重开以“通道不可用”而非用户拒绝收束。
    let event_session = payload.session_id.clone();
    let title_app = app.clone();
    let channel = tauri::ipc::Channel::<serde_json::Value>::new(move |body| {
        let mut event = match body {
            tauri::ipc::InvokeResponseBody::Json(raw) => {
                serde_json::from_str::<serde_json::Value>(&raw)
                    .map_err(|error| tauri::Error::Io(std::io::Error::other(error.to_string())))?
            }
            _ => {
                return Err(tauri::Error::Io(std::io::Error::other(
                    "会话通知必须为JSON",
                )))
            }
        };
        if matches!(
            event["type"].as_str(),
            Some("approvalRequest" | "approvalSettled")
        ) {
            let saved = (|| {
                let turn = approval_turn(&event_session).ok_or("审批原轮已结束")?;
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                approval_history::record(conn, &event_session, &turn, &event, now_ms())
            })();
            if let Err(error) = saved {
                eprintln!("[CR-141] 审批历史保存失败：{error}");
                if event["type"] == "approvalRequest" {
                    return Err(tauri::Error::Io(std::io::Error::other(
                        "审批请求未能可靠留存，操作未执行",
                    )));
                }
            }
        }
        if event["type"] == "turnAccepted" {
            if let Some(id) = event["userMessageId"].as_str() {
                let generated = (|| {
                    let guard = db::conn()?;
                    let conn = guard.as_ref().ok_or("会话数据库不可用")?;
                    task_title::generate(
                        conn,
                        &event_session,
                        now_ms(),
                        task_title::Source::Accepted(id),
                    )
                })();
                match generated {
                    Ok(title) => event["generatedTitle"] = serde_json::json!(title),
                    Err(error) => eprintln!("[BUG-047] 首条消息标题保存失败：{error}"),
                }
            }
        }
        let accepted = event["type"] == "turnAccepted" && event["generatedTitle"].is_string();
        let sent = channel.send(event);
        if accepted {
            title_sidecar::start(title_app.clone(), event_session.clone());
        }
        sent
    });
    // CR-069：平台通道分流。必须在任何 CLI 校验之前判定；runner=cli 走下方既有实现，一行不改。
    // 注意：DB 连接守卫必须在 await 前释放（MutexGuard 非 Send）。
    let is_platform = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        require_user_session(conn, &payload.session_id)?;
        let runner: Option<String> = conn
            .query_row(
                "SELECT runner FROM session WHERE id=?1",
                [&payload.session_id],
                |r| r.get(0),
            )
            .map_err(|_| "会话不存在".to_string())?;
        runner.as_deref().unwrap_or("cli") == "platform"
    };
    if is_platform {
        if payload.attachments.iter().any(|a| a.image_base64.is_some()) {
            return Err("平台模型通道暂不支持发送图片".into());
        }
        return crate::commands::platform_agent::send_platform(
            app,
            payload,
            channel,
            worktree_expected,
        )
        .await;
    }
    let session_id = payload.session_id.clone();
    let external_session = chat_session_get(session_id.clone())?;
    super::external_chat::policy::require_active(external_session.cli_id.as_deref())?;
    if external_session
        .cli_id
        .as_deref()
        .is_some_and(super::executor_capabilities::is_external_executor)
    {
        return external_bridge::send(app, payload, channel, external_session, worktree_expected)
            .await;
    }
    let (running_turn, abort_rx) = reserve_turn(&session_id)?;
    // 会话与执行配置
    let session = chat_session_get(session_id.clone())?;
    if session.runner == "platform" {
        return Err("运行时已变更，请重新发送，草稿已保留".into());
    }
    let cli_id = session.cli_id.clone().ok_or("会话未选择 CLI")?;
    let ordinary = session.session_role == "ordinary";
    if super::executor_capabilities::is_external_executor(&cli_id) {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        super::external_chat::ensure_send_allowed(
            conn,
            &session_id,
            &session.session_role,
            &cli_id,
        )?;
    }
    let permission_id = if ordinary {
        match (&session.permission_mode, &payload.permission_id) {
            (Some(saved), Some(requested)) if saved != requested => {
                return Err("会话权限已变更，请重新检查权限，草稿已保留".into())
            }
            (Some(saved), _) => Some(saved.clone()),
            (None, requested) => requested.clone(), // 保留未配置旧会话的 IPC 兼容行为
        }
    } else {
        payload.permission_id.clone()
    };
    validate_permission(&cli_id, permission_id.as_deref())?;
    if ordinary {
        if let Some((provider_id, model_id)) =
            session.provider_id.as_ref().zip(session.model_id.as_ref())
        {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            let models = defaults::candidates(conn)?;
            let choice = defaults::ModelChoice {
                provider_id: provider_id.clone(),
                model_id: model_id.clone(),
                effort: session.effort.clone(),
            };
            let model = defaults::match_model(&models, "cli", Some(&cli_id), &choice)
                .ok_or("会话模型已失效，请重新选择可用模型，草稿已保留")?;
            defaults::require_usable_efforts(model)?;
            if choice
                .effort
                .as_deref()
                .is_some_and(|value| !value.is_empty() && !defaults::supports_effort(model, value))
            {
                return Err("思考档位已失效，请重新选择，草稿已保留".into());
            }
        }
    }
    let mut model_id = session.model_id.clone().unwrap_or_default();
    let mut effort = session.effort.clone().unwrap_or_default();
    // CR-059 D3：任务模型路由在派发链路消费。只在会话未显式锁定模型时按任务类型改派，
    // 且失败一律沿用会话选择——路由配置损坏不得阻断发送。
    if model_id.trim().is_empty() {
        if let Ok(guard) = db::conn() {
            if let Some(conn) = guard.as_ref() {
                let table = route_table_for_cli(conn, &cli_id);
                let task_types = detect_task_types(&payload.content);
                let (routed_model, routed_effort, _why) =
                    resolve_route(&table, &task_types, &model_id, &effort);
                if !routed_model.trim().is_empty() {
                    model_id = routed_model;
                    effort = routed_effort;
                }
            }
        }
    }
    let local_root: Option<String> = match &session.project_id {
        Some(pid) => {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            let root: String = conn
                .query_row("SELECT rootUri FROM project WHERE id=?1", [pid], |r| {
                    r.get(0)
                })
                .map_err(|_| "会话所属项目不存在".to_string())?;
            let canonical =
                std::fs::canonicalize(&root).map_err(|_| "项目根目录不可访问".to_string())?;
            if !canonical.is_dir() {
                return Err("项目根不是目录".into());
            }
            Some(canonical.to_string_lossy().to_string())
        }
        None => None,
    };

    // CR-047：执行会话发送前复检Feature仍属于本项目且绑定未被篡改；源变更只提示，不静默换归属。
    if let Some(feature_id) = session.feature_id.as_deref() {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let current =
            resolve_execution_feature(conn, session.project_id.as_deref(), Some(feature_id))?;
        if current.feature_id.as_deref() != Some(feature_id) {
            return Err("执行会话的Feature绑定不一致，拒绝发送".into());
        }
        if current.feature_source_hash != session.feature_source_hash {
            return Err(format!(
                "特性 {feature_id} 的源已变化；请重新预检后再创建或绑定执行会话，未按旧范围发送"
            ));
        }
    }

    // CLI 已安装校验
    let installed: Option<String> = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        conn.query_row(
            "SELECT installState FROM cli_sdk WHERE id=?1 AND enabled=1",
            [&cli_id],
            |r| r.get::<_, String>(0),
        )
        .ok()
    };
    if installed.as_deref() != Some("installed") {
        return Err(format!(
            "CLI「{}」未安装或未启用，请先在设置 → SDK 管理中安装",
            cli_id
        ));
    }

    let workspace = super::chat_worktree::prepare(&app, &session, worktree_expected).await?;
    if *abort_rx.borrow() {
        return Err("发送已停止".into());
    }
    let project_root = workspace
        .as_ref()
        .map(|binding| binding.cwd().to_string_lossy().into_owned())
        .or(local_root);
    // 知识和文件引用必须由后端复核归属/授权，技能读取真实正文。
    let prompt = build_prompt(
        &app,
        &payload,
        session.project_id.as_deref(),
        workspace.as_ref(),
    )?;

    // 所有启动校验均在持久化用户消息之前完成，失败保留前端草稿。
    // CR-065：grok 的 MCP 配置需要落到会话工作目录（.grok/config.toml），因此传入 project_root。
    let mut dispatch = DispatchHolder(crate::commands::dispatch::resolve(
        &app,
        &cli_id,
        &session_id,
        session.provider_id.as_deref(),
        &model_id,
        &effort,
        session.project_id.as_deref(),
        project_root.as_deref().map(std::path::Path::new),
        &channel,
        permission_id.as_deref(),
    )?);
    if dispatch.0.is_none()
        && session
            .provider_id
            .as_deref()
            .map(|p| !p.is_empty())
            .unwrap_or(false)
    {
        return Err("会话绑定的供应商无法解析，请检查设置中的供应商/密钥/端点".into());
    }
    if let Some(config) = dispatch.0.as_mut() {
        // dispatch 的旧目录暴露包括停用技能；仅允许本轮显式引用的正文注入。
        config.add_dirs.clear();
    }
    let prompt = if cli_id == "codex" {
        let sources = dispatch
            .0
            .as_ref()
            .map(|cfg| cfg.codex_mcp_sources.as_slice())
            .unwrap_or_default();
        codex_dispatch::codex_user_prompt(&payload.content, &prompt, sources)?
    } else {
        prompt
    };

    // CR-037 / AC-05/06：普通会话的原生绑定解析（执行会话不绑定；解析失败在持久化用户消息前拒绝，
    // 草稿保留）。原引用只存在于后端内存，错误信息只带原因码。
    let turn_id = running_turn.turn_id().to_string();
    let (requested_resume, turn_mode, compat_key) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        tx_debug(conn, "binding-resolve");
        let cli_version: Option<String> = conn
            .query_row("SELECT version FROM cli_sdk WHERE id=?1", [&cli_id], |r| {
                r.get(0)
            })
            .ok()
            .flatten();
        let scope = match (&session.project_id, &session.server_id) {
            (Some(p), _) => format!("project:{p}"),
            (None, Some(s)) => format!("server:{s}"),
            _ => "global".into(),
        };
        let provider_fp = match dispatch
            .0
            .as_ref()
            .filter(|d| !d.display.provider_id.is_empty())
        {
            Some(d) => crate::commands::chat_binding::provider_fingerprint(
                &d.display.protocol,
                &d.display.base_url_host,
                &d.display.provider_id,
            ),
            None => "external".into(),
        };
        let compat_key = crate::commands::chat_binding::compatibility_key(
            &cli_id,
            cli_version.as_deref().unwrap_or("unknown"),
            "headless",
            &provider_fp,
            &scope,
        );
        let current_grant_rev = crate::commands::chat_binding::grant_revision_snapshot(
            conn,
            session.project_id.as_deref(),
        )?;
        if let Ok(root) = crate::storage_layout::root() {
            crate::commands::chat_recovery::recover_codex_binding(
                conn,
                &session_id,
                &root,
                Some(&compat_key),
            )?;
        }
        let snapshot = crate::commands::chat_binding::load_binding(conn, &session_id)?;
        // BUG-004：最新轮若为 CREATE_FAILED（首轮确定未建立上下文），允许直接重试 create。
        let latest_reason: Option<String> = conn
            .query_row(
                "SELECT reasonCode FROM execution_session_turn WHERE sessionId=?1 ORDER BY createdAt DESC, rowid DESC LIMIT 1",
                [&session_id],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let create_failed = latest_reason.as_deref() == Some("CREATE_FAILED");
        let decision = crate::commands::chat_binding::resolve_binding(
            &snapshot,
            &cli_id,
            &compat_key,
            current_grant_rev,
            session.message_count > 0,
            create_failed,
        );
        match decision {
            crate::commands::chat_binding::BindingDecision::Send { mode, requested } => {
                Ok((requested, mode, compat_key))
            }
            crate::commands::chat_binding::BindingDecision::FreshPending { reason } => {
                if session.session_role == "ordinary" {
                    record_refused_row(
                        conn,
                        &session_id,
                        &turn_id,
                        "resume",
                        snapshot.binding_revision,
                        current_grant_rev,
                        reason,
                    )?;
                }
                Err(format!(
                    "BINDING_FRESH_REQUIRED|{}|{}|{}",
                    reason,
                    snapshot.binding_revision,
                    crate::commands::chat_binding::reason_text(reason)
                ))
            }
            crate::commands::chat_binding::BindingDecision::Blocked { reason } => {
                if session.session_role == "ordinary" {
                    record_refused_row(
                        conn,
                        &session_id,
                        &turn_id,
                        "resume",
                        snapshot.binding_revision,
                        current_grant_rev,
                        reason,
                    )?;
                }
                Err(format!(
                    "BINDING_BLOCKED|{}|{}|{}",
                    reason,
                    snapshot.binding_revision,
                    crate::commands::chat_binding::reason_text(reason)
                ))
            }
        }?
    };
    if *abort_rx.borrow() {
        return Err("发送已停止".into());
    }
    let bridge = codex_dispatch::prepare(
        &cli_id,
        &payload.content,
        &session,
        &turn_id,
        permission_id.as_deref(),
        &mut dispatch.0,
        &channel,
        &abort_rx,
        &app,
    )?;
    let prompt = if bridge.is_some() {
        codex_dispatch::dispatch_prompt(&prompt)
    } else {
        prompt
    };
    let images = CliImages::prepare(&cli_id, &payload.attachments)?;
    let work_started = std::time::Instant::now();
    let work_started_at = now_ms();
    let child = spawn_cli(
        &cli_id,
        &model_id,
        &effort,
        project_root.as_deref(),
        dispatch.0.as_ref(),
        permission_id.as_deref(),
        requested_resume.as_deref(),
        &images.paths,
    )?;

    // 持久化用户消息
    let msg_id = new_id("msg");
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        tx_debug(conn, "before-user-msg");
        conn.execute(
            "INSERT INTO message (id, sessionId, role, content, refsJson, createdAt, metaJson) VALUES (?1,?2,'user',?3,?4,?5,?6)",
            rusqlite::params![
                msg_id,
                session_id,
                payload.content,
                serde_json::to_string(&payload.refs).ok(),
                now_ms(),
                (!payload.attachments.is_empty()).then(|| serde_json::json!({"attachments": payload.attachments}).to_string())
            ],
        )
        .map_err(|e| e.to_string())?;
        // CR-104：本轮显式选择的权限档位随会话持久化，供本地搜索等工具按会话读取。
        match permission_id.as_deref() {
            Some(pid) if !pid.trim().is_empty() => conn.execute(
                "UPDATE session SET updatedAt=?2, permissionMode=?3 WHERE id=?1",
                rusqlite::params![session_id, now_ms(), pid.trim()],
            ),
            _ => conn.execute(
                "UPDATE session SET updatedAt=?2 WHERE id=?1",
                rusqlite::params![session_id, now_ms()],
            ),
        }
        .map_err(|e| e.to_string())?;
    }

    let session_id2 = session_id.clone();
    let cli_id2 = cli_id.clone();
    let ordinary = session.session_role == "ordinary";
    let binding_revision = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        crate::commands::chat_binding::load_binding(conn, &session_id)?.binding_revision
    };
    let grant_revision = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        crate::commands::chat_binding::grant_revision_snapshot(conn, session.project_id.as_deref())?
    };
    let _ = channel.send(serde_json::json!({"type":"turnAccepted","userMessageId":msg_id}));
    let _ = channel.send(
        serde_json::json!({"type":"turnStarted","turnId":turn_id,"startedAt":work_started_at}),
    );
    if let Some(config) = &dispatch.0 {
        config.activate_server_approval();
    }
    tokio::spawn(async move {
        // RAII 在成功、错误、任务取消或 panic 时都只清理本代次。
        let _running_turn = running_turn;
        let mut abort_rx = abort_rx;
        let mut dispatch_holder = dispatch;
        let images = images;
        let max_attempts = crate::commands::cli_retry::DEFAULT_MAX_RETRIES;
        let mut attempt: i64 = 0;
        let mut current_child = child;
        let dispatch_projections = bridge.as_ref().map(|bridge| bridge.projections());
        let mut result = loop {
            let run = if cli_id2 == "grok" {
                run_grok_stream(
                    current_child,
                    abort_rx.clone(),
                    project_root.as_deref(),
                    &prompt,
                    &model_id,
                    &session_id2,
                    &turn_id,
                    &channel,
                    dispatch_projections.clone(),
                )
                .await
            } else {
                run_cli_stream(
                    current_child,
                    abort_rx.clone(),
                    &cli_id2,
                    &prompt,
                    &session_id2,
                    &turn_id,
                    &channel,
                    dispatch_projections.clone(),
                    requested_resume.as_deref(),
                )
                .await
            };
            match run {
                Err(fail)
                    if bridge.is_none()
                        && attempt < max_attempts
                        && retry_reason(&fail).is_some()
                        && !*abort_rx.borrow() =>
                {
                    let error = format!("{}\n{}", fail.message, fail.stderr);
                    let retry_no = attempt + 1;
                    let now = chrono::Utc::now().timestamp_millis();
                    let Some(delay_ms) =
                        crate::commands::cli_retry::retry_delay_ms(retry_no, now, &error)
                    else {
                        break Err(fail);
                    };
                    if !dispatch_holder
                        .0
                        .as_ref()
                        .is_none_or(|config| config.retire_server_approval_for_retry())
                    {
                        break Err(fail);
                    }
                    attempt = retry_no;
                    let reason = retry_reason(&fail).unwrap_or("供应商暂时不可用");
                    let _ = channel.send(serde_json::json!({
                        "type": "retrying",
                        "attempt": attempt,
                        "maxAttempts": max_attempts,
                        "delayMs": delay_ms,
                        "reason": reason,
                        "detail": fail.message
                    }));
                    if !wait_retry_or_cancel(
                        std::time::Duration::from_millis(delay_ms as u64),
                        &mut abort_rx,
                    )
                    .await
                    {
                        break Err(fail);
                    }
                    // 撤销旧 profile 中的临时接入，再用原轮身份签发新凭据。
                    drop(dispatch_holder.0.take());
                    let next_config = crate::commands::dispatch::resolve(
                        &app,
                        &cli_id2,
                        &session_id2,
                        session.provider_id.as_deref(),
                        &model_id,
                        &effort,
                        session.project_id.as_deref(),
                        project_root.as_deref().map(std::path::Path::new),
                        &channel,
                        permission_id.as_deref(),
                    );
                    match next_config {
                        Ok(config) => dispatch_holder.0 = config,
                        Err(message) => break Err(StreamFailure::new(message, false)),
                    }
                    if let Some(config) = &mut dispatch_holder.0 {
                        config.add_dirs.clear();
                        config.activate_server_approval();
                    } else if session
                        .provider_id
                        .as_deref()
                        .is_some_and(|id| !id.is_empty())
                    {
                        break Err(StreamFailure::new(
                            "会话绑定的供应商无法重新解析，未重试",
                            false,
                        ));
                    }
                    match spawn_cli(
                        &cli_id2,
                        &model_id,
                        &effort,
                        project_root.as_deref(),
                        dispatch_holder.0.as_ref(),
                        permission_id.as_deref(),
                        requested_resume.as_deref(),
                        &images.paths,
                    ) {
                        Ok(next) => {
                            current_child = next;
                        }
                        Err(message) => break Err(StreamFailure::new(message, false)),
                    }
                }
                other => break other,
            }
        };
        if let Some(config) = &dispatch_holder.0 {
            config.finish_server_approval().await;
        }
        let dispatch_rows = match bridge {
            Some(bridge) => bridge.finish().await,
            None => Vec::new(),
        };
        let work_duration_ms = work_started.elapsed().as_millis().min(u64::MAX as u128) as u64;
        let completed_outcome = match &mut result {
            Ok(outcome) => outcome,
            Err(failure) => {
                if failure.partial.terminal_error.is_none() {
                    failure.partial.terminal_error = Some(failure.message.clone());
                }
                &mut failure.partial
            }
        };
        completed_outcome.drain_subagents();
        completed_outcome.confirm_final();
        codex_dispatch::record_results(completed_outcome, &turn_id, dispatch_rows, &channel);
        let final_message = completed_outcome
            .final_message
            .map(|(index, source)| (completed_outcome.message_id(index), source));
        completed_outcome.set_work_timing(&msg_id, &turn_id, work_duration_ms);
        if !completed_outcome.cli_closed_steps.is_empty() {
            let mut marker = stats::TurnStats::new(&session_id2, &msg_id);
            marker.source = "cli".into();
            marker.complete = !completed_outcome.is_error
                && !completed_outcome.aborted
                && completed_outcome.claude_generation.is_none();
            marker.closed_steps = completed_outcome
                .cli_closed_steps
                .iter()
                .enumerate()
                .map(|(index, timing)| stats::ClosedStep {
                    event_type: "step/end".into(),
                    session_id: session_id2.clone(),
                    turn_id: msg_id.clone(),
                    step_id: index.to_string(),
                    outcome: "completed".into(),
                    timing: Some(timing.clone()),
                    usage: None,
                })
                .collect();
            completed_outcome.session_stats = Some(marker);
        }
        drop(dispatch_holder);
        // CR-037：结算与消息持久化在同一连接窗口完成，且先于 RUNNING 释放与 done 事件。
        let settle = match &result {
            Ok(out) => {
                if !out.aborted {
                    match persist_and_settle(
                        &session_id2,
                        out,
                        &turn_id,
                        turn_mode,
                        requested_resume.as_deref(),
                        binding_revision,
                        grant_revision,
                        Some(compat_key.clone()),
                        ordinary,
                        cli_id2.as_str(),
                    ) {
                        Ok(done) => Some(done),
                        Err(e) => {
                            let mut error = error_payload(&turn_id, &e, false);
                            error["workDurationMs"] = serde_json::json!(work_duration_ms);
                            let _ = channel.send(error);
                            None
                        }
                    }
                } else {
                    match archive_turn(
                        &session_id2,
                        out,
                        &turn_id,
                        requested_resume.as_deref(),
                        binding_revision,
                        grant_revision,
                        &compat_key,
                        ordinary,
                        &cli_id2,
                    ) {
                        Ok(done) => Some(done),
                        Err(e) => {
                            let mut error = error_payload(&turn_id, &e, false);
                            error["workDurationMs"] = serde_json::json!(work_duration_ms);
                            let _ = channel.send(error);
                            None
                        }
                    }
                }
            }
            Err(fail) => {
                match failure_turn(
                    &session_id2,
                    fail,
                    &turn_id,
                    requested_resume.as_deref(),
                    binding_revision,
                    grant_revision,
                    &compat_key,
                    ordinary,
                    cli_id2.as_str(),
                ) {
                    Ok(Some(done)) => Some(done),
                    Ok(None) => None,
                    Err(e) => {
                        let mut error = error_payload(&turn_id, &e, false);
                        error["workDurationMs"] = serde_json::json!(work_duration_ms);
                        let _ = channel.send(error);
                        None
                    }
                }
            }
        };
        drop(_running_turn);
        // 未读状态（B 方案）：按本轮结果写 session.unread——正常成功→success、失败(is_error)→failed；
        // 用户停止(aborted)与持久化失败(settle=None)不改写，避免把「你正在看/主动停止」的轮次标成未读。
        let unread: Option<&str> = match (&result, &settle) {
            (Ok(out), Some(_)) if !out.aborted => {
                Some(if out.is_error { "failed" } else { "success" })
            }
            (Err(_), _) => Some("failed"),
            _ => None,
        };
        if let Some(u) = unread {
            set_session_unread(&session_id2, u);
        }
        match (&result, settle) {
            (_, Some(mut done)) => {
                done["workDurationMs"] = serde_json::json!(work_duration_ms);
                done["finalMessageId"] = final_message
                    .as_ref()
                    .map(|(id, _)| serde_json::json!(id))
                    .unwrap_or(serde_json::Value::Null);
                if let Some((_, source)) = &final_message {
                    done["finalSource"] = serde_json::json!(source);
                }
                let _ = channel.send(done);
            }
            (Ok(_), None) => {}
            (Err(fail), None) => {
                let mut error = error_payload(&turn_id, &fail.message, false);
                error["workDurationMs"] = serde_json::json!(work_duration_ms);
                let _ = channel.send(error);
            }
        }
    });
    Ok(())
}

/// 诊断：共享连接的事务状态（仅在 debug 输出；用于定位「事务内再开事务」）。
fn tx_debug(conn: &rusqlite::Connection, tag: &str) {
    #[cfg(debug_assertions)]
    eprintln!(
        "[chat] tx-state tag={} autocommit={}",
        tag,
        conn.is_autocommit()
    );
    let _ = conn;
    let _ = tag;
}

/// done 事件载荷：只含轮次身份、判定结果与脱敏指纹；原引用永不发给前端。
fn done_payload(
    turn_id: &str,
    result: &crate::commands::chat_binding::SettleResult,
) -> serde_json::Value {
    serde_json::json!({
        "type": "done",
        "turnId": turn_id,
        "nativeResumed": result.native_resumed,
        "freshContext": result.fresh_context,
        "blocked": result.outcome == "blocked",
        "reasonCode": result.reason_code,
        "refFingerprint": result.ref_fingerprint,
    })
}

/// spawn 前被拒（freshPending / blocked）：登记 blocked 轮次行，供重启后恢复阻塞状态与审计。
fn record_refused_row(
    conn: &rusqlite::Connection,
    session_id: &str,
    turn_id: &str,
    mode: &str,
    expected_binding_revision: i64,
    grant_revision: i64,
    reason: &str,
) -> Result<(), String> {
    let turn_seq: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(turnSeq),0)+1 FROM execution_session_turn WHERE sessionId=?1",
            [session_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO execution_session_turn (id,sessionId,turnSeq,mode,outcome,reasonCode,expectedBindingRevision,grantRevision,createdAt,settledAt)
         VALUES (?1,?2,?3,?4,'blocked',?5,?6,?7,?8,?8)",
        rusqlite::params![turn_id, session_id, turn_seq, mode, reason, expected_binding_revision, grant_revision, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 已停止轮：持久化既有部分输出 + 只写 archived 行（STOPPED），不改绑定。
fn archive_turn(
    session_id: &str,
    out: &StreamOutcome,
    turn_id: &str,
    requested_resume: Option<&str>,
    binding_revision: i64,
    grant_revision: i64,
    compat_key: &str,
    ordinary: bool,
    cli_id: &str,
) -> Result<serde_json::Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("会话数据库未初始化")?;
    // 先取得写锁再读取并合并消息元数据，避免 WAL 读快照在此轮升级写锁时失效。
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| log_turn_persistence_failure("开始", error))?;
    insert_assistant_messages(&tx, session_id, out)
        .map_err(|error| log_turn_persistence_failure("消息写入", error))?;
    if ordinary {
        let mode = if requested_resume.is_some() {
            "resume"
        } else {
            "create"
        };
        record_refused_row_tx(
            &tx,
            session_id,
            turn_id,
            mode,
            binding_revision,
            grant_revision,
            "STOPPED",
        )?;
        if crate::commands::chat_binding::cli_supported(cli_id) {
            crate::commands::chat_binding::retain_stopped_binding(
                &tx,
                session_id,
                turn_id,
                requested_resume,
                out.emitted_ref.as_deref(),
                out.is_error,
                binding_revision,
                grant_revision,
                compat_key,
            )?;
        }
    }
    tx.commit()
        .map_err(|error| log_turn_persistence_failure("提交", error))?;
    Ok(serde_json::json!({
        "type": "done",
        "turnId": turn_id,
        "nativeResumed": false,
        "freshContext": false,
        "blocked": false,
        "reasonCode": if ordinary { serde_json::Value::from("STOPPED") } else { serde_json::Value::Null },
        "refFingerprint": serde_json::Value::Null,
    }))
}

fn record_refused_row_tx(
    tx: &rusqlite::Transaction,
    session_id: &str,
    turn_id: &str,
    mode: &str,
    expected_binding_revision: i64,
    grant_revision: i64,
    reason: &str,
) -> Result<(), String> {
    record_turn_row_tx(
        tx,
        session_id,
        turn_id,
        mode,
        "archived",
        expected_binding_revision,
        grant_revision,
        reason,
    )
}

/// 轮次行写入（无 session 更新）：outcome 由调用方给定（archived / blocked）。
fn record_turn_row_tx(
    tx: &rusqlite::Transaction,
    session_id: &str,
    turn_id: &str,
    mode: &str,
    outcome: &str,
    expected_binding_revision: i64,
    grant_revision: i64,
    reason: &str,
) -> Result<(), String> {
    let turn_seq: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(turnSeq),0)+1 FROM execution_session_turn WHERE sessionId=?1",
            [session_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO execution_session_turn (id,sessionId,turnSeq,mode,outcome,reasonCode,expectedBindingRevision,grantRevision,createdAt,settledAt)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
        rusqlite::params![turn_id, session_id, turn_seq, mode, outcome, reason, expected_binding_revision, grant_revision, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 正常完成轮：消息持久化 + 轮次判定 + CAS 绑定结算在同一事务窗口。
/// 不支持续接的 CLI（grok）与执行会话一样不写轮次行（无线程可绑定）。
fn persist_and_settle(
    session_id: &str,
    out: &StreamOutcome,
    turn_id: &str,
    mode: &'static str,
    requested_resume: Option<&str>,
    binding_revision: i64,
    grant_revision: i64,
    compat_key: Option<String>,
    ordinary: bool,
    cli_id: &str,
) -> Result<serde_json::Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("会话数据库未初始化")?;
    tx_debug(conn, "persist_and_settle-begin");
    let tx = rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| log_turn_persistence_failure("开始", error))?;
    insert_assistant_messages(&tx, session_id, out)
        .map_err(|error| log_turn_persistence_failure("消息写入", error))?;
    let payload = if ordinary && crate::commands::chat_binding::cli_supported(cli_id) {
        let verdict = crate::commands::chat_binding::judge_turn(
            requested_resume,
            out.emitted_ref.as_deref(),
            out.is_error,
            true,
            "",
            None,
        );
        let plan = crate::commands::chat_binding::SettlePlan {
            turn_id: turn_id.to_string(),
            mode,
            expected_binding_revision: binding_revision,
            grant_revision,
            current_compat_key: compat_key,
            verdict,
        };
        let result = crate::commands::chat_binding::settle_turn(&tx, session_id, &plan)?;
        done_payload(turn_id, &result)
    } else {
        serde_json::json!({
            "type": "done",
            "turnId": turn_id,
            "nativeResumed": false,
            "freshContext": false,
            "blocked": false,
            "reasonCode": serde_json::Value::Null,
            "refFingerprint": serde_json::Value::Null,
        })
    };
    tx.commit()
        .map_err(|_| "回复保存失败，流式内容保留但未持久化".to_string())?;
    // CR-092 / FEAT-026：CLI 会话每轮落库后后台抽取个人记忆（与平台 persist 一致；失败仅记日志、不阻塞对话，可经 memory.extract.enabled 关闭）。
    let memory_session_id = session_id.to_string();
    std::thread::spawn(move || {
        match crate::commands::memory::run_extraction_for_session(&memory_session_id) {
            Ok(report) => eprintln!(
                "[CR-092] CLI 记忆抽取完成 session={} added={} updated={} superseded={}",
                memory_session_id, report.added, report.updated, report.superseded
            ),
            Err(error) => {
                eprintln!("[CR-092] CLI 记忆抽取跳过 session={memory_session_id}: {error}")
            }
        }
    });
    Ok(payload)
}

fn log_turn_persistence_failure(phase: &str, error: rusqlite::Error) -> String {
    eprintln!(
        "[chat] 轮次结算阶段 {phase} 失败，SQLite 状态 {:?}，错误类别 {:?}",
        error.sqlite_error(),
        std::mem::discriminant(&error)
    );
    "回复保存失败，流式内容保留但未持久化".to_string()
}

/// CR-124：失败也保存部分输出与错误；线程身份核验独立于任务成功。
fn failure_turn(
    session_id: &str,
    fail: &StreamFailure,
    turn_id: &str,
    requested_resume: Option<&str>,
    binding_revision: i64,
    grant_revision: i64,
    compat_key: &str,
    ordinary: bool,
    cli_id: &str,
) -> Result<Option<serde_json::Value>, String> {
    let last_confirmed = first_confirmed_settled_at(session_id)?;
    let detail_source = fail
        .detail
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(&fail.stderr);
    let error_detail = sanitize_error_detail(detail_source);
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("会话数据库未初始化")?;
    persist_failure_with_conn(
        conn,
        session_id,
        fail,
        turn_id,
        requested_resume,
        binding_revision,
        grant_revision,
        compat_key,
        ordinary,
        cli_id,
        last_confirmed,
        error_detail.as_deref(),
    )?;
    Ok(Some(error_payload_with_detail(
        turn_id,
        &fail.message,
        true,
        error_detail.as_deref(),
    )))
}

fn error_payload(turn_id: &str, message: &str, persisted: bool) -> serde_json::Value {
    error_payload_with_detail(turn_id, message, persisted, None)
}

/// CR-127：detail 只承载已脱敏的原始失败输出；没有真实内容时不生成空字段。
fn error_payload_with_detail(
    turn_id: &str,
    message: &str,
    persisted: bool,
    detail: Option<&str>,
) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "type": "error",
        "message": message,
        "persisted": persisted,
        "turnId": turn_id,
    });
    if let Some(detail) = detail.filter(|value| !value.trim().is_empty()) {
        payload["detail"] = serde_json::Value::String(detail.to_string());
    }
    payload
}

fn persist_failure_with_conn(
    conn: &rusqlite::Connection,
    session_id: &str,
    fail: &StreamFailure,
    turn_id: &str,
    requested: Option<&str>,
    binding_revision: i64,
    grant_revision: i64,
    compat_key: &str,
    ordinary: bool,
    cli_id: &str,
    last_confirmed: Option<i64>,
    error_detail: Option<&str>,
) -> Result<(), String> {
    let error = |_| "回复保存失败，流式内容保留但未持久化".to_string();
    let tx = conn.unchecked_transaction().map_err(error)?;
    insert_assistant_messages(&tx, session_id, &fail.partial).map_err(error)?;
    let mut meta = serde_json::json!({"kind":"turnFailure","isError":true,"turnId":turn_id});
    if let Some(detail) = error_detail.filter(|value| !value.trim().is_empty()) {
        meta["errorDetail"] = serde_json::Value::String(detail.to_string());
    }
    tx.execute(
        "INSERT INTO message(id,sessionId,role,content,metaJson,createdAt) VALUES(?1,?2,'system',?3,?4,?5)
         ON CONFLICT(id) DO NOTHING",
        rusqlite::params![format!("msg-{turn_id}-failure"),session_id,fail.message,
            meta.to_string(),now_ms()],
    ).map_err(error)?;
    if ordinary {
        let verdict = crate::commands::chat_binding::judge_turn(
            requested,
            fail.partial.emitted_ref.as_deref(),
            true,
            false,
            &fail.stderr,
            last_confirmed,
        );
        let (outcome, reason) = match verdict {
            crate::commands::chat_binding::Verdict::Blocked { reason } => ("blocked", reason),
            _ if fail.timed_out => ("archived", "TIMEOUT"),
            _ if requested.is_none() && !fail.partial.has_progress() => {
                ("archived", "CREATE_FAILED")
            }
            _ => ("archived", "STREAM_FAILED"),
        };
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM execution_session_turn WHERE id=?1)",
                [turn_id],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !exists {
            record_turn_row_tx(
                &tx,
                session_id,
                turn_id,
                if requested.is_some() {
                    "resume"
                } else {
                    "create"
                },
                outcome,
                binding_revision,
                grant_revision,
                reason,
            )?;
            if outcome == "archived" && crate::commands::chat_binding::cli_supported(cli_id) {
                crate::commands::chat_binding::retain_failed_binding(
                    &tx,
                    session_id,
                    turn_id,
                    requested,
                    fail.partial.emitted_ref.as_deref(),
                    binding_revision,
                    grant_revision,
                    compat_key,
                )?;
            }
        }
    }
    tx.execute(
        "UPDATE session SET updatedAt=?2 WHERE id=?1",
        rusqlite::params![session_id, now_ms()],
    )
    .map_err(error)?;
    tx.commit().map_err(error)
}

/// 首轮（最近一次 confirmed 轮）落定时间，用于 REF_NOT_READY 竞态窗口判定。
fn first_confirmed_settled_at(session_id: &str) -> Result<Option<i64>, String> {
    use rusqlite::OptionalExtension;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let t: Option<Option<i64>> = conn
        .query_row(
            "SELECT MAX(settledAt) FROM execution_session_turn WHERE sessionId=?1 AND outcome='confirmed'",
            [session_id],
            |r| r.get::<_, Option<i64>>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(t.flatten())
}

/// 只开放当前适配器能生成明确原生参数的模式；未知或危险模式必须拒绝。
pub(crate) fn execution_models(
    conn: &rusqlite::Connection,
    cli: &str,
) -> Result<Vec<crate::models::ModelCandidate>, String> {
    if super::executor_capabilities::is_external_executor(cli) {
        return super::executor_capabilities::configuration_models(conn, cli);
    }
    Ok(defaults::candidates(conn)?
        .into_iter()
        .filter(|model| defaults::allowed_model(model, "cli", Some(cli)))
        .collect())
}

pub(crate) fn execution_default_permission(
    conn: &rusqlite::Connection,
    cli: &str,
) -> Result<String, String> {
    defaults::default_permission(conn, "cli", Some(cli))
}

pub(crate) fn validate_execution_effort(
    model: &crate::models::ModelCandidate,
    effort: Option<&str>,
) -> Result<(), String> {
    defaults::require_usable_efforts(model)?;
    if effort
        .filter(|value| !value.is_empty())
        .is_some_and(|value| !defaults::supports_effort(model, value))
    {
        return Err("思考档位已失效，请重新选择，原配置已保留".into());
    }
    Ok(())
}

pub(crate) fn validate_permission(cli_id: &str, permission_id: Option<&str>) -> Result<(), String> {
    super::external_chat::policy::require_active(Some(cli_id))?;
    if super::executor_capabilities::is_external_executor(cli_id) {
        return super::executor_capabilities::validate_configuration_permission(
            cli_id,
            permission_id,
        )
        .map(|_| ());
    }
    if !matches!(cli_id, "claude" | "codex" | "grok") {
        return Err("未知 CLI".into());
    }
    // CR-099：与设置界面按 CLI 的定义保持一致，避免「界面能选、发送被拒」。
    // 每档都必须能映射到该 CLI 真实存在的启动参数，映射见 spawn_cli。
    match permission_id {
        // 未指定＝沿用 CLI 原生默认。
        None => Ok(()),
        Some("default" | "plan" | "agent" | "auto" | "full")
            if matches!(cli_id, "claude" | "codex") =>
        {
            Ok(())
        }
        // Grok 无头通道不提供原生 plan / 自动审核，只放行这三档。
        Some("default" | "agent" | "full") if cli_id == "grok" => Ok(()),
        Some(_) => Err("该 CLI 不支持所选权限模式，发送已拒绝".into()),
    }
}

/// `exec resume` 没有 `--sandbox` 选项，续接必须通过同义配置项保留显式权限。
fn codex_permission_args(permission_id: Option<&str>, resuming: bool) -> Vec<String> {
    let (sandbox, approval) = match permission_id {
        Some("plan") => ("read-only", "never"),
        Some("agent") => ("workspace-write", "never"),
        Some("auto") => ("workspace-write", "on-request"),
        Some("full") => ("danger-full-access", "never"),
        _ => return vec![],
    };
    let mut args = if resuming {
        vec!["-c".into(), format!("sandbox_mode=\"{sandbox}\"")]
    } else {
        vec!["--sandbox".into(), sandbox.into()]
    };
    args.extend(["-c".into(), format!("approval_policy=\"{approval}\"")]);
    args
}

// ---------- CR-059 D3：CLI 任务模型路由在派发链路的消费 ----------

/// 13 类任务类型（与 UI-CR059 词表一致；派发侧只做匹配，不新增分类）。
const TASK_TYPES: [&str; 13] = [
    "仓库探索",
    "代码定位",
    "资料检索",
    "方案核验",
    "影响分析",
    "功能开发",
    "缺陷修复",
    "测试验证",
    "代码审查",
    "数据处理",
    "模块重构",
    "方案设计",
    "文档整理",
];

/// 路由表的单个模型槽：模型＋思考档位＋适用任务类型。
#[derive(serde::Deserialize)]
struct RouteSlot {
    #[serde(default)]
    model: String,
    #[serde(default)]
    effort: String,
    #[serde(default)]
    types: Vec<String>,
}

#[derive(serde::Deserialize, Default)]
struct RouteFallback {
    #[serde(default)]
    model: String,
    #[serde(default)]
    effort: String,
}

#[derive(serde::Deserialize, Default)]
struct RouteTable {
    #[serde(default)]
    slots: Vec<RouteSlot>,
    #[serde(default)]
    fallback: RouteFallback,
}

/// 从会话绑定的 CLI 偏好里解析任务模型路由（旧结构无此字段时为空表＝不干预）。
fn route_table_for_cli(conn: &rusqlite::Connection, cli_id: &str) -> RouteTable {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
            [format!("cli.preferences.{cli_id}")],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten();
    let Some(raw) = raw else {
        return RouteTable::default();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return RouteTable::default();
    };
    // 只取 route 子对象；解不出就当作未配置，绝不让派发因偏好损坏而失败。
    let route = value.get("route").cloned().unwrap_or(value);
    serde_json::from_value::<RouteTable>(route).unwrap_or_default()
}

/// CR-115：复用现有任务分类和匹配；保留兜底为独立备选，供派发方校验模型资格。
pub(crate) fn subagent_cli_models(
    conn: &rusqlite::Connection,
    cli_id: &str,
    task: &str,
    session_effort: &str,
) -> (Option<(String, String)>, Option<(String, String)>) {
    let table = route_table_for_cli(conn, cli_id);
    let task_types = detect_task_types(task);
    let effort_or_session = |effort: &str| {
        if effort.trim().is_empty() {
            session_effort.to_string()
        } else {
            effort.to_string()
        }
    };
    let slot = matching_route_slot(&table, &task_types).map(|slot| {
        (
            slot.model.trim().to_string(),
            effort_or_session(&slot.effort),
        )
    });
    let fallback = (!table.fallback.model.trim().is_empty()).then(|| {
        (
            table.fallback.model.trim().to_string(),
            effort_or_session(&table.fallback.effort),
        )
    });
    (slot, fallback)
}

fn matching_route_slot<'a>(table: &'a RouteTable, task_types: &[String]) -> Option<&'a RouteSlot> {
    table.slots.iter().find(|slot| {
        !slot.model.trim().is_empty() && slot.types.iter().any(|kind| task_types.contains(kind))
    })
}

/// 按任务类型解析要使用的模型与思考档位。
///
/// 规则（CR-059 §4.4）：命中任务类型的第一个模型槽优先；未命中或槽位模型为空时使用兜底；
/// 兜底未配置则沿用会话当前选择。返回 (模型, 档位, 命中说明)，不做静默换模型。
fn resolve_route(
    table: &RouteTable,
    task_types: &[String],
    session_model: &str,
    session_effort: &str,
) -> (String, String, String) {
    if let Some(slot) = matching_route_slot(table, task_types) {
        let effort = if slot.effort.trim().is_empty() {
            session_effort.to_string()
        } else {
            slot.effort.clone()
        };
        return (
            slot.model.clone(),
            effort,
            format!("按任务类型 {} 命中模型槽", task_types.join("/")),
        );
    }
    if !table.fallback.model.trim().is_empty() {
        let effort = if table.fallback.effort.trim().is_empty() {
            session_effort.to_string()
        } else {
            table.fallback.effort.clone()
        };
        return (
            table.fallback.model.clone(),
            effort,
            "未命中模型槽，使用兜底模型".to_string(),
        );
    }
    (
        session_model.to_string(),
        session_effort.to_string(),
        "未配置路由，沿用会话选择".to_string(),
    )
}

/// 从用户消息里识别任务类型（只做关键词匹配，不做模型推断；识别不到返回空）。
fn detect_task_types(content: &str) -> Vec<String> {
    const KEYWORDS: [(&str, &[&str]); 13] = [
        (
            "仓库探索",
            &["探索", "仓库结构", "目录结构", "先看一下项目"],
        ),
        ("代码定位", &["定位", "在哪个文件", "哪一行", "找到实现"]),
        ("资料检索", &["检索", "查一下", "搜索资料", "文档在哪"]),
        ("方案核验", &["核验", "方案是否", "确认方案", "是否符合"]),
        ("影响分析", &["影响分析", "影响范围", "会影响到", "破坏性"]),
        (
            "功能开发",
            &["实现", "开发", "新增功能", "加一个", "做一个"],
        ),
        (
            "缺陷修复",
            &["修复", "bug", "缺陷", "报错", "崩溃", "不工作"],
        ),
        ("测试验证", &["测试", "验证", "跑一下", "用例", "回归"]),
        ("代码审查", &["审查", "review", "代码质量", "评审代码"]),
        ("数据处理", &["数据", "清洗", "统计", "转换格式"]),
        ("模块重构", &["重构", "拆分模块", "抽出来", "解耦"]),
        ("方案设计", &["设计方案", "架构", "技术方案", "怎么设计"]),
        ("文档整理", &["文档", "整理", "写个说明", "补充说明"]),
    ];
    let lower = content.to_lowercase();
    let mut hits = Vec::new();
    for (name, words) in KEYWORDS {
        if words
            .iter()
            .any(|word| lower.contains(&word.to_lowercase()))
        {
            hits.push(name.to_string());
        }
    }
    hits.truncate(3);
    let _ = TASK_TYPES;
    hits
}

const MAX_REF_TEXT: usize = 64 * 1024;
const MAX_PROMPT_TEXT: usize = 512 * 1024;

fn xml_attribute(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn validate_office_ref(
    project_id: Option<&str>,
    kind: Option<&str>,
    id: &str,
    content: Option<&str>,
) -> Result<(), String> {
    let pid = project_id.ok_or("办公引用缺少项目身份")?;
    if kind != Some("work") {
        return Err("办公引用只能属于办公项目".into());
    }
    let prefix = format!("office:OFF-{}-", pid);
    let suffix = id
        .strip_prefix(&prefix)
        .filter(|s| !s.is_empty())
        .ok_or("办公引用不属于当前项目")?;
    if !suffix
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err("办公引用 ID 无效".into());
    }
    if content.map(|s| s.len() > MAX_REF_TEXT).unwrap_or(false) {
        return Err("办公引用正文过长".into());
    }
    Ok(())
}

pub(crate) fn checked_file_ref(
    conn: &rusqlite::Connection,
    project_id: &str,
    root: &std::path::Path,
    target: &str,
) -> Result<std::path::PathBuf, String> {
    checked_file_ref_in(conn, project_id, root, std::path::Path::new(target), None)
}

fn checked_file_ref_in(
    conn: &rusqlite::Connection,
    project_id: &str,
    root: &std::path::Path,
    path: &std::path::Path,
    workspace: Option<&super::chat_worktree::Binding>,
) -> Result<std::path::PathBuf, String> {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    };
    let canonical = std::fs::canonicalize(absolute).map_err(|_| "引用文件不可访问".to_string())?;
    let root = std::fs::canonicalize(root).map_err(|_| "项目根目录不可访问".to_string())?;
    if !canonical.starts_with(&root) || !canonical.is_file() {
        return Err("文件引用不在当前项目根目录内".into());
    }
    // 库目录即使与项目根重叠，亦不能借 file kind 穿过独立知识授权。
    let source_equivalent = workspace.and_then(|binding| {
        canonical
            .strip_prefix(&root)
            .ok()
            .map(|rel| binding.source().join(rel))
    });
    let mut statement = conn
        .prepare(
            "SELECT l.sourceRef, l.enabled, COALESCE(g.readAllowed,0) FROM knowledge_library l
         LEFT JOIN project_library_grant g ON g.libraryId=l.id AND g.projectId=?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([project_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (source, enabled, allowed) = row.map_err(|e| e.to_string())?;
        if let Ok(library_root) =
            super::ai_tools::file_scope::lexical_absolute(std::path::Path::new(&source))
        {
            if (canonical.starts_with(&library_root)
                || source_equivalent
                    .as_ref()
                    .is_some_and(|path| path.starts_with(&library_root)))
                && (enabled == 0 || allowed == 0)
            {
                return Err("文件位于未授权或停用的知识库，引用已拒绝".into());
            }
        }
    }
    Ok(canonical)
}

fn check_prompt_size(parts: &[String]) -> Result<(), String> {
    if parts.iter().map(|s| s.len() + 2).sum::<usize>() > MAX_PROMPT_TEXT {
        return Err("本轮上下文过长，请减少引用".into());
    }
    Ok(())
}

/// 组装提示词；office 正文仅接受有当前 work 项目身份的内存快照。
/// 这是受管注入边界，不代表 CLI 原生工具拥有 OS 隔离。
pub(crate) fn build_prompt(
    app: &tauri::AppHandle,
    payload: &SendPayload,
    project_id: Option<&str>,
    workspace: Option<&super::chat_worktree::Binding>,
) -> Result<String, String> {
    if payload.refs.len() > 32
        || payload.attachments.len() > 32
        || payload.content.len() > MAX_PROMPT_TEXT
    {
        return Err("本轮消息或引用过多".into());
    }
    let project: Option<(String, String)> = match project_id {
        Some(pid) => {
            let guard = db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            Some(
                conn.query_row(
                    "SELECT type, rootUri FROM project WHERE id=?1",
                    [pid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| "引用所属项目不存在".to_string())?,
            )
        }
        None => None,
    };
    let mut parts: Vec<String> = Vec::new();
    if let Some(binding) = workspace {
        parts.push(format!("<worktree cwd=\"{}\">本轮项目文件的工作目录是此独立 Git 工作树；请在该目录内使用项目文件。</worktree>", xml_attribute(&binding.display_cwd())));
    }
    // CR-030-D1：知识引用改有界片段注入；同一轮同 (noteId,ordinal) 去重。
    let mut seen_knowledge: std::collections::HashSet<(String, usize)> =
        std::collections::HashSet::new();
    for r in &payload.refs {
        if r.object_id.len() > 4096
            || r.display.len() > 4096
            || r.content
                .as_ref()
                .map(|s| s.len() > MAX_REF_TEXT)
                .unwrap_or(false)
        {
            return Err("引用标识或正文过长".into());
        }
        if r.kind != "file" && r.content.is_some() {
            return Err("该引用类型不接受任意正文快照".into());
        }
        if r.kind != "knowledge" && r.library_id.is_some() {
            return Err("知识引用必须使用授权网关".into());
        }
        match r.kind.as_str() {
            "knowledge" => {
                let lib = r.library_id.as_deref().ok_or("知识引用缺少 libraryId")?;
                // 先复核停用状态，再由现有网关每次检查项目授权。
                {
                    let guard = db::conn()?;
                    let conn = guard.as_ref().ok_or("db not initialized")?;
                    let enabled: i64 = conn
                        .query_row(
                            "SELECT enabled FROM knowledge_library WHERE id=?1",
                            [lib],
                            |row| row.get(0),
                        )
                        .map_err(|_| "知识库不存在".to_string())?;
                    if enabled == 0 {
                        return Err("知识库已停用".into());
                    }
                }
                // 有界读取：返回首块（≤4096 bytes）+ 完整出处；不再整篇注入。
                let view =
                    crate::commands::knowledge::gateway_read_chunk(project_id, lib, &r.object_id)?;
                if !seen_knowledge.insert((r.object_id.clone(), view.ordinal)) {
                    continue;
                }
                if view.content.len() > MAX_REF_TEXT {
                    return Err("知识引用过长，请使用较小资料".into());
                }
                parts.push(format!(
                    "<knowledge library=\"{}\" note=\"{}\" revision=\"{}\" range=\"{}-{}\">\n{}\n</knowledge>",
                    xml_attribute(lib),
                    xml_attribute(&r.object_id),
                    xml_attribute(&view.source_hash),
                    view.start_byte,
                    view.end_byte,
                    view.content
                ));
            }
            "skill" => {
                let name = r.object_id.strip_prefix("skill:").unwrap_or(&r.object_id);
                if name.is_empty()
                    || name.len() > 128
                    || !name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
                {
                    return Err("技能引用名称无效".into());
                }
                {
                    let guard = db::conn()?;
                    let conn = guard.as_ref().ok_or("db not initialized")?;
                    use rusqlite::OptionalExtension;
                    let enabled: Option<i64> = conn
                        .query_row(
                            "SELECT enabled FROM capability WHERE kind='skill' AND name=?1",
                            [name],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    // 与 skill_list 的受管目录默认启用语义一致，显式停用永不注入。
                    if enabled == Some(0) {
                        return Err("技能已停用，引用已拒绝".into());
                    }
                }
                let root = crate::storage_layout::category("skills")?;
                let source = std::fs::canonicalize(root.join(name).join("SKILL.md"))
                    .map_err(|_| "技能正文不存在".to_string())?;
                let root =
                    std::fs::canonicalize(root).map_err(|_| "技能目录不可访问".to_string())?;
                if !source.starts_with(&root)
                    || std::fs::metadata(&source).map_err(|e| e.to_string())?.len()
                        > MAX_REF_TEXT as u64
                {
                    return Err("技能正文越界或过长".into());
                }
                let body =
                    crate::commands::capabilities::skill_read(app.clone(), name.to_string())?;
                if body.len() > MAX_REF_TEXT {
                    return Err("技能正文过长".into());
                }
                parts.push(format!(
                    "<skill name=\"{}\">\n{}\n</skill>",
                    xml_attribute(name),
                    body
                ));
            }
            "file" if r.object_id.starts_with("office:") => {
                validate_office_ref(
                    project_id,
                    project.as_ref().map(|p| p.0.as_str()),
                    &r.object_id,
                    r.content.as_deref(),
                )?;
                let body = r.content.as_deref().ok_or("办公引用缺少本轮内容快照")?;
                parts.push(format!(
                    "<office-source path=\"{}\" source=\"memory-snapshot\">\n{}\n</office-source>",
                    xml_attribute(&r.display),
                    body
                ));
            }
            "file" => {
                if r.content.is_some() {
                    return Err("磁盘文件引用不接受任意正文，请使用当前项目中的真实文件".into());
                }
                let pid = project_id.ok_or("文件引用缺少项目身份")?;
                let root = &project.as_ref().ok_or("文件引用所属项目不存在")?.1;
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                let path = match workspace {
                    Some(binding) => checked_file_ref_in(
                        conn,
                        pid,
                        binding.cwd(),
                        &binding.reference_path(&r.object_id)?,
                        workspace,
                    )?,
                    None => checked_file_ref(conn, pid, std::path::Path::new(root), &r.object_id)?,
                };
                parts.push(format!(
                    "<file-ref path=\"{}\" />",
                    xml_attribute(&path.to_string_lossy())
                ));
            }
            "requirement" => {
                let pid = project_id.ok_or("需求引用缺少项目身份")?;
                let root = &project.as_ref().ok_or("需求引用所属项目不存在")?.1;
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                let source: String = conn.query_row("SELECT sourceUri FROM requirement_index WHERE projectId=?1 AND entityId=?2", [pid, &r.object_id], |row| row.get(0))
                    .map_err(|_| "需求引用不属于当前项目".to_string())?;
                checked_file_ref(conn, pid, std::path::Path::new(root), &source)?;
                parts.push(format!(
                    "<requirement id=\"{}\">{}</requirement>",
                    xml_attribute(&r.object_id),
                    xml_attribute(&r.display)
                ));
            }
            "command" => parts.push(format!(
                "<command name=\"{}\" />",
                xml_attribute(&r.object_id)
            )),
            _ => return Err("不支持的上下文引用类型".into()),
        }
        check_prompt_size(&parts)?;
    }
    for att in &payload.attachments {
        if att.name.len() > 4096 {
            return Err("附件名称过长".into());
        }
        if att.image_base64.is_some() {
            continue;
        }
        parts.push(format!(
            "<attachment name=\"{}\" size=\"{}\" />",
            xml_attribute(&att.name),
            att.byte_size.unwrap_or(0)
        ));
    }
    if payload.content.trim().is_empty()
        && payload.attachments.iter().any(|a| a.image_base64.is_some())
    {
        parts.push("请查看随消息发送的图片。".into());
    } else {
        parts.push(payload.content.clone());
    }
    check_prompt_size(&parts)?;
    Ok(parts.join("\n\n"))
}

enum TurnSegment {
    Text(String),
    HostSummary(String),
    Thinking(String),
    ToolUse(usize),
    ToolResult(usize, Option<i64>),
    PlanUpdate(Vec<serde_json::Value>),
    /// BUG-052：首次观察即追加占位，后续回执只更新同一投影，不重排检查点。
    Subagent(String),
}

struct ClaudeToolBlock {
    index: u64,
    id: String,
    name: String,
    input: serde_json::Value,
    partial_json: String,
}

pub(crate) struct StreamOutcome {
    // CR-124：同一轮检查点和终态共用消息身份，不把失败转换成空输出。
    persistence_key: Option<(String, i64)>,
    terminal_error: Option<String>,
    /// CR-127：CLI 终态错误原文，脱敏后进入失败详情；与摘要分开保存。
    terminal_error_detail: Option<String>,
    claude_streamed: std::collections::HashSet<u64>,
    claude_tool: Option<ClaudeToolBlock>,
    claude_generation: Option<(String, std::time::Instant)>,
    claude_finished_generations: std::collections::HashSet<String>,
    cli_closed_steps: Vec<stats::ModelTiming>,
    segments: Vec<TurnSegment>,
    command_output: std::collections::HashMap<String, String>,
    codex_agents: std::collections::HashMap<String, CodexAgentProgress>,
    /// wait首次受理时冻结每个receiver观察的代次，迟到回执不能终结新执行。
    codex_wait_generations: std::collections::HashMap<(String, String), u64>,
    subagent_cards: BTreeMap<String, serde_json::Value>,
    pending_subagents: Option<Arc<Mutex<Vec<serde_json::Value>>>>,
    native_scope: Option<String>,
    native_session: Option<String>,
    final_message: Option<(usize, &'static str)>,
    protocol_completed: bool,
    pub assistant_text: String,
    pub thinking_text: String,
    pub tool_uses: Vec<(String, String, String)>, // id, name, input
    pub tool_results: Vec<(String, String, bool)>, // id, content, is_error
    pub usage: Option<(i64, i64, i64)>,
    /// FEAT-012：仅平台真实生成边界；CLI缺协议时不生成该字段。
    pub session_stats: Option<stats::TurnStats>,
    /// 流内适配器上报的线程/会话 id（emittedRef）。仅后端内存使用，不进日志与前端。
    pub emitted_ref: Option<String>,
    /// CR-037：本轮请求的 resume 引用（requestedResume）。
    pub requested_resume: Option<String>,
    /// claude result.is_error：exit 0 不可信，is_error 才能识别 API 失败轮。
    pub is_error: bool,
    /// 途中被停止（写 stdin 阶段或流中）。
    pub aborted: bool,
    /// CR-056：首段 thinking 的时间点，用于统计思考阶段耗时。
    pub thinking_started: Option<std::time::Instant>,
    /// CR-056：思考阶段耗时（毫秒），0 表示尚未确定。落库进 metaJson.thinkingMs。
    pub thinking_ms: u64,
    /// BUG-040：整轮单调计时和唯一用户消息；消息排序时间不能替代运行时长。
    pub(crate) work_timing: Option<(String, String, u64)>,
}

impl StreamOutcome {
    fn turn_id(&self) -> &str {
        self.persistence_key
            .as_ref()
            .map_or("unbound", |(turn, _)| turn.as_str())
    }
    fn message_id(&self, index: usize) -> String {
        format!("msg-{}-{index}", self.turn_id())
    }
    fn decorate_event(&self, mut event: serde_json::Value) -> serde_json::Value {
        if event.get("turnId").is_none() {
            event["turnId"] = serde_json::json!(self.turn_id());
        }
        let index = match event["type"].as_str() {
            Some("delta" | "thinking" | "hostSummary" | "planUpdate") => {
                self.segments.len().checked_sub(1)
            }
            Some("toolUse" | "toolUpdate" | "toolResult") => {
                let id = event["toolId"].as_str();
                self.segments.iter().rposition(|segment| match segment {
                    TurnSegment::ToolUse(i) if event["type"] != "toolResult" => {
                        Some(self.tool_uses[*i].0.as_str()) == id
                    }
                    TurnSegment::ToolResult(i, _) if event["type"] == "toolResult" => {
                        Some(self.tool_results[*i].0.as_str()) == id
                    }
                    _ => false,
                })
            }
            _ => None,
        };
        if let Some(index) = index {
            event["messageId"] = serde_json::json!(self.message_id(index));
            event["messageSequence"] = serde_json::json!(index);
        }
        event
    }
    /// 同一子运行只分配一个不可变段，后续状态／输出与回执确认在原段更新。
    fn project_subagent(&mut self, mut event: serde_json::Value) -> serde_json::Value {
        let agent = event["id"].as_str().unwrap_or("unknown").to_owned();
        let generation = event["generation"].as_u64().unwrap_or(1);
        let id = format!("subagent-{agent}-{generation}");
        let index = self
            .segments
            .iter()
            .position(|segment| matches!(segment, TurnSegment::Subagent(key) if key == &id))
            .unwrap_or_else(|| {
                let at = self.segments.len();
                self.segments.push(TurnSegment::Subagent(id.clone()));
                at
            });
        if event.get("turnId").is_none() {
            event["turnId"] = serde_json::json!(self.turn_id());
        }
        event["generation"] = serde_json::json!(generation);
        event["messageSequence"] = self
            .subagent_cards
            .get(&id)
            .and_then(|card| card.get("messageSequence"))
            .cloned()
            .unwrap_or(serde_json::json!(index));
        let turn = event["turnId"]
            .as_str()
            .unwrap_or(self.turn_id())
            .to_owned();
        let card = self.subagent_cards.entry(id).or_insert_with(|| {
            serde_json::json!({
                "kind":"nativeSubagent", "producerId":agent, "generation":generation, "turnId":turn,
                "messageSequence":index, "events":[]
            })
        });
        for (source, target) in [
            ("taskName", "producerTask"),
            ("task", "producerTask"),
            ("status", "status"),
            ("output", "output"),
            ("fullTask", "fullTask"),
            ("parentToolCallId", "parentToolCallId"),
            ("originTurnId", "originTurnId"),
            ("originToolCallId", "originToolCallId"),
            ("actualCli", "actualCli"),
            ("requestedCli", "requestedCli"),
            ("processStarted", "processStarted"),
            ("cli", "cli"),
            ("durationMs", "durationMs"),
            ("tokens", "tokens"),
        ] {
            if let Some(value) = event.get(source).filter(|value| !value.is_null()) {
                if source != "task"
                    || card
                        .get("producerTask")
                        .is_none_or(|task| task.as_str().is_none_or(str::is_empty))
                {
                    card[target] = value.clone();
                }
            }
        }
        if event["kind"].is_string() || event["eventId"].is_string() {
            let events = card["events"].as_array_mut().unwrap();
            let duplicate = event["eventId"]
                .as_str()
                .is_some_and(|id| events.iter().any(|old| old["eventId"] == id));
            if !duplicate {
                events.push(event.clone());
            }
        }
        event
    }
    fn drain_subagents(&mut self) {
        let events = self
            .pending_subagents
            .as_ref()
            .map(|queue| {
                std::mem::take(&mut *queue.lock().unwrap_or_else(|error| error.into_inner()))
            })
            .unwrap_or_default();
        for event in events {
            self.project_subagent(event);
        }
    }
    fn confirm_final(&mut self) {
        self.final_message = None;
        if self.aborted
            || self.is_error
            || self.terminal_error.is_some()
            || !self.protocol_completed
        {
            return;
        }
        // 只接受最后一次工具边界之后的正文。子卡回执不会重新定义主模型生成顺序。
        for (index, segment) in self.segments.iter().enumerate().rev() {
            match segment {
                TurnSegment::Text(text) if !text.trim().is_empty() => {
                    self.final_message = Some((index, "model"));
                    break;
                }
                TurnSegment::ToolUse(_) | TurnSegment::ToolResult(..) => break,
                _ => {}
            }
        }
    }
    pub(crate) fn set_work_timing(&mut self, user_id: &str, turn_id: &str, elapsed_ms: u64) {
        self.work_timing = Some((user_id.to_string(), turn_id.to_string(), elapsed_ms));
    }
    fn has_progress(&self) -> bool {
        self.emitted_ref.is_some()
            || !self.segments.is_empty()
            || !self.assistant_text.is_empty()
            || !self.thinking_text.is_empty()
            || !self.tool_uses.is_empty()
            || !self.tool_results.is_empty()
    }

    pub(crate) fn push_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.mark_content();
        self.assistant_text.push_str(text);
        match self.segments.last_mut() {
            Some(TurnSegment::Text(tail)) => tail.push_str(text),
            _ => self.segments.push(TurnSegment::Text(text.into())),
        }
    }

    pub(crate) fn push_host_summary(&mut self, text: &str) {
        let index = self.segments.len();
        self.segments.push(TurnSegment::HostSummary(text.into()));
        if self.final_message.is_none() {
            self.final_message = Some((index, "host"));
        }
    }

    pub(crate) fn push_thinking(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.mark_thinking();
        self.thinking_text.push_str(text);
        match self.segments.last_mut() {
            Some(TurnSegment::Thinking(tail)) => tail.push_str(text),
            _ => self.segments.push(TurnSegment::Thinking(text.into())),
        }
    }

    pub(crate) fn push_tool_use(&mut self, id: String, name: String, input: String) {
        self.segments
            .push(TurnSegment::ToolUse(self.tool_uses.len()));
        self.tool_uses
            .push((id.clone(), name.clone(), input.clone()));
        if matches!(name.as_str(), "Task" | "Agent") {
            let args = serde_json::from_str::<serde_json::Value>(&input).unwrap_or_default();
            self.project_subagent(serde_json::json!({"type":"subagent","id":format!("claude-native:{}:{id}",self.turn_id()),
                "generation":1,"parentToolCallId":id,"task":args["prompt"],"fullTask":args["prompt"],
                "taskName":args["description"],"cli":"claude","requestedCli":"claude","status":"pending"}));
        }
    }

    pub(crate) fn push_tool_result(
        &mut self,
        id: String,
        content: String,
        is_error: bool,
        exit_code: Option<i64>,
    ) {
        self.segments
            .push(TurnSegment::ToolResult(self.tool_results.len(), exit_code));
        self.tool_results
            .push((id.clone(), content.clone(), is_error));
        let agent = format!("claude-native:{}:{id}", self.turn_id());
        if self
            .subagent_cards
            .contains_key(&format!("subagent-{agent}-1"))
        {
            self.project_subagent(serde_json::json!({"type":"subagent","id":agent,"generation":1,"parentToolCallId":id,
                "cli":"claude","requestedCli":"claude","actualCli":"claude","status":if is_error {"failed"}else{"done"},"output":content}));
        }
    }

    /// 收到首段思考内容时开始计时。
    fn mark_thinking(&mut self) {
        if self.thinking_started.is_none() {
            self.thinking_started = Some(std::time::Instant::now());
        }
    }

    /// 思考阶段在首段正文出现时结束；重复调用只记录第一次。
    fn mark_content(&mut self) {
        if self.thinking_ms == 0 {
            if let Some(t) = self.thinking_started {
                self.thinking_ms = t.elapsed().as_millis() as u64;
            }
        }
    }
}

impl Default for StreamOutcome {
    fn default() -> Self {
        Self {
            persistence_key: None,
            terminal_error: None,
            terminal_error_detail: None,
            claude_streamed: Default::default(),
            claude_tool: None,
            claude_generation: None,
            claude_finished_generations: Default::default(),
            cli_closed_steps: vec![],
            segments: vec![],
            command_output: Default::default(),
            codex_agents: Default::default(),
            codex_wait_generations: Default::default(),
            subagent_cards: Default::default(),
            pending_subagents: None,
            native_scope: None,
            native_session: None,
            final_message: None,
            protocol_completed: false,
            assistant_text: String::new(),
            thinking_text: String::new(),
            tool_uses: vec![],
            tool_results: vec![],
            usage: None,
            session_stats: None,
            emitted_ref: None,
            requested_resume: None,
            is_error: false,
            aborted: false,
            thinking_started: None,
            thinking_ms: 0,
            work_timing: None,
        }
    }
}

/// 流失败的结构化错误：携带 stderr 摘要以识别原生 resume 报错（REF_STALE 竞态）。
struct StreamFailure {
    message: String,
    stderr: String,
    detail: Option<String>,
    timed_out: bool,
    partial: Box<StreamOutcome>,
}

impl StreamFailure {
    fn new(message: impl Into<String>, timed_out: bool) -> Self {
        Self {
            message: message.into(),
            stderr: String::new(),
            detail: None,
            timed_out,
            partial: Box::default(),
        }
    }
}

fn retry_reason(fail: &StreamFailure) -> Option<&'static str> {
    if fail.partial.has_progress() {
        return None;
    }
    crate::commands::cli_retry::retryable_failure(&format!("{}\n{}", fail.message, fail.stderr))
        .map(crate::commands::cli_retry::FailureKind::reason)
}

async fn wait_retry_or_cancel(
    delay: std::time::Duration,
    abort_rx: &mut watch::Receiver<bool>,
) -> bool {
    let mut remaining = delay;
    while !remaining.is_zero() {
        if *abort_rx.borrow() {
            return false;
        }
        let slice = remaining.min(std::time::Duration::from_millis(100));
        let started = tokio::time::Instant::now();
        tokio::select! {
            _ = tokio::time::sleep(slice) => {},
            changed = abort_rx.changed() => {
                if changed.is_err() || *abort_rx.borrow() {
                    return false;
                }
            }
        }
        remaining = remaining.saturating_sub(started.elapsed());
    }
    !*abort_rx.borrow()
}

struct CliImages {
    directory: Option<std::path::PathBuf>,
    paths: Vec<std::path::PathBuf>,
}

impl CliImages {
    fn prepare(cli: &str, attachments: &[crate::models::AttachmentMeta]) -> Result<Self, String> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        const MAX_BYTES: usize = 10 * 1024 * 1024;
        let mut images = Self {
            directory: None,
            paths: vec![],
        };
        let entries: Vec<_> = attachments
            .iter()
            .filter_map(|a| a.image_base64.as_deref().map(|data| (a, data)))
            .collect();
        if entries.is_empty() {
            return Ok(images);
        }
        if cli != "codex" {
            return Err("当前 CLI 通道暂不支持发送图片".into());
        }
        if entries.len() > 8 {
            return Err("每条消息最多发送 8 张图片".into());
        }
        let dir =
            std::env::temp_dir().join(format!("ai-delelovelop-chat-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).map_err(|_| "无法创建图片临时目录".to_string())?;
        images.directory = Some(dir.clone());
        for (index, (attachment, data)) in entries.into_iter().enumerate() {
            if data.len() > MAX_BYTES.div_ceil(3) * 4 {
                return Err("单张图片不能超过 10 MiB".into());
            }
            let bytes = STANDARD
                .decode(data)
                .map_err(|_| "图片编码无效".to_string())?;
            if bytes.len() > MAX_BYTES {
                return Err("单张图片不能超过 10 MiB".into());
            }
            if attachment
                .byte_size
                .is_some_and(|size| size != bytes.len() as i64)
            {
                return Err("图片长度不匹配".into());
            }
            let ext = match attachment.mime.as_deref() {
                Some("image/png") if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => "png",
                Some("image/jpeg") if bytes.starts_with(&[0xff, 0xd8, 0xff]) => "jpg",
                Some("image/webp")
                    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") =>
                {
                    "webp"
                }
                _ => return Err("请选择有效的 PNG、JPEG 或 WebP 图片".into()),
            };
            let path = dir.join(format!("{index}.{ext}"));
            std::fs::write(&path, bytes).map_err(|_| "无法写入图片临时文件".to_string())?;
            images.paths.push(path);
        }
        Ok(images)
    }
}

impl Drop for CliImages {
    fn drop(&mut self) {
        if let Some(dir) = &self.directory {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

pub(crate) fn spawn_cli(
    cli_id: &str,
    model_id: &str,
    effort: &str,
    cwd: Option<&str>,
    dispatch: Option<&crate::commands::dispatch::DispatchConfig>,
    permission_id: Option<&str>,
    resume_ref: Option<&str>,
    image_paths: &[std::path::PathBuf],
) -> Result<Child, String> {
    spawn_cli_scoped(
        cli_id,
        model_id,
        effort,
        cwd,
        dispatch,
        permission_id,
        resume_ref,
        image_paths,
        CliLaunch::Session,
    )
}

#[path = "chat_execution_projection.rs"]
pub(crate) mod execution_projection;

pub(crate) enum CliLaunch<'a> {
    Session,
    IsolatedReview,
    RestrictedArtifactReview,
    OrchestrationAcp,
    Orchestration {
        final_message: Option<&'a std::path::Path>,
        prompt_file: Option<&'a std::path::Path>,
        file_output: bool,
        /// Claude 提示词直接作为 `-p <prompt>` 传入（避免 Windows 下 stdin 管道竞态）；None 仍走 stdin。
        prompt_arg: Option<&'a str>,
    },
    /// Ordinary node execution with the host-owned MCP broker. This is kept
    /// separate from the legacy orchestration launch so a broker setup failure
    /// cannot silently fall back to native tools or ambient configuration.
    OrchestrationBroker {
        final_message: Option<&'a std::path::Path>,
        prompt_file: Option<&'a std::path::Path>,
        file_output: bool,
        prompt_arg: Option<&'a str>,
    },
}

/// BUG-066：npm 安装登记的是 `claude.cmd` 垫片，经 cmd.exe 的命令行上限只有 8191 字符；
/// 提示词作为 `-p <prompt>` 传入时改为直接启动包内 `claude.exe`（CreateProcess 上限 32767）。
/// 找不到原生可执行文件时保持原路径，不改变其他环境的启动方式。
fn claude_native_binary(cli_bin: &str) -> String {
    let path = std::path::Path::new(cli_bin);
    let is_shim = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if is_shim {
        if let Some(dir) = path.parent() {
            let native = dir
                .join("node_modules")
                .join("@anthropic-ai")
                .join("claude-code")
                .join("bin")
                .join("claude.exe");
            if native.is_file() {
                return native.to_string_lossy().into_owned();
            }
        }
    }
    cli_bin.to_string()
}

/// 编排评审使用关闭工具的通道；普通会话保持原有参数与权限语义。
pub(crate) fn spawn_cli_scoped(
    cli_id: &str,
    model_id: &str,
    effort: &str,
    cwd: Option<&str>,
    dispatch: Option<&crate::commands::dispatch::DispatchConfig>,
    permission_id: Option<&str>,
    resume_ref: Option<&str>,
    image_paths: &[std::path::PathBuf],
    launch: CliLaunch<'_>,
) -> Result<Child, String> {
    let restricted_review = matches!(launch, CliLaunch::RestrictedArtifactReview);
    let review_only = matches!(
        launch,
        CliLaunch::IsolatedReview | CliLaunch::RestrictedArtifactReview
    );
    if restricted_review && (resume_ref.is_some() || !image_paths.is_empty() || dispatch.is_none())
    {
        return Err("REVIEW_RESTRICTED_LAUNCH_DENIED：禁止恢复、附加文件或缺少专用工具配置".into());
    }
    validate_permission(cli_id, permission_id)?;
    // CR-053：命令工具设置读取 + 启动前复检；所选路径失效时阻止启动并提示改选「自动」，不静默回落。
    let shell_setting = crate::commands::shell::prepare_launch(cli_id)?;
    // 优先使用 SDK 管理登记的可执行路径（安装/检测时记录），否则按 PATH 解析
    let registered: Option<String> = (|| {
        let guard = db::conn().ok()?;
        let conn = guard.as_ref()?;
        conn.query_row(
            "SELECT path FROM cli_sdk WHERE id=?1 AND enabled=1",
            [cli_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten()
        .filter(|p| !p.is_empty() && std::path::Path::new(p).is_file())
    })();
    let cli_bin: String = registered.unwrap_or_else(|| crate::util::resolve_command(cli_id));
    #[cfg(debug_assertions)]
    eprintln!(
        "[chat] spawn cli={} bin={} resume={}",
        cli_id,
        cli_bin,
        resume_ref
            .map(crate::commands::chat_binding::fingerprint_ref)
            .unwrap_or_else(|| "none".into())
    );

    let mut cmd = match cli_id {
        "claude" => {
            let mut c = Command::new(claude_native_binary(&cli_bin));
            // CR-099：五档与界面一致。plan/agent/auto/full 均映射到 CLI 原生 --permission-mode，
            // 沿用 Claude Code 自身语义（auto 由原生审核通道裁决，不在此另加旗标）。
            let permission_mode = match permission_id {
                Some("plan") => "plan",
                Some("agent") => "acceptEdits",
                Some("auto") => "auto",
                Some("full") => "bypassPermissions",
                _ => "default",
            };
            /* BUG-066：Claude Code 2.1.357 在 Windows 读取 stdin 管道存在竞态，偶发 3 秒后
            “no stdin data received … Input must be provided” 退出 1；提示词能放进命令行时
            由调用方用 `-p <prompt>` 直接传入，不再依赖 stdin。 */
            let prompt_arg = match launch {
                CliLaunch::Orchestration { prompt_arg, .. }
                | CliLaunch::OrchestrationBroker { prompt_arg, .. } => prompt_arg,
                _ => None,
            };
            c.arg("-p");
            if let Some(prompt) = prompt_arg {
                c.arg(prompt);
            }
            c.arg("--output-format")
                .arg("stream-json")
                .arg("--verbose")
                .arg("--include-partial-messages")
                .arg("--permission-mode")
                .arg(permission_mode);
            // CR-037：原生续接——resume 引用只在后端内存出现，不进日志/前端。
            if let Some(resume_ref) = resume_ref {
                c.arg("--resume").arg(resume_ref);
            }
            if !model_id.is_empty() {
                c.arg("--model").arg(model_id);
            }
            if let Some(d) = dispatch {
                // 供应商必须经 --settings 注入（env 会被 CLI 忽略）
                if let Some(sf) = &d.settings_file {
                    c.arg("--settings").arg(sf);
                }
                // 受管 MCP：严格模式只用我们的配置，并放行对应工具
                if let Some(mcp) = &d.mcp_config_file {
                    c.arg("--strict-mcp-config").arg("--mcp-config").arg(mcp);
                    if !d.mcp_allowed_tools.is_empty() {
                        c.arg("--allowedTools").arg(d.mcp_allowed_tools.join(","));
                    }
                }
                if codex_dispatch::has_private_dispatch(d) {
                    c.args(["--disallowedTools", "Agent,Task"]);
                }
                // 技能目录
                for dir in d.add_dirs.iter() {
                    c.arg("--add-dir").arg(dir);
                }
            }
            if restricted_review {
                c.args([
                    "--bare",
                    "--tools",
                    "",
                    "--setting-sources",
                    "",
                    "--disable-slash-commands",
                    "--no-session-persistence",
                ]);
            } else if review_only {
                c.args([
                    "--bare",
                    "--tools",
                    "",
                    "--strict-mcp-config",
                    "--mcp-config",
                    "{\"mcpServers\":{}}",
                    "--setting-sources",
                    "",
                    "--disable-slash-commands",
                ]);
            } else if matches!(
                launch,
                CliLaunch::Orchestration {
                    file_output: true,
                    ..
                }
            ) {
                c.args([
                    "--tools",
                    "Read,Glob,Grep,Write,Edit",
                    "--setting-sources",
                    "",
                    "--disable-slash-commands",
                ]);
            } else if matches!(launch, CliLaunch::OrchestrationBroker { .. }) {
                c.args([
                    "--tools",
                    "",
                    "--setting-sources",
                    "",
                    "--disable-slash-commands",
                    "--no-session-persistence",
                ]);
            }
            c
        }
        "codex" => {
            let mut c = Command::new(&cli_bin);
            // CR-037：`codex exec resume <id>` 续接（同 CODEX_HOME store）；注意 resume 子命令在 flags 之前。
            if let Some(resume_ref) = resume_ref {
                c.arg("exec").arg("resume").arg(resume_ref);
            } else {
                c.arg("exec");
            }
            c.arg("--json").arg("--skip-git-repo-check");
            if review_only {
                c.args(["--ignore-rules", "--ephemeral", "--strict-config"]);
            } else if matches!(launch, CliLaunch::OrchestrationBroker { .. }) {
                // Broker nodes cannot inherit project rules or persist a native
                // session; all tools are supplied by the strict host config.
                c.args(["--ignore-rules", "--ephemeral", "--strict-config"]);
            }
            if let CliLaunch::Orchestration {
                final_message: Some(path),
                ..
            }
            | CliLaunch::OrchestrationBroker {
                final_message: Some(path),
                ..
            } = launch
            {
                c.arg("--output-last-message").arg(path);
            }
            if !model_id.is_empty() {
                c.arg("-m").arg(model_id);
            }
            if let Some(d) = dispatch {
                if d.ignore_user_config {
                    c.arg("--ignore-user-config");
                }
                for ov in d.codex_overrides.iter() {
                    c.arg("-c").arg(ov);
                }
            } else if !effort.is_empty() && effort != "off" {
                c.arg("-c")
                    .arg(format!("model_reasoning_effort=\"{}\"", effort));
            }
            if !matches!(
                launch,
                CliLaunch::Orchestration { .. } | CliLaunch::OrchestrationBroker { .. }
            ) {
                c.arg("-c").arg(if review_only {
                    "project_doc_max_bytes=0"
                } else {
                    "project_doc_max_bytes=65536"
                });
            }
            // 权限覆盖置于供应商覆盖之后，禁止旧 override 抢占显式模式。
            // CR-099：五档与界面一致。auto 交给原生审批通道裁决（on-request），
            // full 放开沙箱并关闭审批——界面已就风险单独提示。
            c.args(codex_permission_args(permission_id, resume_ref.is_some()));
            c
        }
        "grok" => {
            let binary = super::grok::launch_binary(&cli_bin)?;
            let mut c = Command::new(binary);
            if review_only
                || matches!(
                    launch,
                    CliLaunch::OrchestrationAcp | CliLaunch::OrchestrationBroker { .. }
                )
            {
                // Only host-scoped MCP tools are available to this node. Native
                // filesystem/terminal/web tools are disabled by the CLI itself.
                c.args(["--tools", ""]);
            }
            let headless = if let CliLaunch::Orchestration {
                prompt_file: Some(path),
                ..
            }
            | CliLaunch::OrchestrationBroker {
                prompt_file: Some(path),
                ..
            } = launch
            {
                c.arg("--prompt-file")
                    .arg(path)
                    .args(["--output-format", "plain"]);
                c.arg("--permission-mode").arg(match permission_id {
                    Some("agent") => "acceptEdits",
                    _ => "default",
                });
                true
            } else {
                c.args(["agent", "--no-leader"]);
                false
            };
            if !model_id.is_empty() {
                c.arg("--model").arg(model_id);
            }
            // 思考档位：grok 与 claude/codex 用同一语义、不同承载（命令行参数）。
            if !effort.is_empty() && effort != "off" {
                c.arg("--reasoning-effort").arg(effort);
            }
            // 默认和代理保留原生规则；剩余审批由 ACP 转交发起会话。
            if permission_id == Some("full") {
                c.arg("--always-approve");
            }
            if !headless {
                c.arg("stdio");
            }
            c
        }
        other => return Err(format!("未知 CLI：{}", other)),
    };

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    if cli_id == "codex" {
        for path in image_paths {
            cmd.arg("--image").arg(path);
        }
        // End the variadic --image option before the positional stdin marker.
        cmd.arg("--").arg("-");
    }

    // Review has a fresh profile and a minimal environment, never an inherited
    // execution scope, MCP/plugin configuration, shell hook or resume identity.
    if restricted_review
        || matches!(
            launch,
            CliLaunch::OrchestrationAcp | CliLaunch::OrchestrationBroker { .. }
        )
    {
        cmd.env_clear();
        for key in [
            "SystemRoot",
            "WINDIR",
            "PATH",
            "PATHEXT",
            "TEMP",
            "TMP",
            "COMSPEC",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
    }
    // 注入供应商环境；先清理可能串号的原生配置
    if let Some(d) = dispatch {
        for prefix in d.strip_prefixes.iter() {
            for (k, _) in std::env::vars() {
                if k.starts_with(prefix.as_str()) {
                    cmd.env_remove(&k);
                }
            }
        }
        for (k, v) in d.env.iter() {
            cmd.env(k, v);
        }
    }
    // 不暴露全局受管 skills 目录（其中可能有停用项）。
    cmd.env_remove("AGENT_WORKBENCH_SKILLS");

    // CR-053：在供应商环境注入与 strip_prefixes 之后注入命令工具环境（LLD-CR053 §5）。
    // 只影响本次新启动的子进程；进行中的会话不受影响。codex/grok 与 auto 均不注入。
    crate::commands::shell::inject_shell_env(cli_id, shell_setting.as_ref(), &mut cmd);

    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    spawn_cmd(&mut cmd);
    cmd.spawn()
        .map_err(|e| format!("CLI 启动失败（{}）：{}", cli_id, e))
}

async fn write_stdin(child: &mut Child, prompt: &str) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    // take 出写端，写完直接 drop 关闭管道：tokio 的 shutdown() 在 Windows 上
    // 不会关闭句柄，子进程将一直等待 EOF（已用独立 example 复现并验证 drop 方案）。
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(prompt.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        stdin.write_all(b"\n").await.map_err(|e| e.to_string())?;
        stdin.flush().await.map_err(|e| e.to_string())?;
        drop(stdin);
    }
    Ok(())
}

/// CR-102：识别内核自动重连通知（如 codex `Reconnecting… 1/5 (unexpected status 502 …)`）。
/// 这是进行中的重试而非终态错误：返回 (attempt, maxAttempts, 中文原因摘要)，原文由调用方放入 detail。
fn split_reconnect(message: &str) -> Option<(i64, i64, String)> {
    let lower = message.to_ascii_lowercase();
    let idx = lower.find("reconnecting")?;
    // 宽容省略号/空格/连字符：Reconnecting... 1/5、Reconnecting 1/5、reconnecting… 2/5
    let rest = lower[idx + "reconnecting".len()..].trim_start_matches(['.', '…', ' ', '-', ',']);
    let (attempt, max) = {
        let mut parts = rest.splitn(2, '/');
        let a: i64 = parts.next()?.trim().parse().ok()?;
        let m: i64 = parts
            .next()?
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse()
            .ok()?;
        (a, m)
    };
    if !(1..=99).contains(&attempt) || !(1..=99).contains(&max) || attempt > max {
        return None;
    }
    let reason = if let Some(code) = ["502", "503", "504"].iter().find(|c| lower.contains(*c)) {
        format!("上游暂时不可用（{code}）")
    } else if lower.contains("timeout") || lower.contains("timed out") {
        "请求超时".to_string()
    } else if lower.contains("429") || lower.contains("rate limit") {
        "请求过于频繁（429）".to_string()
    } else {
        "连接中断".to_string()
    };
    Some((attempt, max, reason))
}

async fn run_cli_stream(
    child: Child,
    abort_rx: watch::Receiver<bool>,
    cli_id: &str,
    prompt: &str,
    session_id: &str,
    turn_id: &str,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    projections: Option<Arc<Mutex<Vec<serde_json::Value>>>>,
    resume: Option<&str>,
) -> Result<StreamOutcome, StreamFailure> {
    let mut out = StreamOutcome::default();
    out.pending_subagents = projections;
    if cli_id == "codex" {
        restore_native_agents(session_id, resume, &mut out)
            .map_err(|message| StreamFailure::new(message, false))?;
    }
    run_cli_stream_seeded(
        child,
        abort_rx,
        cli_id,
        prompt,
        turn_id,
        channel,
        |out| checkpoint_output(session_id, out),
        out,
    )
    .await
}

async fn run_grok_stream(
    mut child: Child,
    mut abort: watch::Receiver<bool>,
    cwd: Option<&str>,
    prompt: &str,
    model_id: &str,
    session_id: &str,
    turn_id: &str,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    projections: Option<Arc<Mutex<Vec<serde_json::Value>>>>,
) -> Result<StreamOutcome, StreamFailure> {
    let mut out = StreamOutcome::default();
    out.pending_subagents = projections;
    out.persistence_key = Some((turn_id.to_owned(), now_ms()));
    let cwd = cwd
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::current_dir().ok())
        .ok_or_else(|| StreamFailure::new("Grok 工作目录不可用", false))?;
    #[cfg(windows)]
    let _job = super::subagent::AgentProcessJob::assign(&child)
        .map_err(|_| StreamFailure::new("无法托管 Grok 进程树", false))?;
    let stderr = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        })
    });
    let mut last_checkpoint = std::time::Instant::now();
    let approval_context = super::grok::ApprovalContext {
        session_id: session_id.to_owned(),
        turn_id: turn_id.to_owned(),
        agent_id: None,
        generation: None,
    };
    let result = super::grok::stream(
        &mut child,
        &mut abort,
        &cwd,
        prompt,
        model_id,
        channel,
        None,
        &approval_context,
        |value| {
            parse_cli_line(&value, "grok", &mut out, channel);
            if out.has_progress() && last_checkpoint.elapsed().as_secs() >= 1 {
                checkpoint_output(session_id, &out)?;
                last_checkpoint = std::time::Instant::now();
            }
            Ok(())
        },
    )
    .await;
    if let Some(stderr) = stderr {
        stderr.abort();
    }
    let failure = match result {
        Ok(true) => {
            out.aborted = true;
            out.push_text("\n\n[已停止]");
            return Ok(out);
        }
        Ok(false) if out.terminal_error.is_none() => return Ok(out),
        Ok(false) => out.terminal_error.clone().unwrap_or_default(),
        Err(failure) => failure,
    };
    Err(StreamFailure {
        detail: out.terminal_error_detail.clone(),
        partial: Box::new(out),
        ..StreamFailure::new(failure, false)
    })
}

async fn run_cli_stream_inner(
    child: Child,
    abort_rx: watch::Receiver<bool>,
    cli_id: &str,
    prompt: &str,
    turn_id: &str,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    save_checkpoint: impl FnMut(&StreamOutcome) -> Result<(), String>,
) -> Result<StreamOutcome, StreamFailure> {
    run_cli_stream_seeded(
        child,
        abort_rx,
        cli_id,
        prompt,
        turn_id,
        channel,
        save_checkpoint,
        StreamOutcome::default(),
    )
    .await
}

async fn run_cli_stream_seeded(
    mut child: Child,
    mut abort_rx: watch::Receiver<bool>,
    cli_id: &str,
    prompt: &str,
    turn_id: &str,
    channel: &tauri::ipc::Channel<serde_json::Value>,
    mut save_checkpoint: impl FnMut(&StreamOutcome) -> Result<(), String>,
    mut out: StreamOutcome,
) -> Result<StreamOutcome, StreamFailure> {
    out.persistence_key = Some((turn_id.to_string(), now_ms()));
    if *abort_rx.borrow() {
        let _ = child.kill().await;
        out.push_text("[已停止]");
        out.aborted = true;
        return Ok(out);
    }
    // 进程寿命由真实退出或取消信号决定。界面的长时观察不会终止进程。
    tokio::select! {
        result = write_stdin(&mut child, prompt) => {
            if result.is_err() {
                let _ = child.kill().await;
                return Err(StreamFailure { partial: Box::new(out), ..StreamFailure::new("CLI 输入失败", false) });
            }
        }
        _ = abort_rx.changed() => {
            let _ = child.kill().await;
            out.push_text("[已停止]"); out.aborted = true; return Ok(out);
        }
    }
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill().await;
        return Err(StreamFailure {
            partial: Box::new(out),
            ..StreamFailure::new("CLI 输出管道不可用", false)
        });
    };
    let stdout = tokio::io::BufReader::new(stdout);
    let stderr_shared = Arc::new(Mutex::new(String::new()));
    if let Some(mut err) = child.stderr.take() {
        use tokio::io::AsyncReadExt;
        let sink = stderr_shared.clone();
        tokio::spawn(async move {
            let mut buf = vec![0u8; 8192];
            loop {
                match err.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut sink = sink.lock().unwrap();
                        if sink.len() < 16000 {
                            sink.push_str(&String::from_utf8_lossy(&buf[..n]));
                        }
                    }
                }
            }
        });
    }
    use tokio::io::AsyncBufReadExt;
    // next_line 可取消，检查点计时不会丢掉半行 UTF-8／JSON。
    let mut lines = stdout.lines();
    let mut failure = None;
    let mut dirty = false;
    let mut checkpoint = tokio::time::interval(std::time::Duration::from_secs(1));
    checkpoint.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        if *abort_rx.borrow() {
            out.aborted = true;
            let _ = child.kill().await;
            break;
        }
        tokio::select! {
            _ = abort_rx.changed() => {
                out.aborted = true; let _ = child.kill().await; break;
            }
            _ = checkpoint.tick(), if dirty => {
                out.drain_subagents();
                if let Err(error) = save_checkpoint(&out) {
                    failure = Some(StreamFailure::new(error, false));
                    let _ = child.kill().await; break;
                }
                dirty = false;
            }
            n = lines.next_line() => {
                match n {
                    Ok(None) => break,
                    Err(_) => { failure = Some(StreamFailure::new("CLI 输出读取中断，已产生的内容仍会保留", false)); let _ = child.kill().await; break; }
                    Ok(Some(line)) => {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                            parse_cli_line(&v, cli_id, &mut out, channel);
                            dirty = out.has_progress();
                        }
                    }
                }
            }
        }
    }
    if out.aborted {
        out.push_text("\n\n[已停止]");
        return Ok(out);
    }
    if let Some(mut fail) = failure {
        fail.partial = Box::new(out);
        fail.stderr = stderr_shared.lock().unwrap().clone();
        return Err(fail);
    }
    let status = tokio::select! {
        status = child.wait() => status,
        _ = abort_rx.changed() => {
            let _ = child.kill().await;
            out.push_text("\n\n[已停止]"); out.aborted = true; return Ok(out);
        }
    };
    match status {
        Ok(status) if status.success() && !out.is_error && out.terminal_error.is_none() => Ok(out),
        status => {
            let message = out.terminal_error.clone().unwrap_or_else(|| match status {
                Ok(status) => format!("CLI 退出码 {}，执行未成功", status.code().unwrap_or(-1)),
                Err(_) => "CLI 等待退出失败".into(),
            });
            let detail = out.terminal_error_detail.clone();
            Err(StreamFailure {
                message,
                stderr: stderr_shared.lock().unwrap().clone(),
                detail,
                timed_out: false,
                partial: Box::new(out),
            })
        }
    }
}

fn checkpoint_output(session_id: &str, out: &StreamOutcome) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("会话数据库未初始化")?;
    persist_assistant_with_conn(conn, session_id, out)
}

/// CR-127：最终失败详情只向界面提供脱敏后的 stderr，避免把请求头、密钥或 URL 凭据写进消息库。
pub(crate) fn sanitize_error_detail(raw: &str) -> Option<String> {
    const MAX_CHARS: usize = 16_384;
    use std::sync::LazyLock;
    static ANSI_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]").unwrap());
    static RULES: LazyLock<[(Regex, &'static str); 7]> = LazyLock::new(|| {
        [
            (Regex::new(r"(?i)(https?://)[^/\s:@]+:[^/\s@]+@").unwrap(), "$1[已隐藏]@"),
            (Regex::new(r"(?i)(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+").unwrap(), "$1[已隐藏]"),
            (Regex::new(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]+").unwrap(), "$1[已隐藏]"),
            (Regex::new(r"\bsk-[A-Za-z0-9_-]{8,}\b").unwrap(), "[已隐藏]"),
            (Regex::new(r"\b(?:ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}\b").unwrap(), "[已隐藏]"),
            (Regex::new(r#"(?i)(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|x-api-key|password|secret|token)\b\s*[:=：]\s*)(["']?)([^"'\s,;}\]]+)(["']?)"#).unwrap(), "$1$2[已隐藏]$4"),
            (Regex::new(r"(?i)(--?(?:api[-_]?key|token|secret|password)\s+)\S+").unwrap(), "$1[已隐藏]"),
        ]
    });
    let mut sanitized = ANSI_RE.replace_all(raw, "").into_owned();
    for (regex, replacement) in RULES.iter() {
        sanitized = regex.replace_all(&sanitized, *replacement).into_owned();
    }
    let trimmed = sanitized.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut chars = trimmed.chars();
    let mut preview = String::new();
    for _ in 0..MAX_CHARS {
        let Some(ch) = chars.next() else { break };
        preview.push(ch);
    }
    if chars.next().is_some() {
        preview.push_str("\n…（错误详情已截断）");
    }
    Some(preview)
}

fn cli_failure_message(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("invalid_request") || lower.contains("invalid request") {
        "模型服务拒绝了本次请求，请检查模型配置后重新发送。".into()
    } else if lower.contains("429") || lower.contains("rate limit") {
        "模型服务暂时限流，请稍后重新发送。".into()
    } else if lower.contains("401") || lower.contains("403") || lower.contains("authentication") {
        "模型服务鉴权失败，请检查供应商配置。".into()
    } else {
        "CLI 本次执行失败，已产生的内容仍会保留。".into()
    }
}

/// CR-062：子智能体任务名摘要（首行、最多 60 字），不把整段正文当标题。
fn agent_task_summary(text: &str) -> String {
    text.lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim()
        .chars()
        .take(60)
        .collect()
}

/// CR-062：子代理工具调用的可读摘要，只取常见字段，避免把完整输入（可能含凭证）送进界面。
fn agent_tool_brief(name: &str, input: &serde_json::Value) -> String {
    let field = [
        "command",
        "file_path",
        "path",
        "query",
        "pattern",
        "description",
    ]
    .iter()
    .find_map(|key| input.get(*key).and_then(|value| value.as_str()))
    .unwrap_or("")
    .chars()
    .take(160)
    .collect::<String>();
    if field.is_empty() {
        name.to_string()
    } else {
        format!("{name} · {field}")
    }
}

fn project_claude_native(
    v: &serde_json::Value,
    out: &mut StreamOutcome,
    channel: &tauri::ipc::Channel<serde_json::Value>,
) -> bool {
    use serde_json::json;
    let Some(parent) = v["parent_tool_use_id"].as_str().filter(|id| !id.is_empty()) else {
        return false;
    };
    let typ = v["type"].as_str().unwrap_or("");
    // 完整assistant/user帧是同块快照；部分帧不与其重复累加。
    if !matches!(typ, "assistant" | "user") {
        return true;
    }
    let agent = format!("claude-native:{}:{parent}", out.turn_id());
    let message = &v["message"];
    let raw = message["id"]
        .as_str()
        .or_else(|| v["uuid"].as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| native_digest(&message.to_string()));
    for (index, block) in message["content"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        let kind = match block["type"].as_str() {
            Some("text") => "text",
            Some("thinking") => "thinking",
            Some("tool_use") => "tool_use",
            Some("tool_result") => "tool_result",
            _ => continue,
        };
        let content = if kind == "text" {
            block["text"].as_str().unwrap_or("").to_owned()
        } else if kind == "thinking" {
            block["thinking"].as_str().unwrap_or("").to_owned()
        } else if kind == "tool_use" {
            agent_tool_brief(block["name"].as_str().unwrap_or(""), &block["input"])
        } else {
            extract_content_text(block.get("content"))
        };
        let key = format!("{agent}:{raw}:{index}");
        let card_key = format!("subagent-{agent}-1");
        let sequence = out
            .subagent_cards
            .get(&card_key)
            .and_then(|card| card["events"].as_array())
            .map_or(1, |events| events.len() + 1);
        let event = json!({"type":"subagent","id":agent,"turnId":out.turn_id(),"parentToolCallId":parent,"generation":1,
            "task":"","cli":"claude","actualCli":"claude","requestedCli":"claude","status":"running","kind":kind,
            "content":content,"messageId":key,"eventId":key,"sequence":sequence,"textMode":"snapshot",
            "toolCallId":block["id"].as_str().or_else(||block["tool_use_id"].as_str()),"toolName":block["name"],
            "toolInput":block["input"],"isError":block["is_error"],"at":now_ms()});
        let event = out.project_subagent(event);
        let _ = channel.send(event);
    }
    true
}

fn restore_native_agents(
    session: &str,
    resume: Option<&str>,
    out: &mut StreamOutcome,
) -> Result<(), String> {
    out.native_session = Some(session.to_owned());
    let Some(resume) = resume else {
        return Ok(());
    };
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("会话数据库未初始化")?;
    let binding = crate::commands::chat_binding::load_binding(conn, session)?;
    restore_native_agents_with_conn(
        conn,
        session,
        Some(resume),
        binding.thread_ref.as_deref(),
        out,
    )
}

/// 已通过续接准入的绑定再核验；隔离回归只传内存SQLite，不访问真实会话。
fn restore_native_agents_with_conn(
    conn: &rusqlite::Connection,
    session: &str,
    resume: Option<&str>,
    bound_ref: Option<&str>,
    out: &mut StreamOutcome,
) -> Result<(), String> {
    out.native_session = Some(session.to_owned());
    let Some(resume) = resume else {
        return Ok(());
    };
    if bound_ref != Some(resume) {
        return Err("原生续接绑定已变化，未恢复子线程".into());
    }
    let scope = native_digest(&format!("{session}\n{resume}"));
    out.native_scope = Some(scope.clone());
    let mut query = conn.prepare("SELECT metaJson FROM message WHERE sessionId=?1 AND role='system' AND json_extract(metaJson,'$.kind')='nativeSubagent' ORDER BY createdAt,rowid").map_err(|error|error.to_string())?;
    let rows = query
        .query_map([session], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    for row in rows {
        let row = row.map_err(|error| error.to_string())?;
        let Ok(meta) = serde_json::from_str::<serde_json::Value>(&row) else {
            continue;
        };
        if meta["nativeScope"] != scope {
            continue;
        }
        let Some(id) = meta["producerId"]
            .as_str()
            .filter(|id| id.starts_with("codex-native:"))
        else {
            continue;
        };
        let Some(generation) = meta["generation"]
            .as_u64()
            .filter(|generation| *generation > 0)
        else {
            continue;
        };
        let Some(turn) = meta["turnId"].as_str() else {
            continue;
        };
        let Some(call) = meta["parentToolCallId"].as_str() else {
            continue;
        };
        if out
            .codex_agents
            .get(id)
            .is_some_and(|agent| agent.generation > generation)
        {
            continue;
        }
        let status = match meta["status"].as_str() {
            Some("done") => "done",
            Some("failed") => "failed",
            Some("stopped") => "stopped",
            Some("running") => "running",
            _ => "pending",
        };
        out.subagent_cards
            .insert(format!("subagent-{id}-{generation}"), meta.clone());
        out.codex_agents.insert(
            id.to_owned(),
            CodexAgentProgress {
                spawn_id: call.into(),
                task: meta["fullTask"].as_str().unwrap_or("").into(),
                status,
                output: meta["output"].as_str().map(str::to_owned),
                generation,
                turn_id: turn.into(),
                origin_turn: meta["originTurnId"].as_str().unwrap_or(turn).into(),
                origin_call: meta["originToolCallId"].as_str().unwrap_or(call).into(),
            },
        );
    }
    Ok(())
}

fn native_digest(value: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

/// 解析单行 CLI 输出并推送事件（claude stream-json / codex exec --json / 通用回退）。
fn parse_cli_line(
    v: &serde_json::Value,
    cli_id: &str,
    out: &mut StreamOutcome,
    channel: &tauri::ipc::Channel<serde_json::Value>,
) {
    out.drain_subagents();
    if cli_id == "claude" && project_claude_native(v, out, channel) {
        return;
    }
    let send =
        |c: &tauri::ipc::Channel<serde_json::Value>, out: &StreamOutcome, ev: serde_json::Value| {
            let _ = c.send(out.decorate_event(ev));
        };
    let typ = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
    // CR-064/BUG-002：grok `--output-format streaming-json` 的帧把增量放在 `data`，
    // 形如 {"type":"text","data":"OK"} / {"type":"thought","data":"…"} /
    // {"type":"usage","usage":{…}} / {"type":"end","stopReason":"end_turn","sessionId":"…"}。
    // 与 claude 的 {type:…, message/event:…} 结构不同，必须单独分支，否则正文会静默丢失。
    if cli_id == "grok" {
        match typ {
            "text" => {
                if let Some(text) = v.get("data").and_then(|d| d.as_str()) {
                    if !text.is_empty() {
                        out.push_text(text);
                        send(
                            channel,
                            out,
                            serde_json::json!({ "type": "delta", "delta": text }),
                        );
                    }
                }
                return;
            }
            "thought" => {
                if let Some(text) = v.get("data").and_then(|d| d.as_str()) {
                    if !text.is_empty() {
                        out.push_thinking(text);
                        send(
                            channel,
                            out,
                            serde_json::json!({ "type": "thinking", "delta": text }),
                        );
                    }
                }
                return;
            }
            "usage" => {
                if let Some(u) = v.get("usage") {
                    let (i, o, c) = extract_usage(u);
                    out.usage = Some((i, o, c));
                    send(
                        channel,
                        out,
                        serde_json::json!({
                            "type": "usage", "inputTokens": i, "outputTokens": o, "cacheReadTokens": c
                        }),
                    );
                }
                return;
            }
            "end" => {
                out.protocol_completed = true;
                if let Some(message) = super::grok::stop_error(v) {
                    out.is_error = true;
                    out.terminal_error = Some(message.into());
                    out.terminal_error_detail = v["stopReason"].as_str().map(str::to_owned);
                }
                if let Some(sid) = v.get("sessionId").and_then(|s| s.as_str()) {
                    out.emitted_ref = Some(sid.to_string());
                }
                return;
            }
            "tool_call" => {
                if let (Some(id), Some(name)) = (v["id"].as_str(), v["name"].as_str()) {
                    let input = v
                        .get("rawInput")
                        .cloned()
                        .unwrap_or_else(|| serde_json::json!({}));
                    let input_json = input.to_string();
                    out.push_tool_use(id.into(), name.into(), input_json.clone());
                    send(
                        channel,
                        out,
                        serde_json::json!({"type":"toolUse","toolId":id,"name":name,"inputJson":input_json}),
                    );
                }
                return;
            }
            "tool_result" => {
                if let Some(id) = v["id"].as_str() {
                    let text = v["data"].as_str().unwrap_or_default();
                    let failed = v["isError"].as_bool().unwrap_or(false);
                    let code = v["exitCode"].as_i64();
                    out.push_tool_result(id.into(), text.into(), failed, code);
                    send(
                        channel,
                        out,
                        serde_json::json!({"type":"toolResult","toolId":id,"content":text,"isError":failed,"exitCode":code}),
                    );
                }
                return;
            }
            "error" => {
                let msg = v
                    .get("data")
                    .or_else(|| v.get("message"))
                    .and_then(|m| m.as_str())
                    .unwrap_or("未知错误");
                out.is_error = true;
                out.terminal_error = Some(cli_failure_message(msg));
                out.terminal_error_detail = Some(msg.to_string());
                return;
            }
            // available_commands 等元信息帧：不进正文。
            _ => return,
        }
    }
    match (cli_id, typ) {
        // ---------- claude stream-json ----------
        (_, "system") => {
            if let Some(sid) = v.get("session_id").and_then(|s| s.as_str()) {
                out.emitted_ref = Some(sid.to_string());
            }
        }
        (_, "stream_event") => {
            let ev = v.get("event").cloned().unwrap_or(serde_json::Value::Null);
            let et = ev.get("type").and_then(|t| t.as_str()).unwrap_or("");
            if v.get("parent_tool_use_id")
                .and_then(|id| id.as_str())
                .is_some_and(|id| !id.is_empty())
            {
                return;
            }
            if et == "message_start" {
                out.claude_streamed.clear();
                out.claude_tool = None;
            }
            if cli_id == "claude" {
                if let Some(event) = claude_generation_events(et, &ev, out) {
                    send(channel, out, event);
                }
            }
            let index = ev["index"].as_u64().unwrap_or(0);
            if et == "content_block_start" && ev["content_block"]["type"] == "tool_use" {
                let block = &ev["content_block"];
                if let (Some(id), Some(name)) = (block["id"].as_str(), block["name"].as_str()) {
                    out.claude_tool = Some(ClaudeToolBlock {
                        index,
                        id: id.into(),
                        name: name.into(),
                        input: block["input"].clone(),
                        partial_json: String::new(),
                    });
                }
            }
            if et == "content_block_stop"
                && out
                    .claude_tool
                    .as_ref()
                    .is_some_and(|tool| tool.index == index)
            {
                let tool = out.claude_tool.take().unwrap();
                let input = serde_json::from_str::<serde_json::Value>(&tool.partial_json)
                    .unwrap_or(tool.input)
                    .to_string();
                out.push_tool_use(tool.id.clone(), tool.name.clone(), input.clone());
                send(
                    channel,
                    out,
                    serde_json::json!({ "type": "toolUse", "toolId": tool.id, "name": tool.name, "inputJson": input }),
                );
                out.claude_streamed.insert(index);
            }
            if et == "content_block_delta" {
                let delta = &ev["delta"];
                let dt = delta.get("type").and_then(|t| t.as_str()).unwrap_or("");
                if dt == "text_delta" {
                    let text = delta.get("text").and_then(|t| t.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        out.claude_streamed.insert(index);
                    }
                    out.push_text(text);
                    send(
                        channel,
                        out,
                        serde_json::json!({ "type": "delta", "delta": text }),
                    );
                } else if dt == "thinking_delta" {
                    let text = delta.get("thinking").and_then(|t| t.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        out.claude_streamed.insert(index);
                    }
                    out.push_thinking(text);
                    send(
                        channel,
                        out,
                        serde_json::json!({ "type": "thinking", "delta": text }),
                    );
                } else if dt == "input_json_delta" {
                    if let Some(tool) = out.claude_tool.as_mut().filter(|tool| tool.index == index)
                    {
                        tool.partial_json
                            .push_str(delta["partial_json"].as_str().unwrap_or(""));
                    }
                }
            }
        }
        (_, "assistant") => {
            let msg = v.get("message").cloned().unwrap_or(serde_json::Value::Null);
            if let Some(sid) = v.get("session_id").and_then(|s| s.as_str()) {
                out.emitted_ref = Some(sid.to_string());
            }
            // CR-062：带 parent_tool_use_id 的消息属于子智能体；只上报只读事件，
            // 不并入主会话正文、工具步骤与用量，避免两套记录互相污染。
            if let Some(pid) = v.get("parent_tool_use_id").and_then(|s| s.as_str()) {
                if !pid.is_empty() {
                    let mut task = String::new();
                    if let Some(blocks) = msg.get("content").and_then(|c| c.as_array()) {
                        for b in blocks {
                            match b.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                                "text" => {
                                    let text = b.get("text").and_then(|t| t.as_str()).unwrap_or("");
                                    if text.trim().is_empty() {
                                        continue;
                                    }
                                    if task.is_empty() {
                                        task = agent_task_summary(text);
                                    }
                                    send(
                                        channel,
                                        out,
                                        serde_json::json!({
                                            "type": "subagent", "id": pid, "task": task, "status": "running",
                                            "cli": cli_id, "content": text, "kind": "text"
                                        }),
                                    );
                                }
                                "tool_use" => {
                                    let name = b.get("name").and_then(|t| t.as_str()).unwrap_or("");
                                    let input =
                                        b.get("input").cloned().unwrap_or(serde_json::json!({}));
                                    send(
                                        channel,
                                        out,
                                        serde_json::json!({
                                            "type": "subagent", "id": pid, "task": task, "status": "running",
                                            "cli": cli_id, "kind": "tool_use", "toolName": name,
                                            "content": agent_tool_brief(name, &input)
                                        }),
                                    );
                                }
                                _ => {}
                            }
                        }
                    }
                    return;
                }
            }
            if let Some(blocks) = msg.get("content").and_then(|c| c.as_array()) {
                for (index, b) in blocks.iter().enumerate() {
                    if out.claude_streamed.contains(&(index as u64)) {
                        continue;
                    }
                    let bt = b.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    match bt {
                        "text" => {
                            let text = b.get("text").and_then(|t| t.as_str()).unwrap_or("");
                            if !text.is_empty() {
                                out.push_text(text);
                                send(
                                    channel,
                                    out,
                                    serde_json::json!({ "type": "delta", "delta": text }),
                                );
                            }
                        }
                        "thinking" => {
                            if let Some(text) =
                                b["thinking"].as_str().filter(|text| !text.is_empty())
                            {
                                out.push_thinking(text);
                                send(
                                    channel,
                                    out,
                                    serde_json::json!({ "type": "thinking", "delta": text }),
                                );
                            }
                        }
                        "tool_use" => {
                            let tid = b
                                .get("id")
                                .and_then(|t| t.as_str())
                                .unwrap_or("")
                                .to_string();
                            let name = b
                                .get("name")
                                .and_then(|t| t.as_str())
                                .unwrap_or("")
                                .to_string();
                            let input = b.get("input").cloned().unwrap_or(serde_json::json!({}));
                            out.push_tool_use(tid.clone(), name.clone(), input.to_string());
                            send(
                                channel,
                                out,
                                serde_json::json!({ "type": "toolUse", "toolId": tid, "name": name, "inputJson": input.to_string() }),
                            );
                        }
                        _ => {}
                    }
                }
            }
            out.claude_streamed.clear();
            out.claude_tool = None;
            if let Some(u) = msg.get("usage") {
                out.usage = Some(extract_usage(u));
                if let Some((i, o, c)) = out.usage {
                    send(
                        channel,
                        out,
                        serde_json::json!({ "type": "usage", "inputTokens": i, "outputTokens": o, "cacheReadTokens": c }),
                    );
                }
            }
        }
        (_, "user") => {
            // CR-062：子代理的工具结果同样只作为只读事件上报。
            if let Some(pid) = v.get("parent_tool_use_id").and_then(|s| s.as_str()) {
                if !pid.is_empty() {
                    if let Some(blocks) = v.pointer("/message/content").and_then(|c| c.as_array()) {
                        for b in blocks {
                            if b.get("type").and_then(|t| t.as_str()) == Some("tool_result") {
                                let is_err =
                                    b.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false);
                                let content: String = extract_content_text(b.get("content"))
                                    .chars()
                                    .take(4000)
                                    .collect();
                                send(
                                    channel,
                                    out,
                                    serde_json::json!({
                                        "type": "subagent", "id": pid, "task": "", "status": "running",
                                        "cli": cli_id, "kind": "tool_result", "content": content, "isError": is_err
                                    }),
                                );
                            }
                        }
                    }
                    return;
                }
            }
            if let Some(blocks) = v.pointer("/message/content").and_then(|c| c.as_array()) {
                for b in blocks {
                    if b.get("type").and_then(|t| t.as_str()) == Some("tool_result") {
                        let tid = b
                            .get("tool_use_id")
                            .and_then(|t| t.as_str())
                            .unwrap_or("")
                            .to_string();
                        let is_err = b.get("is_error").and_then(|t| t.as_bool()).unwrap_or(false);
                        let content = match b.get("content") {
                            Some(serde_json::Value::String(text)) => text.clone(),
                            Some(content) => content.to_string(),
                            None => String::new(),
                        };
                        out.push_tool_result(tid.clone(), content.clone(), is_err, None);
                        send(
                            channel,
                            out,
                            serde_json::json!({ "type": "toolResult", "toolId": tid, "content": content, "isError": is_err }),
                        );
                    }
                }
            }
        }
        (_, "result") => {
            out.protocol_completed = true;
            if let Some(u) = v.get("usage") {
                out.usage = Some(extract_usage(u));
            }
            // CR-037：exit 0 不可信；result.is_error 才是 API 失败轮的判定依据。
            if v.get("is_error").and_then(|b| b.as_bool()).unwrap_or(false) {
                out.is_error = true;
                let raw = v["result"].as_str().unwrap_or("");
                out.terminal_error = Some(cli_failure_message(raw));
                out.terminal_error_detail = Some(raw.to_string());
            }
            if !out.is_error && out.assistant_text.is_empty() {
                if let Some(r) = v.get("result").and_then(|r| r.as_str()) {
                    out.push_text(r);
                    send(
                        channel,
                        out,
                        serde_json::json!({ "type": "delta", "delta": r }),
                    );
                }
            }
            if let Some(sid) = v.get("session_id").and_then(|s| s.as_str()) {
                out.emitted_ref = Some(sid.to_string());
            }
        }
        // ---------- codex exec --json ----------
        ("codex", "item.started" | "item.updated" | "item.completed") => {
            let Some(item) = v.get("item") else {
                return;
            };
            let it = item.get("type").and_then(|t| t.as_str()).unwrap_or("");
            match it {
                "agent_message" if typ == "item.completed" => {
                    let text = item.get("text").and_then(|t| t.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        out.push_text(text);
                        send(
                            channel,
                            out,
                            serde_json::json!({ "type": "delta", "delta": text }),
                        );
                    }
                }
                "reasoning" if typ == "item.completed" => {
                    let text = item
                        .get("text")
                        .or_else(|| item.pointer("/summary/0/text"))
                        .and_then(|t| t.as_str())
                        .unwrap_or("");
                    if !text.is_empty() {
                        out.push_thinking(text);
                        send(
                            channel,
                            out,
                            serde_json::json!({ "type": "thinking", "delta": text }),
                        );
                    }
                }
                "todo_list" => {
                    if let Some(items) = codex_plan_items(item) {
                        let duplicate = out
                            .segments
                            .iter()
                            .rev()
                            .find_map(|segment| match segment {
                                TurnSegment::PlanUpdate(previous) => Some(previous == &items),
                                _ => None,
                            })
                            .unwrap_or(false);
                        if !duplicate {
                            send(
                                channel,
                                out,
                                serde_json::json!({ "type": "planUpdate", "items": items }),
                            );
                            out.segments.push(TurnSegment::PlanUpdate(items));
                        }
                    }
                }
                "command_execution" => {
                    for event in codex_command_events(typ, item, out) {
                        send(channel, out, event);
                    }
                }
                "mcp_tool_call" => {
                    for event in codex_mcp_events(typ, item, out) {
                        send(channel, out, event);
                    }
                }
                "collab_tool_call" => {
                    for event in codex_collab_events(typ, item, out) {
                        send(channel, out, event);
                    }
                }
                _ => {}
            }
        }
        ("codex", "turn.failed") => {
            out.is_error = true;
            let message = v
                .pointer("/error/message")
                .and_then(|v| v.as_str())
                .unwrap_or("CLI 本次执行失败");
            out.terminal_error = Some(cli_failure_message(message));
            out.terminal_error_detail = Some(message.to_string());
        }
        (_, "turn.completed") | (_, "thread.completed") => {
            out.protocol_completed = true;
            if let Some(u) = v.get("usage") {
                out.usage = Some(extract_usage(u));
                if let Some((i, o, c)) = out.usage {
                    send(
                        channel,
                        out,
                        serde_json::json!({ "type": "usage", "inputTokens": i, "outputTokens": o, "cacheReadTokens": c }),
                    );
                }
            }
        }
        (_, "thread.started") => {
            if let Some(tid) = v.get("thread_id").and_then(|t| t.as_str()) {
                out.emitted_ref = Some(tid.to_string());
                if let Some(session) = &out.native_session {
                    out.native_scope = Some(native_digest(&format!("{session}\n{tid}")));
                }
            }
        }
        (_, "error") => {
            let msg = v
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("未知错误");
            // CR-102：内核自动重连通知（如 codex `Reconnecting… n/m (…)`）是进行中的重试，
            // 分流为 retrying 事件交给界面一行摘要呈现；终态错误仍走 error 卡。内核放弃时会
            // 另发终态 error，届时由既有链路终止本轮。
            if let Some((attempt, max, reason)) = split_reconnect(msg) {
                send(
                    channel,
                    out,
                    serde_json::json!({
                        "type": "retrying", "attempt": attempt, "maxAttempts": max,
                        "delayMs": serde_json::Value::Null, "reason": reason, "detail": msg
                    }),
                );
                return;
            }
            out.is_error = true;
            out.terminal_error = Some(cli_failure_message(msg));
            out.terminal_error_detail = Some(msg.to_string());
        }
        // ---------- 通用回退 ----------
        _ => {
            if let Some(text) = v
                .get("text")
                .or_else(|| v.get("content"))
                .and_then(|t| t.as_str())
            {
                if !text.is_empty() && typ != "user" {
                    out.push_text(text);
                    send(
                        channel,
                        out,
                        serde_json::json!({ "type": "delta", "delta": text }),
                    );
                }
            }
        }
    }
}

struct CodexAgentProgress {
    spawn_id: String,
    task: String,
    status: &'static str,
    output: Option<String>,
    generation: u64,
    turn_id: String,
    origin_turn: String,
    origin_call: String,
}

fn claude_generation_events(
    stage: &str,
    event: &serde_json::Value,
    out: &mut StreamOutcome,
) -> Option<serde_json::Value> {
    use serde_json::json;
    match stage {
        "message_start" => {
            let id = event
                .pointer("/message/id")
                .and_then(|v| v.as_str())
                .filter(|id| !id.is_empty())?;
            if out.claude_finished_generations.contains(id)
                || out
                    .claude_generation
                    .as_ref()
                    .is_some_and(|(current, _)| current == id)
            {
                return None;
            }
            out.claude_generation = Some((id.to_string(), std::time::Instant::now()));
            Some(json!({"type":"generationStep","id":id,"phase":"start"}))
        }
        "message_stop" => {
            let (id, started) = out.claude_generation.take()?;
            out.claude_finished_generations.insert(id.clone());
            let model_ms = started.elapsed().as_millis() as u64;
            let finished_at = now_ms();
            out.cli_closed_steps.push(stats::ModelTiming {
                started_at: finished_at.saturating_sub(model_ms as i64),
                finished_at,
                model_ms,
                ttft_ms: None,
                decode_ms: None,
                output_tokens: None,
            });
            Some(json!({"type":"generationStep","id":id,"phase":"end","modelMs":model_ms}))
        }
        _ => None,
    }
}

fn codex_collab_events(
    stage: &str,
    item: &serde_json::Value,
    out: &mut StreamOutcome,
) -> Vec<serde_json::Value> {
    use serde_json::json;
    let Some(raw_id) = item["id"].as_str().filter(|id| !id.is_empty()) else {
        return vec![];
    };
    let (action, name) = match item["tool"].as_str() {
        Some("spawn_agent") => ("spawn_agent", "codex_spawn_agent"),
        Some("wait") => ("wait", "codex_wait_agent"),
        Some("send_input") => ("send_input", "codex_send_input"),
        Some("close_agent") => ("close_agent", "codex_close_agent"),
        _ => return vec![],
    };
    // exec JSON 的 item_0 等标识会在下一个进程重用。先按工作台轮次限定身份。
    let turn_id = out.turn_id().to_owned();
    let id = format!("codex-collab:{turn_id}:{raw_id}");
    if out.tool_results.iter().any(|(tool, _, _)| tool == &id) {
        return vec![];
    }
    let task = item["prompt"].as_str().unwrap_or("");
    let receivers = item["receiver_thread_ids"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|id| id.as_str().filter(|id| !id.is_empty()))
        .collect::<Vec<_>>();
    let mut events = vec![];
    let receiver_keys = receivers
        .iter()
        .map(|receiver| {
            format!(
                "codex-native:{}",
                native_digest(&format!(
                    "{}\n{receiver}",
                    out.native_scope.as_deref().unwrap_or(out.turn_id())
                ))
            )
        })
        .collect::<Vec<_>>();
    if action == "wait" {
        for key in &receiver_keys {
            let generation = out
                .codex_agents
                .get(key)
                .map_or(0, |agent| agent.generation);
            out.codex_wait_generations
                .entry((id.clone(), key.clone()))
                .or_insert(generation);
        }
    }
    if !out.tool_uses.iter().any(|(tool, _, _)| tool == &id) {
        let input = json!({"source":"codex_collab","tool":action,"cli":"codex","task":task,"taskName":agent_task_summary(task),
            "receiverIds":receiver_keys}).to_string();
        out.push_tool_use(id.clone(), name.into(), input.clone());
        events.push(json!({"type":"toolUse","toolId":id,"name":name,"inputJson":input}));
    }
    if stage != "item.completed" {
        return events;
    }

    let status = item["status"].as_str().unwrap_or("unknown");
    let spawned = action == "spawn_agent" && status == "completed";
    let agent_id = receiver_keys
        .first()
        .filter(|key| spawned || out.codex_agents.contains_key(*key));
    let generation = agent_id.and_then(|key| {
        if spawned {
            Some(1)
        } else if action == "wait" {
            out.codex_wait_generations
                .get(&(id.clone(), key.clone()))
                .copied()
        } else {
            out.codex_agents.get(key).map(|agent| {
                agent.generation + u64::from(action == "send_input" && status == "completed")
            })
        }
    });
    let states = receivers
        .iter()
        .zip(&receiver_keys)
        .map(|(receiver, key)| (key.clone(), item["agents_states"][*receiver].clone()))
        .collect::<serde_json::Map<_, _>>();
    let content = json!({"source":"codex_collab","tool":action,"cli":"codex","status":status,
        "agentId":agent_id,"generation":generation,"receiverIds":receiver_keys,"agentsStates":states,
        "error":item.get("error")}).to_string();
    let failed = status == "failed";
    out.push_tool_result(id.clone(), content.clone(), failed, None);
    events.push(json!({"type":"toolResult","toolId":id,"content":content,"isError":failed}));
    if failed {
        return events;
    }

    for (receiver, agent_key) in receivers.into_iter().zip(receiver_keys) {
        if action == "wait"
            && out
                .codex_wait_generations
                .get(&(id.clone(), agent_key.clone()))
                .copied()
                != out
                    .codex_agents
                    .get(&agent_key)
                    .map(|agent| agent.generation)
        {
            continue;
        }
        let state = &item["agents_states"][receiver];
        let next = match state["status"].as_str() {
            Some("pending_init" | "running") => "running",
            Some("completed") => "done",
            Some("errored") => "failed",
            Some("interrupted" | "shutdown") => "stopped",
            _ if spawned && state.is_null() => "running",
            _ => "pending",
        };
        let output = state["message"].as_str().filter(|text| !text.is_empty());
        if spawned && !out.codex_agents.contains_key(&agent_key) {
            out.codex_agents.insert(
                agent_key.clone(),
                CodexAgentProgress {
                    spawn_id: id.clone(),
                    task: task.into(),
                    status: "pending",
                    output: None,
                    generation: 1,
                    turn_id: turn_id.clone(),
                    origin_turn: turn_id.clone(),
                    origin_call: id.clone(),
                },
            );
        }
        let Some(agent) = out.codex_agents.get_mut(&agent_key) else {
            continue;
        };
        // 关闭只处理已知状态。关闭已成功的代理时，保留它的成功及回报。
        if next == "pending" && agent.status != "pending" {
            continue;
        }
        if matches!(agent.status, "done" | "failed" | "stopped")
            && agent.status != next
            && action != "send_input"
        {
            continue;
        }
        if action == "send_input" {
            agent.generation += 1;
            agent.output = None;
            agent.spawn_id = id.clone();
            agent.turn_id = turn_id.clone();
            if !task.is_empty() {
                agent.task = task.into();
            }
        }
        agent.status = next;
        if let Some(output) = output {
            agent.output = Some(output.into());
        }
        let event = json!({"type":"subagent","id":agent_key,"cli":"codex","actualCli":"codex","requestedCli":"codex","status":next,
            "turnId":agent.turn_id,"generation":agent.generation,"originTurnId":agent.origin_turn,"originToolCallId":agent.origin_call,
            "task":agent.task,"taskName":agent_task_summary(&agent.task),"fullTask":agent.task,"parentToolCallId":agent.spawn_id,
            "eventId":format!("{id}:{agent_key}"),"output":agent.output});
        let event = out.project_subagent(event);
        let card_id = format!(
            "subagent-{}-{}",
            event["id"].as_str().unwrap(),
            event["generation"].as_u64().unwrap()
        );
        if let Some(scope) = &out.native_scope {
            out.subagent_cards.get_mut(&card_id).unwrap()["nativeScope"] = json!(scope);
        }
        events.push(event);
    }
    events
}

fn codex_mcp_events(
    stage: &str,
    item: &serde_json::Value,
    out: &mut StreamOutcome,
) -> Vec<serde_json::Value> {
    use serde_json::json;
    if item["server"] == "nestcraft_dispatch" && item["tool"] == "dispatch_cli" {
        // The host records the final receipt with the same ID as its live child events.
        return Vec::new();
    }
    let Some(id) = item["id"].as_str().filter(|id| !id.is_empty()) else {
        return vec![];
    };
    if out.tool_results.iter().any(|(tool, _, _)| tool == id) {
        return vec![];
    }
    let mut events = vec![];
    if !out.tool_uses.iter().any(|(tool, _, _)| tool == id) {
        let server = item["server"].as_str().unwrap_or("unknown");
        let tool = item["tool"].as_str().unwrap_or("unknown");
        let name = format!("mcp__{server}__{tool}");
        let input = item
            .get("arguments")
            .unwrap_or(&serde_json::Value::Null)
            .to_string();
        out.push_tool_use(id.into(), name.clone(), input.clone());
        events.push(json!({"type":"toolUse","toolId":id,"name":name,"inputJson":input}));
    }
    if stage == "item.completed" {
        let result = &item["result"];
        let error = &item["error"];
        let is_error = item["status"] == "failed"
            || result["isError"] == true
            || result["is_error"] == true
            || !error.is_null();
        let content = if !error.is_null() {
            error["message"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| error.to_string())
        } else if let Some(content) = result["content"].as_array() {
            let mut parts = content
                .iter()
                .map(|block| {
                    block["text"]
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| block.to_string())
                })
                .collect::<Vec<_>>();
            if let Some(structured) = result
                .get("structuredContent")
                .or_else(|| result.get("structured_content"))
                .filter(|v| !v.is_null())
            {
                parts.push(structured.to_string());
            }
            parts.join("\n")
        } else {
            result.to_string()
        };
        out.push_tool_result(id.into(), content.clone(), is_error, None);
        events.push(json!({"type":"toolResult","toolId":id,"content":content,"isError":is_error}));
    }
    events
}

fn codex_plan_items(item: &serde_json::Value) -> Option<Vec<serde_json::Value>> {
    let entries = item["items"].as_array()?;
    entries
        .iter()
        .map(|entry| {
            let text = entry["text"].as_str()?.trim();
            if text.is_empty() {
                return None;
            }
            let status = match entry["status"].as_str() {
                Some(status @ ("pending" | "in_progress" | "completed")) => status,
                Some(_) => return None,
                None if entry["completed"].as_bool()? => "completed",
                None => "pending",
            };
            Some(serde_json::json!({ "text": text, "status": status }))
        })
        .collect()
}

/// `aggregated_output` is cumulative. Updates replace the command snapshot in place.
fn codex_command_events(
    stage: &str,
    item: &serde_json::Value,
    out: &mut StreamOutcome,
) -> Vec<serde_json::Value> {
    use serde_json::json;
    let Some(id) = item["id"].as_str().filter(|id| !id.is_empty()) else {
        return vec![];
    };
    if out.tool_results.iter().any(|(tool_id, _, _)| tool_id == id) {
        return vec![];
    }
    let mut events = vec![];
    if !out.tool_uses.iter().any(|(tool_id, _, _)| tool_id == id) {
        let input = json!({"command": item["command"].as_str().unwrap_or("")}).to_string();
        out.push_tool_use(id.into(), "shell".into(), input.clone());
        events.push(json!({"type":"toolUse","toolId":id,"name":"shell","inputJson":input}));
    }
    if let Some(text) = item["aggregated_output"].as_str() {
        out.command_output.insert(id.into(), text.into());
    }
    if stage == "item.completed" {
        let content = out.command_output.remove(id).unwrap_or_default();
        let exit_code = item["exit_code"].as_i64();
        let is_error =
            exit_code.is_some_and(|code| code != 0) || item["status"].as_str() == Some("failed");
        out.push_tool_result(id.into(), content.clone(), is_error, exit_code);
        events.push(json!({"type":"toolResult","toolId":id,"content":content,"isError":is_error,"exitCode":exit_code}));
    } else if let Some(content) = out
        .command_output
        .get(id)
        .filter(|text| !text.is_empty() || stage == "item.updated")
    {
        events.push(json!({"type":"toolUpdate","toolId":id,"content":content}));
    }
    events
}

fn extract_usage(u: &serde_json::Value) -> (i64, i64, i64) {
    let input = u
        .get("input_tokens")
        .or_else(|| u.get("inputTokens"))
        .and_then(|x| x.as_i64())
        .unwrap_or(0);
    let output = u
        .get("output_tokens")
        .or_else(|| u.get("outputTokens"))
        .and_then(|x| x.as_i64())
        .unwrap_or(0);
    let cache = u
        .get("cache_read_input_tokens")
        .or_else(|| u.get("cached_input_tokens"))
        .and_then(|x| x.as_i64())
        .unwrap_or(0);
    (input, output, cache)
}

fn extract_content_text(c: Option<&serde_json::Value>) -> String {
    match c {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(arr)) => arr
            .iter()
            .filter_map(|b| {
                b.get("text")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| b.as_str().map(|s| s.to_string()))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

/// 更新会话未读列（可独立测试的纯 SQL 部分）。
fn apply_session_unread(
    conn: &rusqlite::Connection,
    session_id: &str,
    unread: &str,
) -> Result<(), rusqlite::Error> {
    conn.execute(
        "UPDATE session SET unread=?2 WHERE id=?1",
        rusqlite::params![session_id, unread],
    )?;
    Ok(())
}

/// 写入会话未读标记（success/failed）。独立短事务；调用方在主事务提交后调用，避免事务嵌套。
/// 失败静默（未读只是提示，不应影响轮次结算与消息落库）。
fn set_session_unread(session_id: &str, unread: &str) {
    if let Ok(guard) = db::conn() {
        if let Some(conn) = guard.as_ref() {
            let _ = apply_session_unread(conn, session_id, unread);
        }
    }
}

/// 消息落库（无事务）：由 persist_assistant_with_conn 或结算事务复用，禁止嵌套开事务。
pub(crate) fn insert_assistant_messages(
    conn: &rusqlite::Connection,
    session_id: &str,
    out: &StreamOutcome,
) -> Result<(), rusqlite::Error> {
    if let Some(marker) = out
        .session_stats
        .as_ref()
        .filter(|marker| marker.source == "cli")
    {
        stats::save_turn(conn, marker, marker.complete).map_err(|e| {
            eprintln!("[chat] CLI 步骤统计无法保存：{e}");
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(e)))
        })?;
    }
    if let Some((user_id, turn_id, elapsed_ms)) = &out.work_timing {
        work_timing::persist_duration(conn, session_id, user_id, turn_id, *elapsed_ms)?;
    }
    let now = out
        .persistence_key
        .as_ref()
        .map(|(_, at)| *at)
        .unwrap_or_else(now_ms);
    if !out.segments.is_empty() {
        let last_text = out
            .segments
            .iter()
            .rposition(|s| matches!(s, TurnSegment::Text(_)))
            .or_else(|| {
                out.segments
                    .iter()
                    .rposition(|s| matches!(s, TurnSegment::Thinking(_)))
            });
        let mut first_thinking = true;
        for (index, segment) in out.segments.iter().enumerate() {
            let (role, content, meta) = match segment {
                TurnSegment::Text(text)
                | TurnSegment::Thinking(text)
                | TurnSegment::HostSummary(text) => {
                    let thinking = matches!(segment, TurnSegment::Thinking(_));
                    let mut meta = serde_json::json!({});
                    if matches!(segment, TurnSegment::HostSummary(_)) {
                        meta["kind"] = serde_json::json!("subagentSummary");
                        meta["source"] = serde_json::json!("host");
                    }
                    if thinking {
                        meta["thinking"] = serde_json::json!(text);
                        if first_thinking && out.thinking_ms > 0 {
                            meta["thinkingMs"] = serde_json::json!(out.thinking_ms);
                        }
                        first_thinking = false;
                    }
                    if Some(index) == last_text {
                        if let Some((i, o, c)) = out.usage {
                            meta["usage"] = serde_json::json!({"inputTokens":i,"outputTokens":o,"cacheReadTokens":c});
                        }
                    }
                    ("assistant", if thinking { "" } else { text.as_str() }, meta)
                }
                TurnSegment::ToolUse(index) => {
                    let (id, name, input) = &out.tool_uses[*index];
                    (
                        "tool_use",
                        name.as_str(),
                        serde_json::json!({"toolId":id,"input":input,"toolOutput":out.command_output.get(id)}),
                    )
                }
                TurnSegment::ToolResult(index, exit_code) => {
                    let (id, content, is_error) = &out.tool_results[*index];
                    (
                        "tool_result",
                        content.as_str(),
                        serde_json::json!({"toolId":id,"isError":is_error,"exitCode":exit_code}),
                    )
                }
                TurnSegment::PlanUpdate(items) => (
                    "system",
                    "",
                    serde_json::json!({ "kind": "planUpdate", "items": items }),
                ),
                TurnSegment::Subagent(id) => (
                    "system",
                    "",
                    out.subagent_cards.get(id).cloned().unwrap_or_default(),
                ),
            };
            let mut meta = meta;
            // 新CLI合同才写显式final；平台default路径继续保留旧历史兼容语义。
            if out.persistence_key.is_some() {
                if !matches!(segment, TurnSegment::Subagent(_)) {
                    meta["messageSequence"] = serde_json::json!(index);
                }
                meta["isFinal"] =
                    serde_json::json!(out.final_message.is_some_and(|(at, _)| at == index));
                if let Some((_, source)) = out.final_message.filter(|(at, _)| *at == index) {
                    meta["finalSource"] = serde_json::json!(source);
                }
            }
            let id = if let Some((turn, _)) = &out.persistence_key {
                if !matches!(segment, TurnSegment::Subagent(_)) {
                    meta["turnId"] = serde_json::json!(turn);
                }
                match segment {
                    TurnSegment::Subagent(id) => id.clone(),
                    _ => format!("msg-{turn}-{index}"),
                }
            } else {
                new_id("msg")
            };
            let sql = if out.persistence_key.is_some() {
                "INSERT INTO message (id,sessionId,role,content,metaJson,createdAt) VALUES (?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(id) DO UPDATE SET content=excluded.content,metaJson=excluded.metaJson
                 WHERE message.sessionId=excluded.sessionId AND message.role=excluded.role"
            } else {
                "INSERT INTO message (id,sessionId,role,content,metaJson,createdAt) VALUES (?1,?2,?3,?4,?5,?6)"
            };
            conn.execute(
                sql,
                rusqlite::params![id, session_id, role, content, meta.to_string(), now],
            )?;
        }
        conn.execute(
            "UPDATE session SET updatedAt=?2 WHERE id=?1",
            rusqlite::params![session_id, now_ms()],
        )?;
        return Ok(());
    }
    if !out.assistant_text.trim().is_empty() || !out.thinking_text.trim().is_empty() {
        let mut meta = serde_json::json!({
            "thinking": out.thinking_text,
            "usage": out.usage.map(|(i,o,c)| serde_json::json!({"inputTokens":i,"outputTokens":o,"cacheReadTokens":c})),
        });
        // CR-056：思考阶段耗时只在真的记录到思考内容时写入，避免给出 0 秒的假时长。
        if out.thinking_ms > 0 && !out.thinking_text.trim().is_empty() {
            meta["thinkingMs"] = serde_json::json!(out.thinking_ms);
        }
        conn.execute(
            "INSERT INTO message (id,sessionId,role,content,metaJson,createdAt) VALUES (?1,?2,'assistant',?3,?4,?5)",
            rusqlite::params![new_id("msg"), session_id, out.assistant_text, meta.to_string(), now],
        )?;
    }
    for (tid, name, input) in &out.tool_uses {
        conn.execute(
            "INSERT INTO message (id,sessionId,role,content,metaJson,createdAt) VALUES (?1,?2,'tool_use',?3,?4,?5)",
            rusqlite::params![new_id("msg"),session_id,name,serde_json::json!({"toolId":tid,"input":input}).to_string(),now],
        )?;
    }
    for (tid, content, is_error) in &out.tool_results {
        conn.execute(
            "INSERT INTO message (id,sessionId,role,content,metaJson,createdAt) VALUES (?1,?2,'tool_result',?3,?4,?5)",
            rusqlite::params![new_id("msg"),session_id,content,serde_json::json!({"toolId":tid,"isError":is_error}).to_string(),now],
        )?;
    }
    conn.execute(
        "UPDATE session SET updatedAt=?2 WHERE id=?1",
        rusqlite::params![session_id, now],
    )?;
    Ok(())
}

/// 独立事务版消息落库（现仅测试与回退路径使用；流式结算走 insert_assistant_messages）。
#[cfg_attr(not(test), allow(dead_code))]
fn persist_assistant_with_conn(
    conn: &rusqlite::Connection,
    session_id: &str,
    out: &StreamOutcome,
) -> Result<(), String> {
    let transaction = conn.unchecked_transaction().map_err(|e| {
        eprintln!("[chat] 回复保存失败（开事务）：{e}");
        format!("回复保存失败，流式内容保留但未持久化（{e}）")
    })?;
    insert_assistant_messages(&transaction, session_id, out).map_err(|e| {
        eprintln!("[chat] 回复保存失败：{e}");
        format!("回复保存失败，流式内容保留但未持久化（{e}）")
    })?;
    transaction.commit().map_err(|e| {
        eprintln!("[chat] 回复保存失败（提交）：{e}");
        format!("回复保存失败，流式内容保留但未持久化（{e}）")
    })
}

// ---------- 待发恢复 / 配额 / 运行时退出横幅（只读） ----------

/// 配额视图：后端目前没有真实的会话配额数据源，字段为空时前端不显示。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatQuotaView {
    pub used: Option<i64>,
    pub limit: Option<i64>,
    pub label: String,
    pub detail: Option<String>,
}

/// 待发命令视图：当前待发队列完全在渲染进程内存中，后端没有持久化来源，正常为空。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatPendingCommandView {
    pub id: String,
    pub text: String,
    pub created_at: i64,
    pub source: String,
}

/// 运行时退出视图：只有在能确证 CLI 进程异常退出时才会填充；此处不伪造。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRuntimeExitView {
    pub reason: String,
    pub detail: String,
    pub at: i64,
}

/// 会话运行态横幅数据（只读）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatActionStatus {
    pub session_id: String,
    pub updated_at: i64,
    pub running: bool,
    pub quota: Option<ChatQuotaView>,
    pub runtime_exit: Option<ChatRuntimeExitView>,
    pub pending_commands: Vec<ChatPendingCommandView>,
}

/// 只读查询会话运行态横幅数据：参数校验 + 中文错误，不返回敏感信息。
///
/// - `running`：本进程内该会话是否有进行中的回合（真实内存状态）。
/// - `quota`：后端暂无真实配额数据源，返回 `None`，前端据此不渲染，不显示占位数字。
/// - `runtimeExit`：后端未持久化 CLI 进程退出事件，无法确证时返回 `None`，不生成假横幅。
/// - `pendingCommands`：待发队列目前仅存在于前端内存，后端无持久化来源，返回空数组。
#[tauri::command]
pub fn chat_action_status(session_id: String) -> Result<ChatActionStatus, String> {
    let sid = session_id.trim().to_string();
    if sid.is_empty() {
        return Err("缺少会话 ID，无法查询运行状态".into());
    }
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("数据库未初始化")?;
    require_user_session(conn, &sid)?;
    let running = RUNNING
        .lock()
        .map_err(|_| "会话运行状态不可用".to_string())?
        .contains_key(&sid);
    Ok(ChatActionStatus {
        session_id: sid,
        updated_at: now_ms(),
        running,
        quota: None,
        runtime_exit: None,
        pending_commands: Vec::new(),
    })
}

#[cfg(test)]
#[path = "chat_cr124_tests.rs"]
mod cr124_tests;
#[cfg(test)]
#[path = "chat_cr130_tests.rs"]
mod cr130_tests;

#[cfg(test)]
#[path = "chat_cr141_dispatch_tests.rs"]
mod cr141_dispatch_tests;

#[cfg(test)]
#[path = "chat_bug041_tests.rs"]
mod bug041_tests;

#[cfg(test)]
#[path = "chat_cr196_tests.rs"]
mod cr196_tests;

#[cfg(test)]
#[path = "chat_cr200_tests.rs"]
mod cr200_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_retry_uses_shared_policy_only_before_any_progress() {
        let mut fail = StreamFailure::new("HTTP 429 rate limit", false);
        assert_eq!(retry_reason(&fail), Some("供应商限流 429"));

        fail.partial.push_text("partial answer");
        assert_eq!(retry_reason(&fail), None);

        let permanent = StreamFailure::new("HTTP 429 exceeded your current quota", false);
        assert_eq!(retry_reason(&permanent), None);
    }

    #[tokio::test]
    async fn model_retry_wait_returns_immediately_when_cancelled() {
        let (cancel, mut abort) = watch::channel(false);
        let waiting = tokio::spawn(async move {
            wait_retry_or_cancel(std::time::Duration::from_secs(30), &mut abort).await
        });
        tokio::task::yield_now().await;
        cancel.send(true).unwrap();
        assert!(
            !tokio::time::timeout(std::time::Duration::from_secs(1), waiting)
                .await
                .unwrap()
                .unwrap()
        );
    }

    #[test]
    fn bug033_error_event_carries_turn_identity_and_persistence() {
        let event = error_payload("turn-fixture", "模型服务拒绝了本次请求", true);
        assert_eq!(event["type"], "error");
        assert_eq!(event["turnId"], "turn-fixture");
        assert_eq!(event["message"], "模型服务拒绝了本次请求");
        assert_eq!(event["persisted"], true);
        assert!(event.get("detail").is_none());
    }

    #[test]
    fn cr127_error_detail_is_optional_and_sanitized() {
        let detail = sanitize_error_detail(
            "HTTP 403 permission_error\nAuthorization: Bearer sk-live-secret123456\n\
             api_key=\"sk-abc123456789\"\nrequest id: req_fixture_7f3a\n\
             url: https://user:pass@example.test/v1/chat/completions?api_key=sk-query123456",
        )
        .unwrap();
        assert!(detail.contains("HTTP 403"));
        assert!(detail.contains("req_fixture_7f3a"));
        assert!(detail.contains("[已隐藏]"));
        assert!(!detail.contains("live-secret"));
        assert!(!detail.contains("abc123456789"));
        assert!(!detail.contains("sk-query123456"));
        assert!(!detail.contains("user:pass"));

        let event = error_payload_with_detail("turn-fixture", "请求失败", true, Some(&detail));
        assert_eq!(event["detail"], detail);
        assert!(sanitize_error_detail("  \n ").is_none());
    }

    #[test]
    fn cr127_cli_failure_copy_does_not_point_to_removed_retry_button() {
        assert_eq!(
            cli_failure_message("invalid_request"),
            "模型服务拒绝了本次请求，请检查模型配置后重新发送。"
        );
        assert_eq!(
            cli_failure_message("429 rate limit"),
            "模型服务暂时限流，请稍后重新发送。"
        );
    }

    // CR-102：内核重连通知识别与摘要。
    #[test]
    fn split_reconnect_extracts_attempt_max_and_reason() {
        let (a, m, r) = split_reconnect("Reconnecting... 1/5 (unexpected status 502 Bad Gateway: Upstream service temporarily unavailable, url: https://api.primerelay.online/v1/responses, request id: 28411477-1c9d-42cd-8d6f-86d449084565)").unwrap();
        assert_eq!((a, m), (1, 5));
        assert_eq!(r, "上游暂时不可用（502）");

        let (a, m, r) =
            split_reconnect("reconnecting… 2/5 (error sending request: request timed out)")
                .unwrap();
        assert_eq!((a, m), (2, 5));
        assert_eq!(r, "请求超时");

        let (a, m, r) =
            split_reconnect("Reconnecting 3/5 (connection closed before message completed)")
                .unwrap();
        assert_eq!((a, m), (3, 5));
        assert_eq!(r, "连接中断");

        // 非重连错误不命中；畸形计数不命中。
        assert!(split_reconnect("invalid request: API 调用参数有误").is_none());
        assert!(split_reconnect("Reconnecting... x/5 (bad)").is_none());
        assert!(split_reconnect("Reconnecting... 9/5 (bad)").is_none());
    }

    #[test]
    fn reply_persistence_is_atomic_and_reports_failure() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,updatedAt INTEGER); INSERT INTO session VALUES('s',1); CREATE TABLE message(id TEXT,sessionId TEXT,role TEXT,content TEXT,metaJson TEXT,createdAt INTEGER); CREATE TRIGGER reject_tool BEFORE INSERT ON message WHEN NEW.role='tool_result' BEGIN SELECT RAISE(ABORT,'test failure'); END;").unwrap();
        let mut out = StreamOutcome::default();
        out.assistant_text = "reply".into();
        out.tool_results.push(("t".into(), "result".into(), false));
        assert!(persist_assistant_with_conn(&conn, "s", &out).is_err());
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM message", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("SELECT updatedAt FROM session WHERE id='s'", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            1
        );
        conn.execute_batch("DROP TRIGGER reject_tool;").unwrap();
        persist_assistant_with_conn(&conn, "s", &out).unwrap();
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM message", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            2
        );
    }

    fn cr076_history(out: &StreamOutcome) -> Vec<(String, String, serde_json::Value)> {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY,updatedAt INTEGER);
            INSERT INTO session VALUES('s',1);
            CREATE TABLE message(id TEXT,sessionId TEXT,role TEXT,content TEXT,metaJson TEXT,createdAt INTEGER);").unwrap();
        persist_assistant_with_conn(&conn, "s", out).unwrap();
        let mut stmt = conn
            .prepare("SELECT role, content, metaJson FROM message ORDER BY createdAt, rowid")
            .unwrap();
        stmt.query_map([], |row| {
            let meta: String = row.get(2)?;
            Ok((
                row.get(0)?,
                row.get(1)?,
                serde_json::from_str(&meta).unwrap(),
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    }

    #[test]
    fn cr076_codex_command_and_plan_history_preserve_order() {
        use serde_json::json;
        let mut out = StreamOutcome::default();
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        let frames = [
            json!({"type":"item.started","item":{"type":"command_execution","id":"command-1","command":"echo example","aggregated_output":""}}),
            json!({"type":"item.updated","item":{"type":"command_execution","id":"command-1","aggregated_output":"first"}}),
            json!({"type":"item.completed","item":{"type":"agent_message","text":"interleaved"}}),
            json!({"type":"item.updated","item":{"type":"todo_list","items":[{"text":"inspect","completed":false},{"text":"check","status":"in_progress"}]}}),
            json!({"type":"item.updated","item":{"type":"command_execution","id":"command-1","aggregated_output":"first\nsecond"}}),
            json!({"type":"item.completed","item":{"type":"command_execution","id":"command-1","exit_code":3,"status":"failed"}}),
            json!({"type":"item.completed","item":{"type":"command_execution","id":"command-1","exit_code":3}}),
            json!({"type":"item.updated","item":{"type":"todo_list","items":[{"text":"check","status":"completed"}]}}),
            json!({"type":"item.completed","item":{"type":"todo_list","items":[]}}),
            json!({"type":"item.started","item":{"type":"command_execution","id":"command-2","command":"echo partial","aggregated_output":"partial"}}),
        ];
        for frame in frames {
            parse_cli_line(&frame, "codex", &mut out, &channel);
        }
        out.aborted = true;
        let rows = cr076_history(&out);
        assert_eq!(
            rows.iter().map(|row| row.0.as_str()).collect::<Vec<_>>(),
            [
                "tool_use",
                "assistant",
                "system",
                "tool_result",
                "system",
                "system",
                "tool_use"
            ]
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(rows[0].2["input"].as_str().unwrap())
                .unwrap()["command"],
            "echo example"
        );
        assert_eq!(rows[2].2["items"][0]["status"], "pending");
        assert_eq!(rows[2].2["items"][1]["status"], "in_progress");
        assert_eq!(rows[3].1, "first\nsecond");
        assert_eq!(rows[3].2["exitCode"], 3);
        assert_eq!(rows[3].2["isError"], true);
        assert_eq!(
            rows[4].2["items"],
            json!([{"text":"check","status":"completed"}])
        );
        assert_eq!(rows[5].2["items"], json!([]));
        assert_eq!(rows[6].2["toolOutput"], "partial");
    }

    #[test]
    fn cr076_apply_session_unread_sets_and_clears() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE session(id TEXT PRIMARY KEY, unread TEXT); INSERT INTO session(id,unread) VALUES('s1',NULL);").unwrap();
        apply_session_unread(&c, "s1", "success").unwrap();
        let v: Option<String> = c
            .query_row("SELECT unread FROM session WHERE id='s1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v.as_deref(), Some("success"));
        apply_session_unread(&c, "s1", "failed").unwrap();
        let v2: Option<String> = c
            .query_row("SELECT unread FROM session WHERE id='s1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v2.as_deref(), Some("failed"));
        apply_session_unread(&c, "s1", "").unwrap();
        let v3: Option<String> = c
            .query_row("SELECT unread FROM session WHERE id='s1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v3.as_deref(), Some(""));
        // 不存在的会话：UPDATE 影响 0 行不报错（幂等安全）
        apply_session_unread(&c, "missing", "success").unwrap();
    }

    #[test]
    fn cr076_claude_streaming_and_history_preserve_tool_chronology() {
        use serde_json::json;
        let mut out = StreamOutcome::default();
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        let frames = [
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"same"}}}),
            json!({"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tool-1","name":"Read","input":{}}}}),
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"path\":"}}}),
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\"demo.txt\"}"}}}),
            json!({"type":"stream_event","event":{"type":"content_block_stop","index":1}}),
            json!({"type":"stream_event","event":{"type":"content_block_delta","index":2,"delta":{"type":"thinking_delta","thinking":"check"}}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"same"},{"type":"tool_use","id":"tool-1","name":"Read","input":{"path":"demo.txt"}},{"type":"thinking","thinking":"check"}]}}),
            json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tool-1","content":[{"type":"text","text":"example"}]}]}}),
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"same"}]}}),
        ];
        for frame in frames {
            parse_cli_line(&frame, "claude", &mut out, &channel);
        }
        let rows = cr076_history(&out);
        assert_eq!(
            rows.iter().map(|row| row.0.as_str()).collect::<Vec<_>>(),
            [
                "assistant",
                "tool_use",
                "assistant",
                "tool_result",
                "assistant"
            ]
        );
        assert_eq!(rows[0].1, "same");
        assert_eq!(rows[1].2["input"], "{\"path\":\"demo.txt\"}");
        assert_eq!(rows[2].2["thinking"], "check");
        assert_eq!(rows[3].1, "[{\"text\":\"example\",\"type\":\"text\"}]");
        assert_eq!(rows[4].1, "same");
    }

    #[test]
    fn cr076_real_claude_local_process_sample() {
        use serde_json::json;
        // Real installed Claude 2.1.331 process, synthetic loopback API, actual Read only.
        // Sanitization preserves both complete assistant frames BEFORE their block stops.
        // This sample cannot establish TaskCreate/TaskUpdate/TodoWrite or UI acceptance.
        let frames: Vec<serde_json::Value> =
            include_str!("../../tests/fixtures/cr076-claude-2.1.331-local.jsonl")
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
        assert_eq!(
            frames[0]["provenance"]["kind"],
            "sanitized_local_api_fixture"
        );
        assert_eq!(frames[0]["provenance"]["cli_version"], "2.1.331");
        assert_eq!(
            frames[1..]
                .iter()
                .map(|frame| {
                    if frame["type"] == "stream_event" {
                        frame["event"]["type"].as_str().unwrap()
                    } else {
                        frame["type"].as_str().unwrap()
                    }
                })
                .collect::<Vec<_>>(),
            [
                "message_start",
                "content_block_start",
                "content_block_delta",
                "assistant",
                "content_block_stop",
                "message_delta",
                "message_stop",
                "user",
                "message_start",
                "content_block_start",
                "content_block_delta",
                "assistant",
                "content_block_stop",
                "message_delta",
                "message_stop",
                "result",
            ]
        );
        assert_eq!(frames[2]["event"]["content_block"]["type"], "tool_use");
        assert_eq!(frames[3]["event"]["delta"]["type"], "input_json_delta");
        assert_eq!(frames[4]["message"]["content"][0]["type"], "tool_use");
        assert_eq!(frames[8]["message"]["content"][0]["type"], "tool_result");
        assert_eq!(frames[11]["event"]["delta"]["type"], "text_delta");
        assert_eq!(frames[12]["message"]["content"][0]["type"], "text");

        let mut out = StreamOutcome::default();
        let channel = tauri::ipc::Channel::new(|_| Ok(()));
        for frame in &frames {
            parse_cli_line(frame, "claude", &mut out, &channel);
        }
        assert_eq!(out.tool_uses.len(), 1);
        assert_eq!(out.tool_results.len(), 1);
        assert_eq!(out.assistant_text, "LOCAL_CLAUDE_FIXTURE_OK");
        assert!(out.thinking_text.is_empty());
        assert!(!out.is_error && !out.aborted);
        assert!(!out
            .segments
            .iter()
            .any(|segment| matches!(segment, TurnSegment::PlanUpdate(_))));

        // The existing helper invokes production persistence against SQLite :memory:.
        let rows = cr076_history(&out);
        assert_eq!(
            rows.iter().map(|row| row.0.as_str()).collect::<Vec<_>>(),
            ["tool_use", "tool_result", "assistant"]
        );
        assert_eq!(rows[0].1, "Read");
        assert_eq!(rows[0].2["toolId"], "fixture-read");
        let input: serde_json::Value =
            serde_json::from_str(rows[0].2["input"].as_str().unwrap()).unwrap();
        assert_eq!(input, json!({"file_path":"D:/demo/cr076/input.txt"}));
        assert_eq!(
            input["file_path"].as_str().unwrap().replace('\\', "/"),
            "D:/demo/cr076/input.txt"
        );
        assert_eq!(rows[1].2["toolId"], "fixture-read");
        assert_eq!(rows[1].1, "1\tLOCAL_READ_FIXTURE_ONLY\n2\t");
        assert_eq!(rows[1].2["isError"], false);
        assert_eq!(
            rows.iter()
                .filter(|row| row.0 == "tool_use" && row.2["toolId"] == "fixture-read")
                .count(),
            1
        );
        assert_eq!(
            rows.iter()
                .filter(|row| row.0 == "tool_result" && row.2["toolId"] == "fixture-read")
                .count(),
            1
        );
        assert_eq!(rows[2].1, "LOCAL_CLAUDE_FIXTURE_OK");
        assert_eq!(
            rows.iter()
                .filter(|row| row.0 == "assistant" && row.1 == "LOCAL_CLAUDE_FIXTURE_OK")
                .count(),
            1
        );
        assert!(rows.iter().all(|row| row.2["kind"] != "planUpdate"));
    }

    #[test]
    fn cr076_image_bytes_are_kept_until_the_turn_releases_them() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let encoded = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPrsAAAAASUVORK5CYII=";
        let bytes = STANDARD.decode(encoded).unwrap();
        let attachment = crate::models::AttachmentMeta {
            name: "fixture image.png".into(),
            mime: Some("image/png".into()),
            byte_size: Some(bytes.len() as i64),
            image_base64: Some(encoded.into()),
        };
        for unsupported in ["claude", "grok"] {
            assert!(CliImages::prepare(unsupported, std::slice::from_ref(&attachment)).is_err());
        }
        let images = CliImages::prepare("codex", &[attachment.clone(), attachment]).unwrap();
        let directory = images.directory.clone().unwrap();
        let paths = images.paths.clone();
        assert_eq!(paths.len(), 2);
        for (index, path) in paths.iter().enumerate() {
            assert_eq!(path, &directory.join(format!("{index}.png")));
            assert_eq!(std::fs::read(path).unwrap(), bytes);
        }
        drop(images);
        assert!(!directory.exists());
    }

    fn entry(id: &str) -> RunningEntry {
        let (abort, _) = watch::channel(false);
        RunningEntry {
            turn_id: id.into(),
            approval_turn_id: None,
            abort,
        }
    }

    /// CR-047：执行会话只接受本项目、父项为Epic的Feature；普通会话不绑定。
    fn feature_fixture() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE requirement_index(projectId TEXT, entityId TEXT, type TEXT, parentId TEXT, title TEXT, contentHash TEXT);
             INSERT INTO requirement_index VALUES
               ('p1','EPIC-01','epic',NULL,'史诗','h-e'),
               ('p1','FEAT-011','feature','EPIC-01','预约主流程','h-f'),
               ('p1','STORY-0101','story','FEAT-011','故事','h-s'),
               ('p1','FEAT-ORPHAN','feature',NULL,'孤立特性','h-o')
             ;",
        ).unwrap();
        conn
    }

    #[test]
    fn execution_feature_accepts_only_project_feature_with_epic_parent() {
        let conn = feature_fixture();
        assert!(resolve_execution_feature(&conn, None, None)
            .unwrap()
            .feature_id
            .is_none());
        let ok = resolve_execution_feature(&conn, Some("p1"), Some("FEAT-011")).unwrap();
        assert_eq!(ok.feature_id.as_deref(), Some("FEAT-011"));
        assert_eq!(ok.feature_title.as_deref(), Some("预约主流程"));
        assert_eq!(ok.feature_source_hash.as_deref(), Some("h-f"));
    }

    #[test]
    fn execution_feature_rejects_non_feature_missing_project_and_broken_parent() {
        let conn = feature_fixture();
        assert!(
            resolve_execution_feature(&conn, Some("p1"), Some("STORY-0101"))
                .unwrap_err()
                .contains("不是特性")
        );
        assert!(
            resolve_execution_feature(&conn, Some("p1"), Some("EPIC-01"))
                .unwrap_err()
                .contains("不是特性")
        );
        assert!(resolve_execution_feature(&conn, None, Some("FEAT-011"))
            .unwrap_err()
            .contains("必须指定所属项目"));
        assert!(
            resolve_execution_feature(&conn, Some("p2"), Some("FEAT-011"))
                .unwrap_err()
                .contains("不属于该项目")
        );
        assert!(
            resolve_execution_feature(&conn, Some("p1"), Some("FEAT-ORPHAN"))
                .unwrap_err()
                .contains("缺少所属Epic")
        );
    }

    #[test]
    fn busy_registry_rejects_duplicate_send_and_stale_cleanup() {
        let mut running = BTreeMap::new();
        insert_turn(&mut running, "sid", entry("old")).unwrap();
        assert!(insert_turn(&mut running, "sid", entry("second")).is_err());
        assert_eq!(running["sid"].turn_id, "old");
        release_turn(&mut running, "sid", "old");
        insert_turn(&mut running, "sid", entry("new")).unwrap();
        release_turn(&mut running, "sid", "old");
        assert_eq!(running["sid"].turn_id, "new");
    }

    #[test]
    fn failed_launch_scope_releases_only_its_own_turn() {
        let sid = new_id("unit-session");
        RUNNING.lock().unwrap().insert(sid.clone(), entry("turn"));
        let result: Result<(), String> = (|| {
            let _turn = RunningTurn {
                session_id: sid.clone(),
                turn_id: "turn".into(),
                platform_user_id: None,
            };
            Err("spawn failed".into())
        })();
        assert!(result.is_err());
        assert!(!chat_status(sid));
    }

    #[test]
    fn cr111_close_is_durable_before_release_and_new_admission() {
        let c = page_conn();
        let sid = new_id("unit-close-session");
        seed(&c, &sid, None, None, "close", 1);
        c.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES('u',?1,'user','interrupted-secret',1)", [&sid]).unwrap();
        lifecycle::accept(&c, &sid, "u", "scope", lifecycle::owner_epoch()).unwrap();
        let (turn, _) = reserve_test_active(&sid);
        turn.close_then_release(|| {
            // This is the old cleanup window: another sender still sees busy.
            assert!(reserve_turn_on(&c, &sid)
                .err()
                .unwrap()
                .contains("进行中的发送"));
            let closed = lifecycle::interrupt_aborted(&c, &sid, "u", lifecycle::owner_epoch())?;
            assert!(is_running(&sid));
            assert_eq!(
                c.query_row(
                    "SELECT state FROM platform_turn_lifecycle WHERE turnId='u'",
                    [],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
                "interrupted"
            );
            Ok(closed)
        })
        .unwrap();
        assert!(!is_running(&sid));
        let stamp = super::super::platform_context::ScopeStamp {
            session_id: sid.clone(),
            project_id: None,
            value: "scope".into(),
        };
        assert!(super::super::platform_context::load_history(&c, &stamp)
            .unwrap()
            .is_empty());
        let (next, _) = reserve_turn_on(&c, &sid).unwrap();
        assert!(is_running(&sid));
        drop(next);
        drop(turn);
    }

    fn reserve_test_active(session_id: &str) -> (RunningTurn, watch::Receiver<bool>) {
        let turn_id = new_id("unit-active-turn");
        let (abort, receiver) = watch::channel(false);
        insert_turn(
            &mut RUNNING.lock().unwrap(),
            session_id,
            RunningEntry {
                turn_id: turn_id.clone(),
                approval_turn_id: None,
                abort,
            },
        )
        .unwrap();
        (
            RunningTurn {
                session_id: session_id.into(),
                turn_id,
                platform_user_id: None,
            },
            receiver,
        )
    }

    #[test]
    fn cr111_failed_close_blocks_next_send_and_fork_without_stuck_busy() {
        let c = page_conn();
        let sid = new_id("unit-failed-close-session");
        seed(&c, &sid, None, None, "close", 1);
        c.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES('u',?1,'user','old intent',1)", [&sid]).unwrap();
        lifecycle::accept(&c, &sid, "u", "scope", lifecycle::owner_epoch()).unwrap();
        c.execute_batch("CREATE TRIGGER fail_close BEFORE UPDATE OF state ON platform_turn_lifecycle BEGIN SELECT RAISE(ABORT,'injected-close-failure'); END;").unwrap();
        let (turn, _) = reserve_test_active(&sid);
        let error = turn
            .close_then_release(|| {
                lifecycle::interrupt_aborted(&c, &sid, "u", lifecycle::owner_epoch())
            })
            .unwrap_err();
        assert!(error.contains("injected-close-failure"));
        assert!(!is_running(&sid));
        assert!(reserve_turn_on(&c, &sid)
            .err()
            .unwrap()
            .contains("未能记录结束状态"));
        assert!(fork_session(&c, &sid)
            .unwrap_err()
            .contains("未能记录结束状态"));
        assert_eq!(
            c.query_row(
                "SELECT state FROM platform_turn_lifecycle WHERE turnId='u'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "accepted"
        );
        assert_eq!(
            c.query_row("SELECT count(*) FROM session", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        c.execute_batch("DROP TRIGGER fail_close").unwrap();
        lifecycle::reconcile_old_epoch(&c, &sid, "next-host").unwrap();
        assert!(reserve_turn_on(&c, &sid).is_ok());
        drop(turn);
    }

    #[test]
    fn cr111_completed_and_cli_cleanup_leave_history_eligible() {
        let c = page_conn();
        let sid = new_id("unit-completed-session");
        seed(&c, &sid, None, None, "completed", 1);
        c.execute("INSERT INTO message(id,sessionId,role,content,createdAt) VALUES('u',?1,'user','completed question',1)", [&sid]).unwrap();
        lifecycle::accept(&c, &sid, "u", "scope", lifecycle::owner_epoch()).unwrap();
        lifecycle::complete(&c, &sid, "u", lifecycle::owner_epoch()).unwrap();
        let (turn, _) = reserve_turn_on(&c, &sid).unwrap();
        assert!(!turn
            .close_then_release(|| lifecycle::interrupt_aborted(
                &c,
                &sid,
                "u",
                lifecycle::owner_epoch()
            ))
            .unwrap());
        assert_eq!(
            c.query_row(
                "SELECT state FROM platform_turn_lifecycle WHERE turnId='u'",
                [],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "completed"
        );
        drop(turn);
        let (cli, _) = reserve_turn_on(&c, &sid).unwrap();
        drop(cli);
        assert!(!is_running(&sid));
        assert!(lifecycle::interrupted_for_session(&c, &sid)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn permission_whitelist_matches_ui_per_cli() {
        // CR-099：白名单与设置界面的按 CLI 定义一致，避免界面能选、发送被拒。
        assert!(validate_permission("grok", None).is_ok());
        // Claude / Codex：五档全放行。
        for mode in ["default", "plan", "agent", "auto", "full"] {
            assert!(
                validate_permission("claude", Some(mode)).is_ok(),
                "claude 应放行 {mode}"
            );
            assert!(
                validate_permission("codex", Some(mode)).is_ok(),
                "codex 应放行 {mode}"
            );
        }
        // Grok：只放行 default / agent / full，没有原生计划与自动审核。
        for mode in ["default", "agent", "full"] {
            assert!(
                validate_permission("grok", Some(mode)).is_ok(),
                "grok 应放行 {mode}"
            );
        }
        for mode in ["plan", "auto"] {
            assert!(
                validate_permission("grok", Some(mode)).is_err(),
                "grok 不应放行 {mode}"
            );
        }
        // 未定义档位与未知 CLI 仍然拒绝（不因放开而放水）。
        assert!(validate_permission("claude", Some("bypassPermissions")).is_err());
        assert!(validate_permission("claude", Some("")).is_err());
        assert!(validate_permission("unknown", None).is_err());
        let payload: SendPayload =
            serde_json::from_str(r#"{"sessionId":"s","content":"x","refs":[],"attachments":[]}"#)
                .unwrap();
        assert!(payload.permission_id.is_none());
    }

    #[test]
    fn codex_resume_preserves_each_permission_without_exec_flags() {
        let cases = [
            ("default", ""),
            ("plan", "sandbox_mode=\"read-only\""),
            ("agent", "sandbox_mode=\"workspace-write\""),
            ("auto", "sandbox_mode=\"workspace-write\""),
            ("full", "sandbox_mode=\"danger-full-access\""),
        ];
        for (mode, sandbox) in cases {
            let fresh = codex_permission_args(Some(mode), false);
            let resume = codex_permission_args(Some(mode), true);
            assert_eq!(resume.iter().filter(|arg| *arg == "--sandbox").count(), 0);
            assert_eq!(
                fresh.iter().filter(|arg| *arg == "--sandbox").count(),
                usize::from(mode != "default")
            );
            if !sandbox.is_empty() {
                assert!(
                    resume.iter().any(|arg| arg == sandbox),
                    "续接需保留 {mode} 沙箱"
                );
                assert!(
                    !fresh.iter().any(|arg| arg == sandbox),
                    "新建执行应使用 --sandbox {mode}"
                );
            }
        }
    }

    #[test]
    fn office_snapshot_requires_matching_work_project_and_bounded_content() {
        assert!(
            validate_office_ref(Some("p1"), Some("work"), "office:OFF-p1-1", Some("text")).is_ok()
        );
        assert!(validate_office_ref(None, Some("work"), "office:OFF-p1-1", None).is_err());
        assert!(validate_office_ref(Some("p2"), Some("work"), "office:OFF-p1-1", None).is_err());
        assert!(validate_office_ref(Some("p1"), Some("code"), "office:OFF-p1-1", None).is_err());
        assert!(validate_office_ref(Some("p1"), Some("work"), "office:OFF-p1-../x", None).is_err());
        assert!(validate_office_ref(
            Some("p1"),
            Some("work"),
            "office:OFF-p1-1",
            Some(&"x".repeat(MAX_REF_TEXT + 1))
        )
        .is_err());
    }

    #[test]
    fn file_reference_cannot_escape_or_bypass_overlapping_knowledge_grants() {
        let base = std::env::temp_dir().join(new_id("file-ref-test"));
        let root = base.join("project");
        let knowledge = root.join("knowledge");
        std::fs::create_dir_all(&knowledge).unwrap();
        std::fs::write(root.join("source.txt"), "public").unwrap();
        std::fs::write(knowledge.join("private.md"), "private").unwrap();
        std::fs::write(base.join("outside.txt"), "outside").unwrap();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE knowledge_library(id TEXT,sourceRef TEXT,enabled INTEGER);
            CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('k',?1,1)",
            [knowledge.to_string_lossy().as_ref()],
        )
        .unwrap();
        assert!(checked_file_ref(&conn, "p", &root, "source.txt").is_ok());
        assert!(checked_file_ref(&conn, "p", &root, "../outside.txt").is_err());
        assert!(checked_file_ref(&conn, "p", &root, "knowledge/private.md").is_err());
        conn.execute("INSERT INTO project_library_grant VALUES('p','k',1)", [])
            .unwrap();
        assert!(checked_file_ref(&conn, "p", &root, "knowledge/private.md").is_ok());
        conn.execute("UPDATE knowledge_library SET enabled=0", [])
            .unwrap();
        assert!(checked_file_ref(&conn, "p", &root, "knowledge/private.md").is_err());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn prompt_limits_and_attributes_are_checked() {
        assert!(check_prompt_size(&["x".repeat(MAX_PROMPT_TEXT + 1)]).is_err());
        assert_eq!(xml_attribute("\"<x>&"), "&quot;&lt;x&gt;&amp;");
    }

    // ---------- CR-063：会话历史分页 ----------

    pub(super) fn page_conn() -> rusqlite::Connection {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE session (
                id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT,
                title TEXT NOT NULL DEFAULT '新会话', cliId TEXT, providerId TEXT,
                modelId TEXT, effort TEXT, draft TEXT NOT NULL DEFAULT '', unread TEXT,
                createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                featureId TEXT, featureTitle TEXT, featureSourceHash TEXT,
                sessionRole TEXT NOT NULL DEFAULT 'ordinary',
                nativeThreadRef TEXT, nativeBindingRevision INTEGER NOT NULL DEFAULT 0,
                nativeConfirmedTurnId TEXT,
                pinnedAt INTEGER NOT NULL DEFAULT 0,
                runner TEXT NOT NULL DEFAULT 'cli',
                permissionMode TEXT
             );
             CREATE TABLE message (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, metaJson TEXT, refsJson TEXT, gitContextJson TEXT, createdAt INTEGER NOT NULL);
             CREATE TABLE execution_session_turn (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL, outcome TEXT, reasonCode TEXT, createdAt INTEGER NOT NULL);",
        )
        .unwrap();
        super::super::platform_context::migrate(&c).unwrap();
        c
    }

    fn seed(
        c: &rusqlite::Connection,
        id: &str,
        project: Option<&str>,
        server: Option<&str>,
        title: &str,
        updated: i64,
    ) {
        c.execute(
            "INSERT INTO session (id, projectId, serverId, title, createdAt, updatedAt) VALUES (?1,?2,?3,?4,?5,?5)",
            rusqlite::params![id, project, server, title, updated],
        )
        .unwrap();
    }

    fn page_ids(page: &SessionPage) -> Vec<String> {
        page.items.iter().map(|s| s.id.clone()).collect()
    }

    fn expect_ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn cr133_only_trusted_task_sessions_are_excluded_from_user_history() {
        let conn = page_conn();
        seed(&conn, "sess-old", Some("p1"), None, "普通聊天", 1);
        seed(
            &conn,
            "sess-manual-feature",
            Some("p1"),
            None,
            "手动特性会话",
            2,
        );
        seed(
            &conn,
            "consumer-session-unclaimed",
            Some("p1"),
            None,
            "未认领旧聊天",
            3,
        );
        seed(
            &conn,
            "consumer-session-bound",
            Some("p1"),
            None,
            "内部执行",
            4,
        );
        seed(&conn, "agent-new", Some("p1"), None, "内部执行", 5);
        conn.execute_batch("UPDATE session SET sessionRole='executor',featureId='FEAT-001' WHERE id='sess-manual-feature';
            UPDATE session SET pinnedAt=99 WHERE id='consumer-session-bound';
            CREATE TABLE execution_worker_receipt(id TEXT PRIMARY KEY,projectId TEXT,taskId TEXT,attemptId TEXT,taskFence INTEGER,planHash TEXT,state TEXT);
            CREATE TABLE execution_consumer_session_v1(sessionId TEXT PRIMARY KEY,receiptId TEXT,identityJson TEXT,authenticator TEXT);
            INSERT INTO execution_worker_receipt VALUES('receipt','p1','task','attempt',7,'plan','failed');
            INSERT INTO execution_worker_receipt VALUES('mismatched','p2','task','attempt',7,'plan','succeeded');").unwrap();
        let identity = |id: &str, receipt: &str, project: &str| {
            serde_json::json!({
            "session": id,"receipt": receipt,
            "run": {"projectId": project,"taskId": "task","attemptId": "attempt","taskFence": 7,"planHash": "plan"}
        }).to_string()
        };
        for (id, receipt, project) in [
            ("consumer-session-bound", "receipt", "p1"),
            ("consumer-session-unclaimed", "mismatched", "p2"),
        ] {
            conn.execute(
                "INSERT INTO execution_consumer_session_v1 VALUES(?1,?2,?3,'fixture')",
                rusqlite::params![id, receipt, identity(id, receipt, project)],
            )
            .unwrap();
        }

        let page = sessions_page_query(&conn, Some("p1"), None, None, None, Some(1)).unwrap();
        assert_eq!(page.total, 3);
        let cursor = page.next_cursor.unwrap();
        assert_eq!(cursor.id, "consumer-session-unclaimed");
        let rest = sessions_page_query(
            &conn,
            Some("p1"),
            None,
            None,
            Some((cursor.pinned_at, cursor.updated_at, cursor.id)),
            Some(10),
        )
        .unwrap();
        assert_eq!(
            page_ids(&rest),
            expect_ids(&["sess-manual-feature", "sess-old"])
        );
        let search =
            sessions_page_query(&conn, Some("p1"), None, Some("内部执行"), None, None).unwrap();
        assert_eq!(search.total, 0);
        assert!(search.items.is_empty());
        for task in ["consumer-session-bound", "agent-new"] {
            assert_eq!(require_user_session(&conn, task).unwrap_err(), "会话不存在");
            assert_eq!(fork_session(&conn, task).unwrap_err(), "会话不存在");
        }
        assert!(require_user_session(&conn, "sess-manual-feature").is_ok());
        assert!(require_user_session(&conn, "consumer-session-unclaimed").is_ok());
        assert!(fork_session(&conn, "sess-old")
            .unwrap()
            .starts_with("user-"));
    }

    #[test]
    fn cr063_first_page_has_20_and_cursor_pages_have_no_dup_or_gap() {
        let c = page_conn();
        for i in 0..25 {
            seed(
                &c,
                &format!("s{i:02}"),
                Some("p1"),
                None,
                &format!("会话 {i:02}"),
                1000 + i as i64,
            );
        }
        let first = sessions_page_query(&c, Some("p1"), None, None, None, None).unwrap();
        assert_eq!(first.items.len(), 20);
        assert_eq!(first.total, 25);
        assert!(first.has_more);
        let cursor = first.next_cursor.clone().expect("cursor");
        let second = sessions_page_query(
            &c,
            Some("p1"),
            None,
            None,
            Some((cursor.pinned_at, cursor.updated_at, cursor.id.clone())),
            None,
        )
        .unwrap();
        assert_eq!(second.items.len(), 5);
        assert!(!second.has_more);
        assert!(second.next_cursor.is_none());
        let mut all = page_ids(&first);
        all.extend(page_ids(&second));
        let unique: std::collections::BTreeSet<_> = all.iter().cloned().collect();
        assert_eq!(all.len(), 25);
        assert_eq!(unique.len(), 25);
    }

    #[test]
    fn cr063_scopes_match_filter_sessions() {
        let c = page_conn();
        seed(&c, "a", Some("p1"), Some("srv1"), "a", 10);
        seed(&c, "b", None, Some("srv1"), "b", 11);
        seed(&c, "c", Some("p2"), Some("srv1"), "c", 12);
        seed(&c, "d", Some("p1"), None, "d", 13);
        seed(&c, "e", None, None, "e", 14);
        seed(&c, "f", None, None, "f", 15);

        let project = sessions_page_query(&c, Some("p1"), None, None, None, None).unwrap();
        assert_eq!(page_ids(&project), expect_ids(&["d", "a"]));

        let both = sessions_page_query(&c, Some("p1"), Some("srv1"), None, None, None).unwrap();
        assert_eq!(page_ids(&both), expect_ids(&["a"]));

        // server-only 不限制 projectId（与 filterSessions 既有语义一致）
        let server = sessions_page_query(&c, None, Some("srv1"), None, None, None).unwrap();
        assert_eq!(page_ids(&server), expect_ids(&["c", "b", "a"]));

        let global = sessions_page_query(&c, None, None, None, None, None).unwrap();
        assert_eq!(page_ids(&global), expect_ids(&["f", "e"]));
    }

    #[test]
    fn cr063_keyword_matches_title_and_escapes_wildcards() {
        let c = page_conn();
        seed(&c, "a", Some("p1"), None, "处理 CLI 退出码 137", 10);
        seed(&c, "b", Some("p1"), None, "100% 覆盖", 11);
        seed(&c, "c", Some("p1"), None, "a_b 测试", 12);
        seed(&c, "d", Some("p1"), None, "路径 a\\b", 13);

        assert_eq!(
            sessions_page_query(&c, Some("p1"), None, Some("退出码"), None, None)
                .unwrap()
                .items
                .len(),
            1
        );
        assert_eq!(
            sessions_page_query(&c, Some("p1"), None, Some("%"), None, None)
                .unwrap()
                .items
                .len(),
            1
        );
        assert_eq!(
            sessions_page_query(&c, Some("p1"), None, Some("_"), None, None)
                .unwrap()
                .items
                .len(),
            1
        );
        assert_eq!(
            sessions_page_query(&c, Some("p1"), None, Some("\\"), None, None)
                .unwrap()
                .items
                .len(),
            1
        );
        assert_eq!(
            sessions_page_query(&c, Some("p1"), None, Some("不存在的关键词"), None, None)
                .unwrap()
                .total,
            0
        );
        // 纯空白等价于无关键词
        assert_eq!(
            sessions_page_query(&c, Some("p1"), None, Some("   "), None, None)
                .unwrap()
                .total,
            4
        );
    }

    #[test]
    fn cr063_limit_is_clamped_and_search_pages_carry_keyword() {
        let c = page_conn();
        for i in 0..22 {
            seed(
                &c,
                &format!("k{i:02}"),
                Some("p1"),
                None,
                &format!("任务 {i:02}"),
                100 + i as i64,
            );
        }
        seed(&c, "x", Some("p1"), None, "别的", 200);

        let one = sessions_page_query(&c, Some("p1"), None, None, None, Some(0)).unwrap();
        assert_eq!(one.items.len(), 1);
        let capped = sessions_page_query(&c, Some("p1"), None, None, None, Some(1000)).unwrap();
        assert_eq!(capped.items.len(), 23);

        let first = sessions_page_query(&c, Some("p1"), None, Some("任务"), None, None).unwrap();
        assert_eq!(first.items.len(), 20);
        assert_eq!(first.total, 22);
        assert!(first.has_more);
        let cursor = first.next_cursor.clone().expect("cursor");
        let second = sessions_page_query(
            &c,
            Some("p1"),
            None,
            Some("任务"),
            Some((cursor.pinned_at, cursor.updated_at, cursor.id.clone())),
            None,
        )
        .unwrap();
        assert_eq!(second.items.len(), 2);
        assert_eq!(second.total, 22);
        assert!(!second.has_more);
    }

    #[test]
    fn cr063_escape_like_escapes_control_chars() {
        assert_eq!(escape_like("a%b_c\\d"), "a\\%b\\_c\\\\d");
    }

    #[test]
    fn cr065_pin_orders_before_recent() {
        let c = page_conn();
        for i in 0..5 {
            seed(
                &c,
                &format!("n{i}"),
                Some("p1"),
                None,
                &format!("普通 {i}"),
                100 + i as i64,
            );
        }
        seed(&c, "old", Some("p1"), None, "置顶旧会话", 1);
        c.execute("UPDATE session SET pinnedAt=1000 WHERE id='old'", [])
            .unwrap();
        let page = sessions_page_query(&c, Some("p1"), None, None, None, None).unwrap();
        assert_eq!(page.items[0].id, "old");
        assert_eq!(page.items[0].pinned_at, 1000);
        assert_eq!(page.total, 6);

        // 置顶两条：最近置顶的在前，随后是不久前更新但未置顶的
        c.execute("UPDATE session SET pinnedAt=2000 WHERE id='n0'", [])
            .unwrap();
        let page2 = sessions_page_query(&c, Some("p1"), None, None, None, None).unwrap();
        assert_eq!(page2.items[0].id, "n0");
        assert_eq!(page2.items[1].id, "old");
        assert_eq!(page2.items[2].id, "n4");
    }

    #[test]
    fn cr065_fork_copies_messages_without_native_binding() {
        let c = page_conn();
        c.execute(
            "INSERT INTO session (id, projectId, title, createdAt, updatedAt, sessionRole, nativeThreadRef, nativeBindingRevision, runner, permissionMode) VALUES ('src','p1','原标题',1,1,'ordinary','ref-x',3,'platform','readonly')",
            [],
        )
        .unwrap();
        c.execute("INSERT INTO message (id, sessionId, role, content, createdAt) VALUES ('m1','src','user','hi',1)", []).unwrap();
        c.execute("INSERT INTO message (id, sessionId, role, content, createdAt) VALUES ('m2','src','assistant','hello',2)", []).unwrap();

        let new_id = fork_session(&c, "src").unwrap();
        let (title, role, native, rev): (String, String, Option<String>, i64) = c
            .query_row(
                "SELECT title, sessionRole, nativeThreadRef, nativeBindingRevision FROM session WHERE id=?1",
                [&new_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(title, "分叉 · 原标题");
        assert_eq!(role, "ordinary");
        assert_eq!(native, None);
        assert_eq!(rev, 0);
        let copied_mode: (String, String) = c
            .query_row(
                "SELECT runner,permissionMode FROM session WHERE id=?1",
                [&new_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(copied_mode, ("platform".into(), "readonly".into()));

        let copied: Vec<String> = {
            let mut stmt = c
                .prepare("SELECT content FROM message WHERE sessionId=?1 ORDER BY createdAt")
                .unwrap();
            stmt.query_map([&new_id], |r| r.get(0))
                .unwrap()
                .filter_map(|r| r.ok())
                .collect()
        };
        assert_eq!(copied, vec!["hi".to_string(), "hello".to_string()]);
        assert_eq!(
            c.query_row(
                "SELECT COUNT(*) FROM message WHERE sessionId='src'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
    }

    fn cr111_fork_fixture() -> rusqlite::Connection {
        let c = page_conn();
        c.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE platform_operation(sessionId TEXT,turnId TEXT,operationHash TEXT,tool TEXT,state TEXT,startedAt INTEGER,finishedAt INTEGER,
                PRIMARY KEY(sessionId,turnId,operationHash));
            CREATE TABLE platform_operation_reconciliation(sessionId TEXT,turnId TEXT,operationHash TEXT,evidence TEXT,confirmedAt INTEGER,
                PRIMARY KEY(sessionId,turnId,operationHash));
            CREATE TABLE platform_turn_checkpoint(sessionId TEXT,turnId TEXT,scopeHash TEXT,userHash TEXT,transcriptJson TEXT,receiptJson TEXT,checkpointHash TEXT,createdAt INTEGER,updatedAt INTEGER);
            INSERT INTO session(id,title,createdAt,updatedAt,runner) VALUES('src','fork',1,1,'platform');
            INSERT INTO message(id,sessionId,role,content,createdAt) VALUES
                ('old-user','src','user','legacy question',1),
                ('old-assistant','src','assistant','legacy answer',1),
                ('completed-user','src','user','completed question',2),
                ('completed-assistant','src','assistant','completed answer',2),
                ('interrupted-user','src','user','interrupted request SECRET',3),
                ('interrupted-assistant','src','assistant','partial answer SECRET',3),
                ('call','src','tool_use','list_projects',3),
                ('result','src','tool_result','unknown SECRET',3);
            UPDATE message SET refsJson='[{\"kind\":\"file\",\"uri\":\"SECRET\"}]',metaJson='{\"inputTag\":\"SECRET\"}' WHERE id='interrupted-user';
            UPDATE message SET metaJson='{\"toolId\":\"original-call\",\"input\":\"{}\"}' WHERE id='call';
            UPDATE message SET metaJson='{\"toolId\":\"original-call\",\"isError\":true}' WHERE id='result';
            INSERT INTO platform_operation(sessionId,turnId,operationHash,tool,state,startedAt) VALUES('src','interrupted-user','hash','list_projects','unknown',3);
            INSERT INTO platform_turn_checkpoint VALUES('src','interrupted-user','original-scope','user-hash','tool transcript','original receipt','checkpoint-hash',3,3);").unwrap();
        lifecycle::accept(
            &c,
            "src",
            "completed-user",
            "original-scope",
            lifecycle::owner_epoch(),
        )
        .unwrap();
        lifecycle::complete(&c, "src", "completed-user", lifecycle::owner_epoch()).unwrap();
        lifecycle::accept(&c, "src", "interrupted-user", "original-scope", "old-host").unwrap();
        let stamp = super::super::platform_context::ScopeStamp {
            session_id: "src".into(),
            project_id: None,
            value: "original-scope".into(),
        };
        super::super::platform_context::save_transcript(
            &c,
            &stamp,
            "interrupted-user",
            &[
                super::super::platform_agent::ChatMsg::User("interrupted request SECRET".into()),
                super::super::platform_agent::ChatMsg::Assistant {
                    text: "partial answer SECRET".into(),
                    tool_calls: vec![super::super::platform_agent::ToolCall {
                        id: "original-call".into(),
                        name: "list_projects".into(),
                        arguments: "{}".into(),
                    }],
                    raw_blocks: vec![],
                },
                super::super::platform_agent::ChatMsg::Tool {
                    call_id: "original-call".into(),
                    content: "unknown SECRET".into(),
                    is_error: true,
                },
            ],
        )
        .unwrap();
        c
    }

    #[test]
    fn cr111_fork_rebinds_interruption_without_replay_or_authority() {
        let c = cr111_fork_fixture();
        let original: (String, String) = c
            .query_row(
                "SELECT transcriptJson,sourceHash FROM session_context_turn WHERE sessionId='src'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let fork = fork_session(&c, "src").unwrap();
        let records = lifecycle::interrupted_for_session(&c, &fork).unwrap();
        assert_eq!(records.len(), 1);
        assert_ne!(records[0].turn_id, "interrupted-user");
        let forked_user = &records[0].turn_id;
        let (fork_state, fork_scope, source_input, fork_input): (String, String, String, String) = c.query_row(
            "SELECT f.state,f.scopeHash,s.inputHash,f.inputHash FROM platform_turn_lifecycle f JOIN platform_turn_lifecycle s ON s.sessionId='src' AND s.turnId='interrupted-user' WHERE f.sessionId=?1",
            [&fork], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
        ).unwrap();
        assert_eq!(fork_state, "interrupted");
        assert!(fork_scope.is_empty());
        assert_ne!(source_input, fork_input);
        let original_messages: Vec<(String, String, Option<String>, Option<String>, Option<String>, i64)> = c.prepare("SELECT role,content,metaJson,refsJson,gitContextJson,createdAt FROM message WHERE sessionId='src' ORDER BY createdAt,rowid").unwrap()
            .query_map([], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).unwrap().collect::<Result<_,_>>().unwrap();
        let fork_messages: Vec<(String, String, Option<String>, Option<String>, Option<String>, i64)> = c.prepare("SELECT role,content,metaJson,refsJson,gitContextJson,createdAt FROM message WHERE sessionId=?1 ORDER BY createdAt,rowid").unwrap()
            .query_map([&fork], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).unwrap().collect::<Result<_,_>>().unwrap();
        assert_eq!(original_messages, fork_messages);
        for table in [
            "session_context_turn",
            "session_context_block",
            "session_context_scope_transition",
            "platform_operation",
            "platform_turn_checkpoint",
        ] {
            assert_eq!(
                c.query_row(
                    &format!("SELECT count(*) FROM {table} WHERE sessionId=?1"),
                    [&fork],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
                0,
                "{table}"
            );
        }
        let stamp = super::super::platform_context::ScopeStamp {
            session_id: fork.clone(),
            project_id: None,
            value: "new-scope".into(),
        };
        let history = super::super::platform_context::load_history(&c, &stamp).unwrap();
        assert_eq!(history.len(), 2); // Legacy and completed remain usable.
        assert!(!serde_json::to_string(
            &history
                .iter()
                .flat_map(|t| t.projected.clone())
                .collect::<Vec<_>>()
        )
        .unwrap()
        .contains("SECRET"));
        assert_eq!(
            super::super::platform_context::search_context(&history, &[], "SECRET").unwrap()
                ["hits"],
            serde_json::json!([])
        );
        assert!(
            super::super::platform_context::read_context(&history, &[], forked_user, 0, 128)
                .is_err()
        );
        assert!(lifecycle::projection_message(&c, &fork, &records[0])
            .unwrap()
            .content
            .contains("未自动重新发送"));
        assert!(reserve_turn_on(&c, &fork).is_ok());
        assert_eq!(
            lifecycle::reconcile_old_epoch(&c, &fork, "another-host").unwrap(),
            0
        );
        let fork2 = fork_session(&c, &fork).unwrap();
        assert_eq!(
            lifecycle::interrupted_for_session(&c, &fork2)
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            original,
            c.query_row(
                "SELECT transcriptJson,sourceHash FROM session_context_turn WHERE sessionId='src'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?))
            )
            .unwrap()
        );
        c.execute(
            "DELETE FROM message WHERE sessionId=?1 AND id=?2",
            rusqlite::params![fork, forked_user],
        )
        .unwrap();
        assert!(lifecycle::interrupted_for_session(&c, &fork)
            .unwrap()
            .is_empty());
        assert_eq!(
            lifecycle::interrupted_for_session(&c, "src").unwrap().len(),
            1
        );
    }

    #[test]
    fn cr111_fork_interruption_copy_failure_rolls_back_all_new_rows() {
        let c = cr111_fork_fixture();
        c.execute_batch("CREATE TRIGGER fail_fork BEFORE INSERT ON platform_turn_lifecycle WHEN NEW.sessionId<>'src' BEGIN SELECT RAISE(ABORT,'injected-fork-failure'); END;").unwrap();
        assert!(fork_session(&c, "src")
            .unwrap_err()
            .contains("injected-fork-failure"));
        assert_eq!(
            c.query_row("SELECT count(*) FROM session WHERE id<>'src'", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM message WHERE sessionId<>'src'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            lifecycle::interrupted_for_session(&c, "src").unwrap().len(),
            1
        );
    }

    #[test]
    fn cr111_fork_rejects_changed_input_instead_of_copying_unverified_fact() {
        let c = cr111_fork_fixture();
        c.execute("UPDATE platform_turn_lifecycle SET ownerEpoch='old-host' WHERE sessionId='src' AND turnId='interrupted-user'", []).unwrap();
        c.execute(
            "UPDATE message SET refsJson='[]' WHERE id='interrupted-user'",
            [],
        )
        .unwrap();
        assert!(fork_session(&c, "src")
            .unwrap_err()
            .contains("原输入已变化"));
        assert_eq!(
            c.query_row("SELECT count(*) FROM session WHERE id<>'src'", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn cr059_route_table_matches_task_type_then_fallback_then_session() {
        let table = RouteTable {
            slots: vec![
                RouteSlot {
                    model: "p/m-code".into(),
                    effort: "high".into(),
                    types: vec!["功能开发".into()],
                },
                RouteSlot {
                    model: "p/m-doc".into(),
                    effort: "".into(),
                    types: vec!["文档整理".into()],
                },
                // 空模型槽必须跳过，不能命中。
                RouteSlot {
                    model: "  ".into(),
                    effort: "max".into(),
                    types: vec!["功能开发".into()],
                },
            ],
            fallback: RouteFallback {
                model: "p/m-fallback".into(),
                effort: "medium".into(),
            },
        };
        // 命中第一个含该类型的非空槽；槽位档位为空时沿用会话档位。
        assert_eq!(
            resolve_route(&table, &["功能开发".into()], "s/m", "low").0,
            "p/m-code"
        );
        assert_eq!(
            resolve_route(&table, &["功能开发".into()], "s/m", "low").1,
            "high"
        );
        assert_eq!(
            resolve_route(&table, &["文档整理".into()], "s/m", "low").1,
            "low"
        );
        // 未命中任务类型 → 兜底。
        assert_eq!(
            resolve_route(&table, &["测试验证".into()], "s/m", "low").0,
            "p/m-fallback"
        );
        // 无任务类型识别 → 兜底（不猜）。
        assert_eq!(resolve_route(&table, &[], "s/m", "low").0, "p/m-fallback");
        // 兜底也未配置 → 沿用会话选择。
        let empty = RouteTable::default();
        let (model, effort, why) = resolve_route(&empty, &["功能开发".into()], "s/m", "low");
        assert_eq!((model.as_str(), effort.as_str()), ("s/m", "low"));
        assert!(why.contains("沿用会话"));
    }

    #[test]
    fn cr059_detect_task_types_matches_keywords_without_guessing() {
        let hits = detect_task_types("帮我修一下这个 bug，报错崩溃了");
        assert!(
            hits.contains(&"缺陷修复".to_string()),
            "应识别缺陷修复：{hits:?}"
        );
        assert!(
            detect_task_types("今天天气怎么样").is_empty(),
            "无关消息不应命中任何任务类型"
        );
        // 最多 3 个，避免一条消息把所有槽位都点亮。
        assert!(detect_task_types("重构 测试 审查 文档 方案设计 定位").len() <= 3);
    }

    #[test]
    fn cr059_front_end_route_json_deserializes_into_route_table() {
        // 前端（src/modules/settings/CliRoute.tsx）实际写入 cli.preferences.<id> 的 JSON 形状。
        // 这里锁定契约：后端必须能原样反序列化，且兜底含 effort、slots 为变长数组。
        let raw = r#"{
            "route": {
                "slots": [
                    { "model": "PRV-MAGPIE/gpt-6-astra-ar", "effort": "high", "types": ["仓库探索"] },
                    { "model": "", "effort": "", "types": [] }
                ],
                "fallback": { "model": "", "effort": "medium" }
            },
            "permission": "agent"
        }"#;
        let value: serde_json::Value = serde_json::from_str(raw).expect("前端 JSON 应可解析");
        let route = value.get("route").cloned().unwrap_or(value);
        let table: RouteTable =
            serde_json::from_value(route).expect("前端 route 应能反序列化为 RouteTable");
        assert_eq!(table.slots.len(), 2, "变长槽位应原样保留");
        assert_eq!(table.slots[0].model, "PRV-MAGPIE/gpt-6-astra-ar");
        assert_eq!(table.slots[0].effort, "high");
        assert_eq!(table.slots[0].types, vec!["仓库探索".to_string()]);
        // 兜底 effort 必须可读，且未配置模型时按「沿用会话」处理。
        assert_eq!(table.fallback.effort, "medium");
        assert!(table.fallback.model.trim().is_empty());
        // 命中任务类型 → 第一个非空槽；空模型槽必须跳过。
        assert_eq!(
            resolve_route(&table, &["仓库探索".into()], "s/m", "low").0,
            "PRV-MAGPIE/gpt-6-astra-ar"
        );
        // 未命中 → 兜底未配模型 → 沿用会话选择。
        assert_eq!(
            resolve_route(&table, &["测试验证".into()], "s/m", "low").0,
            "s/m"
        );
    }

    #[test]
    fn cr065_executor_session_cannot_fork() {
        let c = page_conn();
        c.execute(
            "INSERT INTO session (id, projectId, title, createdAt, updatedAt, sessionRole) VALUES ('ex','p1','执行 FEAT-1',1,1,'executor')",
            [],
        )
        .unwrap();
        assert!(fork_session(&c, "ex").is_err());
    }
}
