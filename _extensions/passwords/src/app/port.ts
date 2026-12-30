import type { KeyringNeedAnswer, KeyringOrigin, KeyringRemember, KeyringShareMode } from "@intentic/sandbox-contract/schemas/keyring";

// THE PASSWORDS APP'S ONE DOOR TO THE WORLD. The app (PasswordsApp.vue and everything under src/app) knows nothing of
// Tauri, the sandbox daemon, the keyring's pipe or the extension host: it is handed a PasswordsPort and draws what the
// port says. One host implements it: the desktop app (`_editor/desktop-app/src/passwords/tauriPort.ts`), over
// intentic-machine's `keyring` commands, as This computer's Passwords, where the vault is and is managed in full. No
// sandbox hosts the app (2026-11-11): a sandbox deals in secrets, and lists what a keyring shared with it, and what its
// agents asked for and wait on, in its own Secrets view.
//
// Removing Passwords is deleting this package and its adapter; making it an application of its own is mounting
// PasswordsApp with tauriPort in a shell of its own. Everything here is a plain value: no class, no Vue ref.

/** Where a password belongs, as the app groups them. */
export type PasswordCategory = "site" | "app" | "terminal" | "phone" | "note";

/** How an agent of one sandbox may use one password: the segmented control on its detail. */
export type AccessLevel = "ask" | "while-here" | "always" | "off";

export const ACCESS_OF_MODE = { "each-use": "ask", "while-here": "while-here", copy: "always" } as const satisfies Readonly<Record<KeyringShareMode, AccessLevel>>;
export const MODE_OF_ACCESS = { ask: "each-use", "while-here": "while-here", always: "copy" } as const satisfies Readonly<Record<Exclude<AccessLevel, "off">, KeyringShareMode>>;

/** A sandbox as the app names it: its address, and what a person calls it (its name in the account, else its host). */
export interface SandboxRef {
    readonly url: string;
    readonly label: string;
}

export interface AgentAccess {
    readonly sandbox: SandboxRef;
    readonly level: Exclude<AccessLevel, "off">;
    readonly since: number;
}

export type CaptureSource = "browser" | "askpass" | "git" | "app" | "phone" | "terminal" | "import" | "agent" | "manual";

export interface PasswordItem {
    /** The `{{secret:NAME}}` an agent writes. Unique per computer. */
    readonly name: string;
    readonly title: string;
    readonly kind: "password" | "text";
    readonly category: PasswordCategory;
    readonly username?: string | undefined;
    /** Where it works: the "Works on" chips. */
    readonly origins: readonly KeyringOrigin[];
    readonly captured?: { readonly source: CaptureSource; readonly via: string; readonly at: number } | undefined;
    /** Saved or changed by a capture and not yet looked at: the `new` pill, the "Just saved" filter. */
    readonly fresh: boolean;
    readonly unverified: boolean;
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly lastUsedAt?: number | undefined;
    readonly versions: number;
    readonly health?: { readonly weak: boolean; readonly reused: boolean } | undefined;
    /** Read from a password manager at each use rather than kept. */
    readonly backend?: "1password" | "bitwarden" | "keepassxc" | undefined;
    readonly anyField: boolean;
    /** Kept from agents: no sandbox gets it, whatever asks. */
    readonly ownerOnly?: boolean | undefined;
    readonly note?: string | undefined;
    readonly access: readonly AgentAccess[];
}

export type UnlockWay = "hello" | "passphrase" | "polkit";

/**
 * The system of the computer the vault is on, which the app words itself for: Windows Hello and a program's `.exe` on
 * Windows; polkit's check and a plain program name on Linux; on Intentic OS, whose own part Passwords is, nothing to turn
 * on, update or start over. Absent from an agent older than 2026-10-19, which the app words as Windows, as it did before it
 * knew.
 */
export type VaultPlatform = "windows" | "linux" | "darwin" | "intentic-os";

/** Whether anything is asked, where the system lets the person choose (Intentic OS): never, or the passphrase each time. */
export type Posture = "comfort" | "secure";

