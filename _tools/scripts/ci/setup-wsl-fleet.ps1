<#
.SYNOPSIS
  Reconcile WSL CI startup, Docker integration and disk health; see docs/ops/ci-runner.md. Keep this file ASCII for PowerShell 5.1.
  Start Docker before the distro, bound probes, and defer disruptive repair during jobs. Disable VM idle shutdown to retain listeners.
.EXAMPLE
  ./setup-wsl-fleet.ps1 -Check
.EXAMPLE
  ./setup-wsl-fleet.ps1 -Restart
  Apply .wslconfig changes now; refuses while a job is executing. Without -Restart, changes wait for the next VM start.
#>
param(
    # The WSL2 distribution the six runner units live in.
    [string]$Distro = 'archlinux',
    # The systemd units to hold up, as `systemctl` accepts them. The runner's own svc.sh names them this way.
    [string]$UnitPattern = 'actions.runner.*.service',
    # How often the watchdog trigger re-runs the reconciler. Not a restart interval -- a healthy pass is a few
    # seconds of probing and changes nothing -- so this is the WORST CASE between the fleet going down and it
    # being back.
    [int]$WatchdogMinutes = 3,
    # How long the engine readiness probe may take before a pass calls the engine dead. This is a BOUND, not a
    # patience setting: a wedged Docker Desktop does not fail `docker version`, it never returns it, so without
    # a cap the probe is what parks the pass forever. See the reconciler's own section 1.
    [int]$EngineProbeSeconds = 20,
    # How long the engine may go on not answering, with jobs executing, before a pass restarts Docker Desktop
    # anyway. A restart takes the WSL VM with it and fails every job in flight, so a busy fleet DEFERS one --
    # but only this long: a job wedged on a genuinely dead engine holds its runner until its own
    # timeout-minutes, and an unconditional "never while busy" would be a wedge nothing heals for an hour.
    [int]$EngineGraceMinutes = 30,
    # The least time between two passes restarting Docker Desktop to re-apply a WSL integration that left the
    # distro without /var/run/docker.sock. One restart heals the case this exists for; an integration that
    # stays broken after it needs a person, not a restart every three minutes.
    [int]$IntegrationRestartMinutes = 10,
    # How long a job waits, in its job-started hook, for docker to answer inside the distro before it fails.
    # Longer than a watchdog pass plus the integration restart it may make, so the job outlives the repair.
    [int]$DockerWaitSeconds = 600,
    # Free space on the host volume, in GB, under which a pass's disk line says so. It frees nothing itself: that is the
    # CI fleet service's in the distro (_devices/machine/src/ci-fleet/prune).
    [int]$LowDiskGb = 60,
    # The lock a WSL maintenance run holds for its whole length, compaction included: wsl-maintenance.ps1 writes
    # its pid here before it starts and removes the file when it ends. While it is held a pass does nothing, so
    # it neither boots the distro nor restarts Docker Desktop under a disk being compacted. Empty turns it off.
    [string]$MaintenanceLock = 'C:\ProgramData\wsl-maintenance\.lock',
    # How old a held lock may be before a pass stops honouring it. The same three hours the maintenance script
    # gives its own lock, and its scheduled tasks' ExecutionTimeLimit: a run older than that has been killed.
    [int]$MaintenanceLockHours = 3,
    # A GUI-subsystem stub, so the reconciler never maps a window. Discovered if not passed; see the block
    # below for why `powershell -WindowStyle Hidden` is not the answer on Windows 11.
    [string]$LauncherPath,
    # Leave the disks' maintenance task (wsl-maintenance.ps1) as it is. Without this it is installed or brought up to
    # date when this runs as administrator, and said when it does not.
    [switch]$NoMaintenanceTask,
    # Leave Docker Desktop's own start-at-logon setting alone.
    [switch]$NoDockerAutoStart,
    # Leave %USERPROFILE%\.wslconfig alone. Only do this if something else owns that file: without
    # `vmIdleTimeout` the VM powers itself off a minute after the fleet goes quiet. See the block below.
    [switch]$NoIdleTimeout,
    # Restart the WSL VM at the end, which is what makes a NEW .wslconfig take effect. Refuses while a runner
    # is executing a job, because restarting the VM fails that job at whatever step it had reached.
    [switch]$Restart,
    # Restart the VM even though a runner is executing a job.
    [switch]$Force,
    # Probe and report; register nothing, start nothing, change no setting.
    [switch]$Check
)
# Not 'Stop': this script probes with native commands and branches on what they answer. A probe exiting
# non-zero is the ANSWER here, not a failure.
$ErrorActionPreference = 'Continue'

# wsl.exe writes UTF-16LE to a pipe by default, which PowerShell reads as text with a NUL between every
# character: "archlinux" comes back as "a`0r`0c`0h..." and every comparison against it fails, quietly and for a
# reason nothing in the output shows. WSL_UTF8 is the supported switch for that, and it is set before the first
# probe rather than worked around at each one.
$env:WSL_UTF8 = '1'

$TaskName = 'Intentic CI Fleet'
$Root = Join-Path $env:LOCALAPPDATA 'intentic\ci-fleet'
$Reconciler = Join-Path $Root 'reconcile.ps1'
$LogPath = Join-Path $Root 'fleet.log'
# The launcher's own capture of the child's stdout, and it is a SEPARATE file on purpose: pointed at fleet.log
# it appends every line the reconciler already wrote there itself, so the log a person reads shows each event
# twice and reads like the watchdog ran twice.
$LaunchLog = Join-Path $Root 'launch.log'
# When the engine STOPPED answering, written by the pass that first found it unready and removed by the first
# pass that finds it healthy again. A file rather than a variable because every pass is a new process, and the
# question the engine-restart guard asks -- "how long has this outage been going on" -- spans passes.
$UnreadySince = Join-Path $Root 'engine-unready-since.txt'
# When a pass last restarted Docker Desktop to re-apply the WSL integration. A file for the same reason as the
# one above: the "not again within N minutes" it enforces spans passes.
$IntegrationRestartStamp = Join-Path $Root 'integration-restarted-at.txt'
# The job-started hook, inside the distro. Every runner's .env points ACTIONS_RUNNER_HOOK_JOB_STARTED here.
$HookPath = '/usr/local/lib/intentic-ci/wait-for-docker.sh'
# The machine agent's CI fleet service inside the distro: it keeps the runner units up and runs the disk janitor
# hourly, as root. Installed by the distro user's own intentic agent (`ci-fleet install`).
$FleetUnit = 'intentic-ci-fleet.service'
# What the fleet service's keeper writes while the host drive is under its floor and it holds the runners down (it
# stops the idle ones and starts none). In /run, so a reboot or an uninstall of the service clears it.
$DiskHoldFlag = '/run/intentic-ci/disk-held'
$DockerSettings = Join-Path $env:APPDATA 'Docker\settings-store.json'
$WslConfig = Join-Path $env:USERPROFILE '.wslconfig'

function Step($message) { Write-Host "intentic: $message" }
function Warn($message) { Write-Host "intentic: $message" -ForegroundColor Yellow }
function Die($message) {
    Write-Host "intentic: $message" -ForegroundColor Red
    exit 1
}

# -- is this the machine this script is about? ----------------------------------------------------------------
# Asserted rather than assumed. Registering a watchdog for a distribution that does not exist would produce a
# task that fires every few minutes forever, fails every time, and reports a fleet that is being looked after.
$installed = @(& wsl.exe -l -q 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ })
if ($LASTEXITCODE -ne 0 -and -not $installed) { Die 'wsl.exe answered nothing -- WSL is not installed on this machine, so there is no Linux fleet here to hold up.' }
if ($installed -notcontains $Distro) {
    Die "no WSL distribution named '$Distro' on this machine (found: $($installed -join ', ')). Pass -Distro with the right name."
}

# -- the units, read off the distro rather than counted from the docs -----------------------------------------
# The unit count is read off the distro, never taken from docs/ops/ci-runner.md; this also starts the distro.
Step "asking $Distro which runner units it carries..."
$unitList = & wsl.exe -d $Distro -e systemctl list-unit-files $UnitPattern --no-pager --plain --no-legend 2>$null
$units = @($unitList | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ } |
    ForEach-Object { ($_ -split '\s+')[0] })
if (-not $units) {
    Die "no units matching '$UnitPattern' in $Distro. Register the runners first -- docs/ops/ci-runner.md has the config.sh and svc.sh commands -- then run this."
}
Step "found $($units.Count): $($units -join ', ')"

# A unit that is not `enabled` does not start when the distro boots, and the watchdog below would then be the
# ONLY thing starting it -- a fleet that takes up to $WatchdogMinutes to appear after every reboot, for a
# reason nothing reports. Fixed here rather than reported, because `svc.sh install` already meant to do it.
$disabled = @($unitList | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ -and $_ -notmatch '\senabled\s' } |
    ForEach-Object { ($_ -split '\s+')[0] })
if ($disabled -and -not $Check) {
    Step "enabling $($disabled.Count) unit(s) that would not have started at boot: $($disabled -join ', ')"
    foreach ($unit in $disabled) { & wsl.exe -d $Distro -u root -e systemctl enable $unit 2>&1 | Out-Null }
}

