use std::{env, fs, path::PathBuf};
fn main() {
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    println!("cargo:rerun-if-env-changed=CR231_PUBLIC_SOURCE");
    let public = env::var_os("CR231_PUBLIC_SOURCE")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("src-tauri/src/commands/execution_collaboration.rs"))
        .canonicalize()
        .unwrap();
    let adapter = root
        .join("src-tauri/src/commands/subagent_collaboration.rs")
        .canonicalize()
        .unwrap();
    let guard = root
        .join("src-tauri/src/commands/fs_guard.rs")
        .canonicalize()
        .unwrap();
    let policy = root
        .join("src-tauri/src/commands/ai_file_scope.rs")
        .canonicalize()
        .unwrap();
    let host = root
        .join("scripts/cr231-e25-tests/src/host.rs")
        .canonicalize()
        .unwrap();
    println!("cargo:rerun-if-changed={}", public.display());
    println!("cargo:rerun-if-changed={}", adapter.display());
    println!("cargo:rerun-if-changed={}", guard.display());
    println!("cargo:rerun-if-changed={}", policy.display());
    fs::write(PathBuf::from(env::var("OUT_DIR").unwrap()).join("production.rs"), format!(
        "pub mod commands {{ pub mod fs {{ #[path={guard:?}] pub mod guard; }} #[path={host:?}] pub mod host; pub use host::{{ai_tools,chat_worktree}}; pub mod execution {{ #[path={public:?}] pub mod collaboration; }} pub mod subagent {{ #[path={adapter:?}] pub mod collaboration; #[path={tests:?}] mod tests; }} }}",
        public=public, adapter=adapter, guard=guard, host=host, tests=root.join("scripts/cr231-e25-tests/src/tests.rs").canonicalize().unwrap()
    )).unwrap();
    fs::write(
        PathBuf::from(env::var("OUT_DIR").unwrap()).join("policy.rs"),
        format!(
            "#[path={policy:?}] pub(crate) mod file_scope;",
            policy = policy
        ),
    )
    .unwrap();
}
