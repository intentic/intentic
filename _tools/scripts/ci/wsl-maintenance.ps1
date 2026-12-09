#Requires -Version 5.1
<# Trim, prune and compact the WSL CI disks as their owning interactive user, elevated from an admin-only install; see
docs/ops/ci-runner.md. CI's own hygiene and the disks' upkeep only: C:'s free space is the machine agent's reserve keeper's
(_devices/machine/README.md), which relieves Docker, trims it and rejects runner sandboxes while C: is under the reserve.
This script is the one thing that compacts a disk, only in its quiet hours and with no CI job running.
Always preserve dev.intentic.kind containers and their referenced images/volumes, including stopped sandboxes and
runners, and every intentic-* volume.
#>
[CmdletBinding()]
param(
    # guard: hourly. routine: daily. 'panic' is retired (2026-12-08) and runs as routine; it stays in the set so an
    # installed task, or an older copy re-running this one through its self-update, still binds.
    [ValidateSet('guard', 'routine', 'panic')][string]$Mode = 'guard',
    # A disk that is not sparse is compacted once it holds this much freed space.
    [int]$CompactSlackGB = 50,
    # No second compaction within this many hours, unless the host's reserve keeper asked for it.
    [int]$CompactBackoffHours = 20,
    # Local hours in which a compaction may run: "start-end", end exclusive.
    [string]$QuietHours = '1-7',
    [int]$BuildCacheGB = 20,
    [int]$ImageMaxAgeHours = 48,
    # Per ghcr.io/intentic repository, how many of the newest release images stay whatever their age.
    [int]$KeepReleases = 3,
    [string]$JanitorFlag = '/var/lib/intentic-ci/compact-requested',
    # The machine agent's reserve keeper (_devices/machine, device/sandbox-rounds/host-reserve/host-reserve.ts) writes this when C:
    # stays under the reserve after it relieved and trimmed Docker, and Docker's disk is not sparse and holds a lot of
    # freed space: one line, its time and why. This runs elevated as the user the agent runs as, so it is that user's.
    [string]$ReserveFlag = $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.intentic\host\compact-requested' } else { '' }),
    [switch]$NoCompact,
    [switch]$NoSparse,
    # Where each run looks for a newer copy of this script; empty turns it off. The installed copy is one somebody
    # copied by hand, and omen ran a month-old one on 2026-11-17, without the release, volume and swap sweeps.
    [string]$SelfUpdateUrl = 'https://raw.githubusercontent.com/intentic/intentic/main/_tools/scripts/ci/wsl-maintenance.ps1',
    # RETIRED (2026-12-08), declared only so an installed task, or an older copy re-running this one with its own
    # parameters through the self-update, still binds: each is ignored, and a run that is passed one says so once.
    # C:'s free space is the reserve keeper's now, which these thresholds raced: -PanicFreeGB (prune everything below
    # it), -CompactFreeGB (compact outside quiet hours below it), -DockerBudgetGB (the hourly prune over it, which
    # counted the runner sandboxes' volumes and so ran every hour freeing nothing), and the janitor that low C: started
    # (-JanitorUnit, -FleetUnit, -FleetBinary).
    [int]$PanicFreeGB,
    [int]$CompactFreeGB,
    [int]$DockerBudgetGB,
    [string]$JanitorUnit,
    [string]$FleetUnit,
    [string]$FleetBinary
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$Root = 'C:\ProgramData\wsl-maintenance'
$LogFile = Join-Path $Root 'maintenance.log'
$LockFile = Join-Path $Root '.lock'
$LastCompactFile = Join-Path $Root 'last-compact'
# Left by a daily pass that met a CI job and so pruned no image; the next guard pass with none does it.
$ImagesPendingFile = Join-Path $Root 'images-pending'
$SysDrive = 'C:'
$DockerExe = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
$DockerDisk = Join-Path $env:LOCALAPPDATA 'Docker\wsl\disk\docker_data.vhdx'
# The label KEY, not kind=sandbox: a runner (kind=runner) is a stopped container too, and on 2026-10-16 the
# daily prune deleted omen's, leaving its volumes and enrollment behind with nothing to boot them.
$IntenticKindLabel = 'dev.intentic.kind'

if (-not (Test-Path -LiteralPath $Root)) { New-Item -ItemType Directory -Path $Root -Force | Out-Null }

Add-Type -Namespace WslMaintenance -Name Native -ErrorAction SilentlyContinue -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern uint GetCompressedFileSizeW(string lpFileName, out uint lpFileSizeHigh);
'@

# Writes straight to the console handle: Write-Output would inject log lines into
# the return value of every function that logs.
function Write-Log {
    param([string]$Message, [string]$Level = 'INFO')
    $line = '{0}  {1,-5}  {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Message
    try { [Console]::WriteLine($line) } catch { }
    try {
        if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 2MB)) {
            Move-Item $LogFile "$LogFile.1" -Force -ErrorAction SilentlyContinue
        }
        Add-Content -LiteralPath $LogFile -Value $line -ErrorAction SilentlyContinue
    }
    catch { }
}