# -- the job-started hook: a job waits for docker instead of failing on it ---------------------------------------
# The watchdog repairs a missing /var/run/docker.sock within a pass or two, and a job that lands in that window
# used to die in 30 seconds in Initialize containers on "failed to connect to the docker API" -- twice on 26
# September. ACTIONS_RUNNER_HOOK_JOB_STARTED runs before the job's containers are created, so a hook that waits
# for the daemon turns those into jobs that start a few minutes late. It fails the job itself only after
# $DockerWaitSeconds seconds, with a line naming the machine, which is a real outage and should fail.
#
# THE MARKER is what lets the watchdog tell this wait from a working job: a Runner.Worker is running either way,
# and the integration restart may only happen while no job is working. Named after the hook's pid, so the
# watchdog counts only markers whose process is still alive.
#
# Installed by this script rather than by hand because a runner re-registered with config.sh keeps its .env,
# and a new one gets the line on the next run of this script -- the documented last step of registering one.
$hookBody = @'
#!/bin/sh
# GENERATED by _tools/scripts/ci/setup-wsl-fleet.ps1 -- ACTIONS_RUNNER_HOOK_JOB_STARTED for the WSL fleet.
# Waits for docker to answer through /var/run/docker.sock before the job's containers are created.
limit=__LIMIT__
marker=/tmp/intentic-docker-wait.$$
trap 'rm -f "$marker"' EXIT
trap 'exit 143' TERM INT
# The clock, not a sum of the sleeps: each failed check can itself spend its whole 15 s timeout against an engine that
# blocks, and counting only the sleeps stretched a 600 s limit to 25 minutes. dash has no SECONDS, hence date.
start=$(date +%s)
waited=0
while ! timeout 15 docker version --format '{{.Server.Version}}' >/dev/null 2>&1; do
    if [ "$waited" -ge "$limit" ]; then
        # printf, not echo: a dash echo reads the backslashes in the Windows path below as escapes, and \c ends it.
        printf '%s\n' "::error::no docker daemon answered through /var/run/docker.sock on $(uname -n) for ${limit}s: Docker Desktop's WSL integration is not applied there. The Intentic CI Fleet task's log (%LOCALAPPDATA%\intentic\ci-fleet\fleet.log) says what it tried."
        exit 1
    fi
    if [ "$waited" -eq 0 ]; then
        echo "docker is not answering on this runner; waiting up to ${limit}s for the fleet watchdog to re-apply Docker Desktop's WSL integration"
        : > "$marker"
    fi
    sleep 10
    waited=$(($(date +%s) - start))
done
if [ "$waited" -gt 0 ]; then echo "docker answered after $(($(date +%s) - start))s"; fi
exit 0
'@
$hookBody = $hookBody.Replace('__LIMIT__', "$DockerWaitSeconds")

# Each unit's own directory and user, read off systemd: svc.sh writes both into the unit.
function UnitProperty($unit, $name) {
    return ((& wsl.exe -d $Distro -e systemctl show -p $name --value $unit 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join '')
}
$hookLine = "ACTIONS_RUNNER_HOOK_JOB_STARTED=$HookPath"
$hookChanged = @()
if ($Check) {
    $missing = @()
    foreach ($unit in $units) {
        $dir = UnitProperty $unit 'WorkingDirectory'
        & wsl.exe -d $Distro -e /bin/sh -c "grep -qx '$hookLine' '$dir/.env' 2>/dev/null && test -x '$HookPath'" 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { $missing += $unit }
    }
    if ($missing) { Warn "$($missing.Count) runner(s) have no job-started hook, so a job that lands while docker is missing in $Distro fails in 30 seconds instead of waiting: $($missing -join ', '). Re-run without -Check." }
    else { Step "every runner waits for docker in its job-started hook ($HookPath)." }
} else {
    # CR stripped inside the distro too: a pipe from PowerShell ends every line with CRLF, and a shell script
    # with a CR on its shebang line does not run at all.
    ($hookBody -replace "`r", '') | & wsl.exe -d $Distro -u root -e /bin/sh -c "mkdir -p $($HookPath.Substring(0, $HookPath.LastIndexOf('/'))) && tr -d '\r' > $HookPath && chmod 755 $HookPath"
    if ($LASTEXITCODE -ne 0) { Warn "could not write the job-started hook to $HookPath in $Distro -- jobs keep failing fast while docker is missing there." }
    foreach ($unit in $units) {
        $dir = UnitProperty $unit 'WorkingDirectory'
        $user = UnitProperty $unit 'User'
        if (-not $dir) { Warn "could not read $unit's directory from systemd -- its .env is left alone."; continue }
        # As the runner's own user, so .env keeps its owner. sed rather than an append, so a changed path
        # replaces the old line instead of stacking a second one the runner would read last.
        $userArgs = if ($user) { @('-u', $user) } else { @() }
        $out = (& wsl.exe -d $Distro @userArgs -e /bin/sh -c "cd '$dir' && touch .env && if grep -qx '$hookLine' .env; then echo same; else sed -i '/^ACTIONS_RUNNER_HOOK_JOB_STARTED=/d' .env && echo '$hookLine' >> .env && echo changed; fi" 2>$null |
            ForEach-Object { ($_ -replace "`0", '').Trim() }) -join ''
        if ($out -eq 'changed') { $hookChanged += @{ Unit = $unit; Dir = $dir } }
        elseif ($out -ne 'same') { Warn "could not add the job-started hook to $dir/.env -- that runner keeps failing fast while docker is missing." }
    }
    if ($hookChanged) { Step "added the job-started hook to $($hookChanged.Count) runner .env file(s); each is restarted below once it is idle, because a listener reads .env only when it starts." }
    else { Step 'every runner already carries the job-started hook.' }
}

# -- the fleet service: the runners kept up and an hourly cap on what jobs leave in the distro ----------------------
# The machine agent's root service (_devices/machine src/ci-fleet/), installed by the distro user's own intentic agent
# from its signed release. It owns everything CI leaves on this PC: the runners' folders and /ci-cache (its janitor, as
# root because job containers write their files as root) and what jobs leave in Docker Desktop's engine, which the distro
# reaches through its socket (its prune, 2026-12-22). It needs nobody signed in and nothing from Windows.
$distroUser = ((& wsl.exe -d $Distro -e id -un 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join '')
$agentPath = ((& wsl.exe -d $Distro -e /bin/sh -c 'printf %s "$HOME/.intentic/machine/bin/intentic-machine"' 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join '')
if ($Check) {
    $state = ((& wsl.exe -d $Distro -e systemctl is-active $FleetUnit 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join '')
    if ($state -eq 'active') { Step "the CI fleet service is active in $Distro (journalctl -u $FleetUnit there has every pass; ``intentic-machine ci-fleet status`` shows them)." }
    else { Warn "the CI fleet service is '$state' in $Distro, so nothing removes what jobs leave on this disk. Re-run without -Check." }
} else {
    & wsl.exe -d $Distro -e test -x $agentPath 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not $distroUser) {
        Warn "no intentic agent at $agentPath in $Distro -- the CI fleet service is not installed, so nothing caps what jobs leave there. Install the intentic agent in $Distro as $distroUser, then re-run."
    } else {
        & wsl.exe -d $Distro -u root -e $agentPath ci-fleet install --user $distroUser 2>&1 | ForEach-Object { Step (($_ -replace "`0", '').Trim()) }
        if ($LASTEXITCODE -eq 0) { Step "the CI fleet service runs in $Distro ($FleetUnit): it keeps the runner units up and this PC's CI disk clean." }
        else { Warn "could not install the CI fleet service in $Distro -- runner temp, /ci-cache and buildkit state keep growing until it is." }
    }
}

# -- the windowless launcher ----------------------------------------------------------------------------------
# The reconciler runs every $WatchdogMinutes for the life of this machine, and this host is also the one whose
# desktop tiers assert on window titles: a console window appearing on it every three minutes is a flake
# generator, not a cosmetic problem.
#
# `powershell -WindowStyle Hidden` DOES NOT HOLD on a current Windows 11, and _devices/win-launcher/README.md
# says why: with Windows Terminal as the default console host, the hidden flag hides the console the
# PowerShell host owns while the window on the desktop belongs to WindowsTerminal.exe, which never gets the
# hint. Only a GUI-subsystem parent starting the child with CREATE_NO_WINDOW maps nothing, which is what
# intentic-launch.exe is.
#
# DISCOVERED, NOT DOWNLOADED. setup-windows-runner.ps1 fetches this stub from the latest release; that asset is
# not published there today, so a download would be a hard failure in the middle of a repair. Every intentic
# machine has a copy under the host install, which is the same binary built from _devices/win-launcher.
if (-not $LauncherPath) {
    $LauncherPath = @(
        (Join-Path $env:USERPROFILE '.intentic\host\bin\intentic-launch.exe'),
        # Where the device agent installs it, which is the only copy on a CI host that runs no intentic host.
        (Join-Path $env:USERPROFILE '.intentic\machine\bin\intentic-launch.exe'),
        'C:\runner\intentic-launch.exe',
        'C:\actions-runner\intentic-launch.exe'
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if ($LauncherPath) {
    Step "windowless launcher: $LauncherPath"
} else {
    Warn 'no intentic-launch.exe found on this machine, so the reconciler falls back to a hidden PowerShell host -- which on Windows 11 with Windows Terminal still maps a window for a moment every few minutes. Pass -LauncherPath, or install the intentic host, to remove it.'
}

# -- the reconciler ---------------------------------------------------------------------------------------------
# Generated rather than shipped beside the task, so that re-running this script is what updates it, and so the
# values it closes over (the distro, the units, the timeouts) are decided once, here, by the checks above.
# A guard added here is inert on a host until this script is re-run THERE, so the generation date is carried
# into the reconciler and `-Check` diffs it against what this file would write now.
$GeneratedAt = Get-Date -Format 'yyyy-MM-dd'
$reconcilerBody = @"
# GENERATED by _tools/scripts/ci/setup-wsl-fleet.ps1 -- edit that file and re-run it, not this one.
#
# One pass of "is the Linux CI fleet the way it should be". Run at logon and every few minutes by the
# '$TaskName' scheduled task. Probes first and acts only on what is wrong, so the healthy pass is a few seconds
# and changes nothing.
#
# The date this pass was generated. A host running a reconciler older than the guard being looked for is
# otherwise indistinguishable from one that has it, so this rides in every pass line.
`$GeneratedOn = '$GeneratedAt'
`$ErrorActionPreference = 'Continue'
# wsl.exe pipes UTF-16LE without this, and every string comparison below then fails against a name with a NUL
# between every character.
`$env:WSL_UTF8 = '1'
`$Distro = '$Distro'
`$Units = @($(($units | ForEach-Object { "'$_'" }) -join ', '))

function Say(`$m) {
    `$line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), `$m
    Write-Host `$line
    Add-Content -Path '$LogPath' -Value `$line -ErrorAction SilentlyContinue
}

# EVERY PASS SAYS SOMETHING, including the ones that change nothing. A watchdog that only writes when it acts
# leaves a healthy machine and a watchdog that stopped running looking identical -- an empty log -- and "nothing
# anywhere was reporting an error" is the whole reason this file exists. One line per pass is also what makes
# the log answer "when did the fleet last go down", which is the question asked after the fact.

# -- 0. the disk, measured where the number is true --------------------------------------------------------------
# ON THE HOST, NEVER FROM INSIDE THE DISTRO, and that distinction is the whole reason this section exists. WSL's
# vhdx is sparse, so the distro's `df` reports its VIRTUAL size: on 30 August it read 680 GB free while Windows
# had 2.04 GB. Every check that could have caught this from inside the fleet was reading a number that cannot go
# down. Two files carry it -- Docker Desktop's docker_data.vhdx and the distro's own ext4.vhdx, 456 GB and 188 GB
# that day. What bounds them is the CI fleet service in the distro and the machine agent's reserve; this is the log's figure.
#
# WRITTEN FIRST, BEFORE ANYTHING THAT CAN BLOCK, so a pass that dies later still leaves the number that explains
# why, stamped at the moment it was true. The 30 August log simply stops at 06:53:28, and the free-space figure
# that was the entire answer had to be read off the machine twelve hours after the fact.
`$LowDiskGb = $LowDiskGb
function HostFreeGb {
    try {
        `$root = [System.IO.Path]::GetPathRoot(`$env:LOCALAPPDATA)
        return [math]::Round((New-Object System.IO.DriveInfo(`$root)).AvailableFreeSpace / 1GB, 1)
    } catch { return -1 }
}
`$freeGb = HostFreeGb
if (`$freeGb -lt 0) { Say 'disk: could not read free space on this host' }
elseif (`$freeGb -lt (`$LowDiskGb / 2)) { Say "disk: `$freeGb GB free -- CRITICAL, under half the `$LowDiskGb GB floor" }
elseif (`$freeGb -lt `$LowDiskGb) { Say "disk: `$freeGb GB free -- UNDER the `$LowDiskGb GB floor" }
elseif (`$freeGb -lt (`$LowDiskGb * 2)) { Say "disk: `$freeGb GB free -- approaching the `$LowDiskGb GB floor" }
else { Say "disk: `$freeGb GB free" }

