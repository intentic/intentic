export const MTT_HARDWARE_ID = "root\\mttvdd";

/** Hardware ids from the adapters' INF files, in the lowercase form used by the reach check. */
export const VIRTUAL_DISPLAY_HARDWARE_IDS: readonly string[] = [
    MTT_HARDWARE_ID,
    "mttvdd",
    "root\\sudomaker\\sudovda",
    "root\\parsec\\vda",
    "usbmmidd",
    "root\\rustdeskidddriver",
    "rustdeskidddriver",
    "root\\iddsampledriver",
    "iddsampledriver",
    "root\\virtualdisplaydriver",
];

// https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/tag/26.12.3
// The AMD64 archive's SHA-256 matches GitHub's published digest. This UMDF package has no third-party
// kernel binary. Its catalog is signed by SignPath Foundation, issued by GlobalSign.
const DRIVER_URL = "https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/26.12.3/VirtualDisplayDriver-x64.Driver.Only.zip";
const DRIVER_SHA256 = "9238068c6288e05445381e7bfb111d71e1a554d44f5f9293d5156d181c83c066";
const DRIVER_VERSION = "26.12.3.103";
const CATALOG_SIGNER = "3CF8CF26D8BA266C3A483AB7D26D4A818E317D76";

/** Where the driver reads its settings, on every computer the fix set it up on. */
export const VIRTUAL_DISPLAY_SETTINGS_PATH = String.raw`C:\VirtualDisplayDriver\vdd_settings.xml`;

const settingsXml = (cursor: string): string => `<vdd_settings>
    <monitors><count>1</count></monitors>
    <gpu><friendlyname>default</friendlyname></gpu>
    <resolutions>
        <resolution><width>1920</width><height>1080</height><refresh_rate>60</refresh_rate></resolution>
    </resolutions>${cursor}
</vdd_settings>`;

// Without a hardware cursor Windows paints the pointer into the picture and tells a capture that it is hidden, so a
// viewer sees that one beside their own. The driver has no usable default for the rest: a size left out is read as -1,
// and pointers with transparency (every standard one) stay in the picture unless AlphaCursorSupport says otherwise.
const SETTINGS = settingsXml(`
    <cursor>
        <HardwareCursor>true</HardwareCursor>
        <CursorMaxX>128</CursorMaxX>
        <CursorMaxY>128</CursorMaxY>
        <AlphaCursorSupport>true</AlphaCursorSupport>
    </cursor>`);

/** What the fix wrote until 2026-12-24, with the pointer left in the picture. */
const EARLIER_SETTINGS = settingsXml("");

/** Which of the fix's own settings these are; undefined for somebody else's. */
export const virtualDisplaySettings = (text: string): "current" | "earlier" | undefined => {
    switch (text.trim()) {
        case SETTINGS:
            return "current";
        case EARLIER_SETTINGS:
            return "earlier";
        default:
            return undefined;
    }
};

