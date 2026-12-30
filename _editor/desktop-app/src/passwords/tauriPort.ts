import { t } from "@intentic/ui/i18n";
import {
    ACCESS_OF_MODE,
    type ActivityLine,
    categoryOf,
    type FixStep,
    MODE_OF_ACCESS,
    type PasswordItem,
    type PasswordRequest,
    type PasswordsPort,
    type SandboxRef,
    type StatusFix,
    type VaultPlatform,
    type VaultStatus,
} from "@intentic/ext-passwords/app";
import { entryTitle, originsOfRules, REMEMBER_NOTHING } from "@intentic/sandbox-contract/policy/keyring-origins";
import { isBehind } from "@intentic/sandbox-contract/state/versions";
import { deviceStatus } from "../desktop";
import { pollPasswordEvents } from "./tauriEvents";
import {
    type KeyringActivityLine,
    type KeyringEntry,
    KeyringRefusal,
    type KeyringStatus,
    keyringApp,
    keyringList,
    keyringLock,
    keyringRemove,
    keyringReset,
    keyringSaveRecovery,
    keyringSetup,
    keyringShare,
    keyringStart,
    keyringStatus,
    keyringUnlock,
    keyringUnshare,
    keyringUpgrade,
} from "./keyringCommands";

// THE PASSWORDS APP'S PORT ON THIS COMPUTER: the app (@intentic/ext-passwords/app) over `intentic-machine keyring`,
// through the app's Tauri commands (desktop.ts, src-tauri/src/keyring.rs). Everything is managed here, where the vault
// is: scope "computer". The keyring's own shapes become the app's here and nowhere else: an entry's rules its "Works
// on" places, a share's mode its access level, a link id its sandbox's name.

/** This computer's links to sandboxes, its name and the agent's version, as the machine agent reports them. Read at most once every 30 s. */
interface Here {
    readonly computer: string;
    readonly links: readonly { readonly sandboxUrl: string; readonly id: string }[];
    /** The machine agent's release, which `keyring upgrade` moves the keyring to; undefined when the agent did not answer. */
    readonly agent?: string | undefined;
}

const HERE_MS = 30_000;

/**
 * What a person calls a sandbox from its address: its host's first label without the id the platform appends,
 * `intentic-dev` of intentic-dev-2c8eb2c5b3a5.intentic.app.
 */
const sandboxLabel = (url: string): string => {
    try {
        return (new URL(url).hostname.split(`.`)[0] ?? url).replace(/-[0-9a-f]{12}$/u, ``);
    } catch {
        // a link id or an address out of shape is named as it was written
        return url;
    }
};

/** One entry as the app draws it. Pure. */
export const itemOf = (entry: KeyringEntry, sandboxOf: (sandbox: string) => SandboxRef): PasswordItem => {
    const origins = originsOfRules(entry);
    return {
        name: entry.name,
        title: entryTitle(entry),
        kind: entry.kind,
        category: categoryOf(origins, entry.kind),
        username: entry.username,
        origins,
        captured: entry.captured,
        fresh: entry.fresh === true,
        unverified: entry.unverified === true,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        lastUsedAt: entry.lastUsedAt,
        versions: entry.versions ?? 0,
        health: entry.health,
        backend: entry.backend?.backend,
        anyField: entry.anyField,
        ownerOnly: entry.ownerOnly,
        note: entry.note,
        access: entry.shares.map((share) => ({ sandbox: sandboxOf(share.sandbox), level: ACCESS_OF_MODE[share.mode], since: share.sharedAt })),
    };
};

/**
 * `keyring upgrade` as the app's fix, with the stages the agent reports drawn for the person: an update asks the running
 * keyring first; a repair cannot (its service is what is silent), so that stage is left out. Pure.
 */
