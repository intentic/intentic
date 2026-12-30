import type {
    KeyringCaptureSource,
    KeyringNeedAnswer,
    KeyringOrigin,
    KeyringPendingNeed,
    KeyringRemember,
    KeyringShareMode,
    KeyringSource,
    KeyringState,
} from "@intentic/sandbox-contract/schemas/keyring";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

// THE KEYRING ON THIS COMPUTER (src-tauri/src/keyring.rs), for the Passwords view (src/passwords): `intentic-machine
// keyring … --json`, whose one line of JSON is parsed here, as the agent's status is above. A refusal (`{"ok":false,…}`)
// is thrown as a KeyringRefusal carrying the keyring's own sentence. Whatever the app sends for `keyring app <op>` goes to
// Rust as the call's own argument and from there to the agent's standard input, never its command line.
export interface KeyringStatus {
    readonly installed: boolean;
    readonly running: boolean;
    readonly setUp: boolean;
    /** Present once the vault is set up and the keyring answers. */
    readonly state?: KeyringState;
    readonly askpass: { readonly installed: boolean; readonly path?: string };
    /** Passwords' protected service is installed and its helper runs, but the service does not answer: nothing reaches the vault. */
    readonly serviceDown?: boolean;
    /** Passwords' protected service is installed and its session helper did not answer: set up or not is unknown. */
    readonly serviceInstalled?: boolean;
    /** Whether this computer can keep a protected vault, and how it unlocks. Absent from an agent older than 2026-10-19. */
    readonly support?: {
        readonly canSetUp: boolean;
        readonly why?: string;
        readonly hello: boolean;
        readonly platform: `windows` | `linux` | `darwin`;
        /** Passwords is a part of this computer's system (Intentic OS): nothing to set up, update, reset or remove. */
        readonly builtIn?: true;
    };
}
export interface KeyringShare {
    /** The sandbox, by its address or link id. */
    readonly sandbox: string;
    readonly machine: string;
    readonly mode: KeyringShareMode;
    readonly sharedAt: number;
}
/** One entry as `keyring list` answers it: names, rules and shares, never a value (the keyring's EntryInfoSchema). */
export interface KeyringEntry {
    readonly name: string;
    readonly kind: `password` | `text`;
    readonly programs: readonly string[];
    readonly packages: readonly string[];
    readonly hosts: readonly string[];
    readonly anyField: boolean;
    /** Kept from agents. Absent from a keyring older than 2026-12-30. */
    readonly ownerOnly?: boolean | undefined;
    readonly username?: string | undefined;
    readonly askpass: readonly string[];
    readonly askpassRememberMinutes?: number | undefined;
    readonly note?: string | undefined;
    readonly title?: string | undefined;
    readonly source: KeyringSource;
    readonly backend?: { readonly backend: `1password` | `bitwarden` | `keepassxc` } | undefined;
    readonly shares: readonly KeyringShare[];
    readonly createdAt: number;
    readonly updatedAt: number;
    // The fields below are absent from a keyring older than 2026-10-19.
    readonly captured?: { readonly source: KeyringCaptureSource; readonly via: string; readonly at: number } | undefined;
    readonly fresh?: boolean | undefined;
    readonly unverified?: boolean | undefined;
    readonly lastUsedAt?: number | undefined;
    readonly versions?: number | undefined;
    readonly health?: { readonly weak: boolean; readonly reused: boolean } | undefined;
}
/** What a new vault's setup answers: the recovery key only when it was made just now, to be shown once. */
export interface KeyringSetupAnswer {
    readonly setUp: true;
    readonly alreadySetUp: boolean;
    readonly recoveryKey?: string;
    readonly state?: KeyringState;
}
/** A line of the keyring's record (its ActivityItemSchema): never a value. */
export interface KeyringActivityLine {
    readonly at: number;
    readonly op: string;
    readonly outcome: string;
    readonly secret?: string;
    readonly sandbox?: string;
    readonly program?: string;
    readonly target?: string;
    readonly asked?: boolean;
    readonly code?: string;
}
/** The vault's settings (its KeyringSettingsSchema). */
export interface KeyringSettings {
    readonly remember: KeyringRemember;
    readonly rememberAskedAt?: number;
    readonly neverSave: readonly KeyringOrigin[];
    readonly autoLockMinutes: number;
    /** Stored, and enforced nowhere: the app no longer offers it. */
    readonly lockOnSleep: boolean;
    /**
     * Days Passwords stays unlocked after an unlock, across restarts, until then or Lock; 0 locks after `autoLockMinutes`.
     * Absent from a keyring older than 2026-12-21, which the app then offers no choice of.
     */
    readonly keepUnlockedDays?: number;
    /** Minutes one password's confirmed Show, Copy or Fill is not asked about again; 0 asks every time. Absent likewise. */
    readonly askAgainMinutes?: number;
    /** Whether anything is asked: only where the system can tell who asks (Intentic OS). */
    readonly posture?: `comfort` | `secure`;
}
/** How the Intentic extension stands in one browser, as it last told Passwords (the browser source's `browsers`). */
export interface KeyringBrowserExtension {
    readonly name: string;
    readonly extension: `capturing` | `needs-permission` | `off`;
    readonly version?: string;
    readonly seenAt: number;
}
export interface KeyringSourceStatus {
    readonly source: keyof KeyringRemember;
    readonly on: boolean;
    readonly ready: boolean;
    readonly available: boolean;
    readonly why?: string;
    readonly detail?: string;
    readonly asks?: string;
    readonly pending?: string;
    /** The browser source: each browser the extension has spoken from. Absent from an agent older than 2026-12-21. */
    readonly browsers?: readonly KeyringBrowserExtension[];
}
/** A browser profile holding saved passwords, as `keyring app stores` lists it: counts, never a login. */
export interface KeyringStore {
    readonly kind: `chromium` | `firefox`;
    readonly id: string;
    readonly browser: string;
    readonly profile: string;
    readonly default: boolean;
    readonly logins?: number;
    readonly missing?: number;
    readonly exportPage?: string;
    readonly exportSteps?: `download-file` | `menu`;
    readonly primaryPassword?: boolean;
}
/** A browser's export taken in (`keyring app import-export`): where it was, whether it is gone, and what came of it. */
export interface KeyringExportImport {
    readonly file: string;
    readonly deleted: boolean;
    readonly deleteFailed?: string;
    readonly refused?: string;
    readonly saved?: number;
    readonly updated?: number;
    readonly unchanged?: number;
    readonly skipped?: number;
}
/** A Firefox profile with saved passwords, as `keyring app firefox-profiles` lists it: never a login. */
export interface KeyringFirefoxProfile {
    readonly name: string;
    readonly path: string;
    readonly default: boolean;
    readonly install: `firefox` | `snap` | `flatpak` | `store`;
    readonly logins: number;
    readonly primaryPassword: boolean;
}
/**
 * Every `keyring app <op>`: what it is sent on stdin, and what its `ok` line holds. The shared interface the machine
 * agent's `keyring app` verb group answers (keyring-capture), restated as types since the line is passed through raw.
 */
