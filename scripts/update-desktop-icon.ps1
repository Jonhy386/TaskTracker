# Swaps the icon used by the desktop Edge --app shortcut (Start menu + taskbar
# pin both point at %LOCALAPPDATA%\TaskTrackerApp\icon.ico), then refreshes
# the Windows icon cache. Run after `node scripts/gen-ico.js`.
$target = Join-Path $env:LOCALAPPDATA 'TaskTrackerApp\icon.ico'
$source = Join-Path $PSScriptRoot '..\assets\icon.ico'
New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
if (Test-Path $target) { Copy-Item $target "$target.old" -Force }
Copy-Item $source $target -Force
ie4uinit.exe -show
Write-Host "Desktop icon updated: $target"
