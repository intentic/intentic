import { dirname } from "node:path";
import { psLiteral } from "./windows-reach-reading.js";

/** Creates the directory with its final ACL before opening the file. The optional credential arrives over stdin. */
export const prepareReachDirectory = (resultPath: string, passwordPath: string | undefined, userSid: string | null): string => String.raw`
$ErrorActionPreference = 'Stop'
$person = [Security.Principal.WindowsIdentity]::GetCurrent().User
${userSid === null ? "" : `if ($person.Value -ne ${psLiteral(userSid)}) { exit 1 }`}
$folder = ${psLiteral(dirname(resultPath))}
if ([IO.Directory]::Exists($folder)) { exit 1 }
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($person.Value, 'S-1-5-18', 'S-1-5-32-544')) {
    $id = New-Object Security.Principal.SecurityIdentifier($sid)
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
        $id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
    )))
}
[void][IO.Directory]::CreateDirectory($folder, $acl)
${
    passwordPath === undefined
        ? ""
        : String.raw`
Add-Type -AssemblyName System.Security
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
$clear = [Text.Encoding]::Unicode.GetBytes([Console]::In.ReadToEnd())
try {
    $sealed = [Security.Cryptography.ProtectedData]::Protect($clear, $null, 'LocalMachine')
    [IO.File]::WriteAllBytes(${psLiteral(passwordPath)}, $sealed)
} finally { [Array]::Clear($clear, 0, $clear.Length) }
`
}
`;

