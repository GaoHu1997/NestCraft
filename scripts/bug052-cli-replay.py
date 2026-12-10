"""BUG-052 real isolated CLI stdout -> frozen production parser slices.
Only rustc (no cargo/build/compile lock), pre-existing rlibs; no Tauri/runtime DB.
Run only after coordinator freeze: python -I ... --freeze-ready <sample result.json>...
"""
from pathlib import Path
import datetime
import hashlib
import json
import os
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
assert "--freeze-ready" in sys.argv, "Wait for production freeze"
root = Path(__file__).resolve().parents[1]
inputs = [Path(arg).resolve() for arg in sys.argv[1:] if arg != "--freeze-ready"]
assert inputs
out = root / "docs/Test" / ("bug052-cli-parser-" + datetime.datetime.now().strftime("%Y%m%d-%H%M%S"))
out.mkdir()
commands = root / "src-tauri/src/commands"
paths = [commands / name for name in ["chat.rs", "subagent.rs", "grok.rs"]]
texts = {path.name: path.read_text(encoding="utf-8") for path in paths}
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
hashes = {path.relative_to(root).as_posix(): sha(path) for path in paths}
expected = {"src-tauri/src/commands/chat.rs": "7cc2f15bc3fadfefc61afbbc8ad402327c0953483d5f21e1f1e9607498e7501e", "src-tauri/src/commands/subagent.rs": "18346cca833e24ae08732fef849ab013a1d25f495bc0de696394c989ac34fafb"}
assert all(hashes[path] == digest for path, digest in expected.items()), "Production freeze changed; require fresh coordinator ready"
def between(text, start, end):
    at = text.index(start)
    return text[at:text.index(end, at)]

fixtures = []
for result_path in inputs:
    assert result_path.is_relative_to(root / "docs/Test") and result_path.parent.name.startswith("bug052-cli-")
    result = json.loads(result_path.read_text(encoding="utf-8"))
    for row in result.get("records", []):
        sample = row.get("sample", {})
        if not sample.get("passed"):
            continue
        target = row["target"]
        fixture = result_path.parent / (target + "-stdout.jsonl")
        assert fixture.is_file()
        fixtures.append({"target": target, "path": str(fixture), "sha256": sha(fixture)})
assert fixtures, "No successful real tool round-trip samples; do not substitute protocol fixtures"