/** A password in Recently deleted: as the list showed it, and when it was removed. */
export interface RemovedPassword {
    readonly item: PasswordItem;
    readonly removedAt: number;
}

/** One stage of a fix that takes a while (an update, a repair), as the person watches it go by. */
export interface FixStep {
    readonly id: string;
    readonly label: string;
    /** What the person does while this stage runs (a Windows prompt to answer), said beside it. */
    readonly hint?: string | undefined;
}

/** How far a stage that counts (a download) has got, in bytes; `total` 0 where it is not known. */
export interface FixProgress {
    readonly received: number;
    readonly total: number;
}

/** The unavailable state's own way out. */
export interface StatusFix {
    readonly label: string;
    /** The heading while it runs ("Updating Passwords"); the label where there is none. */
    readonly doing?: string | undefined;
    /** The stages `run` reports through `onStep`, in order. Without them the button alone says it is working. */
    readonly steps?: readonly FixStep[] | undefined;
    /**
     * Reports each stage's id as it is reached; one not in `steps` is not drawn. A stage that counts reports its id again
     * with `progress` as it moves, never as a stage of its own.
     */
    readonly run: (onStep?: (id: string, progress?: FixProgress) => void) => Promise<void>;
}

export type VaultStatus =
    | { readonly kind: "unavailable"; readonly reason: string; readonly fix?: StatusFix | undefined }
    | {
          readonly kind: "not-set-up";
          /** Windows Hello is here, so the daily unlock is a tap and the passphrase a recovery key. */
          readonly hello: boolean;
          readonly computer: string;
          readonly platform?: VaultPlatform | undefined;
      }
    | {
          readonly kind: "ready";
          readonly locked: boolean;
          readonly unlockedUntil?: number | undefined;
          readonly unlock: readonly UnlockWay[];
          readonly pendingCaptures: number;
          readonly remember: KeyringRemember;
          /** Whether the one-time "remember the passwords you type" has been answered, either way. */
          readonly rememberAsked: boolean;
          readonly computer: string;
          readonly platform?: VaultPlatform | undefined;
          /** Absent where the system cannot tell who asks, so that every computer but one with Intentic OS always asks. */
          readonly posture?: Posture | undefined;
          /** Windows Hello signs here, but the vault was set up without it, so it asks for the recovery key instead. */
          readonly helloAddable?: boolean | undefined;
          /** Whether a passphrase is set (the keyring's "master password"); absent where the keyring cannot keep one (one older than 2026-11-09). */
          readonly masterPassword?: boolean | undefined;
          /**
           * The keyring here is older than what Settings offers (no `masterPassword` in its status, so no passphrase), or
           * older than the agent beside it (`available`, the release its update moves to), and this is how it is updated:
           * Settings offers it where the passphrase would be, or above Windows Hello. `version` is the one running.
           */
          readonly keyringUpdate?: KeyringUpdate | undefined;
          /** How many removed passwords wait in Recently deleted; absent where removing is final (an older keyring). */
          readonly recentlyDeleted?: number | undefined;
      };

/** The keyring's own update, offered in Settings (VaultStatus `keyringUpdate`). */
export interface KeyringUpdate {
    /** The release running here. */
    readonly version: string;
    /** The release the update moves to, when the keyring is behind the agent beside it. */
    readonly available?: string | undefined;
    readonly fix: StatusFix;
}

export interface PasswordDraft {
    readonly title: string;
    readonly username?: string | undefined;
    readonly value: string;
    readonly kind: "password" | "text";
    readonly origins: readonly KeyringOrigin[];
    readonly note?: string | undefined;
}

export interface PasswordPatch {
    readonly title?: string | undefined;
    readonly username?: string | undefined;
    readonly value?: string | undefined;
    readonly kind?: "password" | "text" | undefined;
    readonly origins?: readonly KeyringOrigin[] | undefined;
    readonly note?: string | undefined;
    readonly anyField?: boolean | undefined;
    readonly ownerOnly?: boolean | undefined;
}

export interface PasswordVersion {
    readonly version: number;
    readonly at: number;
    readonly captured?: { readonly source: CaptureSource; readonly via: string; readonly at: number } | undefined;
}

