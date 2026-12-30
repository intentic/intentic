import { sandboxKey } from "../policy.js";
import type { KeyringRequest, KeyringSettings } from "../protocol.js";
import type { VaultDocument } from "../vault.js";
import { REMEMBER_EVERYTHING } from "./entries.js";

// WHO ASKS, where the system can tell (Intentic OS, service/os; decided 2026-12-30). On Windows, macOS and other Linuxes every
// program of the person's looks the same, so each value that leaves takes a yes in a dialog no program can click. Intentic
// OS knows which program is at the other end of the socket: the owner's app on the screen, or anything else, an agent's
// commands included. So there a click in the app IS the yes, and nothing has to be typed to prove it.
//
// - COMFORT, the default: nothing is ever asked. The vault is open from the start of the machine to its end, what the
//   person does in the app or the browser just happens, and their own sandboxes get what they need.
// - SECURE: the passphrase, typed on a screen no program can read, before a value is shown, copied or filled; and each
//   sandbox's request waits for the person under Requests.
//
// Either way a program that is not the app gets names at most. A sandbox gets a value sealed to its own key.

/** The owner's app on this computer's screen, or any other program. */
export type Caller = "screen" | "program";

// What a program other than the app may ask: what the machine's agent relays for a sandbox, and what holds no value.
const PROGRAM_OPS = new Set<KeyringRequest["op"]>([
    "state",
    "list",
    "settings",
    "shares",
    "release",
    "type",
    "inbox",
    "copies",
    "sync-state",
    "sync-pair",
    "sync-outbox",
    "sync-deliver",
    "capture",
    "need",
    "phone-pair",
    "phone-fill",
]);
// What a program may say it saw in use. A page's sign-in is the browser's to say, and a password typed by hand the app's:
// another program could otherwise put a password of its own in the place of the person's.
const PROGRAM_CAPTURES = new Set<string>(["terminal", "git", "askpass", "phone"]);

/** Whether a program that is not the app may ask this at all. Pure. */
export const mayAnyProgram = (request: KeyringRequest): boolean =>
    PROGRAM_OPS.has(request.op) && (request.op !== "capture" || PROGRAM_CAPTURES.has(request.item.source));

export const ONLY_ON_SCREEN = "Only Passwords on this computer's own screen can do that.";

/** What a vault on Intentic OS starts with: Comfort, and remembering from everywhere. */
export const COMFORT_SETTINGS: KeyringSettings = { remember: REMEMBER_EVERYTHING, neverSave: [], autoLockMinutes: 60, lockOnSleep: false, posture: "comfort" };

export const isComfort = (settings: KeyringSettings | undefined): boolean => settings?.posture === "comfort";

/** Whether this sandbox is the person's own, or one they let in from Requests. Pure. */
export const isTheirs = (doc: VaultDocument, sandbox: string): boolean => {
    const key = sandboxKey(sandbox);
    return doc.sandboxes !== undefined && (doc.sandboxes.own.includes(key) || doc.sandboxes.allowed.includes(key));
};

const NONE = { own: [], allowed: [] } as const;

/** The document with the account's own sandboxes as the app says them now, or the same one where nothing changed. Pure. */
export const withOwnSandboxes = (doc: VaultDocument, sandboxes: readonly string[]): VaultDocument => {
    const own = [...new Set(sandboxes.map(sandboxKey))].sort();
    const before = doc.sandboxes ?? NONE;
    return before.own.length === own.length && own.every((each, at) => each === before.own[at]) ? doc : { ...doc, sandboxes: { own, allowed: [...before.allowed] } };
};

/** The document with a sandbox let in for good. Pure. */
export const withAllowed = (doc: VaultDocument, sandbox: string): VaultDocument => {
    if (isTheirs(doc, sandbox)) {
        return doc;
    }
    const before = doc.sandboxes ?? NONE;
    return { ...doc, sandboxes: { own: [...before.own], allowed: [...before.allowed, sandboxKey(sandbox)].slice(-500) } };
};
