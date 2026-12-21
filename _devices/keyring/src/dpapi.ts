import { z } from "zod";
import { runPowerShell } from "./powershell.js";
import type { Runner } from "./run.js";

// DPAPI AS THE WINDOWS HELLO WRAP USES IT (2026-12-01). A `hello2` wrap (vault.ts) derives its key from the Hello
// signature AND a random 32-byte secret kept under DPAPI, so a stolen vault.json does not open for whoever can make the
// signature: the TPM's RSA-2048 key, which a quantum computer could recover from the public key the wrap pins, or a
// signature captured once on its way through the session helper. DPAPI is symmetric all the way down (AES-256 under a
// master key derived with PBKDF2-SHA512), so nothing in it falls to a quantum computer.
//
// The scope is CurrentUser of the service's own account, LOCAL SERVICE (service-run-windows.ts), not LocalMachine. A
// LocalMachine blob opens for any process on the computer that can read it, so the folder's access list would be the
// whole guard, and a copy of vault.json anywhere else (a backup, a support bundle, a set-aside folder copied out by an
// administrator) would open for every user of the PC. A CurrentUser blob opens only for LOCAL SERVICE on this computer:
// its DPAPI master key lives in that account's profile (C:\Windows\ServiceProfiles\LocalService), protected by the
// LSA's DPAPI_SYSTEM secret, which no other user can read. Other services running as LOCAL SERVICE can unprotect it
// too; they can already read the vault's folder, and still lack the Hello signature.
//
// The secret travels to and from PowerShell on its standard input and output (powershell.ts), never on a command line.

export type DpapiResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

/** DPAPI for this process's own account; a test passes the fake in dpapi.testing.ts. */
export interface Dpapi {
    // `secret` protected for this account, as base64.
    readonly protect: (secret: Buffer) => Promise<DpapiResult<string>>;
    // What `protect` made, back. Fails for another account's blob, another computer's, or one that was changed.
    readonly unprotect: (blob: string) => Promise<DpapiResult<Buffer>>;
}

// Bound into every blob as DPAPI's optional entropy, so one made for anything else under the same account never
// unprotects as the Hello wrap's secret.
const DPAPI_ENTROPY = "intentic-keyring/hello/v2";

// PowerShell's start, Add-Type and one DPAPI call; slow on a busy computer, never this slow.
const DPAPI_TIMEOUT_MS = 30_000;

// ProtectedData is in System.Security.dll, which Windows PowerShell 5.1 does not load by itself.
const DPAPI_SCRIPT = `
$ErrorActionPreference = 'Stop'
function Answer($o) { [Console]::Out.WriteLine('intentic-keyring>' + ($o | ConvertTo-Json -Compress)) }
try {
  Add-Type -AssemblyName System.Security
  $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
  $entropy = [System.Text.Encoding]::UTF8.GetBytes($KeyringInput.entropy)
  $data = [Convert]::FromBase64String($KeyringInput.data)
  if ($KeyringInput.op -eq 'protect') {
    $out = [System.Security.Cryptography.ProtectedData]::Protect($data, $entropy, $scope)
  } else {
    $out = [System.Security.Cryptography.ProtectedData]::Unprotect($data, $entropy, $scope)
  }
  Answer @{ ok = $true; data = [Convert]::ToBase64String($out) }
} catch {
  Answer @{ ok = $false; error = $_.Exception.Message }
}
`;

const AnswerSchema = z.object({ ok: z.boolean(), data: z.string().regex(/^[A-Za-z0-9+/=]*$/u).optional(), error: z.string().optional() });

// The entropy of an unlock kept across restarts (standing.ts): a blob of one never opens as the other.
export const STANDING_DPAPI_ENTROPY = "intentic-keyring/standing/v1";

export const windowsDpapi = (runner: Runner, entropy: string = DPAPI_ENTROPY): Dpapi => {
    const run = async (op: "protect" | "unprotect", data: string): Promise<DpapiResult<string>> => {
        const ran = await runPowerShell(runner, { script: DPAPI_SCRIPT, input: { op, data, entropy }, timeoutMs: DPAPI_TIMEOUT_MS }, AnswerSchema);
        if (!ran.ok) {
            return ran;
        }
        if (!ran.answer.ok || ran.answer.data === undefined || ran.answer.data === "") {
            return { ok: false, reason: `DPAPI: ${ran.answer.error ?? "no answer"}` };
        }
        return { ok: true, value: ran.answer.data };
    };
    return {
        protect: async (secret) => await run("protect", secret.toString("base64")),
        unprotect: async (blob) => {
            const opened = await run("unprotect", blob);
            return opened.ok ? { ok: true, value: Buffer.from(opened.value, "base64") } : opened;
        },
    };
};
