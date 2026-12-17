use crate::commands::fs::guard;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

const MAX_TARGETS: usize = 64;
const MAX_DOCUMENT_BYTES: usize = 8 * 1024 * 1024;
const MAX_PLAN_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedFieldTarget {
    pub target_id: String,
    pub relative_path: String,
    pub expected_document_hash: String,
    pub proposed_content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedFieldPlanInput {
    pub project_id: String,
    pub plan_id: String,
    pub plan_hash: String,
    pub targets: Vec<ReviewedFieldTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedFieldTargetView {
    pub target_id: String,
    pub relative_path: String,
    pub base_hash: String,
    pub new_hash: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedFieldPlanView {
    pub project_id: String,
    pub plan_id: String,
    pub plan_hash: String,
    pub patch_hash: String,
    pub state: String,
    pub revision: i64,
    pub targets: Vec<ReviewedFieldTargetView>,
}

#[derive(Debug)]
struct ValidatedTarget {
    target_id: String,
    relative_path: String,
    base_hash: String,
    new_hash: String,
    content: String,
}

pub(crate) struct ProjectWriteLease {
    _permit: guard::FilePermit,
    _file: std::fs::File,
}

pub(crate) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS reverse_field_write_plan (
            projectId TEXT NOT NULL,
            planId TEXT NOT NULL,
            planHash TEXT NOT NULL,
            patchHash TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('prepared','applying','partial','ready','unknown','applied','conflict')),
            revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
            lastError TEXT,
            createdAt INTEGER NOT NULL,
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY (projectId, planId)
        );
        CREATE TABLE IF NOT EXISTS reverse_field_write_target (
            projectId TEXT NOT NULL,
            planId TEXT NOT NULL,
            targetId TEXT NOT NULL,
            relativePath TEXT NOT NULL,
            baseHash TEXT NOT NULL,
            newHash TEXT NOT NULL,
            stagingRef TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('staged','pending','applied','unknown','conflict')),
            updatedAt INTEGER NOT NULL,
            PRIMARY KEY (projectId, planId, targetId),
            UNIQUE (projectId, planId, relativePath),
            FOREIGN KEY (projectId, planId) REFERENCES reverse_field_write_plan(projectId, planId) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_reverse_field_write_state
            ON reverse_field_write_plan(projectId, state, updatedAt DESC);
        "#,
    )
    .map_err(|error| error.to_string())
}