const upgradeFix = (kind: `update` | `repair`, platform: NonNullable<KeyringStatus[`support`]>[`platform`] | undefined): StatusFix => {
    const steps: FixStep[] = [{ id: `download`, label: t(`desktop.passwords.steps.download`) }];
    if (kind === `update`) {
        steps.push({ id: `consent`, label: t(`desktop.passwords.steps.consent`), hint: t(`desktop.passwords.steps.consentHint`) });
    }
    steps.push(
        { id: `install`, label: t(`desktop.passwords.steps.install`), hint: platform === `linux` ? t(`desktop.passwords.steps.installHintLinux`) : t(`desktop.passwords.steps.installHintWindows`) },
        { id: `start`, label: t(`desktop.passwords.steps.start`) },
    );
    return {
        label: kind === `update` ? t(`desktop.passwords.update`) : t(`desktop.passwords.repair`),
        doing: kind === `update` ? t(`desktop.passwords.updating`) : t(`desktop.passwords.repairing`),
        steps,
        run: async (onStep) => await keyringUpgrade(onStep),
    };
};

// The computer's system as the app words itself for it: Linux is one thing, and Intentic OS, whose own part Passwords is, another.
const platformOf = (support: KeyringStatus[`support`]): VaultPlatform | undefined => (support?.builtIn === true ? `intentic-os` : support?.platform);

/** The machine's status as the app's. Pure, so each state is a test. */
export const vaultOf = (status: KeyringStatus | undefined, computer: string, rememberAsked: boolean, agent?: string): VaultStatus => {
    if (status === undefined) {
        return { kind: `unavailable`, reason: t(`desktop.passwords.noAgent`) };
    }
    // Set up, and its service silent: the vault is there and nothing reaches it, which an update's reinstall repairs.
    // Read before `setUp`, which a silent service cannot say.
    if (status.serviceDown === true) {
        return { kind: `unavailable`, reason: t(`desktop.passwords.serviceDown`), fix: upgradeFix(`repair`, status.support?.platform) };
    }
    // Its service installed and the helper in front of it silent: whether it is set up is unknown, and "turn on" would
    // read as starting over. Starting the helper is the way back, with no prompt unless the service needs repair.
    if (status.serviceInstalled === true && !status.running) {
        return { kind: `unavailable`, reason: t(`desktop.passwords.helperDown`), fix: { label: t(`desktop.passwords.start`), doing: t(`desktop.passwords.starting`), run: keyringStart } };
    }
    if (status.setUp && status.state !== undefined) {
        // The keyring moves only through its own update, at its person's word, so one that still understands the app
        // stays on whatever it was. (2026-12-05) rog's stayed on 1.436.0 while the agent went to 1.438.1, failing to turn
        // on Windows Hello with a bug 1.437.0 fixed, and was offered nothing: a release behind the agent's is offered too.
        const builtIn = status.support?.builtIn === true;
        // One that is a part of the system moves with the system.
        const behind = !builtIn && isBehind(status.state.version, agent);
        return {
            kind: `ready`,
            locked: status.state.locked,
            unlockedUntil: status.state.unlockedUntil,
            unlock: status.state.unlock,
            pendingCaptures: status.state.pendingCaptures ?? 0,
            remember: status.state.remember ?? REMEMBER_NOTHING,
            // On Intentic OS it remembers from its first day, so there is nothing to ask.
            rememberAsked: rememberAsked || builtIn,
            computer,
            platform: platformOf(status.support),
            posture: status.state.posture,
            helloAddable: status.state.helloAddable === true,
            masterPassword: status.state.masterPassword,
            // A keyring from before the passphrase (2026-11-09) says nothing of one and cannot keep one: its update is
            // the way to it, offered in Settings where the passphrase would be. One behind the agent is offered it too.
            keyringUpdate:
                !builtIn && (status.state.masterPassword === undefined || behind)
                    ? { version: status.state.version, available: behind ? agent : undefined, fix: upgradeFix(`update`, status.support?.platform) }
                    : undefined,
            recentlyDeleted: status.state.recentlyDeleted,
        };
    }
    if (status.setUp) {
        return { kind: `unavailable`, reason: t(`desktop.passwords.notRunning`) };
    }
    // A computer that cannot keep a vault is told so, rather than shown a setup whose button does nothing. An agent from
    // before the protected vault says nothing of whether one can be made here: it cannot make one.
    if (status.support?.canSetUp !== true) {
        return { kind: `unavailable`, reason: status.support?.why ?? t(`desktop.passwords.oldAgent`) };
    }
    return { kind: `not-set-up`, hello: status.support.hello, computer, platform: platformOf(status.support) };
};

