# asar.ps1 - Run a JavaScript file with the DSH Electron executable in Node mode
# (ELECTRON_RUN_AS_NODE=1), which gives an ASAR-aware filesystem. Native ls/grep/node
# cannot read inside app.asar; this can. Usage:
#   tools/asar.ps1 -Script tools/asar.mjs -ScriptArgs ls,"<dir>"
#   tools/asar.ps1 -Script tools/asar.mjs -ScriptArgs grep,"<dir>","<regex>",--include,"*.ts",--max,40
# Keeps the recipe from dsh-doc references/locate-docs.md: Desktop's Electron is a GUI-subsystem
# executable, so output is captured through ProcessStartInfo redirects instead of '&'.
# Pure ASCII on purpose (Windows PowerShell reads BOM-less UTF-8 .ps1 as ANSI).
param(
    [Parameter(Mandatory = $true)][string]$Script,
    [string[]]$ScriptArgs = @()
)
$ErrorActionPreference = 'Stop'
$exe = $env:DSH_NODE_EXECUTABLE
if (-not $exe -or -not (Test-Path -LiteralPath $exe)) {
    Write-Error 'DSH_NODE_EXECUTABLE is not set or missing; it is provided in DSH-launched shells.'
    exit 2
}
# Electron in Node mode inherits the environment block as-is; duplicate keys that differ only by
# case (NO_PROXY / no_proxy seen after the 2026-12-28 upgrade) make .NET throw when building the
# block, so drop the lowercase twins first.
foreach ($k in @('no_proxy', 'http_proxy', 'https_proxy', 'all_proxy')) {
    if (Test-Path "Env:$k") { Remove-Item "Env:$k" }
}
$start = [System.Diagnostics.ProcessStartInfo]::new($exe)
$start.ArgumentList.Add($Script)
foreach ($a in $ScriptArgs) { $start.ArgumentList.Add([string]$a) }
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$process = [System.Diagnostics.Process]::Start($start)
$stdoutTask = $process.StandardOutput.ReadToEndAsync()
$stderrTask = $process.StandardError.ReadToEndAsync()
$process.WaitForExit()
$out = $stdoutTask.Result
$err = $stderrTask.Result
if ($null -ne $out) { [Console]::Out.Write($out) }
if ($null -ne $err) { [Console]::Error.Write($err) }
exit $process.ExitCode
