# Tests the installer in this user's real locations, then removes it again:
# %LOCALAPPDATA%\Programs\AdBlocker, its Start menu entries, its Settings
# (Apps) entry and its daily task, which runs once here through Task
# Scheduler (fresh lists, at idle priority). Quiet: no messages, Chrome and
# the clipboard are left alone. Refuses to run when AdBlocker is installed.
#   pwsh tools/e2e/installer-system.ps1 [-Setup release\AdBlocker-Setup-<version>.exe]
param(
    [string]$Setup = (Get-ChildItem (Join-Path $PSScriptRoot '..\..\release\AdBlocker-Setup-*.exe') | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
)
$ErrorActionPreference = 'Stop'
$dir = "$env:LOCALAPPDATA\Programs\AdBlocker"
$menu = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\AdBlocker"
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AdBlocker'
$taskName = 'AdBlocker filter lists'
$exe = "$dir\AdBlocker.exe"
$problems = [Collections.Generic.List[string]]::new()
function Check([bool]$ok, [string]$what) { if ($ok) { Write-Host "   ok   $what" } else { Write-Host "   FAIL $what" -ForegroundColor Red; $problems.Add($what) } }
function Get-Task { Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue }

$present = @(@($dir, $menu, $key) | Where-Object { Test-Path $_ }) + @(if (Get-Task) { "task '$taskName'" })
if ($present) { Write-Host "AdBlocker is installed here ($($present -join ', ')): not testing over it." -ForegroundColor Yellow; exit 2 }

Write-Host "== install: $Setup --quiet --task"
$p = Start-Process -FilePath $Setup -ArgumentList '--quiet', '--task' -PassThru -Wait
Check ($p.ExitCode -eq 0) "setup exit code 0 (got $($p.ExitCode))"
Check (Test-Path "$dir\extension\manifest.json") 'extension installed'
Check (Test-Path "$dir\runtime\node.exe") 'Node.js installed'
Check (Test-Path "$dir\runtime\LICENSE") "Node.js license installed"

$shell = New-Object -ComObject WScript.Shell
foreach ($l in @(@('Add AdBlocker to Chrome', '--add-to-chrome'), @('Update AdBlocker filter lists', '--update --show'), @('Uninstall AdBlocker', '--uninstall'))) {
    $f = Join-Path $menu "$($l[0]).lnk"
    $ok = (Test-Path $f) -and ($s = $shell.CreateShortcut($f)) -and $s.TargetPath -eq $exe -and $s.Arguments -eq $l[1]
    Check $ok "Start menu: $($l[0]) -> AdBlocker.exe $($l[1])"
}

$k = Get-ItemProperty $key -ErrorAction SilentlyContinue
Check ($k -and $k.DisplayName -eq 'AdBlocker' -and $k.DisplayVersion -and $k.InstallLocation -eq $dir) "Settings entry: $($k.DisplayName) $($k.DisplayVersion) in $($k.InstallLocation)"
Check ($k.UninstallString -eq "`"$exe`" --uninstall" -and $k.QuietUninstallString -eq "`"$exe`" --uninstall --quiet") 'Settings entry: uninstall commands'
Check ($k.EstimatedSize -gt 100000) "Settings entry: size $([math]::Round($k.EstimatedSize / 1024)) MB"

$t = Get-Task
Check ([bool]$t) 'daily task registered'
if ($t) {
    $a = $t.Actions[0]; $s = $t.Settings
    Check ($a.Execute -eq $exe -and $a.Arguments -eq '--update') "task runs: $($a.Execute) $($a.Arguments)"
    Check ($t.Triggers[0].DaysInterval -eq 1 -and $t.Triggers[0].StartBoundary -match 'T12:17') "task trigger: daily at 12:17 ($($t.Triggers[0].StartBoundary))"
    Check ($s.Priority -eq 9 -and $s.StartWhenAvailable -and $s.ExecutionTimeLimit -eq 'PT30M' -and $s.MultipleInstances -eq 'IgnoreNew') 'task settings: priority 9, runs when missed, 30 min limit, no overlap'
    Check ($t.Principal.LogonType -eq 'Interactive' -and $t.Principal.RunLevel -eq 'Limited') 'task runs as this user, not elevated'

    Write-Host '== the daily task, once, through Task Scheduler (fresh lists)'
    $before = Get-Content "$dir\extension\build-info.json" -Raw
    Start-ScheduledTask -TaskName $taskName
    $prio = @{}; $sw = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 500
        Get-Process -Name AdBlocker, node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dir\*" } |
            ForEach-Object { $prio["$($_.ProcessName) $($_.PriorityClass)"] = 1 }
        $state = (Get-Task).State
    } while ($state -eq 'Running' -and $sw.Elapsed.TotalMinutes -lt 10)
    $info = Get-ScheduledTaskInfo -TaskName $taskName
    Check ($info.LastTaskResult -eq 0) "task result 0 (got $($info.LastTaskResult)) after $([math]::Round($sw.Elapsed.TotalSeconds)) s"
    Check ((Get-Content "$dir\extension\build-info.json" -Raw) -ne $before) 'extension rebuilt with fresh lists'
    Check ((Get-Content "$dir\updater\update.log" -Raw) -match ' ok\r?\n') 'update.log says ok'
    $seen = ($prio.Keys | Sort-Object) -join ', '
    Check ($seen -and @($prio.Keys | Where-Object { $_ -notmatch ' Idle$' }).Count -eq 0) "processes ran at idle priority: $seen"
}

Write-Host '== uninstall (--uninstall --quiet: the Settings entry''s quiet command)'
$p = Start-Process -FilePath $exe -ArgumentList '--uninstall', '--quiet' -PassThru -Wait
Check ($p.ExitCode -eq 0) "uninstall exit code 0 (got $($p.ExitCode))"
Start-Sleep -Seconds 4
Check (-not (Test-Path $dir)) 'program folder removed'
Check (-not (Test-Path $menu)) 'Start menu entries removed'
Check (-not (Test-Path $key)) 'Settings entry removed'
Check (-not (Get-Task)) 'daily task removed'

if ($problems.Count) { Write-Host "$($problems.Count) check(s) failed" -ForegroundColor Red; exit 1 }
Write-Host 'all checks passed' -ForegroundColor Green
