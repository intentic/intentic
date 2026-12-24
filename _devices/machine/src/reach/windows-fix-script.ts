import { REACH_CHECK as CHECK } from "@intentic/sandbox-contract/schemas/host-reach";
import { gzipSync } from "node:zlib";
import { VIRTUAL_DISPLAY_POINTER_SCRIPT } from "./virtual-display.js";
import { AUTO_SIGN_IN_NATIVE } from "./windows-password.js";
import { CONSOLE_LOCK, DESKTOP, DESKTOP_POLICY, HELLO, SYSTEM_POLICY, USER_WINLOGON, WINLOGON, psLiteral } from "./windows-reach-reading.js";

const setHello = String.raw`
if (-not (Test-Path -LiteralPath ${psLiteral(HELLO)})) { [void](New-Item -Path ${psLiteral(HELLO)} -Force) }
[void](New-ItemProperty -LiteralPath ${psLiteral(HELLO)} -Name DevicePasswordLessBuildVersion -Value 0 -PropertyType DWord -Force)
`;

const autoSignIn = (userSid: string): string => String.raw`
if ($null -eq $sealed) { throw 'The password file was unavailable. Request the fix again.' }
$target = New-Object Security.Principal.SecurityIdentifier(${psLiteral(userSid)})
$account = $target.Translate([Security.Principal.NTAccount]).Value
Add-Type -TypeDefinition @'
${AUTO_SIGN_IN_NATIVE}
'@
$domain, $name = $account -split '\\', 2
if ([string]::IsNullOrWhiteSpace($name)) { throw 'Windows could not identify the signed-in account.' }
if ($domain -eq $env:COMPUTERNAME) {
    $principal = [IntenticAutoSignIn]::MicrosoftPrincipal($name)
    if (-not [string]::IsNullOrWhiteSpace($principal)) {
        $domain = 'MicrosoftAccount'
        $name = $principal
    }
}
$null = Get-Item -LiteralPath ${psLiteral(WINLOGON)}
Add-Type -AssemblyName System.Security
$clear = $null
try {
    $clear = [Security.Cryptography.ProtectedData]::Unprotect($sealed, $null, 'LocalMachine')
    $rejected = [IntenticAutoSignIn]::ValidateAndStore($name, $domain, $target.Value, $clear)
} finally {
    if ($null -ne $clear) { [Array]::Clear($clear, 0, $clear.Length) }
}
$microsoft = $domain -eq 'MicrosoftAccount'
switch -Wildcard ($rejected) {
    'password' {
        if ($microsoft) { throw "Windows rejected the password. Enter the password of the Microsoft account $name, not the PIN." }
        throw 'Windows rejected the password for the signed-in account. Enter its password instead of its PIN.'
    }
    'refused' {
        if ($microsoft) { throw "Windows accepts no password for $name, whatever is typed, so it cannot sign in automatically. The Microsoft account is most likely passwordless: at account.microsoft.com, Security, Advanced security options, turn off Passwordless account and set a password, sign in to Windows once with it, then Fix again." }
        throw 'Windows does not let this account sign in with a password here. A policy denies it local sign-in.'
    }
    'locked' { throw 'Windows locked the account after too many wrong passwords. Wait for the lockout to end, then Fix again.' }
    'disabled' { throw 'The signed-in Windows account is disabled.' }
    'expired' { throw 'The password of the signed-in account has expired. Change it in Windows, then Fix again.' }
    'account' { throw 'The password authenticated a different Windows account.' }
    'logon:*' { throw "Windows could not verify the password for the signed-in account ($($rejected.Substring(6)))." }
    'lsa' { throw 'Windows could not save the automatic sign-in password in LSA.' }
}
${setHello}
$winlogon = ${psLiteral(WINLOGON)}
if ((Get-Item -LiteralPath $winlogon).GetValueNames() -contains 'DefaultPassword') {
    Remove-ItemProperty -LiteralPath $winlogon -Name DefaultPassword
}
foreach ($entry in @{ DefaultUserName = $name; DefaultDomainName = $domain }.GetEnumerator()) {
    [void](New-ItemProperty -LiteralPath $winlogon -Name $entry.Key -Value $entry.Value -PropertyType String -Force)
}
[void](New-ItemProperty -LiteralPath $winlogon -Name AutoAdminLogon -Value '1' -PropertyType String -Force)
`;

const wakeLock = (userSid: string): string => String.raw`
$desktop = ${psLiteral(`Registry::HKEY_USERS\\${userSid}\\${DESKTOP}`)}
[void](Get-Item -LiteralPath $desktop)
$list = (powercfg.exe /list) -join ' '
if ($LASTEXITCODE -ne 0) { throw 'Windows could not list its power plans.' }
$guidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
$plans = @([regex]::Matches($list, $guidPattern, 'IgnoreCase') | ForEach-Object Value | Select-Object -Unique)
if ($plans.Count -eq 0) { throw 'Windows did not report any power plans.' }
$failed = $false
foreach ($plan in $plans) {
    $read = (powercfg.exe /qh $plan ${CONSOLE_LOCK.sub} ${CONSOLE_LOCK.setting}) -join ' '
    if ($LASTEXITCODE -ne 0 -or $read -notmatch '${CONSOLE_LOCK.setting}') { continue }
    $indices = [regex]::Matches($read, '0x[0-9a-f]+', 'IgnoreCase')
    if ($indices.Count -lt 2) { $failed = $true; continue }
    if ($indices[$indices.Count - 2].Value -match '^0x0+$') { continue }
    powercfg.exe /setacvalueindex $plan ${CONSOLE_LOCK.sub} ${CONSOLE_LOCK.setting} 0 | Out-Null
    if ($LASTEXITCODE -ne 0) { $failed = $true }
}
$active = [regex]::Match((powercfg.exe /getactivescheme) -join ' ', $guidPattern, 'IgnoreCase').Value
if (-not $active) { throw 'Windows did not report its active power plan.' }
powercfg.exe /setactive $active | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Windows could not reload the active power plan.' }
[void](New-ItemProperty -LiteralPath $desktop -Name DelayLockInterval -Value -1 -PropertyType DWord -Force)
if ($failed) { throw 'Windows refused the sign-in setting in a power plan.' }
`;

