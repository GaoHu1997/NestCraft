"""BUG-052 FEAT-011 离线红例：抽取实际函数；不启动CLI、不访问真实DB/凭据。
运行 python -I scripts/verify-bug052-f011-core.py。生成源和日志仅在本包独立临时目录。
该驱动覆盖回执、Codex恢复与代次、Claude持久投影、final及SQLite检查点；不代表CLI/UI/宿主验收。
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import tempfile

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
root = Path(__file__).resolve().parents[1]
commands = root / "src-tauri/src/commands"
work = Path(tempfile.mkdtemp(prefix="bug052-f011-core-"))
chat = (commands / "chat.rs").read_text(encoding="utf-8")
bridge = (commands / "chat_codex_dispatch.rs").read_text(encoding="utf-8")

def between(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]

source = r'''#![allow(dead_code,unused_imports)]
extern crate self as tauri;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc,Mutex};
pub mod ipc {
    pub struct Channel<T>(std::marker::PhantomData<T>);
    impl<T> Channel<T> {pub fn send(&self,_:T)->Result<(),String>{Ok(())} pub fn new<F:Fn(T)->Result<(),String>>(_:F)->Self{Self::default()}}
    impl<T> Default for Channel<T> {fn default()->Self{Self(std::marker::PhantomData)}}
}
mod stats {
    pub struct ModelTiming;
    pub struct TurnStats {pub source:String,pub complete:bool}
    pub fn save_turn(_: &rusqlite::Connection,_:&TurnStats,_:bool)->Result<(),String>{panic!("本包不运行统计保存")}
}
mod work_timing {
    pub fn persist_duration(_: &rusqlite::Connection,_:&str,_:&str,_:&str,_:u64)->Result<(),rusqlite::Error>{panic!("本包不运行时长保存")}
}
fn now_ms()->i64 {1000}
fn new_id(prefix:&str)->String {format!("{prefix}-{}",uuid::Uuid::new_v4())}
fn agent_task_summary(task:&str)->String {task.lines().next().unwrap_or("").into()}
fn sanitize_error_detail(text:&str)->Option<String>{Some(text.into())}
'''
source += between(chat, "enum TurnSegment {", "/// 流失败的结构化错误")
source += between(chat, "fn native_digest(", "/// 解析单行 CLI")
source += between(chat, "fn restore_native_agents_with_conn(", "fn native_digest(")
source += between(chat, "fn agent_tool_brief(", "fn restore_native_agents(")
source += between(chat, "fn extract_content_text(", "/// 更新会话未读列")
source += between(chat, "struct CodexAgentProgress {", "fn claude_generation_events(")
source += between(chat, "fn codex_collab_events(", "fn codex_mcp_events(")
source += between(chat, "pub(crate) fn insert_assistant_messages(", "/// 独立事务版消息落库")
source += "\nmod receipt {use super::*;use crate::ipc::Channel;"
source += between(bridge, "pub(super) fn record_results(", "#[cfg(test)]")
source += "\n#[cfg(test)] mod tests {use super::*;\n"
source += between(bridge, "    #[test]\n    fn cr131_receipts_keep_real_execution", "    #[test]\n    fn cr141_provisional")
source += "\n}\n}\n"
source += r'''
#[cfg(test)] mod tests {
use super::*;
fn outcome(turn:&str)->StreamOutcome {StreamOutcome {persistence_key:Some((turn.into(),1000)),..Default::default()}}
fn db()->rusqlite::Connection {
    let conn=rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch("CREATE TABLE message(id TEXT PRIMARY KEY,sessionId TEXT,role TEXT,content TEXT,metaJson TEXT,createdAt INTEGER);CREATE TABLE session(id TEXT PRIMARY KEY,updatedAt INTEGER);INSERT INTO session VALUES('s',0);").unwrap();conn
}
fn collab(out:&mut StreamOutcome,id:&str,tool:&str,status:&str,output:Option<&str>)->Vec<Value>{
    codex_collab_events("item.completed",&json!({"id":id,"tool":tool,"prompt":"synthetic task","status":"completed","receiver_thread_ids":["fixture-receiver"],"agents_states":{"fixture-receiver":{"status":status,"message":output}}}),out)
}
fn child(events:&[Value])->&Value {events.iter().find(|event|event["type"]=="subagent").expect("原生子代理事件")}
fn receipt_row()->Value {json!({"toolCallId":"dispatch-1","requestedCli":"grok","actualCli":"grok","processStarted":true,"status":"done","generation":1,"agentId":"fixture-child","taskName":"fixture task","fullTask":"synthetic only","output":"fixture output","parentObservedTerminal":true})}
#[test] fn bug052_01_receipt_confirmation_does_not_append_new_calls_after_final(){
    let mut out=outcome("t1");out.push_text("model final");let before=out.segments.len();
    receipt::record_results(&mut out,"t1",vec![receipt_row()],&Default::default());
    assert_eq!(out.segments.len(),before,"确认回执不得把新工具段追加到已完成正文之后");
}
#[test] fn bug052_01_repeated_receipt_is_idempotent(){
    let mut out=outcome("t1");out.push_text("model final");
    receipt::record_results(&mut out,"t1",vec![receipt_row()],&Default::default());let first=out.segments.len();
    receipt::record_results(&mut out,"t1",vec![receipt_row()],&Default::default());
    assert_eq!(out.segments.len(),first,"相同回执不应产生第二组调用");
}
#[test] fn bug052_04_spawn_announces_generation_one(){
    let mut out=outcome("t1");let events=collab(&mut out,"spawn","spawn_agent","running",None);
    assert_eq!(child(&events)["generation"],1,"首代身份必须显式上报");
}
#[test] fn bug052_04_send_input_advances_generation_and_clears_output(){
    let mut out=outcome("t1");collab(&mut out,"spawn","spawn_agent","running",None);
    collab(&mut out,"wait1","wait","completed",Some("old output"));
    let events=collab(&mut out,"send1","send_input","running",None);let event=child(&events);
    assert_eq!(event["status"],"running");assert!(event["output"].is_null());
    assert_eq!(event["generation"],2,"合法续接必须推进代次以通过前端同代终态保护");
    assert_eq!(event["parentToolCallId"],"codex-collab:t1:send1","新代锚点应绑定本次send_input");
}
#[test] fn bug052_04_duplicate_send_input_is_not_a_second_execution(){
    let mut out=outcome("t1");collab(&mut out,"spawn","spawn_agent","running",None);
    collab(&mut out,"send1","send_input","running",None);
    assert!(collab(&mut out,"send1","send_input","running",None).is_empty());
}
#[test] fn bug052_wait_started_freezes_old_generation(){
    let mut out=outcome("t1");collab(&mut out,"spawn","spawn_agent","running",None);
    codex_collab_events("item.started",&json!({"id":"wait-old","tool":"wait","receiver_thread_ids":["fixture-receiver"]}),&mut out);
    let next=collab(&mut out,"send-new","send_input","running",None);
    let key=child(&next)["id"].as_str().unwrap().to_owned();
    let late=collab(&mut out,"wait-old","wait","completed",Some("obsolete output"));
    assert!(!late.iter().any(|event|event["type"]=="subagent"));
    assert_eq!(out.codex_agents[&key].generation,2);assert_eq!(out.codex_agents[&key].status,"running");assert!(out.codex_agents[&key].output.is_none());
}
#[test] fn bug052_opaque_response_and_card_identity_match(){
    let mut out=outcome("t1");out.native_scope=Some(native_digest("s\nprivate-parent"));
    let events=collab(&mut out,"spawn","spawn_agent","running",None);
    let response:Value=serde_json::from_str(&out.tool_results[0].1).unwrap();
    assert_eq!(response["agentId"],child(&events)["id"]);assert_eq!(response["generation"],1);
    assert!(!response.to_string().contains("fixture-receiver"));assert!(!events.iter().any(|event|event.to_string().contains("fixture-receiver")));
    let sent=collab(&mut out,"send","send_input","running",None);
    let response:Value=serde_json::from_str(&out.tool_results.last().unwrap().1).unwrap();
    assert_eq!(response["agentId"],child(&sent)["id"]);assert_eq!(response["generation"],2);
}
#[test] fn bug052_native_resume_restores_only_same_opaque_binding(){
    let conn=db();let mut first=outcome("t1");first.native_scope=Some(native_digest("s\nprivate-parent"));
    collab(&mut first,"spawn","spawn_agent","running",None);collab(&mut first,"wait","wait","completed",Some("saved output"));
    insert_assistant_messages(&conn,"s",&first).unwrap();
    let mut next=outcome("t2");restore_native_agents_with_conn(&conn,"s",Some("private-parent"),Some("private-parent"),&mut next).unwrap();
    assert_eq!(next.codex_agents.len(),1);let event=collab(&mut next,"send","send_input","running",None);
    assert_eq!(child(&event)["generation"],2);assert_eq!(child(&event)["turnId"],"t2");assert_eq!(child(&event)["originTurnId"],"t1");
    let mut fresh=outcome("fresh");restore_native_agents_with_conn(&conn,"s",None,Some("private-parent"),&mut fresh).unwrap();assert!(fresh.codex_agents.is_empty());
    let mut mismatch=outcome("wrong");assert!(restore_native_agents_with_conn(&conn,"s",Some("other"),Some("private-parent"),&mut mismatch).is_err());assert!(mismatch.codex_agents.is_empty());
    let mut other=outcome("other");restore_native_agents_with_conn(&conn,"s",Some("other"),Some("other"),&mut other).unwrap();assert!(other.codex_agents.is_empty());
}
#[test] fn bug052_claude_card_and_events_survive_checkpoint(){
    let conn=db();let mut out=outcome("t1");out.push_tool_use("task".into(),"Task".into(),r#"{"prompt":"synthetic child","description":"fixture"}"#.into());
    let frame=json!({"type":"assistant","parent_tool_use_id":"task","message":{"id":"child-message","content":[{"type":"thinking","thinking":"child thought"},{"type":"text","text":"child text"},{"type":"tool_use","id":"read","name":"Read","input":{"path":"fixture"}}]}});
    assert!(project_claude_native(&frame,&mut out,&Default::default()));project_claude_native(&frame,&mut out,&Default::default());
    out.push_tool_result("task".into(),"child complete".into(),false,None);insert_assistant_messages(&conn,"s",&out).unwrap();
    let meta:String=conn.query_row("SELECT metaJson FROM message WHERE id='subagent-claude-native:t1:task-1'",[],|row|row.get(0)).unwrap();let meta:Value=serde_json::from_str(&meta).unwrap();
    assert_eq!(meta["events"].as_array().unwrap().len(),3);assert_eq!(meta["status"],"done");assert_eq!(meta["parentToolCallId"],"task");assert_eq!(meta["turnId"],"t1");assert_eq!(meta["generation"],1);assert!(out.assistant_text.is_empty());
}
#[test] fn bug052_final_uses_original_id_and_never_promotes_intermediate(){
    let conn=db();let mut out=outcome("t1");out.push_text("progress");out.push_tool_use("read".into(),"Read".into(),"{}".into());out.push_tool_result("read".into(),"result".into(),false,None);
    out.protocol_completed=true;out.confirm_final();assert!(out.final_message.is_none());
    out.push_text("model final");out.confirm_final();assert_eq!(out.final_message,Some((3,"model")));out.push_host_summary("host warning");
    insert_assistant_messages(&conn,"s",&out).unwrap();
    let flags:i64=conn.query_row("SELECT COUNT(*) FROM message WHERE json_extract(metaJson,'$.isFinal')=1",[],|row|row.get(0)).unwrap();assert_eq!(flags,1);
    let meta:String=conn.query_row("SELECT metaJson FROM message WHERE id='msg-t1-3'",[],|row|row.get(0)).unwrap();assert_eq!(serde_json::from_str::<Value>(&meta).unwrap()["finalSource"],"model");
    let mut failed=outcome("failed");failed.push_text("intermediate");failed.protocol_completed=true;failed.is_error=true;failed.confirm_final();assert!(failed.final_message.is_none());failed.push_host_summary("actual failure");assert_eq!(failed.final_message,Some((1,"host")));
}
#[test] fn bug052_platform_default_preserves_legacy_final_compatibility(){
    let conn=db();let mut out=StreamOutcome::default();out.push_text("platform progress");out.push_tool_use("tool".into(),"Read".into(),"{}".into());out.push_tool_result("tool".into(),"output".into(),false,None);out.push_text("platform final");insert_assistant_messages(&conn,"s",&out).unwrap();
    let count:i64=conn.query_row("SELECT COUNT(*) FROM message WHERE json_type(metaJson,'$.isFinal') IS NOT NULL OR json_type(metaJson,'$.finalSource') IS NOT NULL OR json_type(metaJson,'$.messageSequence') IS NOT NULL",[],|row|row.get(0)).unwrap();assert_eq!(count,0);
}
#[test] fn bug052_id_checkpoint_keeps_existing_message_identity(){
    let conn=db();let mut out=outcome("t1");out.push_text("progress");insert_assistant_messages(&conn,"s",&out).unwrap();
    out.push_tool_use("call".into(),"Read".into(),"{}".into());out.push_tool_result("call".into(),"output".into(),false,None);out.push_text("final");
    insert_assistant_messages(&conn,"s",&out).unwrap();insert_assistant_messages(&conn,"s",&out).unwrap();
    let count:i64=conn.query_row("SELECT COUNT(*) FROM message",[],|row|row.get(0)).unwrap();assert_eq!(count,4);
    let content:String=conn.query_row("SELECT content FROM message WHERE id='msg-t1-0'",[],|row|row.get(0)).unwrap();assert_eq!(content,"progress");
}
#[test] fn bug052_id_persisted_parent_message_sequence_is_explicit(){
    let conn=db();let mut out=outcome("t1");out.push_text("progress");insert_assistant_messages(&conn,"s",&out).unwrap();
    let meta:String=conn.query_row("SELECT metaJson FROM message WHERE id='msg-t1-0'",[],|row|row.get(0)).unwrap();let meta:Value=serde_json::from_str(&meta).unwrap();
    assert_eq!(meta["turnId"],"t1");assert!(meta["messageSequence"].is_u64(),"持久投影需要父轮块序号，不能用createdAt或子事件sequence替代");
}
}
'''
(work / "harness.rs").write_text(source,encoding="utf-8")
deps = root / "src-tauri/target/debug/deps"
exe = work / "core-tests.exe"
args = ["rustc","--edition=2021","--test",str(work / "harness.rs"),"-o",str(exe),"-L","dependency="+str(deps)]
for name in ["serde_json","rusqlite","uuid","sha2"]:
    lib = max(deps.glob("lib"+name+"-*.rlib"),key=lambda path:path.stat().st_mtime)
    args += ["--extern",name+"="+str(lib)]
for folder in (root / "src-tauri/target/debug/build").glob("libsqlite3-sys-*/out"):
    args += ["-L","native="+str(folder)]
metadata = {"scope":"actual functions extracted; synthetic in-memory SQLite; no CLI, GUI or real data", "workDir":str(work),"sourceHashes":{str(path.relative_to(root)):hashlib.sha256(path.read_bytes()).hexdigest() for path in [commands/"chat.rs",commands/"chat_codex_dispatch.rs"]}}
compiled = subprocess.run(args,cwd=root,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=120)
(work / "compile.log").write_bytes(compiled.stdout)
metadata["compileExitCode"] = compiled.returncode
status = compiled.returncode
if not status:
    ran = subprocess.run([str(exe),"--test-threads=1"],cwd=work,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=45)
    (work / "tests.log").write_bytes(ran.stdout)
    metadata["testExitCode"] = status = ran.returncode
    print(ran.stdout.decode("utf-8",errors="replace"))
else:
    print(compiled.stdout.decode("utf-8",errors="replace")[-12000:])
(work / "result.json").write_text(json.dumps(metadata,ensure_ascii=False,indent=2),encoding="utf-8")
print(json.dumps(metadata,ensure_ascii=False))
sys.exit(status)