# -- 0b. a WSL maintenance run in progress -----------------------------------------------------------------------
# NOTHING BELOW MAY RUN UNDER A DISK COMPACTION. The host's maintenance task (C:\ProgramData\wsl-maintenance)
# stops Docker Desktop, runs ``wsl --shutdown`` and then compacts every VHDX with diskpart, which needs each file
# closed. Every pass boots the distro (section 3, and each ``wsl.exe -d`` probe does the same) and may run
# ``docker desktop restart`` (section 3b), so a pass landing in that window holds ext4.vhdx open and the compaction
# fails "because it is being used by another process" -- how archlinux's disk kept failing to shrink on 26 and 27
# September -- or hands Docker Desktop a distro still booting, the "setup groups" failure section 3b exists for.
# The maintenance run boots the distros and re-applies the integration itself when it is done.
#
# HONOURED WHILE IT IS FRESH AND ITS WRITER IS ALIVE. The file holds the writer's pid. A lock older than
# $MaintenanceLockHours h, or whose pid is no PowerShell any more, is a run that was killed before it could clean up:
# it is logged and ignored, since a dead lock honoured for ever would be the fleet down with nothing reporting it.
`$maintenanceLock = if ('$MaintenanceLock') { Get-Item -LiteralPath '$MaintenanceLock' -Force -ErrorAction SilentlyContinue }
if (`$maintenanceLock) {
    `$lockAge = (Get-Date) - `$maintenanceLock.LastWriteTime
    `$lockPid = (Get-Content -LiteralPath `$maintenanceLock.FullName -TotalCount 1 -ErrorAction SilentlyContinue) -as [int]
    `$lockWriter = if (`$lockPid) { Get-Process -Id `$lockPid -ErrorAction SilentlyContinue }
    `$writerGone = `$lockPid -and -not (`$lockWriter -and `$lockWriter.ProcessName -match '^(powershell|pwsh)`$')
    `$since = `$maintenanceLock.LastWriteTime.ToString('HH:mm')
    `$holder = if (`$lockPid) { "pid `$lockPid, " } else { '' }
    if (`$lockAge.TotalHours -lt $MaintenanceLockHours -and -not `$writerGone) {
        Say "maintenance: a WSL maintenance run holds `$(`$maintenanceLock.FullName) (`${holder}since `$since) and may be compacting the distro disks -- skipping this pass rather than booting `$Distro or restarting Docker Desktop under it"
        exit 0
    }
    `$why = if (`$writerGone) { "pid `$lockPid is no PowerShell any more" } else { "older than $MaintenanceLockHours h" }
    Say "maintenance: ignoring the stale lock `$(`$maintenanceLock.FullName) from `$since (`$why) -- a run that was killed before it could remove it"
}

# -- 1. the engine, BEFORE the distro --------------------------------------------------------------------------
# Docker Desktop starts by restarting the WSL utility VM. Bringing it up after the fleet therefore kills every
# runner mid-job and strands their sessions on GitHub's side; bringing the fleet up without it at all means
# every job that lands fails on "docker: command not found". Both were observed on this machine. So the engine
# is settled first and the distro is not touched until it answers.
`$dockerExe = @(
    'C:\Program Files\Docker\Docker\resources\bin\docker.exe',
    'C:\Program Files\Docker\Docker\resources\docker.exe'
) | Where-Object { Test-Path `$_ } | Select-Object -First 1
`$desktopExe = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'

# NO PROBE HERE MAY BLOCK, and that is the lesson of 30 August. A wedged engine does not FAIL `docker version` --
# it never answers it, and an unbounded call is then what parks the pass forever. WaitForEngine's deadline was
# never the bound it looked like: the LOOP was bounded and the call inside it was not, so the pass never reached
# a Say, the 3-minute repetitions behind it were refused by IgnoreNew (0x800710E0), the 15-minute
# ExecutionTimeLimit killed it, and the `docker.exe` it was blocked on outlived the kill -- 46 of them in twelve
# hours. The supervision was gone and its log was empty, which is this file's own failure mode reached from the
# inside.
#
# So every external command goes through here, and a timeout is an ANSWER (`$null`) rather than a wait.
function RunBounded(`$exe, `$arguments, `$seconds) {
    `$psi = New-Object System.Diagnostics.ProcessStartInfo
    `$psi.FileName = `$exe
    `$psi.Arguments = `$arguments
    `$psi.UseShellExecute = `$false
    `$psi.RedirectStandardOutput = `$true
    `$psi.RedirectStandardError = `$true
    `$psi.CreateNoWindow = `$true
    try { `$p = [System.Diagnostics.Process]::Start(`$psi) } catch { return `$null }
    if (-not `$p.WaitForExit(`$seconds * 1000)) {
        # KILLED, not abandoned. The 46 strays were grandchildren Task Scheduler had no reason to end; a probe
        # that cleans up after itself is what stops them accumulating in the first place.
        try { `$p.Kill() } catch { }
        return `$null
    }
    # Read AFTER the wait, which is only safe because every command here produces a few bytes. One with real
    # output would deadlock on a full pipe buffer and needs the async form instead.
    return @{ Code = `$p.ExitCode; Out = `$p.StandardOutput.ReadToEnd() }
}

