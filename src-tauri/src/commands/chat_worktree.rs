//! CR-145：会话归属不变，宿主单独创建并核验执行目录。
use crate::{
    db,
    models::{new_id, SessionMeta},
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
    time::Duration,
};
use tauri::Manager;

const INELIGIBLE: &str = "只有本地编码项目的普通会话可以使用 Worktree。";
const USED: &str = "已开始的会话不能切换工作区，请新建会话。";
const NO_HEAD: &str = "项目需要至少一条 Git 提交。";
const INVALID: &str = "会话的 Worktree 已失效，请恢复原目录或新建会话。";
const CREATE_FAILED: &str = "无法创建 Worktree。请检查 Git 仓库及目录权限后重试。";
const MODE_CHANGED: &str = "会话工作区设置已变化，请检查后重新发送。";

pub(crate) fn migrate(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_session_worktree (
            sessionId TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
            placementId TEXT NOT NULL UNIQUE,
            sourceRoot TEXT NOT NULL,
            checkoutRoot TEXT, cwd TEXT, gitDir TEXT, commonDir TEXT, baseCommit TEXT,
            CHECK ((checkoutRoot IS NULL AND cwd IS NULL AND gitDir IS NULL AND commonDir IS NULL AND baseCommit IS NULL)
                OR (checkoutRoot IS NOT NULL AND cwd IS NOT NULL AND gitDir IS NOT NULL AND commonDir IS NOT NULL AND baseCommit IS NOT NULL))
        );",
    ).map_err(|error| error.to_string())
}

#[derive(Clone, Debug)]
struct Placement {
    id: String,
    source: PathBuf,
    binding: Option<Binding>,
}

#[derive(Clone, Debug)]
pub(crate) struct Binding {
    source: PathBuf,
    checkout: PathBuf,
    cwd: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
    commit: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStatus {
    state: &'static str,
    can_change: bool,
    path: Option<String>,
    base_commit: Option<String>,
    reason: Option<&'static str>,
}

fn status(state: &'static str, can_change: bool, reason: Option<&'static str>) -> WorktreeStatus {
    WorktreeStatus {
        state,
        can_change,
        path: None,
        base_commit: None,
        reason,
    }
}

fn placement(conn: &Connection, session: &str) -> Result<Option<Placement>, String> {
    // Old read-only fixture/consumer databases without this additive table have no chat worktrees.
    let has_table: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='chat_session_worktree')", [], |r| r.get(0),
    ).map_err(|error| error.to_string())?;
    if !has_table {
        return Ok(None);
    }
    conn.query_row(
        "SELECT placementId,sourceRoot,checkoutRoot,cwd,gitDir,commonDir,baseCommit FROM chat_session_worktree WHERE sessionId=?1",
        [session], |row| {
            let source = PathBuf::from(row.get::<_, String>(1)?);
            let binding = match row.get::<_, Option<String>>(2)? {
                Some(checkout) => Some(Binding {
                    source: source.clone(), checkout: checkout.into(), cwd: PathBuf::from(row.get::<_, String>(3)?),
                    git_dir: PathBuf::from(row.get::<_, String>(4)?), common_dir: PathBuf::from(row.get::<_, String>(5)?),
                    commit: row.get(6)?,
                }),
                None => None,
            };
            Ok(Placement { id: row.get(0)?, source, binding })
        },
    ).optional().map_err(|error| error.to_string())
}

pub(crate) fn selected(conn: &Connection, session: &str) -> Result<bool, String> {
    Ok(placement(conn, session)?.is_some())
}

