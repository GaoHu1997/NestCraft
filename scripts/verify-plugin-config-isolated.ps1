$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$out = Join-Path $root 'docs/tmp/plugin-config-isolated'
New-Item -ItemType Directory -Force $out | Out-Null
$config = (Join-Path $root 'src-tauri/src/commands/lsp/config.rs').Replace('\','/')
$source = @'
mod storage_layout {
    pub fn root() -> Result<std::path::PathBuf, String> { Err("isolated test: storage unavailable".into()) }
}
mod lsp {
    pub mod installer {
        pub fn find_on_path(_: &str) -> Option<std::path::PathBuf> { None }
    }
    #[path = "CONFIG_PATH"]
    pub mod config;
}
'@
$source.Replace('CONFIG_PATH', $config) | Set-Content -Encoding utf8 (Join-Path $out 'harness.rs')
$deps = Join-Path $root 'src-tauri/target/debug/deps'
$arguments = @('--test', '--edition=2021', (Join-Path $out 'harness.rs'), '-L', "dependency=$deps", '-o', (Join-Path $out 'config-tests.exe'))
foreach ($name in @('serde', 'serde_json', 'uuid')) {
    $library = Get-ChildItem -LiteralPath $deps -Filter "lib$name-*.rlib" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $library) { throw "Missing existing build dependency: $name" }
    $arguments += @('--extern', "$name=$($library.FullName)")
}
& rustc @arguments
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& (Join-Path $out 'config-tests.exe') --nocapture
exit $LASTEXITCODE
