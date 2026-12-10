"""编译并隔离验证正式的本轮 CLI 派发 HTTP/stdio 适配；禁止调用真实模型。"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
workspace = Path(__file__).resolve().parents[1]
commands = workspace / "src-tauri/src/commands"
temporary = workspace / "docs/tmp/cr141-f025-bridge"
evidence = workspace / "docs/Test/cr141-f025-bridge"
dependencies = workspace / "src-tauri/target/debug/deps"
temporary.mkdir(parents=True, exist_ok=True)
evidence.mkdir(parents=True, exist_ok=True)

# 保留本轮 HTTP/stdio 服务、参数/权限/意图、配置注入和测试；跨进程真实子CLI
# 已由父包验证，这里只对外部 GUI/进程执行打拒绝桩，不向真实数据库写入。
source = (commands / "codex_child_dispatch.rs").read_text(encoding="utf-8")
source = source[:source.index("    #[tokio::test]\n    async fn cr131_real_cli_dispatch_identity_retry_failure_and_parent_cancel")]+"}\n"
(temporary / "codex_child_dispatch.rs").write_text(source, encoding="utf-8")
harness = r'''#![allow(dead_code,unused_imports,irrefutable_let_patterns)]
extern crate self as tauri;
#[derive(Clone)] pub struct AppHandle;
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
pub struct SessionMeta {pub id:String,pub project_id:Option<String>,pub feature_id:Option<String>}
pub mod storage_layout {pub fn root()->Result<std::path::PathBuf,String>{Err("隔离验证不读取真实数据根".into())}}
pub mod commands {
    pub mod ai_tools {#[derive(Clone)] pub struct ToolContext {pub project_id:Option<String>,pub session_id:Option<String>,pub execution_feature_id:Option<String>,pub data_dir:std::path::PathBuf}}
    #[path="__STDIO__"] pub mod child_dispatch_stdio;
    pub mod subagent {
        use super::ai_tools::ToolContext; use crate::ipc::Channel; use serde_json::Value; use tokio::sync::watch;
        pub struct AgentSnapshot {pub id:String,pub status:String,pub output:String,pub duration_ms:Option<u64>,pub tokens:Option<i64>}
        pub fn list_subagents(_: &str)->Vec<AgentSnapshot>{Vec::new()}
        pub fn stop_subagent(_: &str,_: &str)->Result<AgentSnapshot,String>{Err("隔离验证禁止启动或停止外部进程".into())}
        pub async fn wait_subagents(_: &str,_:Option<&[String]>,_:Option<std::time::Duration>,_:&watch::Receiver<bool>)->Vec<AgentSnapshot>{Vec::new()}
        pub fn available_cli_targets(_: &ToolContext,_:&str,_:&str,_:Option<&str>)->Result<Vec<&'static str>,String>{Ok(Vec::new())}
        pub fn spawn_host_subagent_for_turn(_: &ToolContext,_:&str,_:&str,_:Option<&str>,_:&Value,_:&Channel<Value>,_:&watch::Receiver<bool>,_:Option<&crate::AppHandle>,_:Option<&str>)->Result<AgentSnapshot,String>{Err("隔离验证禁止启动外部进程".into())}
    }
    pub mod dispatch {
        use std::{collections::BTreeMap,path::PathBuf};
        #[derive(Default)] pub struct DispatchConfig {pub env:BTreeMap<String,String>,pub temp_dir:Option<PathBuf>,pub profile_dir:Option<PathBuf>,pub mcp_config_file:Option<PathBuf>,pub mcp_allowed_tools:Vec<String>,pub codex_overrides:Vec<String>,pub grok_mcp_file:Option<PathBuf>,pub strip_prefixes:Vec<String>}
        impl Drop for DispatchConfig {fn drop(&mut self){if let Some(path)=&self.mcp_config_file {let _=std::fs::remove_file(path);}if let Some(path)=&self.temp_dir {let _=std::fs::remove_dir_all(path);}}}
        pub fn empty_config()->DispatchConfig{DispatchConfig::default()}
        pub fn stable_profile_dir(_: &crate::AppHandle,_:&str,_:&str)->Result<PathBuf,String>{Err("隔离验证不创建正式profile".into())}
    }
    pub mod chat {
        pub use crate::SessionMeta;
        pub enum TurnSegment {Text(String),HostSummary(String),ToolUse(usize),ToolResult(usize,Option<i64>)}
        #[derive(Default)] pub struct StreamOutcome {pub segments:Vec<TurnSegment>,pub assistant_text:String,pub tool_uses:Vec<(String,String,String)>,pub tool_results:Vec<(String,String,bool)>,pub aborted:bool,pub is_error:bool,pub terminal_error:Option<String>}
        impl StreamOutcome {
            pub fn push_text(&mut self,text:&str){self.assistant_text.push_str(text);self.segments.push(TurnSegment::Text(text.into()));}
            pub fn push_tool_use(&mut self,a:String,b:String,c:String){self.segments.push(TurnSegment::ToolUse(self.tool_uses.len()));self.tool_uses.push((a,b,c));}
            pub fn push_tool_result(&mut self,a:String,b:String,c:bool,exit:Option<i64>){self.segments.push(TurnSegment::ToolResult(self.tool_results.len(),exit));self.tool_results.push((a,b,c));}
            pub fn push_host_summary(&mut self,text:&str){self.segments.push(TurnSegment::HostSummary(text.into()));}
        }
        pub fn sanitize_error_detail(value:&str)->Option<String>{Some(value.into())}
        #[path="__CHAT__"] mod codex_dispatch;
    }
    #[path="__HTTP__"] pub mod codex_child_dispatch;
}
'''
harness = harness.replace("__STDIO__", (commands / "child_dispatch_stdio.rs").as_posix()).replace("__CHAT__", (commands / "chat_codex_dispatch.rs").as_posix()).replace("__HTTP__", (temporary / "codex_child_dispatch.rs").as_posix())
(temporary / "harness.rs").write_text(harness, encoding="utf-8")
executable = temporary / "bridge-tests.exe"
arguments = ["rustc", "--edition=2021", "--test", str(temporary / "harness.rs"), "-o", str(executable), "-L", "dependency="+str(dependencies)]
linked = {}
for name in ["serde_json", "regex", "uuid", "tokio", "ureq", "tiny_http"]:
    library = max(dependencies.glob(f"lib{name}-*.rlib"), key=lambda file: file.stat().st_mtime)
    linked[name] = str(library)
    arguments += ["--extern", name+"="+str(library)]
for folder in (workspace / "src-tauri/target/debug/build").glob("ring-*/out"):
    arguments += ["-L", "native="+str(folder)]
compilation = subprocess.run(arguments, cwd=workspace, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180)
(evidence / "isolated-compile.log").write_bytes(compilation.stdout)
metadata = {"kind":"正式HTTP/stdio、配置注入及测试；外部进程/真实DB/GUI拒绝桩；排除既有跨CLI子进程集成测试",
            "compileExitCode":compilation.returncode,"dependencies":linked,
            "sources":{str(path.relative_to(workspace)).replace("\\","/"):hashlib.sha256(path.read_bytes()).hexdigest()
                       for path in [commands / "codex_child_dispatch.rs", commands / "chat_codex_dispatch.rs", commands / "child_dispatch_stdio.rs"]}}
status = compilation.returncode
if status:
    print(compilation.stdout.decode("utf-8", errors="replace")[-10000:])
else:
    result = subprocess.run([str(executable), "--test-threads=1"], cwd=temporary,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
    status = result.returncode
    metadata["testExitCode"] = status
    (evidence / "isolated-tests.log").write_bytes(result.stdout)
    print(result.stdout.decode("utf-8", errors="replace")[-10000:])
(evidence / "isolated-results.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
sys.exit(status)