export interface KeyringAppOps {
    readonly reveal: { readonly in: { name: string; version?: number }; readonly out: { value: string; username?: string } };
    readonly copy: { readonly in: { name: string; field: `password` | `username` }; readonly out: { clearsAt: number } };
    readonly history: { readonly in: { name: string }; readonly out: { versions: readonly { version: number; at: number; captured?: KeyringEntry[`captured`] }[] } };
    readonly restore: { readonly in: { name: string; version: number }; readonly out: object };
    readonly undo: { readonly in: { name: string; at: number }; readonly out: object };
    readonly seen: { readonly in: { names: readonly string[] }; readonly out: object };
    readonly settings: { readonly in: Record<string, never>; readonly out: { settings: KeyringSettings } };
    readonly "set-settings": {
        readonly in: { patch: Partial<Omit<KeyringSettings, `remember` | `rememberAskedAt`>> & { remember?: Partial<KeyringRemember> } };
        readonly out: { settings: KeyringSettings };
    };
    readonly activity: { readonly in: { name?: string; limit?: number }; readonly out: { lines: readonly KeyringActivityLine[] } };
    readonly needs: { readonly in: Record<string, never>; readonly out: { pending: readonly KeyringPendingNeed[] } };
    readonly "answer-need": { readonly in: { id: string; answer: KeyringNeedAnswer; name?: string | undefined; value?: string | undefined }; readonly out: object };
    readonly save: {
        readonly in: { title: string; username?: string | undefined; value: string; kind: `password` | `text`; origins: readonly KeyringOrigin[]; note?: string | undefined };
        readonly out: { outcome: string; name: string };
    };
    readonly edit: {
        readonly in: {
            name: string;
            patch: { title?: string; username?: string; kind?: `password` | `text`; origins?: readonly KeyringOrigin[]; note?: string; anyField?: boolean; ownerOnly?: boolean };
            value?: string;
        };
        readonly out: object;
    };
    readonly import: {
        readonly in: {
            from: string;
            rows: readonly { origin: KeyringOrigin; title?: string | undefined; username?: string | undefined; value: string; note?: string | undefined }[];
        };
        readonly out: { saved: number; updated: number; unchanged: number; skipped: number };
    };
    // Firefox read straight from its profile (2026-12-04): absent from an older agent, which then refuses the verb.
    readonly "firefox-profiles": { readonly in: Record<string, never>; readonly out: { profiles: readonly KeyringFirefoxProfile[] } };
    readonly "import-firefox": { readonly in: { profile: string; primaryPassword?: string | undefined }; readonly out: { saved: number; updated: number; unchanged: number; skipped: number } };
    // A Chromium browser's passwords through its own export (2026-12-21): absent from an older agent, which refuses the verbs.
    readonly stores: { readonly in: Record<string, never>; readonly out: { stores: readonly KeyringStore[] } };
    readonly "open-export": { readonly in: { store: string }; readonly out: { since: number; opened: boolean; page: string; folders: readonly string[] } };
    readonly "find-export": { readonly in: { store: string; since: number; waitSeconds?: number }; readonly out: { file?: string } };
    readonly "import-export": { readonly in: { store: string; since: number }; readonly out: KeyringExportImport };
    readonly sources: { readonly in: Record<string, never>; readonly out: { sources: readonly KeyringSourceStatus[] } };
    readonly "setup-source": { readonly in: { source: keyof KeyringRemember }; readonly out: object };
    // Recently deleted and the ways of unlocking (2026-11-09): absent from an older keyring, which the app then does not offer.
    readonly "recently-deleted": { readonly in: Record<string, never>; readonly out: { items: readonly { entry: KeyringEntry; removedAt: number }[] } };
    readonly "undo-remove": { readonly in: { name: string }; readonly out: object };
    readonly purge: { readonly in: { name?: string }; readonly out: { purged: number } };
    readonly "add-hello": { readonly in: Record<string, never>; readonly out: object };
    readonly "set-master-password": { readonly in: { password: string }; readonly out: object };
    readonly "remove-master-password": { readonly in: Record<string, never>; readonly out: object };
}
export type KeyringAppOp = keyof KeyringAppOps;
/** The keyring said no, in its own words; `code` says which no (`locked`, `declined`, `agent-too-old`, …). */
export class KeyringRefusal extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = `KeyringRefusal`;
    }
}
interface KeyringLine {
    readonly ok: boolean;
    readonly code?: string;
    readonly refusal?: string;
}
const keyringAnswer = <T extends object>(raw: string): T => {
    // SAFETY: keyring.rs hands over the agent's own `--json` line, which always carries `ok` (a refusal its `code` and
    // `refusal`), and an `ok` line is the verb's own answer, shaped as the agent's keyring command documents it.
    const line = JSON.parse(raw) as KeyringLine & T;
    if (!line.ok) {
        throw new KeyringRefusal(line.code ?? `refused`, line.refusal ?? `The keyring said no.`);
    }
    return line;
};
/** Undefined when this computer has no machine agent at all. */
export const keyringStatus = async (): Promise<KeyringStatus | undefined> => {
    const raw = await invoke<string | null>(`keyring_status`);
    return raw === null ? undefined : keyringAnswer<KeyringStatus>(raw);
};
export const keyringList = async (): Promise<readonly KeyringEntry[]> =>
    keyringAnswer<{ entries: readonly KeyringEntry[] }>(await invoke<string>(`keyring_list`)).entries;