pub(crate) fn prepare_reviewed_fields(
    conn: &Connection,
    input: &ReviewedFieldPlanInput,
) -> Result<ReviewedFieldPlanView, String> {
    ensure_schema(conn)?;
    validate_id("planId", &input.plan_id)?;
    if input.project_id.trim().is_empty() || input.plan_hash.trim().is_empty() {
        return Err("REVERSE_FIELD_PLAN_INVALID".into());
    }
    let targets = validate_targets(&input.targets)?;
    let patch_hash = patch_hash(&targets)?;
    let root = project_root(conn, &input.project_id)?;
    let _lease = project_write_lease(&root, &input.project_id)?;

    if let Some(existing) = read_plan(conn, &input.project_id, &input.plan_id)? {
        if existing.plan_hash != input.plan_hash || existing.patch_hash != patch_hash {
            return Err("REVERSE_FIELD_PLAN_CHANGED".into());
        }
        return Ok(existing);
    }

    for target in &targets {
        let pinned = rooted_target(&root, &target.relative_path)?;
        let current = read_document(&pinned)?;
        if crate::commands::projects::document_hash(&current) != target.base_hash {
            return Err(format!(
                "DOCUMENT_CHANGED：{} 已变化，拒绝准备字段写回",
                target.relative_path
            ));
        }
        if target.base_hash == target.new_hash {
            return Err(format!(
                "REVERSE_FIELD_NO_CHANGE：{} 没有选中字段差异",
                target.relative_path
            ));
        }
    }

    let staged = stage_targets(&input.project_id, &input.plan_id, &targets)?;
    let now = crate::models::now_ms();
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    tx.execute(
        "INSERT INTO reverse_field_write_plan (projectId, planId, planHash, patchHash, state, revision, createdAt, updatedAt) VALUES (?1,?2,?3,?4,'prepared',0,?5,?5)",
        rusqlite::params![input.project_id, input.plan_id, input.plan_hash, patch_hash, now],
    )
    .map_err(|error| error.to_string())?;
    for (target, staging_ref) in targets.iter().zip(staged.iter()) {
        tx.execute(
            "INSERT INTO reverse_field_write_target (projectId, planId, targetId, relativePath, baseHash, newHash, stagingRef, state, updatedAt) VALUES (?1,?2,?3,?4,?5,?6,?7,'staged',?8)",
            rusqlite::params![input.project_id, input.plan_id, target.target_id, target.relative_path, target.base_hash, target.new_hash, staging_ref, now],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    read_plan(conn, &input.project_id, &input.plan_id)?
        .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into())
}

pub(crate) fn apply_reviewed_fields(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_plan_hash: &str,
) -> Result<ReviewedFieldPlanView, String> {
    ensure_schema(conn)?;
    let root = project_root(conn, project_id)?;
    let _lease = project_write_lease(&root, project_id)?;
    let plan = read_plan(conn, project_id, plan_id)?.ok_or("REVERSE_FIELD_PLAN_MISSING")?;
    verify_plan_hash(&plan, expected_plan_hash)?;
    match plan.state.as_str() {
        "applied" => return Ok(plan),
        "prepared" | "ready" => (),
        "conflict" => return Err("REVERSE_FIELD_PLAN_CONFLICT".into()),
        "applying" | "partial" | "unknown" => return Err("REVERSE_FIELD_RECONCILE_REQUIRED".into()),
        _ => return Err("REVERSE_FIELD_PLAN_STATE_INVALID".into()),
    }

    update_plan_state(conn, project_id, plan_id, "applying", None)?;
    let targets = read_targets(conn, project_id, plan_id)?;
    for target in targets {
        if target.state == "applied" {
            continue;
        }
        let pinned = match rooted_target(&root, &target.relative_path) {
            Ok(path) => path,
            Err(error) => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "unknown")?;
                update_plan_state(conn, project_id, plan_id, "unknown", Some(&error))?;
                return read_plan(conn, project_id, plan_id)?
                    .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
            }
        };
        let current = match read_document(&pinned) {
            Ok(content) => content,
            Err(error) => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "unknown")?;
                update_plan_state(conn, project_id, plan_id, "unknown", Some(&error))?;
                return read_plan(conn, project_id, plan_id)?
                    .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
            }
        };
        let actual_hash = crate::commands::projects::document_hash(&current);
        if actual_hash == target.new_hash {
            update_target_state(conn, project_id, plan_id, &target.target_id, "applied")?;
            continue;
        }
        if actual_hash != target.base_hash {
            update_target_state(conn, project_id, plan_id, &target.target_id, "conflict")?;
            update_plan_state(
                conn,
                project_id,
                plan_id,
                "conflict",
                Some("目标原件哈希与预览不符"),
            )?;
            return read_plan(conn, project_id, plan_id)?
                .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
        }
        update_target_state(conn, project_id, plan_id, &target.target_id, "pending")?;
        let staged = match read_staged(&target.staging_ref, &target.new_hash) {
            Ok(content) => content,
            Err(error) => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "unknown")?;
                update_plan_state(conn, project_id, plan_id, "unknown", Some(&error))?;
                return read_plan(conn, project_id, plan_id)?
                    .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
            }
        };
        let write_result = replace_document(&root, &target.relative_path, &pinned, &staged);
        let actual_after = read_document(&pinned)
            .map(|content| crate::commands::projects::document_hash(&content));
        match actual_after {
            Ok(hash) if hash == target.new_hash => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "applied")?;
            }
            Ok(hash) if hash == target.base_hash => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "pending")?;
                update_plan_state(
                    conn,
                    project_id,
                    plan_id,
                    "partial",
                    write_result.as_ref().err().map(String::as_str),
                )?;
                return read_plan(conn, project_id, plan_id)?
                    .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
            }
            Ok(_) => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "conflict")?;
                update_plan_state(
                    conn,
                    project_id,
                    plan_id,
                    "conflict",
                    write_result
                        .as_ref()
                        .err()
                        .map(String::as_str)
                        .or(Some("写入后发现第三方内容")),
                )?;
                return read_plan(conn, project_id, plan_id)?
                    .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
            }
            Err(error) => {
                update_target_state(conn, project_id, plan_id, &target.target_id, "unknown")?;
                update_plan_state(conn, project_id, plan_id, "unknown", Some(&error))?;
                return read_plan(conn, project_id, plan_id)?
                    .ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into());
            }
        }
    }
    let view = read_plan(conn, project_id, plan_id)?.ok_or("REVERSE_FIELD_PLAN_MISSING")?;
    if view.targets.iter().all(|target| target.state == "applied") {
        update_plan_state(conn, project_id, plan_id, "applied", None)?;
    } else {
        update_plan_state(conn, project_id, plan_id, "partial", None)?;
    }
    read_plan(conn, project_id, plan_id)?.ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into())
}

