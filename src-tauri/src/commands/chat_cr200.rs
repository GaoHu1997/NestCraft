//! CR-200：项目新会话草稿（未发送不落 session 表）与旧空白会话迁移清理（CR-209：覆盖默认/办公项目残余空白）。
//!
//! 草稿复用 setting_default(scope='project-draft:<projectId>', key='chat.newSession.v1')，
//! 不新增表、不改 session 结构；首条消息发送时由 promote_project_draft 在一个 IMMEDIATE
//! 事务内验证并消费草稿、创建正式普通会话。旧空白/带草稿未发送会话迁移先写备份文件并
//! 校验后，再在一个事务内清理/迁移；任何失败保留旧数据、不写迁移标记。

use super::*;
use crate::models::{new_id, now_ms, SessionMeta};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub(crate) const DRAFT_SCOPE_PREFIX: &str = "project-draft:";
pub(crate) const DRAFT_KEY: &str = "chat.newSession.v1";
/// CR-209：v1 标记（首轮 CR-200 清理）不阻断 v2；v2 再清理默认/办公项目旧路径遗留的空白新会话。
pub(crate) const MIGRATION_KEY: &str = "migration.cr200.v2";
const MAX_DRAFT_BYTES: usize = 32 * 1024 * 1024;
const BACKUP_PREFIX: &str = "cr200-blank-sessions-";
const BLANK_TITLES: [&str; 2] = ["新会话", "待生成任务标题"];

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewSessionDraft {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub refs: Vec<serde_json::Value>,
    #[serde(default)]
    pub atts: Vec<serde_json::Value>,
    #[serde(default)]
    pub runner: Option<String>,
    #[serde(default)]
    pub cli_id: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub permission_id: Option<String>,
    #[serde(default)]
    pub revision: i64,
}

impl NewSessionDraft {
    pub(crate) fn has_content(&self) -> bool {
        !self.text.trim().is_empty() || !self.refs.is_empty() || !self.atts.is_empty()
    }

    fn clean(mut self) -> Result<Self, String> {
        let empty_to_none = |value: Option<String>| {
            value.and_then(|item| {
                let trimmed = item.trim().to_string();
                (!trimmed.is_empty()).then_some(trimmed)
            })
        };
        self.runner = empty_to_none(self.runner);
        if let Some(runner) = self.runner.as_deref() {
            if !matches!(runner, "cli" | "platform") {
                return Err(format!("未知会话运行通道：{runner}"));
            }
        }
        self.cli_id = empty_to_none(self.cli_id);
        self.provider_id = empty_to_none(self.provider_id);
        self.model_id = empty_to_none(self.model_id);
        self.effort = empty_to_none(self.effort);
        self.permission_id = empty_to_none(self.permission_id);
        if self.refs.len() > 256 || self.atts.len() > 64 {
            return Err("项目草稿引用或附件数量过多".into());
        }
        Ok(self)
    }
}

pub(crate) fn draft_scope(project_id: &str) -> Result<String, String> {
    let project = project_id.trim();
    if project.is_empty() {
        return Err("项目标识不能为空".into());
    }
    Ok(format!("{DRAFT_SCOPE_PREFIX}{project}"))
}

