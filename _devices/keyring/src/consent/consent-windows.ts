import { z } from "zod";
import { runPowerShell, WINRT_AWAIT } from "../powershell.js";
import type { Runner } from "../run.js";
import { type ChoicePrompt, type HelloDriver, type HelloResult, PASSPHRASE_FIELD, type PassphrasePrompt, type ValuePrompt } from "./consent.js";
import { BOX_FORMS } from "./windows-boxes.js";
import { LOOK_FORMS } from "./windows-look.js";

// Windows Hello and the passphrase dialog on Windows, through Windows PowerShell 5.1 (powershell.ts): KeyCredentialManager
// to create the keyring's credential and sign with it (RSA in the TPM, released by a Hello gesture), UserConsentVerifier
// for a plain yes while unlocked, and WinForms boxes for the recovery key, the type-once value and an agent's choice,
// drawn by hand in the Intentic app's own look (its @intentic/ui tokens) rather than Windows' stock controls.

// Long enough for a person to walk back to the computer; no longer than a grant lives.
const PROMPT_TIMEOUT_MS = 125_000;
// How long "is Hello set up here?" is believed: it changes only when the person sets Hello up or removes it.
const AVAILABLE_FOR_MS = 5 * 60_000;

// The three boxes, compiled by Add-Type: C# 5, the newest Windows PowerShell compiles.
const FORMS = [
    String.raw`
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;
`,
    LOOK_FORMS,
    BOX_FORMS,
].join("\n");

const ANSWER = `
$ErrorActionPreference = 'Stop'
function Answer($o) { [Console]::Out.WriteLine('intentic-keyring>' + ($o | ConvertTo-Json -Compress)) }
`;

// The boxes' scripts compile the forms; the Hello script draws none, so it skips the compile.
const PREAMBLE = `${ANSWER}
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
${FORMS}
'@
`;

// The Hello script: one of `available`, `enrol`, `sign` or `verify`, as $KeyringInput.op says. A challenge travels as
// standard base64, which is what [Convert] reads.
const HELLO_SCRIPT = `${ANSWER}
${WINRT_AWAIT}
[Windows.Security.Credentials.KeyCredentialManager,Windows.Security.Credentials,ContentType=WindowsRuntime] | Out-Null
[Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime] | Out-Null
[Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType,Windows.Security.Cryptography.Core,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IBuffer,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$buffers = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]
# A buffer WinRT hands back reaches Windows PowerShell 5.1 as a bare System.__ComObject, which its overload matching
# cannot pass as an IBuffer ("Cannot find an overload for ToArray"). Invoked through reflection, the CLR casts it itself.
$toArray = $buffers.GetMethod('ToArray', [Type[]]@([Windows.Storage.Streams.IBuffer]))
function BytesOf($buffer) { return ,[byte[]]$toArray.Invoke($null, @($buffer)) }
function SignWith($credential) {
  $challenge = $buffers::AsBuffer([Convert]::FromBase64String($KeyringInput.challenge))
  $signed = Await ($credential.RequestSignAsync($challenge)) ([Windows.Security.Credentials.KeyCredentialOperationResult])
  if ([string]$signed.Status -ne 'Success') { return @{ ok = $false; status = [string]$signed.Status } }
  return @{ ok = $true; signature = [Convert]::ToBase64String((BytesOf $signed.Result)) }
}
try {
  $op = $KeyringInput.op
  if ($op -eq 'available') {
    $supported = Await ([Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()) ([bool])
    $verifier = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
    Answer @{ ok = $true; supported = [bool]$supported; status = [string]$verifier }
  } elseif ($op -eq 'verify') {
    $result = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($KeyringInput.message)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
    Answer @{ ok = ([string]$result -eq 'Verified'); status = [string]$result }
  } else {
    if ($op -eq 'enrol') {
      $made = Await ([Windows.Security.Credentials.KeyCredentialManager]::RequestCreateAsync($KeyringInput.credential, [Windows.Security.Credentials.KeyCredentialCreationOption]::ReplaceExisting)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
      if ([string]$made.Status -ne 'Success') { Answer @{ ok = $false; status = [string]$made.Status } } else {
        $answer = SignWith $made.Credential
        # X.509 SubjectPublicKeyInfo, which the protected service reads with node:crypto to check later signatures.
        $answer.publicKey = [Convert]::ToBase64String((BytesOf $made.Credential.RetrievePublicKey([Windows.Security.Cryptography.Core.CryptographicPublicKeyBlobType]::X509SubjectPublicKeyInfo)))
        Answer $answer
      }
    } else {
      $opened = Await ([Windows.Security.Credentials.KeyCredentialManager]::OpenAsync($KeyringInput.credential)) ([Windows.Security.Credentials.KeyCredentialRetrievalResult])
      if ([string]$opened.Status -ne 'Success') { Answer @{ ok = $false; status = [string]$opened.Status } } else { Answer (SignWith $opened.Credential) }
    }
  }
} catch {
  Answer @{ ok = $false; error = $_.Exception.Message }
}
`;