function Get-FreeGB {
    [math]::Round((Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$SysDrive'").FreeSpace / 1GB, 2)
}

# Docker can hang hard when the disk is full; never let that wedge the scheduled task.
function Invoke-Docker {
    param([string[]]$DockerArgs, [int]$TimeoutSec = 900, [switch]$Quiet)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'docker'
    $psi.Arguments = ($DockerArgs -join ' ')
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    try { $p = [System.Diagnostics.Process]::Start($psi) }
    catch { Write-Log "docker $($psi.Arguments) -> cannot start: $_" 'WARN'; return $null }
    # Read both pipes while waiting: a chatty command fills one and never exits.
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
        Write-Log "docker $($psi.Arguments) -> timed out after ${TimeoutSec}s, killing" 'WARN'
        try { $p.Kill() } catch { }
        return $null
    }
    $out = $outTask.Result
    $err = $errTask.Result
    if ($p.ExitCode -ne 0) {
        $first = (($err + $out) -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -First 1)
        Write-Log ("docker {0} -> FAILED: {1}" -f $psi.Arguments, $first) 'WARN'
        return $null
    }
    if (-not $Quiet) {
        $tail = (($out + $err) -split "`r?`n" | Where-Object { $_ -match 'Total reclaimed|Total:' } | Select-Object -Last 1) -join ' | '
        Write-Log ("docker {0} -> {1}" -f $psi.Arguments, $(if ($tail) { $tail.Trim() } else { 'ok' }))
    }
    return $out
}

function Test-EngineUp {
    $null -ne (Invoke-Docker -DockerArgs @('version', '--format', '"{{.Server.Version}}"') -TimeoutSec 60 -Quiet)
}

# wsl.exe emits UTF-16LE; without this the names come back NUL-separated.
function Get-WslDistros {
    param([switch]$Running)
    $prev = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [System.Text.Encoding]::Unicode
        if ($Running) { $out = & wsl.exe --list --running --quiet 2>$null }
        else { $out = & wsl.exe --list --quiet 2>$null }
        $code = $LASTEXITCODE
    }
    finally { [Console]::OutputEncoding = $prev }
    # With nothing running, wsl.exe prints a sentence and exits non-zero; that is not a name.
    if ($code -ne 0 -or -not $out) { return @() }
    ($out -join "`n") -replace "`0", '' -split "`r?`n" |
        ForEach-Object { $_.Trim() } | Where-Object { $_ }
}

# wsl.exe's own messages are UTF-16LE too (a command run inside a distro prints UTF-8).
function Invoke-WslManage {
    param([string[]]$WslArgs)
    $prev = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [System.Text.Encoding]::Unicode
        $out = (& wsl.exe @WslArgs 2>&1 | Out-String) -replace "`0", ''
        $code = $LASTEXITCODE
    }
    finally { [Console]::OutputEncoding = $prev }
    [pscustomobject]@{ Code = $code; Text = (($out -split "`r?`n" | Where-Object { $_.Trim() }) -join ' ').Trim() }
}

# A CI job in flight must never have its containers pulled out from under it.
# The runners on this machine are mostly Linux processes inside WSL, which Get-Process
# cannot see, so every RUNNING distro is asked too (a stopped one is not booted for it).
function Test-RunnerBusy {
    if ($null -ne (Get-Process -Name 'Runner.Worker' -ErrorAction SilentlyContinue)) { return $true }
    foreach ($d in (Get-WslDistros -Running)) {
        if ($d -like 'docker-desktop*') { continue }
        & wsl.exe -d $d -u root -e pgrep -x Runner.Worker 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { Write-Log "a CI job is running in WSL distro $d"; return $true }
    }
    return $false
}

# Docker Desktop's WSL integration is what puts /var/run/docker.sock into a distro.
# After a Docker Desktop restart it can fail ("setup groups") and then waits for a click
# in its error dialog, forever. Returns the integrated distros where docker does not answer.
function Get-IntegratedDistros {
    try { @((Get-Content (Join-Path $env:APPDATA 'Docker\settings-store.json') -Raw | ConvertFrom-Json).IntegratedWslDistros) | Where-Object { $_ } }
    catch { @() }
}

function Get-DistrosWithoutDocker {
    $running = @(Get-WslDistros -Running)
    $broken = @()
    foreach ($d in (Get-IntegratedDistros)) {
        if ($running -notcontains $d) { continue }
        & wsl.exe -d $d -e sh -c 'test -S /var/run/docker.sock && timeout 15 docker version --format x >/dev/null 2>&1' 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { $broken += $d }
    }
    return $broken
}

function Wait-DockerInDistros {
    param([int]$TimeoutSec = 240)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    do {
        $broken = @(Get-DistrosWithoutDocker)
        if ($broken.Count -eq 0) { return @() }
        Start-Sleep -Seconds 10
    } while ((Get-Date) -lt $deadline)
    return $broken
}

# "default" is a context, not a builder - buildx rejects it. Node rows repeat names.
function Get-Builders {
    $out = Invoke-Docker -DockerArgs @('buildx', 'ls', '--format', '"{{.Name}}"') -TimeoutSec 120 -Quiet
    if (-not $out) { return @() }
    $out -split "`r?`n" |
        ForEach-Object { $_.Trim().Trim('"') } |
        Where-Object { $_ -and $_ -ne 'NAME/NODE' -and $_ -ne 'default' } |
        Select-Object -Unique
}