# "docker version" is the readiness probe, and the PROCESS LIST IS NOT. Docker Desktop's own processes are up
# long before the engine behind them takes a request, so the process list says yes too early -- and, worse, it
# keeps saying yes when the engine is dead.
`$engineBlocked = `$false
function EngineReady {
    if (-not `$dockerExe) { return `$false }
    `$r = RunBounded `$dockerExe 'version --format {{.Server.Version}}' $EngineProbeSeconds
    # A TIMEOUT AND AN ERROR ARE BOTH "not ready", but only one of them is worth naming in the log: an engine
    # that blocks is the shape that took the fleet down, and an engine that answers non-zero is the ordinary
    # not-up-yet.
    if (`$null -eq `$r) { `$script:engineBlocked = `$true; return `$false }
    return `$r.Code -eq 0
}
function WaitForEngine(`$minutes) {
    # Bounded, always -- and now bounded in both places. A pass that waits forever holds the task 'running', and
    # IgnoreNew then swallows every watchdog repetition behind it: the supervision would go quiet exactly when it
    # is most needed.
    `$deadline = (Get-Date).AddMinutes(`$minutes)
    while (-not (EngineReady) -and (Get-Date) -lt `$deadline) { Start-Sleep -Seconds 5 }
    return (EngineReady)
}
function DockerProcesses {
    return @(Get-Process -Name 'Docker Desktop', 'com.docker.backend', 'com.docker.build', 'com.docker.dev-envs', 'com.docker.extensions' -ErrorAction SilentlyContinue)
}

# IS THE FLEET EXECUTING ANYTHING RIGHT NOW -- the question this section did not ask, and the only one that
# separates "heal a dead engine" from "kill six running jobs". Restarting Docker Desktop restarts the WSL
# utility VM the fleet lives in, which is the same act -Restart has refused to perform while a job is executing
# since the day it was written; the reconciler was performing it every three minutes with no such guard.
#
# WHAT THAT COST, on 4 September: CI run 33918156956 had two jobs pushing multi-GB images to ghcr.io, which is
# enough to keep the engine from answering `docker version` inside the 20-second bound above. A pass spent its
# 90 seconds, called the engine dead and killed Docker Desktop -- and at 21:27:19 BOTH pushes died in the same
# second, "unexpected EOF" in one and exit 255 in the other, with every step after them reporting "Cannot
# connect to the Docker daemon". Nothing in either job's log named this machine. From here a SATURATED engine
# and a DEAD one look identical, and a busy fleet is the thing that tells them apart.
#
# Runner.Worker is the per-job process a listener spawns, so its presence IS "a job is executing" -- the same
# probe -Restart uses, for the same reason.
function BusyRunners {
    # `-l --running -q` is the one probe here that does NOT start the distro, and a distro that is not running
    # is executing nothing by definition.
    `$up = @(& wsl.exe -l --running -q 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() } | Where-Object { `$_ })
    if (`$up -notcontains '$Distro') { return 0 }
    # pgrep exits 1 when nothing matches, so the COUNT it prints is the answer and the exit code is not.
    `$r = RunBounded 'wsl.exe' '-d $Distro -e pgrep -c Runner.Worker' $EngineProbeSeconds
    # A PROBE THAT TIMED OUT IS UNKNOWN (-1), NOT IDLE. A distro that is running but takes over 20 s to answer is
    # what a fleet saturating its own VM looks like: load 121 on 16 cores at 20:34 on 2026-12-04, the engine
    # silent for 90 s, this probe timing out and once read as 0 -- and the restart it licensed killed e2e,
    # verify-core and verify-platform mid-step (runs 47369207371 and 47408309667), then the retried pair six
    # minutes later. Unknown is treated as busy, and the healing path still runs: the outage clock below
    # restarts anyway past EngineGraceMinutes, and a distro that is not running at all answers 0 above.
    if (`$null -eq `$r) { return -1 }
    `$n = (`$r.Out -replace "``0", '').Trim()
    if (`$n -match '^\d+`$') { return [int]`$n }
    return 0
}
function ClearUnready { Remove-Item '$UnreadySince' -Force -ErrorAction SilentlyContinue }
# THROUGH THE CLI, NOT THE APP'S EXE. This pass runs at boot with nobody signed in (the task below), in session 0
# where there is no desktop for Docker Desktop.exe to open on. docker desktop start starts the engine without one:
# it is what brought omen's fleet back on 2026-12-09 and 2026-12-13, both times from the machine agent's boot task
# after a Windows Update restart nobody signed in after. Detached, so the bounded wait below is the only wait. The
# exe stays the fallback for a Docker Desktop too old to have the subcommand.
function StartDesktop {
    `$r = if (`$dockerExe) { RunBounded `$dockerExe 'desktop start --detach' 60 }
    if (`$null -eq `$r -or `$r.Code -ne 0) { Start-Process `$desktopExe -ErrorAction SilentlyContinue }
}

if (`$dockerExe -and -not (EngineReady)) {
    if ((DockerProcesses).Count -eq 0) {
        if (Test-Path `$desktopExe) {
            Say 'docker engine not answering and Docker Desktop is not running -- starting it'
            StartDesktop
        }
        WaitForEngine 4 | Out-Null
    } else {
        # UP BUT NOT ANSWERING GETS A RESTART, NOT MORE WAITING -- unless the fleet is working, which is the
        # guard below and the one thing this branch may not do without. And that is a distinction this file learned the
        # hard way. `wsl --shutdown` -- which this script's own -Restart does, and which a WSL update does on its
        # own -- takes Docker Desktop's `docker-desktop` distro out from under it. Its Windows processes stay
        # alive, the app is still on screen, and every request to the engine then answers 500 Internal Server
        # Error, forever: Docker Desktop does not notice and does not heal. A reconciler that treats
        # "processes exist" as "it is coming
        # up" waits out its deadline every pass and never fixes anything, which is a fleet that stays down with a
        # watchdog running over the top of it saying nothing is wrong.
        #
        # The 90 seconds first is what keeps this from fighting a Docker Desktop that is legitimately still
        # booting -- the engine takes about half a minute from a cold start on this machine.
        if (-not (WaitForEngine 1.5)) {
            # HOW LONG THIS OUTAGE HAS BEEN GOING ON, not how long this pass has waited. Stamped by the first
            # pass that finds the engine unready and cleared by the first that finds it healthy, so a fleet
            # that is merely saturated -- the case above -- never accumulates minutes here.
            `$unreadySince = `$null
            try {
                `$stamp = (Get-Content '$UnreadySince' -ErrorAction Stop | Select-Object -First 1)
                `$unreadySince = [datetime]::Parse(`$stamp, [Globalization.CultureInfo]::InvariantCulture)
            } catch { }
            if (-not `$unreadySince) {
                `$unreadySince = Get-Date
                Set-Content -Path '$UnreadySince' -Value `$unreadySince.ToString('o') -ErrorAction SilentlyContinue
            }
            `$busy = BusyRunners
            `$outage = [int]((Get-Date) - `$unreadySince).TotalMinutes
            if (`$busy -lt 0) { `$busy = 'an unknown number of (the distro is too loaded to answer)' }
            if (`$busy -ne 0 -and `$outage -lt $EngineGraceMinutes) {
                # THE LINE THAT WOULD HAVE SAVED RUN 33918156956. Said every pass rather than once, because
                # this is the state a person reads the log to find, and a deferral that logs nothing is
                # indistinguishable from a watchdog that has stopped.
                Say "engine not answering, but `$busy job(s) are executing and the outage is `$outage min -- NOT restarting Docker Desktop: it takes the WSL VM with it and fails them mid-step, and an engine merely saturated by their own image pushes looks exactly like this. Restarts anyway once the outage passes $EngineGraceMinutes min."
                `$restartEngine = `$false
            } else {
                if (`$busy -ne 0) {
                    Say "engine not answering for `$outage min with `$busy job(s) still executing -- restarting anyway: past $EngineGraceMinutes min those jobs are wedged on a dead engine rather than working, and they fail either way"
                }
                `$restartEngine = `$true
            }
        } else { `$restartEngine = `$false }
        if (`$restartEngine) {
            Say 'Docker Desktop is running but its engine has not answered -- restarting it'
            DockerProcesses | Stop-Process -Force -ErrorAction SilentlyContinue
            # The CLI processes a wedged engine is holding open. RunBounded kills the ones this pass starts, so
            # these are only ever leftovers from a pass that predates that bound -- but leaving them is what
            # turned one wedge into 46 processes. Age-guarded, so a `docker` a person is running is never in
            # scope, and the guard reads StartTime defensively because it throws on a process this session
            # cannot open.
            `$strays = @(Get-Process -Name 'docker' -ErrorAction SilentlyContinue |
                Where-Object { try { `$_.StartTime -lt (Get-Date).AddMinutes(-30) } catch { `$false } })
            if (`$strays.Count -gt 0) {
                Say "killing `$(`$strays.Count) docker CLI process(es) left stuck on the dead engine"
                `$strays | Stop-Process -Force -ErrorAction SilentlyContinue
            }
            Start-Sleep -Seconds 8
            if (Test-Path `$desktopExe) { StartDesktop }
            WaitForEngine 4 | Out-Null
        }
    }
    if (EngineReady) { Say 'docker engine is up'; ClearUnready }
    else { Say "docker engine still not answering`$(if (`$engineBlocked) { ' (the probe TIMED OUT -- it is blocking, not erroring, which is what a full host disk does to it)' }) -- starting the fleet anyway; its container jobs will fail until it does" }
} elseif (`$dockerExe) {
    # AN OUTAGE THAT ENDED ON ITS OWN ends here, and clearing it here is what keeps the grace above honest. The
    # saturated engine this section now waits out never reaches the repair branch at all, so without this line
    # its stamp would outlive it and the NEXT outage would read as half an hour old on its first pass.
    ClearUnready
}
if (-not `$dockerExe) { Say 'no docker CLI on this host -- skipping the engine check' }