// The vault's agents' requests, as the app's Requests view lists them.
const readRequests = async (): Promise<readonly PasswordRequest[]> => {
    const { pending } = await keyringApp(`needs`, {});
    return pending.map((need) => ({
        id: need.id,
        sandbox: { url: need.sandbox, label: sandboxLabel(need.sandbox) },
        origin: need.need.origin,
        username: need.need.username,
        detail: need.need.detail,
        at: need.at,
        matches: need.matches,
    }));
};

const lineOf = (line: KeyringActivityLine): ActivityLine => ({
    at: line.at,
    op: line.op,
    outcome: line.outcome,
    name: line.secret,
    sandbox: line.sandbox === undefined ? undefined : { url: line.sandbox, label: sandboxLabel(line.sandbox) },
    program: line.program,
    target: line.target,
    asked: line.asked,
});

// This computer's name and the sandboxes linked to it, read from the machine agent's status at most once per HERE_MS.
const hereReader = (): (() => Promise<Here>) => {
    let here: { at: number; read: Promise<Here> } | undefined;
    return () => {
        if (here === undefined || Date.now() - here.at > HERE_MS) {
            here = {
                at: Date.now(),
                read: deviceStatus().then(
                    (status) => ({ computer: status?.sync.hostname ?? ``, links: status?.device.links ?? [], agent: status?.version }),
                    () => ({ computer: ``, links: [] }),
                ),
            };
        }
        return here.read;
    };
};

// A share names its sandbox by address or by link id; either way the app is told its address and its name.
const sandboxOfWith =
    (links: Here[`links`]) =>
    (sandbox: string): SandboxRef => {
        const url = links.find((link) => link.id === sandbox)?.sandboxUrl ?? sandbox;
        return { url, label: sandboxLabel(url) };
    };

const readStatus = async (readHere: () => Promise<Here>): Promise<VaultStatus> => {
    const where = readHere();
    let read: KeyringStatus | undefined;
    try {
        read = await keyringStatus();
    } catch (failure) {
        if (failure instanceof KeyringRefusal && failure.code === `agent-too-old`) {
            return { kind: `unavailable`, reason: t(`desktop.passwords.oldAgent`) };
        }
        throw failure;
    }
    // The keyring updates only at its person's word, separately from the app and machine agent. Probe the app's
    // protocol before declaring it ready: a pre-Passwords keyring knows `state` and `list`, but rejects `needs`.
    let asked = true;
    if (read?.setUp && read.state !== undefined) {
        try {
            asked = (await keyringApp(`settings`, {})).settings.rememberAskedAt !== undefined;
        } catch (failure) {
            if (failure instanceof KeyringRefusal && failure.code === `bad-grant`) {
                return {
                    kind: `unavailable`,
                    reason: t(`desktop.passwords.needsUpdate`, { version: read.state.version }),
                    fix: read.support?.builtIn === true ? undefined : upgradeFix(`update`, read.support?.platform),
                };
            }
            throw failure;
        }
    }
    const here = await where;
    return vaultOf(read, here.computer, asked, here.agent);
};

