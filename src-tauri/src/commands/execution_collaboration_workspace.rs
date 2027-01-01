//! P1 隔离工作区门禁。Git worktree仅隔离工作目录，不构成OS沙箱。
use super::*;
use std::process::Command;
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub binding_id: String,
    pub task_id: String,
    pub path: String,
    pub branch: String,
    pub baseline_revision: String,
}
#[derive(Debug, Clone)]
pub struct CreatedWorkspace {
    pub path: String,
    pub branch: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationAssessment {
    pub workspace_id: String,
    pub target_revision: String,
    pub source_revision: String,
    pub changed_files: Vec<String>,
    pub conflicts: Vec<String>,
}
#[derive(Debug, Clone)]
pub struct CleanupEvidence {
    pub owner_stopped: bool,
    pub stop_evidence_ref: String,
    pub saved_handoff_id: String,
    pub integrated_revision: String,
}
pub(super) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS collaboration_workspace(id TEXT PRIMARY KEY,projectId TEXT NOT NULL,bindingId TEXT NOT NULL UNIQUE,workspaceJson TEXT NOT NULL CHECK(json_valid(workspaceJson)),state TEXT NOT NULL CHECK(state IN ('prepared','released')),createdAt INTEGER NOT NULL, FOREIGN KEY(bindingId,projectId) REFERENCES collaboration_binding(id,projectId)); CREATE TRIGGER IF NOT EXISTS collaboration_workspace_identity BEFORE UPDATE ON collaboration_workspace WHEN OLD.id IS NOT NEW.id OR OLD.projectId IS NOT NEW.projectId OR OLD.bindingId IS NOT NEW.bindingId OR OLD.workspaceJson IS NOT NEW.workspaceJson OR OLD.createdAt IS NOT NEW.createdAt OR NOT(OLD.state='prepared' AND NEW.state='released') BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END; CREATE TRIGGER IF NOT EXISTS collaboration_workspace_no_delete BEFORE DELETE ON collaboration_workspace BEGIN SELECT RAISE(ABORT,'COLLABORATION_IMMUTABLE'); END;").map_err(sql)
}
fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .map_err(|_| fail("GIT_UNAVAILABLE"))?;
    if !out.status.success() {
        return Err(fail("GIT_OPERATION_FAILED"));
    }
    String::from_utf8(out.stdout)
        .map(|s| s.trim().to_string())
        .map_err(|_| fail("GIT_PATH_ENCODING"))
}
fn revision(value: &str) -> Result<(), String> {
    if ![40, 64].contains(&value.len()) || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(fail("WORKSPACE_REVISION_INVALID"));
    }
    Ok(())
}
fn clean(root: &Path) -> Result<(), String> {
    if !git(root, &["status", "--porcelain=v1", "--untracked-files=all"])?.is_empty() {
        return Err(fail("WORKSPACE_DIRTY"));
    }
    Ok(())
}
fn git_destination(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(tail) = value.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{tail}"));
        }
        if let Some(tail) = value.strip_prefix(r"\\?\") {
            return PathBuf::from(tail);
        }
    }
    path.to_path_buf()
}
pub fn get(conn: &Connection, project: &str, id: &str) -> Result<Workspace, String> {
    let (body, state): (String, String) = conn
        .query_row(
            "SELECT workspaceJson,state FROM collaboration_workspace WHERE projectId=?1 AND id=?2",
            params![project, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(sql)?
        .ok_or_else(|| fail("WORKSPACE_NOT_FOUND"))?;
    if state != "prepared" {
        return Err(fail("WORKSPACE_RELEASED"));
    }
    decode(&body)
}
fn validate_workspace(root: &Path, w: &Workspace) -> Result<PathBuf, String> {
    let path = std::fs::canonicalize(&w.path).map_err(|_| fail("WORKSPACE_UNAVAILABLE"))?;
    if path.starts_with(root) {
        return Err(fail("WORKSPACE_SHARED_PATH_DENIED"));
    }
    if git(&path, &["symbolic-ref", "--short", "HEAD"])? != w.branch {
        return Err(fail("WORKSPACE_BRANCH_CHANGED"));
    }
    let root_common = git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    let common = git(
        &path,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    if std::fs::canonicalize(root_common).map_err(|_| fail("GIT_UNAVAILABLE"))?
        != std::fs::canonicalize(common).map_err(|_| fail("GIT_UNAVAILABLE"))?
    {
        return Err(fail("WORKSPACE_REPOSITORY_MISMATCH"));
    }
    Ok(path)
}
/// create只由execution父模块传入现有prepare_task_worktree_at；不允许模型指定命令。
pub(crate) fn prepare(
    conn: &Connection,
    project: &str,
    repo: &Path,
    external_root: &Path,
    binding_id: &str,
    baseline: &str,
    create: impl FnOnce(&Path, &Path, &str, &str) -> Result<CreatedWorkspace, String>,
) -> Result<Workspace, String> {
    revision(baseline)?;
    let repo = project_root(conn, project, repo)?;
    clean(&repo)?;
    if git(&repo, &["rev-parse", "HEAD"])? != baseline {
        return Err(fail("WORKSPACE_BASELINE_CHANGED"));
    }
    let binding = get_binding(conn, project, binding_id)?;
    assert_current(conn, &binding)?;
    let ex = binding
        .execution
        .as_ref()
        .ok_or_else(|| fail("MANAGED_EXECUTION_REQUIRED"))?;
    let has_worker: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_worker_receipt')", [], |r| r.get(0)).map_err(sql)?;
    if has_worker {
        let occupied: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM execution_worker_receipt WHERE projectId=?1 AND taskId=?2 AND (worktree IS NOT NULL OR state IN ('launching','spawning','running','stop_requested','unknown')))", params![project,ex.task_id], |r| r.get(0)).map_err(sql)?;
        if occupied {
            return Err(fail("WORKSPACE_ALREADY_MANAGED"));
        }
    }
    let parent = external_root
        .parent()
        .ok_or_else(|| fail("WORKSPACE_ROOT_INVALID"))?;
    let canonical_parent =
        std::fs::canonicalize(parent).map_err(|_| fail("WORKSPACE_ROOT_UNAVAILABLE"))?;
    let root = canonical_parent.join(
        external_root
            .file_name()
            .ok_or_else(|| fail("WORKSPACE_ROOT_INVALID"))?,
    );
    if root.starts_with(&repo) {
        return Err(fail("WORKSPACE_SHARED_PATH_DENIED"));
    }
    let root = git_destination(&root);
    if root.exists()
        && link(&std::fs::symlink_metadata(&root).map_err(|_| fail("WORKSPACE_ROOT_UNAVAILABLE"))?)
    {
        return Err(fail("ARTIFACT_LINK_DENIED"));
    }
    // 先持久化唯一占位，进程崩溃后只允许显式对账，不再次建目录或删除未知现场。
    let workspace = Workspace {
        id: new_id("cw"),
        binding_id: binding.id.clone(),
        task_id: ex.task_id.clone(),
        path: root.join(&binding.id).to_string_lossy().into(),
        branch: format!("task/{}", binding.id),
        baseline_revision: baseline.into(),
    };
    atomic(conn, |conn| {
        assert_current(conn, &binding)?;
        conn.execute("INSERT INTO collaboration_workspace(id,projectId,bindingId,workspaceJson,state,createdAt) VALUES(?1,?2,?3,?4,'prepared',?5)",params![workspace.id,project,binding_id,encode(&workspace)?,now_ms()]).map_err(sql)?;
        Ok(())
    })?;
    let created = create(&repo, &root, &binding.id, baseline)?;
    if created.path != workspace.path || created.branch != workspace.branch {
        return Err(fail("WORKSPACE_CREATION_MISMATCH"));
    }
    validate_workspace(&repo, &workspace)?;
    assert_current(conn, &binding)?;
    Ok(workspace)
}
/// 仅比较并提供串行集成依据，不自动合并或覆盖共享文件。
pub fn inspect_integration(
    conn: &Connection,
    project: &str,
    repo: &Path,
    workspace_id: &str,
    owner_stopped: bool,
    stop_evidence_ref: &str,
) -> Result<IntegrationAssessment, String> {
    if !owner_stopped || stop_evidence_ref.is_empty() {
        return Err(fail("OLD_WRITER_STOP_UNCONFIRMED"));
    }
    identity(stop_evidence_ref)?;
    let root = project_root(conn, project, repo)?;
    clean(&root)?;
    let w = get(conn, project, workspace_id)?;
    let path = validate_workspace(&root, &w)?;
    clean(&path)?;
    let source_revision = git(&path, &["rev-parse", "HEAD"])?;
    let target_revision = git(&root, &["rev-parse", "HEAD"])?;
    let changed_files: Vec<String> = git(
        &path,
        &[
            "diff",
            "--name-only",
            &w.baseline_revision,
            &source_revision,
        ],
    )?
    .lines()
    .map(str::to_string)
    .collect();
    let target_files: std::collections::HashSet<String> = git(
        &root,
        &[
            "diff",
            "--name-only",
            &w.baseline_revision,
            &target_revision,
        ],
    )?
    .lines()
    .map(str::to_string)
    .collect();
    let conflicts = changed_files
        .iter()
        .filter(|f| target_files.contains(*f))
        .cloned()
        .collect();
    Ok(IntegrationAssessment {
        workspace_id: w.id,
        target_revision,
        source_revision,
        changed_files,
        conflicts,
    })
}
/// 只有真实产物已封存、已确认旧writer停止且提交已集成才可清理。始终使用非force删除。
pub fn cleanup(
    conn: &Connection,
    project: &str,
    repo: &Path,
    workspace_id: &str,
    evidence: &CleanupEvidence,
) -> Result<(), String> {
    if !evidence.owner_stopped || evidence.stop_evidence_ref.is_empty() {
        return Err(fail("OLD_WRITER_STOP_UNCONFIRMED"));
    }
    identity(&evidence.stop_evidence_ref)?;
    revision(&evidence.integrated_revision)?;
    let root = project_root(conn, project, repo)?;
    clean(&root)?;
    let w = get(conn, project, workspace_id)?;
    let path = validate_workspace(&root, &w)?;
    clean(&path)?;
    let h = verify_handoff_files(conn, project, &root, &evidence.saved_handoff_id)?;
    if h.manifest.binding_id != w.binding_id || h.manifest.completeness != Completeness::Complete {
        return Err(fail("WORKSPACE_ARTIFACT_UNSAVED"));
    }
    verify_artifacts(&root, &h.manifest)?;
    if git(&root, &["rev-parse", "HEAD"])? != evidence.integrated_revision {
        return Err(fail("INTEGRATION_TARGET_CHANGED"));
    }
    git(
        &root,
        &[
            "merge-base",
            "--is-ancestor",
            &w.baseline_revision,
            &evidence.integrated_revision,
        ],
    )?;
    let source = git(&path, &["rev-parse", "HEAD"])?;
    git(
        &root,
        &[
            "merge-base",
            "--is-ancestor",
            &source,
            &evidence.integrated_revision,
        ],
    )
    .map_err(|_| fail("WORKSPACE_NOT_INTEGRATED"))?;
    git(&root, &["worktree", "remove", &w.path])?;
    // 分支保留用于审计；未强删分支，失败保留工作区记录供恢复对账。
    conn.execute("UPDATE collaboration_workspace SET state='released' WHERE projectId=?1 AND id=?2 AND state='prepared'",params![project,workspace_id]).map_err(sql)?;
    Ok(())
}
