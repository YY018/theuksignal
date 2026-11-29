# Installs Daily Signal for the current Windows user (no admin rights needed):
#  - starts automatically, hidden, every time you log in (Startup folder shortcut)
#  - "Daily Signal" app shortcuts on the Desktop and in the Start menu (opens the dashboard in its own window)
# Undo with scripts\uninstall-app.ps1.
$root = Split-Path -Parent $PSScriptRoot
$shell = New-Object -ComObject WScript.Shell
$icon = Join-Path $root "scripts\daily-signal.ico"

# 1. Auto-start at login.
$startup = [Environment]::GetFolderPath("Startup")
$auto = $shell.CreateShortcut((Join-Path $startup "Daily Signal (background).lnk"))
$auto.TargetPath = "$env:WINDIR\System32\wscript.exe"
$auto.Arguments = "`"$root\scripts\start-hidden.vbs`""
$auto.WorkingDirectory = $root
$auto.IconLocation = $icon
$auto.Description = "Keeps the Daily Signal Instagram poster running in the background."
$auto.Save()

# 2. App window shortcuts (Edge app mode, or Chrome if Edge is missing).
$browser = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { throw "Microsoft Edge or Google Chrome is needed for the app window." }

$programs = Join-Path ([Environment]::GetFolderPath("Programs")) "Daily Signal.lnk"
$desktop = Join-Path ([Environment]::GetFolderPath("Desktop")) "Daily Signal.lnk"
foreach ($path in @($programs, $desktop)) {
  $app = $shell.CreateShortcut($path)
  $app.TargetPath = $browser
  $app.Arguments = "--app=http://localhost:3000 --window-size=1200,900"
  $app.IconLocation = $icon
  $app.Description = "Daily Signal dashboard"
  $app.Save()
}

"Installed:"
" - auto-start: $startup\Daily Signal (background).lnk"
" - app: $desktop"
" - app: $programs"
