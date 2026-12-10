param([Parameter(Mandatory=$true)][string]$Root,[Parameter(Mandatory=$true)][string]$Output,[Parameter(Mandatory=$true)][string]$StopFile)
$ErrorActionPreference='SilentlyContinue'
# Read-only snapshots restricted to executables within this synthetic test root.
while(-not (Test-Path -LiteralPath $StopFile)) {
    $items=@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($Root,[System.StringComparison]::OrdinalIgnoreCase) })
    $ids=@($items | ForEach-Object { [int]$_.ProcessId })
    $connections=@(Get-NetTCPConnection | Where-Object { $ids -contains $_.OwningProcess } | ForEach-Object { @{pid=$_.OwningProcess;state=[string]$_.State;localAddress=$_.LocalAddress;localPort=$_.LocalPort;remoteAddress=$_.RemoteAddress;remotePort=$_.RemotePort} })
    @{at=[DateTime]::UtcNow.ToString('o');processes=@($items | ForEach-Object { @{pid=$_.ProcessId;parentPid=$_.ParentProcessId;name=$_.Name;path=$_.ExecutablePath} });connections=$connections} | ConvertTo-Json -Depth 5 -Compress | Add-Content -LiteralPath $Output -Encoding utf8
    Start-Sleep -Milliseconds 500
}
