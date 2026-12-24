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
$start = [System.Diagnostics.ProcessStartInfo]::new($exe)
# Windows PowerShell 5.1 (.NET Framework) has no ProcessStartInfo.ArgumentList; build the
# command line ourselves. Quote every argument; escape embedded double quotes and backslashes.
function Quote-Arg([string]$a) {
    if ($a -eq '') { return '""' }
    if ($a -notmatch '[\s"]') { return $a }
    $escaped = [regex]::Replace($a, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    return '"' + $escaped + '"'
}
$start.Arguments = ((@($Script) + $ScriptArgs | ForEach-Object { Quote-Arg ([string]$_) }) -join ' ')
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$process = [System.Diagnostics.Process]::Start($start)
$stderr = $process.StandardError.ReadToEndAsync()
$stdout = $process.StandardOutput.ReadToEnd()
$process.WaitForExit()
[Console]::Out.Write($stdout)
[Console]::Error.Write($stderr.Result)
exit $process.ExitCode