fn eligible_root(conn: &Connection, project: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT rootUri FROM project WHERE id=?1 AND type='code'",
        [project],
        |r| r.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn session_root(
    conn: &Connection,
    session: &str,
    project: &str,
) -> Result<(Option<String>, bool), String> {
    conn.query_row(
        "SELECT p.rootUri, s.nativeThreadRef IS NULL AND s.nativeConfirmedTurnId IS NULL
          AND NOT EXISTS(SELECT 1 FROM message m WHERE m.sessionId=s.id)
          AND NOT EXISTS(SELECT 1 FROM execution_session_turn t WHERE t.sessionId=s.id)
         FROM session s JOIN project p ON p.id=s.projectId AND p.type='code'
         WHERE s.id=?1 AND s.projectId=?2 AND s.serverId IS NULL AND s.sessionRole='ordinary' AND s.featureId IS NULL",
        params![session, project], |row| Ok((Some(row.get(0)?), row.get(1)?)),
    ).optional().map(|row| row.unwrap_or((None, false))).map_err(|error| error.to_string())
}

fn directory(path: &Path) -> Option<PathBuf> {
    path.canonicalize()
        .ok()
        .filter(|resolved| resolved.is_dir())
}

fn friendly(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
}

fn pointer(path: &Path, prefix: &str) -> Option<PathBuf> {
    // Git metadata must be a small, ordinary file. Never follow a substituted symlink.
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 8192 {
        return None;
    }
    let mut text = String::new();
    fs::File::open(path)
        .ok()?
        .take(8193)
        .read_to_string(&mut text)
        .ok()?;
    let value = text.trim_end_matches(['\r', '\n']).strip_prefix(prefix)?;
    if value.is_empty() || value.contains(['\r', '\n', '\0']) {
        return None;
    }
    path.parent()?.join(value).canonicalize().ok()
}

impl Binding {
    pub(crate) fn cwd(&self) -> &Path {
        &self.cwd
    }
    pub(crate) fn source(&self) -> &Path {
        &self.source
    }
    pub(crate) fn display_cwd(&self) -> String {
        friendly(&self.cwd)
    }

    fn verify(&self, current_source: &str) -> Result<(), String> {
        let dot_git = self.checkout.join(".git");
        if directory(Path::new(current_source)).as_ref() != Some(&self.source)
            || directory(&self.checkout).as_ref() != Some(&self.checkout)
            || !self.cwd.starts_with(&self.checkout)
            || directory(&self.cwd).as_ref() != Some(&self.cwd)
            || !self
                .git_dir
                .parent()
                .is_some_and(|parent| parent == self.common_dir.join("worktrees"))
            || pointer(&dot_git, "gitdir: ").as_ref() != Some(&self.git_dir)
            || pointer(&self.git_dir.join("gitdir"), "").as_ref() != Some(&dot_git)
            || pointer(&self.git_dir.join("commondir"), "").as_ref() != Some(&self.common_dir)
            || !self.git_dir.join("HEAD").is_file()
        {
            return Err(INVALID.into());
        }
        Ok(())
    }

    fn view(&self, source: &str) -> WorktreeStatus {
        let ready = self.verify(source).is_ok();
        WorktreeStatus {
            state: if ready { "ready" } else { "missing" },
            can_change: false,
            path: Some(self.display_cwd()),
            base_commit: Some(self.commit.clone()),
            reason: (!ready).then_some(INVALID),
        }
    }

    /// Rebase an explicit editor reference, without reading its source-checkout contents.
    pub(crate) fn reference_path(&self, raw: &str) -> Result<PathBuf, String> {
        let path = Path::new(raw);
        let display = friendly(&self.source);
        let cwd_display = friendly(&self.cwd);
        let relative = if path.is_absolute() {
            path.strip_prefix(&self.cwd)
                .or_else(|_| path.strip_prefix(&cwd_display))
                .or_else(|_| path.strip_prefix(&self.source))
                .or_else(|_| path.strip_prefix(&display))
                .map_err(|_| "文件引用不在当前会话工作区内")?
        } else {
            path
        };
        if relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_) | Component::CurDir))
        {
            return Err("文件引用不在当前会话工作区内".into());
        }
        Ok(self.cwd.join(relative))
    }
}

async fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = tokio::process::Command::new(crate::util::resolve_command("git"));
    // Inherited Git variables must not silently redirect worktree operations to another checkout/index.
    for key in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_CONFIG_PARAMETERS",
        "GIT_CONFIG_COUNT",
    ] {
        command.env_remove(key);
    }
    #[cfg(windows)]
    {
        command.creation_flags(0x08000000);
    }
    let output = tokio::time::timeout(
        Duration::from_secs(180),
        command
            .current_dir(repo)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .args([
                "-c",
                if cfg!(windows) {
                    "core.hooksPath=NUL"
                } else {
                    "core.hooksPath=/dev/null"
                },
                "-c",
                "worktree.useRelativePaths=false",
            ])
            .args(args)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| "Git 命令超时".to_string())?
    .map_err(|_| "无法启动 Git".to_string())?;
    if !output.status.success() {
        return Err("Git 命令未成功".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "Git 返回了无法识别的路径".into())
}

struct Repo {
    source: PathBuf,
    top: PathBuf,
    common_dir: PathBuf,
    commit: String,
}

impl Repo {
    async fn inspect(source: &Path) -> Result<Self, String> {
        let source = directory(source).ok_or(NO_HEAD)?;
        let top = git(
            &source,
            &["rev-parse", "--path-format=absolute", "--show-toplevel"],
        )
        .await
        .map_err(|_| NO_HEAD)?;
        let common_dir = git(
            &source,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await
        .map_err(|_| NO_HEAD)?;
        let commit = git(&source, &["rev-parse", "--verify", "HEAD^{commit}"])
            .await
            .map_err(|_| NO_HEAD)?;
        let top = directory(Path::new(top.trim_end_matches(['\r', '\n']))).ok_or(NO_HEAD)?;
        let common_dir =
            directory(Path::new(common_dir.trim_end_matches(['\r', '\n']))).ok_or(NO_HEAD)?;
        let commit = commit.trim().to_owned();
        if !source.starts_with(&top)
            || !matches!(commit.len(), 40 | 64)
            || !commit.bytes().all(|ch| ch.is_ascii_hexdigit())
        {
            return Err(NO_HEAD.into());
        }
        Ok(Self {
            source,
            top,
            common_dir,
            commit,
        })
    }

    async fn checkout(
        &self,
        storage: &Path,
        private_data: Option<&Path>,
    ) -> Result<Binding, String> {
        // Do not create worktrees inside the primary checkout or inside the application's private data root.
        // Check the nearest existing ancestor before making even the storage directory.
        let parent = storage
            .ancestors()
            .find_map(directory)
            .ok_or(CREATE_FAILED)?;
        if parent.starts_with(&self.top)
            || private_data.is_some_and(|data| parent.starts_with(data))
        {
            return Err(CREATE_FAILED.into());
        }
        fs::create_dir_all(storage).map_err(|_| CREATE_FAILED)?;
        let storage = directory(storage).ok_or(CREATE_FAILED)?;
        if storage.starts_with(&self.top)
            || private_data.is_some_and(|data| storage.starts_with(data))
        {
            return Err(CREATE_FAILED.into());
        }
        let slot = storage.join(new_id("wt"));
        fs::create_dir(&slot).map_err(|_| CREATE_FAILED)?;
        let checkout = slot.join("checkout");
        let suffix = self
            .source
            .strip_prefix(&self.top)
            .map_err(|_| CREATE_FAILED)?;
        let checkout_arg = friendly(&checkout);
        if git(
            &self.top,
            &[
                "worktree",
                "add",
                "--detach",
                "--no-guess-remote",
                "--",
                &checkout_arg,
                &self.commit,
            ],
        )
        .await
        .is_err()
        {
            // Only remove the empty slot. Git may have left a checkout for manual recovery.
            let _ = fs::remove_dir(&slot);
            return Err(CREATE_FAILED.into());
        }
        let git_dir = pointer(&checkout.join(".git"), "gitdir: ").ok_or(CREATE_FAILED)?;
        let binding = Binding {
            source: self.source.clone(),
            cwd: checkout.join(suffix),
            checkout,
            git_dir,
            common_dir: self.common_dir.clone(),
            commit: self.commit.clone(),
        };
        if binding.verify(&friendly(&self.source)).is_err() {
            self.remove_unused(&binding).await;
            return Err(CREATE_FAILED.into());
        }
        Ok(binding)
    }

    async fn remove_unused(&self, binding: &Binding) {
        // This checkout has never been admitted to a turn. Validate the reciprocal Git pointer;
        // use non-forced removal so any unexpected dirty/untracked content remains intact.
        if pointer(&binding.checkout.join(".git"), "gitdir: ").as_ref() == Some(&binding.git_dir)
            && pointer(&binding.git_dir.join("gitdir"), "").as_ref()
                == Some(&binding.checkout.join(".git"))
            && pointer(&binding.git_dir.join("commondir"), "").as_ref() == Some(&self.common_dir)
        {
            let path = friendly(&binding.checkout);
            if git(&self.top, &["worktree", "remove", "--", &path])
                .await
                .is_ok()
            {
                if let Some(slot) = binding.checkout.parent() {
                    let _ = fs::remove_dir(slot);
                }
            }
        }
    }
}

fn check_mode(current: Option<&Placement>, expected: Option<bool>) -> Result<(), String> {
    if expected.is_some_and(|value| value != current.is_some()) {
        return Err(MODE_CHANGED.into());
    }
    Ok(())
}

/// Shared by the three dispatch paths, after reserving their ordinary per-session turn.
pub(crate) async fn prepare(
    app: &tauri::AppHandle,
    session: &SessionMeta,
    expected: Option<bool>,
) -> Result<Option<Binding>, String> {
    let (current, source) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let current = placement(conn, &session.id)?;
        check_mode(current.as_ref(), expected)?;
        let Some(current) = current else {
            return Ok(None);
        };
        let project = session.project_id.as_deref().ok_or(INELIGIBLE)?;
        let source = session_root(conn, &session.id, project)?
            .0
            .ok_or(INELIGIBLE)?;
        (current, source)
    };
    if let Some(binding) = current.binding {
        binding.verify(&source)?;
        return Ok(Some(binding));
    }
    if directory(Path::new(&source)).as_ref() != Some(&current.source) {
        return Err(INVALID.into());
    }
    let repo = Repo::inspect(&current.source).await?;
    let private_data = directory(&crate::storage_layout::active_root()?);
    let area = if crate::storage_layout::StartupMode::from_env().is_smoke() {
        // A copied smoke executable must never use the installed app's worktree area.
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
            .ok_or(CREATE_FAILED)?
    } else {
        app.path().app_local_data_dir().map_err(|_| CREATE_FAILED)?
    }
    .join("chat-worktrees");
    let binding = repo.checkout(&area, private_data.as_deref()).await?;
    let published = (|| {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let project = session.project_id.as_deref().ok_or(INELIGIBLE)?;
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let (src, empty) = session_root(&tx, &session.id, project)?;
        if !empty {
            return Err(USED.into());
        }
        binding.verify(&src.ok_or(INELIGIBLE)?)?;
        publish(&tx, &session.id, &current.id, &binding)?;
        tx.commit().map_err(|error| error.to_string())
    })();
    if let Err(error) = published {
        if error == MODE_CHANGED || error == USED || error == INELIGIBLE || error == INVALID {
            repo.remove_unused(&binding).await;
        }
        return Err(error);
    }
    Ok(Some(binding))
}

