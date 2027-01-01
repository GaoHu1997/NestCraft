//! 项目管理与需求树（Markdown 正文 + SQLite 投影，ADR-001）。
//!
//! 需求事实来源：项目 rootUri 下 docs/Plan/ 目录的 Markdown 文件 front matter
//! （id/type/parent/status/owner）。本模块只读解析并重建 requirement_index 投影；
//! 写操作（创建/编辑文档）通过 write_doc 原子写入。

use crate::db;
use crate::models::{new_id, now_ms, Project, RequirementNode};
use rusqlite::OptionalExtension;
use std::path::{Path, PathBuf};

/// CR-201：系统内置「默认项目」的保留标识、固定字段与存储分类。
pub const DEFAULT_PROJECT_ID: &str = "default";
const DEFAULT_PROJECT_NAME: &str = "默认项目";
const DEFAULT_PROJECT_KIND: &str = "work";
const DEFAULT_PROJECT_ICON: &str = "sparkles";
const DEFAULT_PROJECT_ICON_COLOR: &str = "blue";
const DEFAULT_PROJECT_OWNER: &str = "";
const DEFAULT_PROJECT_DESCRIPTION: &str =
    "系统默认项目，用于临时任务；文件保存在数据目录 default-project/";
const DEFAULT_PROJECT_LOCKED: &str = "默认项目为系统内置，不能修改/删除";

#[path = "requirement_sources.rs"]
mod sources;
pub use sources::__cmd__read_requirement_sources_ipc;
pub use sources::__tauri_command_name_read_requirement_sources_ipc;
pub use sources::{read_requirement_sources, read_requirement_sources_ipc};
#[path = "requirement_scan.rs"]
mod requirement_scan;
#[path = "requirement_semantics.rs"]
mod semantics;
pub use semantics::{
    acceptance_criteria, parse_scenarios, validate_ai_requirement_edit,
    validate_ai_requirement_status, RequirementCriterion, RequirementScenario,
    ScenarioArtifactDependency, ScenarioArtifactOutput, ScenarioDesign, ScenarioDesigns,
    ScenarioVerification,
};
pub use sources::{
    collect_requirement_sources, compile_feature_manifest, read_requirement_source,
    requirement_sources_for_project, RequirementFeatureManifest, RequirementFrozenSource,
    RequirementObligation, RequirementSource, RequirementSourceContent, RequirementSources,
};

/// CR-051 r6：项目与知识库共用的 50 个内置图标（6 组，可清空回类型默认）。
pub const PROJECT_ICON_IDS: [&str; 50] = [
    // 通用（16）
    "code",
    "terminal",
    "globe",
    "database",
    "layers",
    "box",
    "wrench",
    "gauge",
    "bulb",
    "target",
    "sparkles",
    "book",
    "bookOpen",
    "library",
    "shield",
    "users",
    // 办公（7）
    "briefcase",
    "building",
    "calendar",
    "clipboard",
    "presentation",
    "mail",
    "idBadge",
    // 商业（8）
    "chartBar",
    "chartLine",
    "chartPie",
    "wallet",
    "receipt",
    "cart",
    "tag",
    "scale",
    // 内容（8）
    "megaphone",
    "camera",
    "music",
    "video",
    "mic",
    "newspaper",
    "pen",
    "brush",
    // 产品（8）
    "rocket",
    "bug",
    "puzzle",
    "flag",
    "compass",
    "flask",
    "robot",
    "cloud",
    // 生活（3）
    "school",
    "heart",
    "star",
];

/// CR-051 r6：10 个背景色卡（与前端 ICON_COLORS 一致）。
pub const ICON_COLOR_IDS: [&str; 10] = [
    "blue", "teal", "violet", "amber", "green", "rose", "indigo", "orange", "slate", "sand",
];

/// 解析色卡更新请求：None=保持；null/空串=清空回默认；其余必须命中 10 色白名单。
fn resolve_icon_color(raw: Option<Option<&str>>) -> Result<Option<Option<String>>, String> {
    match raw {
        None => Ok(None),
        Some(None) => Ok(Some(None)),
        Some(Some(value)) if value.trim().is_empty() => Ok(Some(None)),
        Some(Some(value)) if ICON_COLOR_IDS.contains(&value) => Ok(Some(Some(value.to_string()))),
        Some(Some(value)) => Err(format!("非法背景色卡 id：{}；仅支持 10 个内置色卡", value)),
    }
}

/// 解析项目图标更新请求：None=保持不变；null/空串=清空回类型默认；其余必须命中白名单。
/// 返回 `Option<Option<String>>`：None=不修改，Some(None)=清空，Some(Some(id))=设置。
fn resolve_project_icon(raw: Option<Option<&str>>) -> Result<Option<Option<String>>, String> {
    match raw {
        None => Ok(None),
        Some(None) => Ok(Some(None)),
        Some(Some(value)) if value.trim().is_empty() => Ok(Some(None)),
        Some(Some(value)) if PROJECT_ICON_IDS.contains(&value) => Ok(Some(Some(value.to_string()))),
        Some(Some(value)) => Err(format!("非法项目图标 id：{}；仅支持内置 50 个图标", value)),
    }
}

