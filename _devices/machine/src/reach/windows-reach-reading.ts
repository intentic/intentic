import { z } from "zod";
import { VIRTUAL_DISPLAY_SETTINGS_PATH } from "./virtual-display.js";

export const CONSOLE_LOCK = { sub: "fea3413e-7e05-4911-9a71-700331f1c294", setting: "0e796bdb-100d-47d6-a2d5-f7d2daa51f51" };
export const VIDEO_IDLE = { sub: "7516b95f-f776-4464-8c53-06167f40cc99", setting: "3c0bc021-c8a8-4e07-a973-6b14cbcb2b7e" };

export const DESKTOP = "Control Panel\\Desktop";
export const DESKTOP_POLICY = "Software\\Policies\\Microsoft\\Windows\\Control Panel\\Desktop";
export const USER_WINLOGON = "Software\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon";
export const WINLOGON = `HKLM:\\${USER_WINLOGON}`;
export const HELLO = "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\PasswordLess\\Device";
export const SYSTEM_POLICY = "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System";

export const psLiteral = (text: string): string => `'${text.replaceAll("'", "''")}'`;

const registryString = z
    .union([z.string(), z.number().int().transform(String)])
    .nullable()
    .catch(null);

const desktop = z.object({
    delayLockInterval: z.coerce.number().int().nullable().catch(null),
    active: registryString,
    secure: registryString,
    timeout: registryString,
    executable: z.string().nullable().catch(null),
});

export const WindowsReachAnswerSchema = z.object({
    desktop: desktop.nullable().catch(null),
    desktopPolicy: desktop.nullable().catch(null),
    dynamicLock: z.boolean().nullable().catch(null),
    inactivitySeconds: z.number().int().nullable().catch(null),
    autoLogon: z.boolean().nullable().catch(null),
    hasDefaultUser: z.boolean().nullable().catch(null),
    hasPlaintextPassword: z.boolean().nullable().catch(null),
    helloVersion: z.number().int().nullable().catch(null),
    activeDisplays: z.number().int().nonnegative().nullable().catch(null),
    displayHardwareIds: z.array(z.string()).nullable().catch(null),
    virtualDisplaySettings: z.string().nullable().catch(null),
    userSid: z
        .string()
        .regex(/^S-1-\d+(?:-\d+)+$/)
        .nullable()
        .catch(null),
});
export type WindowsReachAnswer = z.infer<typeof WindowsReachAnswerSchema>;

const NATIVE_DISPLAY = `using System.Runtime.InteropServices;
public static class IntenticReachDisplay {
  [DllImport("user32.dll")] public static extern int GetDisplayConfigBufferSizes(uint flags, out uint paths, out uint modes);
}`;

// A missing registry key acts like an unset value. An unreadable key is represented separately.
export const WINDOWS_REACH_READ = String.raw`
function Reach-Key($Path) {
    try {
        $key = Get-Item -LiteralPath $Path
        return $key
    } catch [System.Management.Automation.ItemNotFoundException] {
        return @{}
    }
}
function Reach-Value($Key, $Name, $Default = $null) {
    if ($Key -is [System.Collections.IDictionary]) { return $Default }
    return $Key.GetValue($Name, $Default)
}
function Reach-Desktop($Path) {
    $key = Reach-Key $Path
    return @{
        delayLockInterval = Reach-Value $key DelayLockInterval
        active = Reach-Value $key ScreenSaveActive
        secure = Reach-Value $key ScreenSaverIsSecure
        timeout = Reach-Value $key ScreenSaveTimeOut
        executable = Reach-Value $key SCRNSAVE.EXE
    }
}
$reach = @{}
$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ([Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0) {
    $reach.userSid = $userSid
    try { $reach.desktop = Reach-Desktop ${psLiteral(`HKCU:\\${DESKTOP}`)} } catch { $reach.desktop = $null }
    try { $reach.desktopPolicy = Reach-Desktop ${psLiteral(`HKCU:\\${DESKTOP_POLICY}`)} } catch { $reach.desktopPolicy = $null }
    try { $reach.dynamicLock = (Reach-Value (Reach-Key ${psLiteral(`HKCU:\\${USER_WINLOGON}`)}) EnableGoodbye 0) -eq 1 } catch { $reach.dynamicLock = $null }
}
try {
    $winlogon = Reach-Key ${psLiteral(WINLOGON)}
    $reach.autoLogon = (Reach-Value $winlogon AutoAdminLogon '0') -eq '1'
    $reach.hasDefaultUser = -not [string]::IsNullOrWhiteSpace((Reach-Value $winlogon DefaultUserName ''))
    $reach.hasPlaintextPassword = ($winlogon -is [Microsoft.Win32.RegistryKey]) -and ($winlogon.GetValueNames() -contains 'DefaultPassword')
} catch {
    $reach.autoLogon = $null
    $reach.hasDefaultUser = $null
    $reach.hasPlaintextPassword = $null
}
try { $reach.inactivitySeconds = Reach-Value (Reach-Key ${psLiteral(SYSTEM_POLICY)}) InactivityTimeoutSecs 0 } catch { $reach.inactivitySeconds = $null }
try { $reach.helloVersion = Reach-Value (Reach-Key ${psLiteral(HELLO)}) DevicePasswordLessBuildVersion 0 } catch { $reach.helloVersion = $null }
try {
    [uint32]$paths = 0
    [uint32]$modes = 0
    if ('IntenticPower' -as [type]) {
        if ([IntenticPower]::GetDisplayConfigBufferSizes(2, [ref]$paths, [ref]$modes) -eq 0) { $reach.activeDisplays = $paths }
    } else {
        Add-Type -TypeDefinition @'
${NATIVE_DISPLAY}
'@
        if ([IntenticReachDisplay]::GetDisplayConfigBufferSizes(2, [ref]$paths, [ref]$modes) -eq 0) { $reach.activeDisplays = $paths }
    }
} catch { $reach.activeDisplays = $null }
try {
    $adapters = Get-CimInstance -ClassName Win32_PnPEntity -Filter "PNPClass = 'Display'"
    $reach.displayHardwareIds = @($adapters | Where-Object Present | ForEach-Object HardwareID | Sort-Object -Unique)
} catch { $reach.displayHardwareIds = $null }
try { $reach.virtualDisplaySettings = [IO.File]::ReadAllText(${psLiteral(VIRTUAL_DISPLAY_SETTINGS_PATH)}) } catch { $reach.virtualDisplaySettings = $null }
`;