fn publish(
    conn: &Connection,
    session: &str,
    placement: &str,
    binding: &Binding,
) -> Result<(), String> {
    let changed = conn.execute(
        "UPDATE chat_session_worktree SET checkoutRoot=?3,cwd=?4,gitDir=?5,commonDir=?6,baseCommit=?7
         WHERE sessionId=?1 AND placementId=?2 AND checkoutRoot IS NULL",
        params![session, placement, binding.checkout.to_str(), binding.cwd.to_str(), binding.git_dir.to_str(), binding.common_dir.to_str(), &binding.commit],
    ).map_err(|error| error.to_string())?;
    if changed != 1 {
        return Err(MODE_CHANGED.into());
    }
    Ok(())
}

/// Resolves the already admitted cwd for an in-process or MCP tool. A selected but
/// unready or missing workspace is an error, not permission to use project.rootUri.
pub(crate) fn active(
    conn: &Connection,
    project: &str,
    session: Option<&str>,
) -> Result<Option<Binding>, String> {
    let Some(session) = session else {
        return Ok(None);
    };
    let Some(current) = placement(conn, session)? else {
        return Ok(None);
    };
    let source = session_root(conn, session, project)?.0.ok_or(INELIGIBLE)?;
    let binding = current
        .binding
        .ok_or("Worktree 尚未创建，请从会话发送首条消息。")?;
    binding.verify(&source)?;
    Ok(Some(binding))
}

