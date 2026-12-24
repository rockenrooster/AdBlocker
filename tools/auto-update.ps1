# Daily automatic filter list updates for AdBlocker (Windows Task Scheduler).
#   powershell -ExecutionPolicy Bypass -File tools\auto-update.ps1 -Install
#   powershell -ExecutionPolicy Bypass -File tools\auto-update.ps1 -Uninstall
# The task runs tools\update.mjs at low priority once a day (and later if the
# computer was off at that time); the extension reloads itself afterwards.
param([switch]$Install, [switch]$Uninstall, [string]$At = '04:30')

$TaskName = 'AdBlocker filter list update'
$Root = Split-Path -Parent $PSScriptRoot

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed scheduled task '$TaskName'."
    return
}
if (-not $Install) {
    Write-Host 'Use -Install or -Uninstall.'
    return
}

$node = (Get-Command node -ErrorAction Stop).Source
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$Root\tools\update.mjs`" --background --target=`"$Root\release\AdBlocker`"" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -Daily -At $At
# Priority 9: idle; start when available if the scheduled time was missed.
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -Priority 9 -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Downloads the latest filter lists and rebuilds the AdBlocker extension (dist folder).' -Force | Out-Null
Write-Host "Scheduled task '$TaskName' installed: daily at $At (runs later if the computer was off)."