export interface PasswordRequest {
    readonly id: string;
    readonly sandbox: SandboxRef;
    readonly origin: KeyringOrigin;
    readonly username?: string | undefined;
    readonly detail: string;
    readonly at: number;
    /** Names that fit, best first; empty when none does yet (the app offers to type it once). */
    readonly matches: readonly string[];
}

export interface ActivityLine {
    readonly at: number;
    /** `release`, `type`, `askpass`, `capture`, `fill`, `need`, `add`, `edit`, `remove`, `share`, … */
    readonly op: string;
    readonly outcome: string;
    readonly name?: string | undefined;
    readonly sandbox?: SandboxRef | undefined;
    readonly program?: string | undefined;
    readonly target?: string | undefined;
    readonly asked?: boolean | undefined;
}

export type RememberSource = keyof KeyringRemember;

/** One source of remembered passwords, as Settings and the first-run step list it. */
export interface SourceStatus {
    readonly source: RememberSource;
    /** Whether remembering is on for it. */
    readonly on: boolean;
    /** Whether what it needs is in place: the extension's permission, askpass, the phone's autofill. */
    readonly ready: boolean;
    /** Whether this computer can have it at all (no Brave/Chrome/Edge, no paired phone): `why` says so. */
    readonly available: boolean;
    readonly why?: string | undefined;
    /** Who it is here: `Brave`, `Pixel 8`. */
    readonly detail?: string | undefined;
    /** What turning it on will ask, said beforehand: "Brave will ask once". */
    readonly asks?: string | undefined;
    /** Set up, and still waiting on something only the person can do: "Sign out and back in for your terminals to use it." */
    readonly pending?: string | undefined;
    /** The browser source: how the Intentic extension stands in each browser it has spoken from. Absent from an older agent. */
    readonly browsers?: readonly BrowserExtension[] | undefined;
}

/** The Intentic extension in one browser: saving sign-ins, waiting for its permission, or turned off there. */
export interface BrowserExtension {
    /** `Brave`, as the browser source's `detail` names it. */
    readonly name: string;
    readonly extension: "capturing" | "needs-permission" | "off";
    readonly version?: string | undefined;
    readonly seenAt: number;
}

export interface PasswordsSettings {
    readonly remember: KeyringRemember;
    readonly neverSave: readonly KeyringOrigin[];
    /** How long after an unlock it locks, where `keepUnlockedDays` is 0 or absent. */
    readonly autoLockMinutes: number;
    /** Kept by the keyring and enforced nowhere, so not offered. */
    readonly lockOnSleep: boolean;
    /**
     * Days Passwords stays unlocked after an unlock, across restarts, until then or Lock (3650: until Lock); 0 locks after
     * `autoLockMinutes`. Absent from a keyring older than 2026-12-21: Settings then offers no choice of it.
     */
    readonly keepUnlockedDays?: number | undefined;
    /** Minutes one password, once Show, Copy or Fill was confirmed for it, is not asked about again; 0 asks every time. Absent likewise. */
    readonly askAgainMinutes?: number | undefined;
    /** Absent where there is no choice of it (VaultStatus `posture`). */
    readonly posture?: Posture | undefined;
}

export type PasswordsSettingsPatch = Partial<Omit<PasswordsSettings, "remember">> & { readonly remember?: Partial<KeyringRemember> | undefined };

/** One row of an import, parsed in the app from the file the person picked (src/app/import). Values never logged. */
export interface ImportRow {
    readonly origin: KeyringOrigin;
    readonly title?: string | undefined;
    readonly username?: string | undefined;
    readonly value: string;
    readonly note?: string | undefined;
}

export interface ImportResult {
    readonly saved: number;
    readonly updated: number;
    readonly unchanged: number;
    readonly skipped: number;
}

/** A Firefox profile on this computer that holds saved passwords, read straight from it: never a login. */
export interface FirefoxProfile {
    /** Its folder: what the import is asked for by. */
    readonly id: string;
    /** profiles.ini's name for it, `default-release`. */
    readonly name: string;
    /** The one Firefox opens. */
    readonly default: boolean;
    readonly logins: number;
    /** Whether its passwords are locked with a Firefox primary password, which the import then needs. */
    readonly primaryPassword: boolean;
}

