//! 测试宿主接缝：只提供测试会话/项目查询和“无worktree”环境。
//! 路径句柄与私密目录/知识权限算法直接编译生产模块，不在这里复制。
pub mod ai_tools {
    use std::path::PathBuf;
    #[derive(Clone)]
    pub struct ToolContext {
        pub project_id: Option<String>,
        pub data_dir: PathBuf,
        pub execution_feature_id: Option<String>,
        pub session_id: Option<String>,
    }
    fn validate_context(
        conn: &rusqlite::Connection,
        ctx: &ToolContext,
        session: &str,
    ) -> Result<(), String> {
        let project: Option<String> = conn
            .query_row(
                "SELECT projectId FROM session WHERE id=?1",
                [session],
                |row| row.get(0),
            )
            .map_err(|_| "TEST_SESSION_MISSING")?;
        if ctx.session_id.as_deref() != Some(session) || project != ctx.project_id {
            return Err("TEST_SESSION_MISMATCH".into());
        }
        Ok(())
    }
    fn project_root_uri(conn: &rusqlite::Connection, project: &str) -> Result<PathBuf, String> {
        conn.query_row(
            "SELECT rootUri FROM project WHERE id=?1",
            [project],
            |row| row.get::<_, String>(0),
        )
        .map(PathBuf::from)
        .map_err(|_| "TEST_PROJECT_MISSING".into())
    }
    include!(concat!(env!("OUT_DIR"), "/policy.rs"));
}
pub mod chat_worktree {
    use std::path::{Path, PathBuf};
    pub struct Binding {
        root: PathBuf,
    }
    impl Binding {
        pub fn cwd(&self) -> &Path {
            &self.root
        }
        pub fn source(&self) -> &Path {
            &self.root
        }
    }
    pub fn active(
        _conn: &rusqlite::Connection,
        _project: &str,
        _session: Option<&str>,
    ) -> Result<Option<Binding>, String> {
        Ok(None)
    }
}
