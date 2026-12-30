param([string]$DependencyDir = "src-tauri/target/debug/deps")
$ErrorActionPreference = 'Stop'
$deps = (Resolve-Path -LiteralPath $DependencyDir).Path
function Find-Dependency([string]$Name, [string]$Version) {
    $package = $Name.Replace('_', '-')
    $library = Get-ChildItem -LiteralPath $deps -Filter "lib$Name-*.rlib" |
        Where-Object {
            $dependency = Join-Path $deps ($_.BaseName.Substring(3) + '.d')
            (Test-Path -LiteralPath $dependency) -and
                (Select-String -LiteralPath $dependency -SimpleMatch "$package-$Version" -Quiet)
        } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $library) { throw "缺少 $Name $Version 的已编译依赖，请先构建 Rust 依赖" }
    return $library.FullName
}
$windows = Find-Dependency 'windows_sys' '0.61.2'
$png = Find-Dependency 'png' '0.18.1'
$output = Join-Path ([System.IO.Path]::GetTempPath()) ('bug080-startup-tests-' + [guid]::NewGuid().ToString('N') + '.exe')
rustc --edition=2021 --test src-tauri/tests/startup_window.rs -L "dependency=$deps" --extern "windows_sys=$windows" --extern "png=$png" -o $output
if ($LASTEXITCODE -ne 0) { throw '隔离原生测试编译失败' }
& $output --nocapture --test-threads=1
if ($LASTEXITCODE -ne 0) { throw '隔离原生测试失败' }
