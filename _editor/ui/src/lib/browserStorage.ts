// Storage is optional and never throws: unreadable values are absent, failed writes are dropped, and in-memory state wins.
// deviceKey survives sign-out; accountKey/accountKeys and sandboxKeys (<prefix><sandboxId>) are cleared on sign-out.
// Non-storage state (IndexedDB mirrors, module caches) registers with onAccountCleared; clearAccountStorage clears it too.
//
// EVERY SETTING IS THE ACCOUNT'S (settingKey/settingKeys, and every key under `ui-`, the preferences' namespace): kept in
// the signed-in account's drawer, so two accounts on one browser never share a toggle, and kept there across sign-out,
// so signing back in finds them as they were. Only deleting the account removes them (`clearAccountStorage` with
// `settings`). A key under `ui-` that is a fact about the browser rather than anyone's choice is declared with
// deviceKey, which outranks the namespace.
//
// EACH ACCOUNT HAS A DRAWER OF ITS OWN. A browser can be signed in to several accounts at once, one of them active, and a
// page is drawn for exactly one of them for its whole life (the editor's lib/accounts/accountBoundary.ts). An account key
// is stored inside that account's partition, `intentic@<accountId>/<key>`, so switching to another account and back
// finds the first one's open sandbox, drafts and credentials as it left them, and no account ever reads another's: a
// daemon session or a Google token is the account's own, and a sandbox both can open would otherwise hand one person's
// to the other. Which partition is open is read from a device key on first use, before the page knows who is signed in,
// since stores read their keys at import; the boundary opens another one and reloads the page when that was wrong.
// Callers never see a partition: they read and write the same names as before, and `storedKeys` lists only the open
// account's keys beside the device's. With no partition open (nobody signed in yet), account keys sit unprefixed as
// they always did, and the first account opened afterwards adopts them.

/** Whatever JSON.parse can hand back: what a stored value is before its schema has read it. */
export type StoredJsonValue = string | number | boolean | null | readonly StoredJsonValue[] | { readonly [key: string]: StoredJsonValue };

/** What a stored JSON value must look like; a zod schema is one, and the kit takes no dependency on zod to say so. */
export interface StoredSchema<T> {
    readonly safeParse: (input: StoredJsonValue) => { readonly success: true; readonly data: T } | { readonly success: false };
}

/** `local` outlives the tab; `session` is this tab's own and survives only its reloads. */
export type StorageArea = `local` | `session`;

const area = (which: StorageArea): Storage | undefined => {
    try {
        return which === `local` ? globalThis.localStorage : globalThis.sessionStorage;
    } catch {
        // naming the storage global throws where site data is off; no storage is the answer.
        return undefined;
    }
};

// The raw primitives, on the name as stored.
const rawValue = (key: string, which: StorageArea): string | undefined => {
    try {
        return area(which)?.getItem(key) ?? undefined;
    } catch {
        // a read storage refuses is a value never stored, the same answer as absent.
        return undefined;
    }
};

const rawStore = (key: string, value: string, which: StorageArea): void => {
    try {
        area(which)?.setItem(key, value);
    } catch {
        // off or over quota: the write is dropped and the caller's in-memory value holds for the window.
    }
};

const rawRemove = (key: string, which: StorageArea): void => {
    try {
        area(which)?.removeItem(key);
    } catch {
        // a removal storage refuses leaves absence, which is already the caller's in-memory state.
    }
};

const rawKeys = (which: StorageArea): readonly string[] => {
    try {
        const storage = area(which);
        if (storage === undefined) {
            return [];
        }
        const keys: string[] = [];
        for (let index = 0; index < storage.length; index += 1) {
            const key = storage.key(index);
            if (key !== null) {
                keys.push(key);
            }
        }
        return keys;
    } catch {
        // storage that refuses to list holds nothing this window can reach.
        return [];
    }
};

/** Reads a setting before startup can adopt its browser-wide copy. A page may need to distinguish that copy from an account choice. */
export const peekSetting = (key: string): { readonly value: string | undefined; readonly fromAccount: boolean } => {
    const name = physicalKey(key);
    const value = rawValue(name, `local`);
    if (name !== key && value === undefined && isSettingKey(key)) {
        return { value: rawValue(key, `local`), fromAccount: false };
    }
    return { value, fromAccount: name !== key && value !== undefined };
};

export const storedValue = (key: string, which: StorageArea = `local`): string | undefined => {
    if (isSettingKey(key)) {
        adoptBrowserValue(key, which);
    }
    return rawValue(physicalKey(key), which);
};