/** A browser profile on this computer that holds saved passwords, counted there: never a login. */
export interface PasswordStore {
    /** What `bringIn` (a Chromium browser) or `importFirefox` (Firefox) is asked by. */
    readonly id: string;
    readonly kind: "chromium" | "firefox";
    /** `Brave`, `Firefox`. */
    readonly browser: string;
    /** The profile's own name, said where the browser has more than one. */
    readonly profile: string;
    readonly default: boolean;
    /** Absent where its passwords could not be counted. */
    readonly logins?: number | undefined;
    /** Of them, how many Passwords has no entry for, by place and user; absent where that is not known (Firefox). */
    readonly missing?: number | undefined;
    /** A Chromium browser's export page, `brave://password-manager/settings`, handed over to paste. */
    readonly exportPage?: string | undefined;
    /** What is clicked there: `Download file` beside Export passwords, or Export passwords in a ⋯ menu (Edge). */
    readonly exportSteps?: "download-file" | "menu" | undefined;
    /** Firefox: locked with a primary password. */
    readonly primaryPassword?: boolean | undefined;
}

/** The browser opened for its export (`bringIn`'s `onOpened`): whether it started, and where the export is looked for. */
export interface ExportOpened {
    readonly opened: boolean;
    readonly folders: readonly string[];
}

/** A browser's export taken in: where it was, whether it is gone (`deleteFailed` why not), and what came of it. */
export interface BroughtIn {
    readonly file: string;
    readonly deleted: boolean;
    readonly deleteFailed?: string | undefined;
    /** Absent when the import was refused (`refused` says why); the file is deleted either way. */
    readonly result?: ImportResult | undefined;
    readonly refused?: string | undefined;
}

/** The profile's primary password is needed: none was given, or the one given was not it. */
export interface PrimaryPasswordNeeded {
    readonly primaryPassword: "needed" | "wrong";
}

/** What the app hears without asking: the toasts' "Saved github.com", a request arriving, the lock changing. */
export type PasswordsEvent =
    | { readonly kind: "captured"; readonly outcome: "saved" | "updated"; readonly name: string; readonly title: string; readonly via: string; readonly at: number }
    | { readonly kind: "request"; readonly request: PasswordRequest }
    | { readonly kind: "changed" };

/**
 * Everything the app may ask. Every rejection's message is shown as it is, so it is written for the person: what
 * happened and what to do.
 */
export interface PasswordsPort {
    readonly status: () => Promise<VaultStatus>;
    readonly list: () => Promise<readonly PasswordItem[]>;
    readonly sandboxes: () => Promise<readonly SandboxRef[]>;

    /**
     * Sets up the protected vault: one administrator prompt, Windows Hello, the passphrase the person chose, and a
     * recovery key shown once as its backup. No key when the vault was there already: its key is the one shown when it
     * was first set up, and the passphrase given is not kept.
     */
    readonly setUp: (options: { readonly hello: boolean; readonly passphrase?: string | undefined }) => Promise<{ readonly recoveryKey?: string | undefined; readonly hello?: boolean | undefined }>;
    readonly unlock: (minutes?: number) => Promise<void>;
    readonly lock: () => Promise<void>;
    /**
     * Starts Passwords over for a person who lost the recovery key: an administrator's yes, then the vault set aside on
     * this computer (never deleted: its old key still opens it) and the computer ready to be set up again.
     */
    readonly reset?: (() => Promise<void>) | undefined;
    /**
     * Saves the recovery key's file (`text`) into the Downloads folder, readable by this person alone, beside a file of
     * that name rather than over it, and answers the name it was saved under. Absent: the app downloads it, which a
     * desktop webview writes readable by every account of the computer.
     */
    readonly saveRecoveryFile?: ((fileName: string, text: string) => Promise<string>) | undefined;