// An agent from before Firefox could be read straight from its profile answers the verb with no line of JSON, and one
// that cannot find Firefox lists none: either way the import offers a file alone.
const readFirefoxProfiles: NonNullable<PasswordsPort[`firefoxProfiles`]> = async () => {
    try {
        const { profiles } = await keyringApp(`firefox-profiles`, {});
        return profiles.map((profile) => ({ id: profile.path, name: profile.name, default: profile.default, logins: profile.logins, primaryPassword: profile.primaryPassword }));
    } catch {
        // no Firefox to read is the file picker alone, which the panel shows anyway
        return [];
    }
};

// The keyring's `primary-password` refusal is the app's question, asked in its own words; every other is said as it is.
const importFirefoxProfile: NonNullable<PasswordsPort[`importFirefox`]> = async (profile, primaryPassword) => {
    try {
        return await keyringApp(`import-firefox`, primaryPassword === undefined ? { profile } : { profile, primaryPassword });
    } catch (failure) {
        if (failure instanceof KeyringRefusal && failure.code === `primary-password`) {
            return { primaryPassword: primaryPassword === undefined ? `needed` : `wrong` };
        }
        throw failure;
    }
};

// An agent from before browsers were counted refuses the verb: nothing is offered by name, as with no browser at all.
const readStores: NonNullable<PasswordsPort[`stores`]> = async () => {
    try {
        return (await keyringApp(`stores`, {})).stores;
    } catch {
        // no browser counted leaves the import's file picker and Firefox, which are there anyway
        return [];
    }
};

// How long each look into Downloads waits there before the app looks at `signal` again: the agent starts once per look.
const FIND_WAIT_SECONDS = 10;

/** `work`, or `signal`'s reason as soon as it aborts: a look into Downloads under way is left to end on its own, unread. */
const unlessAborted = async <T>(signal: AbortSignal, work: Promise<T>): Promise<T> => {
    signal.throwIfAborted();
    let stop: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener(`abort`, stop, { once: true });
    });
    try {
        return await Promise.race([work, aborted]);
    } finally {
        if (stop !== undefined) {
            signal.removeEventListener(`abort`, stop);
        }
    }
};

/**
 * A browser's export brought in: its profile opened, Downloads looked at until the CSV saved from its password page is
 * there, then that file read, deleted and sealed by the agent (`import-export`), whose answer says what came of each.
 */
const bringInStore: NonNullable<PasswordsPort[`bringIn`]> = async (store, { signal, onOpened, onFound }) => {
    const opened = await unlessAborted(signal, keyringApp(`open-export`, { store }));
    onOpened?.({ opened: opened.opened, folders: opened.folders });
    let file: string | undefined;
    while (file === undefined) {
        file = (await unlessAborted(signal, keyringApp(`find-export`, { store, since: opened.since, waitSeconds: FIND_WAIT_SECONDS }))).file;
    }
    signal.throwIfAborted();
    onFound?.(file);
    const taken = await keyringApp(`import-export`, { store, since: opened.since });
    const result = taken.refused === undefined ? { saved: taken.saved ?? 0, updated: taken.updated ?? 0, unchanged: taken.unchanged ?? 0, skipped: taken.skipped ?? 0 } : undefined;
    return { file: taken.file, deleted: taken.deleted, deleteFailed: taken.deleteFailed, refused: taken.refused, result };
};

const revealValue: PasswordsPort[`reveal`] = (name, version) => keyringApp(`reveal`, version === undefined ? { name } : { name, version });

// Only the fields the app changed go to the keyring, and a value only when one was typed.
const editEntry: PasswordsPort[`edit`] = async (name, patch) => {
    const { value, ...rest } = patch;
    const fields = Object.fromEntries(Object.entries(rest).filter(([, given]) => given !== undefined));
    await keyringApp(`edit`, value === undefined ? { name, patch: fields } : { name, patch: fields, value });
};

// Off is no share at all; the other three are the keyring's share modes.
const setAccessFor: PasswordsPort[`setAccess`] = (name, sandbox, level) => (level === `off` ? keyringUnshare(name, sandbox) : keyringShare(name, sandbox, MODE_OF_ACCESS[level]));

