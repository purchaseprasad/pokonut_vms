# Run ONCE on the hard-disk PC, in PowerShell "Run as administrator":
#   cd <this folder>
#   powershell -ExecutionPolicy Bypass -File .\register-tasks.ps1
# Creates two Windows scheduled tasks:
#   POKONUT Archive         copies videos from Cloudflare R2 to this PC every 4 hours
#   POKONUT Archive Player  starts the playback server when the PC boots (restarts if it stops)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node -ErrorAction Stop).Source
$dir  = $PSScriptRoot
if (-not (Test-Path (Join-Path $dir '.env'))) { throw "Create .env first (copy .env.example and fill it in)." }
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

$archiveAction  = New-ScheduledTaskAction -Execute $node -Argument 'src\archive.js run' -WorkingDirectory $dir
$archiveTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Hours 4) -RepetitionDuration (New-TimeSpan -Days 3650)
$archiveSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6)
Register-ScheduledTask -TaskName 'POKONUT Archive' -Action $archiveAction -Trigger $archiveTrigger -Settings $archiveSettings -Principal $principal -Force | Out-Null

$playAction  = New-ScheduledTaskAction -Execute $node -Argument 'src\player.js' -WorkingDirectory $dir
$playTrigger = New-ScheduledTaskTrigger -AtStartup
$playSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'POKONUT Archive Player' -Action $playAction -Trigger $playTrigger -Settings $playSettings -Principal $principal -Force | Out-Null

Write-Host "Done. Test now:  Start-ScheduledTask 'POKONUT Archive'   then read the log in your ARCHIVE_ROOT\logs folder."