fn read_project_draft_on(
    conn: &Connection,
    project_id: &str,
) -> Result<Option<NewSessionDraft>, String> {
    let scope = draft_scope(project_id)?;
    let row = conn
        .query_row(
            "SELECT value, updatedAt FROM setting_default WHERE scope=?1 AND key=?2",
            rusqlite::params![scope, DRAFT_KEY],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((value, updated_at)) = row else {
        return Ok(None);
    };
    let raw = value.unwrap_or_default();
    let mut draft: NewSessionDraft =
        serde_json::from_str(&raw).map_err(|_| "项目草稿数据损坏，请重新输入".to_string())?;
    if !draft.has_content() {
        return Ok(None);
    }
    if draft.revision <= 0 {
        draft.revision = updated_at;
    }
    Ok(Some(draft))
}

pub(crate) fn read_project_draft(
    conn: &Connection,
    project_id: &str,
) -> Result<Option<NewSessionDraft>, String> {
    read_project_draft_on(conn, project_id)
}

fn write_project_draft_tx(
    tx: &rusqlite::Transaction<'_>,
    project_id: &str,
    draft: NewSessionDraft,
    expected_revision: Option<i64>,
) -> Result<Option<NewSessionDraft>, String> {
    let scope = draft_scope(project_id)?;
    let existing = tx
        .query_row(
            "SELECT value, updatedAt FROM setting_default WHERE scope=?1 AND key=?2",
            rusqlite::params![&scope, DRAFT_KEY],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let existing_revision = match &existing {
        None => 0,
        Some((value, updated_at)) => {
            let parsed = value
                .as_deref()
                .and_then(|raw| serde_json::from_str::<NewSessionDraft>(raw).ok())
                .map(|item| item.revision)
                .filter(|revision| *revision > 0)
                .unwrap_or(*updated_at);
            if *updated_at > parsed {
                *updated_at
            } else {
                parsed
            }
        }
    };
    if let Some(expected) = expected_revision {
        if expected != existing_revision {
            return Err("new_draft_conflict: 项目草稿已在其他窗口更新，请重试".into());
        }
    }
    let draft = draft.clean()?;
    if !draft.has_content() {
        tx.execute(
            "DELETE FROM setting_default WHERE scope=?1 AND key=?2",
            rusqlite::params![&scope, DRAFT_KEY],
        )
        .map_err(|e| e.to_string())?;
        return Ok(None);
    }
    let revision = now_ms().max(existing_revision.saturating_add(1));
    let stored = NewSessionDraft { revision, ..draft };
    let value = serde_json::to_string(&stored).map_err(|e| e.to_string())?;
    if value.len() > MAX_DRAFT_BYTES {
        return Err("项目草稿内容过大，未保存".into());
    }
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,?3,?4)
         ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt",
        rusqlite::params![&scope, DRAFT_KEY, value, revision],
    )
    .map_err(|e| e.to_string())?;
    Ok(Some(stored))
}

pub(crate) fn save_project_draft(
    conn: &Connection,
    project_id: &str,
    draft: NewSessionDraft,
    expected_revision: Option<i64>,
) -> Result<Option<NewSessionDraft>, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let stored = write_project_draft_tx(&tx, project_id, draft, expected_revision)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(stored)
}

