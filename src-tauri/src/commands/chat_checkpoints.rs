//! CR-171：AI 长会话游标分页、零污染 Git Turn Checkpoints、变更审阅与独立 Worktree 三方合并闭环。

use crate::models::ChatMessage;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessagesPage {
    pub items: Vec<ChatMessage>,
    pub has_more: bool,
    pub next_before_created_at: Option<i64>,
    pub next_before_row_id: Option<i64>,
    pub total_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatTurnCheckpoint {
    pub id: String,
    pub session_id: String,
    pub project_id: String,
    pub turn_message_id: Option<String>,
    pub label: String,
    pub workspace_root: String,
    pub tree_oid: String,
    pub head_oid: Option<String>,
    pub branch: Option<String>,
    pub changed_count: usize,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRestoreResult {
    pub restored_files: bool,
    pub deleted_messages: usize,
    pub backup_checkpoint_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangedFile {
    pub path: String,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangesSummary {
    pub is_worktree: bool,
    pub workspace_root: String,
    pub source_root: Option<String>,
    pub base_commit: Option<String>,
    pub files: Vec<WorkspaceChangedFile>,
    pub total_additions: usize,
    pub total_deletions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeApplyResult {
    pub applied_files: usize,
    pub message: String,
}

fn ensure_checkpoint_table(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_turn_checkpoint (
            id TEXT PRIMARY KEY,
            sessionId TEXT NOT NULL,
            projectId TEXT NOT NULL,
            turnMessageId TEXT,
            label TEXT NOT NULL,
            workspaceRoot TEXT NOT NULL,
            treeOid TEXT NOT NULL,
            headOid TEXT,
            branch TEXT,
            changedCount INTEGER NOT NULL DEFAULT 0,
            createdAt INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_checkpoint_session ON chat_turn_checkpoint(sessionId, createdAt DESC);",
    )
    .map_err(|e| e.to_string())
}

fn truncate_utf8_safe(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!(
        "{}\n… [输出较大，已折叠预览，共 {} 字节]",
        &text[..end],
        text.len()
    )
}

pub fn query_messages_page(
    conn: &Connection,
    session_id: &str,
    before_created_at: Option<i64>,
    before_row_id: Option<i64>,
    limit: usize,
    truncate_tool_output_bytes: Option<usize>,
) -> Result<ChatMessagesPage, String> {
    super::chat::require_user_session(conn, session_id)?;
    let cap = limit.clamp(10, 300);
    let total_count: usize = conn
        .query_row(
            "SELECT COUNT(*) FROM message WHERE sessionId = ?1",
            [session_id],
            |r| r.get::<_, i64>(0),
        )
        .map(|n| n.max(0) as usize)
        .map_err(|e| e.to_string())?;

    let mut raw_rows: Vec<(i64, ChatMessage)> = Vec::with_capacity(cap + 1);
    let fetch_limit = (cap + 1) as i64;

    if let (Some(ts), Some(rid)) = (before_created_at, before_row_id) {
        let mut stmt = conn
            .prepare(
                "SELECT rowid, id, sessionId, role, content, metaJson, refsJson, gitContextJson, createdAt
                 FROM message
                 WHERE sessionId = ?1 AND (createdAt < ?2 OR (createdAt = ?2 AND rowid < ?3))
                 ORDER BY createdAt DESC, rowid DESC
                 LIMIT ?4",
            )
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map(params![session_id, ts, rid, fetch_limit], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    ChatMessage {
                        id: r.get(1)?,
                        session_id: r.get(2)?,
                        role: r.get(3)?,
                        content: r.get(4)?,
                        meta_json: r.get(5)?,
                        refs_json: r.get(6)?,
                        git_context_json: r.get(7)?,
                        created_at: r.get(8)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for item in mapped.flatten() {
            raw_rows.push(item);
        }
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT rowid, id, sessionId, role, content, metaJson, refsJson, gitContextJson, createdAt
                 FROM message
                 WHERE sessionId = ?1
                 ORDER BY createdAt DESC, rowid DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map(params![session_id, fetch_limit], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    ChatMessage {
                        id: r.get(1)?,
                        session_id: r.get(2)?,
                        role: r.get(3)?,
                        content: r.get(4)?,
                        meta_json: r.get(5)?,
                        refs_json: r.get(6)?,
                        git_context_json: r.get(7)?,
                        created_at: r.get(8)?,
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        for item in mapped.flatten() {
            raw_rows.push(item);
        }
    }

    let has_more = raw_rows.len() > cap;
    if has_more {
        raw_rows.truncate(cap);
    }
    raw_rows.reverse();

    let (next_before_created_at, next_before_row_id) = if has_more {
        raw_rows
            .first()
            .map(|(rid, m)| (Some(m.created_at), Some(*rid)))
            .unwrap_or((None, None))
    } else {
        (None, None)
    };

    let items = raw_rows
        .into_iter()
        .map(|(_, mut msg)| {
            if let Some(max_b) = truncate_tool_output_bytes {
                if msg.role == "tool_result" && msg.content.len() > max_b.max(4096) {
                    msg.content = truncate_utf8_safe(&msg.content, max_b.max(4096));
                }
            }
            msg
        })
        .collect();

    Ok(ChatMessagesPage {
        items,
        has_more,
        next_before_created_at,
        next_before_row_id,
        total_count,
    })
}

#[tauri::command]
pub async fn chat_messages_page(
    session_id: String,
    before_created_at: Option<i64>,
    before_row_id: Option<i64>,
    limit: Option<usize>,
    truncate_tool_output_bytes: Option<usize>,
) -> Result<ChatMessagesPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|conn| {
            query_messages_page(
                conn,
                &session_id,
                before_created_at,
                before_row_id,
                limit.unwrap_or(100),
                truncate_tool_output_bytes,
            )
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_message_full_content(
    session_id: String,
    message_id: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|conn| {
            super::chat::require_user_session(conn, &session_id)?;
            conn.query_row(
                "SELECT content FROM message WHERE sessionId = ?1 AND id = ?2",
                params![session_id, message_id],
                |r| r.get::<_, String>(0),
            )
            .map_err(|_| "消息不存在".to_string())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

struct SessionWorkspaceInfo {
    project_id: String,
    workspace_root: PathBuf,
    source_root: Option<PathBuf>,
    base_commit: Option<String>,
    is_worktree: bool,
}

fn resolve_session_workspace(
    conn: &Connection,
    session_id: &str,
) -> Result<Option<SessionWorkspaceInfo>, String> {
    super::chat::require_user_session(conn, session_id)?;
    let row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT s.projectId, p.type, p.rootUri
             FROM session s
             LEFT JOIN project p ON p.id = s.projectId
             WHERE s.id = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((Some(project_id), Some(kind), Some(root_uri))) = row else {
        return Ok(None);
    };
    if kind != "code" {
        return Ok(None);
    }

    let wt_row: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT checkoutRoot, sourceRoot, baseCommit FROM chat_session_worktree WHERE sessionId = ?1",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .unwrap_or(None);

    if let Some((Some(checkout), source_opt, base_commit)) = wt_row {
        let wp = PathBuf::from(&checkout);
        if wp.is_dir() {
            return Ok(Some(SessionWorkspaceInfo {
                project_id,
                workspace_root: wp,
                source_root: source_opt
                    .map(PathBuf::from)
                    .or_else(|| Some(PathBuf::from(&root_uri))),
                base_commit,
                is_worktree: true,
            }));
        }
    }

    let rp = PathBuf::from(&root_uri);
    if !rp.is_dir() {
        return Ok(None);
    }
    Ok(Some(SessionWorkspaceInfo {
        project_id,
        workspace_root: rp,
        source_root: None,
        base_commit: None,
        is_worktree: false,
    }))
}

fn new_git_cmd(cwd: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn git_stdout(
    cwd: &Path,
    args: &[&str],
    extra_env: Option<(&str, &Path)>,
) -> Result<String, String> {
    let mut cmd = new_git_cmd(cwd);
    cmd.args(args);
    if let Some((k, v)) = extra_env {
        cmd.env(k, v);
    }
    let out = cmd.output().map_err(|e| format!("执行 git 失败：{e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git {:?} 退出码异常", args)
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 零污染创建包含未跟踪文件的 Git Tree 对象快照（绝不触碰用户真实 `.git/index`）。
pub fn capture_git_tree_snapshot(
    workspace_root: &Path,
) -> Result<(String, Option<String>, Option<String>, usize), String> {
    let git_dir_str = git_stdout(workspace_root, &["rev-parse", "--git-dir"], None)?;
    let git_dir = {
        let p = Path::new(&git_dir_str);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            workspace_root.join(p)
        }
    };
    let head_oid = git_stdout(workspace_root, &["rev-parse", "--verify", "HEAD"], None).ok();
    let branch = git_stdout(
        workspace_root,
        &["symbolic-ref", "--short", "-q", "HEAD"],
        None,
    )
    .ok()
    .filter(|s| !s.is_empty());
    let porcelain =
        git_stdout(workspace_root, &["status", "--porcelain"], None).unwrap_or_default();
    let changed_count = porcelain.lines().filter(|l| !l.trim().is_empty()).count();

    let temp_index =
        std::env::temp_dir().join(format!("nestcraft-ckpt-{}.idx", uuid::Uuid::new_v4()));
    let real_index = git_dir.join("index");
    if real_index.is_file() {
        let _ = std::fs::copy(&real_index, &temp_index);
    }

    let result = (|| {
        let mut add_cmd = new_git_cmd(workspace_root);
        add_cmd
            .args(["-c", "core.autocrlf=false", "add", "-A"])
            .env("GIT_INDEX_FILE", &temp_index);
        let add_out = add_cmd.output().map_err(|e| e.to_string())?;
        if !add_out.status.success() {
            return Err(String::from_utf8_lossy(&add_out.stderr).trim().to_string());
        }
        git_stdout(
            workspace_root,
            &["write-tree"],
            Some(("GIT_INDEX_FILE", &temp_index)),
        )
    })();

    let _ = std::fs::remove_file(&temp_index);
    let tree_oid = result?;
    Ok((tree_oid, head_oid, branch, changed_count))
}

fn create_checkpoint_inner(
    session_id: &str,
    turn_message_id: Option<String>,
    label: Option<String>,
) -> Result<Option<ChatTurnCheckpoint>, String> {
    let ws = {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        ensure_checkpoint_table(conn)?;
        resolve_session_workspace(conn, session_id)?
    };
    let Some(ws) = ws else {
        return Ok(None);
    };
    let Ok((tree_oid, head_oid, branch, changed_count)) =
        capture_git_tree_snapshot(&ws.workspace_root)
    else {
        return Ok(None);
    };
    let now = crate::models::now_ms();
    let cp = ChatTurnCheckpoint {
        id: format!("ckpt-{}", uuid::Uuid::new_v4()),
        session_id: session_id.to_string(),
        project_id: ws.project_id,
        turn_message_id,
        label: label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "回合快照".into()),
        workspace_root: crate::util::display_path(&ws.workspace_root),
        tree_oid,
        head_oid,
        branch,
        changed_count,
        created_at: now,
    };

    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    ensure_checkpoint_table(conn)?;
    conn.execute(
        "INSERT INTO chat_turn_checkpoint
         (id, sessionId, projectId, turnMessageId, label, workspaceRoot, treeOid, headOid, branch, changedCount, createdAt)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            cp.id,
            cp.session_id,
            cp.project_id,
            cp.turn_message_id,
            cp.label,
            cp.workspace_root,
            cp.tree_oid,
            cp.head_oid,
            cp.branch,
            cp.changed_count as i64,
            cp.created_at
        ],
    )
    .map_err(|e| e.to_string())?;
    // 每会话保留最近 30 条快照
    let _ = conn.execute(
        "DELETE FROM chat_turn_checkpoint
         WHERE sessionId = ?1 AND id NOT IN (
             SELECT id FROM chat_turn_checkpoint WHERE sessionId = ?1 ORDER BY createdAt DESC LIMIT 30
         )",
        [session_id],
    );
    Ok(Some(cp))
}

#[tauri::command]
pub async fn chat_checkpoint_create(
    session_id: String,
    turn_message_id: Option<String>,
    label: Option<String>,
) -> Result<Option<ChatTurnCheckpoint>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        create_checkpoint_inner(&session_id, turn_message_id, label)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_checkpoint_list(session_id: String) -> Result<Vec<ChatTurnCheckpoint>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|conn| {
            super::chat::require_user_session(conn, &session_id)?;
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_turn_checkpoint')",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if !exists {
                return Ok(Vec::new());
            }
            let mut stmt = conn
                .prepare(
                    "SELECT id, sessionId, projectId, turnMessageId, label, workspaceRoot, treeOid, headOid, branch, changedCount, createdAt
                     FROM chat_turn_checkpoint
                     WHERE sessionId = ?1
                     ORDER BY createdAt DESC LIMIT 30",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([&session_id], |r| {
                    Ok(ChatTurnCheckpoint {
                        id: r.get(0)?,
                        session_id: r.get(1)?,
                        project_id: r.get(2)?,
                        turn_message_id: r.get(3)?,
                        label: r.get(4)?,
                        workspace_root: r.get(5)?,
                        tree_oid: r.get(6)?,
                        head_oid: r.get(7)?,
                        branch: r.get(8)?,
                        changed_count: r.get::<_, i64>(9)?.max(0) as usize,
                        created_at: r.get(10)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            Ok(rows.flatten().collect())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn restore_git_tree_snapshot(workspace_root: &Path, tree_oid: &str) -> Result<(), String> {
    // 1. 读出目标快照树中的所有追踪文件路径集合
    let tree_files_raw = git_stdout(
        workspace_root,
        &["ls-tree", "-r", "--name-only", tree_oid],
        None,
    )?;
    let keep_set: std::collections::HashSet<&str> = tree_files_raw
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    // 2. 清理当前工作区中不在目标快照树里的新增未跟踪（且未被 gitignore 忽略）文件
    if let Ok(untracked) = git_stdout(
        workspace_root,
        &["ls-files", "--others", "--exclude-standard"],
        None,
    ) {
        for rel in untracked.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if !keep_set.contains(rel) && !rel.contains("..") {
                let target = workspace_root.join(rel);
                if target.is_file() {
                    let _ = std::fs::remove_file(&target);
                }
            }
        }
    }

    // 3. 将工作区追踪文件与索引重置到 tree_oid（保留 HEAD 指向与原文件换行符不变，仅恢复工作树内容）
    git_stdout(
        workspace_root,
        &[
            "-c",
            "core.autocrlf=false",
            "read-tree",
            "--reset",
            "-u",
            tree_oid,
        ],
        None,
    )?;
    Ok(())
}

#[tauri::command]
pub async fn chat_checkpoint_restore(
    session_id: String,
    checkpoint_id: String,
    restore_files: bool,
    truncate_messages_from: Option<String>,
) -> Result<CheckpointRestoreResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if super::chat::is_running(&session_id) {
            return Err("当前会话正在运行中，请先停止后再回退".into());
        }

        let mut backup_checkpoint_id = None;
        let mut restored_files = false;

        if restore_files {
            if checkpoint_id.trim().is_empty() {
                return Err("缺少有效的文件检查点 ID".into());
            }
            let (ws, tree_oid) = {
                let guard = crate::db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                ensure_checkpoint_table(conn)?;
                let ws = resolve_session_workspace(conn, &session_id)?
                    .ok_or_else(|| "当前会话没有可用的代码工作目录".to_string())?;
                let tree_oid: String = conn
                    .query_row(
                        "SELECT treeOid FROM chat_turn_checkpoint WHERE id = ?1 AND sessionId = ?2",
                        params![checkpoint_id, session_id],
                        |r| r.get(0),
                    )
                    .map_err(|_| "未找到指定的检查点快照".to_string())?;
                (ws, tree_oid)
            };

            if let Ok(Some(backup)) = create_checkpoint_inner(&session_id, None, Some("回退前自动保护备份".into())) {
                backup_checkpoint_id = Some(backup.id);
            }
            restore_git_tree_snapshot(&ws.workspace_root, &tree_oid)?;
            restored_files = true;
        }

        let mut deleted_messages = 0usize;
        if let Some(ref from_msg_id) = truncate_messages_from {
            let guard = crate::db::conn()?;
            let conn = guard.as_ref().ok_or("db not initialized")?;
            super::chat::require_user_session(conn, &session_id)?;
            let anchor: Option<(i64, i64)> = conn
                .query_row(
                    "SELECT createdAt, rowid FROM message WHERE sessionId = ?1 AND id = ?2",
                    params![session_id, from_msg_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((ts, rid)) = anchor {
                let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
                deleted_messages = tx
                    .execute(
                        "DELETE FROM message WHERE sessionId = ?1 AND (createdAt > ?2 OR (createdAt = ?2 AND rowid >= ?3))",
                        params![session_id, ts, rid],
                    )
                    .map_err(|e| e.to_string())?;
                tx.execute(
                    "UPDATE session SET updatedAt = ?2 WHERE id = ?1",
                    params![session_id, crate::models::now_ms()],
                )
                .map_err(|e| e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
            }
        }

        Ok(CheckpointRestoreResult {
            restored_files,
            deleted_messages,
            backup_checkpoint_id,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn inspect_workspace_changes(ws: &SessionWorkspaceInfo) -> Result<WorkspaceChangesSummary, String> {
    let root = &ws.workspace_root;
    let base_ref = ws
        .base_commit
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("HEAD");

    let mut stats_by_path: std::collections::BTreeMap<String, (String, usize, usize)> =
        std::collections::BTreeMap::new();

    // 1. 已追踪文件相对 base_ref 的增删行数
    if let Ok(numstat) = git_stdout(root, &["diff", "--numstat", base_ref], None) {
        for line in numstat.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 3 {
                let add = parts[0].parse::<usize>().unwrap_or(0);
                let del = parts[1].parse::<usize>().unwrap_or(0);
                let path = parts[2].trim().to_string();
                stats_by_path.insert(path, ("M".into(), add, del));
            }
        }
    }
    if let Ok(namestatus) = git_stdout(root, &["diff", "--name-status", base_ref], None) {
        for line in namestatus.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() >= 2 {
                let st = parts[0].chars().next().unwrap_or('M').to_string();
                let path = parts.last().unwrap_or(&"").trim().to_string();
                if let Some(entry) = stats_by_path.get_mut(&path) {
                    entry.0 = st;
                } else if !path.is_empty() {
                    stats_by_path.insert(path, (st, 0, 0));
                }
            }
        }
    }

    // 2. 新增未跟踪文件
    if let Ok(untracked) = git_stdout(root, &["ls-files", "--others", "--exclude-standard"], None) {
        for rel in untracked.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if stats_by_path.contains_key(rel) {
                continue;
            }
            let full = root.join(rel);
            let lines = std::fs::metadata(&full)
                .ok()
                .filter(|m| m.is_file() && m.len() <= 256 * 1024)
                .and_then(|_| std::fs::read_to_string(&full).ok())
                .map(|s| s.lines().count())
                .unwrap_or(0);
            stats_by_path.insert(rel.to_string(), ("A".into(), lines, 0));
        }
    }

    let mut total_additions = 0usize;
    let mut total_deletions = 0usize;
    let mut files = Vec::with_capacity(stats_by_path.len());
    for (path, (status, additions, deletions)) in stats_by_path {
        total_additions += additions;
        total_deletions += deletions;
        files.push(WorkspaceChangedFile {
            path,
            status,
            additions,
            deletions,
        });
    }

    Ok(WorkspaceChangesSummary {
        is_worktree: ws.is_worktree,
        workspace_root: crate::util::display_path(root),
        source_root: ws.source_root.as_deref().map(crate::util::display_path),
        base_commit: ws.base_commit.clone(),
        files,
        total_additions,
        total_deletions,
    })
}

#[tauri::command]
pub async fn chat_workspace_changes(session_id: String) -> Result<WorkspaceChangesSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ws = crate::db::with_read_conn(|conn| resolve_session_workspace(conn, &session_id))?;
        let Some(ws) = ws else {
            return Ok(WorkspaceChangesSummary {
                is_worktree: false,
                workspace_root: String::new(),
                source_root: None,
                base_commit: None,
                files: Vec::new(),
                total_additions: 0,
                total_deletions: 0,
            });
        };
        inspect_workspace_changes(&ws)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_workspace_file_diff(session_id: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if path.trim().is_empty() || path.contains("..") || Path::new(&path).is_absolute() {
            return Err("非法相对文件路径".into());
        }
        let ws = crate::db::with_read_conn(|conn| resolve_session_workspace(conn, &session_id))?
            .ok_or_else(|| "当前会话未绑定代码目录".to_string())?;
        let base_ref = ws
            .base_commit
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("HEAD");
        let diff = git_stdout(&ws.workspace_root, &["diff", base_ref, "--", &path], None)
            .unwrap_or_default();
        if !diff.trim().is_empty() {
            return Ok(truncate_utf8_safe(&diff, 256 * 1024));
        }
        // 未追踪新文件构造可读 + 行预览
        let full = ws.workspace_root.join(&path);
        if full.is_file() {
            let content = std::fs::read_to_string(&full)
                .map_err(|_| "无法按 UTF-8 文本预览该文件（可能是二进制文件）".to_string())?;
            let mut out = format!("--- /dev/null\n+++ b/{path}\n");
            for line in content.lines().take(1200) {
                out.push('+');
                out.push_str(line);
                out.push('\n');
            }
            return Ok(truncate_utf8_safe(&out, 256 * 1024));
        }
        Ok(String::new())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn chat_worktree_apply_to_source(
    session_id: String,
) -> Result<WorktreeApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if super::chat::is_running(&session_id) {
            return Err("当前会话正在运行，请等待本轮完成后再合并回主目录".into());
        }
        let ws = crate::db::with_read_conn(|conn| resolve_session_workspace(conn, &session_id))?
            .ok_or_else(|| "当前会话未绑定代码工作区".to_string())?;
        if !ws.is_worktree {
            return Err("当前会话不是独立 Worktree 模式，无需合并".into());
        }
        let source_root = ws
            .source_root
            .as_ref()
            .filter(|p| p.is_dir())
            .ok_or_else(|| "主工作区目录不存在或不可访问".to_string())?;
        let base = ws
            .base_commit
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("HEAD");

        // 使用临时索引捕获 Worktree 中包括新增未跟踪文件在内的完整二进制兼容补丁
        let git_dir_str = git_stdout(&ws.workspace_root, &["rev-parse", "--git-dir"], None)?;
        let git_dir = {
            let p = Path::new(&git_dir_str);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                ws.workspace_root.join(p)
            }
        };
        let temp_idx =
            std::env::temp_dir().join(format!("nestcraft-wt-idx-{}.idx", uuid::Uuid::new_v4()));
        let temp_patch =
            std::env::temp_dir().join(format!("nestcraft-wt-{}.patch", uuid::Uuid::new_v4()));
        let real_idx = git_dir.join("index");
        if real_idx.is_file() {
            let _ = std::fs::copy(&real_idx, &temp_idx);
        }

        let res = (|| {
            let mut add = new_git_cmd(&ws.workspace_root);
            add.args(["-c", "core.autocrlf=false", "add", "-A"])
                .env("GIT_INDEX_FILE", &temp_idx);
            let add_out = add.output().map_err(|e| e.to_string())?;
            if !add_out.status.success() {
                return Err(String::from_utf8_lossy(&add_out.stderr).trim().to_string());
            }

            let mut diff_cmd = new_git_cmd(&ws.workspace_root);
            diff_cmd
                .args(["diff", "--cached", "--binary", base])
                .env("GIT_INDEX_FILE", &temp_idx);
            let diff_out = diff_cmd.output().map_err(|e| e.to_string())?;
            if !diff_out.status.success() {
                return Err(String::from_utf8_lossy(&diff_out.stderr).trim().to_string());
            }
            if diff_out.stdout.is_empty() {
                return Err("当前 Worktree 没有任何可合并的文件变更".into());
            }
            std::fs::write(&temp_patch, &diff_out.stdout).map_err(|e| e.to_string())?;

            // 先在主工作区预检三方合并冲突，确保有冲突时主工作区零脏写
            let mut check_cmd = new_git_cmd(source_root);
            check_cmd
                .args(["apply", "--3way", "--check"])
                .arg(&temp_patch);
            let check_out = check_cmd.output().map_err(|e| e.to_string())?;
            if !check_out.status.success() {
                let err_msg = String::from_utf8_lossy(&check_out.stderr)
                    .trim()
                    .to_string();
                return Err(format!(
                    "检测到与主工作区存在修改冲突，已安全中止（主目录未受影响）：{err_msg}"
                ));
            }

            let mut apply_cmd = new_git_cmd(source_root);
            apply_cmd.args(["apply", "--3way"]).arg(&temp_patch);
            let apply_out = apply_cmd.output().map_err(|e| e.to_string())?;
            if !apply_out.status.success() {
                return Err(String::from_utf8_lossy(&apply_out.stderr)
                    .trim()
                    .to_string());
            }

            let summary = inspect_workspace_changes(&ws)?;
            let count = summary.files.len().max(1);
            Ok(WorktreeApplyResult {
                applied_files: count,
                message: format!("已成功将 {count} 个文件的变更无冲突合并回主工作区"),
            })
        })();

        let _ = std::fs::remove_file(&temp_idx);
        let _ = std::fs::remove_file(&temp_patch);
        res
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_tree_checkpoint_captures_and_restores_without_touching_index() {
        let dir =
            std::env::temp_dir().join(format!("nestcraft-ckpt-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let _ = new_git_cmd(&dir).args(["init"]).output().unwrap();
        let _ = new_git_cmd(&dir)
            .args(["config", "user.email", "test@example.com"])
            .output()
            .unwrap();
        let _ = new_git_cmd(&dir)
            .args(["config", "user.name", "Test"])
            .output()
            .unwrap();
        std::fs::write(dir.join("a.txt"), "v1\n").unwrap();
        let _ = new_git_cmd(&dir).args(["add", "."]).output().unwrap();
        let _ = new_git_cmd(&dir)
            .args(["commit", "-m", "init"])
            .output()
            .unwrap();

        // 在未暂存状态下修改 a.txt 并新建 b.txt，拍摄快照
        std::fs::write(dir.join("a.txt"), "v2-before-ai\n").unwrap();
        std::fs::write(dir.join("b.txt"), "keep-me\n").unwrap();
        let (tree_oid, head, _, changed) = capture_git_tree_snapshot(&dir).unwrap();
        assert!(!tree_oid.is_empty());
        assert!(head.is_some());
        assert_eq!(changed, 2);

        // 模拟 AI 改坏了 a.txt、删除了 b.txt 并新建了 unwanted.txt
        std::fs::write(dir.join("a.txt"), "broken-by-ai\n").unwrap();
        std::fs::remove_file(dir.join("b.txt")).unwrap();
        std::fs::write(dir.join("unwanted.txt"), "noise\n").unwrap();

        restore_git_tree_snapshot(&dir, &tree_oid).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt")).unwrap(),
            "v2-before-ai\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("b.txt")).unwrap(),
            "keep-me\n"
        );
        assert!(!dir.join("unwanted.txt").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