    readonly reveal: (name: string, version?: number) => Promise<{ readonly value: string; readonly username?: string | undefined }>;
    /** Put on the clipboard by the keyring itself, and cleared at `clearsAt`. */
    readonly copy: (name: string, field: "password" | "username") => Promise<{ readonly clearsAt: number }>;

    readonly add: (draft: PasswordDraft) => Promise<{ readonly name: string }>;
    readonly edit: (name: string, patch: PasswordPatch) => Promise<void>;
    /** Where the vault keeps Recently deleted (`recentlyDeleted` in its status), unasked while unlocked and undoable. */
    readonly remove: (name: string) => Promise<void>;
    /** Recently deleted, newest first; putting one back; deleting one, or every one, for good (asks at the computer). */
    readonly recentlyDeleted?: (() => Promise<readonly RemovedPassword[]>) | undefined;
    readonly undoRemove?: ((name: string) => Promise<void>) | undefined;
    readonly purge?: ((name?: string) => Promise<void>) | undefined;

    /** Turns Windows Hello on for a vault set up without it (`helloAddable`): asked once by the way it opens now. */
    readonly addHello?: (() => Promise<void>) | undefined;
    /** Sets or changes the passphrase, asked for instead of the recovery key; and takes it away again. */
    readonly setMasterPassword?: ((password: string) => Promise<void>) | undefined;
    readonly removeMasterPassword?: (() => Promise<void>) | undefined;
    readonly setAccess: (name: string, sandbox: string, level: AccessLevel) => Promise<void>;

    readonly history: (name: string) => Promise<readonly PasswordVersion[]>;
    readonly restore: (name: string, version: number) => Promise<void>;
    /** The toast's Undo for a capture made at `at`. */
    readonly undo: (name: string, at: number) => Promise<void>;
    /** Looked at: they leave "Just saved". */
    readonly seen: (names: readonly string[]) => Promise<void>;

    readonly requests: () => Promise<readonly PasswordRequest[]>;
    /** `value` when nothing matched and the person typed it once in the app. */
    readonly answer: (id: string, answer: KeyringNeedAnswer, options?: { readonly name?: string; readonly value?: string }) => Promise<void>;

    readonly activity: (name?: string) => Promise<readonly ActivityLine[]>;

    readonly settings: () => Promise<PasswordsSettings>;
    readonly updateSettings: (patch: PasswordsSettingsPatch) => Promise<PasswordsSettings>;
    readonly sources: () => Promise<readonly SourceStatus[]>;
    /** Puts in place what a source needs (askpass and the git helper, the browser's permission, the phone's autofill). */
    readonly setUpSource: (source: RememberSource) => Promise<void>;

    readonly importRows: (rows: readonly ImportRow[], from: string) => Promise<ImportResult>;
    /** Firefox profiles here with saved passwords. Absent: the import offers a file alone. */
    readonly firefoxProfiles?: (() => Promise<readonly FirefoxProfile[]>) | undefined;
    /**
     * One profile's passwords, read and sealed on this computer, never through the app, and taken in at one yes. Its
     * primary password, when it has one, is used for that read and not kept.
     */
    readonly importFirefox?: ((profile: string, primaryPassword?: string) => Promise<ImportResult | PrimaryPasswordNeeded>) | undefined;

    /** Browser profiles here holding saved passwords, with how many Passwords lacks. Absent: nothing is offered by name. */
    readonly stores?: (() => Promise<readonly PasswordStore[]>) | undefined;
    /**
     * A Chromium browser's passwords through its own export: its profile opened (`onOpened`), the CSV the person saves
     * from its password page waited for in Downloads until `signal` aborts (`onFound`), then read, deleted and sealed on
     * this computer, never through the app, at one yes. Rejects with `signal.reason` once aborted.
     */
    readonly bringIn?:
        | ((
              store: string,
              options: { readonly signal: AbortSignal; readonly onOpened?: (opened: ExportOpened) => void; readonly onFound?: (file: string) => void },
          ) => Promise<BroughtIn>)
        | undefined;

    /** Subscribe to what happens without asking; returns the unsubscribe. Absent: the app reads again on focus. */
    readonly subscribe?: ((listener: (event: PasswordsEvent) => void) => () => void) | undefined;
}
