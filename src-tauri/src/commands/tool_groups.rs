//! CR-095：工具分组与按项目类型的默认暴露集。
//!
//! 目标：平台 system 只列"该类型默认可用"的工具组与工具名，平台每轮 tools 也
//! 只为默认组注入完整 schema，减少无关工具的 token 与注意力噪声。
//! CR-107：按会话持久加载额外组；加载只改变 schema 可见性，不产生业务授权。

use rusqlite::{Connection, OptionalExtension};
use std::collections::HashSet;

pub struct ToolGroup {
    pub id: &'static str,
    pub label: &'static str,
    pub tools: &'static [&'static str],
}

pub const TOOL_GROUPS: &[ToolGroup] = &[
    ToolGroup {
        id: "core",
        label: "基础",
        tools: &[
            "get_context",
            "read_skill",
            "discover_tools",
            "enable_tool_group",
        ],
    },
    ToolGroup {
        id: "knowledge",
        label: "知识库",
        tools: &[
            "knowledge_list",
            "knowledge_search",
            "knowledge_read",
            "knowledge_write",
            "knowledge_publish",
            "knowledge_delete",
            "knowledge_read_many",
            "knowledge_links",
            "knowledge_graph",
            "knowledge_entities",
            "knowledge_cards",
            "knowledge_create",
            "knowledge_update",
            "knowledge_recycle",
            "knowledge_restore",
            "knowledge_operation_status",
        ],
    },
    ToolGroup {
        id: "files",
        label: "文件",
        tools: &["fs_read", "fs_grep", "fs_glob"],
    },
    ToolGroup {
        id: "project",
        label: "项目与需求",
        tools: &[
            "list_projects",
            "create_project",
            "update_project",
            "get_requirements",
            "read_requirement_doc",
            "write_requirement_doc",
            "list_kbs",
            "create_kb",
            "dispatch_work",
            "orchestration_template_draft",
            "requirement_sources",
            "requirement_manifest",
            "reverse_generate",
            "reverse_list",
            "reverse_read",
            "reverse_document",
            "reverse_source_snapshot",
            "reverse_source_read",
            "reverse_propose_assisted",
            "reverse_revision_read",
            "execution_task_list",
            "execution_event_list",
            "execution_status",
            "execution_start",
            "execution_stop",
        ],
    },
    ToolGroup {
        id: "memory",
        label: "记忆",
        tools: &[
            "memory_search",
            "memory_save",
            "memory_list",
            "memory_forget",
            "profile_get",
        ],
    },
    ToolGroup {
        id: "search",
        label: "联网搜索",
        tools: &[
            "web_search",
            "web_fetch",
            "advanced_search",
            "multi_search",
            "platform_search",
            "video_search",
        ],
    },
    ToolGroup {
        id: "browser",
        label: "浏览器",
        tools: &[
            "browser_tabs",
            "browser_navigate",
            "browser_snapshot",
            "browser_act",
            "browser_wait",
            "browser_screenshot",
            "browser_diagnostics",
            "browser_batch",
        ],
    },
    ToolGroup {
        id: "server",
        label: "服务器",
        tools: &[
            "list_servers",
            "save_server",
            "ssh_connect",
            "ssh_disconnect",
            "ssh_exec",
            "ssh_exec_status",
            "server_prepare_upload",
            "server_prepare_download",
            "server_prepare_deploy",
            "server_operation_status",
            "server_deployment_plan",
            "server_deployment_status",
            "server_prepare_software_deployment",
            "server_request_deployment_approval",
            "server_reconcile_deployment",
            "server_cancel_deployment",
        ],
    },
    ToolGroup {
        id: "artifacts",
        label: "已发布产物",
        tools: &[
            "artifact_publication_list",
            "artifact_publication_detail",
            "artifact_publication_read",
        ],
    },
    ToolGroup {
        id: "media",
        label: "生图",
        tools: &[
            "generate_image",
            "image_artifact_read",
            "image_artifact_export",
        ],
    },
    ToolGroup {
        id: "panel",
        label: "预览面板",
        tools: &["open_panel"],
    },
];

/// 项目类型（code/work/未绑定）对应的默认工具组。
pub fn default_group_ids(kind: &str) -> &'static [&'static str] {
    match kind {
        // CR-111 / CB-01: project/server keep their complete schemas behind explicit
        // per-session loading. Never trim an already-loaded group to make a turn fit.
        "code" => &["core", "knowledge", "files", "memory", "search"],
        "work" => &[
            "core",
            "knowledge",
            "files",
            "memory",
            "search",
            "panel",
            "media",
        ],
        _ => &["core", "knowledge", "memory", "search"],
    }
}

/// 按默认组过滤后的工具组（用于 system 能力目录）。
pub fn groups_for(kind: &str) -> impl Iterator<Item = &'static ToolGroup> {
    let ids = default_group_ids(kind);
    TOOL_GROUPS.iter().filter(move |g| ids.contains(&g.id))
}