/** The protected vault set up: one administrator prompt, Windows Hello unless `hello` is off, a recovery key made. */
/** Sets up the vault; `passphrase`, the one the person chose, rides the CLI's stdin, never its command line. */
export const keyringSetup = async (hello: boolean, passphrase?: string): Promise<KeyringSetupAnswer> =>
    keyringAnswer<KeyringSetupAnswer>(await invoke<string>(`keyring_setup`, { hello, passphrase: passphrase ?? null }));
export const keyringRemove = async (name: string): Promise<void> => {
    keyringAnswer<KeyringLine>(await invoke<string>(`keyring_remove`, { name }));
};
export const keyringShare = async (name: string, sandbox: string, mode: KeyringShareMode): Promise<void> => {
    keyringAnswer<KeyringLine>(await invoke<string>(`keyring_share`, { name, sandbox, mode }));
};
export const keyringUnshare = async (name: string, sandbox: string): Promise<void> => {
    keyringAnswer<KeyringLine>(await invoke<string>(`keyring_unshare`, { name, sandbox }));
};
export const keyringUnlock = async (minutes?: number): Promise<void> => {
    keyringAnswer<KeyringLine>(await invoke<string>(`keyring_unlock`, { minutes: minutes ?? null }));
};
export const keyringLock = async (): Promise<void> => {
    keyringAnswer<KeyringLine>(await invoke<string>(`keyring_lock`));
};
/** Passwords' session helper started where its service is installed: what a helper that stopped answering needs. */
export const keyringStart = async (): Promise<void> => {
    keyringAnswer<KeyringLine>(await invoke<string>(`keyring_start`));
};
/** Passwords started over for a lost recovery key: the old vault set aside, never deleted; answers where it went. */
export const keyringReset = async (): Promise<string> => keyringAnswer<KeyringLine & { setAside: string }>(await invoke<string>(`keyring_reset`)).setAside;
/** The stages `keyring upgrade` reports as it reaches them (keyring.rs `UPGRADE_STEPS`), in order. */
export const UPGRADE_STEPS = [`download`, `consent`, `install`, `start`] as const;
export type UpgradeStep = (typeof UPGRADE_STEPS)[number];
/** How far a counting stage (the download) has got, as keyring.rs `keyring-progress` says it: bytes, `total` 0 unknown. */
export interface UpgradeProgress {
    readonly received: number;
    readonly total: number;
}