// A setting written into an open drawer leaves no browser-wide copy behind (one kept from before settings were the
// account's, or chosen signed out): read later, after this one was removed, it would come back as the account's.
const dropBrowserCopy = (key: string, which: StorageArea): void => {
    if (accountPartition() !== undefined && isSettingKey(key)) {
        rawRemove(key, which);
    }
};

/** Keeps nothing where storage is off or full, or for an account key once this page's account has gone (`sealAccountWrites`). */
export const storeValue = (key: string, value: string, which: StorageArea = `local`): void => {
    if (sealed && isAccountKey(key)) {
        return;
    }
    rawStore(physicalKey(key), value, which);
    dropBrowserCopy(key, which);
};

export const removeStoredValue = (key: string, which: StorageArea = `local`): void => {
    rawRemove(physicalKey(key), which);
    dropBrowserCopy(key, which);
};

/** The keys under `prefix` this page can reach: the device's, and the open account's by the names they were stored under. */
export const storedKeys = (prefix: string, which: StorageArea = `local`): readonly string[] => {
    const open = accountPartition();
    const drawer = open === undefined ? undefined : partitionPrefix(open);
    return rawKeys(which).flatMap((key) => {
        if (key.startsWith(PARTITION_MARK)) {
            const name = drawer !== undefined && key.startsWith(drawer) ? key.slice(drawer.length) : undefined;
            return name !== undefined && name.startsWith(prefix) ? [name] : [];
        }
        // An unprefixed account key while a partition is open is one no account has adopted: nobody's, so not listed.
        if (drawer !== undefined && isAccountKey(key)) {
            return [];
        }
        return key.startsWith(prefix) ? [key] : [];
    });
};

/** A stored JSON value of the given shape; bad JSON, a value of another shape, or nothing at all read as `undefined`. */
export const storedJson = <T>(key: string, schema: StoredSchema<T>, which: StorageArea = `local`): T | undefined => {
    const raw = storedValue(key, which);
    if (raw === undefined) {
        return undefined;
    }
    try {
        // SAFETY: JSON.parse hands back only JSON values; the schema decides what they mean.
        const parsed = schema.safeParse(JSON.parse(raw) as StoredJsonValue);
        return parsed.success ? parsed.data : undefined;
    } catch {
        // text that is not JSON is no value, the same answer as one of the wrong shape.
        return undefined;
    }
};

/** Stores a value as JSON; a value JSON cannot hold (a cycle) is dropped like a write storage refused. */
export const storeJson = <T>(key: string, value: T, which: StorageArea = `local`): void => {
    let raw: string;
    try {
        raw = JSON.stringify(value);
    } catch {
        // a value JSON cannot hold (a cycle) is dropped like a write storage refused.
        return;
    }
    storeValue(key, raw, which);
};

// ---- scopes ----

/**
 * Forgets what an account left in one place that is not a storage key. Told which account: an id is one account's drawer
 * (its partition, `accountPartition()` when it was open); `undefined` is every account this browser holds.
 */
export type AccountClearer = (account: string | undefined) => void | Promise<void>;

// the account's exact keys, declared once each at import
const accountExact = new Set<string>();
// the account's key families, by prefix
const accountPrefixes = new Set<string>();
// what the account left outside storage keys, each told to forget it
const accountClearers = new Set<AccountClearer>();
// the browser's own keys, declared once each at import; they outrank the settings' namespace
const deviceExact = new Set<string>();
// the account's settings, by exact name and by prefix: in its drawer, and kept across sign-out
const settingExact = new Set<string>();
const settingPrefixes = new Set<string>();

/** Where preferences live (@intentic/ui/preference): every key under it is a setting, the signed-in account's own. */
export const SETTINGS_PREFIX = `ui-`;
settingPrefixes.add(SETTINGS_PREFIX);

/**
 * A key that belongs to this browser rather than to whoever is signed in; it is kept across sign-out. Never a setting a
 * person chose: those are the account's (settingKey). Declared before anything reads it, since a `ui-` name is a
 * setting until this says otherwise.
 */
export const deviceKey = (name: string): string => {
    deviceExact.add(name);
    return name;
};

/** One setting the signed-in account chose: kept in its drawer across sign-out, and gone only with the account. */
export const settingKey = (name: string): string => {
    settingExact.add(name);
    return name;
};

/** A family of settings, `<prefix><parts joined by .>`, each the signed-in account's as settingKey's is. */
export const settingKeys = (prefix: string): ((...parts: readonly string[]) => string) => {
    settingPrefixes.add(prefix);
    return (...parts) => `${prefix}${parts.join(`.`)}`;
};

