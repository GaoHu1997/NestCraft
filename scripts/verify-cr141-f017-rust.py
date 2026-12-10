"""运行当前 FEAT-017 审批服务与等待器；不链接桌面宿主或连接真实 SSH。"""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
workspace = Path(__file__).resolve().parents[1]
final_gate = "--final-gate" in sys.argv
temporary = workspace / ("docs/tmp/cr141-f017-finalgate" if final_gate else "docs/tmp/cr141-f017-rust")
evidence = workspace / ("docs/Test/cr141-f017/finalgate" if final_gate else "docs/Test/cr141-f017")
temporary.mkdir(parents=True, exist_ok=True)
evidence.mkdir(parents=True, exist_ok=True)
commands = workspace / "src-tauri/src/commands"
dependencies = workspace / "src-tauri/target/debug/deps"
source_files = [commands / "server_approvals.rs", commands / "server_approval_wait.rs",
                commands / "server_approval_wait_tests.rs", commands / "server_approval_deployment.rs",
                commands / "cli_ssh_approval.rs", workspace / "src-tauri/src/ssh/trust.rs"]
source_hashes = {str(file.relative_to(workspace)).replace("\\", "/"): hashlib.sha256(file.read_bytes()).hexdigest()
                 for file in source_files}


def read(name):
    return (commands / name).read_text(encoding="utf-8")


def public_helper(source, name):
    start = re.search(r"(?m)^pub\((?:crate|super)\) fn " + name + r"(?:<[^>]+>)?\(", source).start()
    end = source.index("\n}\n", start) + 2
    return source[start:end]


def private_helper(source, name):
    start = re.search(r"(?m)^fn " + name + r"\(", source).start()
    end = source.index("\n}\n", start) + 2
    return source[start:end]


# 保留完整正式审批服务，仅把两个子模块的路径指向本次固定资源。
approval_source = read("server_approvals.rs")
approval_source = approval_source.replace(
    '#[path = "server_approval_wait.rs"]',
    '#[path = "' + (commands / "server_approval_wait.rs").as_posix() + '"]',
)
(temporary / "server_approvals.rs").write_text(approval_source, encoding="utf-8")

# 部署服务生产逻辑保留；排除其 GUI/SSH 集成测试，避免本包越域执行。
deployment_source = read("server_approval_deployment.rs")
deployment_source = deployment_source[:deployment_source.index("\n#[cfg(test)]")]
(temporary / "server_approval_deployment.rs").write_text(deployment_source, encoding="utf-8")