#[tauri::command]
pub fn list_projects() -> Result<Vec<Project>, String> {
    db::with_read_conn(list_projects_inner)
}

/// CR-201：普通项目列表；系统默认项目（`id='default'`）不在项目管理、计数与候选中显示。
fn list_projects_inner(conn: &rusqlite::Connection) -> Result<Vec<Project>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name, type, rootUri, icon, iconColor, createdAt, updatedAt, owner, description, tagsJson FROM project WHERE id <> ?1 ORDER BY updatedAt DESC")
        .map_err(|e| e.to_string())?;
    let mut projects: Vec<Project> = stmt
        .query_map([DEFAULT_PROJECT_ID], |r| {
            let tags_json: String = r.get(10)?;
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
                root_uri: clean_stored_root_uri(&r.get::<_, String>(3)?),
                icon: r.get(4)?,
                icon_color: r.get(5)?,
                created_at: r.get(6)?,
                updated_at: r.get(7)?,
                owner: r.get(8)?,
                description: r.get(9)?,
                tags: parse_tags(&tags_json),
                story_total: 0,
                story_done: 0,
                running_count: 0,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    // CR-072 / CR-163 / CR-165：在只读连接池上一次性聚合需求完成进度与活跃任务数。
    attach_project_stats(conn, &mut projects);
    Ok(projects)
}

/// CR-163：一次性装配「需求故事进度 + 活跃运行数」，避免逐项目 N+1 查询。
fn attach_project_stats(conn: &rusqlite::Connection, projects: &mut [Project]) {
    if projects.is_empty() {
        return;
    }
    let req_has = table_exists(conn, "requirement_index");
    let task_has = table_exists(conn, "execution_task");
    if !req_has && !task_has {
        return;
    }
    let mut story: std::collections::HashMap<String, (i64, i64)> =
        std::collections::HashMap::with_capacity(projects.len());
    let mut running: std::collections::HashMap<String, i64> =
        std::collections::HashMap::with_capacity(projects.len());
    if req_has {
        if let Ok(mut statement) = conn.prepare(
            "SELECT projectId,
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN status IN ('completed','已完成') THEN 1 ELSE 0 END), 0)
             FROM requirement_index
             WHERE type='story'
             GROUP BY projectId",
        ) {
            if let Ok(rows) = statement.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            }) {
                for row in rows.flatten() {
                    story.insert(row.0, (row.1, row.2));
                }
            }
        }
    }
    if task_has {
        if let Ok(mut statement) = conn.prepare(
            "SELECT projectId, COUNT(*)
             FROM execution_task
             WHERE status NOT IN ('succeeded','failed','cancelled','blocked','paused')
             GROUP BY projectId",
        ) {
            if let Ok(rows) =
                statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            {
                for row in rows.flatten() {
                    running.insert(row.0, row.1);
                }
            }
        }
    }
    for project in projects.iter_mut() {
        if let Some((total, done)) = story.get(&project.id) {
            project.story_total = *total;
            project.story_done = *done;
        }
        if let Some(count) = running.get(&project.id) {
            project.running_count = *count;
        }
    }
}

fn table_exists(conn: &rusqlite::Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1",
        [table],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

fn parse_tags(json: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(json).unwrap_or_default()
}

fn tags_json(tags: &[String]) -> String {
    serde_json::to_string(tags).unwrap_or_else(|_| "[]".into())
}

/// CR-201：幂等确保 `<数据根>/default-project` 存储目录与默认项目记录存在。
/// 不存在则插入固定字段记录；已存在时仅同步 name/type/rootUri（数据根切换后指向新目录），
/// 空白图标/色卡补默认值；不触碰 owner/description/tags、createdAt 或任何会话数据。
pub fn ensure_default_project(
    conn: &rusqlite::Connection,
    data_root: &Path,
) -> Result<Project, String> {
    let dir = data_root.join(crate::storage_layout::DEFAULT_PROJECT_CATEGORY);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("无法创建默认项目目录 {}：{e}", dir.display()))?;
    let root_uri = clean_stored_root_uri(&dir.to_string_lossy());
    let existing = conn
        .query_row(
            "SELECT icon, iconColor, createdAt, updatedAt FROM project WHERE id=?1",
            [DEFAULT_PROJECT_ID],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let (icon, icon_color, created_at, updated_at) = match existing {
        Some((icon, icon_color, created_at, updated_at)) => {
            let icon = icon
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_PROJECT_ICON.to_string());
            let icon_color = icon_color
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_PROJECT_ICON_COLOR.to_string());
            conn.execute(
                "UPDATE project SET name=?2, type=?3, rootUri=?4, icon=?5, iconColor=?6 WHERE id=?1",
                rusqlite::params![
                    DEFAULT_PROJECT_ID,
                    DEFAULT_PROJECT_NAME,
                    DEFAULT_PROJECT_KIND,
                    root_uri,
                    icon,
                    icon_color
                ],
            )
            .map_err(|e| e.to_string())?;
            (icon, icon_color, created_at, updated_at)
        }
        None => {
            let now = now_ms();
            conn.execute(
                "INSERT INTO project (id, name, type, rootUri, createdAt, updatedAt, owner, description, tagsJson, icon, iconColor)
                 VALUES (?1,?2,?3,?4,?5,?5,?6,?7,'[]',?8,?9)",
                rusqlite::params![
                    DEFAULT_PROJECT_ID,
                    DEFAULT_PROJECT_NAME,
                    DEFAULT_PROJECT_KIND,
                    root_uri,
                    now,
                    DEFAULT_PROJECT_OWNER,
                    DEFAULT_PROJECT_DESCRIPTION,
                    DEFAULT_PROJECT_ICON,
                    DEFAULT_PROJECT_ICON_COLOR
                ],
            )
            .map_err(|e| e.to_string())?;
            (
                DEFAULT_PROJECT_ICON.to_string(),
                DEFAULT_PROJECT_ICON_COLOR.to_string(),
                now,
                now,
            )
        }
    };
    // 回读其它字段，保证返回记录与库一致（owner/description/tags 由既有数据决定，不被 ensure 改写）。
    let (owner, description, tags_json): (String, String, String) = conn
        .query_row(
            "SELECT owner, description, tagsJson FROM project WHERE id=?1",
            [DEFAULT_PROJECT_ID],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(Project {
        id: DEFAULT_PROJECT_ID.to_string(),
        name: DEFAULT_PROJECT_NAME.to_string(),
        kind: DEFAULT_PROJECT_KIND.to_string(),
        root_uri,
        icon: Some(icon),
        icon_color: Some(icon_color),
        created_at,
        updated_at,
        owner,
        description,
        tags: parse_tags(&tags_json),
        story_total: 0,
        story_done: 0,
        running_count: 0,
    })
}