const readActivity: PasswordsPort[`activity`] = async (name) => (await keyringApp(`activity`, name === undefined ? {} : { name })).lines.map(lineOf);

export const tauriPasswordsPort = (): PasswordsPort => {
    const readHere = hereReader();
    let titles = new Map<string, string>();
    const list = async (): Promise<readonly PasswordItem[]> => {
        const [entries, { links }] = await Promise.all([keyringList(), readHere()]);
        const items = entries.map((entry) => itemOf(entry, sandboxOfWith(links)));
        titles = new Map(items.map((item) => [item.name, item.title]));
        return items;
    };
    // One just saved is in no list read before it.
    const titleOf = async (name: string): Promise<string | undefined> => {
        if (!titles.has(name)) {
            // without a list the toast says the name
            await list().catch(() => undefined);
        }
        return titles.get(name);
    };
    return {
        status: () => readStatus(readHere),
        list,
        sandboxes: async () => (await readHere()).links.map((link) => ({ url: link.sandboxUrl, label: sandboxLabel(link.sandboxUrl) })),
        setUp: async ({ hello, passphrase }) => {
            const made = await keyringSetup(hello, passphrase);
            // Whether Hello was enrolled, so the first run can say when it was not and Settings can turn it on later.
            return { recoveryKey: made.recoveryKey, hello: made.state?.unlock.includes(`hello`) };
        },
        reset: async () => {
            await keyringReset();
        },
        saveRecoveryFile: (fileName, text) => keyringSaveRecovery(fileName, text),
        unlock: (minutes) => keyringUnlock(minutes),
        lock: () => keyringLock(),
        reveal: revealValue,
        copy: (name, field) => keyringApp(`copy`, { name, field }),
        add: async (draft) => ({ name: (await keyringApp(`save`, { title: draft.title, username: draft.username, value: draft.value, kind: draft.kind, origins: draft.origins, note: draft.note })).name }),
        edit: editEntry,
        remove: (name) => keyringRemove(name),
        recentlyDeleted: async () => {
            const [{ items }, { links }] = await Promise.all([keyringApp(`recently-deleted`, {}), readHere()]);
            return items.map((removed) => ({ item: itemOf(removed.entry, sandboxOfWith(links)), removedAt: removed.removedAt }));
        },
        undoRemove: async (name) => {
            await keyringApp(`undo-remove`, { name });
        },
        purge: async (name) => {
            await keyringApp(`purge`, name === undefined ? {} : { name });
        },
        addHello: async () => {
            await keyringApp(`add-hello`, {});
        },
        setMasterPassword: async (password) => {
            await keyringApp(`set-master-password`, { password });
        },
        removeMasterPassword: async () => {
            await keyringApp(`remove-master-password`, {});
        },
        setAccess: setAccessFor,
        history: async (name) => (await keyringApp(`history`, { name })).versions,
        restore: async (name, version) => {
            await keyringApp(`restore`, { name, version });
        },
        undo: async (name, at) => {
            await keyringApp(`undo`, { name, at });
        },
        seen: async (names) => {
            await keyringApp(`seen`, { names });
        },
        requests: readRequests,
        answer: async (id, answer, options) => {
            await keyringApp(`answer-need`, { id, answer, ...options });
        },
        activity: readActivity,
        settings: async () => (await keyringApp(`settings`, {})).settings,
        updateSettings: async (patch) => (await keyringApp(`set-settings`, { patch })).settings,
        sources: async () => (await keyringApp(`sources`, {})).sources,
        setUpSource: async (source) => {
            await keyringApp(`setup-source`, { source });
        },
        importRows: (rows, from) => keyringApp(`import`, { from, rows }),
        firefoxProfiles: readFirefoxProfiles,
        importFirefox: importFirefoxProfile,
        stores: readStores,
        bringIn: bringInStore,
        subscribe: (listener) => pollPasswordEvents(listener, { requests: readRequests, titleOf }),
    };
};
