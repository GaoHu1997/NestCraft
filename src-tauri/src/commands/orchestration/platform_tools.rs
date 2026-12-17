//! CR-155: read-only workbench tools for ordinary ACP execution nodes.
//!
//! Chat sessions carry their own session/turn identity and approval bridge. A
//! node attempt has a different identity, so it must not impersonate a chat
//! session. This module exposes only the platform tools classified as read-only;
//! every write stays on the approved file-tool surface.

use crate::commands::ai_tools::{self, ToolContext};
use serde_json::Value;

pub(super) struct NodePlatformTools {
    context: ToolContext,
}

impl NodePlatformTools {
    pub(super) fn new(project_id: &str) -> Result<Self, String> {
        let data_dir = crate::storage_layout::root()?;
        Ok(Self {
            context: ToolContext {
                project_id: Some(project_id.to_owned()),
                data_dir,
                execution_feature_id: None,
                session_id: None,
            },
        })
    }

    /// Names projected into the node MCP catalog, excluding names owned by the
    /// node file tools used for writes and frozen-range reads.
    pub(super) fn names(&self) -> Result<Vec<String>, String> {
        Ok(self
            .catalog()?
            .as_array()
            .map(|tools| {
                tools
                    .iter()
                    .filter_map(|tool| tool["name"].as_str())
                    .filter(|name| !super::EXECUTION_FILE_TOOLS.contains(name))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default())
    }

    pub(super) fn catalog(&self) -> Result<Value, String> {
        let tools = ai_tools::readonly_platform_catalog(&self.context)?
            .into_iter()
            .filter(|tool| {
                tool["name"]
                    .as_str()
                    .is_some_and(|name| !super::EXECUTION_FILE_TOOLS.contains(&name))
            })
            .collect::<Vec<_>>();
        Ok(Value::Array(tools))
    }

    pub(super) fn call(&self, name: &str, args: &Value) -> Result<Value, String> {
        if super::EXECUTION_FILE_TOOLS.contains(&name) {
            return Err("EXECUTION_TOOL_DENIED：文件工具由节点受限适配器处理".into());
        }
        ai_tools::readonly_platform_call(&self.context, name, args)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tools() -> NodePlatformTools {
        NodePlatformTools {
            context: ToolContext {
                project_id: Some("project-fixture".into()),
                data_dir: std::path::PathBuf::from("."),
                execution_feature_id: None,
                session_id: None,
            },
        }
    }

    #[test]
    fn node_file_tools_are_not_served_by_the_platform_surface() {
        for name in ["fs_read", "fs_glob", "fs_grep", "fs_write", "fs_edit"] {
            assert!(
                tools().call(name, &serde_json::json!({})).is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn platform_writes_are_rejected_before_any_database_access() {
        for name in ["write_requirement_doc", "execution_start", "create_project"] {
            let error = tools().call(name, &serde_json::json!({})).unwrap_err();
            assert!(
                error.contains("NODE_PLATFORM_WRITE_DENIED"),
                "{name}: {error}"
            );
        }
    }
}
