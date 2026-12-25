# Makes the rescue stick on Windows: copies what `metal.py stick` wrote onto a USB stick and adds this PC's own Wi-Fi.
#
#   stick.ps1 -From <folder>                      lists the USB sticks and changes nothing
#   stick.ps1 -From <folder> -Erase <disk number>  ERASES that stick and makes it the rescue
#
# As administrator: Windows shows a saved Wi-Fi password to no one else. The password goes onto the stick and nowhere else.
param([Parameter(Mandatory)][string]$From, [int]$Erase = -1)
$ErrorActionPreference = 'Stop'
$sticks = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' -and -not $_.IsBoot -and -not $_.IsSystem })
if ($Erase -lt 0) {
    if (-not $sticks) { 'There is no USB stick in this PC.'; exit 1 }
    foreach ($d in $sticks) {
        $holds = @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue | Get-Volume -ErrorAction SilentlyContinue |
            ForEach-Object { "$($_.DriveLetter): '$($_.FileSystemLabel)' $([math]::Round(($_.Size - $_.SizeRemaining) / 1GB, 1)) GB used" }) -join ', '
        "disk $($d.Number): $($d.FriendlyName), $([math]::Round($d.Size / 1GB)) GB, holds $(if ($holds) { $holds } else { 'nothing Windows can read' })"
    }
    exit 0
}
$stick = $sticks | Where-Object Number -eq $Erase
if (-not $stick) { throw "disk $Erase is not a USB stick" }
# A drive of terabytes in a USB case is somebody's backup.
if ($stick.Size -lt 7GB -or $stick.Size -gt 300GB) { throw "disk $Erase has $([math]::Round($stick.Size / 1GB)) GB; the rescue goes on a stick of 8 to 256 GB" }
if (-not (Test-Path "$From\EFI\BOOT\BOOTX64.EFI") -or -not (Test-Path "$From\metal\host_key")) { throw "$From is not what metal.py stick wrote" }

# Windows makes FAT32 no larger than this, and the rescue lays the stick out anew anyway.
$mb = [math]::Min([math]::Floor($stick.Size / 1MB) - 16, 30000)
$letter = [char](([int][char]'S')..([int][char]'Z') | Where-Object { -not (Test-Path "$([char]$_):\") } | Select-Object -First 1)
$plan = "select disk $Erase", 'clean', 'convert mbr', "create partition primary size=$mb", 'active', 'format fs=fat32 quick label=RESCUE', "assign letter=$letter"
$said = $plan | diskpart
if ($LASTEXITCODE -ne 0 -or -not (Test-Path "${letter}:\")) { throw "diskpart: $($said -join ' ')" }
Copy-Item "$From\*" "${letter}:\" -Recurse

# The network this PC is on now, with the password Windows keeps for it.
$xml = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid())
New-Item -ItemType Directory $xml | Out-Null
try {
    $on = Get-NetConnectionProfile | Where-Object { (Get-NetAdapter -InterfaceIndex $_.InterfaceIndex).PhysicalMediaType -match '802.11' } | Select-Object -First 1
    if ($on) {
        netsh wlan export profile key=clear folder="$xml" | Out-Null
        foreach ($f in Get-ChildItem $xml -Filter *.xml) {
            $p = ([xml](Get-Content $f.FullName -Raw)).WLANProfile
            # Windows numbers a network it met twice, "Home 2"; the profile inside has the name as it is on the air.
            if ($on.Name -ne $p.name -and $on.Name -notlike "$($p.SSIDConfig.SSID.name) *" -and $on.Name -ne $p.SSIDConfig.SSID.name) { continue }
            [IO.File]::WriteAllText("${letter}:\metal\wifi", "$($p.SSIDConfig.SSID.name)`n$($p.MSM.security.sharedKey.keyMaterial)`n")
            "Wi-Fi: $($p.SSIDConfig.SSID.name)"
            break
        }
    }
} finally { Remove-Item $xml -Recurse -Force }
if (-not (Test-Path "${letter}:\metal\wifi")) { 'No Wi-Fi was added: the PC has to be on a cable.' }

$bad = @(Get-ChildItem $From -Recurse -File | Where-Object {
    (Get-FileHash $_.FullName).Hash -ne (Get-FileHash ("${letter}:\" + $_.FullName.Substring((Resolve-Path $From).Path.Length + 1))).Hash })
if ($bad) { throw "the stick does not hold what was written to it: $($bad.Name -join ', '). Use another one." }
Write-VolumeCache $letter
"The stick is ready: $($stick.FriendlyName), ${letter}:"