/** One key the signed-in account owns; sign-out removes it. */
export const accountKey = (name: string): string => {
    accountExact.add(name);
    return name;
};

/** A family of keys the account owns, `<prefix><parts joined by .>`; sign-out removes every key under the prefix. */
export const accountKeys = (prefix: string): ((...parts: readonly string[]) => string) => {
    accountPrefixes.add(prefix);
    return (...parts) => `${prefix}${parts.join(`.`)}`;
};

/** One sandbox's keys, `<prefix><sandboxId>`: the account's, since the account is how its sandboxes are reached. */
export const sandboxKeys = (prefix: string): ((sandboxId: string) => string) => {
    const keyOf = accountKeys(prefix);
    return (sandboxId) => keyOf(sandboxId);
};

/** Whether this key is a setting: the account's, but kept across sign-out. A key declared the account's to forget is not one. */
export const isSettingKey = (key: string): boolean =>
    !deviceExact.has(key) && !accountExact.has(key) && (settingExact.has(key) || [...settingPrefixes].some((prefix) => key.startsWith(prefix)));

/** Whether this key is the signed-in account's, kept in its drawer: everything it may forget at sign-out, and its settings. */
export const isAccountKey = (key: string): boolean =>
    !deviceExact.has(key) && (accountExact.has(key) || [...accountPrefixes].some((prefix) => key.startsWith(prefix)) || isSettingKey(key));

/** Something the account left outside a storage key (an IndexedDB mirror, an in-memory copy); returns its removal. */
export const onAccountCleared = (clear: AccountClearer): (() => void) => {
    accountClearers.add(clear);
    return () => accountClearers.delete(clear);
};

/* ---- partitions: one drawer per account ---- */

// Every partitioned key begins with this, then the account id and a slash: `intentic@<id>/intentic.chatTabs.<sandbox>`.
const PARTITION_MARK = `intentic@`;
// Which account's drawer this browser opens, read by every page before it knows who is signed in. A device key: it is
// about which account the browser is on, not anything an account holds.
export const ACCOUNT_POINTER_KEY = deviceKey(`intentic.signedInAs`);

// An id goes into a key as itself where it is plain (Better Auth's are), escaped otherwise, so no id can reach past its
// slash into another's drawer.
const partitionPrefix = (account: string): string => `${PARTITION_MARK}${/^[\w-]+$/u.test(account) ? account : encodeURIComponent(account)}/`;

// the drawer this page reads and writes, fixed for its life once read (a change is a reload)
let opened: { readonly account: string | undefined } | undefined;
// whether this page's account has gone from it, so what it still writes on its way out (a snapshot on
// `pagehide`, a debounced draft) cannot put back what was just cleared, or land in a drawer that is no longer its
let sealed = false;

/**
 * This page writes no more account keys until a drawer is opened again: its account has gone (signed out, or the browser
 * moved to another account) and the page is on its way out or about to be refilled. Reads and device keys go on.
 */
export const sealAccountWrites = (): void => {
    sealed = true;
};

/** The account whose partition is open, read from the pointer on first use; undefined while nobody's is. */
export const accountPartition = (): string | undefined => {
    opened ??= { account: rawValue(ACCOUNT_POINTER_KEY, `local`) };
    return opened.account;
};

// Where a key is stored: an account key inside the open drawer, anything else under its own name.
const physicalKey = (key: string): string => {
    if (!isAccountKey(key)) {
        return key;
    }
    const open = accountPartition();
    return open === undefined ? key : `${partitionPrefix(open)}${key}`;
};

// The keys of one drawer as stored, in one area.
const drawerKeys = (account: string, which: StorageArea): readonly string[] => {
    const drawer = partitionPrefix(account);
    return rawKeys(which).filter((key) => key.startsWith(drawer));
};

// Account keys no drawer holds: from before partitions, or written while nobody was signed in.
const unadopted = (which: StorageArea): readonly string[] => rawKeys(which).filter((key) => !key.startsWith(PARTITION_MARK) && isAccountKey(key));

export interface OpenedPartition {
    /** Whether this page may already hold another drawer's values (or values the drawer it opened did not hold): reload it. */
    readonly stale: boolean;
}

/**
 * Opens one account's drawer for this page and points the browser at it (`undefined`: nobody's). Account keys no drawer
 * holds are adopted into it, never over a value it already has. Says whether what this page already read came from
 * somewhere else, which only a reload can put right: the stores that read at import kept it.
 */