// NetUserGetInfo level 24 returns the Microsoft account principal attached to a SAM account.
// LsaLogonUser stands in for LogonUser, which reports every refusal as ERROR_LOGON_FAILURE: its sub-status tells a
// wrong password (STATUS_WRONG_PASSWORD) from an account Windows lets no password sign in (STATUS_LOGON_TYPE_NOT_GRANTED,
// which a passwordless Microsoft account answers whatever is typed).
// The LSA policy handle needs POLICY_CREATE_SECRET to write the same secret used by Sysinternals Autologon.
export const AUTO_SIGN_IN_NATIVE = String.raw`using System;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class IntenticAutoSignIn {
    [StructLayout(LayoutKind.Sequential)] struct InternetIdentity {
        public int Connected, Flags;
        public IntPtr Provider, Principal, Sid;
    }
    [StructLayout(LayoutKind.Sequential)] struct UnicodeString {
        public ushort Length, MaximumLength;
        public IntPtr Buffer;
    }
    [StructLayout(LayoutKind.Sequential)] struct ObjectAttributes {
        public int Length;
        public IntPtr Root, Name;
        public uint Attributes;
        public IntPtr Security, Quality;
    }
    [DllImport("Netapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern uint NetUserGetInfo(string server, string user, int level, out IntPtr buffer);
    [DllImport("Netapi32.dll")] static extern uint NetApiBufferFree(IntPtr buffer);
    [StructLayout(LayoutKind.Sequential)] struct AnsiString {
        public ushort Length, MaximumLength;
        public IntPtr Buffer;
    }
    [StructLayout(LayoutKind.Sequential)] struct TokenSource {
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public byte[] Name;
        public uint Low;
        public int High;
    }
    [StructLayout(LayoutKind.Sequential)] struct QuotaLimits {
        public IntPtr Paged, NonPaged, MinimumWorkingSet, MaximumWorkingSet, Pagefile;
        public long Time;
    }
    [DllImport("Secur32.dll")] static extern uint LsaConnectUntrusted(out IntPtr handle);
    [DllImport("Secur32.dll")] static extern uint LsaLookupAuthenticationPackage(IntPtr handle, ref AnsiString name, out uint package);
    [DllImport("Secur32.dll")]
    static extern uint LsaLogonUser(IntPtr handle, ref AnsiString origin, int type, uint package, IntPtr auth, uint authLength,
        IntPtr groups, ref TokenSource source, out IntPtr profile, out uint profileLength, out long logonId, out IntPtr token,
        out QuotaLimits quotas, out uint subStatus);
    [DllImport("Secur32.dll")] static extern uint LsaFreeReturnBuffer(IntPtr buffer);
    [DllImport("Secur32.dll")] static extern uint LsaDeregisterLogonProcess(IntPtr handle);
    [DllImport("Kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("Advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system, ref ObjectAttributes attrs, uint access, out IntPtr policy);
    [DllImport("Advapi32.dll")] static extern uint LsaStorePrivateData(IntPtr policy, ref UnicodeString key, ref UnicodeString value);
    [DllImport("Advapi32.dll")] static extern uint LsaClose(IntPtr policy);

    public static string MicrosoftPrincipal(string sam) {
        IntPtr data;
        if (NetUserGetInfo(null, sam, 24, out data) != 0) return null;
        try {
            var identity = (InternetIdentity)Marshal.PtrToStructure(data, typeof(InternetIdentity));
            var provider = Marshal.PtrToStringUni(identity.Provider);
            return identity.Connected != 0 && String.Equals(provider, "MicrosoftAccount", StringComparison.OrdinalIgnoreCase)
                ? Marshal.PtrToStringUni(identity.Principal) : null;
        } finally { NetApiBufferFree(data); }
    }

    static AnsiString Ansi(string text) {
        return new AnsiString { Length = (ushort)text.Length, MaximumLength = (ushort)(text.Length + 1), Buffer = Marshal.StringToHGlobalAnsi(text) };
    }

    static void PutString(IntPtr block, int field, ref int cursor, IntPtr source, int bytes) {
        IntPtr target = IntPtr.Add(block, cursor);
        for (int i = 0; i < bytes; i++) Marshal.WriteByte(target, i, Marshal.ReadByte(source, i));
        Marshal.WriteInt16(block, field, (short)bytes);
        Marshal.WriteInt16(block, field + 2, (short)bytes);
        Marshal.WriteIntPtr(block, field + IntPtr.Size, target);
        cursor += bytes;
    }

    // MSV1_0_INTERACTIVE_LOGON through Negotiate, as LogonUser builds it: the submit type, then the domain, user and
    // password UNICODE_STRINGs, their characters after them in the same block.
    static uint LogOn(string user, string domain, IntPtr password, int passwordLength, out IntPtr token, out uint subStatus) {
        token = IntPtr.Zero;
        subStatus = 0;
        int size = IntPtr.Size, stride = 2 * size, header = 7 * size;
        int domainBytes = domain.Length * 2, userBytes = user.Length * 2;
        int total = header + domainBytes + userBytes + passwordLength;
        IntPtr block = Marshal.AllocHGlobal(total);
        IntPtr domainText = Marshal.StringToHGlobalUni(domain), userText = Marshal.StringToHGlobalUni(user);
        var package = Ansi("Negotiate");
        var origin = Ansi("Intentic");
        IntPtr lsa = IntPtr.Zero;
        try {
            for (int i = 0; i < total; i++) Marshal.WriteByte(block, i, 0);
            Marshal.WriteInt32(block, 0, 2);
            int cursor = header;
            PutString(block, size, ref cursor, domainText, domainBytes);
            PutString(block, size + stride, ref cursor, userText, userBytes);
            PutString(block, size + 2 * stride, ref cursor, password, passwordLength);
            uint status = LsaConnectUntrusted(out lsa);
            if (status != 0) return status;
            uint id;
            status = LsaLookupAuthenticationPackage(lsa, ref package, out id);
            if (status != 0) return status;
            var source = new TokenSource { Name = System.Text.Encoding.ASCII.GetBytes("Intentic") };
            IntPtr profile;
            uint profileLength;
            long logonId;
            QuotaLimits quotas;
            status = LsaLogonUser(lsa, ref origin, 2, id, block, (uint)total, IntPtr.Zero, ref source,
                out profile, out profileLength, out logonId, out token, out quotas, out subStatus);
            if (profile != IntPtr.Zero) LsaFreeReturnBuffer(profile);
            return status;
        } finally {
            for (int i = 0; i < total; i++) Marshal.WriteByte(block, i, 0);
            Marshal.FreeHGlobal(block);
            Marshal.FreeHGlobal(domainText);
            Marshal.FreeHGlobal(userText);
            Marshal.FreeHGlobal(package.Buffer);
            Marshal.FreeHGlobal(origin.Buffer);
            if (lsa != IntPtr.Zero) LsaDeregisterLogonProcess(lsa);
        }
    }

    public static string Refusal(uint status, uint subStatus) {
        uint cause = status == 0xC000006D && subStatus != 0 ? subStatus : status;
        switch (cause) {
            case 0xC000006D:
            case 0xC000006A: return "password";
            case 0xC000015B: return "refused";
            case 0xC0000234: return "locked";
            case 0xC0000072: return "disabled";
            case 0xC0000071:
            case 0xC0000224: return "expired";
            default: return "logon:0x" + cause.ToString("X8");
        }
    }

    public static string ValidateAndStore(string user, string domain, string sid, byte[] password) {
        IntPtr clear = Marshal.AllocHGlobal(password.Length + 2);
        try {
            Marshal.Copy(password, 0, clear, password.Length);
            Marshal.WriteInt16(clear, password.Length, 0);
            IntPtr token;
            uint subStatus;
            uint status = LogOn(user, domain, clear, password.Length, out token, out subStatus);
            if (status != 0) return Refusal(status, subStatus);
            try {
                using (var identity = new WindowsIdentity(token)) {
                    if (identity.User.Value != sid) return "account";
                }
            } finally { CloseHandle(token); }

            var attrs = new ObjectAttributes();
            attrs.Length = Marshal.SizeOf(typeof(ObjectAttributes));
            IntPtr policy;
            if (LsaOpenPolicy(IntPtr.Zero, ref attrs, 0x20, out policy) != 0) return "lsa";
            var key = new UnicodeString { Length = 30, MaximumLength = 32, Buffer = Marshal.StringToHGlobalUni("DefaultPassword") };
            var value = new UnicodeString { Length = (ushort)password.Length, MaximumLength = (ushort)(password.Length + 2), Buffer = clear };
            try { return LsaStorePrivateData(policy, ref key, ref value) == 0 ? null : "lsa"; }
            finally {
                Marshal.FreeHGlobal(key.Buffer);
                LsaClose(policy);
            }
        } finally {
            for (int i = 0; i < password.Length + 2; i++) Marshal.WriteByte(clear, i, 0);
            Marshal.FreeHGlobal(clear);
        }
    }
}`;
