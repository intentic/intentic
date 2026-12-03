#Requires -Version 5.1
<#
.SYNOPSIS
  Daily prune of the Windows CI runner's disk, whether or not a job ran. See docs/ops/ci-runner-windows.md.
  Retain the UTF-8 BOM for PowerShell 5.1.
.DESCRIPTION
  windows-smoke.yml frees the disk as its last step, but only on days a smoke job runs. This does the same on a
  timer: images no container is made from and build cache, both older than -ImageMaxAgeHours, the copies an
  engine move left once their days are up, and the runner's own old logs and temp files. A person's sandbox keeps
  its image (its container is made from it) and no volume is touched. It runs as the signed-in user, never
  elevated, and stands down while a job runs.
.EXAMPLE
  ./windows-runner-prune.ps1 -Install
  Copy this script to ~/.intentic/ci and register the daily task for the current user.
.EXAMPLE
  ./windows-runner-prune.ps1
  One pass now.
#>
[CmdletBinding()]
param(
    [string]$RunnerRoot,
    [int]$ImageMaxAgeHours = 48,
    [int]$LogMaxAgeDays = 14,
    # Below this much free space on any drive the pass touched, the log line says so in capitals.
    [int]$WarnFreeGB = 30,
    [switch]$Install,
    [string]$At = '04:30'
)

$ErrorActionPreference = 'Continue'
$TaskName = 'Intentic CI runner prune'
$Home_ = $env:USERPROFILE
$LogDir = Join-Path $Home_ '.intentic\logs'
$LogFile = Join-Path $LogDir 'runner-prune.log'

function Find-RunnerRoot {
    if ($RunnerRoot) { return $RunnerRoot }
    # The listener task setup-windows-runner.ps1 registers names the runner folder as its working directory.
    $task = Get-ScheduledTask -TaskName 'GitHub Actions Runner' -ErrorAction SilentlyContinue
    if ($task -and $task.Actions[0].WorkingDirectory) { return $task.Actions[0].WorkingDirectory }
    foreach ($candidate in 'D:\runner', 'C:\actions-runner') { if (Test-Path "$candidate\run.cmd") { return $candidate } }
    return $null
}