const PASSPHRASE_SCRIPT = `${PREAMBLE}
try {
  $typed = [IntenticKeyring.Passphrase]::Ask($KeyringInput.title, $KeyringInput.message, [string]$KeyringInput.problem, $KeyringInput.label, $KeyringInput.note, $KeyringInput.key -eq '1', [int]$KeyringInput.seconds)
  if ($typed -eq $null) { Answer @{ ok = $false; cancelled = $true } } else { Answer @{ ok = $true; passphrase = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($typed)) } }
} catch {
  Answer @{ ok = $false; error = $_.Exception.Message }
}
`;

const VALUE_SCRIPT = `${PREAMBLE}
try {
  $typed = [IntenticKeyring.ValueBox]::Ask($KeyringInput.title, $KeyringInput.message, $KeyringInput.remember -eq '1', $KeyringInput.askUser -eq '1', $KeyringInput.user, [int]$KeyringInput.seconds)
  if ($typed -eq $null) { Answer @{ ok = $false; cancelled = $true } } else { Answer @{ ok = $true; passphrase = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($typed)) } }
} catch {
  Answer @{ ok = $false; error = $_.Exception.Message }
}
`;

const CHOICE_SCRIPT = `${PREAMBLE}
try {
  $index = [IntenticKeyring.Choice]::Ask($KeyringInput.title, $KeyringInput.message, [string[]]($KeyringInput.labels -split "\n"), [int]$KeyringInput.seconds)
  if ($index -lt 0) { Answer @{ ok = $false; cancelled = $true } } else { Answer @{ ok = $true; status = [string]$index } }
} catch {
  Answer @{ ok = $false; error = $_.Exception.Message }
}
`;

const AnswerSchema = z.object({
    ok: z.boolean(),
    supported: z.boolean().optional(),
    status: z.string().optional(),
    error: z.string().optional(),
    signature: z.string().optional(),
    publicKey: z.string().optional(),
    passphrase: z.string().optional(),
    cancelled: z.boolean().optional(),
});
type Answer = z.infer<typeof AnswerSchema>;

// The statuses that mean the person turned the prompt down, rather than Hello being unable to ask.
const CANCELLED = new Set(["UserCanceled", "Canceled"]);

const failed = <T>(answer: Answer): HelloResult<T> => ({
    ok: false,
    cancelled: answer.status !== undefined && CANCELLED.has(answer.status),
    reason: answer.error ?? `Windows Hello answered ${answer.status ?? "without a status"}`,
});

const base64 = (text: string | undefined): Buffer | undefined => (text === undefined || !/^[A-Za-z0-9+/=]+$/u.test(text) ? undefined : Buffer.from(text, "base64"));
// The keyring keeps challenges as base64url; [Convert] reads standard base64.
const standardBase64 = (challenge: string): string => Buffer.from(challenge, "base64url").toString("base64");

export const windowsHello = (runner: Runner, now: () => number = Date.now): HelloDriver => {
    let known: { readonly at: number; readonly available: boolean } | undefined;
    const hello = async (input: Readonly<Record<string, string>>): Promise<HelloResult<Answer>> => {
        const ran = await runPowerShell(runner, { script: HELLO_SCRIPT, input, timeoutMs: PROMPT_TIMEOUT_MS }, AnswerSchema);
        return ran.ok ? { ok: true, value: ran.answer } : { ok: false, cancelled: false, reason: ran.reason };
    };
    return {
        available: async () => {
            if (known !== undefined && now() - known.at < AVAILABLE_FOR_MS) {
                return known.available;
            }
            const asked = await hello({ op: "available" });
            const available = asked.ok && asked.value.ok && asked.value.supported === true;
            known = { at: now(), available };
            return available;
        },
        enrol: async (credential, challenge) => {
            const asked = await hello({ op: "enrol", credential, challenge: standardBase64(challenge) });
            if (!asked.ok) {
                return asked;
            }
            const signature = base64(asked.value.signature);
            const publicKey = asked.value.publicKey;
            return asked.value.ok && signature !== undefined && publicKey !== undefined ? { ok: true, value: { signature, publicKey } } : failed(asked.value);
        },
        sign: async (credential, challenge) => {
            const asked = await hello({ op: "sign", credential, challenge: standardBase64(challenge) });
            if (!asked.ok) {
                return asked;
            }
            const signature = base64(asked.value.signature);
            return asked.value.ok && signature !== undefined ? { ok: true, value: signature } : failed(asked.value);
        },
        verify: async (notice) => {
            const asked = await hello({ op: "verify", message: `${notice.title}\n\n${notice.message}` });
            if (!asked.ok) {
                return asked;
            }
            return asked.value.ok ? { ok: true, value: true } : failed(asked.value);
        },
    };
};

