<#
restart-dsh.ps1 - Restart the DeepSeek Harness desktop app (Windows).

Per AGENTS.md "restart protocol": the AI may run this script with -Execute ONLY after the
user explicitly says to restart. Without -Execute it is a dry run that only prints the plan.

Steps: 1) start a detached, delayed relauncher   2) send a close request to the main window
       3) force-kill any remaining processes after a grace period   4) the relauncher starts the app
Note: this script runs inside a child process of DSH; steps 2/3 end the calling AI turn too,
      which is expected. The AI must have saved progress and informed the user before running it.
Keep this file pure ASCII: Windows PowerShell 5.1 reads BOM-less UTF-8 scripts as ANSI.
#>
[CmdletBinding()]
param(
    [switch]$Execute,
    [string]$ExePath = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\DeepSeek Harness.exe",
    [int]$RelaunchDelaySeconds = 5,
    [int]$GracefulWaitSeconds = 10
)

$ErrorActionPreference = 'Stop'
$name = 'DeepSeek Harness'

if (-not (Test-Path -LiteralPath $ExePath)) { Write-Error "Executable not found: $ExePath"; exit 2 }
$procs = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
Write-Output "Target: $($procs.Count) process(es) named '$name'"
Write-Output "Executable: $ExePath"

if (-not $Execute) {
    Write-Output '[dry run] -Execute not given; nothing will happen. Real steps would be:'
    Write-Output "  1) start detached relauncher (Start-Process after ${RelaunchDelaySeconds}s)"
    Write-Output "  2) request main-window close, wait up to ${GracefulWaitSeconds}s"
    Write-Output  '  3) force-kill remaining processes'
    Write-Output  '  4) relauncher starts the app'
    exit 0
}

# Resolve pwsh for Start-Process (it needs an executable path)
$pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $pwsh) { $pwsh = (Get-Command powershell -ErrorAction Stop).Source }

# 1) Detached relauncher: its own hidden console, no inherited handles
$relaunch = "Start-Sleep -Seconds $RelaunchDelaySeconds; Start-Process -FilePath '$ExePath'"
Start-Process -FilePath $pwsh `
    -ArgumentList @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', $relaunch) `
    -WindowStyle Hidden | Out-Null
Write-Output "Relauncher started (delay ${RelaunchDelaySeconds}s)"

# 2) Graceful close: WM_CLOSE to processes that own a main window
$withWindow = @($procs | Where-Object { $_.MainWindowHandle -ne 0 })
foreach ($p in $withWindow) { try { [void]$p.CloseMainWindow() } catch { } }
$deadline = (Get-Date).AddSeconds($GracefulWaitSeconds)
while ((Get-Date) -lt $deadline -and (Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    Start-Sleep -Milliseconds 500
}

# 3) Force-kill what is left (this includes the host running this script; no output after this)
$left = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
if ($left.Count -gt 0) {
    $left | Stop-Process -Force -ErrorAction SilentlyContinue
    Write-Output "Force-killed $($left.Count) remaining process(es)"
}
Write-Output 'Restart triggered; waiting for the app to come back.'