# -- 2. a full disk under a wedged engine ------------------------------------------------------------------------
# This pass frees nothing: until 2026-12-22 it pruned under the floor above, from Windows, where it could neither tell
# a running pull from an abandoned one nor give the freed blocks back, so on 25 November it broke six pulls in a row and
# freed nothing. The CI fleet service in the distro does it now (section 4 keeps that running).
# NAMED ALL THE SAME, because this pairing is the whole of 30 August. A wedged engine on a host this low is wedged
# BECAUSE the host is this low: docker's data disk cannot extend, and the daemon stops answering rather than returning an
# error anything upstream could read. Restarting it does not hold, so say so instead of restarting it for ever.
if (`$freeGb -ge 0 -and `$freeGb -lt `$LowDiskGb -and -not (EngineReady)) {
    Say "disk: `$freeGb GB free AND the engine is not answering -- free space on this host before trusting any restart; the engine is almost certainly wedged on the disk"
}

# -- 3. the distribution -----------------------------------------------------------------------------------------
# This is the whole reason the file exists. WSL2 starts no distribution at boot, so without this the fleet is
# down from the reboot until a person opens a shell.
`$running = @(& wsl.exe -l --running -q 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() } | Where-Object { `$_ })
if (`$running -notcontains `$Distro) {
    Say "`$Distro is not running -- starting it"
    # -u root -e /bin/true: the cheapest thing that boots the distro. With systemd enabled, booting it is what
    # starts the enabled runner units; this process exits immediately and the distro stays up because systemd
    # and the listeners are in it.
    & wsl.exe -d `$Distro -u root -e /bin/true 2>&1 | Out-Null
    Start-Sleep -Seconds 10
}

# Probe Docker inside the runner distro: a working Windows engine does not prove the Linux CLI or integration is available.
# Use a non-login shell to match systemd's PATH; profile-only installs would give a false healthy result.
# Link shared /mnt/wsl binaries into /usr/local/bin when available; this repairs the CLI without restarting the VM or running jobs.
function DistroSh(`$script) { return RunBounded 'wsl.exe' "-d `$Distro -e /bin/sh -c ""`$script""" $EngineProbeSeconds }
function DistroShRoot(`$script) { return RunBounded 'wsl.exe' "-d `$Distro -u root -e /bin/sh -c ""`$script""" $EngineProbeSeconds }
# STDERR IS REDIRECTED AND NEVER READ (see RunBounded), so a command noisy on it fills a pipe nobody drains and
# the probe TIMES OUT instead of answering. Both searches below therefore run as root and discard stderr:
# /mnt/wsl carries directories the fleet's own user cannot enter.
function DistroLines(`$result) {
    if (`$null -eq `$result) { return @() }
    return @((`$result.Out -replace "``0", '') -split "``n" | ForEach-Object { `$_.Trim() } | Where-Object { `$_ })
}

# CLIENT ONLY. docker --version talks to no daemon, so it separates "the fleet cannot find docker" from "docker
# is there and the engine is down" -- which section 1 has already reported, and which this section must not
# report a second time as a fault of its own.
`$cli = DistroSh 'docker --version'
`$cliAnswered = `$null -ne `$cli
`$cliOk = `$cliAnswered -and `$cli.Code -eq 0
if (`$cliAnswered -and -not `$cliOk) {
    `$found = @(DistroLines (DistroShRoot 'find /mnt/wsl -maxdepth 6 -type f -name docker -perm -u+x 2>/dev/null')) |
        Select-Object -First 1
    if (`$found) {
        Say "the fleet's PATH in `$Distro has no docker, but the integration's copy is at `$found -- linking it into /usr/local/bin"
        DistroShRoot "ln -sfn `$found /usr/local/bin/docker" | Out-Null
        `$cli = DistroSh 'docker --version'
        `$cliOk = (`$null -ne `$cli -and `$cli.Code -eq 0)
    }
}

# Probe Docker as the fleet user against the daemon; a socket's existence does not prove connectivity or permission.
# /var/run is volatile. Repair by reapplying Docker Desktop integration, not linking its root-only proxy socket.
# Restart only while no job is working; exclude jobs waiting in the socket hook to avoid a circular wait.
# Persist the IntegrationRestartMinutes throttle across passes so failed repair does not restart Desktop continuously.
function FleetDockerAnswers {
    `$r = DistroSh 'test -S /var/run/docker.sock && docker version --format {{.Server.Version}}'
    if (`$null -eq `$r) { return `$null }
    return (`$r.Code -eq 0)
}
# Runner.Worker processes minus the ones whose job is waiting in the hook. The hook drops a marker named after
# its own pid and the pid is checked, so a hook killed mid-wait leaves nothing that counts.
function WorkingRunners {
    `$r = RunBounded 'wsl.exe' '-d $Distro -e /bin/sh -c "w=`$(pgrep -c -x Runner.Worker); n=0; for f in /tmp/intentic-docker-wait.*; do p=`${f##*.}; kill -0 `$p 2>/dev/null && n=`$((n+1)); done; echo `$((w-n))"' $EngineProbeSeconds
    # Unknown, not idle: the same reading BusyRunners learned, for the same restart.
    if (`$null -eq `$r) { return -1 }
    `$n = (`$r.Out -replace "``0", '').Trim()
    if (`$n -match '^\d+`$') { return [int]`$n }
    return 0
}
`$sockOk = FleetDockerAnswers
if (`$sockOk -eq `$false -and `$cliOk -and (EngineReady)) {
    # A Docker Desktop that section 1 has just started applies the integration a few seconds after its engine
    # answers, so a missing socket gets a minute before it counts as missing.
    `$graceEnd = (Get-Date).AddSeconds(60)
    while (`$sockOk -eq `$false -and (Get-Date) -lt `$graceEnd) { Start-Sleep -Seconds 10; `$sockOk = FleetDockerAnswers }
}
if (`$sockOk -eq `$false -and `$cliOk -and (EngineReady)) {
    `$lastRestart = `$null
    try {
        `$stamp = (Get-Content '$IntegrationRestartStamp' -ErrorAction Stop | Select-Object -First 1)
        `$lastRestart = [datetime]::Parse(`$stamp, [Globalization.CultureInfo]::InvariantCulture)
    } catch { }
    `$working = WorkingRunners
    if (`$working -lt 0) { `$working = 'an unknown number of (the distro is too loaded to answer)' }
    if (`$working -ne 0) {
        Say "docker in `${Distro}: no daemon answers through /var/run/docker.sock while the engine answers on Windows, so Docker Desktop's WSL integration is not applied -- `$working job(s) are working, so NOT restarting Docker Desktop this pass"
    } elseif (`$lastRestart -and ((Get-Date) - `$lastRestart).TotalMinutes -lt $IntegrationRestartMinutes) {
        Say "docker in `${Distro}: the WSL integration is still not applied after the restart at `$(`$lastRestart.ToString('HH:mm')) -- not restarting again within $IntegrationRestartMinutes min. Open Docker Desktop: its error dialog offers 'Restart the WSL integration'"
    } else {
        Say "docker in `${Distro}: no daemon answers through /var/run/docker.sock while the engine answers on Windows, so Docker Desktop's WSL integration is not applied -- no job is working, re-applying it with 'docker desktop restart'"
        Set-Content -Path '$IntegrationRestartStamp' -Value (Get-Date).ToString('o') -ErrorAction SilentlyContinue
        RunBounded `$dockerExe 'desktop restart' 180 | Out-Null
        `$deadline = (Get-Date).AddSeconds(120)
        do { Start-Sleep -Seconds 10; `$sockOk = FleetDockerAnswers } while (`$sockOk -ne `$true -and (Get-Date) -lt `$deadline)
        if (`$sockOk) { Say "docker in `${Distro}: the WSL integration is applied again after the restart" }
    }
}
`$sockAnswered = `$null -ne `$sockOk

# ONE LINE EVERY PASS, healthy or not, for the same reason the disk gets one: this is the state a person reads
# the log to find, and the pass that says nothing is the pass that made a five-hour outage look like a quiet
# machine.
if (-not `$cliAnswered -or -not `$sockAnswered) {
    Say "docker in `${Distro}: the probe TIMED OUT, so whether this fleet can run a container job is UNKNOWN -- the distro is not answering, which is not the same as a healthy one"
} elseif (`$cliOk -and `$sockOk) {
    `$server = @(DistroLines (DistroSh 'docker version --format {{.Server.Version}}')) | Select-Object -First 1
    Say "docker in `${Distro}: server `$server -- a container job can start here"
} elseif (`$cliOk) {
    Say "docker in `${Distro}: the CLI runs but no daemon answers through /var/run/docker.sock as the fleet's own user. EVERY container job this fleet takes will fail in Initialize containers until it does. If the engine answers on Windows this is Docker Desktop's WSL integration (the lines above say what this pass tried); if it does not, it is the engine (section 1)."
} else {
    # THE FLEET IS STARTED ANYWAY, below, and its jobs will fail. That is deliberate and it is the same choice
    # section 1 makes: a failed pipeline names the machine and this file's oldest lesson is that a queue against a
    # label nothing answers went unnoticed for three and a half days. Stopping the listeners would trade a
    # failure that reports itself for a silence that does not.
    Say "docker in `$Distro is NOT USABLE BY THE FLEET (no docker CLI on its PATH) and nothing under /mnt/wsl could be linked in its place, so Docker Desktop's WSL integration is not applied to this machine at all. EVERY container job this fleet takes will fail in Set up job on 'docker: command not found'. Switch the integration on for `$Distro under Docker Desktop, Settings, Resources, WSL integration: a -Restart re-applies an integration that is enabled and merely absent, and cannot turn on one that is off."
}

# -- 4. the units ------------------------------------------------------------------------------------------------
# The runner units carry no Restart= directive, so systemd does not bring one back that exited -- a crash, a
# network drop the listener gave up on, a self-update that failed halfway, or an operator's "svc.sh stop" all
# leave a runner down until somebody notices. This is the same gap the Windows runner's repeating trigger
# closes, and the same answer: ask every few minutes, start what is not active. While the CI fleet service runs
# in the distro its keeper does this instead, every minute, and it knows what this loop cannot: a runner stopped
# from the board, drained, or paused for a smoke job stays down on purpose, and starting it here would undo that.
# THE KEEPER'S DISK HOLD OUTLIVES THE SERVICE: while the host drive is under its floor the keeper stops the idle
# runners so they take no new job, and writes $($DiskHoldFlag). A service down for a moment (its self-update) must
# not have this loop start them into the full drive, so while the flag stands nothing is started here either.
`$down = @()
`$diskHeld = (& wsl.exe -d `$Distro -e cat '$($DiskHoldFlag)' 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() }) -join ' '
`$fleetState = (& wsl.exe -d `$Distro -e systemctl is-active $FleetUnit 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() }) -join ''
# The service is what keeps this disk, so an enabled one that is down is started before anything is done in its place:
# systemd restarts one that exits, but not one that was stopped by hand and forgotten.
if (`$fleetState -and `$fleetState -ne 'active') {
    `$fleetEnabled = (& wsl.exe -d `$Distro -e systemctl is-enabled $FleetUnit 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() }) -join ''
    if (`$fleetEnabled -eq 'enabled') {
        & wsl.exe -d `$Distro -u root -e systemctl start $FleetUnit 2>&1 | Out-Null
        `$fleetWas = `$fleetState
        `$fleetState = (& wsl.exe -d `$Distro -e systemctl is-active $FleetUnit 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() }) -join ''
        Say "$FleetUnit was `$fleetWas; started it, and it is `$fleetState"
    }
}
if (`$fleetState -ne 'active' -and `$diskHeld) {
    Say "runner units left as they are, $FleetUnit being `$fleetState, because its keeper holds them down for the host drive (`$diskHeld)"
} elseif (`$fleetState -ne 'active') {
    foreach (`$unit in `$Units) {
        `$state = (& wsl.exe -d `$Distro -e systemctl is-active `$unit 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() }) -join ''
        if (`$state -ne 'active') { `$down += `$unit }
    }
}
if (`$down.Count -gt 0) {
    Say "starting `$(`$down.Count) runner unit(s): `$(`$down -join ', ')"
    foreach (`$unit in `$down) { & wsl.exe -d `$Distro -u root -e systemctl start `$unit 2>&1 | Out-Null }
}

# -- 5. what this pass found -------------------------------------------------------------------------------------
`$active = 0
foreach (`$unit in `$Units) {
    `$state = (& wsl.exe -d `$Distro -e systemctl is-active `$unit 2>`$null | ForEach-Object { (`$_ -replace "``0", '').Trim() }) -join ''
    if (`$state -eq 'active') { `$active++ }
}
Say "pass: `$active/`$(`$Units.Count) runners active`$(if (`$down.Count) { " (started `$(`$down.Count))" })`$(if (`$diskHeld) { ' (held down for the host drive)' }) [gen `$GeneratedOn]"

# Bounded, because this file is appended to every few minutes for the life of the machine. FOUR thousand lines,
# not two: a pass now writes the disk line as well as the summary, and the window that matters is "several days"
# rather than a line count -- it is the window in which anybody asks what happened.
try {
    `$lines = @(Get-Content '$LogPath' -ErrorAction Stop)
    if (`$lines.Count -gt 4000) { Set-Content -Path '$LogPath' -Value (`$lines | Select-Object -Last 2000) }
} catch { }
"@

# Set-Content's BOM and CRLF, and the generation date, are not differences in what a pass DOES, so all three come
# out before the two texts are compared -- with the date left in, every host reads as stale the day after setup.
function Comparable($text) {
    if (-not $text) { return '' }
    $t = ($text -replace "`r`n", "`n").TrimStart([char]0xFEFF)
    return ($t -replace '(?m)^\$GeneratedOn = .*$', '').TrimEnd()
}

# Free space on the volume that carries both vhdx files, read on Windows because the distro's own `df` reports
# the sparse virtual size and cannot go down.
function HostFreeGb {
    try {
        $root = [System.IO.Path]::GetPathRoot($env:LOCALAPPDATA)
        return [math]::Round((New-Object System.IO.DriveInfo($root)).AvailableFreeSpace / 1GB, 1)
    } catch { return -1 }
}

# -- the disks' maintenance task -----------------------------------------------------------------------------------
# wsl-maintenance.ps1 trims every distro's disk and compacts one that is not sparse, which stops WSL: so once an hour in
# its quiet hours, elevated for diskpart. ONE task, as S4U: until 2026-12-22 two were registered by hand as Interactive,
# so neither ran on omen from the sign-out on 2026-12-09 until somebody looked. Elevated work run from a folder anyone may
# write to is anyone's, so the folder is the administrators'.
$MaintenanceTaskName = 'WSL Docker Maintenance'
$RetiredMaintenanceTask = 'WSL Docker Space Guard'
$MaintenanceRoot = 'C:\ProgramData\wsl-maintenance'
$MaintenanceSource = Join-Path $PSScriptRoot 'wsl-maintenance.ps1'
function MaintenanceTask([switch]$Report) {
    $task = Get-ScheduledTask -TaskName $MaintenanceTaskName -ErrorAction SilentlyContinue
    if ($Report) {
        if (-not $task) { Warn "the '$MaintenanceTaskName' task is NOT registered -- no disk here is trimmed from Windows or compacted. Re-run without -Check, as administrator." }
        elseif ($task.Principal.LogonType -ne 'S4U') { Warn "the '$MaintenanceTaskName' task runs only while somebody is signed in ($($task.Principal.LogonType)). Re-run without -Check, as administrator." }
        else { Step "the '$MaintenanceTaskName' task is registered, and runs with nobody signed in." }
        return
    }
    if ($NoMaintenanceTask) { return }
    $me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        if (-not $task -or $task.Principal.LogonType -ne 'S4U') { Warn "the '$MaintenanceTaskName' task needs an administrator to register: re-run this script as one. CI's own leftovers are kept without it; what waits is the compaction of a disk that is not sparse." }
        return
    }
    if (-not (Test-Path -LiteralPath $MaintenanceSource)) { Warn "no wsl-maintenance.ps1 beside this script, so the '$MaintenanceTaskName' task is left as it is."; return }
    New-Item -ItemType Directory -Force -Path $MaintenanceRoot | Out-Null
    # Administrators and SYSTEM write, everybody else reads: the fleet's own pass reads the lock in it.
    & icacls.exe $MaintenanceRoot /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' /T /C /Q | Out-Null
    $installed = Join-Path $MaintenanceRoot 'wsl-maintenance.ps1'
    Copy-Item -LiteralPath $MaintenanceSource $installed -Force
    $maintenanceTrigger = New-ScheduledTaskTrigger -Daily -At '01:20'
    # A daily trigger takes its repetition from one that can be given it.
    $maintenanceTrigger.Repetition = (New-ScheduledTaskTrigger -Once -At '01:20' -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Hours 5)).Repetition
    try {
        Register-ScheduledTask -TaskName $MaintenanceTaskName -Force -ErrorAction Stop -Trigger $maintenanceTrigger `
            -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$installed`"" -WorkingDirectory $MaintenanceRoot) `
            -Principal (New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest) `
            -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours $MaintenanceLockHours) -MultipleInstances IgnoreNew -StartWhenAvailable) | Out-Null
        Step "the '$MaintenanceTaskName' task runs hourly from 01:20 to 06:20, with nobody signed in."
        Unregister-ScheduledTask -TaskName $RetiredMaintenanceTask -Confirm:$false -ErrorAction SilentlyContinue
    } catch { Warn "could not register the '$MaintenanceTaskName' task: $($_.Exception.Message)" }
}

if ($Check) {
    Step 'check only -- nothing was registered or changed.'
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($task) { Step "the '$TaskName' task is registered." } else { Warn "the '$TaskName' task is NOT registered -- nothing starts this fleet after a reboot." }
    if ($task -and $task.Principal.LogonType -ne 'S4U') {
        Warn "the '$TaskName' task runs only while somebody is signed in ($($task.Principal.LogonType)): after a restart nobody signs in after, the fleet stays down. Re-run this script; if Windows refuses it a task that starts at boot, as administrator."
    }

    # An exact text compare, not an age: the question is whether this host's pass differs from the one this
    # file writes now, and every guard added since a difference appeared is not running here.
    if (-not (Test-Path $Reconciler)) {
        Warn "there is NO reconciler at $Reconciler -- nothing has ever been set up on this machine. Re-run without -Check."
    } elseif ((Comparable (Get-Content $Reconciler -Raw -ErrorAction SilentlyContinue)) -eq (Comparable $reconcilerBody)) {
        Step 'the deployed reconciler is the one this script writes.'
    } else {
        $age = (Get-Item $Reconciler).LastWriteTime.ToString('yyyy-MM-dd')
        Warn "the deployed reconciler is STALE: $Reconciler was generated $age and differs from what this script writes now, so every guard added to it since that date is NOT running on this machine -- including, depending how far back it goes, the whole of the disk section. Re-run without -Check."
    }

    # Read before the docker probe below, because it is what explains a wedged engine: a daemon whose data disk
    # cannot extend stops answering rather than erroring, and the ext4 inside docker_data.vhdx goes read-only.
    $freeGb = HostFreeGb
    if ($freeGb -lt 0) { Warn 'disk: could not read free space on this host.' }
    elseif ($freeGb -lt $LowDiskGb) { Warn "disk: $freeGb GB free on this host, UNDER the $LowDiskGb GB floor. Free space before trusting anything below it, and before restarting Docker Desktop -- no restart holds until space is freed." }
    else { Step "disk: $freeGb GB free on this host." }

    MaintenanceTask -Report

    # Check whether a container job can start before attempting repair.
    $server = (& wsl.exe -d $Distro -e /bin/sh -c 'docker version --format {{.Server.Version}}' 2>$null |
        ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ }) -join ''
    if ($server) { Step "the fleet's own docker answers in ${Distro}: server $server." }
    else { Warn "the fleet CANNOT RUN A CONTAINER JOB: no daemon answered 'docker version' inside $Distro, as the user the runners run as. Every job it takes fails before a step runs. Re-run without -Check: the pass links the shared mount's CLI back in, and re-applies Docker Desktop's WSL integration with 'docker desktop restart' when no job is working." }
    exit 0
}

New-Item -ItemType Directory -Force -Path $Root | Out-Null
Set-Content -Path $Reconciler -Value $reconcilerBody -Encoding UTF8
Step "wrote the reconciler to $Reconciler"

# -- Docker Desktop's own start-at-logon ------------------------------------------------------------------------
# Belt as well as braces, and it buys the ordering rather than just the uptime: with AutoStart on, the engine is
# already coming up when the first watchdog pass runs, so the distro is not started into a VM that Docker
# Desktop is about to restart underneath it. The watchdog covers the case where this setting is ignored or the
# app has crashed.
if (-not $NoDockerAutoStart -and (Test-Path $DockerSettings)) {
    try {
        $settings = Get-Content $DockerSettings -Raw | ConvertFrom-Json
        if (-not $settings.AutoStart) {
            $settings.AutoStart = $true
            ($settings | ConvertTo-Json -Depth 10) | Set-Content -Path $DockerSettings -Encoding UTF8
            Step 'turned on Docker Desktop AutoStart, so the engine is up before the fleet is.'
        } else {
            Step 'Docker Desktop AutoStart is already on.'
        }
    } catch {
        Warn "could not read or write $DockerSettings ($($_.Exception.Message)) -- the watchdog still starts Docker Desktop, it just starts it a few minutes later than logon."
    }
}

# Prevent WSL's default idle shutdown from taking systemd listeners offline when the last wsl.exe client exits.
# A watchdog slower than that timeout leaves the fleet mostly down; change vmIdleTimeout instead.
# .wslconfig is read on VM startup, so this takes effect next boot unless -Restart is explicitly requested.
if (-not $NoIdleTimeout) {
    $lines = if (Test-Path $WslConfig) { @(Get-Content $WslConfig) } else { @() }
    # Hand-parsed rather than round-tripped through some INI library: this file is the operator's, it holds
    # their memory, swap and networking settings, and the change wanted here is one key in one section.
    $inWsl2 = $false; $done = $false; $updated = @()
    foreach ($line in $lines) {
        if ($line -match '^\s*\[(.+)\]\s*$') {
            # Leaving the section: if the key was never seen inside it, add it before moving on.
            if ($inWsl2 -and -not $done) { $updated += 'vmIdleTimeout=-1'; $done = $true }
            $inWsl2 = $matches[1] -eq 'wsl2'
        } elseif ($inWsl2 -and $line -match '^\s*vmIdleTimeout\s*=') {
            $line = 'vmIdleTimeout=-1'; $done = $true
        }
        $updated += $line
    }
    if ($inWsl2 -and -not $done) { $updated += 'vmIdleTimeout=-1'; $done = $true }
    if (-not $done) { $updated += @('[wsl2]', 'vmIdleTimeout=-1') }

    if (($lines -join "`n") -ne ($updated -join "`n")) {
        Set-Content -Path $WslConfig -Value $updated -Encoding UTF8
        Step "set vmIdleTimeout=-1 in $WslConfig -- the WSL VM no longer powers itself off when the fleet goes quiet."
        $idleTimeoutChanged = $true
    } else {
        Step 'vmIdleTimeout is already -1.'
    }
}

# -- the task ---------------------------------------------------------------------------------------------------
if ($LauncherPath) {
    # --wait, so the task is 'running' for exactly as long as the pass takes and IgnoreNew means what it says.
    $action = New-ScheduledTaskAction -Execute $LauncherPath `
        -Argument "--log `"$LaunchLog`" --wait -- powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$Reconciler`"" `
        -WorkingDirectory $Root
} else {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
        -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Reconciler`"" `
        -WorkingDirectory $Root
}

# TWO TRIGGERS, and the second is the one that makes this unattended. At logon for the reboot -- the case this
# machine actually hit. Then a repetition for every other way the fleet goes down without anybody logging out:
# `wsl --shutdown` from a Docker Desktop update, a listener that exited, a distro somebody stopped.
#
# NO -RepetitionDuration, and that is the spelling of "forever": an empty duration is how the Task Scheduler
# schema says indefinite, and omitting the parameter is what produces it. [TimeSpan]::MaxValue looks like the
# documented answer, inspects perfectly, and is then refused by Register-ScheduledTask as out of range.
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes $WatchdogMinutes)