source = r'''#![allow(dead_code,unused_imports)]
extern crate self as tauri;
use serde_json::{json,Value};
use std::collections::{BTreeMap,HashMap};
use std::sync::{Arc,Mutex};
pub mod ipc {
    #[derive(Default)] pub struct Channel<T> {pub events: std::sync::Mutex<Vec<T>>}
    impl<T> Channel<T> {pub fn send(&self,value:T)->Result<(),String>{self.events.lock().unwrap().push(value);Ok(())}}
}
mod stats {
    pub struct ModelTiming {pub started_at:i64,pub finished_at:i64,pub model_ms:u64,pub ttft_ms:Option<u64>,pub decode_ms:Option<u64>,pub output_tokens:Option<i64>}
    pub struct TurnStats;
}
fn now_ms()->i64 {1000}
fn sanitize_error_detail(value:&str)->Option<String>{Some(value.into())}
fn cli_failure_message(value:&str)->String{value.into()}
fn split_reconnect(_:&str)->Option<(u32,u32,String)>{None}
mod grok {use super::*;
'''
source += between(texts["grok.rs"], "fn forward_update(", "#[cfg(test)]")
source += "\npub fn normalize_update(update:&Value,tools:&mut BTreeMap<String,String>,frame:&mut impl FnMut(Value)->Result<(),String>)->Result<(),String>{forward_update(update,tools,frame)}\n}\n"
source += "mod parent {use super::*;\n"
source += between(texts["chat.rs"], "enum TurnSegment {", "/// 流失败的结构化错误")
source += between(texts["chat.rs"], "fn agent_task_summary(", "fn restore_native_agents(")
source += between(texts["chat.rs"], "fn native_digest(", "/// 更新会话未读列（可独立测试的纯 SQL 部分）。")
source += r'''
pub fn replay(cli:&str,frames:&[Value])->Value {
    let mut out=StreamOutcome {persistence_key:Some(("bug052-real-replay".into(),1000)),..Default::default()};
    let channel=crate::ipc::Channel::<Value>::default();
    for frame in frames {parse_cli_line(frame,cli,&mut out,&channel);}
    out.confirm_final();
    let segments:Vec<_>=out.segments.iter().enumerate().map(|(i,s)|match s {
        TurnSegment::Text(t)=>json!({"kind":"text","content":t,"messageId":out.message_id(i),"messageSequence":i}),
        TurnSegment::ToolUse(i)=>json!({"kind":"tool_use","toolCallId":out.tool_uses[*i].0}),
        TurnSegment::ToolResult(i,_)=>json!({"kind":"tool_result","toolCallId":out.tool_results[*i].0}),
        _=>json!({"kind":"other"})
    }).collect();
    let final_message=out.final_message.map(|(i,origin)|json!({"id":out.message_id(i),"source":origin,"messageSequence":i}));
    json!({"segments":segments,"finalMessage":final_message,"completed":out.protocol_completed,"error":out.is_error,"events":channel.events.into_inner().unwrap()})
}
}
mod child {use super::*;
const MAX_EVENT_CHARS:usize=12000;
const MAX_OUTPUT_CHARS:usize=64000;
const MAX_LINE_BYTES:usize=2*1024*1024;
'''
source += between(texts["subagent.rs"], "#[derive(Default)]\nstruct Sink {", "async fn write_prompt(")
source += r'''
pub fn replay(cli:&str,frames:&[Value])->Value {
    let mut sink=Sink::default();let events:Vec<_>=frames.iter().flat_map(|frame|parse_line(frame,cli,&mut sink)).collect();
    json!({"events":events,"messages":sink.messages.iter().map(|(id,k,t)|json!({"messageId":id,"kind":k,"content":t})).collect::<Vec<_>>(),"completed":sink.completed_frame,"failed":sink.failed,"output":sink.output})
}
}
fn normalize(cli:&str,raw:Vec<Value>)->Vec<Value> {
    if cli!="grok" {return raw;}
    let mut frames=vec![];let mut tools=BTreeMap::new();
    for value in raw {
        if matches!(value["method"].as_str(),Some("session/update"|"_x.ai/session/update"|"x.ai/session/update")) {
            grok::normalize_update(&value["params"]["update"],&mut tools,&mut |v|{frames.push(v);Ok(())}).unwrap();
        } else if value["id"]==4 && value.get("result").is_some() {
            frames.push(json!({"type":"end","stopReason":value["result"]["stopReason"],"sessionId":"isolated-grok"}));
        }
    }
    frames
}
fn order(events:&[Value],kind_field:&str)->bool {
    let before=events.iter().position(|e|e["content"].as_str().is_some_and(|s|s.contains("BUG052_BEFORE_TOOL")));
    let tool=events.iter().position(|e|e[kind_field]=="tool_use");
    let result=events.iter().position(|e|e[kind_field]=="tool_result");
    let after=events.iter().rposition(|e|e["content"].as_str().is_some_and(|s|s.contains("BUG052_AFTER_TOOL_FINAL_7")));
    matches!((before,tool,result,after),(Some(a),Some(b),Some(c),Some(d)) if a<b&&b<c&&c<d)
}
fn main(){
    let args:Vec<_>=std::env::args().skip(1).collect();assert!(args.len()%2==0);let mut rows=vec![];let mut passed=true;
    for pair in args.chunks_exact(2){let cli=&pair[0];let raw=std::fs::read_to_string(&pair[1]).unwrap();let frames=normalize(cli,raw.lines().filter_map(|l|serde_json::from_str(l).ok()).collect());
        let parent=parent::replay(cli,&frames);let child=child::replay(cli,&frames);
        let parent_ok=order(parent["segments"].as_array().unwrap(),"kind")&&parent["completed"]==true&&parent["error"]==false&&parent["finalMessage"]["source"]=="model";
        let child_ok=order(child["events"].as_array().unwrap(),"kind")&&child["completed"]==true&&child["failed"].is_null()&&child["messages"].as_array().unwrap().iter().filter(|m|m["kind"]=="text").count()==2;
        passed &= parent_ok&&child_ok;rows.push(json!({"target":cli,"parentPassed":parent_ok,"childPassed":child_ok,"parent":parent,"child":child,"normalizedFrames":frames}));
    }
    println!("{}",serde_json::to_string_pretty(&json!({"passed":passed,"rows":rows})).unwrap());if !passed {std::process::exit(1);}
}
'''
(out / "parser-replay.rs").write_text(source, encoding="utf-8")
deps = root / "src-tauri/target/debug/deps"
exe = out / "parser-replay.exe"
args = ["rustc", "--edition=2021", str(out / "parser-replay.rs"), "-o", str(exe), "-L", "dependency=" + str(deps)]
for name in ["serde_json", "sha2"]:
    library = max(deps.glob("lib" + name + "-*.rlib"), key=lambda p: p.stat().st_mtime)
    args += ["--extern", name + "=" + str(library)]
metadata = {"createdAt": datetime.datetime.now().astimezone().isoformat(), "sourceHashes": hashes, "samples": fixtures, "compileCommand": args, "scope": "Exact production parent parse_cli_line/StreamOutcome and child Sink/parse_line; exact Grok forward_update/stop_error. Capture-only Channel and timing/error helper stubs. No Tauri/db/launch/cargo/build. Grok terminal envelope is adapted from real ACP result, not a synthetic CLI frame. Does not verify dispatch generation/native child/resume/UI."}
(out / "result.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
compiled = subprocess.run(args, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=115)
(out / "compile.log").write_bytes(compiled.stdout)
metadata["compileExitCode"] = compiled.returncode
status = compiled.returncode
if not status:
    cmd = [str(exe)] + [value for row in fixtures for value in [row["target"], row["path"]]]
    run = subprocess.run(cmd, cwd=out, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
    (out / "replay.json").write_bytes(run.stdout)
    status = run.returncode
    metadata["replayExitCode"] = status
metadata["sourceStillEqual"] = {path: sha(root / path) == digest for path, digest in hashes.items()}
metadata["passed"] = status == 0 and all(metadata["sourceStillEqual"].values())
(out / "result.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps({"evidence": str(out), "passed": metadata["passed"], "compileExitCode": compiled.returncode, "replayExitCode": metadata.get("replayExitCode")}, ensure_ascii=False))
if compiled.returncode: print(compiled.stdout.decode("utf-8", errors="replace")[-9000:])
sys.exit(status if status else (0 if metadata["passed"] else 1))