/**
 * Update at the running keyring's consent, through the machine agent's verified download and service installer; the
 * same run repairs a service that is installed and silent. `onStep` hears each stage as the agent reaches it.
 */
export const keyringUpgrade = async (onStep?: (step: UpgradeStep, progress?: UpgradeProgress) => void): Promise<void> => {
    const unlisten =
        onStep === undefined
            ? []
            : [
                  await listen<UpgradeStep>(`keyring-step`, (event) => onStep(event.payload)),
                  await listen<UpgradeProgress & { step: UpgradeStep }>(`keyring-progress`, (event) =>
                      onStep(event.payload.step, { received: event.payload.received, total: event.payload.total }),
                  ),
              ];
    try {
        keyringAnswer<KeyringLine>(await invoke<string>(`keyring_upgrade`));
    } finally {
        for (const stop of unlisten) {
            stop();
        }
    }
};
/** The recovery key's file saved into Downloads, readable by this person alone (keyring.rs `keyring_save_recovery`): its name. */
export const keyringSaveRecovery = async (fileName: string, text: string): Promise<string> => await invoke<string>(`keyring_save_recovery`, { fileName, text });

/** One of the Passwords app's verbs, its input on the agent's stdin (keyring.rs `keyring_app`). */
export const keyringApp = async <Op extends KeyringAppOp>(op: Op, input: KeyringAppOps[Op][`in`]): Promise<KeyringAppOps[Op][`out`]> =>
    keyringAnswer<KeyringAppOps[Op][`out`]>(await invoke<string>(`keyring_app`, { op, input }));