# ---- the disks ------------------------------------------------------------------------------

# What the file takes on C:. For a sparse file that is less than its length.
function Get-AllocatedGB {
    param([string]$Path)
    $high = [uint32]0
    $low = [WslMaintenance.Native]::GetCompressedFileSizeW($Path, [ref]$high)
    if ($low -eq [uint32]::MaxValue -and [Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 0) {
        return [math]::Round((Get-Item -LiteralPath $Path -Force).Length / 1GB, 2)
    }
    [math]::Round(((([uint64]$high) -shl 32) + $low) / 1GB, 2)
}

function Test-Sparse {
    param([string]$Path)
    (([int](Get-Item -LiteralPath $Path -Force).Attributes) -band [int][IO.FileAttributes]::SparseFile) -ne 0
}

# What the guest's filesystem says it uses, or $null when the distro is not running (a stopped
# distro is never booted just to measure it).
function Get-UsedGB {
    param([string]$Distro, [string]$Mount)
    $out = (& wsl.exe -d $Distro -u root -e df -k $Mount 2>$null | Out-String)
    if ($LASTEXITCODE -ne 0) { return $null }
    $last = ($out -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 1)
    $f = @($last.Trim() -split '\s+')
    # Filesystem 1K-blocks Used Available Use% Mounted-on (coreutils and busybox alike)
    if ($f.Count -ge 6) { return [math]::Round(([double]$f[2]) * 1KB / 1GB, 2) }
    return $null
}

# Docker's data disk is mounted only inside Docker Desktop's own namespaces, not in the one
# `wsl -d docker-desktop` opens, so it is reached through a container: /var/lib/docker of the
# engine lives on it. fstrim needs CAP_SYS_ADMIN, hence --privileged for the trim.
$TrimImage = 'alpine:3'
function Get-DockerUsedGB {
    $out = Invoke-Docker @('run', '--rm', '-v', '/var/lib/docker:/t:ro', $TrimImage, 'df', '-k', '/t') -TimeoutSec 180 -Quiet
    if (-not $out) { return $null }
    $f = @((($out -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 1).Trim()) -split '\s+')
    if ($f.Count -ge 6) { return [math]::Round(([double]$f[2]) * 1KB / 1GB, 2) }
    return $null
}

# Every VHDX of 2 GB or more this user owns: each registered distro's disk, and Docker
# Desktop's data disk (mounted in the docker-desktop distro at /mnt/docker-desktop-disk).
function Get-Disks {
    $running = @(Get-WslDistros -Running)
    $disks = @()
    $entries = @()
    Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
        if ($p.BasePath -and $p.DistributionName) {
            $entries += [pscustomobject]@{ Name = $p.DistributionName; Path = (Join-Path ($p.BasePath -replace '^\\\\\?\\', '') 'ext4.vhdx'); Kind = 'distro'; Distro = $p.DistributionName; Mount = '/' }
        }
    }
    $entries += [pscustomobject]@{ Name = 'docker-data'; Path = $DockerDisk; Kind = 'docker'; Distro = 'docker-desktop'; Mount = '/mnt/docker-desktop-disk' }
    foreach ($e in $entries) {
        if (-not (Test-Path -LiteralPath $e.Path)) { continue }
        $alloc = Get-AllocatedGB $e.Path
        if ($alloc -lt 2) { continue }
        if ($e.Kind -eq 'docker') {
            $isRunning = Test-EngineUp
            $used = if ($isRunning) { Get-DockerUsedGB } else { $null }
        }
        else {
            $isRunning = $running -contains $e.Distro
            $used = if ($isRunning) { Get-UsedGB $e.Distro $e.Mount } else { $null }
        }
        $slack = if ($null -ne $used) { [math]::Round([math]::Max(0, $alloc - $used), 2) } else { $null }
        $disks += [pscustomobject]@{
            Name = $e.Name; Path = $e.Path; Kind = $e.Kind; Distro = $e.Distro; Mount = $e.Mount
            Running = $isRunning; Sparse = (Test-Sparse $e.Path); AllocGB = $alloc; UsedGB = $used; SlackGB = $slack
        }
    }
    return $disks
}

function Format-Disk {
    param($Disk)
    $used = if ($null -ne $Disk.UsedGB) { "$($Disk.UsedGB)GB used inside" } else { 'not running' }
    '{0}: {1}GB on C:, {2}, {3}' -f $Disk.Name, $Disk.AllocGB, $used, $(if ($Disk.Sparse) { 'sparse' } else { 'NOT sparse' })
}