/// CR-201：工作区获取系统默认项目（幂等 ensure 并返回记录；仅工作区/归档按需使用）。
#[tauri::command]
pub fn workspace_default_project() -> Result<Project, String> {
    let root = crate::storage_layout::root()?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    ensure_default_project(conn, &root)
}

#[tauri::command]
pub fn create_project(
    name: String,
    kind: String,
    root_uri: String,
    owner: Option<String>,
    description: Option<String>,
    tags: Option<Vec<String>>,
    id: Option<String>,
) -> Result<Project, String> {
    if kind != "code" && kind != "work" {
        return Err("项目类型必须是 code 或 work".into());
    }
    let name = validated_project_name(&name)?.to_string();
    let canonical = accessible_project_directory(&root_uri)?;
    let owner = owner.unwrap_or_default().trim().to_string();
    let description = description.unwrap_or_default();
    let tags = tags.unwrap_or_default();
    let tags_json = tags_json(&tags);
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    // 同名校验
    let dup: i64 = conn
        .query_row("SELECT COUNT(*) FROM project WHERE name=?1", [&name], |r| {
            r.get::<_, i64>(0)
        })
        .map_err(|e| e.to_string())?;
    if dup > 0 {
        return Err(format!("已存在同名项目：{}", name));
    }
    let id = resolve_project_id(conn, id.as_deref())?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO project (id, name, type, rootUri, createdAt, updatedAt, owner, description, tagsJson) VALUES (?1,?2,?3,?4,?5,?5,?6,?7,?8)",
        rusqlite::params![id, name, kind, canonical.to_string_lossy(), now, owner, description, tags_json],
    )
    .map_err(|error| project_insert_error(conn, &id, error))?;
    Ok(Project {
        id,
        name,
        kind,
        root_uri: canonical.to_string_lossy().to_string(),
        icon: None,
        icon_color: None,
        created_at: now,
        updated_at: now,
        owner,
        description,
        tags,
        story_total: 0,
        story_done: 0,
        running_count: 0,
    })
}

fn validated_project_id(value: &str) -> Result<String, String> {
    let value = value.trim();
    let valid = (1..=64).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    if valid {
        Ok(value.to_string())
    } else {
        Err("项目标识须为 1～64 位 ASCII 字母、数字、连字符或下划线，且以字母或数字开头".into())
    }
}

fn resolve_project_id(
    conn: &rusqlite::Connection,
    requested: Option<&str>,
) -> Result<String, String> {
    let requested = requested
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(validated_project_id)
        .transpose()?;
    if let Some(id) = requested {
        if id == DEFAULT_PROJECT_ID {
            return Err("项目标识 default 为系统默认项目保留，不能创建".into());
        }
        let duplicate: i64 = conn
            .query_row("SELECT COUNT(*) FROM project WHERE id=?1", [&id], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;
        if duplicate > 0 {
            return Err(format!("项目标识已存在：{}", id));
        }
        return Ok(id);
    }
    loop {
        let candidate = new_id("proj");
        let duplicate: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM project WHERE id=?1",
                [&candidate],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        if duplicate == 0 {
            return Ok(candidate);
        }
    }
}

fn project_insert_error(conn: &rusqlite::Connection, id: &str, error: rusqlite::Error) -> String {
    if error.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
        let id_exists: i64 = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM project WHERE id=?1)",
                [id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if id_exists != 0 {
            return format!("项目标识已存在：{}", id);
        }
    }
    error.to_string()
}