// SetupAPI registers the root device, and NewDev binds it to the staged driver. SetDisplayConfig applies the same
// internal-only topology as DisplaySwitch /internal and reports any error directly.
const WINDOWS_API = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class IntenticVirtualDisplay {
    [StructLayout(LayoutKind.Sequential)]
    private struct DeviceInfo {
        public int Size;
        public Guid ClassGuid;
        public uint DevInst;
        public IntPtr Reserved;
    }

    [DllImport("setupapi.dll", SetLastError = true)]
    private static extern IntPtr SetupDiCreateDeviceInfoList(ref Guid classGuid, IntPtr parent);
    [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetupDiCreateDeviceInfo(IntPtr set, string name, ref Guid classGuid,
        string description, IntPtr parent, uint flags, ref DeviceInfo device);
    [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetupDiSetDeviceRegistryProperty(IntPtr set, ref DeviceInfo device,
        uint property, byte[] value, int size);
    [DllImport("setupapi.dll", SetLastError = true)]
    private static extern bool SetupDiCallClassInstaller(uint operation, IntPtr set, ref DeviceInfo device);
    [DllImport("setupapi.dll")]
    private static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
    [DllImport("newdev.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateDriverForPlugAndPlayDevices(IntPtr parent, string hardwareId,
        string infPath, uint flags, [MarshalAs(UnmanagedType.Bool)] out bool restartRequired);
    [DllImport("user32.dll")]
    private static extern int SetDisplayConfig(uint pathCount, IntPtr paths, uint modeCount, IntPtr modes, uint flags);

    public static void Register(string hardwareId) {
        const uint generateId = 1, hardwareIdsProperty = 1, registerDevice = 0x19;
        Guid display = new Guid("4d36e968-e325-11ce-bfc1-08002be10318");
        IntPtr set = SetupDiCreateDeviceInfoList(ref display, IntPtr.Zero);
        if (set == new IntPtr(-1)) throw new Win32Exception();
        try {
            DeviceInfo device = new DeviceInfo();
            device.Size = Marshal.SizeOf(typeof(DeviceInfo));
            if (!SetupDiCreateDeviceInfo(set, "Display", ref display, "Virtual Display Driver", IntPtr.Zero,
                generateId, ref device)) throw new Win32Exception();
            byte[] ids = Encoding.Unicode.GetBytes(hardwareId + "\0\0");
            if (!SetupDiSetDeviceRegistryProperty(set, ref device, hardwareIdsProperty, ids, ids.Length))
                throw new Win32Exception();
            if (!SetupDiCallClassInstaller(registerDevice, set, ref device)) throw new Win32Exception();
        } finally {
            SetupDiDestroyDeviceInfoList(set);
        }
    }

    public static bool Install(string hardwareId, string infPath) {
        const uint nonInteractive = 4;
        bool restartRequired;
        if (!UpdateDriverForPlugAndPlayDevices(IntPtr.Zero, hardwareId, infPath, nonInteractive, out restartRequired))
            throw new Win32Exception();
        return restartRequired;
    }

    public static void UseInternalPanel() {
        const uint apply = 0x80, internalTopology = 1;
        int result = SetDisplayConfig(0, IntPtr.Zero, 0, IntPtr.Zero, apply | internalTopology);
        if (result != 0) throw new Win32Exception(result);
    }
}
`;

// What both scripts below know of the installed display.
const DISPLAY_FUNCTIONS = String.raw`
$hardwareId = '${MTT_HARDWARE_ID}'
$pnputil = Join-Path $env:SystemRoot 'System32\pnputil.exe'
$settings = '${VIRTUAL_DISPLAY_SETTINGS_PATH}'
$xml = @'
${SETTINGS}
'@
$earlierXml = @'
${EARLIER_SETTINGS}
'@

function Find-IntenticVdd {
    Get-PnpDevice -Class Display -PresentOnly -ErrorAction SilentlyContinue | Where-Object {
        $ids = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName DEVPKEY_Device_HardwareIds -ErrorAction SilentlyContinue).Data
        $ids -contains $hardwareId
    } | Select-Object -First 1
}

# The release's default EDID reports manufacturer MTT, product 1337.
function Wait-IntenticMonitor {
    for ($i = 0; $i -lt 40; $i++) {
        $monitor = Get-PnpDevice -Class Monitor -PresentOnly -ErrorAction SilentlyContinue |
            Where-Object InstanceId -like 'DISPLAY\MTT1337\*' | Select-Object -First 1
        if ($monitor -and (Find-IntenticVdd).Status -eq 'OK') { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}
`;

const INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$WarningPreference = 'SilentlyContinue'
${DISPLAY_FUNCTIONS}
$result = [ordered]@{ ok = $false; changed = $false; reason = '' }
$work = $null
$publisherStore = $null
$temporaryPublisher = $null
$mutex = [System.Threading.Mutex]::new($false, 'IntenticVirtualDisplayInstall')
$locked = $false

function Test-IntenticInternalPanel {
    # Internal, embedded DisplayPort, LVDS and embedded UDI output technologies.
    @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorConnectionParams -ErrorAction SilentlyContinue |
        Where-Object { $_.Active -and $_.VideoOutputTechnology -in @(2147483648, 11, 6, 13) }).Count -gt 0
}

try {
    try { $locked = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'A virtual display installation is already running.' }
    $existing = Find-IntenticVdd
    if ($existing.Status -eq 'OK') {
        $result.ok = $true
        $result.reason = 'Virtual Display Driver is already running.'
        return
    }
    # Upstream notes that ARM64 on Windows 11 may require test signing.
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'The virtual display fix supports x64 Windows.' }

    $internal = Test-IntenticInternalPanel
    $work = Join-Path ([System.IO.Path]::GetTempPath()) ('intentic-vdd-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work | Out-Null
    $archive = Join-Path $work 'driver.zip'
    Invoke-WebRequest -UseBasicParsing -Uri '${DRIVER_URL}' -OutFile $archive -TimeoutSec 60
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne '${DRIVER_SHA256}') {
        throw 'Virtual Display Driver download did not match its pinned SHA-256.'
    }
    $package = Join-Path $work 'package'
    Expand-Archive -LiteralPath $archive -DestinationPath $package
    $catalog = Get-AuthenticodeSignature -LiteralPath (Join-Path $package 'MttVDD.cat')
    if ($catalog.Status -ne 'Valid' -or $catalog.SignerCertificate.Thumbprint -ne '${CATALOG_SIGNER}') {
        throw ('Virtual Display Driver has an unexpected or invalid catalog signature: ' + $catalog.StatusMessage)
    }

    $folder = 'C:\VirtualDisplayDriver'
    $custom = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\MikeTheTech\VirtualDisplayDriver' -Name VDDPATH -ErrorAction SilentlyContinue
    if ($custom -and $custom -ne $folder) {
        throw 'Virtual Display Driver already has a custom settings location.'
    }
    if (Test-Path -LiteralPath $settings) {
        if (@($xml, $earlierXml) -cnotcontains (Get-Content -LiteralPath $settings -Raw).Trim()) {
            throw 'Virtual Display Driver already has custom settings.'
        }
    }
    if (-not ('IntenticVirtualDisplay' -as [type])) {
        Add-Type -TypeDefinition @'
${WINDOWS_API}
'@
    }

    # The catalog has passed chain validation and the archive was pinned. Windows PnP prompts for
    # a publisher of unknown trust, so recognize only this leaf during staging and binding.
    $publisherStore = [System.Security.Cryptography.X509Certificates.X509Store]::new('TrustedPublisher', 'LocalMachine')
    $publisherStore.Open('ReadWrite, OpenExistingOnly')
    if (-not ($publisherStore.Certificates | Where-Object Thumbprint -eq $catalog.SignerCertificate.Thumbprint)) {
        $publisherStore.Add($catalog.SignerCertificate)
        $temporaryPublisher = $catalog.SignerCertificate
    }
    $inf = Join-Path $package 'MttVDD.inf'
    $stage = & $pnputil /add-driver $inf 2>&1
    if ($LASTEXITCODE -ne 0) { throw ("Staging Virtual Display Driver failed ($LASTEXITCODE): " + ($stage -join ' ')) }
    $result.changed = $true

    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    [System.IO.File]::WriteAllText($settings, $xml)
    if (-not $existing) {
        [IntenticVirtualDisplay]::Register($hardwareId)
    }
    $restart = $false
    try {
        $restart = [IntenticVirtualDisplay]::Install($hardwareId, $inf)
    } catch {
        # Windows can bind the staged package while the node registers, before the explicit installation.
        $bound = Find-IntenticVdd
        if ($bound.Status -ne 'OK') { throw }
        $version = (Get-PnpDeviceProperty -InstanceId $bound.InstanceId -KeyName DEVPKEY_Device_DriverVersion).Data
        if ($version -ne '${DRIVER_VERSION}') { throw }
    }
    if ($temporaryPublisher) {
        $publisherStore.Remove($temporaryPublisher)
        $temporaryPublisher = $null
    }
    if ($restart) { throw 'Windows requires a restart before the virtual display works.' }

    # Wait for the actual monitor before saving internal-only, or Windows can extend the desktop when the virtual one
    # arrives later.
    $ready = Wait-IntenticMonitor
    try {
        if ($internal -and (Test-IntenticInternalPanel)) { [IntenticVirtualDisplay]::UseInternalPanel() }
    } catch {
        throw ('Could not restore the internal-only display configuration: ' + $_.Exception.Message)
    }
    if (-not $ready) { throw 'Windows installed the driver, but the virtual monitor did not appear.' }
    $result.ok = $true
    $result.reason = 'Virtual Display Driver is running with one 1920x1080 monitor.'
} catch {
    $result.reason = $_.Exception.Message
} finally {
    try {
        if ($temporaryPublisher) { $publisherStore.Remove($temporaryPublisher) }
    } catch {
        $result.ok = $false
        $result.reason += ' Could not remove the temporary SignPath publisher trust: ' + $_.Exception.Message
    }
    if ($publisherStore) { $publisherStore.Close() }
    if ($work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
    $result | ConvertTo-Json -Compress
}
`;

/** PowerShell for an administrator in the console session. Its one output line is the reach fix result. */
export const virtualDisplayInstallScript = (): string | undefined => INSTALL_SCRIPT;

/**
 * PowerShell for an administrator that gives an installed display the settings a new one gets, which throws why it could
 * not. The driver reads them only as it loads, so its device is restarted; Windows brings back the display arrangement.
 */
export const VIRTUAL_DISPLAY_POINTER_SCRIPT = String.raw`
${DISPLAY_FUNCTIONS}
$device = Find-IntenticVdd
if (-not $device) { throw 'The virtual display is no longer installed.' }
if ((Get-Content -LiteralPath $settings -Raw).Trim() -cne $earlierXml) { throw 'Virtual Display Driver already has custom settings.' }
[System.IO.File]::WriteAllText($settings, $xml)
$restart = & $pnputil /restart-device $device.InstanceId 2>&1
if ($LASTEXITCODE -eq 3010) { throw 'Restart Windows to finish. The virtual display picks up its new settings then.' }
if ($LASTEXITCODE -ne 0) { throw ("Restarting the virtual display failed ($LASTEXITCODE): " + ($restart -join ' ')) }
if (-not (Wait-IntenticMonitor)) { throw 'The virtual display did not come back after its restart. Restart Windows.' }
`;
