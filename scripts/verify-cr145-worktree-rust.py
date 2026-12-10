"""Run frozen production worktree/file-policy code without unrelated full-crate test modules."""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
base = Path(tempfile.mkdtemp(prefix="nestcraft-cr145-rust-"))
src = base / "src"
src.mkdir()
(src / "commands/ai_tools").mkdir(parents=True)
manifest = (root / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
dependencies = []
for name in ["tauri", "tokio", "rusqlite", "serde", "uuid", "sha2"]:
    dependencies.append(re.search(r"^" + name + r" = .+$", manifest, re.MULTILINE).group())
(base / "Cargo.toml").write_text(
    '[package]\nname="cr145-worktree-probe"\nversion="0.0.0"\nedition="2021"\n'
    '[dependencies]\n' + '\n'.join(dependencies) + '\n', encoding="utf-8")
(base / "Cargo.lock").write_bytes((root / "src-tauri/Cargo.lock").read_bytes())
source_hashes = {}
for name in ["chat_worktree.rs", "chat_worktree_tests.rs", "ai_file_scope.rs", "fs_guard.rs"]:
    source = (root / "src-tauri/src/commands" / name).read_bytes()
    source_hashes[name] = hashlib.sha256(source).hexdigest()
    text = source.decode("utf-8").replace("\r\n", "\n")
    if name == "ai_file_scope.rs":
        # Only exclude that module's unrelated TestDb fixture. CR145's policy test stays intact.
        text = text.split("#[cfg(test)]")[0].split("#[cfg(all(test,")[0]
    folder = {"ai_file_scope.rs": "commands/ai_tools", "fs_guard.rs": "."}.get(name, "commands")
    (src / folder / name).write_text(text, encoding="utf-8", newline="\n")

(src / "lib.rs").write_text(r'''
pub mod models {
    pub fn new_id(prefix: &str) -> String { format!("{prefix}-{}", uuid::Uuid::new_v4().simple()) }
    pub struct SessionMeta { pub id: String, pub project_id: Option<String> }
}
pub mod util { pub fn resolve_command(name: &str) -> String { name.into() } }
pub mod db {
    static DB: std::sync::Mutex<Option<rusqlite::Connection>> = std::sync::Mutex::new(None);
    pub fn conn() -> Result<std::sync::MutexGuard<'static, Option<rusqlite::Connection>>, String> { DB.lock().map_err(|e| e.to_string()) }
}
pub mod storage_layout {
    pub fn active_root() -> Result<std::path::PathBuf, String> { Err("probe has no product data".into()) }
    pub struct StartupMode;
    impl StartupMode { pub fn from_env() -> Self { Self } pub fn is_smoke(&self) -> bool { true } }
}
#[path="fs_guard.rs"] pub mod fs_guard;
pub mod commands;
#[derive(Clone)] pub struct ToolContext { pub project_id: Option<String>, pub session_id: Option<String>, pub data_dir: std::path::PathBuf, pub execution_feature_id: Option<String> }
''', encoding="utf-8")
(src / "commands.rs").write_text(r'''
pub mod chat_worktree;
pub mod chat { pub fn require_user_session(_: &rusqlite::Connection, _: &str) -> Result<(), String> { Ok(()) } pub fn is_running(_: &str) -> bool { false } }
pub mod fs { pub use crate::fs_guard as guard; }
pub mod ai_tools;
''', encoding="utf-8")
(src / "commands/ai_tools.rs").write_text(r'''
pub use crate::ToolContext;
#[path="ai_tools/ai_file_scope.rs"] pub mod file_scope;
fn project_root_uri(conn: &rusqlite::Connection, project: &str) -> Result<std::path::PathBuf,String> {
    conn.query_row("SELECT rootUri FROM project WHERE id=?1", [project], |r| r.get::<_,String>(0)).map(std::path::PathBuf::from).map_err(|e| e.to_string())
}
fn validate_context(conn: &rusqlite::Connection, ctx: &ToolContext, session: &str) -> Result<(),String> {
    let bound: Option<String> = conn.query_row("SELECT projectId FROM session WHERE id=?1", [session], |r| r.get(0)).map_err(|e| e.to_string())?;
    if bound != ctx.project_id { return Err("project mismatch".into()); }
    Ok(())
}
''', encoding="utf-8")
env = os.environ.copy()
env["CARGO_TARGET_DIR"] = str(root / "target-grok-check")
log = base / "result.log"
with log.open("w", encoding="utf-8") as stream:
    result = subprocess.run(["cargo", "test", "--offline", "--manifest-path", str(base / "Cargo.toml"), "chat_worktree::tests", "--", "--test-threads=1"], cwd=root, env=env, stdout=stream, stderr=subprocess.STDOUT)
print(json.dumps({"exitCode": result.returncode, "base": str(base), "sources": source_hashes}, ensure_ascii=False))
print('\n'.join(log.read_text(encoding="utf-8", errors="replace").splitlines()[-30:]))
raise SystemExit(result.returncode)