#[tauri::command]
pub fn update_project(
    id: String,
    name: String,
    root_uri: Option<String>,
    icon: Option<Option<String>>,
    icon_color: Option<Option<String>>,
    owner: Option<String>,
    description: Option<String>,
    tags: Option<Vec<String>>,
) -> Result<Project, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut project = update_project_inner(
        conn,
        &id,
        &name,
        root_uri.as_deref(),
        icon.as_ref().map(|v| v.as_deref()),
        icon_color.as_ref().map(|v| v.as_deref()),
    )?;
    // CR-072：负责人/描述/标签为可选覆盖（None=保持），单独 UPDATE 不改变原有校验与事务语义。
    let mut changed = false;
    if let Some(o) = owner {
        let o = o.trim().to_string();
        conn.execute(
            "UPDATE project SET owner=?2 WHERE id=?1",
            rusqlite::params![id, o],
        )
        .map_err(|e| e.to_string())?;
        project.owner = o;
        changed = true;
    }
    if let Some(d) = description {
        conn.execute(
            "UPDATE project SET description=?2 WHERE id=?1",
            rusqlite::params![id, d],
        )
        .map_err(|e| e.to_string())?;
        project.description = d;
        changed = true;
    }
    if let Some(t) = tags {
        let j = tags_json(&t);
        conn.execute(
            "UPDATE project SET tagsJson=?2 WHERE id=?1",
            rusqlite::params![id, j],
        )
        .map_err(|e| e.to_string())?;
        project.tags = t;
        changed = true;
    }
    if changed {
        project.updated_at = now_ms();
        conn.execute(
            "UPDATE project SET updatedAt=?2 WHERE id=?1",
            rusqlite::params![id, project.updated_at],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(project)
}

fn validated_project_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("项目名称不能为空".into());
    }
    Ok(name)
}

/// 清理 Windows canonicalize 产生的 `\\?\` / `\\?\UNC\` 前缀，保证项目根在前后端一致（也避免 LSP 把
/// `\\?\D:\...` 中的 `?` 当作 URI 查询串）。
fn clean_stored_root_uri(raw: &str) -> String {
    crate::commands::lsp::external::strip_windows_verbatim(Path::new(raw))
        .to_string_lossy()
        .to_string()
}

fn accessible_project_directory(root_uri: &str) -> Result<PathBuf, String> {
    let canonical =
        std::fs::canonicalize(root_uri.trim()).map_err(|_| "项目目录不可访问".to_string())?;
    if !canonical.is_dir() || std::fs::read_dir(&canonical).is_err() {
        return Err("项目根必须是可访问的目录".into());
    }
    Ok(crate::commands::lsp::external::strip_windows_verbatim(
        &canonical,
    ))
}

