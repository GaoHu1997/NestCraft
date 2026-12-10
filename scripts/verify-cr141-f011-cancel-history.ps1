param([string]$Phase = 'after')
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$taskOutput = Join-Path $taskRoot "docs/Test/cr141-f011-cancel/$Phase"
$taskHarness = Join-Path $taskOutput 'history-harness.rs'
$taskBinary = Join-Path $taskOutput 'history-tests.exe'
$taskModule = (Join-Path $taskRoot 'src-tauri/src/commands/chat_approval_history.rs').Replace('\','/')
New-Item -ItemType Directory -Force -Path $taskOutput | Out-Null
@"
#![allow(dead_code)]
pub mod models { pub struct ChatMessage {pub id:String,pub session_id:String,pub role:String,pub content:String,pub meta_json:Option<String>,pub refs_json:Option<String>,pub git_context_json:Option<String>,pub created_at:i64} }
#[path = "$taskModule"] mod history;
#[cfg(test)] mod roundtrip {
    use super::history;
    use rusqlite::Connection;
    use serde_json::{json, Value};
    fn db() -> Connection { let db=Connection::open_in_memory().unwrap(); db.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));").unwrap(); db }
    fn request(id:&str) -> Value { json!({"type":"approvalRequest","source":"server","sessionId":"s","turnId":"t","toolId":"tool","requestId":id,"toolName":"ssh_exec","inputJson":"{\"command\":\"docker ps\"}","toolTitle":"服务器命令审批"}) }
    fn ended(id:&str) -> Value { json!({"type":"approvalSettled","source":"server","sessionId":"s","turnId":"t","toolId":"tool","requestId":id,"status":"ended","serverStatus":"executing","executed":null,"cancelReason":"cli-connection-lost","detail":"CLI 工具连接已断开，已停止等待。原命令已派发。"}) }
    fn meta(db:&Connection,id:&str) -> Value { let rows=history::messages(db,"s",None).unwrap(); let row=rows.iter().find(|row| row.id.contains(id)).unwrap(); serde_json::from_str(row.meta_json.as_deref().unwrap()).unwrap() }
    #[test] fn persisted_dispatched_unknown_is_not_false_after_host_ends() {
        let db=db(); history::record(&db,"s","t",&request("dispatched"),1).unwrap(); history::record(&db,"s","t",&ended("dispatched"),2).unwrap();
        let row=meta(&db,"dispatched"); assert_eq!(row["approvalStatus"],"ended"); assert_eq!(row["approvalExecuted"],Value::Null); assert_eq!(row["approvalServerStatus"],"executing"); assert_eq!(row["approvalCancelReason"],"cli-connection-lost"); assert_eq!(row["approvalSource"],"server"); assert!(row["input"].as_str().unwrap().contains("docker ps"));
    }
    #[test] fn cancelled_undispatched_and_reason_survive_reopen() {
        let db=db(); for reason in ["cli-request-cancelled","cli-connection-lost","cli-run-ended","cli-child-stopped","parent-stopped"] { let request=request(reason); history::record(&db,"s","t",&request,1).unwrap(); let mut event=ended(reason); event["status"]=json!("cancelled"); event["serverStatus"]=json!("cancelled"); event["executed"]=json!(false); event["cancelReason"]=json!(reason); history::record(&db,"s","t",&event,2).unwrap(); let row=meta(&db,reason); assert_eq!(row["approvalExecuted"],false); assert_eq!(row["approvalCancelReason"],reason); assert_eq!(row["approvalServerStatus"],"cancelled"); }
    }
    #[test] fn duplicate_or_cross_run_terminal_event_cannot_replace_original_fact() {
        let db=db(); history::record(&db,"s","t",&request("one"),1).unwrap(); history::record(&db,"s","t",&ended("one"),2).unwrap(); let mut later=ended("one"); later["executed"]=json!(false); later["serverStatus"]=json!("cancelled"); later["cancelReason"]=json!("parent-stopped"); history::record(&db,"s","t",&later,3).unwrap(); let mut other=ended("one"); other["turnId"]=json!("another"); history::record(&db,"s","another",&other,4).unwrap(); assert!(history::record(&db,"other","t",&ended("one"),4).is_err()); let row=meta(&db,"one"); assert_eq!(row["approvalServerStatus"],"executing"); assert_eq!(row["approvalCancelReason"],"cli-connection-lost"); assert_eq!(history::messages(&db,"s",None).unwrap().len(),1);
    }
    #[test] fn legacy_record_does_not_fabricate_execution_facts() {
        let db=db(); history::record(&db,"s","t",&request("old"),1).unwrap(); let mut event=ended("old"); for field in ["serverStatus","executed","cancelReason"] { event.as_object_mut().unwrap().remove(field); } history::record(&db,"s","t",&event,2).unwrap(); let row=meta(&db,"old"); assert!(row.get("approvalExecuted").is_none_or(Value::is_null)); assert!(row.get("approvalServerStatus").is_none_or(Value::is_null)); assert!(row.get("approvalCancelReason").is_none_or(Value::is_null));
    }
    #[test] fn non_server_or_invalid_fields_cannot_create_server_execution_fact() {
        let db=db(); let mut ordinary=request("ordinary"); ordinary["source"]=json!("grok"); history::record(&db,"s","t",&ordinary,1).unwrap(); history::record(&db,"s","t",&ended("ordinary"),2).unwrap(); let row=meta(&db,"ordinary"); assert!(row.get("approvalServerStatus").is_none_or(Value::is_null)); assert!(row.get("approvalExecuted").is_none_or(Value::is_null)); let mut invalid=ended("invalid"); invalid["executed"]=json!("false"); invalid["serverStatus"]=json!("fake"); invalid["cancelReason"]=json!("model-approved"); history::record(&db,"s","t",&request("invalid"),1).unwrap(); history::record(&db,"s","t",&invalid,2).unwrap(); let row=meta(&db,"invalid"); assert!(row.get("approvalExecuted").is_none_or(Value::is_null)); assert!(row.get("approvalServerStatus").is_none_or(Value::is_null)); assert!(row.get("approvalCancelReason").is_none_or(Value::is_null));
    }
}
"@ | Set-Content -LiteralPath $taskHarness -Encoding UTF8
$taskDeps = Join-Path $taskRoot 'src-tauri/target/debug/deps'
$taskArguments = @('--edition=2021','--test',$taskHarness,'-L',"dependency=$taskDeps",'-o',$taskBinary)
foreach ($taskDependency in @('rusqlite','serde_json','sha2')) {
    $taskLibrary = Get-ChildItem -LiteralPath $taskDeps -Filter "lib$taskDependency-*.rlib" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $taskLibrary) { throw "未找到 $taskDependency 现有编译库" }
    $taskArguments += @('--extern',"$taskDependency=$($taskLibrary.FullName)")
}
$taskSqlite = Get-ChildItem -LiteralPath (Join-Path $taskRoot 'src-tauri/target/debug/build') -Directory -Filter 'libsqlite3-sys-*' | ForEach-Object {
    $taskCandidate = Join-Path $_.FullName 'out'
    if (Test-Path -LiteralPath (Join-Path $taskCandidate 'sqlite3.lib')) { $taskCandidate }
} | Select-Object -First 1
if ($taskSqlite) { $taskArguments += @('-L',"native=$taskSqlite") }
& rustc @taskArguments *> (Join-Path $taskOutput 'compile.log')
if ($LASTEXITCODE -ne 0) { Get-Content -LiteralPath (Join-Path $taskOutput 'compile.log') -Tail 25; exit $LASTEXITCODE }
& $taskBinary --test-threads=1 *> (Join-Path $taskOutput 'results.log')
$taskResult = $LASTEXITCODE
Get-FileHash -LiteralPath (Join-Path $taskRoot 'src-tauri/src/commands/chat_approval_history.rs') -Algorithm SHA256 | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskOutput 'source.json') -Encoding UTF8
Get-Content -LiteralPath (Join-Path $taskOutput 'results.log') -Tail 28
exit $taskResult