/// 默认组内全部工具名（用于 platform tools 过滤）。
pub fn allowed_tool_names(kind: &str) -> std::collections::HashSet<&'static str> {
    let ids = default_group_ids(kind);
    let mut set = std::collections::HashSet::new();
    for group in TOOL_GROUPS {
        if ids.contains(&group.id) {
            set.extend(group.tools.iter().copied());
        }
    }
    set
}

/// CR-095 修订：普通会话的 schema 不再按组裁剪。工具组只用于系统提示分组和
/// `discover_tools` 目录展示；是否真正可调用仍由总闸、单项开关和业务授权决定。
pub fn all_tool_names() -> HashSet<&'static str> {
    TOOL_GROUPS
        .iter()
        .flat_map(|group| group.tools.iter().copied())
        .collect()
}

fn load_key(session_id: &str) -> String {
    format!("aiTools.loadedGroups:{session_id}")
}

/// Missing or invalid historical state never adds tools. A disabled capability remains
/// filtered separately at both schema construction and invocation time.
pub fn loaded_group_ids(
    conn: &Connection,
    session_id: Option<&str>,
) -> Result<Vec<String>, String> {
    let Some(sid) = session_id.filter(|s| !s.trim().is_empty()) else {
        return Ok(Vec::new());
    };
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM session WHERE id=?1)",
            [sid],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Ok(Vec::new());
    }
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
            [load_key(sid)],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();
    let values: Vec<String> = raw
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default();
    Ok(values
        .into_iter()
        .filter(|id| TOOL_GROUPS.iter().any(|g| g.id == id))
        .collect())
}

pub fn allowed_tool_names_for_session(
    conn: &Connection,
    kind: &str,
    session_id: Option<&str>,
) -> Result<HashSet<&'static str>, String> {
    let mut names = allowed_tool_names(kind);
    let loaded = loaded_group_ids(conn, session_id)?;
    for group in TOOL_GROUPS
        .iter()
        .filter(|g| loaded.iter().any(|id| id == g.id))
    {
        names.extend(group.tools.iter().copied());
    }
    Ok(names)
}

/// The session id is supplied by the host, never accepted from model arguments.
/// No project/knowledge/server grant or permission mode is modified here.
pub fn enable_group(
    conn: &Connection,
    session_id: &str,
    group_id: &str,
) -> Result<Vec<String>, String> {
    if !TOOL_GROUPS.iter().any(|g| g.id == group_id) {
        return Err(format!("未知工具组：{group_id}"));
    }
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM session WHERE id=?1)",
            [session_id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err("会话不存在，不能登记工具组".into());
    }
    // A single write transaction makes concurrent group loads a union rather than last-writer-wins.
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut groups = loaded_group_ids(&tx, Some(session_id))?;
    if !groups.iter().any(|g| g == group_id) {
        groups.push(group_id.to_owned());
    }
    groups.sort();
    groups.dedup();
    let value = serde_json::to_string(&groups).map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3)
                ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![load_key(session_id), value, crate::models::now_ms()]).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));
            CREATE TABLE session(id TEXT PRIMARY KEY);INSERT INTO session VALUES('a'),('b');").unwrap();
        conn
    }
    #[test]
    fn cr107_loaded_groups_are_persistent_scoped_and_do_not_change_defaults() {
        let conn = fixture();
        assert!(!allowed_tool_names_for_session(&conn, "work", Some("a"))
            .unwrap()
            .contains("ssh_exec"));
        enable_group(&conn, "a", "server").unwrap();
        enable_group(&conn, "a", "panel").unwrap();
        assert_eq!(
            loaded_group_ids(&conn, Some("a")).unwrap(),
            vec!["panel", "server"]
        );
        assert!(allowed_tool_names_for_session(&conn, "work", Some("a"))
            .unwrap()
            .contains("ssh_exec"));
        assert!(!allowed_tool_names_for_session(&conn, "work", Some("b"))
            .unwrap()
            .contains("ssh_exec"));
        assert!(!allowed_tool_names("work").contains("ssh_exec"));
        assert!(enable_group(&conn, "a", "admin").is_err());
        assert!(enable_group(&conn, "missing", "server").is_err());
    }
    #[test]
    fn cr107_invalid_saved_groups_fail_closed() {
        let conn = fixture();
        conn.execute(
            "INSERT INTO setting_default VALUES('global',?1,?2,0)",
            rusqlite::params![load_key("a"), r#"["unknown"]"#],
        )
        .unwrap();
        assert!(loaded_group_ids(&conn, Some("a")).unwrap().is_empty());
    }

    #[test]
    fn all_tool_names_are_independent_of_default_groups() {
        let names = all_tool_names();
        for group in TOOL_GROUPS {
            for name in group.tools {
                assert!(names.contains(name), "missing {}", name);
            }
        }
        assert!(names.contains("ssh_exec"));
        assert!(names.contains("list_servers"));
    }

    #[test]
    fn all_tool_names_cover_the_workbench_catalog() {
        let names = all_tool_names();
        for def in crate::commands::ai_tools::workbench_tools() {
            assert!(
                names.contains(def.name),
                "tool group catalog is missing enabled workbench tool {}",
                def.name
            );
        }
    }
}
