import { entryTitle, REMEMBER_NOTHING, titleForOrigin, type CaptureCandidate } from "@intentic/sandbox-contract/policy/keyring-origins";
import type { KeyringOrigin } from "@intentic/sandbox-contract/schemas/keyring";
import type { EntryInfo, KeyringSettings } from "../protocol.js";
import type { StoredEntry, VaultDocument } from "../vault.js";

// AN ENTRY AS EACH READER SEES IT: the open part's line (names and rules, never a value), what origin matching compares
// (keyring-origins.ts), and the few changes every op makes the same way. Pure.

// Convenience first (2026-12-21): an unlock lasts 30 days across restarts until the person locks, and a password just
// shown, copied or filled goes again for 10 minutes without asking.
const DEFAULT_KEEP_UNLOCKED_DAYS = 30;
const DEFAULT_ASK_AGAIN_MINUTES = 10;
// As long as a kept unlock can be: "until you lock it".
const FOR_GOOD_DAYS = 3650;

export const REMEMBER_EVERYTHING: KeyringSettings["remember"] = { browser: true, terminal: true, apps: true, phone: true, sandbox: true };

export const DEFAULT_SETTINGS: KeyringSettings = {
    remember: REMEMBER_NOTHING,
    neverSave: [],
    autoLockMinutes: 60,
    lockOnSleep: true,
    keepUnlockedDays: DEFAULT_KEEP_UNLOCKED_DAYS,
    askAgainMinutes: DEFAULT_ASK_AGAIN_MINUTES,
};

/** `settings` with every field a vault from before lacks filled in from the defaults. Pure. */
export const withDefaults = (settings: KeyringSettings | undefined): KeyringSettings =>
    settings === undefined
        ? DEFAULT_SETTINGS
        : { ...settings, keepUnlockedDays: settings.keepUnlockedDays ?? DEFAULT_KEEP_UNLOCKED_DAYS, askAgainMinutes: settings.askAgainMinutes ?? DEFAULT_ASK_AGAIN_MINUTES };

export const settingsOf = (doc: VaultDocument): KeyringSettings => withDefaults(doc.settings);

const DAY_MS = 86_400_000;
const MINUTE = 60_000;

/** How long an unlock is kept across restarts under `settings`, in ms: 0 where the person chose to lock after minutes. In Comfort it does not end. */
export const keptUnlockMs = (settings: KeyringSettings): number => (settings.posture === "comfort" ? FOR_GOOD_DAYS : (settings.keepUnlockedDays ?? DEFAULT_KEEP_UNLOCKED_DAYS)) * DAY_MS;

/** How long a yes to one password stands for that password again, in ms. */
export const askAgainMs = (settings: KeyringSettings): number => (settings.askAgainMinutes ?? DEFAULT_ASK_AGAIN_MINUTES) * MINUTE;

export const liveEntries = (doc: VaultDocument): StoredEntry[] => Object.values(doc.entries).filter((entry) => entry.deleted !== true);

export const withEntry = (doc: VaultDocument, entry: StoredEntry): VaultDocument => ({ ...doc, entries: { ...doc.entries, [entry.name]: entry } });

export const entryInfoOf = (entry: StoredEntry): EntryInfo => {
    const info: EntryInfo = { name: entry.name, ...entry.rules, source: entry.source, shares: entry.shares, createdAt: entry.createdAt, updatedAt: entry.updatedAt };
    if (entry.backend !== undefined) {
        info.backend = entry.backend;
    }
    if (entry.captured !== undefined) {
        info.captured = entry.captured;
    }
    if (entry.fresh === true) {
        info.fresh = true;
    }
    if (entry.unverified === true) {
        info.unverified = true;
    }
    if (entry.lastUsedAt !== undefined) {
        info.lastUsedAt = entry.lastUsedAt;
    }
    if ((entry.history?.length ?? 0) > 0) {
        info.versions = entry.history?.length;
    }
    return info;
};

// What a capture, a need or a fill compares an entry by.
export const candidateOf = (entry: EntryInfo): CaptureCandidate & { readonly name: string } => ({
    name: entry.name,
    rules: { programs: entry.programs, packages: entry.packages, hosts: entry.hosts, askpass: entry.askpass },
    username: entry.username,
    title: entry.title,
});

// What the person knows an entry by, as the Passwords app lists it ("example.com", not "TEST_EXAMPLE"): every prompt
// names it so, polkit's dialog included, where the reference name read as raw text (2026-12-04).
export const titleOf = (entry: EntryInfo): string => entryTitle(entry);

// A place in a prompt's words: "github.com", "ssh radar@build-01".
export const placeWords = (origin: KeyringOrigin): string => titleForOrigin(origin);

// An entry seen to work: used just now, no longer waiting to be proved, nor marked failed.
export const usedEntry = (entry: StoredEntry, now: number): StoredEntry => {
    const { unverified: _unverified, failed: _failed, ...rest } = entry;
    return { ...rest, lastUsedAt: now };
};

// Weak: shorter than 12 characters, or drawn from one kind of character; reused: the same value in another entry.
const CHARSETS = [/[a-z]/u, /[A-Z]/u, /[0-9]/u, /[^A-Za-z0-9]/u];
const isWeak = (value: string): boolean => value.length < 12 || CHARSETS.filter((set) => set.test(value)).length < 2;

export const healthOf = (entries: readonly StoredEntry[]): Map<string, { weak: boolean; reused: boolean }> => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
        if (entry.value !== undefined) {
            counts.set(entry.value, (counts.get(entry.value) ?? 0) + 1);
        }
    }
    const health = new Map<string, { weak: boolean; reused: boolean }>();
    for (const entry of entries) {
        if (entry.value !== undefined && entry.rules.kind === "password") {
            health.set(entry.name, { weak: isWeak(entry.value), reused: (counts.get(entry.value) ?? 0) > 1 });
        }
    }
    return health;
};