#[tauri::command]
pub async fn chat_worktree_status(
    project_id: String,
    session_id: Option<String>,
) -> Result<WorktreeStatus, String> {
    let (root, empty, current) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        match session_id.as_deref() {
            Some(session) => {
                super::chat::require_user_session(conn, session)?;
                let (root, empty) = session_root(conn, session, &project_id)?;
                let row = if root.is_some() {
                    placement(conn, session)?
                } else {
                    None
                };
                (root, empty, row)
            }
            None => (eligible_root(conn, &project_id)?, true, None),
        }
    };
    let Some(root) = root else {
        return Ok(status("unsupported", false, Some(INELIGIBLE)));
    };
    let unlocked = empty
        && session_id
            .as_deref()
            .is_none_or(|id| !super::chat::is_running(id));
    if let Some(current) = current {
        return Ok(match current.binding {
            Some(binding) => binding.view(&root),
            None => status("planned", unlocked, None),
        });
    }
    if !unlocked {
        return Ok(status("local", false, Some(USED)));
    }
    if Repo::inspect(Path::new(&root)).await.is_err() {
        return Ok(status("unavailable", false, Some(NO_HEAD)));
    }
    Ok(status("local", true, None))
}

#[tauri::command]
pub async fn chat_worktree_set(
    project_id: String,
    session_id: String,
    enabled: bool,
) -> Result<WorktreeStatus, String> {
    let root = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        super::chat::require_user_session(conn, &session_id)?;
        session_root(conn, &session_id, &project_id)?
            .0
            .ok_or(INELIGIBLE)?
    };
    let observed = if enabled {
        Some(Repo::inspect(Path::new(&root)).await?.source)
    } else {
        None
    };
    {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let (actual, empty) = session_root(&tx, &session_id, &project_id)?;
        if actual.as_deref() != Some(root.as_str()) {
            return Err(INVALID.into());
        }
        if !empty
            || super::chat::is_running(&session_id)
            || placement(&tx, &session_id)?.is_some_and(|p| p.binding.is_some())
        {
            return Err(USED.into());
        }
        save_selection(&tx, &session_id, observed.as_deref())?;
        tx.commit().map_err(|error| error.to_string())?;
    }
    if enabled {
        Ok(status("planned", true, None))
    } else {
        chat_worktree_status(project_id, Some(session_id)).await
    }
}

fn save_selection(conn: &Connection, session: &str, source: Option<&Path>) -> Result<(), String> {
    if let Some(source) = source {
        conn.execute("INSERT INTO chat_session_worktree(sessionId,placementId,sourceRoot) VALUES(?1,?2,?3) ON CONFLICT(sessionId) DO NOTHING",
            params![session, new_id("placement"), source.to_str()]).map_err(|error| error.to_string())?;
    } else {
        conn.execute(
            "DELETE FROM chat_session_worktree WHERE sessionId=?1 AND checkoutRoot IS NULL",
            [session],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "chat_worktree_tests.rs"]
mod tests;