pub(crate) fn clear_project_draft(conn: &Connection, project_id: &str) -> Result<(), String> {
    let scope = draft_scope(project_id)?;
    conn.execute(
        "DELETE FROM setting_default WHERE scope=?1 AND key=?2",
        rusqlite::params![scope, DRAFT_KEY],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 草稿提升选项：显式配置优先于草稿已存配置，缺失时按普通会话默认值解析。
#[derive(Default)]
pub(crate) struct PromoteDraftOptions<'a> {
    pub project_id: &'a str,
    pub expected_revision: Option<i64>,
    pub runner: Option<&'a str>,
    pub cli_id: Option<&'a str>,
    pub provider_id: Option<&'a str>,
    pub model_id: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub permission_id: Option<&'a str>,
}

fn pick_option(explicit: Option<&str>, saved: Option<&str>) -> Option<String> {
    let explicit = explicit.map(str::trim).filter(|value| !value.is_empty());
    let saved = saved.map(str::trim).filter(|value| !value.is_empty());
    explicit.or(saved).map(str::to_string)
}

pub(crate) fn promote_project_draft(
    conn: &Connection,
    options: PromoteDraftOptions<'_>,
) -> Result<String, String> {
    let project_id = options.project_id.trim();
    if project_id.is_empty() {
        return Err("项目标识不能为空".into());
    }
    let scope = draft_scope(project_id)?;
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let existing = tx
        .query_row(
            "SELECT value, updatedAt FROM setting_default WHERE scope=?1 AND key=?2",
            rusqlite::params![&scope, DRAFT_KEY],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((raw_value, updated_at)) = existing else {
        return Err("new_draft_missing: 未找到可发送的项目草稿，请重新输入".into());
    };
    let raw = raw_value.unwrap_or_default();
    let draft: NewSessionDraft =
        serde_json::from_str(&raw).map_err(|_| "项目草稿数据损坏，请重新输入".to_string())?;
    let stored_revision = if draft.revision > 0 {
        draft.revision.max(updated_at)
    } else {
        updated_at
    };
    if let Some(expected) = options.expected_revision {
        if expected != stored_revision {
            return Err("new_draft_conflict: 项目草稿已在其他窗口更新，请重试".into());
        }
    }
    if !draft.has_content() {
        return Err("项目草稿为空，未发送".into());
    }
    let runner =
        pick_option(options.runner, draft.runner.as_deref()).unwrap_or_else(|| "platform".into());
    if !matches!(runner.as_str(), "cli" | "platform") {
        return Err(format!("未知会话运行通道：{runner}"));
    }
    let target_cli = if runner == "cli" {
        let cli = pick_option(options.cli_id, draft.cli_id.as_deref());
        if cli.is_none() {
            return Err("CLI 未配置或已失效，请重新选择已安装且启用的 CLI".into());
        }
        cli
    } else {
        None
    };
    super::super::external_chat::policy::require_active(target_cli.as_deref())?;

    let provider_id = pick_option(options.provider_id, draft.provider_id.as_deref());
    let model_id = pick_option(options.model_id, draft.model_id.as_deref());
    let effort = pick_option(options.effort, draft.effort.as_deref());
    let explicit_model = provider_id.is_some() || model_id.is_some() || effort.is_some();
    let choice: Option<defaults::ModelChoice> = if explicit_model {
        let provider = provider_id.ok_or("请先选择可用模型")?;
        let model = model_id.ok_or("请先选择可用模型")?;
        let mut selected = defaults::ModelChoice {
            provider_id: provider,
            model_id: model,
            effort,
        };
        let candidates = defaults::candidates(&tx)?;
        let matched = defaults::match_model(&candidates, &runner, target_cli.as_deref(), &selected)
            .ok_or("会话模型已失效，请重新选择可用模型")?;
        defaults::require_usable_efforts(matched)?;
        if selected
            .effort
            .as_deref()
            .is_some_and(|value| !defaults::supports_effort(matched, value))
        {
            return Err("思考档位已失效，请重新选择".into());
        }
        selected.effort = defaults::normalize_effort(matched, selected.effort);
        let explicit_effort = selected.effort.is_some();
        defaults::remember_selection(&tx, &selected, explicit_effort)?;
        Some(selected)
    } else {
        defaults::initialize_model(
            &defaults::candidates(&tx)?,
            &runner,
            target_cli.as_deref(),
            None,
        )
    };

    let permission_requested = pick_option(options.permission_id, draft.permission_id.as_deref());
    let permission_mode = if let Some(mode) = permission_requested.as_deref() {
        Some(super::session_permission_snapshot(&runner, mode)?.to_string())
    } else {
        Some(defaults::default_permission(
            &tx,
            &runner,
            target_cli.as_deref(),
        )?)
    };

    let id = new_id("user");
    let timestamp = now_ms();
    tx.execute(
        "INSERT INTO session (id, projectId, serverId, title, cliId, providerId, modelId, effort, draft, createdAt, updatedAt, featureId, featureTitle, featureSourceHash, sessionRole, runner, permissionMode)
         VALUES (?1,?2,NULL,'新会话',?3,?4,?5,?6,'',?7,?7,NULL,NULL,NULL,'ordinary',?8,?9)",
        rusqlite::params![
            id,
            project_id,
            target_cli,
            choice.as_ref().map(|item| item.provider_id.as_str()),
            choice.as_ref().map(|item| item.model_id.as_str()),
            choice.as_ref().and_then(|item| item.effort.as_deref()),
            timestamp,
            runner,
            permission_mode
        ],
    )
    .map_err(|e| e.to_string())?;
    super::task_title::initialize(&tx, &id, timestamp)?;
    tx.execute(
        "DELETE FROM setting_default WHERE scope=?1 AND key=?2",
        rusqlite::params![scope, DRAFT_KEY],
    )
    .map_err(|e| e.to_string())?;
    // 草稿正文/引用/附件由随后的首条消息发送持久化。
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

/* ---------------- CR-200 旧空白会话迁移（仅桌面初始化时执行） ---------------- */

fn table_exists(conn: &Connection, name: &str) -> Result<bool, String> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
        [name],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

pub(super) fn migration_done(conn: &Connection) -> Result<bool, String> {
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
            [MIGRATION_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(value.as_deref().is_some_and(|raw| {
        serde_json::from_str::<serde_json::Value>(raw)
            .ok()
            .and_then(|json| json.get("done").and_then(|done| done.as_bool()))
            .unwrap_or(false)
    }))
}

#[derive(Debug, Clone)]
struct MigrationCandidate {
    id: String,
    project_id: String,
    title: String,
    draft: String,
    cli_id: Option<String>,
    provider_id: Option<String>,
    model_id: Option<String>,
    effort: Option<String>,
    unread: Option<String>,
    created_at: i64,
    updated_at: i64,
    feature_id: Option<String>,
    feature_title: Option<String>,
    feature_source_hash: Option<String>,
    session_role: String,
    server_id: Option<String>,
    native_thread_ref: Option<String>,
    native_binding_revision: i64,
    native_confirmed_turn_id: Option<String>,
    pinned_at: i64,
    runner: Option<String>,
    permission_mode: Option<String>,
}

impl MigrationCandidate {
    fn blank(&self) -> bool {
        self.draft.trim().is_empty()
    }

    fn backup_json(&self, disposition: &str) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "projectId": self.project_id,
            "serverId": self.server_id,
            "title": self.title,
            "cliId": self.cli_id,
            "providerId": self.provider_id,
            "modelId": self.model_id,
            "effort": self.effort,
            "draft": self.draft,
            "unread": self.unread,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
            "featureId": self.feature_id,
            "featureTitle": self.feature_title,
            "featureSourceHash": self.feature_source_hash,
            "sessionRole": self.session_role,
            "nativeThreadRef": self.native_thread_ref,
            "nativeBindingRevision": self.native_binding_revision,
            "nativeConfirmedTurnId": self.native_confirmed_turn_id,
            "pinnedAt": self.pinned_at,
            "runner": self.runner,
            "permissionMode": self.permission_mode,
            "disposition": disposition,
        })
    }
}

fn collect_migration_candidates(conn: &Connection) -> Result<Vec<MigrationCandidate>, String> {
    let has_messages = table_exists(conn, "message")?;
    let has_turns = table_exists(conn, "execution_session_turn")?;
    let has_archive = table_exists(conn, "session_archive")?;
    let mut extra = String::new();
    if has_messages {
        extra.push_str(" AND NOT EXISTS(SELECT 1 FROM message m WHERE m.sessionId=s.id)");
    }
    if has_turns {
        extra.push_str(
            " AND NOT EXISTS(SELECT 1 FROM execution_session_turn t WHERE t.sessionId=s.id)",
        );
    }
    if has_archive {
        extra.push_str(" AND NOT EXISTS(SELECT 1 FROM session_archive a WHERE a.sessionId=s.id)");
    }
    let sql = format!(
        "SELECT s.id, s.projectId, s.title, COALESCE(s.draft,''), s.cliId, s.providerId, s.modelId, s.effort, s.unread,
                s.createdAt, s.updatedAt, s.featureId, s.featureTitle, s.featureSourceHash,
                COALESCE(s.sessionRole,'ordinary'), s.serverId, s.nativeThreadRef, COALESCE(s.nativeBindingRevision,0),
                s.nativeConfirmedTurnId, COALESCE(s.pinnedAt,0), s.runner, s.permissionMode
         FROM session s
         WHERE s.projectId IS NOT NULL AND s.projectId <> ''
           AND s.serverId IS NULL AND s.featureId IS NULL
           AND COALESCE(s.sessionRole,'ordinary')='ordinary'
           AND s.title IN ('新会话','待生成任务标题')
           AND s.nativeThreadRef IS NULL AND s.nativeConfirmedTurnId IS NULL
           AND COALESCE(s.pinnedAt,0)=0
           {extra}
         ORDER BY s.projectId, s.updatedAt DESC, s.id DESC"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(MigrationCandidate {
                id: row.get(0)?,
                project_id: row.get(1)?,
                title: row.get(2)?,
                draft: row.get(3)?,
                cli_id: row.get(4)?,
                provider_id: row.get(5)?,
                model_id: row.get(6)?,
                effort: row.get(7)?,
                unread: row.get(8)?,
                created_at: row.get(9)?,
                updated_at: row.get(10)?,
                feature_id: row.get(11)?,
                feature_title: row.get(12)?,
                feature_source_hash: row.get(13)?,
                session_role: row.get(14)?,
                server_id: row.get(15)?,
                native_thread_ref: row.get(16)?,
                native_binding_revision: row.get(17)?,
                native_confirmed_turn_id: row.get(18)?,
                pinned_at: row.get(19)?,
                runner: row.get(20)?,
                permission_mode: row.get(21)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        let candidate = row.map_err(|e| e.to_string())?;
        if super::is_running(&candidate.id) {
            continue;
        }
        if crate::commands::chat_worktree::selected(conn, &candidate.id)? {
            continue;
        }
        if !BLANK_TITLES.contains(&candidate.title.as_str()) {
            continue;
        }
        result.push(candidate);
    }
    Ok(result)
}

fn backup_path(data_dir: &Path) -> PathBuf {
    let stamp = now_ms();
    data_dir
        .join("backups")
        .join(format!("{BACKUP_PREFIX}{stamp}.json"))
}

fn write_backup(
    data_dir: &Path,
    candidates: &[MigrationCandidate],
    selected_drafts: &std::collections::BTreeMap<String, String>,
) -> Result<PathBuf, String> {
    let dir = data_dir.join("backups");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
    let path = backup_path(data_dir);
    let temp = path.with_extension("json.tmp");
    let payload = serde_json::json!({
        "version": 1,
        "migration": MIGRATION_KEY,
        "createdAt": now_ms(),
        "counts": {
            "blank": candidates.iter().filter(|item| item.blank()).count(),
            "withDraft": candidates.iter().filter(|item| !item.blank()).count(),
        },
        "sessions": candidates.iter().map(|item| item.backup_json(
            if let Some(selected) = selected_drafts.get(&item.project_id) {
                if selected == &item.id { "migrated-to-project-draft" } else { "with-draft-backup-only" }
            } else if item.blank() { "blank" } else { "with-draft-backup-only" }
        )).collect::<Vec<_>>(),
    });
    let bytes = serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?;
    {
        use std::io::Write;
        let mut file = std::fs::File::create(&temp).map_err(|e| format!("写入备份失败：{e}"))?;
        file.write_all(&bytes)
            .map_err(|e| format!("写入备份失败：{e}"))?;
        file.sync_all().map_err(|e| format!("刷新备份失败：{e}"))?;
    }
    std::fs::rename(&temp, &path).map_err(|e| format!("保存备份失败：{e}"))?;
    // 校验备份可重新读取、条目数与查询一致，避免写入损坏后清理旧数据。
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取备份校验失败：{e}"))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析备份校验失败：{e}"))?;
    let count = parsed
        .get("sessions")
        .and_then(|value| value.as_array())
        .map(Vec::len)
        .unwrap_or(0);
    if count != candidates.len() {
        return Err("备份校验条目数与待迁移会话不一致".into());
    }
    Ok(path)
}

