#Requires -Version 7
<#
.SYNOPSIS
  The Windows PC nobody has used yet: a Hyper-V VM on the computer this runs on. See docs/ops/onboarding-vm.md.
.DESCRIPTION
  build    makes the VM from the Windows evaluation ISO, up to the sign-in nobody has done yet
  clean    shuts the VM down and keeps it as the state `fresh` goes back to
  fresh    throws away whatever was done in the VM, starts it and prints its address
  start    starts it as it was left
  stop     turns it off, as it is
  status   one line of JSON
  remove   deletes the VM and its disks; the ISO stays
  expire   turns the VM off after -Minutes, unless it is off or started anew by then
  pause-ci, resume-ci   this computer's CI workers, which need the memory the VM does; they come back after -Minutes by themselves
  It needs a token that may administer Hyper-V, and build also one that may mount disks.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)][ValidateSet('build', 'clean', 'fresh', 'start', 'stop', 'status', 'remove', 'expire', 'pause-ci', 'resume-ci')][string]$Action,
    [string]$Root = (Join-Path $env:USERPROFILE 'intentic-onboarding'),
    [string]$Name = 'intentic-onboarding',
    # ic refuses a PC under 7 GiB, and WSL2 gives its distros half of what there is.
    [int]$MemoryGB = 10,
    [int]$Processors = 6,
    [int]$DiskGB = 100,
    [int]$Minutes = 240,
    [string]$Distro = 'archlinux'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSStyle.OutputRendering = 'PlainText'
# One line of what went wrong, for whoever reads this from the sandbox.
trap { "onboarding-vm: $_"; exit 1 }
$Clean = 'clean'
$Iso = Join-Path $Root 'iso\windows-11-enterprise-eval-26h2-en-us.iso'
$DiskDir = Join-Path $Root 'disk'
$Disk = Join-Path $DiskDir 'windows.vhdx'
# What stays free for Windows beside the VM. With 1 this computer stopped answering for two minutes while the VM started.
$SpareGB = 3

function Say([string]$Text) { Write-Output "onboarding-vm: $Text" }
function Find-TestVM { Get-VM -Name $Name -ErrorAction SilentlyContinue }
function Get-TestVM {
    $vm = Find-TestVM
    if (-not $vm) { throw "there is no VM called $Name here: build it first" }
    $vm
}
function Get-FreeGB { [math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 1) }

function Invoke-Distro([string[]]$Command) {
    foreach ($try in 1..4) {
        wsl.exe -d $Distro -u root --cd $PSScriptRoot -- @Command
        # -1 is WSL's own: on a busy computer it gives up on starting a command after 30 seconds.
        if ($LASTEXITCODE -ne -1) { break }
        Start-Sleep -Seconds 5
    }
    if ($LASTEXITCODE -ne 0) { throw "$Distro ended with $LASTEXITCODE" }
}

# WSL keeps the files it has read in memory for as long as nobody else in WSL wants it, and Windows cannot ask for it.
function Clear-DistroCache { Invoke-Distro 'sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches; echo 1 > /proc/sys/vm/compact_memory' }

function Get-Address($Vm) {
    $Vm.NetworkAdapters.IPAddresses | Where-Object { $_ -match '^\d+(\.\d+){3}$' -and $_ -notlike '169.254.*' } | Select-Object -First 1
}

# WSL's installer asks GitHub which version is newest, as nobody in particular, and GitHub answers an address 60 such
# questions an hour. The VM shares this computer's address with everything else that runs here.
function Get-QuotaWarning {
    try { $core = (Invoke-RestMethod 'https://api.github.com/rate_limit' -TimeoutSec 10).resources.core } catch { return }
    if ($core.remaining -ge 5) { return }
    $until = [DateTimeOffset]::FromUnixTimeSeconds($core.reset).ToLocalTime().ToString('HH:mm')
    Say "installing WSL fails with 403 until $until here: this address has used up what GitHub answers without an account"
}

