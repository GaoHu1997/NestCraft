#![allow(dead_code,unused_imports)]
pub mod models{pub fn new_id(prefix:&str)->String{format!("{prefix}-{}",uuid::Uuid::new_v4())} pub fn now_ms()->i64{std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64}}
pub mod storage_layout{pub fn root()->Result<std::path::PathBuf,String>{Ok(std::env::temp_dir())}}
pub mod commands {
 pub mod execution {
  #[path="%SHARED%"] pub mod collaboration;
  #[derive(Debug)] pub struct TaskView{pub id:String,pub fencing_token:i64}
  pub fn transition_task(c:&rusqlite::Connection,pid:&str,id:&str,revision:i64,fence:i64,status:&str,_reason:Option<&str>)->Result<(),String>{let n=c.execute("UPDATE execution_task SET status=?1,revision=revision+1 WHERE projectId=?2 AND id=?3 AND revision=?4 AND fencingToken=?5",rusqlite::params![status,pid,id,revision,fence]).map_err(|e|e.to_string())?;if n==1{Ok(())}else{Err("fence_conflict".into())}}
  pub fn prepare_collaboration_worktree(c:&rusqlite::Connection,p:&str,repo:&std::path::Path,external:&std::path::Path,b:&str,base:&str)->Result<collaboration::workspace::Workspace,String>{collaboration::workspace::prepare(c,p,repo,external,b,base,|repo,root,id,revision|{let dest=root.join(id);std::fs::create_dir_all(root).map_err(|e|e.to_string())?;let branch=format!("task/{id}");let status=std::process::Command::new("git").arg("-C").arg(repo).args(["worktree","add","-b",&branch]).arg(&dest).arg(revision).status().map_err(|e|e.to_string())?;if !status.success(){return Err("git_worktree_failed".into())}Ok(collaboration::workspace::CreatedWorkspace{path:dest.to_string_lossy().into_owned(),branch})})}
 }
 pub mod orchestration {
  #[path="%TYPES%"] pub mod types;
  pub mod store {
   use rusqlite::{Connection,params};
   pub fn hash(bytes:impl AsRef<[u8]>)->String{crate::commands::execution::collaboration::hash(bytes)}
   pub fn project(c:&Connection,pid:&str,_scope:Option<&str>)->Result<String,String>{c.query_row("SELECT rootUri FROM project WHERE id=?1",[pid],|r|r.get(0)).map_err(|e|e.to_string())}
   pub fn authorized(c:&Connection,pid:&str)->Result<(),String>{let ok:bool=c.query_row("SELECT authorized FROM fixture WHERE projectId=?1",[pid],|r|r.get(0)).map_err(|e|e.to_string())?;if ok{Ok(())}else{Err("permission_denied".into())}}
   pub fn run_access(c:&Connection,pid:&str,rid:&str)->Result<(),String>{let ok:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM orchestration_run WHERE projectId=?1 AND id=?2)",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())?;if ok{Ok(())}else{Err("run_missing".into())}}
   pub fn event(c:&Connection,pid:&str,_flow:Option<&str>,rid:Option<&str>,_node:Option<&str>,kind:&str,payload:serde_json::Value)->Result<(),String>{
    let production:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('orchestration_event') WHERE name='eventId')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if production{c.execute("INSERT INTO orchestration_event(eventId,projectId,runId,nodeRunId,eventType,payloadJson,createdAt) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![crate::models::new_id("event"),pid,rid,_node,kind,payload.to_string(),crate::models::now_ms()]).map_err(|e|e.to_string())?;}
    else{c.execute("INSERT INTO orchestration_event(projectId,runId,eventType,payloadJson) VALUES(?1,?2,?3,?4)",params![pid,rid,kind,payload.to_string()]).map_err(|e|e.to_string())?;}Ok(())}
  }
  pub mod files {
   use std::{path::{Path,PathBuf,Component},io::{Read,Write}};use serde::{Serialize,Deserialize};use serde_json::Value;use super::store;
   %FILES%
  }
  pub mod run {
   use super::types::*;use rusqlite::{Connection,params};use serde_json::{Value,json};
   pub struct NodeInput{pub label:String,pub text:String,pub record:Value,pub handoff:Option<Value>}
   pub fn get(c:&Connection,pid:&str,rid:&str)->Result<RunDetail,String>{let production:bool=c.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='orchestration_flow')",[],|r|r.get(0)).map_err(|e|e.to_string())?;if production{return super::read_projection::get(c,pid,rid)}let body:String=c.query_row("SELECT detail FROM fixture WHERE projectId=?1 AND runId=?2",params![pid,rid],|r|r.get(0)).map_err(|e|e.to_string())?;let mut d:RunDetail=serde_json::from_str(&body).map_err(|e|e.to_string())?;for n in &mut d.nodes {let (status,artifact):(String,Option<String>)=c.query_row("SELECT status,artifactJson FROM orchestration_node_run WHERE projectId=?1 AND id=?2",params![pid,n.id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|e|e.to_string())?;n.status=status;n.artifact=artifact.and_then(|s|serde_json::from_str(&s).ok());}Ok(d)}
   pub fn update_node(c:&Connection,pid:&str,_rid:&str,node:&str,status:&str,_reason:Option<&str>,_failure:Option<&str>,_output:Option<&str>)->Result<bool,String>{c.execute("UPDATE orchestration_node_run SET status=?1 WHERE projectId=?2 AND id=?3",params![status,pid,node]).map_err(|e|e.to_string())?;Ok(true)}
   pub fn insert_node(c:&Connection,pid:&str,rid:&str,node:&FlowNode,attempt:i64)->Result<String,String>{let id=crate::models::new_id("node");c.execute("INSERT INTO orchestration_node_run(id,projectId,runId,nodeId,attempt,status) VALUES(?1,?2,?3,?4,?5,'pending')",params![id,pid,rid,node.id,attempt]).map_err(|e|e.to_string())?;Ok(id)}
   pub fn advance(c:&Connection,pid:&str,rid:&str)->Result<RunDetail,String>{get(c,pid,rid)}
  }
  pub mod review{pub fn get(_: &rusqlite::Connection,_:&str,_:&str)->Result<Option<serde_json::Value>,String>{Ok(None)}}
  // 正式读取／写状态／插入尝试函数原文提取；自动对账、评审与验收出口为明确外围stub。
  pub mod read_projection{
   use super::{store,types::*};use rusqlite::{params,Connection,OptionalExtension};use serde_json::{json,Value};use crate::models::{new_id,now_ms};
   const REVIEW_PARTITION_NODE_PREFIX:&str="__r11_partition_";
   fn project_automatic_reconcile(_: &Connection,_:&str,_:&str,_:&mut NodeRun)->Result<(),String>{Ok(())}
   fn acceptance_state(_: &Connection,_:&str,_:&str)->Result<Option<Value>,String>{Ok(None)}
   pub fn ensure_fixture_schema(c:&Connection)->Result<(),String>{c.execute_batch(r#"%PRODUCTION_SCHEMA%"#).map_err(|e|e.to_string())}
   %READS%
  }
  pub mod flow{pub fn validate(_d:&super::types::FlowDefinition)->Vec<super::types::ValidationIssue>{vec![]}}
  #[path="%PLAN%"] pub mod plan_patch;
  #[path="%MEMORY%"] pub mod run_memory;
  pub fn record_memory(root:&std::path::Path,rid:&str,node:&types::NodeRun,text:&str)->Result<String,String>{run_memory::record_output(root,rid,node,text)}
  #[path="%ADAPTER%"] pub mod collaboration;
 }
}
#[cfg(test)] #[path="%TESTS%"] mod tests;