export const openAccountPartition = (account: string | undefined): OpenedPartition => {
    const before = accountPartition();
    sealed = false;
    if (account === undefined) {
        rawRemove(ACCOUNT_POINTER_KEY, `local`);
    } else {
        rawStore(ACCOUNT_POINTER_KEY, account, `local`);
    }
    if (before === account) {
        return { stale: false };
    }
    let heldAlready = false;
    if (account !== undefined) {
        const drawer = partitionPrefix(account);
        for (const which of [`local`, `session`] as const) {
            heldAlready ||= drawerKeys(account, which).length > 0;
            for (const key of unadopted(which)) {
                const value = rawValue(key, which);
                if (value !== undefined && rawValue(`${drawer}${key}`, which) === undefined) {
                    rawStore(`${drawer}${key}`, value, which);
                }
                rawRemove(key, which);
            }
        }
    }
    opened = { account };
    // From nobody's to a drawer that held nothing, what was read is exactly what was adopted: nothing to put right.
    return { stale: before !== undefined || heldAlready };
};

/**
 * The name a key as stored (a `storage` event's) goes by in this page: an account key in the open drawer by its own name,
 * anything outside every drawer as itself, and undefined for a key in another account's drawer, which is nothing here.
 */
export const storedName = (stored: string): string | undefined => {
    if (!stored.startsWith(PARTITION_MARK)) {
        return stored;
    }
    const open = accountPartition();
    const drawer = open === undefined ? undefined : partitionPrefix(open);
    return drawer !== undefined && stored.startsWith(drawer) ? stored.slice(drawer.length) : undefined;
};

/**
 * Takes into the open drawer what an account key held while it was still the whole browser's (a key that became the
 * account's in a later release): its value moves in unless the drawer already holds one, and the browser-wide copy goes
 * either way, being nobody's now. Nothing to do with no drawer open, where an account key is stored under its own name.
 */
export const adoptBrowserValue = (key: string, which: StorageArea = `local`): void => {
    const open = accountPartition();
    if (open === undefined || sealed || !isAccountKey(key)) {
        return;
    }
    const value = rawValue(key, which);
    if (value === undefined) {
        return;
    }
    const inDrawer = `${partitionPrefix(open)}${key}`;
    if (rawValue(inDrawer, which) === undefined) {
        rawStore(inDrawer, value, which);
    }
    rawRemove(key, which);
};

// Runs every clearer on its own: one that throws or rejects leaves the rest to run.
const runClearers = async (account: string | undefined): Promise<void> => {
    await Promise.allSettled([...accountClearers].map(async (clear) => clear(account)));
};

// The name a stored key goes by, whichever drawer holds it.
const nameOf = (stored: string): string => {
    if (!stored.startsWith(PARTITION_MARK)) {
        return stored;
    }
    const slash = stored.indexOf(`/`);
    return slash === -1 ? stored : stored.slice(slash + 1);
};

/** What a clear forgets: everything the account left (`settings: true`, the account is gone), or all but its settings. */
export interface ClearOptions {
    readonly settings?: boolean;
}

// Whether a clear takes this stored key: a setting stays unless the account itself is going.
const cleared = (stored: string, { settings = false }: ClearOptions): boolean => settings || !isSettingKey(nameOf(stored));

/**
 * Removes one account's keys from both storage areas (the open account's by default) with any no drawer holds, and runs
 * every registered clearer for it, each on its own: one that throws or rejects leaves the rest to run. Device keys and
 * other accounts' drawers stay, and so do the account's settings unless `settings` says the account itself is going.
 */
export const clearAccountStorage = async (account: string | undefined = accountPartition(), options: ClearOptions = {}): Promise<void> => {
    for (const which of [`local`, `session`] as const) {
        // What no drawer holds is nobody's: its settings (chosen signed out) wait for the next account in either way.
        const keys = [
            ...(account === undefined ? [] : drawerKeys(account, which).filter((key) => cleared(key, options))),
            ...unadopted(which).filter((key) => cleared(key, {})),
        ];
        for (const key of keys) {
            rawRemove(key, which);
        }
    }
    await runClearers(account);
};

/**
 * Removes every account's keys, every drawer and every clearer's copy: the browser keeps only what is the device's, and
 * each account's settings, in its own drawer for when it signs in again.
 */
export const clearEveryAccountStorage = async (): Promise<void> => {
    for (const which of [`local`, `session`] as const) {
        for (const key of rawKeys(which).filter((name) => name.startsWith(PARTITION_MARK) || isAccountKey(name))) {
            if (cleared(key, {})) {
                rawRemove(key, which);
            }
        }
    }
    await runClearers(undefined);
};

/** For tests: forget which drawer was read, so the next use reads the pointer again. */
export const resetAccountPartitionForTests = (): void => {
    opened = undefined;
    sealed = false;
};