function Start-TestVM {
    $vm = Get-TestVM
    if ($vm.State -ne 'Running') {
        $free = Get-FreeGB
        $need = $vm.MemoryStartup / 1GB + $SpareGB
        if ($free -lt $need) {
            Clear-DistroCache
            # WSL hands memory back slowly, a few GB a minute.
            $deadline = (Get-Date).AddMinutes(4)
            while ($free -lt $need -and (Get-Date) -lt $deadline) {
                Start-Sleep -Seconds 3
                $free = Get-FreeGB
            }
        }
        if ($free -lt $need) { throw "the VM needs $need GB of free memory here and there is $free GB" }
        Start-VM -VM $vm
        Set-Content (Join-Path $Root 'session') ([guid]::NewGuid())
    }
    # An address alone is not enough: Windows answers on it a while before it lets anybody sign in.
    $deadline = (Get-Date).AddMinutes(15)
    while ($true) {
        $address = Get-Address (Get-TestVM)
        if ($address) {
            $probe = [Net.Sockets.TcpClient]::new()
            try { if ($probe.ConnectAsync($address, 3389).Wait(2000) -and $probe.Connected) { break } } catch { } finally { $probe.Dispose() }
        }
        if ((Get-Date) -gt $deadline) { throw "$Name has been starting for 15 minutes and does not answer (address: $address)" }
        Start-Sleep -Seconds 2
    }
    Say "address $address"
    Get-QuotaWarning
}

# Everything Windows would ask before its first sign-in, answered. Remote Desktop is on because that is how the screen
# is seen; nothing else differs from a PC just out of its box.
function Get-Unattend {
    $answers = Get-Content -Raw (Join-Path $PSScriptRoot 'unattend.xml')
    [xml]$answers | Out-Null
    $answers
}

function Build-Disk {
    if (-not (Test-Path $Iso)) { throw "no Windows ISO at $Iso (docs/ops/onboarding-vm.md says where it comes from)" }
    New-Item -ItemType Directory -Force $DiskDir | Out-Null
    $answers = Get-Unattend
    $mounted = $false
    $done = $false
    try {
        $image = Mount-DiskImage -ImagePath $Iso -PassThru
        $source = "$(($image | Get-Volume).DriveLetter):"
        $wim = Join-Path $source 'sources\install.wim'
        $edition = Get-WindowsImage -ImagePath $wim | Select-Object -First 1
        Say "$($edition.ImageName), image $($edition.ImageIndex)"

        New-VHD -Path $Disk -SizeBytes ($DiskGB * 1GB) -Dynamic | Out-Null
        $number = (Mount-VHD -Path $Disk -Passthru).DiskNumber
        $mounted = $true
        Initialize-Disk -Number $number -PartitionStyle GPT
        # Formatted as an ordinary partition first: Windows does not format one that is marked as the boot partition.
        $boot = New-Partition -DiskNumber $number -Size 260MB -AssignDriveLetter
        Format-Volume -Partition $boot -FileSystem FAT32 -NewFileSystemLabel 'System' | Out-Null
        $main = New-Partition -DiskNumber $number -UseMaximumSize -AssignDriveLetter
        Format-Volume -Partition $main -FileSystem NTFS -NewFileSystemLabel 'Windows' | Out-Null
        $bootDrive = "$((Get-Partition -DiskNumber $number -PartitionNumber $boot.PartitionNumber).DriveLetter):"
        $mainDrive = "$((Get-Partition -DiskNumber $number -PartitionNumber $main.PartitionNumber).DriveLetter):"

        Say "copying Windows to $mainDrive"
        Expand-WindowsImage -ImagePath $wim -Index $edition.ImageIndex -ApplyPath "$mainDrive\" | Out-Null
        & "$env:SystemRoot\System32\bcdboot.exe" "$mainDrive\Windows" /s $bootDrive /f UEFI | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "bcdboot ended with $LASTEXITCODE" }
        Set-Partition -DiskNumber $number -PartitionNumber $boot.PartitionNumber -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'
        New-Item -ItemType Directory -Force "$mainDrive\Windows\Panther" | Out-Null
        [IO.File]::WriteAllText("$mainDrive\Windows\Panther\unattend.xml", $answers)
        $done = $true
    } finally {
        if ($mounted) { Dismount-VHD -Path $Disk }
        Dismount-DiskImage -ImagePath $Iso | Out-Null
        # A disk cut off half-way would pass for a finished one at the next build.
        if (-not $done -and (Test-Path $Disk)) { Remove-Item $Disk }
    }
}

