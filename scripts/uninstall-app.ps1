# Removes the Daily Signal auto-start and app shortcuts and stops the background server.
$paths = @(
  (Join-Path ([Environment]::GetFolderPath("Startup")) "Daily Signal (background).lnk"),
  (Join-Path ([Environment]::GetFolderPath("Programs")) "Daily Signal.lnk"),
  (Join-Path ([Environment]::GetFolderPath("Desktop")) "Daily Signal.lnk")
)
foreach ($path in $paths) { if (Test-Path $path) { Remove-Item $path; "removed $path" } }

# Stop the keep-alive script first (so it does not restart the server), then the server itself.
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
  Where-Object { $_.CommandLine -like "*run-forever.ps1*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force; "stopped keep-alive (pid $($_.ProcessId))" }
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*src/server.js*" -or $_.CommandLine -like "*src\server.js*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force; "stopped server (pid $($_.ProcessId))" }
