# Keeps Daily Signal running: starts the server and restarts it 15 seconds after it stops.
# Only one copy runs at a time. Output goes to data\logs\server-YYYY-MM-DD.log.
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Only one keep-alive per user session. (New-Object cannot fill a [ref] argument, so use ::new.)
$created = $false
$mutex = [System.Threading.Mutex]::new($true, "Local\DailySignalServer", [ref]$created)
if (-not $created) { exit 0 }

$logDir = Join-Path $root "data\logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = "C:\Program Files\nodejs\node.exe" }

while ($true) {
  $log = Join-Path $logDir ("server-" + (Get-Date -Format "yyyy-MM-dd") + ".log")
  Add-Content -Path $log -Value "`r`n=== starting $(Get-Date -Format s) ===" -Encoding UTF8
  # cmd redirection keeps the log in plain UTF-8 text.
  cmd.exe /c "`"$node`" src\server.js >> `"$log`" 2>&1"
  Add-Content -Path $log -Value "=== stopped $(Get-Date -Format s) (exit $LASTEXITCODE); restarting in 15 seconds ===" -Encoding UTF8
  Start-Sleep -Seconds 15
}