function Build-VM {
    if (Find-TestVM) { throw "$Name exists already: remove it first" }
    if (Test-Path $Disk) { Say 'using the disk already made' } else { Build-Disk }
    New-VM -Name $Name -Generation 2 -MemoryStartupBytes ($MemoryGB * 1GB) -VHDPath $Disk -SwitchName 'Default Switch' -Path $Root | Out-Null
    try {
        Set-VM -Name $Name -StaticMemory -ProcessorCount $Processors -AutomaticCheckpointsEnabled $false -CheckpointType Standard `
            -AutomaticStartAction Nothing -AutomaticStopAction TurnOff -Notes 'Tests what a new user of Intentic sees. Thrown away and put back by _tools/scripts/desktop/onboarding-vm.'
        # WSL2 in the VM is a VM in a VM.
        Set-VMProcessor -VMName $Name -ExposeVirtualizationExtensions $true
        # Windows 11 expects a security chip.
        Set-VMKeyProtector -VMName $Name -NewLocalKeyProtector
        Enable-VMTPM -VMName $Name
    } catch {
        Remove-VM -Name $Name -Force
        throw
    }
    Say 'built'
}

switch ($Action) {
    'build' { Build-VM }
    'clean' {
        $vm = Get-TestVM
        if (Get-VMCheckpoint -VM $vm -Name $Clean -ErrorAction SilentlyContinue) { throw 'there is a clean state already' }
        # Off, not paused: WSL2 cannot be carried through a paused VM, and a start from off sets the clock.
        if ($vm.State -ne 'Off') { Stop-VM -VM $vm -Force }
        Checkpoint-VM -VM $vm -SnapshotName $Clean
        Say 'kept as the clean state'
    }
    'fresh' {
        $vm = Get-TestVM
        $snapshot = Get-VMCheckpoint -VM $vm -Name $Clean -ErrorAction SilentlyContinue
        if (-not $snapshot) { throw 'there is no clean state to go back to' }
        if ($vm.State -ne 'Off') { Stop-VM -VM $vm -TurnOff -Force }
        Restore-VMCheckpoint -VMCheckpoint $snapshot -Confirm:$false
        Start-TestVM
    }
    'start' { Start-TestVM }
    'stop' {
        $vm = Find-TestVM
        if ($vm -and $vm.State -ne 'Off') { Stop-VM -VM $vm -TurnOff -Force }
        Say 'off'
    }
    'pause-ci' {
        Invoke-Distro 'bash', 'wsl-workers.sh', 'pause', "$Minutes", '0'
    }
    'resume-ci' { Invoke-Distro 'bash', 'wsl-workers.sh', 'resume' }
    'expire' {
        $deadline = (Get-Date).AddMinutes($Minutes)
        # Its own restarts reset the uptime, so a session is told by the file `fresh` and `start` write.
        $session = Get-Content (Join-Path $Root 'session') -ErrorAction SilentlyContinue
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Seconds 30
            $vm = Find-TestVM
            if (-not $vm -or $vm.State -eq 'Off' -or (Get-Content (Join-Path $Root 'session') -ErrorAction SilentlyContinue) -ne $session) { return }
        }
        Stop-VM -Name $Name -TurnOff -Force
        Say "off after $Minutes minutes"
    }
    'status' {
        $vm = Find-TestVM
        [ordered]@{
            built     = [bool]$vm
            state     = $vm ? "$($vm.State)" : $null
            clean     = $vm ? [bool](Get-VMCheckpoint -VM $vm -Name $Clean -ErrorAction SilentlyContinue) : $false
            address   = $vm ? (Get-Address $vm) : $null
            needGB    = $vm ? $vm.MemoryStartup / 1GB + $SpareGB : $MemoryGB + $SpareGB
            freeGB    = Get-FreeGB
            # The light runners go on through a pause: they only push small fixes.
            ciJobs    = [int](Invoke-Distro 'sh', '-c', 'pgrep -a -x Runner.Worker | grep -vc -- -light- || true' | Select-Object -Last 1)
            diskGB    = [math]::Round(((Get-ChildItem $Root -Recurse -File -Include *.vhdx, *.avhdx -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum ?? 0) / 1GB, 1)
        } | ConvertTo-Json -Compress
    }
    'remove' {
        $vm = Find-TestVM
        if ($vm) {
            if ($vm.State -ne 'Off') { Stop-VM -VM $vm -TurnOff -Force }
            # The snapshots fold into the disk before the disk can go.
            Get-VMCheckpoint -VM $vm | Remove-VMCheckpoint
            while ((Get-TestVM).Status -match 'Merging') { Start-Sleep -Seconds 1 }
            Remove-VM -VM $vm -Force
        }
        if (Test-Path $DiskDir) { Remove-Item $DiskDir -Recurse }
        Say 'removed; the ISO stays'
    }
}