const idleLock = String.raw`
$key = ${psLiteral(SYSTEM_POLICY)}
[void](New-ItemProperty -LiteralPath $key -Name InactivityTimeoutSecs -Value 0 -PropertyType DWord -Force)
if ((Get-ItemPropertyValue -LiteralPath $key -Name InactivityTimeoutSecs) -ne 0) { throw 'A Windows policy still sets the machine inactivity limit. Change that policy to turn off idle lock.' }
`;

const screenSaverLock = String.raw`
$policy = Get-ItemProperty -LiteralPath ${psLiteral(`HKCU:\\${DESKTOP_POLICY}`)} -ErrorAction SilentlyContinue
if ($policy.ScreenSaverIsSecure -eq '1') { throw 'A Windows policy requires the screen saver to lock. Change that policy to turn it off.' }
[void](New-ItemProperty -LiteralPath ${psLiteral(`HKCU:\\${DESKTOP}`)} -Name ScreenSaverIsSecure -Value '0' -PropertyType String -Force)
`;

const dynamicLock = String.raw`
[void](New-ItemProperty -LiteralPath ${psLiteral(`HKCU:\\${USER_WINLOGON}`)} -Name EnableGoodbye -Value 0 -PropertyType DWord -Force)
`;

const installDisplay = (script: string): string => String.raw`
$driver = (& {
${script}
} | Select-Object -Last 1) | ConvertFrom-Json
if ($driver.ok -ne $true) {
    if ($driver.reason) { throw [string]$driver.reason }
    throw 'Windows could not install the virtual display driver.'
}
`;

const asOutcome = (id: string, script: string): string => String.raw`
try {
    & {
${script}
    }
    $outcomes.Add(@{ id = ${psLiteral(id)}; done = $true })
} catch {
    $detail = if ($_.FullyQualifiedErrorId -eq $_.Exception.Message) { $_.Exception.Message } else { 'Windows could not change this setting.' }
    $outcomes.Add(@{ id = ${psLiteral(id)}; done = $false; error = $detail })
}
`;

export interface WindowsFixScripts {
    readonly userScript?: string;
    readonly adminCommand?: string;
}

export const windowsFixScripts = ({
    user,
    admin,
    userSid,
    resultPath,
    passwordPath,
    driverScript,
}: {
    readonly user: readonly string[];
    readonly admin: readonly string[];
    readonly userSid: string | null;
    readonly resultPath: string;
    readonly passwordPath: string;
    readonly driverScript: string | undefined;
}): WindowsFixScripts => {
    const scripts: Record<string, string | undefined> = {
        [CHECK.wakeLock]: userSid === null ? undefined : wakeLock(userSid),
        [CHECK.idleLock]: idleLock,
        [CHECK.screenSaverLock]: screenSaverLock,
        [CHECK.dynamicLock]: dynamicLock,
        [CHECK.helloOnly]: setHello,
        [CHECK.autoSignIn]: userSid === null ? undefined : autoSignIn(userSid),
        [CHECK.lidScreen]: driverScript === undefined ? undefined : installDisplay(driverScript),
        [CHECK.screenPointer]: VIRTUAL_DISPLAY_POINTER_SCRIPT,
    };
    const prepare = "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n";
    const passwordRead = admin.includes(CHECK.autoSignIn)
        ? String.raw`
$sealed = $null
try { $sealed = [IO.File]::ReadAllBytes(${psLiteral(passwordPath)}) } catch { $sealed = $null }
finally { [IO.File]::Delete(${psLiteral(passwordPath)}) }
`
        : "";
    const commands = (ids: readonly string[]): string =>
        ids
            .flatMap((id) => {
                const script = scripts[id];
                return script === undefined ? [] : [asOutcome(id, script)];
            })
            .join("\n");
    const collect = "$outcomes = New-Object 'Collections.Generic.List[object]'\n";
    const result = "$json = ConvertTo-Json -InputObject ($outcomes.ToArray()) -Compress\n";
    const userChecks = commands(user);
    return {
        ...(userChecks === "" ? {} : { userScript: `${prepare + collect + userChecks + result}$json` }),
        ...(admin.length === 0
            ? {}
            : {
                  adminCommand: `${prepare + passwordRead + collect + commands(admin) + result}[IO.File]::WriteAllText(${psLiteral(resultPath)}, $json)`,
              }),
    };
};

// RunAs carries an encoded PowerShell command. Compress the same script so a combined driver and password fix fits
// within Windows' command-line limit.
export const uacReachScript = (command: string): string => String.raw`
$bytes = [Convert]::FromBase64String('${gzipSync(command).toString("base64")}')
$compressed = New-Object IO.MemoryStream(,$bytes)
$gzip = New-Object IO.Compression.GZipStream($compressed, [IO.Compression.CompressionMode]::Decompress)
$reader = New-Object IO.StreamReader($gzip)
try { $command = $reader.ReadToEnd() } finally { $reader.Dispose() }
& ([scriptblock]::Create($command))
`;
