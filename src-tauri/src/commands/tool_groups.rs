//! 平台工具目录的展示分组，不参与工具启停或项目权限判断。

pub struct ToolGroup {
    pub id: &'static str,
    pub label: &'static str,
    pub tools: &'static [&'static str],
}

pub const TOOL_GROUPS: &[ToolGroup] = &[
    ToolGroup { id: "core", label: "基础", tools: &["get_context", "read_skill"] },
    ToolGroup {
        id: "knowledge",
        label: "知识库",
        tools: &[
            "knowledge_list", "knowledge_search", "knowledge_read",
            "knowledge_write", "knowledge_publish", "knowledge_delete", "knowledge_read_many", "knowledge_links", "knowledge_graph", "knowledge_entities",
        ],
    },
    ToolGroup { id: "files", label: "文件", tools: &["fs_read", "fs_grep", "fs_glob"] },
    ToolGroup {
        id: "project",
        label: "项目与需求",
        tools: &[
            "list_projects", "create_project", "update_project", "get_requirements",
            "read_requirement_doc", "write_requirement_doc", "list_kbs", "create_kb",
            "dispatch_work",
        ],
    },
    ToolGroup {
        id: "memory",
        label: "记忆",
        tools: &["memory_search", "memory_save", "memory_list", "memory_forget", "profile_get"],
    },
    ToolGroup { id: "search", label: "联网搜索", tools: &["web_search", "web_fetch"] },
    ToolGroup { id: "browser", label: "浏览器", tools: &["browser_tabs", "browser_navigate", "browser_snapshot", "browser_act", "browser_wait", "browser_screenshot", "browser_diagnostics"] },
    ToolGroup { id: "server", label: "服务器", tools: &["list_servers", "save_server", "ssh_connect", "ssh_disconnect", "ssh_exec", "ssh_exec_status"] },
    ToolGroup { id: "media", label: "生图", tools: &["generate_image"] },
    ToolGroup { id: "panel", label: "预览面板", tools: &["open_panel"] },
];