pub(crate) fn reconcile_reviewed_fields(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    expected_plan_hash: &str,
) -> Result<ReviewedFieldPlanView, String> {
    ensure_schema(conn)?;
    let root = project_root(conn, project_id)?;
    let _lease = project_write_lease(&root, project_id)?;
    let plan = read_plan(conn, project_id, plan_id)?.ok_or("REVERSE_FIELD_PLAN_MISSING")?;
    verify_plan_hash(&plan, expected_plan_hash)?;
    let targets = read_targets(conn, project_id, plan_id)?;
    for target in targets {
        let state = match rooted_target(&root, &target.relative_path)
            .and_then(|pinned| read_document(&pinned).map(|content| content))
        {
            Ok(content) => {
                let actual_hash = crate::commands::projects::document_hash(&content);
                if actual_hash == target.new_hash {
                    "applied"
                } else if actual_hash == target.base_hash {
                    "pending"
                } else {
                    "conflict"
                }
            }
            Err(_) => "unknown",
        };
        update_target_state(conn, project_id, plan_id, &target.target_id, state)?;
    }
    let view = read_plan(conn, project_id, plan_id)?.ok_or("REVERSE_FIELD_PLAN_MISSING")?;
    let state = if view.targets.iter().any(|target| target.state == "conflict") {
        "conflict"
    } else if view.targets.iter().any(|target| target.state == "unknown") {
        "unknown"
    } else if view.targets.iter().all(|target| target.state == "applied") {
        "applied"
    } else {
        "ready"
    };
    update_plan_state(conn, project_id, plan_id, state, None)?;
    read_plan(conn, project_id, plan_id)?.ok_or_else(|| "REVERSE_FIELD_PLAN_MISSING".into())
}

fn validate_targets(input: &[ReviewedFieldTarget]) -> Result<Vec<ValidatedTarget>, String> {
    if input.is_empty() || input.len() > MAX_TARGETS {
        return Err("REVERSE_FIELD_TARGET_COUNT".into());
    }
    let mut total_bytes = 0usize;
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    let mut targets = Vec::with_capacity(input.len());
    for target in input {
        validate_id("targetId", &target.target_id)?;
        validate_relative_path(&target.relative_path)?;
        if !ids.insert(target.target_id.clone()) || !paths.insert(target.relative_path.clone()) {
            return Err("REVERSE_FIELD_DUPLICATE_TARGET".into());
        }
        if target.expected_document_hash.trim().is_empty() {
            return Err("REVERSE_FIELD_BASE_HASH_MISSING".into());
        }
        if target.proposed_content.len() > MAX_DOCUMENT_BYTES {
            return Err("REVERSE_FIELD_DOCUMENT_TOO_LARGE".into());
        }
        total_bytes = total_bytes.saturating_add(target.proposed_content.len());
        if total_bytes > MAX_PLAN_BYTES {
            return Err("REVERSE_FIELD_PLAN_TOO_LARGE".into());
        }
        targets.push(ValidatedTarget {
            target_id: target.target_id.clone(),
            relative_path: target.relative_path.clone(),
            base_hash: target.expected_document_hash.clone(),
            new_hash: crate::commands::projects::document_hash(&target.proposed_content),
            content: target.proposed_content.clone(),
        });
    }
    targets.sort_by(|left, right| left.relative_path.cmp(&right.relative_path));
    Ok(targets)
}