# AT STARTUP, WITH NOBODY SIGNED IN, and the logon trigger alone was not that. An Interactive task runs only in a
# signed-in session, so after a Windows Update restart at night the fleet stayed down until a person came to the PC:
# omen's eight runners were offline from 2026-12-09 04:29 and again from 2026-12-11 05:16 to 2026-12-13 19:30 with
# CI queued the whole time, and this file's own reason to exist (section 3) never ran. S4U runs the same account's
# task in session 0 without a stored password, which reaches WSL and Docker Desktop's CLI (the machine agent's boot
# task is the same kind and started both). omen registers one without elevation (2026-12-13); where Windows refuses,
# the registration below falls back to the logon-only shape and says what that leaves open.
$userId = "$env:USERDOMAIN\$env:USERNAME"
$atStartup = New-ScheduledTaskTrigger -AtStartup
$bootPrincipal = New-ScheduledTaskPrincipal -UserId $userId -LogonType S4U -RunLevel Limited
$logonPrincipal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited

# A FINITE ExecutionTimeLimit, unlike the Windows runner's task, and the difference is what the action IS. That
# one hosts a listener and is meant to live forever, so a limit would kill the runner. This one is a pass that
# should take seconds: if it ever hangs -- on a `wsl.exe` that never returns, on an engine that never answers --
# IgnoreNew would swallow every repetition behind it and the supervision would stop silently. The limit is what
# guarantees the next pass gets to run.
$settingsSet = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew -StartWhenAvailable `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

# -ErrorAction Stop on this one call, against the file-wide 'Continue'. That preference is for the probes above,
# where a non-zero exit is the answer being sought. A registration is not a probe: it either happened or this
# script has nothing to report.
try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atStartup, $atLogon, $watchdog) -Principal $bootPrincipal `
        -Settings $settingsSet -Force -ErrorAction Stop | Out-Null
} catch {
    Warn "Windows refused a task that starts at boot with nobody signed in ($($_.Exception.Message)), so it runs only while somebody is signed in: after a restart nobody signs in after (Windows Update at night), the fleet stays down until someone does. Re-run this script as administrator."
    try {
        Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atLogon, $watchdog) -Principal $logonPrincipal `
            -Settings $settingsSet -Force -ErrorAction Stop | Out-Null
    } catch {
        Die "could not register the '$TaskName' task, so this machine is unchanged: $($_.Exception.Message)"
    }
}

MaintenanceTask

# -- restarting the VM, which is the only way a new .wslconfig is read ---------------------------------------------
if ($Restart) {
    # ASKED BEFORE THE VM GOES DOWN. `Runner.Worker` is the per-job process a listener spawns, so its presence
    # IS "a job is executing" -- and taking the VM out from under one shows up on the Actions page as a step
    # dying after every assertion in it passed, with nothing in the log naming a cause. The same trap
    # setup-windows-runner.ps1 documents, reached from the other side.
    $working = @(& wsl.exe -d $Distro -e pgrep -c Runner.Worker 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ -match '^\d+$' })
    $busy = if ($working) { [int]$working[0] } else { 0 }
    if ($busy -gt 0 -and -not $Force) {
        Die "$busy job(s) are executing on this fleet right now. Restarting the WSL VM would fail them at whatever step they had reached, and the failure would name the step rather than this command. Wait, or re-run with -Force. Everything else is already in place; only the .wslconfig change is waiting on a restart."
    }
    if ($busy -gt 0) { Step "$busy job(s) are in flight and -Force was given: they will fail, and be retried against the runners that come back." }
    # DOCKER DESKTOP GOES DOWN FIRST, AND THAT IS NOT TIDINESS. `wsl --shutdown` takes its `docker-desktop`
    # distro out from under it; its Windows processes stay up and its engine answers 500 to everything from
    # then on, with no self-healing. Stopping it here means the reconciler's pass below finds no Docker Desktop
    # at all and takes the fast path -- start it, wait for the engine -- instead of spending 90 seconds
    # discovering that the one still on screen is dead.
    Step 'stopping Docker Desktop and restarting the WSL VM so the new .wslconfig is read...'
    Get-Process -Name 'Docker Desktop', 'com.docker.backend', 'com.docker.build', 'com.docker.dev-envs', 'com.docker.extensions' -ErrorAction SilentlyContinue |
        Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 8
    & wsl.exe --shutdown
    Start-Sleep -Seconds 10
} elseif ($idleTimeoutChanged) {
    Warn 'vmIdleTimeout was just written and WSL reads .wslconfig only when the VM starts, so the fleet is STILL on the 60-second idle shutdown until the next restart. Re-run with -Restart when no job is executing.'
}

Step 'running one pass now...'
Start-ScheduledTask -TaskName $TaskName
# WAITS ON THE PROPERTY, NOT ON A CLOCK. A pass that has to start Docker Desktop and wait for its engine takes
# minutes, not seconds, and a fixed sleep short enough to be pleasant is one that reports a working fix as a
# broken one. `-l --running -q` is the probe because it is the only one here that does NOT start the distro:
# asking systemd anything would start it and make this check about itself.
$deadline = (Get-Date).AddMinutes(8)
while ((Get-Date) -lt $deadline) {
    $up = @(& wsl.exe -l --running -q 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ })
    if ($up -contains $Distro) { break }
    Start-Sleep -Seconds 10
}

# -- the runners whose .env just changed, restarted one by one as each goes idle ---------------------------------
# A listener reads .env when it starts, so the hook is inert until its runner restarts -- and restarting one
# mid-job fails that job, so each waits until no Runner.Worker of ITS OWN is running (the worker binary lives
# under the runner's directory, which is how six runners' workers are told apart). Bounded: a runner still busy
# at the deadline is named, and the next run of this script picks it up.
$pending = @($hookChanged)
$restartDeadline = (Get-Date).AddMinutes(15)
# After the pass above has finished, not during it: a pass that finds a unit mid-restart reads it as down and
# starts it a second time.
if ($pending.Count -gt 0) {
    $passDeadline = (Get-Date).AddMinutes(5)
    while ((Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue).State -eq 'Running' -and (Get-Date) -lt $passDeadline) { Start-Sleep -Seconds 5 }
}
while ($pending.Count -gt 0) {
    $still = @()
    foreach ($r in $pending) {
        $busy = (& wsl.exe -d $Distro -e /bin/sh -c "for p in `$(pgrep -x Runner.Worker); do readlink /proc/`$p/exe; done | grep -c '^$($r.Dir)/'" 2>$null |
            ForEach-Object { ($_ -replace "`0", '').Trim() }) -join ''
        if ($busy -eq '0') {
            # try-restart: a unit stopped on purpose (the board, the keeper's disk hold) stays stopped, and reads the
            # hook when it next starts.
            & wsl.exe -d $Distro -u root -e systemctl try-restart $r.Unit 2>&1 | Out-Null
            Step "restarted $($r.Unit) while idle (if it was running), so it reads the job-started hook."
        } else { $still += $r }
    }
    $pending = $still
    if ($pending.Count -eq 0) { break }
    if ((Get-Date) -ge $restartDeadline) {
        Warn "still busy after 15 minutes, so NOT restarted and not yet using the hook: $(($pending | ForEach-Object { $_.Unit }) -join ', '). Re-run this script when they are idle."
        break
    }
    Start-Sleep -Seconds 20
}