fn write_marker(
    tx: &rusqlite::Transaction<'_>,
    backup: Option<&Path>,
    removed_blank: usize,
    migrated_draft: usize,
    skipped: usize,
) -> Result<(), String> {
    let payload = serde_json::json!({
        "done": true,
        "version": 1,
        "finishedAt": now_ms(),
        "backupPath": backup.map(|path| path.to_string_lossy().to_string()),
        "removedBlank": removed_blank,
        "migratedDraft": migrated_draft,
        "skipped": skipped,
    });
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3)
         ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt",
        rusqlite::params![MIGRATION_KEY, payload.to_string(), now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 返回迁移摘要（移除空白数、迁移草稿数、跳过数、备份路径）；幂等；备份失败时 Err 且不删除任何数据。
pub(crate) fn migrate_cr200(
    conn: &Connection,
    data_dir: &Path,
) -> Result<(usize, usize, usize, Option<PathBuf>), String> {
    if !table_exists(conn, "setting_default")? || !table_exists(conn, "session")? {
        return Ok((0, 0, 0, None));
    }
    if migration_done(conn)? {
        return Ok((0, 0, 0, None));
    }
    let candidates = collect_migration_candidates(conn)?;
    if candidates.is_empty() {
        let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        write_marker(&tx, None, 0, 0, 0)?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok((0, 0, 0, None));
    }
    // 每项目选择 updatedAt 最新（id 倒序兜底）的带草稿旧会话作为迁移草稿。
    let mut selected_drafts = std::collections::BTreeMap::new();
    for candidate in &candidates {
        if candidate.blank() {
            continue;
        }
        selected_drafts
            .entry(candidate.project_id.clone())
            .or_insert_with(|| candidate.id.clone());
    }
    let backup = write_backup(data_dir, &candidates, &selected_drafts)?;

    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let mut migrated_draft = 0usize;
    for (project, session_id) in &selected_drafts {
        let Some(candidate) = candidates.iter().find(|item| &item.id == session_id) else {
            continue;
        };
        let scope = draft_scope(project)?;
        let existing = tx
            .query_row(
                "SELECT value, updatedAt FROM setting_default WHERE scope=?1 AND key=?2",
                rusqlite::params![&scope, DRAFT_KEY],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let keep_existing = match &existing {
            Some((value, updated_at)) => value
                .as_deref()
                .and_then(|raw| serde_json::from_str::<NewSessionDraft>(raw).ok())
                .map(|draft| {
                    draft.has_content() && draft.revision.max(*updated_at) >= candidate.updated_at
                })
                .unwrap_or(false),
            None => false,
        };
        if keep_existing {
            continue;
        }
        let draft = NewSessionDraft {
            text: candidate.draft.clone(),
            refs: Vec::new(),
            atts: Vec::new(),
            runner: Some(if candidate.runner.as_deref() == Some("platform") {
                "platform".into()
            } else {
                "cli".into()
            }),
            cli_id: candidate.cli_id.clone(),
            provider_id: candidate.provider_id.clone(),
            model_id: candidate.model_id.clone(),
            effort: candidate.effort.clone(),
            permission_id: candidate.permission_mode.clone(),
            revision: 0,
        }
        .clean()?;
        let revision = now_ms().max(candidate.updated_at.saturating_add(1));
        let stored = NewSessionDraft { revision, ..draft };
        let value = serde_json::to_string(&stored).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,?3,?4)
             ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt",
            rusqlite::params![scope, DRAFT_KEY, value, revision],
        )
        .map_err(|e| e.to_string())?;
        migrated_draft += 1;
    }
    let mut removed_blank = 0usize;
    for candidate in &candidates {
        tx.execute("DELETE FROM session WHERE id=?1", [&candidate.id])
            .map_err(|e| format!("清理旧空白会话失败（{}）：{e}", candidate.id))?;
        if candidate.blank() {
            removed_blank += 1;
        }
        // 清理旧标题辅助记录（如果存在）；其余历史数据由备份保留。
        let _ = tx.execute(
            "DELETE FROM setting_default WHERE scope=?1 AND key IN ('chat.autoTitle.v1','chat.autoTitle.sidecar.v1','chat.autoTitle.backfill.v2')",
            [format!("session:{}", candidate.id)],
        );
    }
    write_marker(&tx, Some(&backup), removed_blank, migrated_draft, 0)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok((removed_blank, migrated_draft, 0, Some(backup)))
}