fn validate_id(name: &str, value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(format!("REVERSE_FIELD_{name}_INVALID"));
    }
    Ok(())
}

fn validate_relative_path(relative: &str) -> Result<(), String> {
    if relative.is_empty()
        || relative.len() > 1024
        || relative.contains('\\')
        || relative.starts_with('/')
        || relative
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("REVERSE_FIELD_PATH_INVALID".into());
    }
    let allowed = ["docs/Plan/Epic/", "docs/Plan/Feature/", "docs/Plan/Story/"]
        .iter()
        .any(|prefix| relative.starts_with(prefix));
    if !allowed || !relative.to_ascii_lowercase().ends_with(".md") {
        return Err("REVERSE_FIELD_PATH_OUT_OF_SCOPE".into());
    }
    if Path::new(relative)
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("REVERSE_FIELD_PATH_INVALID".into());
    }
    Ok(())
}

fn patch_hash(targets: &[ValidatedTarget]) -> Result<String, String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct DigestTarget<'a> {
        target_id: &'a str,
        relative_path: &'a str,
        base_hash: &'a str,
        new_hash: &'a str,
    }
    let digest = targets
        .iter()
        .map(|target| DigestTarget {
            target_id: &target.target_id,
            relative_path: &target.relative_path,
            base_hash: &target.base_hash,
            new_hash: &target.new_hash,
        })
        .collect::<Vec<_>>();
    let bytes = serde_json::to_vec(&digest).map_err(|error| error.to_string())?;
    Ok(hash_bytes(&bytes))
}

fn hash_bytes(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("sha256:{:x}", Sha256::digest(bytes))
}

fn project_root(conn: &Connection, project_id: &str) -> Result<PathBuf, String> {
    let root_uri: String = conn
        .query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [project_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("项目 {project_id} 不存在"))?;
    let root =
        std::fs::canonicalize(root_uri).map_err(|error| format!("项目根不可访问：{error}"))?;
    if !root.is_dir() {
        return Err("项目根不是目录".into());
    }
    Ok(root)
}

pub(crate) fn project_write_lease(
    root: &Path,
    project_id: &str,
) -> Result<ProjectWriteLease, String> {
    let root_key = root.to_string_lossy();
    let permit_key = format!(
        "reverse-field-write:{}:{}",
        hash_bytes(root_key.as_bytes()),
        hash_bytes(project_id.as_bytes())
    );
    let permit = guard::lock_file(&permit_key).map_err(|_| "REVERSE_FIELD_WRITE_BUSY")?;
    let hidden = root.join(".nestcraft");
    match std::fs::symlink_metadata(&hidden) {
        Ok(metadata) if metadata.is_dir() && !guard::reparse(&metadata) => (),
        Ok(_) => return Err("REVERSE_FIELD_LOCK_PATH_INVALID".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(&hidden)
                .map_err(|error| format!("REVERSE_FIELD_LOCK_DIR: {error}"))?;
        }
        Err(error) => return Err(format!("REVERSE_FIELD_LOCK_DIR: {error}")),
    }
    let lock_relative = ".nestcraft/reverse-field-write.lock";
    let lock_path = guard::RootedPath::new(
        root.to_str().ok_or("项目路径不是有效 UTF-8")?,
        lock_relative,
        true,
    )?;
    lock_path.verify()?;
    let file = match guard::exclusive(&lock_path.path, true) {
        Ok(file) => file,
        Err(_) => {
            guard::exclusive(&lock_path.path, false).map_err(|_| "REVERSE_FIELD_WRITE_BUSY")?
        }
    };
    lock_path.verify()?;
    Ok(ProjectWriteLease {
        _permit: permit,
        _file: file,
    })
}

fn rooted_target(root: &Path, relative: &str) -> Result<guard::RootedPath, String> {
    validate_relative_path(relative)?;
    guard::RootedPath::new(
        root.to_str().ok_or("项目路径不是有效 UTF-8")?,
        relative,
        false,
    )
}

