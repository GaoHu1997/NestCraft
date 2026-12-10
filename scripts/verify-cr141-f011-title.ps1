$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$testRoot = Join-Path $workspace 'docs/tmp/cr141-f011-title-core'
$testSource = Join-Path $testRoot 'harness.rs'
$testBinary = Join-Path $testRoot 'title-tests.exe'
$evidence = Join-Path $workspace 'docs/Test/cr141-f011'
New-Item -ItemType Directory -Force -Path $testRoot,$evidence | Out-Null
$sourcePath = (Join-Path $workspace 'src-tauri/src/commands/chat_title.rs').Replace('\','/')
$approvalPath = (Join-Path $workspace 'src-tauri/src/commands/chat_approval_history.rs').Replace('\','/')
$httpPath = (Join-Path $workspace 'src-tauri/src/commands/kb_compile_http.rs').Replace('\','/')
@"
#![allow(dead_code)]
pub mod models { pub struct ChatMessage {pub id:String,pub session_id:String,pub role:String,pub content:String,pub meta_json:Option<String>,pub refs_json:Option<String>,pub git_context_json:Option<String>,pub created_at:i64} }
#[path = "$sourcePath"] mod chat_title;
#[path = "$approvalPath"] mod chat_approval_history;
pub mod compile {
pub const MAX_TEXT:usize=512*1024;
pub struct Completion {pub text:String,pub output_tokens:usize}
pub fn stopped(cancel:&std::sync::atomic::AtomicBool)->Result<(),String>{if cancel.load(std::sync::atomic::Ordering::SeqCst){Err("cancelled".into())}else{Ok(())}}
pub trait Model {fn complete(&mut self,stage:&str,instruction:&str,data:&str,tokens:usize,cancel:&std::sync::atomic::AtomicBool)->Result<Completion,String>;}
#[path = "$httpPath"] pub mod http;
}
"@ | Set-Content -LiteralPath $testSource -Encoding utf8
$deps = Join-Path $workspace 'src-tauri/target/debug/deps'
$library = Get-ChildItem -LiteralPath $deps -Filter 'librusqlite-*.rlib' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $library) { throw '未找到已编译rusqlite库；先运行本仓Rust编译。' }
$sqliteOutput = Get-ChildItem -LiteralPath (Join-Path $workspace 'src-tauri/target/debug/build') -Directory -Filter 'libsqlite3-sys-*' | ForEach-Object {
    $candidate = Join-Path $_.FullName 'out'
    if (Test-Path -LiteralPath (Join-Path $candidate 'sqlite3.lib')) { $candidate }
} | Select-Object -First 1
$arguments = @('--edition=2021','--test',$testSource,'--extern',"rusqlite=$($library.FullName)",'-L',"dependency=$deps",'-o',$testBinary)
foreach ($dependency in @('serde_json','sha2','ureq')) {
    $compiled = Get-ChildItem -LiteralPath $deps -Filter "lib$dependency-*.rlib" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($dependency -eq 'ureq') {
        $compiled = Get-ChildItem -LiteralPath $deps -Filter 'libureq-*.rlib' | Sort-Object LastWriteTime -Descending | Where-Object {
            $depFile = Join-Path $deps ($_.BaseName.Substring(3) + '.d')
            (Test-Path -LiteralPath $depFile) -and (Get-Content -LiteralPath $depFile -TotalCount 1).Contains('ureq-2.')
        } | Select-Object -First 1
    }
    if (-not $compiled) { throw "未找到$dependency编译库" }
    $arguments += @('--extern',"$dependency=$($compiled.FullName)")
}
if ($sqliteOutput) { $arguments += @('-L',"native=$sqliteOutput") }
& rustc @arguments *> (Join-Path $evidence 'title-compile.log')
if ($LASTEXITCODE -ne 0) { Get-Content -LiteralPath (Join-Path $evidence 'title-compile.log') -Tail 40; exit $LASTEXITCODE }
& $testBinary --test-threads=1 *> (Join-Path $evidence 'title-tests.log')
$result = $LASTEXITCODE
Get-Content -LiteralPath (Join-Path $evidence 'title-tests.log')
exit $result
