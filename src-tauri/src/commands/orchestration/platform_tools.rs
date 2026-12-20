//! CR-155: project-bound workbench tools for ordinary execution nodes.
//!
//! Chat sessions carry their own session/turn identity and approval bridge. A
//! node attempt has a different identity, so it must not impersonate a chat
//! session. Read tools keep their business guards; explicitly project-bound
//! writes require the node broker's per-call claim and the original grant/CAS.

use crate::commands::ai_tools::{self, ToolContext};
use serde_json::Value;

#[path = "node_tool_broker.rs"]
pub(crate) mod broker;

pub(super) struct NodePlatformTools {
    context: ToolContext,
    readonly: bool,
}

impl NodePlatformTools {
    pub(super) fn new(project_id: &str, readonly: bool) -> Result<Self, String> {
        let data_dir = crate::storage_layout::root()?;
        Ok(Self {
            context: ToolContext {
                project_id: Some(project_id.to_owned()),
                data_dir,
                execution_feature_id: None,
                session_id: None,
            },
            readonly,
        })
    }

    /// Names projected into the node MCP catalog, excluding names owned by the
    /// node file tools used for writes and frozen-range reads.
    pub(super) fn names(&self) -> Result<Vec<String>, String> {
        self.catalog()?
            .as_array()
            .ok_or_else(|| "NODE_PLATFORM_CATALOG_INVALID".to_string())?
            .iter()
            .map(|tool| {
                tool["name"]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "NODE_PLATFORM_CATALOG_INVALID".to_string())
            })
            .collect()
    }

    pub(super) fn catalog(&self) -> Result<Value, String> {
        let tools = ai_tools::node_platform_catalog(&self.context, self.readonly)?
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
        self.call_checked(name, args, &|| {
            if crate::commands::platform_agent::is_write_tool(name) {
                Err("NODE_PLATFORM_WRITE_DENIED：写工具必须绑定真实节点逐次批准".into())
            } else {
                Ok(())
            }
        })
    }

    pub(super) fn call_checked(
        &self,
        name: &str,
        args: &Value,
        claim: &dyn Fn() -> Result<(), String>,
    ) -> Result<Value, String> {
        if super::EXECUTION_FILE_TOOLS.contains(&name) {
            return Err("EXECUTION_TOOL_DENIED：文件工具由节点受限适配器处理".into());
        }
        // Reject a guessed write before catalogue IO when this is a read-only projection.
        if self.readonly && crate::commands::platform_agent::is_write_tool(name) {
            return Err("NODE_PLATFORM_WRITE_DENIED：只读节点不能调用写工具".into());
        }
        ai_tools::node_platform_call(&self.context, name, args, self.readonly, claim)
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
            readonly: true,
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