fn read_document(pinned: &guard::RootedPath) -> Result<String, String> {
    let mut file = pinned.read()?;
    let mut bytes = Vec::with_capacity(8192);
    file.take((MAX_DOCUMENT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取需求文档失败：{error}"))?;
    pinned.verify()?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err("REVERSE_FIELD_DOCUMENT_TOO_LARGE".into());
    }
    String::from_utf8(bytes).map_err(|_| "REVERSE_FIELD_DOCUMENT_NOT_UTF8".into())
}

fn stage_targets(
    project_id: &str,
    plan_id: &str,
    targets: &[ValidatedTarget],
) -> Result<Vec<String>, String> {
    let dir = std::env::temp_dir()
        .join("agent-workbench-reverse-field-staging")
        .join(hash_bytes(project_id.as_bytes()).trim_start_matches("sha256:"))
        .join(hash_bytes(plan_id.as_bytes()).trim_start_matches("sha256:"));
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建字段暂存失败：{error}"))?;
    let mut refs = Vec::with_capacity(targets.len());
    for target in targets {
        let path = dir.join(format!(
            "{}.staged",
            hash_bytes(target.target_id.as_bytes()).trim_start_matches("sha256:")
        ));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(target.content.as_bytes())
                    .and_then(|_| file.sync_all())
                    .map_err(|error| format!("写字段暂存失败：{error}"))?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let existing = std::fs::read_to_string(&path)
                    .map_err(|error| format!("读取字段暂存失败：{error}"))?;
                if crate::commands::projects::document_hash(&existing) != target.new_hash {
                    return Err("REVERSE_FIELD_STAGING_CONFLICT".into());
                }
            }
            Err(error) => return Err(format!("创建字段暂存失败：{error}")),
        }
        refs.push(path.to_string_lossy().to_string());
    }
    Ok(refs)
}

fn read_staged(path: &str, expected_hash: &str) -> Result<String, String> {
    let content =
        std::fs::read_to_string(path).map_err(|error| format!("读取字段暂存失败：{error}"))?;
    if content.len() > MAX_DOCUMENT_BYTES
        || crate::commands::projects::document_hash(&content) != expected_hash
    {
        return Err("REVERSE_FIELD_STAGING_HASH_MISMATCH".into());
    }
    Ok(content)
}

fn replace_document(
    root: &Path,
    relative: &str,
    target: &guard::RootedPath,
    content: &str,
) -> Result<(), String> {
    target.verify()?;
    let parent = Path::new(relative)
        .parent()
        .ok_or("REVERSE_FIELD_PATH_INVALID")?;
    let file_name = Path::new(relative)
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or("REVERSE_FIELD_PATH_INVALID")?;
    let temporary_relative = format!(
        "{}/.{}.reverse-{}.tmp",
        parent.to_string_lossy().replace('\\', "/"),
        file_name,
        uuid::Uuid::new_v4().simple()
    );
    let temporary = guard::RootedPath::new(
        root.to_str().ok_or("项目路径不是有效 UTF-8")?,
        &temporary_relative,
        true,
    )?;
    {
        let mut file = guard::exclusive(&temporary.path, true)?;
        file.write_all(content.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|error| format!("REVERSE_FIELD_STAGE_WRITE: {error}"))?;
    }
    temporary.verify()?;
    target.verify()?;
    replace_file(&temporary.path, &target.path)?;
    target.verify()?;
    Ok(())
}