/// CR-059：pub(crate) 供内置 AI 工具复用同一套更新校验（与 UI 命令语义一致）。
pub(crate) fn update_project_inner(
    conn: &rusqlite::Connection,
    id: &str,
    name: &str,
    root_uri: Option<&str>,
    icon: Option<Option<&str>>,
    icon_color: Option<Option<&str>>,
) -> Result<Project, String> {
    if id == DEFAULT_PROJECT_ID {
        return Err(DEFAULT_PROJECT_LOCKED.into());
    }
    let icon_update = resolve_project_icon(icon)?;
    let color_update = resolve_icon_color(icon_color)?;
    let name = validated_project_name(name)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut project = tx.query_row(
        "SELECT id, name, type, rootUri, icon, iconColor, createdAt, updatedAt FROM project WHERE id=?1", [id],
        |r| Ok(Project { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, root_uri: clean_stored_root_uri(&r.get::<_, String>(3)?), icon: r.get(4)?, icon_color: r.get(5)?, created_at: r.get(6)?, updated_at: r.get(7)?, owner: String::new(), description: String::new(), tags: Vec::new(), story_total: 0, story_done: 0, running_count: 0 }),
    ).map_err(|_| "项目不存在".to_string())?;
    let duplicate: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM project WHERE trim(name)=?1 AND id<>?2",
            [name, id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if duplicate > 0 {
        return Err(format!("已存在同名项目：{}", name));
    }
    let root = match root_uri {
        Some(root) => accessible_project_directory(root)?
            .to_string_lossy()
            .to_string(),
        None => project.root_uri.clone(),
    };
    if root != project.root_uri {
        // root_uri=Some 是确认后更换绑定，不迁移源文件；运行中禁止切换执行根。
        if crate::commands::chat::project_is_running(&tx, id)? {
            return Err("项目会话运行中，停止后才能更换目录".into());
        }
    }
    project.name = name.to_string();
    project.root_uri = root;
    project.updated_at = now_ms();
    tx.execute(
        "UPDATE project SET name=?2, rootUri=?3, updatedAt=?4 WHERE id=?1",
        rusqlite::params![id, project.name, project.root_uri, project.updated_at],
    )
    .map_err(|e| e.to_string())?;
    // CR-051：icon／iconColor 只在显式传入时更新；absent 保持既有值，清空写 NULL 回默认。
    // 旧项目（两列均为 NULL）保持原样显示，不在这里做任何批量映射。
    if let Some(next_icon) = icon_update {
        project.icon = next_icon.clone();
        tx.execute(
            "UPDATE project SET icon=?2 WHERE id=?1",
            rusqlite::params![id, project.icon],
        )
        .map_err(|e| e.to_string())?;
    }
    if let Some(next_color) = color_update {
        project.icon_color = next_color.clone();
        tx.execute(
            "UPDATE project SET iconColor=?2 WHERE id=?1",
            rusqlite::params![id, project.icon_color],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    // 保留 ID/type/会话/授权及旧目录全部内容；索引由 read_requirements 再从新根重建。
    Ok(project)
}

#[tauri::command]
pub fn delete_project(id: String) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    delete_project_inner(conn, &id)
}

fn delete_project_inner(conn: &rusqlite::Connection, id: &str) -> Result<(), String> {
    if id == DEFAULT_PROJECT_ID {
        return Err(DEFAULT_PROJECT_LOCKED.into());
    }
    conn.execute("DELETE FROM project WHERE id=?1", [id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM requirement_index WHERE projectId=?1", [id])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM project_library_grant WHERE projectId=?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 解析一个 Markdown 文件的 front matter（简化 YAML：key: value 逐行）。
/// CR-059：内置 AI 工具的需求文档写入器复用同一解析口径。
pub(crate) fn parse_front_matter(text: &str) -> std::collections::BTreeMap<String, String> {
    let mut map = std::collections::BTreeMap::new();
    if let Some(rest) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    {
        for line in rest.lines() {
            if line.trim() == "---" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                map.insert(k.trim().to_string(), v.trim().trim_matches('"').to_string());
            }
        }
    }
    map
}

/// 同步工具与初始化复用；所有文件IO在全局数据库锁外执行。
pub(crate) fn scan_requirements(
    root: &Path,
    project_id: &str,
) -> Result<Vec<RequirementNode>, String> {
    requirement_scan::scan(Some(root), project_id)
}

/// CR-032／双向同步最小安全底线：文档正文的 SHA-256 指纹（带算法前缀）。
pub fn document_hash(text: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("sha256:{:x}", Sha256::digest(text.as_bytes()))
}

/// 条件写入：先读当前内容比对 expectedDocumentHash，不符则拒绝覆盖，再原子替换。
///
/// 说明：文件系统没有跨进程原子 CAS，这里把校验窗口缩到最小；真正的并发写
/// 竞争防护仍需上层共同基线／三方合并（CR-032 完整能力，尚未实现）。
pub fn write_doc_checked(
    source_uri: &str,
    content: &str,
    expected_document_hash: &str,
) -> Result<String, String> {
    let current =
        std::fs::read_to_string(source_uri).map_err(|e| format!("读取当前文档失败：{e}"))?;
    let actual = document_hash(&current);
    if actual != expected_document_hash {
        return Err(format!(
            "DOCUMENT_CHANGED：磁盘文档已变化（当前 {actual}），拒绝覆盖；请重新读取后再提交"
        ));
    }
    write_doc(source_uri.to_string(), content.to_string())?;
    Ok(document_hash(content))
}

/// 同步内核保留给既有AI工具调用。
pub fn read_requirements(project_id: String) -> Result<Vec<RequirementNode>, String> {
    requirement_scan::scan(None, &project_id)
}

/// IPC仅在有界后台线程执行扫描；对外命令名不变。
#[tauri::command(rename = "read_requirements")]
pub async fn read_requirements_ipc(project_id: String) -> Result<Vec<RequirementNode>, String> {
    requirement_scan::background_scan(project_id).await
}

/// 读取任意文档正文（需求详情/预览）。
#[tauri::command]
pub async fn read_doc(source_uri: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::read_to_string(&source_uri).map_err(|e| format!("读取失败：{}", e))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 原子写文档：先写临时文件再替换（ADR-001 一致性要求）。
#[tauri::command]
pub fn write_doc(source_uri: String, content: String) -> Result<(), String> {
    let path = Path::new(&source_uri);
    let tmp = path.with_extension("md.tmp");
    std::fs::write(&tmp, &content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| format!("写入失败：{}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_preserves_identity_type_data_and_original_directory() {
        let root = std::env::temp_dir().join(new_id("project-test"));
        let old = root.join("old");
        let new = root.join("new");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(old.join("user.txt"), "keep").unwrap();
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT,type TEXT,rootUri TEXT,icon TEXT,iconColor TEXT,createdAt INTEGER,updatedAt INTEGER);
            CREATE TABLE session(id TEXT,projectId TEXT);
            CREATE TABLE requirement_index(projectId TEXT,entityId TEXT);
            INSERT INTO requirement_index VALUES('p1','story');").unwrap();
        conn.execute("INSERT INTO project VALUES('p1','one','code',?1,NULL,NULL,1,1),('p2','two','work',?1,NULL,NULL,1,1)", [old.to_string_lossy().as_ref()]).unwrap();
        assert!(update_project_inner(&conn, "p1", "  ", None, None, None).is_err());
        assert!(update_project_inner(&conn, "p1", " two ", None, None, None).is_err());
        let renamed = update_project_inner(&conn, "p1", " renamed ", None, None, None).unwrap();
        assert_eq!(renamed.name, "renamed");
        assert_eq!(renamed.root_uri, old.to_string_lossy());
        let updated = update_project_inner(
            &conn,
            "p1",
            "renamed",
            Some(new.to_str().unwrap()),
            None,
            None,
        )
        .unwrap();
        assert_eq!(updated.id, "p1");
        assert_eq!(updated.kind, "code");
        assert_eq!(updated.created_at, 1);
        assert_eq!(
            std::fs::read_to_string(old.join("user.txt")).unwrap(),
            "keep"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM requirement_index", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_icon_whitelist_clear_and_keep_semantics() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT,type TEXT,rootUri TEXT,icon TEXT,iconColor TEXT,createdAt INTEGER,updatedAt INTEGER);
            CREATE TABLE session(id TEXT,projectId TEXT);").unwrap();
        conn.execute(
            "INSERT INTO project VALUES('p1','one','code','D:/x',NULL,NULL,1,1)",
            [],
        )
        .unwrap();
        // 非法 id 服务端拒绝，不落库（r6 共享白名单后 rocket 已是成员；用未登记 id 验证）。
        assert!(resolve_project_icon(Some(Some("notAnIcon"))).is_err());
        assert!(
            update_project_inner(&conn, "p1", "one", None, Some(Some("notAnIcon")), None).is_err()
        );
        let stored: Option<String> = conn
            .query_row("SELECT icon FROM project WHERE id='p1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(stored, None);
        // 白名单内 id 保存成功。
        let set =
            update_project_inner(&conn, "p1", "one", None, Some(Some("briefcase")), None).unwrap();
        assert_eq!(set.icon.as_deref(), Some("briefcase"));
        // absent（None 外层）保持既有值不变。
        let kept = update_project_inner(&conn, "p1", "one2", None, None, None).unwrap();
        assert_eq!(kept.icon.as_deref(), Some("briefcase"));
        // 显式清空（空串或 null）写 NULL，展示层回类型默认。
        let cleared =
            update_project_inner(&conn, "p1", "one2", None, Some(Some("")), None).unwrap();
        assert_eq!(cleared.icon, None);
        let cleared2 = update_project_inner(&conn, "p1", "one2", None, Some(None), None).unwrap();
        assert_eq!(cleared2.icon, None);
        // 12 个白名单 id 全部可保存。
        for id in PROJECT_ICON_IDS {
            let saved =
                update_project_inner(&conn, "p1", "one2", None, Some(Some(id)), None).unwrap();
            assert_eq!(saved.icon.as_deref(), Some(id));
        }
    }

    #[test]
    fn project_root_must_be_accessible_directory_not_file() {
        let root = std::env::temp_dir().join(new_id("project-file-test"));
        std::fs::write(&root, "file").unwrap();
        assert!(accessible_project_directory(root.to_str().unwrap()).is_err());
        std::fs::remove_file(root).unwrap();
        assert!(validated_project_name("\n\t").is_err());
    }

    #[test]
    fn project_id_validation_trims_and_accepts_safe_case_sensitive_slugs() {
        assert_eq!(
            validated_project_id("  Booking_2026-1  ").unwrap(),
            "Booking_2026-1"
        );
        assert_eq!(validated_project_id("a").unwrap(), "a");
        assert!(validated_project_id("").is_err());
        assert!(validated_project_id("-leading").is_err());
        assert!(validated_project_id("with space").is_err());
        assert!(validated_project_id("with/slash").is_err());
        assert!(validated_project_id("with\\backslash").is_err());
        assert!(validated_project_id("项目").is_err());
        assert!(validated_project_id(&"a".repeat(65)).is_err());
        assert!(validated_project_id(&"a".repeat(64)).is_ok());
    }

    #[test]
    fn project_id_selection_uses_manual_value_or_unique_generated_id() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY);")
            .unwrap();
        conn.execute("INSERT INTO project(id) VALUES('Existing_ID')", [])
            .unwrap();
        assert_eq!(
            resolve_project_id(&conn, Some(" New-Project ")).unwrap(),
            "New-Project"
        );
        assert_eq!(
            resolve_project_id(&conn, Some("existing_id")).unwrap(),
            "existing_id"
        );
        assert!(resolve_project_id(&conn, Some("Existing_ID"))
            .unwrap_err()
            .contains("已存在"));
        let generated = resolve_project_id(&conn, None).unwrap();
        assert!(generated.starts_with("proj-"));
        conn.execute("INSERT INTO project(id) VALUES(?1)", [&generated])
            .unwrap();
        assert_ne!(generated, resolve_project_id(&conn, Some(" ")).unwrap());
    }

    #[test]
    fn project_id_insert_conflict_returns_a_correctable_duplicate_message() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY);")
            .unwrap();
        conn.execute("INSERT INTO project(id) VALUES('Raced_ID')", [])
            .unwrap();
        let error = conn
            .execute("INSERT INTO project(id) VALUES('Raced_ID')", [])
            .unwrap_err();
        assert_eq!(
            project_insert_error(&conn, "Raced_ID", error),
            "项目标识已存在：Raced_ID"
        );
    }

    /// CR-163：项目卡片进度改单次聚合后，必须同时认中文「已完成」与历史 `completed`。
    fn project_fixture(id: &str, kind: &str) -> Project {
        Project {
            id: id.into(),
            name: id.into(),
            kind: kind.into(),
            root_uri: format!("D:/{id}"),
            icon: None,
            icon_color: None,
            created_at: 1,
            updated_at: 1,
            owner: String::new(),
            description: String::new(),
            tags: Vec::new(),
            story_total: 0,
            story_done: 0,
            running_count: 0,
        }
    }

    #[test]
    fn cr163_project_stats_accept_chinese_and_legacy_completed_status() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE requirement_index(projectId TEXT, entityId TEXT, type TEXT, status TEXT);
             CREATE TABLE execution_task(projectId TEXT, status TEXT);
             INSERT INTO requirement_index VALUES
               ('p1','S1','story','已完成'),
               ('p1','S2','story','completed'),
               ('p1','S3','story','开发中'),
               ('p1','S4','story',NULL),
               ('p1','F1','feature','已完成'),
               ('p2','S5','story','待验收');
             INSERT INTO execution_task VALUES ('p1','running'),('p1','succeeded'),('p2','queued');",
        )
        .unwrap();
        let mut projects = vec![
            project_fixture("p1", "code"),
            project_fixture("p2", "code"),
            project_fixture("p3", "work"),
        ];
        attach_project_stats(&conn, &mut projects);
        // p1 只统计 type='story'：4 条，其中中文「已完成」与 completed 各 1 条。
        assert_eq!((projects[0].story_total, projects[0].story_done), (4, 2));
        assert_eq!(projects[0].running_count, 1);
        assert_eq!((projects[1].story_total, projects[1].story_done), (1, 0));
        assert_eq!(projects[1].running_count, 1);
        // 没有统计行的项目保持 0，不因聚合而丢默认值。
        assert_eq!((projects[2].story_total, projects[2].story_done), (0, 0));
        assert_eq!(projects[2].running_count, 0);
    }

    // ---------- CR-201：系统默认项目 ----------

    fn default_project_db() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE project(id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, rootUri TEXT NOT NULL,
                icon TEXT, iconColor TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                owner TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', tagsJson TEXT NOT NULL DEFAULT '[]');
             CREATE TABLE session(id TEXT PRIMARY KEY, projectId TEXT);
             CREATE TABLE requirement_index(projectId TEXT, entityId TEXT, type TEXT, status TEXT);
             CREATE TABLE project_library_grant(projectId TEXT, libraryId TEXT);",
        )
        .unwrap();
        conn
    }

    fn temp_data_root(tag: &str) -> PathBuf {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap_or_else(|_| std::env::temp_dir());
        let dir = base.join(format!("nc-cr201-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cr201_ensure_default_project_inserts_fixed_record_and_storage_dir() {
        let conn = default_project_db();
        let root = temp_data_root("insert");
        let project = ensure_default_project(&conn, &root).unwrap();
        assert_eq!(project.id, "default");
        assert_eq!(project.name, "默认项目");
        assert_eq!(project.kind, "work");
        assert_eq!(
            project.root_uri,
            root.join("default-project").to_string_lossy()
        );
        assert_eq!(project.icon.as_deref(), Some("sparkles"));
        assert_eq!(project.icon_color.as_deref(), Some("blue"));
        assert_eq!(project.owner, "");
        assert!(project.description.contains("临时任务"));
        assert!(project.tags.is_empty());
        assert!(
            root.join("default-project").is_dir(),
            "独立存储目录必须创建"
        );
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM project WHERE id='default'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(project.created_at, project.updated_at);
        let (stored_name, stored_root, stored_type): (String, String, String) = conn
            .query_row(
                "SELECT name, rootUri, type FROM project WHERE id='default'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(stored_name, "默认项目");
        assert_eq!(stored_root, project.root_uri);
        assert_eq!(stored_type, "work");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cr201_ensure_default_project_is_idempotent_and_syncs_fixed_fields_only() {
        let conn = default_project_db();
        let root_a = temp_data_root("sync-a");
        let root_b = temp_data_root("sync-b");
        let first = ensure_default_project(&conn, &root_a).unwrap();
        conn.execute(
            "INSERT INTO project (id,name,type,rootUri,createdAt,updatedAt) VALUES ('p1','普通项目','code','D:/p1',5,9)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session(id,projectId) VALUES ('t1','default'),('s1','p1')",
            [],
        )
        .unwrap();

        // 同根重复 ensure：不新增记录、不改 createdAt/updatedAt、不动普通项目与会话。
        let again = ensure_default_project(&conn, &root_a).unwrap();
        assert_eq!(again.created_at, first.created_at);
        assert_eq!(again.updated_at, first.updated_at);
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM project WHERE id='default'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM project WHERE id='p1' AND updatedAt=9",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM session", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );

        // 模拟既有数据与用户/环境变更：非空图标保留、空色卡补默认；owner/description/tags 不被改写。
        conn.execute(
            "UPDATE project SET name='临时名称', icon='briefcase', iconColor=NULL, owner='林知夏', description='保留描述', tagsJson='[\"临时\"]' WHERE id='default'",
            [],
        )
        .unwrap();
        let synced = ensure_default_project(&conn, &root_b).unwrap();
        assert_eq!(synced.name, "默认项目");
        assert_eq!(synced.kind, "work");
        assert_eq!(
            synced.root_uri,
            root_b.join("default-project").to_string_lossy()
        );
        assert!(root_b.join("default-project").is_dir());
        assert_eq!(synced.icon.as_deref(), Some("briefcase"), "非空图标保留");
        assert_eq!(synced.icon_color.as_deref(), Some("blue"), "空色卡补默认");
        assert_eq!(synced.owner, "林知夏");
        assert_eq!(synced.description, "保留描述");
        assert_eq!(synced.tags, vec!["临时".to_string()]);
        assert_eq!(synced.created_at, first.created_at, "createdAt 不变");
        assert_eq!(
            synced.updated_at, first.updated_at,
            "updatedAt 不变避免列表顺序抖动"
        );
        let (stored_root, stored_icon, stored_color): (String, String, String) = conn
            .query_row(
                "SELECT rootUri, icon, iconColor FROM project WHERE id='default'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(stored_root, synced.root_uri);
        assert_eq!(stored_icon, "briefcase");
        assert_eq!(stored_color, "blue");
        // 关联会话与其它项目不被 ensure 改动。
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM session WHERE projectId='default'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM project WHERE id='p1' AND rootUri='D:/p1'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );

        // 空图标与空色卡同时缺失时补默认值。
        conn.execute(
            "UPDATE project SET icon=NULL, iconColor=NULL WHERE id='default'",
            [],
        )
        .unwrap();
        let restored = ensure_default_project(&conn, &root_b).unwrap();
        assert_eq!(restored.icon.as_deref(), Some("sparkles"));
        assert_eq!(restored.icon_color.as_deref(), Some("blue"));
        let _ = std::fs::remove_dir_all(&root_a);
        let _ = std::fs::remove_dir_all(&root_b);
    }

    #[test]
    fn cr201_list_projects_excludes_default_project() {
        let conn = default_project_db();
        let root = temp_data_root("list");
        ensure_default_project(&conn, &root).unwrap();
        conn.execute(
            "INSERT INTO project (id,name,type,rootUri,createdAt,updatedAt) VALUES ('p1','普通项目','code','D:/p1',5,9)",
            [],
        )
        .unwrap();
        let list = list_projects_inner(&conn).unwrap();
        assert_eq!(
            list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["p1"],
            "默认项目不出现在项目列表"
        );
        // 普通项目统计仍按既有逻辑聚合（不会因新增默认项目而受影响）。
        conn.execute(
            "INSERT INTO requirement_index(projectId, entityId, type, status) VALUES ('p1','S1','story','待验收'),('default','T1','story','待验收')",
            [],
        )
        .unwrap();
        let list = list_projects_inner(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].story_total, 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cr201_default_project_id_is_reserved_and_cannot_be_modified_or_deleted() {
        let conn = default_project_db();
        let root = temp_data_root("guard");
        ensure_default_project(&conn, &root).unwrap();
        assert!(resolve_project_id(&conn, Some("default"))
            .unwrap_err()
            .contains("保留"));
        assert!(
            resolve_project_id(&conn, Some(" normal-id ")).is_ok(),
            "其它合法项目标识仍可创建"
        );
        assert_eq!(
            update_project_inner(&conn, "default", "改名", None, None, None).unwrap_err(),
            "默认项目为系统内置，不能修改/删除"
        );
        assert_eq!(
            delete_project_inner(&conn, "default").unwrap_err(),
            "默认项目为系统内置，不能修改/删除"
        );
        let (name, root_uri): (String, String) = conn
            .query_row(
                "SELECT name, rootUri FROM project WHERE id='default'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(name, "默认项目");
        assert_eq!(root_uri, root.join("default-project").to_string_lossy());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cr201_delete_project_still_removes_ordinary_project_rows_only() {
        let conn = default_project_db();
        conn.execute(
            "INSERT INTO project (id,name,type,rootUri,createdAt,updatedAt) VALUES ('p1','普通项目','code','D:/p1',5,9)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO requirement_index(projectId, entityId) VALUES ('p1','S1'),('default','T1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO project_library_grant(projectId, libraryId) VALUES ('p1','kb1'),('default','kb1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO session(id,projectId) VALUES ('s1','p1'),('t1','default')",
            [],
        )
        .unwrap();
        delete_project_inner(&conn, "p1").unwrap();
        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT COUNT(*) FROM project WHERE id='p1'"), 0);
        assert_eq!(
            count("SELECT COUNT(*) FROM requirement_index WHERE projectId='p1'"),
            0
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM project_library_grant WHERE projectId='p1'"),
            0
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM session WHERE projectId='p1'"),
            1
        );
        // 其它项目（含默认项目）的索引与授权不受删除普通项目影响。
        assert_eq!(
            count("SELECT COUNT(*) FROM requirement_index WHERE projectId='default'"),
            1
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM project_library_grant WHERE projectId='default'"),
            1
        );
        assert_eq!(
            count("SELECT COUNT(*) FROM session WHERE projectId='default'"),
            1
        );
    }
}