/// 从 CR-200 备份文件恢复旧会话行；仅允许备份目录下 cr200-blank-sessions-*.json。
/// 保持迁移标记不变，避免恢复旧空白后被下次启动再次清理；遇 id 冲突整批回滚。
pub(crate) fn restore_cr200_backup(conn: &Connection, path: &Path) -> Result<usize, String> {
    let name = path
        .file_name()
        .and_then(|item| item.to_str())
        .unwrap_or_default();
    if !name.starts_with(BACKUP_PREFIX) || !name.ends_with(".json") {
        return Err("只允许恢复 CR-200 旧会话备份文件".into());
    }
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取备份失败：{e}"))?;
    let json: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析备份失败：{e}"))?;
    let sessions = json
        .get("sessions")
        .and_then(|value| value.as_array())
        .ok_or("备份缺少 sessions 数组")?;
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let mut restored = 0usize;
    for item in sessions {
        let text = |key: &str| {
            item.get(key)
                .and_then(|value| value.as_str())
                .map(str::to_string)
        };
        let number = |key: &str| item.get(key).and_then(|value| value.as_i64());
        let id = text("id").ok_or("备份行缺少 id")?;
        let project_id = text("projectId");
        let title = text("title").unwrap_or_else(|| "新会话".into());
        let created_at = number("createdAt").unwrap_or_else(now_ms);
        let updated_at = number("updatedAt").unwrap_or(created_at);
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM session WHERE id=?1)",
                [&id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if exists {
            return Err(format!("恢复冲突：会话 {id} 已存在，整批未写入"));
        }
        tx.execute(
            "INSERT INTO session (id, projectId, serverId, title, cliId, providerId, modelId, effort, draft, unread, createdAt, updatedAt, featureId, featureTitle, featureSourceHash, sessionRole, nativeThreadRef, nativeBindingRevision, nativeConfirmedTurnId, pinnedAt, runner, permissionMode)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)",
            rusqlite::params![
                id,
                project_id,
                text("serverId"),
                title,
                text("cliId"),
                text("providerId"),
                text("modelId"),
                text("effort"),
                text("draft").unwrap_or_default(),
                text("unread"),
                created_at,
                updated_at,
                text("featureId"),
                text("featureTitle"),
                text("featureSourceHash"),
                text("sessionRole").unwrap_or_else(|| "ordinary".into()),
                text("nativeThreadRef"),
                number("nativeBindingRevision").unwrap_or(0),
                text("nativeConfirmedTurnId"),
                number("pinnedAt").unwrap_or(0),
                text("runner").unwrap_or_else(|| "cli".into()),
                text("permissionMode"),
            ],
        )
        .map_err(|e| format!("恢复会话 {id} 失败：{e}"))?;
        restored += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(restored)
}

/// 供命令层在提升事务外加载快照；保持返回类型与现有 session_get 一致。
pub(crate) fn load_promoted_session(conn: &Connection, id: &str) -> Result<SessionMeta, String> {
    super::load_session(conn, id)
}