# -- verify the properties that matter --------------------------------------------------------------------------
# Read back rather than trust that asking for a shape produced it. A fleet that is up right now is not evidence
# of this script's work -- it was up before the script ran, which is exactly how a failed registration would
# report success.
$registered = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $registered) { Die "the '$TaskName' task is not registered, so nothing brings this fleet back." }
$repetition = ($registered.Triggers | Where-Object { $_.Repetition.Interval } | Select-Object -First 1).Repetition.Interval
if (-not $repetition) { Die 'the task carries no repeating trigger, so it would only ever fix the fleet at logon. The registration did not take.' }
if (-not ($registered.Triggers | Where-Object { "$($_.CimClass.CimClassName)$($_.pstypenames)" -match 'Logon' })) {
    Die 'the task carries no logon trigger, which is the reboot case this exists for. The registration did not take.'
}

$running = @(& wsl.exe -l --running -q 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ })
if ($running -notcontains $Distro) { Die "$Distro is still not running after a pass. Read $LogPath." }
$inactive = @()
foreach ($unit in $units) {
    $state = (& wsl.exe -d $Distro -e systemctl is-active $unit 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join ''
    if ($state -ne 'active') { $inactive += "$unit ($state)" }
}
$diskHeld = (& wsl.exe -d $Distro -e cat $DiskHoldFlag 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join ' '
if ($inactive -and $diskHeld) { Warn "these runner units are stopped while the CI fleet keeper holds them down for the host drive, and start again once it has room: $($inactive -join ', '). It says: $diskHeld" }
elseif ($inactive) { Die "these runner units are not active after a pass: $($inactive -join ', '). Read $LogPath and the unit's journal in $Distro." }

# A FLEET THAT IS UP AND CANNOT RUN A CONTAINER IS NOT READY. Until this block existed the script printed
# "ready" for exactly that machine: a distro that answers, six active units, and no docker on their PATH --
# which is the state that failed three pipelines on 7 September, each job dying in five seconds in Set up job
# before a single step ran. Every property above is about whether the fleet is LISTENING; this is the first one
# about whether the work it takes can start.
#
# ASKED THE WAY THE RUNNER ASKS IT: a non-login shell, because the runners are systemd services and a login
# shell's PATH is not theirs. And retried rather than asked once -- the pass above may have just started Docker
# Desktop, and an engine thirty seconds from answering is not a broken fleet.
$cliDeadline = (Get-Date).AddSeconds(90)
$server = ''
while ($true) {
    $server = (& wsl.exe -d $Distro -e /bin/sh -c 'docker version --format {{.Server.Version}}' 2>$null |
        ForEach-Object { ($_ -replace "`0", '').Trim() } | Where-Object { $_ }) -join ''
    if ($server) { break }
    if ((Get-Date) -ge $cliDeadline) { break }
    Start-Sleep -Seconds 10
}
if (-not $server) {
    $where = (& wsl.exe -d $Distro -e /bin/sh -c 'command -v docker' 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() }) -join ''
    Die (@(
        "$Distro is up with $($units.Count) runner units active and CANNOT RUN A CONTAINER JOB, so this fleet would fail every job it takes in Set up job -- not at a step, before one.",
        $(if ($where) { "The fleet's docker is $where but no daemon answered through /var/run/docker.sock. If 'docker version' answers on Windows, this is Docker Desktop's WSL integration: the pass re-applies it when no job is working, and Docker Desktop's error dialog offers 'Restart the WSL integration'. If it does not, it is the engine." }
          else { "There is no docker on the fleet's PATH at all. Docker Desktop injects it, and /var/run/docker.sock, through its WSL integration: switch that on for $Distro under Docker Desktop, Settings, Resources, WSL integration. The pass links the shared mount's CLI in when it can find one, so this message means it found none -- Docker Desktop's own docker-desktop distro is down, or the integration has never been applied on this machine." }),
        "Read $LogPath for what the pass found and tried."
    ) -join ' ')
}

Write-Host ''
Step "ready: $Distro is up with $($units.Count) runner units $(if ($diskHeld) { 'held down for the host drive' } else { 'active' })."
Step "the fleet's own docker answers in $Distro (server $server), so a container job can start. That is the property nothing checked on 7 September, when the engine answered on Windows all day and every job died on 'docker: command not found'; the pass now asks it too, links the shared mount's CLI back in, and re-applies a dropped integration with 'docker desktop restart' once no job is working. A job that lands meanwhile waits for docker in its job-started hook ($HookPath) for up to $DockerWaitSeconds s."
$bootNote = if ($registered.Principal.LogonType -eq 'S4U') { 'at boot with nobody signed in, at every sign-in' } else { 'at every sign-in (NOT at boot: see the warning above)' }
Step "it is reconciled $bootNote and every $WatchdogMinutes minutes ($repetition, read back off the registered task) -- nothing to keep open, nothing to babysit."
Step "every probe is bounded ($EngineProbeSeconds s for the engine), so a wedged docker can no longer park a pass and take the supervision down with it."
Step "free space on this host is read and logged every pass. What frees it is the CI fleet service ($FleetUnit) in ${Distro}: every quarter of an hour what jobs left in Docker, hourly the runners' folders and /ci-cache, whoever is signed in. It never takes a sandbox, an intentic-* volume or a compose project's -- this daemon also runs yours."
Step "the pass logs to $LogPath."
if (-not $LauncherPath) { Warn 'without the launcher stub this task maps a console window for a moment on every pass, on the machine whose desktop tiers read window titles. See -LauncherPath.' }
if ($registered.Principal.LogonType -ne 'S4U') { Warn 'after an unattended reboot this still waits for a sign-in, and Windows Update restarts do not sign anyone back in: omen sat offline from 2026-12-11 to 12-13 that way. Re-run this script as administrator, or see -AutoLogon in setup-windows-runner.ps1.' }