# Hands freed blocks back: to Windows at once on a sparse disk, to the next compaction otherwise.
# Only running distros: the guard must not boot one, nor start Docker Desktop's.
function Invoke-Trim {
    param($Disks)
    foreach ($d in $Disks) {
        if (-not $d.Running) { continue }
        if ($d.Kind -eq 'docker') {
            $out = Invoke-Docker @('run', '--rm', '--privileged', '-v', '/var/lib/docker:/t', $TrimImage, 'fstrim', '-v', '/t') -TimeoutSec 600 -Quiet
            if ($null -ne $out) { Write-Log ("trim: {0}: {1}" -f $d.Name, $out.Trim()) }
            continue
        }
        # Only the first line: wsl.exe's own errors come wrapped in a PowerShell error record.
        $lines = @(& wsl.exe -d $d.Distro -u root -e fstrim -v $d.Mount 2>&1 | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
        $code = $LASTEXITCODE
        $out = if ($lines.Count -gt 0) { $lines[0] } else { '' }
        if ($code -eq 0) { Write-Log ("trim: {0}: {1}" -f $d.Name, $out) }
        else { Write-Log ("trim: {0}: FAILED: {1}" -f $d.Name, $out) 'WARN' }
    }
}

# Needs the disk detached (WSL shut down). The distros go through wsl.exe, which keeps its
# registration in step; Docker's data disk is not a distro, and the flag is all WSL sets anyway.
function Set-DiskSparse {
    param($Disk)
    if ($Disk.Kind -eq 'distro') {
        $r = Invoke-WslManage @('--manage', $Disk.Distro, '--set-sparse', 'true')
        $said = $r.Text
    }
    else {
        $said = ((& fsutil.exe sparse setflag $Disk.Path 1 2>&1 | Out-String) -split "`r?`n" | Where-Object { $_.Trim() }) -join ' '
    }
    $marker = Get-SparseFailedFile $Disk
    if (Test-Sparse $Disk.Path) {
        Write-Log ("sparse: {0} is now sparse ({1})" -f $Disk.Name, $said)
        Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
    }
    else {
        Write-Log ("sparse: {0} could not be made sparse: {1}" -f $Disk.Name, $said) 'WARN'
        Set-Content -LiteralPath $marker -Value $said -Force
    }
}

# A conversion that failed is not retried for a week: each attempt costs a compaction window.
function Get-SparseFailedFile { param($Disk) Join-Path $Root ("sparse-failed-{0}" -f $Disk.Name) }
function Test-SparseRecentlyFailed {
    param($Disk)
    $f = Get-SparseFailedFile $Disk
    (Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).LastWriteTime -gt (Get-Date).AddDays(-7)
}

# ---- docker -----------------------------------------------------------------------------------

# Unused volumes, except an Intentic sandbox's (intentic-*): a trashed sandbox keeps its data in
# them for `ic sandbox restore`. A stopped sandbox's own volumes are in use and never listed.
# -AnonymousOnly: only volumes docker made for a container's VOLUME line, which nothing can name or mount again once
# their container is gone, so every guard pass takes them. A drill's throwaway Docker host left one per run, 8 GB each:
# three of them held 24 GB on 2026-11-12, the morning C: ran out.
function Remove-UnusedVolumes {
    param([switch]$AnonymousOnly)
    $filter = @('volume', 'ls', '-q', '--filter', 'dangling=true')
    if ($AnonymousOnly) { $filter += @('--filter', 'label=com.docker.volume.anonymous') }
    $out = Invoke-Docker $filter -TimeoutSec 120 -Quiet
    if ($null -eq $out) { return }
    $names = @($out -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notlike 'intentic-*' })
    if ($names.Count -eq 0) { if (-not $AnonymousOnly) { Write-Log 'volumes: none unused' }; return }
    for ($i = 0; $i -lt $names.Count; $i += 50) {
        $batch = $names[$i..([math]::Min($i + 49, $names.Count - 1))]
        Invoke-Docker (@('volume', 'rm') + $batch) -Quiet | Out-Null
    }
    Write-Log ("volumes: removed {0} unused{1}" -f $names.Count, $(if ($AnonymousOnly) { ' anonymous' } else { '' }))
}