const dialogSeconds = String(Math.floor(PROMPT_TIMEOUT_MS / 1000) - 5);

export const windowsPassphrasePrompt =
    (runner: Runner): PassphrasePrompt =>
    async (notice) => {
        const asks = notice.asks ?? "recovery-key";
        const field = PASSPHRASE_FIELD[asks];
        const input = { title: notice.title, message: notice.message, problem: notice.problem ?? "", label: field.label, note: field.note, key: asks === "recovery-key" ? "1" : "0", seconds: dialogSeconds };
        const ran = await runPowerShell(runner, { script: PASSPHRASE_SCRIPT, input, timeoutMs: PROMPT_TIMEOUT_MS }, AnswerSchema);
        if (!ran.ok) {
            return { kind: "unavailable", reason: ran.reason };
        }
        if (ran.answer.ok) {
            const typed = base64(ran.answer.passphrase);
            return typed === undefined ? { kind: "unavailable", reason: "the passphrase dialog answered with nothing" } : { kind: "answered", passphrase: typed.toString("utf8") };
        }
        return ran.answer.cancelled === true ? { kind: "cancelled" } : { kind: "unavailable", reason: ran.answer.error ?? "the passphrase dialog failed" };
    };

// The type-once box (consent.ts ValuePrompt): the value comes back base64 inside the helper's JSON, never on a command
// line, together with the user name and the Remember tick.
export const windowsValuePrompt =
    (runner: Runner): ValuePrompt =>
    async (notice) => {
        const input = {
            title: notice.title,
            message: notice.message,
            remember: notice.remember ? "1" : "0",
            askUser: notice.username === undefined ? "0" : "1",
            user: notice.username?.value ?? "",
            seconds: dialogSeconds,
        };
        const ran = await runPowerShell(runner, { script: VALUE_SCRIPT, input, timeoutMs: PROMPT_TIMEOUT_MS }, AnswerSchema);
        if (!ran.ok) {
            return { kind: "unavailable", reason: ran.reason };
        }
        if (!ran.answer.ok) {
            return ran.answer.cancelled === true ? { kind: "cancelled" } : { kind: "unavailable", reason: ran.answer.error ?? "the box failed" };
        }
        const [user = "", remember = "0", ...rest] = (base64(ran.answer.passphrase)?.toString("utf8") ?? "").split("\0");
        const value = rest.join("\0");
        if (value === "") {
            return { kind: "cancelled" };
        }
        return user === "" ? { kind: "answered", value, remember: remember === "1" } : { kind: "answered", value, remember: remember === "1", username: user };
    };

// The choice dialog (consent.ts ChoicePrompt): one button per answer.
export const windowsChoicePrompt =
    (runner: Runner): ChoicePrompt =>
    async (notice) => {
        const input = { title: notice.title, message: notice.message, labels: notice.choices.map((choice) => choice.label.replace(/\n/gu, " ")).join("\n"), seconds: dialogSeconds };
        const ran = await runPowerShell(runner, { script: CHOICE_SCRIPT, input, timeoutMs: PROMPT_TIMEOUT_MS }, AnswerSchema);
        if (!ran.ok) {
            return { kind: "unavailable", reason: ran.reason };
        }
        const chosen = ran.answer.ok ? notice.choices[Number(ran.answer.status)] : undefined;
        if (chosen !== undefined) {
            return { kind: "chosen", id: chosen.id };
        }
        return ran.answer.cancelled === true || ran.answer.ok ? { kind: "cancelled" } : { kind: "unavailable", reason: ran.answer.error ?? "the dialog failed" };
    };