helper_tool = public_helper(read("ai_tools.rs"), "tool_enabled")
helper_enabled = public_helper(read("dispatch.rs"), "ai_tools_enabled_from_setting")
helper_master = public_helper(read("ai_tools.rs"), "workbench_master_enabled")
cli_complete = read("cli_ssh_approval.rs")
cli_source = cli_complete[:cli_complete.index("\nstruct Call {")] + "\n\n" + "\n\n".join(
    [private_helper(cli_complete, name) for name in ["signal_ended", "require_authority"]
     if re.search(r"(?m)^fn " + name + r"\(", cli_complete)]
    + [public_helper(cli_complete, name)
       for name in ["require_server_authority", "with_server_authority", "server_cancel_reason"]]
)
(temporary / "cli_ssh_approval.rs").write_text(cli_source, encoding="utf-8")
harness = r'''#![allow(dead_code, unused_imports)]
extern crate self as tauri;
pub mod ipc {
    use std::sync::Arc;
    pub enum InvokeResponseBody { Json(String) }
    pub struct Channel<T>(Arc<dyn Fn(InvokeResponseBody)->Result<(),std::io::Error>+Send+Sync>,std::marker::PhantomData<T>);
    impl<T> Clone for Channel<T> { fn clone(&self)->Self {Self(self.0.clone(),std::marker::PhantomData)} }
    impl Channel<serde_json::Value> {
        pub fn new<F:Fn(InvokeResponseBody)->Result<(),std::io::Error>+Send+Sync+'static>(f:F)->Self {Self(Arc::new(f),std::marker::PhantomData)}
        pub fn send(&self,value:serde_json::Value)->Result<(),std::io::Error>{(self.0)(InvokeResponseBody::Json(value.to_string()))}
    }
}
pub mod models {
    pub fn now_ms() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64 }
    pub fn new_id(prefix: &str) -> String { format!("{prefix}-{}", uuid::Uuid::new_v4().simple()) }
}
pub mod storage_layout {
    pub fn root() -> Result<std::path::PathBuf, String> { Err("隔离验证禁止读取正式数据".into()) }
}
pub mod db {
    pub fn conn() -> Result<std::sync::MutexGuard<'static, Option<rusqlite::Connection>>, String> {
        Err("隔离验证未初始化全局数据库".into())
    }
}
pub mod ssh {
    pub struct SshConnection;
    impl SshConnection {
        pub fn require_identity(&self, _: &str, _: &str, _: u16, _: &str, _: &str) -> Result<(), String> {
            Err("隔离验证禁止连接SSH".into())
        }
    }
    pub async fn probe_host_key(_: &str, _: u16) -> Result<String, String> { Err("隔离验证禁止探测SSH".into()) }
    #[path = "__TRUST_PATH__"]
    pub mod trust;
}
pub mod commands {
    pub mod ai_tools {
        #[derive(Clone)]
        pub struct ToolContext {
            pub project_id: Option<String>, pub session_id: Option<String>, pub execution_feature_id: Option<String>,
            pub data_dir: std::path::PathBuf,
        }
        __TOOL_HELPER__
        __MASTER_HELPER__
        pub fn submit_host_ssh_approval_on(_: &rusqlite::Connection,_: &ToolContext,_: &serde_json::Value,_: &str,_: &str) -> Result<serde_json::Value,String> {
            Err("隔离F017服务验证不从CLI提交审批".into())
        }
    }
    pub mod dispatch { __ENABLED_HELPER__ }
    pub mod chat {
        pub fn image_scope_cancel(_: &str,_: &str) -> Option<tokio::sync::watch::Receiver<bool>> { None }
    }
    pub mod subagent {
        pub fn require_current_cli_permission(_: &rusqlite::Connection,_: &str,_: &str,_: &str) -> Result<(),String> {
            Err("隔离F017服务验证不构造子CLI权限".into())
        }
    }
    #[path = "__CLI_PATH__"]
    pub mod cli_ssh_approval;
    pub mod servers {
        pub enum HostAuth { None, Password { password: String }, Key { key_path: String, passphrase: Option<String> } }
        pub struct ServerHost;
        pub fn ai_host_from(_: &rusqlite::Connection, _: &str) -> Result<ServerHost, String> { Err("不读取主机凭据".into()) }
        pub fn host_auth_at_dir(_: &std::path::Path, _: &ServerHost) -> Result<HostAuth, String> { Err("不读取主机凭据".into()) }
        pub mod deployment {
            pub fn approval_snapshot(_: &rusqlite::Connection, _: &str, _: &str, _: &str, _: &serde_json::Value) -> Result<serde_json::Value, String> {
                Err("不执行软件部署".into())
            }
            pub mod gui {
                pub struct LeaseFence;
                pub fn check_lease_scope(_: &rusqlite::Connection, _: &LeaseFence, _: &str, _: &str, _: &str) -> Result<(), String> {
                    Err("不授予GUI部署权限".into())
                }
            }
        }
        #[path = "__APPROVAL_PATH__"]
        pub mod approvals;
    }
}
'''
harness = harness.replace("__TRUST_PATH__", (workspace / "src-tauri/src/ssh/trust.rs").as_posix())
harness = harness.replace("__APPROVAL_PATH__", (temporary / "server_approvals.rs").as_posix())
harness = harness.replace("__TOOL_HELPER__", helper_tool).replace("__ENABLED_HELPER__", helper_enabled)
harness = harness.replace("__MASTER_HELPER__", helper_master).replace("__CLI_PATH__", (temporary / "cli_ssh_approval.rs").as_posix())
(temporary / "harness.rs").write_text(harness, encoding="utf-8")