# Release images (ghcr.io/intentic/*: the sandbox in each variant, api, web, ingress, ci-*), which CI pulls and
# publishes several times a day, a sandbox image about 12 GB a release. The age rules never reached them: on 2026-10-18
# docker's disk held 140-150 GB while every prune by age freed 0 B, every release image being younger than the
# prune's cut. Per repository the newest -KeepReleases images stay (`docker image ls` lists
# newest first) and the tags of older ones go, never an image a container (a sandbox, a runner, a job) is made from.
# Removing a tag frees only the layers nothing else holds: ic's rollback pins (versions.rs) are tags of their own.
function Remove-SupersededReleases {
    $used = @{}
    $containers = Invoke-Docker @('ps', '-aq', '--no-trunc') -TimeoutSec 120 -Quiet
    $ids = @(($containers -split "`r?`n") | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($ids.Count -gt 0) {
        $images = Invoke-Docker (@('inspect', '--format', '{{.Image}}') + $ids) -TimeoutSec 120 -Quiet
        # Unknown containers: removing nothing is the only safe answer.
        if ($null -eq $images) { Write-Log 'releases: could not read which images containers use; none removed' 'WARN'; return }
        foreach ($line in ($images -split "`r?`n")) { if ($line.Trim()) { $used[$line.Trim()] = $true } }
    }
    $listed = Invoke-Docker @('image', 'ls', '--no-trunc', '--filter', 'reference=ghcr.io/intentic/*', '--format', '{{.Repository}}|{{.Tag}}|{{.ID}}') -TimeoutSec 120 -Quiet
    if ($null -eq $listed) { return }
    $kept = @{}
    $removed = 0
    foreach ($row in ($listed -split "`r?`n" | Where-Object { $_.Trim() })) {
        $repo, $tag, $id = $row.Trim() -split '\|', 3
        if (-not $kept.ContainsKey($repo)) { $kept[$repo] = New-Object System.Collections.Generic.List[string] }
        $newest = $kept[$repo]
        if ($newest.Contains($id) -or $newest.Count -lt $KeepReleases) { if (-not $newest.Contains($id)) { $newest.Add($id) }; continue }
        if ($tag -eq '<none>' -or $used.ContainsKey($id)) { continue }
        if ($null -ne (Invoke-Docker @('image', 'rm', "${repo}:${tag}") -TimeoutSec 300 -Quiet)) { $removed += 1 }
    }
    Write-Log ("releases: removed {0} superseded tag(s), keeping the newest {1} image(s) of each ghcr.io/intentic repository" -f $removed, $KeepReleases)
}

function Invoke-BuilderPrune {
    param([long]$CapBytes)
    foreach ($b in (Get-Builders)) {
        Invoke-Docker @('buildx', 'prune', '--builder', $b, '--force', '--max-used-space', "$CapBytes") | Out-Null
    }
}

# The images half of the daily sweep: superseded release tags, then unused images past -ImageMaxAgeHours.
function Invoke-ImagePrune {
    Remove-SupersededReleases
    Invoke-Docker @('image', 'prune', '-af', '--filter', "until=${ImageMaxAgeHours}h") | Out-Null
    Remove-Item -LiteralPath $ImagesPendingFile -Force -ErrorAction SilentlyContinue
}

# The daily sweep of what CI leaves in Docker, whatever docker's disk holds: when C: runs short, what goes is the reserve
# keeper's call (_devices/machine/README.md), not a threshold here. Until 2026-12-08 an hourly prune also ran once
# docker's disk held more than 120 GB, but that disk holds the runner sandboxes' volumes too (omen's: 397 GB), so it ran
# every hour and freed nothing, and below 50 GB free on C: an aggressive prune took every unused image.
function Invoke-Prune {
    if (-not (Test-EngineUp)) { Write-Log 'docker engine not responding; skipping prune' 'WARN'; return }
    $keepSandboxes = "label!=$IntenticKindLabel"
    Write-Log "pruning: routine (stopped containers > 24h, superseded release images, unused images > ${ImageMaxAgeHours}h, build cache capped at ${BuildCacheGB}GB, unused volumes)"
    Invoke-Docker @('container', 'prune', '-f', '--filter', 'until=24h', '--filter', $keepSandboxes) | Out-Null
    # `image prune -a --filter until=` reads an image's BUILD time, not when it was pulled, so an image a running job
    # pulled a second ago (postgres, ghcr.io/intentic/sandbox:stable) is already past it and goes before that job creates
    # its container: "No such image" in e2e-platform and compat-stable on radarsu-omen17, hour after hour on 2026-12-03/04
    # (runs 47229451688, 47349896076, 47367879509). So while a job runs, images are left for the first guard pass that
    # finds none (the images-pending file); omen's fleet is busy most of the day, and a daily pass that met a job would
    # otherwise leave them a whole day more.
    if (Test-RunnerBusy) {
        Write-Log 'pruning: a CI job is running, so images are left for the first guard pass with none (build cache and volumes go as usual)'
        Set-Content -LiteralPath $ImagesPendingFile -Value (Get-Date -Format o) -Force
    }
    else { Invoke-ImagePrune }
    Invoke-BuilderPrune ($BuildCacheGB * 1GB)
    Remove-UnusedVolumes
}

function Clear-WindowsTemp {
    $cut = (Get-Date).AddDays(-7)
    foreach ($p in @($env:TEMP, 'C:\Windows\Temp', 'C:\Windows\SoftwareDistribution\Download')) {
        if (-not (Test-Path -LiteralPath $p)) { continue }
        Get-ChildItem -LiteralPath $p -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTime -lt $cut } |
            ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    }
    Write-Log 'cleared Windows temp older than 7 days'
}

# WSL makes its VM's swap disk afresh at every boot, as %TEMP%\<guid>\swap.vhdx (up to .wslconfig's swap=, 16 GB on
# omen), and deletes it at a clean shutdown. A VM that crashed or was killed leaves its file behind: omen held two, 11.5
# GB, on 2026-11-12, and the daily temp sweep reaches them only after a week. One nobody has open is a dead VM's.
function Remove-LeakedWslSwap {
    $cut = (Get-Date).AddHours(-1)
    foreach ($file in @(Get-ChildItem -Path (Join-Path $env:TEMP '*\swap.vhdx') -File -Force -ErrorAction SilentlyContinue)) {
        if ($file.LastWriteTime -gt $cut) { continue }
        try { $handle = [IO.File]::Open($file.FullName, 'Open', 'ReadWrite', 'None'); $handle.Close() }
        catch { continue }
        $gb = [math]::Round($file.Length / 1GB, 1)
        Remove-Item -LiteralPath $file.DirectoryName -Recurse -Force -ErrorAction SilentlyContinue
        if (Test-Path -LiteralPath $file.FullName) { Write-Log "swap: could not remove $($file.FullName)" 'WARN' }
        else { Write-Log "swap: removed a stopped WSL VM's swap disk, $($file.FullName) (${gb}GB)" }
    }
}

# ---- compaction -------------------------------------------------------------------------------