if ($Install) {
    $dest = Join-Path $Home_ '.intentic\ci'
    New-Item -ItemType Directory -Force $dest | Out-Null
    $script = Join-Path $dest 'windows-runner-prune.ps1'
    if ($PSCommandPath -ne $script) { Copy-Item $PSCommandPath $script -Force }
    $pwsh = (Get-Command pwsh.exe -ErrorAction SilentlyContinue).Source
    if (-not $pwsh) { $pwsh = (Get-Command powershell.exe).Source }
    $runner = Find-RunnerRoot
    $launcher = if ($runner) { Join-Path $runner 'intentic-launch.exe' } else { $null }
    $psArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
    # The runner's GUI-subsystem launcher starts it without a window, so a pass never takes the foreground from a
    # desktop tier (setup-windows-runner.ps1 says why -WindowStyle Hidden is not enough).
    $action = if ($launcher -and (Test-Path $launcher)) {
        New-ScheduledTaskAction -Execute $launcher -Argument "--log `"$LogDir\runner-prune-launch.log`" --wait -- `"$pwsh`" $psArgs"
    } else {
        New-ScheduledTaskAction -Execute $pwsh -Argument "-WindowStyle Hidden $psArgs"
    }
    $account = "$env:USERDOMAIN\$env:USERNAME"
    $trigger = New-ScheduledTaskTrigger -Daily -At $At
    $principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
    # -StartWhenAvailable: a laptop that was off at the hour runs the missed pass when it is back.
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
    try {
        Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal `
            -Settings $settings -Force -ErrorAction Stop | Out-Null
    } catch {
        Write-Host "intentic: could not register '$TaskName': $($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
    Write-Host "intentic: '$TaskName' runs $script daily at $At as $account; it logs to $LogFile."
    exit 0
}

New-Item -ItemType Directory -Force $LogDir | Out-Null
# One log, kept short: the newest 2000 lines.
if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) {
    Get-Content $LogFile -Tail 2000 | Set-Content "$LogFile.tmp"; Move-Item "$LogFile.tmp" $LogFile -Force
}
function Log([string]$message) { Add-Content $LogFile ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $message) }

if (Get-Process Runner.Worker -ErrorAction SilentlyContinue) {
    Log 'a job is running: nothing pruned (the job prunes when it ends)'
    exit 0
}

$runner = Find-RunnerRoot
$engineJson = Join-Path $Home_ '.intentic\engine\engine.json'
$drives = @($env:SystemDrive.TrimEnd(':'))
if ($runner) { $drives += (Split-Path $runner -Qualifier).TrimEnd(':') }
$engineDir = Join-Path $env:LOCALAPPDATA 'Intentic\engine'
if (Test-Path $engineDir) {
    # Followed through a junction, so a disk moved to another drive is measured where it is.
    $target = (Get-Item $engineDir -Force).Target
    $drives += (Split-Path ($(if ($target) { @($target)[0] } else { $engineDir })) -Qualifier).TrimEnd(':')
}
$drives = $drives | Select-Object -Unique
function Free([string]$when) {
    $parts = foreach ($d in $drives) {
        $gb = (Get-PSDrive $d).Free / 1GB
        $flag = if ($when -eq 'after' -and $gb -lt $WarnFreeGB) { ' LOW' } else { '' }
        '{0}: {1:N1} GB{2}' -f $d, $gb, $flag
    }
    Log "$when — free $($parts -join ', ')"
}
Free 'before'

# Docker: Intentic's engine when this machine has one, as windows-smoke.yml points the job at it; otherwise
# whatever docker is on PATH (Docker Desktop).
if (Test-Path $engineJson) {
    $engine = Get-Content $engineJson -Raw | ConvertFrom-Json
    if ($engine.active -and $engine.bin) {
        $env:PATH = "$($engine.bin);$env:PATH"
        $env:DOCKER_HOST = if ($engine.pipe) { $engine.pipe } else { $engine.host }
        if (-not $engine.pipe -and $engine.certPath) { $env:DOCKER_TLS_VERIFY = '1'; $env:DOCKER_CERT_PATH = $engine.certPath }
    }
}
if (Get-Command docker -ErrorAction SilentlyContinue) {
    docker info --format '{{.OSType}}' *> $null
    if ($LASTEXITCODE -eq 0) {
        $images = docker image prune --all --force --filter "until=${ImageMaxAgeHours}h" 2>&1 | Select-Object -Last 1
        $cache = docker builder prune --force --filter "until=${ImageMaxAgeHours}h" 2>&1 | Select-Object -Last 1
        Log "docker: images $images; build cache $cache"
    } else {
        # A stopped engine holds nothing new: the next job starts it, and prunes when it ends.
        Log 'docker: no daemon answers, nothing to prune'
    }
}

# The copies `ic engine move` leaves on the other engine for 7 days, once those days are up.
$ic = Join-Path $Home_ '.intentic\ic\bin\ic.exe'
if (Test-Path $ic) {
    $out = & $ic engine cleanup 2>&1 | Out-String
    Log "ic engine cleanup: $($out.Trim() -replace '\s+', ' ')"
}

# The runner's own: diagnostic logs and job temp files older than their age. _work\_temp is the job's scratch,
# emptied by the runner at each job's start, so what is left in it between jobs is a cancelled run's.
if ($runner -and (Test-Path $runner)) {
    $cut = (Get-Date).AddDays(-$LogMaxAgeDays)
    $old = @(Get-ChildItem "$runner\_diag" -File -ErrorAction SilentlyContinue | Where-Object LastWriteTime -lt $cut)
    $old | Remove-Item -Force -ErrorAction SilentlyContinue
    $tempCut = (Get-Date).AddHours(-$ImageMaxAgeHours)
    $temp = @(Get-ChildItem "$runner\_work\_temp" -Force -ErrorAction SilentlyContinue | Where-Object LastWriteTime -lt $tempCut)
    $temp | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Log "runner: removed $($old.Count) diag log(s) older than $LogMaxAgeDays days, $($temp.Count) stale temp entr(y/ies)"
}

Free 'after'
