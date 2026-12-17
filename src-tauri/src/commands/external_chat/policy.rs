//! 退役执行器只读历史保留；任何新运行/配置目标均明确拒绝。
pub(crate) fn require_active(id: Option<&str>) -> Result<(), String> {
    match id {
        Some("zcode") => {
            Err("executorRetired：ZCode 已移除；历史保留，请新建会话选择其他执行器".into())
        }
        Some("antigravity") => {
            Err("executorCancelled：Antigravity 已取消；请使用当前执行器目录".into())
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn retired_identity_is_never_rewritten_to_another_runtime() {
        for id in ["zcode", "antigravity"] {
            assert!(super::require_active(Some(id)).is_err());
        }
        for id in ["codex", "claude", "grok", "mimo", "dsh", "kimi"] {
            assert!(super::require_active(Some(id)).is_ok());
        }
        assert!(super::require_active(None).is_ok());
    }
}
