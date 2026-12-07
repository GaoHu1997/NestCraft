param(
    [Parameter(Mandatory = $true)][string]$CargoTargetDir,
    [string[]]$Filters = @('orchestration', 'commands::dispatch::', 'commands::chat::')
)

$ErrorActionPreference = 'Stop'
$workspace = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$evidence = Join-Path $workspace 'docs/Test'
New-Item -ItemType Directory -Force -Path $evidence | Out-Null
$env:CARGO_TARGET_DIR = [System.IO.Path]::GetFullPath($CargoTargetDir)
$compileLog = Join-Path $evidence 'cr136-cli-rust-final.log'
& cargo test --manifest-path (Join-Path $workspace 'src-tauri/Cargo.toml') --lib orchestration --no-run *> $compileLog
if ($LASTEXITCODE -ne 0) { Get-Content -LiteralPath $compileLog -Tail 36; exit $LASTEXITCODE }
$entry = Get-Content -LiteralPath $compileLog | Where-Object { $_ -match '(Executable unittests|Running unittests).*\((.*\.exe)\)' } | Select-Object -Last 1
if ($entry -notmatch '\((.*\.exe)\)') { throw '编译日志没有本次测试可执行文件' }
$source = [System.IO.Path]::GetFullPath($Matches[1])
$sourceHash = (Get-FileHash -LiteralPath $source).Hash
$kitRoot = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
$manifestTool = Get-ChildItem -LiteralPath $kitRoot -Directory | Sort-Object Name -Descending | ForEach-Object {
    $candidate = Join-Path $_.FullName 'x64/mt.exe'
    if (Test-Path -LiteralPath $candidate) { $candidate }
} | Select-Object -First 1
if (-not $manifestTool) { throw '需要 Windows SDK 的 mt.exe 为测试副本补齐 Common Controls 清单' }
$runnerDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ('cr136-rust-' + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $runnerDirectory | Out-Null
$runner = Join-Path $runnerDirectory 'host-tests.exe'
$manifest = Join-Path $runnerDirectory 'host-tests.manifest'
@'
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" /></dependentAssembly></dependency></assembly>
'@ | Set-Content -LiteralPath $manifest -Encoding utf8
Copy-Item -LiteralPath $source -Destination $runner
& $manifestTool -nologo -manifest $manifest "-outputresource:$runner;#1"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
foreach ($filter in $Filters) {
    $name = $filter -replace '[^a-zA-Z0-9-]', ''
    $log = Join-Path $evidence "cr136-cli-$name-regression.log"
    & $runner $filter --test-threads=1 *> $log
    $result = $LASTEXITCODE
    Get-Content -LiteralPath $log -Tail 4
    if ($result -ne 0) { exit $result }
}
if ((Get-FileHash -LiteralPath $source).Hash -ne $sourceHash) { throw '测试源文件已变化' }
