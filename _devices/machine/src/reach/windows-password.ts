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
    [DllImport("Advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool LogonUser(string user, string domain, IntPtr password, int type, int provider, out IntPtr token);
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

    public static string ValidateAndStore(string user, string domain, string sid, byte[] password) {
        IntPtr clear = Marshal.AllocHGlobal(password.Length + 2);
        try {
            Marshal.Copy(password, 0, clear, password.Length);
            Marshal.WriteInt16(clear, password.Length, 0);
            IntPtr token;
            if (!LogonUser(user, domain, clear, 2, 0, out token)) {
                int error = Marshal.GetLastWin32Error();
                return error == 1326 ? "password" : "logon:" + error;
            }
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