executable = temporary / "approval-tests.exe"
compile_arguments = ["rustc", "--edition=2021", "--test", str(temporary / "harness.rs"), "-o", str(executable), "-L", "dependency=" + str(dependencies)]
linked = {}
for name in ["rusqlite", "serde", "serde_json", "sha2", "uuid", "tokio"]:
    library = max(dependencies.glob(f"lib{name}-*.rlib"), key=lambda file: file.stat().st_mtime)
    linked[name] = str(library)
    compile_arguments += ["--extern", name + "=" + str(library)]
native_folders = sorted((workspace / "src-tauri/target/debug/build").glob("libsqlite3-sys-*/out"), key=lambda folder: folder.stat().st_mtime, reverse=True)
for folder in native_folders:
    compile_arguments += ["-L", "native=" + str(folder)]
for folder in (workspace / "src-tauri/target/debug/build").glob("ring-*/out"):
    compile_arguments += ["-L", "native=" + str(folder)]

compile_timeout = False
try:
    compilation = subprocess.run(compile_arguments, cwd=workspace, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
except subprocess.TimeoutExpired as error:
    compile_timeout = True
    compilation = subprocess.CompletedProcess(compile_arguments, 124, stdout=(error.output or b"") + b"\nCOMPILE_TIMEOUT_180S\n")
(evidence / "rust-isolated-compile.log").write_bytes(compilation.stdout)
metadata = {
    "kind": "当前完整审批服务/等待器/信任模块与原文CLI授权门禁函数/状态；外围GUI/凭据/SSH/全局DB/活跃父子CLI禁用，CLI传输和部署集成测试排除",
    "compileExitCode": compilation.returncode,
    "compileTimeout": compile_timeout,
    "dependencies": linked,
    "sources": source_hashes,
    "sourcesChangedDuringRun": [str(file.relative_to(workspace)).replace("\\", "/") for file in source_files
                                if hashlib.sha256(file.read_bytes()).hexdigest() != source_hashes[str(file.relative_to(workspace)).replace("\\", "/")]],
    "runs": [],
}
if compilation.returncode != 0:
    print(compilation.stdout.decode("utf-8", errors="replace")[-10000:])
else:
    environment = os.environ.copy()
    for key, subfolder in [("APPDATA", "roaming"), ("LOCALAPPDATA", "local"), ("TEMP", "temp"), ("TMP", "temp")]:
        folder = temporary / subfolder
        folder.mkdir(exist_ok=True)
        environment[key] = str(folder)
    for label, test_filter in [("waiter", "commands::servers::approvals::waiter::tests::"), ("ledger", "commands::servers::approvals::tests::")]:
        test_arguments = [str(executable), test_filter, "--test-threads=1"]
        timed_out = False
        try:
            result = subprocess.run(test_arguments, cwd=workspace, env=environment,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
        except subprocess.TimeoutExpired as error:
            timed_out = True
            result = subprocess.CompletedProcess(test_arguments, 124, stdout=(error.output or b"") + b"\nTEST_TIMEOUT_90S\n")
        (evidence / f"rust-isolated-{label}.log").write_bytes(result.stdout)
        metadata["runs"].append({"label": label, "filter": test_filter, "exitCode": result.returncode, "timeout": timed_out})
        print(result.stdout.decode("utf-8", errors="replace")[-10000:])
(evidence / "rust-isolated-results.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
sys.exit(compilation.returncode or next((run["exitCode"] for run in metadata["runs"] if run["exitCode"]), 0))