# Why a compaction is wanted, one line per disk; nothing when none is. A sparse disk never
# needs one: trim already gave its space back.
function Get-CompactReasons {
    param($Disks, [string[]]$Requests, [string]$ReserveRequest)
    $reasons = @()
    foreach ($d in $Disks) {
        if ($d.Sparse) {
            # A sparse disk's trim hands back only whole VHDX blocks, so a fragmented one can keep tens of GB on C: that
            # it does not use (omen's archlinux: 56 GB on 2026-12-06). A compaction cannot get them: diskpart refuses a
            # sparse VHDX ("must not be sparse"), and clearing the flag first would write out every hole, over a hundred
            # GB on a drive that is short already. Asking for one anyway shut WSL and Docker down every hour C: sat under
            # 80 GB free, failing every CI job and runner session on the box, and freed nothing (2026-12-05/06).
            # So it is only said; what returns the space is emptying the disk's caches, or rebuilding the distro.
            if ($null -ne $d.SlackGB -and $d.SlackGB -ge $CompactSlackGB) {
                Write-Log ("{0} is sparse but takes {1}GB more on C: than it uses after a trim (fragmented blocks); no compaction can return it" -f $d.Name, $d.SlackGB) 'WARN'
            }
            continue
        }
        if ($null -ne $d.SlackGB -and $d.SlackGB -ge $CompactSlackGB) { $reasons += ("{0} holds {1}GB of freed space" -f $d.Name, $d.SlackGB) }
        elseif ($ReserveRequest) { $reasons += ("the host's reserve keeper asked and {0} is not sparse ({1})" -f $d.Name, $ReserveRequest) }
        elseif ($Requests.Count -gt 0 -and $d.Kind -eq 'distro') { $reasons += ("the CI fleet janitor asked ({0})" -f ($Requests -join ' | ')) }
        elseif (-not $NoSparse -and -not (Test-SparseRecentlyFailed $d) -and $null -ne $d.SlackGB -and $d.SlackGB -ge 10) { $reasons += ("{0} is not sparse yet ({1}GB to reclaim)" -f $d.Name, $d.SlackGB) }
    }
    return $reasons
}

function Test-QuietHour {
    $parts = $QuietHours -split '-'
    $start = [int]$parts[0]; $end = [int]$parts[1]; $h = (Get-Date).Hour
    if ($start -le $end) { return ($h -ge $start -and $h -lt $end) }
    return ($h -ge $start -or $h -lt $end)
}

function Get-HoursSinceCompact {
    if (-not (Test-Path -LiteralPath $LastCompactFile)) { return [double]::MaxValue }
    ((Get-Date) - (Get-Item -LiteralPath $LastCompactFile).LastWriteTime).TotalHours
}

# Returns the reason a compaction may not run now, or nothing when it may. Nothing lifts the quiet hours or the busy
# runner: a compaction takes WSL and Docker down for every CI job and runner sandbox on the box. -ReserveAsked (the host's
# reserve keeper wants the space back) is only exempt from the backoff.
function Get-CompactBlocker {
    param([switch]$ReserveAsked)
    if ($NoCompact) { return 'suppressed by -NoCompact' }
    $since = Get-HoursSinceCompact
    if (-not $ReserveAsked -and $since -lt $CompactBackoffHours) { return ("the last one was {0:N1}h ago (backoff {1}h)" -f $since, $CompactBackoffHours) }
    if (-not (Test-QuietHour)) { return "outside quiet hours $QuietHours" }
    if (Test-RunnerBusy) { return 'a CI job is running' }
    return $null
}