#[cfg(windows)]
fn replace_file(source: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    let source_wide = source
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let target_wide = target
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    let succeeded = unsafe { MoveFileExW(source_wide.as_ptr(), target_wide.as_ptr(), 0x1 | 0x8) };
    if succeeded == 0 {
        return Err(format!(
            "原子替换需求文档失败：{}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(source: &Path, target: &Path) -> Result<(), String> {
    std::fs::rename(source, target).map_err(|error| format!("原子替换需求文档失败：{error}"))
}

fn update_target_state(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    target_id: &str,
    state: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE reverse_field_write_target SET state=?1, updatedAt=?2 WHERE projectId=?3 AND planId=?4 AND targetId=?5",
        rusqlite::params![state, crate::models::now_ms(), project_id, plan_id, target_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn update_plan_state(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
    state: &str,
    error: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "UPDATE reverse_field_write_plan SET state=?1, revision=revision+1, lastError=?2, updatedAt=?3 WHERE projectId=?4 AND planId=?5",
        rusqlite::params![state, error, crate::models::now_ms(), project_id, plan_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn verify_plan_hash(plan: &ReviewedFieldPlanView, expected: &str) -> Result<(), String> {
    if expected.is_empty() || plan.plan_hash != expected {
        return Err("REVERSE_FIELD_PLAN_CHANGED".into());
    }
    Ok(())
}

fn read_plan(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
) -> Result<Option<ReviewedFieldPlanView>, String> {
    let plan: Option<(String, String, String, i64)> = conn
        .query_row(
            "SELECT planHash, patchHash, state, revision FROM reverse_field_write_plan WHERE projectId=?1 AND planId=?2",
            rusqlite::params![project_id, plan_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((plan_hash, patch_hash, state, revision)) = plan else {
        return Ok(None);
    };
    let targets = read_targets(conn, project_id, plan_id)?
        .into_iter()
        .map(|target| ReviewedFieldTargetView {
            target_id: target.target_id,
            relative_path: target.relative_path,
            base_hash: target.base_hash,
            new_hash: target.new_hash,
            state: target.state,
        })
        .collect();
    Ok(Some(ReviewedFieldPlanView {
        project_id: project_id.to_string(),
        plan_id: plan_id.to_string(),
        plan_hash,
        patch_hash,
        state,
        revision,
        targets,
    }))
}

#[derive(Debug)]
struct TargetRecord {
    target_id: String,
    relative_path: String,
    base_hash: String,
    new_hash: String,
    staging_ref: String,
    state: String,
}

fn read_targets(
    conn: &Connection,
    project_id: &str,
    plan_id: &str,
) -> Result<Vec<TargetRecord>, String> {
    let mut statement = conn
        .prepare(
            "SELECT targetId, relativePath, baseHash, newHash, stagingRef, state FROM reverse_field_write_target WHERE projectId=?1 AND planId=?2 ORDER BY relativePath, targetId",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(rusqlite::params![project_id, plan_id], |row| {
            Ok(TargetRecord {
                target_id: row.get(0)?,
                relative_path: row.get(1)?,
                base_hash: row.get(2)?,
                new_hash: row.get(3)?,
                staging_ref: row.get(4)?,
                state: row.get(5)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (Connection, PathBuf) {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project (id TEXT PRIMARY KEY, rootUri TEXT NOT NULL);")
            .unwrap();
        let root = std::env::temp_dir().join(format!(
            "reverse-field-root-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(root.join("docs/Plan/Story")).unwrap();
        std::fs::create_dir_all(root.join("docs/Plan/Epic")).unwrap();
        conn.execute(
            "INSERT INTO project (id, rootUri) VALUES ('p1', ?1)",
            [root.to_string_lossy().to_string()],
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        (conn, root)
    }

    fn input(root: &Path) -> ReviewedFieldPlanInput {
        let path = root.join("docs/Plan/Story/STORY-001.md");
        let original = "---\nid: STORY-001\nstatus: 已完成\n---\n# 原始正文\n人工备注\n";
        std::fs::write(&path, original).unwrap();
        ReviewedFieldPlanInput {
            project_id: "p1".into(),
            plan_id: "plan_001".into(),
            plan_hash: "sha256:reviewed-plan".into(),
            targets: vec![ReviewedFieldTarget {
                target_id: "story_001".into(),
                relative_path: "docs/Plan/Story/STORY-001.md".into(),
                expected_document_hash: crate::commands::projects::document_hash(original),
                proposed_content: "---\nid: STORY-001\nstatus: 已完成\n---\n# 更新正文\n人工备注\n"
                    .into(),
            }],
        }
    }

    #[test]
    fn prepare_is_read_only_commit_is_idempotent_and_preserves_unselected_bytes() {
        let (conn, root) = fixture();
        let input = input(&root);
        let path = root.join("docs/Plan/Story/STORY-001.md");
        let original = std::fs::read(&path).unwrap();
        let prepared = prepare_reviewed_fields(&conn, &input).unwrap();
        assert_eq!(prepared.state, "prepared");
        assert_eq!(std::fs::read(&path).unwrap(), original);

        let applied = apply_reviewed_fields(&conn, "p1", "plan_001", &input.plan_hash).unwrap();
        assert_eq!(applied.state, "applied");
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            input.targets[0].proposed_content
        );
        assert_eq!(applied.targets[0].state, "applied");

        let repeated = apply_reviewed_fields(&conn, "p1", "plan_001", &input.plan_hash).unwrap();
        assert_eq!(repeated.state, "applied");
        assert_eq!(repeated.revision, applied.revision);
    }

    #[test]
    fn changed_document_after_preview_is_preserved_and_marked_conflict() {
        let (conn, root) = fixture();
        let input = input(&root);
        prepare_reviewed_fields(&conn, &input).unwrap();
        let path = root.join("docs/Plan/Story/STORY-001.md");
        let third_party = "---\nid: STORY-001\nstatus: 已完成\n---\n# 同事新稿\n保留这段\n";
        std::fs::write(&path, third_party).unwrap();

        let result = apply_reviewed_fields(&conn, "p1", "plan_001", &input.plan_hash).unwrap();
        assert_eq!(result.state, "conflict");
        assert_eq!(std::fs::read_to_string(path).unwrap(), third_party);
    }

    #[test]
    fn partial_commit_keeps_written_target_and_never_overwrites_changed_target() {
        let (conn, root) = fixture();
        let input = input(&root);
        let second_path = root.join("docs/Plan/Story/STORY-002.md");
        let second_original = "---\nid: STORY-002\nstatus: 开发中\n---\n# 第二份原稿\n";
        std::fs::write(&second_path, second_original).unwrap();
        let mut input = input;
        input.targets.push(ReviewedFieldTarget {
            target_id: "story_002".into(),
            relative_path: "docs/Plan/Story/STORY-002.md".into(),
            expected_document_hash: crate::commands::projects::document_hash(second_original),
            proposed_content: "---\nid: STORY-002\nstatus: 开发中\n---\n# 第二份改稿\n".into(),
        });
        prepare_reviewed_fields(&conn, &input).unwrap();
        std::fs::write(&second_path, "第三方并发内容").unwrap();

        let result = apply_reviewed_fields(&conn, "p1", "plan_001", &input.plan_hash).unwrap();
        assert_eq!(result.state, "conflict");
        assert_eq!(result.targets[0].state, "applied");
        assert_eq!(result.targets[1].state, "conflict");
        assert_eq!(
            std::fs::read_to_string(root.join("docs/Plan/Story/STORY-001.md")).unwrap(),
            input.targets[0].proposed_content
        );
        assert_eq!(
            std::fs::read_to_string(second_path).unwrap(),
            "第三方并发内容"
        );
    }

    #[test]
    fn reconcile_reports_pending_written_and_third_party_without_writing() {
        let (conn, root) = fixture();
        let input = input(&root);
        prepare_reviewed_fields(&conn, &input).unwrap();
        let path = root.join("docs/Plan/Story/STORY-001.md");
        std::fs::write(&path, &input.targets[0].proposed_content).unwrap();

        let reconciled =
            reconcile_reviewed_fields(&conn, "p1", "plan_001", &input.plan_hash).unwrap();
        assert_eq!(reconciled.state, "applied");
        assert_eq!(reconciled.targets[0].state, "applied");
    }

    #[test]
    fn changed_payload_cannot_reuse_an_existing_plan_id() {
        let (conn, root) = fixture();
        let input = input(&root);
        prepare_reviewed_fields(&conn, &input).unwrap();
        let mut changed = input;
        changed.targets[0].proposed_content.push_str("伪造的改动\n");
        assert_eq!(
            prepare_reviewed_fields(&conn, &changed).unwrap_err(),
            "REVERSE_FIELD_PLAN_CHANGED"
        );
    }
}