# Returns freed blocks to Windows. Requires WSL fully shut down, hence disruptive.
function Invoke-Compact {
    param($Disks)
    $before = Get-FreeGB
    Write-Log "compact: starting (free ${before}GB)"
    Set-Content -LiteralPath $LastCompactFile -Value (Get-Date -Format o) -Force

    Invoke-Trim $Disks

    Write-Log 'compact: stopping Docker Desktop and shutting down WSL'
    Get-Process -Name 'Docker Desktop', 'com.docker.backend', 'com.docker.build', 'com.docker.dev-envs', 'docker', 'dockerd', 'docker-agent' -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 8
    & wsl.exe --shutdown
    Start-Sleep -Seconds 15

    foreach ($d in $Disks) {
        $sizeBefore = Get-AllocatedGB $d.Path
        # Never a sparse disk: diskpart refuses one (Get-CompactReasons).
        if (-not $d.Sparse) {
            $tmp = Join-Path $env:TEMP ("dp_{0}.txt" -f [guid]::NewGuid().ToString('N'))
            @(
                "select vdisk file=`"$($d.Path)`""
                'attach vdisk readonly'
                'compact vdisk'
                'detach vdisk'
                'exit'
            ) | Set-Content -LiteralPath $tmp -Encoding Ascii
            $dp = (& diskpart.exe /s $tmp 2>&1 | Out-String)
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            if ($dp -match 'DiskPart has encountered an error|Access is denied|in use') {
                Write-Log ("compact: {0} FAILED - {1}" -f $d.Name, (($dp -split "`r?`n" | Where-Object { $_ -match 'error|denied|in use' } | Select-Object -First 1))) 'WARN'
            }
            else {
                Write-Log ("compact: {0}  {1}GB -> {2}GB" -f $d.Name, $sizeBefore, (Get-AllocatedGB $d.Path))
            }
        }
        if (-not $NoSparse -and -not (Test-Sparse $d.Path)) { Set-DiskSparse $d }
    }

    if (Test-Path -LiteralPath $DockerExe) {
        Write-Log 'compact: restarting Docker Desktop'
        Start-Process -FilePath $DockerExe
        Restore-DockerIntegration
    }
    Write-Log ("compact: done (free {0}GB -> {1}GB)" -f $before, (Get-FreeGB))
}

# The engine answering on Windows is not enough: the CI runners reach it through the
# integration socket inside their distro, which a restart can leave missing for hours.
function Restore-DockerIntegration {
    $deadline = (Get-Date).AddMinutes(5)
    while (-not (Test-EngineUp) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 10 }
    if (-not (Test-EngineUp)) { Write-Log 'compact: docker engine not up 5 min after restart' 'WARN'; return }

    # Boot the integrated distros now, with the engine already up, so the integration
    # is applied to a distro that is running rather than one still starting.
    foreach ($d in (Get-IntegratedDistros)) { & wsl.exe -d $d -u root -e /bin/true 2>&1 | Out-Null }

    $broken = @(Wait-DockerInDistros -TimeoutSec 240)
    if ($broken.Count -eq 0) { Write-Log 'compact: docker answers inside every integrated distro'; return }

    Write-Log ("compact: no docker inside {0} - restarting Docker Desktop to re-apply the WSL integration" -f ($broken -join ', ')) 'WARN'
    $cli = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe'
    if (Test-Path -LiteralPath $cli) { & $cli desktop restart 2>&1 | Out-Null }
    $broken = @(Wait-DockerInDistros -TimeoutSec 240)
    if ($broken.Count -eq 0) { Write-Log 'compact: docker answers inside every integrated distro after the restart' }
    else { Write-Log ("compact: STILL no docker inside {0}; the CI fleet watchdog will keep trying" -f ($broken -join ', ')) 'WARN' }
}

# ---- compaction requests ----------------------------------------------------------------------

# The CI fleet janitor (intentic-ci-fleet.service's, or the fleet-janitor.sh a distro not yet moved to it still runs)
# leaves -JanitorFlag in its distro after a pass that freed a lot. Only RUNNING
# distros are asked, so the hourly guard never boots one. Returns "<distro>: <flag text>" lines.
function Get-CompactRequests {
    $found = @()
    foreach ($d in (Get-WslDistros -Running)) {
        if ($d -like 'docker-desktop*') { continue }
        $text = (& wsl.exe -d $d -u root -e cat $JanitorFlag 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -eq 0 -and $text) { $found += ("{0}: {1}" -f $d, (($text -split "`r?`n") -join '; ')) }
    }
    return $found
}

function Clear-CompactRequests {
    foreach ($d in (Get-WslDistros -Running)) {
        if ($d -like 'docker-desktop*') { continue }
        & wsl.exe -d $d -u root -e rm -f $JanitorFlag 2>$null | Out-Null
    }
}

# The host's reserve keeper (the machine agent) leaves -ReserveFlag when C: stays under the reserve after it relieved
# and trimmed Docker, and only a compaction can return the rest. It never compacts itself: a compaction stops Docker
# Desktop and WSL, which needs this task's elevation and its guards. Returns the request's text, or nothing.
function Get-ReserveRequest {
    if (-not $ReserveFlag -or -not (Test-Path -LiteralPath $ReserveFlag)) { return $null }
    $text = ((Get-Content -LiteralPath $ReserveFlag -ErrorAction SilentlyContinue) -join '; ').Trim()
    if (-not $text) { $text = 'no reason given' }
    return $text
}

# One line either way: what became of the request, and whether the flag is gone.
function Clear-ReserveRequest {
    param([string]$Said)
    Remove-Item -LiteralPath $ReserveFlag -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $ReserveFlag) { Write-Log "$Said; could NOT remove $ReserveFlag" 'WARN' }
    else { Write-Log "$Said; removed $ReserveFlag" }
}

# ---- self-update ------------------------------------------------------------------------------

# main's copy replaces this one when it differs, parses and can still update itself (one without this function would
# strand the host on it), keeping this one beside it as .bak-<date>, and the run starts over as main's. A run that
# cannot fetch it runs as installed. Elevated, so it can write the admin-only folder.
function Update-Self {
    if (-not $SelfUpdateUrl -or $env:WSL_MAINTENANCE_SELF_UPDATED) { return $false }
    $self = $PSCommandPath
    $candidate = "$self.new"
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $SelfUpdateUrl -OutFile $candidate -UseBasicParsing -TimeoutSec 60
    }
    catch { Write-Log "self-update: cannot fetch ${SelfUpdateUrl}: $($_.Exception.Message)" 'WARN'; return $false }
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($candidate, [ref]$null, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) {
        Write-Log "self-update: main's copy does not parse ($($parseErrors[0].Message)); keeping this one" 'WARN'
        Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
        return $false
    }
    $same = (Get-FileHash -LiteralPath $candidate).Hash -eq (Get-FileHash -LiteralPath $self).Hash
    if ($same -or -not (Select-String -LiteralPath $candidate -Pattern '^function Update-Self' -Quiet)) {
        if (-not $same) { Write-Log "self-update: main's copy cannot update itself; keeping this one" }
        Remove-Item -LiteralPath $candidate -Force -ErrorAction SilentlyContinue
        return $false
    }
    Copy-Item -LiteralPath $self "$self.bak-$(Get-Date -Format yyyyMMdd)" -Force
    Move-Item -LiteralPath $candidate $self -Force
    Write-Log "self-update: installed main's copy from $SelfUpdateUrl"
    return $true
}

if (Update-Self) {
    $env:WSL_MAINTENANCE_SELF_UPDATED = '1'
    & $PSCommandPath @PSBoundParameters
    exit 0
}

# ---- main -------------------------------------------------------------------------------------

# One instance at a time; a stale lock older than 3h is assumed dead. The CI fleet task reads
# the pid in it and skips its passes while it is held (setup-wsl-fleet.ps1 -MaintenanceLock).
if (Test-Path -LiteralPath $LockFile) {
    if ((Get-Item $LockFile).LastWriteTime -gt (Get-Date).AddHours(-3)) {
        Write-Log 'another run is in progress; exiting' 'WARN'
        exit 0
    }
    Remove-Item -LiteralPath $LockFile -Force -ErrorAction SilentlyContinue
}
Set-Content -LiteralPath $LockFile -Value $PID -Force

try {
    $free = Get-FreeGB
    $asked = $Mode
    if ($Mode -eq 'panic') { $Mode = 'routine' }
    Write-Log "=== mode=$Mode free=${free}GB ==="
    # Said here, after the self-update, so a run that re-ran as main's copy says it once.
    if ($asked -eq 'panic') { Write-Log '-Mode panic is retired (2026-12-08) and runs as routine: C:''s free space is the machine agent''s reserve keeper''s now' 'WARN' }
    $bound = $PSBoundParameters
    $retired = @('PanicFreeGB', 'CompactFreeGB', 'DockerBudgetGB', 'JanitorUnit', 'FleetUnit', 'FleetBinary') | Where-Object { $bound.ContainsKey($_) }
    if ($retired) { Write-Log ("retired parameter(s) ignored: -{0} (2026-12-08; C:'s free space is the machine agent's reserve keeper's now). Drop them from the scheduled task." -f ($retired -join ', -')) 'WARN' }

    if ($Mode -eq 'routine') {
        Invoke-Prune
        Clear-WindowsTemp
    }
    elseif ((Test-Path -LiteralPath $ImagesPendingFile) -and (Test-EngineUp) -and -not (Test-RunnerBusy)) {
        Write-Log 'pruning: the images the daily pass left while a CI job ran'
        Invoke-ImagePrune
    }
    Remove-LeakedWslSwap
    if ($Mode -eq 'guard' -and (Test-EngineUp)) { Remove-UnusedVolumes -AnonymousOnly }

    $disks = @(Get-Disks)
    Invoke-Trim $disks
    $disks = @(Get-Disks)
    # Every pass, the guard too: an hourly line per disk is what tells which one a swing of C: came from.
    foreach ($d in $disks) { Write-Log ('disk ' + (Format-Disk $d)) }

    # A request only matters for a disk that is not sparse: on a sparse one the trim above was it.
    $requests = @(Get-CompactRequests)
    if ($requests.Count -gt 0 -and -not ($disks | Where-Object { $_.Kind -eq 'distro' -and -not $_.Sparse })) {
        Write-Log ("the CI fleet janitor asked for a compaction ({0}); the distro disks are sparse, so the trim returned it" -f ($requests -join ' | '))
        Clear-CompactRequests
        $requests = @()
    }
    $reserveAsk = Get-ReserveRequest
    if ($reserveAsk -and -not ($disks | Where-Object { -not $_.Sparse })) {
        Clear-ReserveRequest ("the host's reserve keeper asked for a compaction ({0}); every disk is sparse, so the trim returned it" -f $reserveAsk)
        $reserveAsk = $null
    }

    $reasons = @(Get-CompactReasons -Disks $disks -Requests $requests -ReserveRequest $reserveAsk)
    if ($reasons.Count -eq 0) {
        if ($Mode -ne 'guard') { Write-Log 'no disk needs a compaction' }
    }
    else {
        $blocker = Get-CompactBlocker -ReserveAsked:([bool]$reserveAsk)
        if ($blocker) {
            Write-Log ("compaction wanted ({0}), not now: {1}" -f ($reasons -join '; '), $blocker)
        }
        else {
            Write-Log ("compaction: {0}" -f ($reasons -join '; '))
            Invoke-Compact -Disks $disks
            # Restore-DockerIntegration booted the integrated distros again, so the flag is reachable.
            if ($requests.Count -gt 0) { Clear-CompactRequests }
            if ($reserveAsk) { Clear-ReserveRequest ("compaction: done for the host's reserve keeper ({0})" -f $reserveAsk) }
            foreach ($d in @(Get-Disks)) { Write-Log ('disk ' + (Format-Disk $d)) }
        }
    }

    Write-Log ("=== done free={0}GB ===" -f (Get-FreeGB))
}
finally {
    Remove-Item -LiteralPath $LockFile -Force -ErrorAction SilentlyContinue
}
