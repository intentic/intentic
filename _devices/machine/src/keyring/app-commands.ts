import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { errorMessage } from "@intentic/base/errors";
import {
    askKeyring,
    browserStatusPath,
    type EntryPatch,
    findFirefoxProfiles,
    firefoxImportRows,
    inboxOf,
    keptBySystem,
    KeyringSettingsPatchSchema,
    type KeyringClientOptions,
    keyringPaths,
    type KeyringRequest,
    MASTER_PASSWORD_MIN,
    readBrowserStatuses,
    readFirefoxLogins,
    sealForKeyring,
    sealMasterPassword,
    SYSTEM_KEYRING,
} from "@intentic/keyring";
import { seal, type SealRecipient } from "@intentic/sandbox-contract/keyring-seal";
import { type CaptureCandidate, mergeRules, type OriginRules, rulesForOrigin } from "@intentic/sandbox-contract/policy/keyring-origins";
import { KEYRING_CAPTURE_BATCH_MAX, type KeyringCaptureItem, KeyringNeedAnswerSchema, KeyringOriginSchema, KeyringSecretNameSchema, type SealedBox } from "@intentic/sandbox-contract/schemas/keyring";
import { buildRouteMap, type CommandContext } from "@stricli/core";
import { z } from "zod";
import { buildCommand } from "../cli-ui.js";
import { keyringAnswer, type Refusal } from "./answer.js";
import { askpassStatus, installAskpass } from "./askpass.js";
import { browserSource } from "./browser-source.js";
import {
    type ChromiumProfile,
    chromiumProfiles,
    chromiumStoreId,
    createMissingCounter,
    exportFolders,
    exportLogins,
    findExportFile,
    openBrowser,
    readChromiumLogins,
    takeExportFile,
    waitForExportFile,
} from "./browser-stores.js";
import { KeyringCliError } from "./flags.js";
import { gitHelperStatus, installGitHelper } from "./git-helper.js";
import { installNativeHost, nativeHostStatus } from "./native-host-install.js";
import { pushKeyringChanged } from "./sandbox-push.js";

/* `intentic-machine keyring app <op> --json`: the Passwords app's verbs, as the desktop app calls them. Each reads ONE
   JSON object on stdin, never a value on its command line, and prints one JSON line (answer.ts). A value the app sends
   in (save, import, a request answered by typing it once, a new value in an edit) is sealed here to the vault's inbox
   key before it reaches the keyring's pipe, for `{ kind: "capture", via: "Passwords", at }` or, for an edit, the inbox
   purpose `keyring edit` uses. The keyring asks the person for whatever needs a yes. */

const pipe = (): KeyringClientOptions => ({ address: keyringPaths().address });
const ask = async <R extends KeyringRequest>(request: R): ReturnType<typeof askKeyring<R>> => await askKeyring(pipe(), request);

// An import of a few thousand rows is far more than one value: the cap is the keyring's own batch, generously.
const STDIN_MAX = 16 * 1024 * 1024;
const VIA = "Passwords";

// One JSON object on stdin, parsed with the verb's own schema.
const readRequest = async <T>(schema: z.ZodType<T>): Promise<T> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        const bytes = Buffer.from(chunk);
        size += bytes.byteLength;
        if (size > STDIN_MAX) {
            throw new KeyringCliError("usage", "What came on stdin is larger than any request the Passwords app sends.");
        }
        chunks.push(bytes);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    let result: ReturnType<typeof schema.safeParse>;
    try {
        result = schema.safeParse(JSON.parse(text === "" ? "{}" : text));
    } catch {
        throw new KeyringCliError("usage", "stdin did not hold one JSON object.");
    }
    if (!result.success) {
        throw new KeyringCliError("usage", `stdin's request is not one this verb reads: ${result.error.issues.map((issue) => `${issue.path.join(".") || "request"} ${issue.message}`).join("; ")}.`);
    }
    return result.data;
};

// The inbox key as `state` shows it, with its post-quantum half from a keyring that has one: what is sealed to it here
// is then hybrid (policy/keyring-seal.ts).
const inboxKey = async (): Promise<SealRecipient> => {
    const state = await ask({ op: "state" });
    if (!state.ok) {
        throw new KeyringCliError(state.code, state.refusal);
    }
    const inbox = state.setUp ? inboxOf(state.state.keys) : undefined;
    if (inbox === undefined) {
        throw new KeyringCliError("no-keyring", "Passwords is not set up on this computer yet.");
    }
    return inbox;
};

const sealedCapture = (inbox: SealRecipient, value: string, at: number): SealedBox => seal(inbox, value, { kind: "capture", via: VIA, at });

const value = z.string().min(1).max(32 * 1024);
const origins = z.array(KeyringOriginSchema).min(1).max(32);
const kind = z.enum(["password", "text"]);

/** Where an entry's origins put it, as the four rule lists an edit replaces. Pure. */
const originPatch = (list: readonly z.infer<typeof KeyringOriginSchema>[]): EntryPatch => {
    const rules = list.map(rulesForOrigin).reduce<OriginRules>((all, one) => mergeRules(all, one), { programs: [], packages: [], hosts: [], askpass: [] });
    return { programs: [...rules.programs], packages: [...rules.packages], hosts: [...rules.hosts], askpass: [...rules.askpass] };
};

// ---- the sources Passwords remembers from ----

const SOURCES = ["browser", "terminal", "apps", "phone", "sandbox"] as const;
type Source = (typeof SOURCES)[number];

export interface SourceState {
    readonly source: Source;
    readonly on: boolean;
    readonly ready: boolean;
    readonly available: boolean;
    readonly why?: string;
    readonly detail?: string;
    // What `setup-source` does for it, in words, when it needs doing.
    readonly asks?: string;
    // Set up, and still waiting on something only the person can do, in words: a fresh sign-in.
    readonly pending?: string;
    // The browser source only: each browser whose Intentic extension said how it stands (browser-source.ts), saving
    // (`capturing`), present but lacking all-sites access or its switch (`needs-permission`), or turned off there by
    // the person (`off`). A browser never heard from is not listed.
    readonly browsers?: readonly { readonly name: string; readonly extension: "capturing" | "needs-permission" | "off"; readonly version?: string; readonly seenAt: number }[];
}

// Where the AT-SPI bus a Linux desktop exposes its password fields on lives, by distribution.
const ATSPI = ["/usr/libexec/at-spi-bus-launcher", "/usr/lib/at-spi-bus-launcher", "/usr/lib/at-spi2-core/at-spi-bus-launcher", "/usr/lib/x86_64-linux-gnu/at-spi-bus-launcher"];

// What Intentic OS keeps from by itself: the browser that is its screen, and the sandboxes. Terminals, other apps' windows
// and a phone are not listed: the system has no way to them yet.
const systemSources = (remember: Record<Source, boolean>, browsers: SourceState["browsers"]): SourceState[] => {
    const browser: SourceState = { source: "browser", on: remember.browser, ready: true, available: true };
    return [
        browsers === undefined || browsers.length === 0 ? browser : { ...browser, browsers },
        { source: "sandbox", on: remember.sandbox, ready: true, available: true },
    ];
};

const sourceStates = async (remember: Record<Source, boolean>, phonesPaired: number): Promise<SourceState[]> => {
    if (keptBySystem()) {
        const heard = browserSource({ on: remember.browser, desktop: true, hosts: { browsers: [], ready: [] }, statuses: await readBrowserStatuses(browserStatusPath()) });
        return systemSources(remember, heard.browsers);
    }
    const desktop = process.platform === "win32" || process.platform === "linux";
    const [askpass, git, hosts, statuses] = await Promise.all([askpassStatus(), gitHelperStatus(), nativeHostStatus(), readBrowserStatuses(browserStatusPath())]);
    const apps = process.platform === "win32" || (process.platform === "linux" && ATSPI.some((path) => existsSync(path)));
    const browser = browserSource({ on: remember.browser, desktop, hosts, statuses });
    const terminalBase: SourceState = { source: "terminal", on: remember.terminal, ready: askpass.installed && git.installed, available: true, asks: "Points ssh, sudo and git at Passwords for your user." };
    // The desktop signed in now launches terminals with the environment it began with (askpass.ts).
    const terminal: SourceState = askpass.nextSignIn === true ? { ...terminalBase, pending: "Sign out and back in for your terminals to use it." } : terminalBase;
    return [
        browser,
        terminal,
        apps
            ? { source: "apps", on: remember.apps, ready: true, available: true }
            : { source: "apps", on: remember.apps, ready: false, available: false, why: process.platform === "linux" ? "This desktop does not run the accessibility bus (AT-SPI) that shows password fields." : "Not on this computer's system yet." },
        { source: "phone", on: remember.phone, ready: phonesPaired > 0, available: true, ...(phonesPaired > 0 ? { detail: `${String(phonesPaired)} paired` } : { asks: "Pairing starts on the phone, in the Intentic app." }) },
        { source: "sandbox", on: remember.sandbox, ready: true, available: true },
    ];
};

// ---- the verbs ----

interface JsonFlags {
    readonly json: boolean;
}

const json = { kind: "boolean", brief: "Print one JSON line, `ok` first (what the desktop app reads)", default: false } as const;

// One verb: the request parsed from stdin with its schema, the work, and a line for a person reading a terminal.
const verb = <T, A extends { readonly ok: boolean }>(brief: string, failed: string, schema: z.ZodType<T>, work: (request: T) => Promise<A | Refusal>) =>
    buildCommand<JsonFlags>({
        docs: { brief },
        parameters: { flags: { json } },
        async func(this: CommandContext, flags: JsonFlags) {
            await keyringAnswer<A>(this, flags.json, { failed }, async () => await work(await readRequest(schema)), (_result, ui) => ui.done("Done."));
        },
    });

const Empty = z.object({}).strict();

// The system's keyring program puts it there and stays until its time is up, by itself: this command ends at once.
const toClipboard = async (text: string, clearAfterSeconds: number): Promise<void> => {
    const child = spawn(SYSTEM_KEYRING, ["clipboard", "--clear-after", String(clearAfterSeconds)], { detached: true, stdio: ["pipe", "pipe", "ignore"] });
    child.stdin.end(text);
    let said = "";
    for await (const chunk of child.stdout) {
        said += String(chunk);
        if (said.includes("\n")) {
            break;
        }
    }
    child.unref();
    if (!said.startsWith('{"ok":true')) {
        throw new KeyringCliError("failed", "The clipboard did not take it.");
    }
};
const NameSchema = z.object({ name: KeyringSecretNameSchema }).strict();

const reveal = verb("Show an entry's value, or an earlier one (asks you)", "The value was not shown.", z.object({ name: KeyringSecretNameSchema, version: z.number().int().nonnegative().optional() }).strict(), async (request) => {
    return await ask(request.version === undefined ? { op: "reveal", name: request.name } : { op: "reveal", name: request.name, version: request.version });
});

const copy = verb("Put an entry's password or user name on the clipboard for a while", "Nothing was copied.", z.object({ name: KeyringSecretNameSchema, field: z.enum(["password", "username"]), clearAfterSeconds: z.number().int().min(5).max(300).optional() }).strict(), async (request) => {
    const clearAfterSeconds = request.clearAfterSeconds ?? 30;
    const answer = await ask({ op: "copy", name: request.name, field: request.field, clearAfterSeconds });
    if (!answer.ok || answer.value === undefined) {
        return answer;
    }
    // A keyring of the system's has no clipboard of its own, and hands the value to whoever asked from this screen.
    const { value: copied, ...said } = answer;
    await toClipboard(copied, clearAfterSeconds);
    return said;
});

const history = verb("An entry's earlier values: when, and from where (never the values)", "The history was not read.", NameSchema, async (request) => await ask({ op: "history", name: request.name }));

const restore = verb("Put an earlier value back (asks you)", "Nothing was put back.", z.object({ name: KeyringSecretNameSchema, version: z.number().int().nonnegative() }).strict(), async (request) => {
    return await ask({ op: "restore", name: request.name, version: request.version });
});

const undo = verb("Take back what a capture just did", "Nothing was undone.", z.object({ name: KeyringSecretNameSchema, at: z.number().int() }).strict(), async (request) => {
    return await ask({ op: "undo-capture", name: request.name, at: request.at });
});

const seen = verb("Mark entries as looked at", "Nothing was marked.", z.object({ names: z.array(KeyringSecretNameSchema).max(5000) }).strict(), async (request) => await ask({ op: "seen", names: request.names }));

const settings = verb("What Passwords remembers, and its other settings", "The settings were not read.", Empty, async () => await ask({ op: "settings" }));

const setSettings = verb("Change the settings (turning remembering on asks you)", "The settings were not changed.", z.object({ patch: KeyringSettingsPatchSchema }).strict(), async (request) => {
    return await ask({ op: "set-settings", patch: request.patch });
});

const activity = verb("What Passwords did, newest first: for one entry or all", "The activity was not read.", z.object({ name: KeyringSecretNameSchema.optional(), limit: z.number().int().min(1).max(500).optional() }).strict(), async (request) => {
    return await ask(request.name === undefined ? { op: "activity", limit: request.limit ?? 100 } : { op: "activity", name: request.name, limit: request.limit ?? 100 });
});

const needs = verb("Agents' requests waiting for an answer", "The requests were not read.", Empty, async () => await ask({ op: "needs" }));

const answerNeed = verb("Answer an agent's request (asks you)", "The request was not answered.", z.object({ id: z.string(), answer: KeyringNeedAnswerSchema, name: KeyringSecretNameSchema.optional(), value: value.optional() }).strict(), async (request) => {
    const [waiting, key] = await Promise.all([ask({ op: "needs" }), request.value !== undefined ? inboxKey() : Promise.resolve(undefined)]);
    const asked: Extract<KeyringRequest, { op: "answer-need" }> = { op: "answer-need", id: request.id, answer: request.answer };
    if (request.name !== undefined) {
        asked.name = request.name;
    }
    if (request.value !== undefined && key !== undefined) {
        const at = Date.now();
        asked.sealed = sealedCapture(key, request.value, at);
        asked.at = at;
    }
    const result = await ask(asked);
    // The sandbox that asked hears it now, and wakes the conversation waiting on it (sandbox-push.ts).
    const sandbox = waiting.ok && "pending" in waiting ? waiting.pending.find((need) => need.id === request.id)?.sandbox : undefined;
    if (result.ok && sandbox !== undefined) {
        await pushKeyringChanged(sandbox);
    }
    return result;
});

const SaveSchema = z.object({ title: z.string().min(1).max(200), username: z.string().max(256).optional(), value, kind: kind.default("password"), origins, note: z.string().max(500).optional() }).strict();

// A manual add is a capture with source `manual`: kept at once (the keyring opens itself at your yes when locked). Any
// further place and a note go on with an edit, which asks you when it widens where the value may go.
const save = verb("Save a password by hand", "The password was not saved.", SaveSchema, async (request) => {
    const at = Date.now();
    const [first] = request.origins;
    if (first === undefined) {
        throw new KeyringCliError("usage", "A password needs at least one place it is used.");
    }
    const item: KeyringCaptureItem = { origin: first, sealed: sealedCapture(await inboxKey(), request.value, at), source: "manual", via: VIA, kind: request.kind, title: request.title, at };
    if (request.username !== undefined && request.username !== "") {
        item.username = request.username;
    }
    const saved = await ask({ op: "capture", item });
    if (!saved.ok || saved.name === undefined) {
        return saved;
    }
    if (request.origins.length > 1 || request.note !== undefined) {
        const patch: EntryPatch = request.origins.length > 1 ? originPatch(request.origins) : {};
        const edited = await ask({ op: "edit", name: saved.name, patch: request.note === undefined ? patch : { ...patch, note: request.note } });
        if (!edited.ok) {
            return edited;
        }
    }
    // A new entry can be the one a waiting request needs: every sandbox reads this keyring now.
    await pushKeyringChanged();
    return { ok: true as const, outcome: saved.outcome, name: saved.name };
});

const EditSchema = z
    .object({
        name: KeyringSecretNameSchema,
        patch: z.object({ title: z.string().min(1).max(200).optional(), username: z.string().max(256).optional(), kind: kind.optional(), origins: origins.optional(), note: z.string().max(500).optional(), anyField: z.boolean().optional(), ownerOnly: z.boolean().optional() }).strict(),
        value: value.optional(),
    })
    .strict();

/** The app's edit as the keyring's patch: its places as rule lists. Pure. */
const editPatchOf = (patch: z.infer<typeof EditSchema>["patch"]): EntryPatch => {
    const { origins: places, ...rest } = patch;
    const out: EntryPatch = places === undefined ? {} : originPatch(places);
    return { ...out, ...Object.fromEntries(Object.entries(rest).filter(([, field]) => field !== undefined)) };
};

const edit = verb("Change an entry: its title, user, places, note, or value (asks you when it widens anything)", "The entry was not changed.", EditSchema, async (request) => {
    const patch = editPatchOf(request.patch);
    const edited = await ask(request.value === undefined ? { op: "edit", name: request.name, patch } : { op: "edit", name: request.name, patch, sealed: sealForKeyring(await inboxKey(), request.name, request.value) });
    // A place added can be what a waiting request needs: every sandbox reads this keyring now.
    if (edited.ok) {
        await pushKeyringChanged();
    }
    return edited;
});

const ImportSchema = z
    .object({
        from: z.string().min(1).max(200),
        rows: z.array(z.object({ origin: KeyringOriginSchema, title: z.string().max(200).optional(), username: z.string().max(256).optional(), value, note: z.string().max(500).optional() })).min(1).max(KEYRING_CAPTURE_BATCH_MAX),
    })
    .strict();

// Each row sealed here; the keyring asks you once for the whole import. A row's note is not carried: an import is
// passwords, and a note is added after.
const importRows = verb("Import passwords from another manager's export (asks you once)", "Nothing was imported.", ImportSchema, async (request) => {
    const inbox = await inboxKey();
    const at = Date.now();
    const items = request.rows.map((row): KeyringCaptureItem => {
        const item: KeyringCaptureItem = { origin: row.origin, sealed: sealedCapture(inbox, row.value, at), source: "import", via: VIA, kind: "password", at };
        if (row.title !== undefined) {
            item.title = row.title;
        }
        if (row.username !== undefined && row.username !== "") {
            item.username = row.username;
        }
        return item;
    });
    const imported = await ask({ op: "capture-batch", items, from: request.from });
    if (imported.ok) {
        await pushKeyringChanged();
    }
    return imported;
});

// ---- Firefox, read straight from its profile (2026-12-04) ----

// The profiles Firefox lists that hold saved logins: names, folders and counts, never a login.
const firefoxProfiles = verb("Firefox profiles on this computer that hold saved passwords, and which needs its primary password", "Firefox was not looked for.", Empty, async () => {
    return { ok: true as const, profiles: await findFirefoxProfiles() };
});

const ImportFirefoxSchema = z.object({ profile: z.string().min(1).max(4096), primaryPassword: z.string().min(1).max(1024).optional() }).strict();

const FIREFOX = "Firefox";

// Read here, as the person's own user, since the protected service cannot see a home folder. Each value is sealed to
// the inbox key as soon as it is read, and the batch is taken in like a file's import: one yes for all of it. The
// primary password, when the profile has one, came on stdin and goes no further than this process.
const importFirefox = verb("Import the passwords saved in a Firefox profile (asks you once)", "Nothing was imported from Firefox.", ImportFirefoxSchema, async (request) => {
    // Only a profile Firefox itself lists, so the folder the app sends back is one `firefox-profiles` named.
    const profile = (await findFirefoxProfiles()).find((candidate) => candidate.path === request.profile);
    if (profile === undefined) {
        throw new KeyringCliError("unknown", "That Firefox profile is no longer on this computer, or holds no saved passwords.");
    }
    const read = await readFirefoxLogins(profile.path, request.primaryPassword);
    if (!read.ok) {
        if (read.code === "unreadable") {
            throw new KeyringCliError("failed", read.reason);
        }
        throw new KeyringCliError("primary-password", read.wrong ? "That is not this Firefox profile's primary password." : "This Firefox profile is locked with a primary password. Enter it to import its passwords.");
    }
    const { rows, skipped } = firefoxImportRows(read.logins);
    const taken = rows.slice(0, KEYRING_CAPTURE_BATCH_MAX);
    const left = read.skipped + skipped + rows.length - taken.length;
    if (taken.length === 0) {
        return { ok: true as const, saved: 0, updated: 0, unchanged: 0, skipped: left };
    }
    const inbox = await inboxKey();
    const at = Date.now();
    const items = taken.map((row): KeyringCaptureItem => {
        const item: KeyringCaptureItem = { origin: row.origin, sealed: seal(inbox, row.value, { kind: "capture", via: FIREFOX, at }), source: "import", via: FIREFOX, kind: "password", at };
        if (row.username !== undefined) {
            item.username = row.username;
        }
        return item;
    });
    const imported = await ask({ op: "capture-batch", items, from: FIREFOX });
    if (!imported.ok) {
        return imported;
    }
    await pushKeyringChanged();
    return { ...imported, skipped: imported.skipped + left };
});

// ---- Chromium browsers, through their own export (2026-12-21) ----

const StoreSchema = z.object({ store: z.string().min(1).max(300) }).strict();
const ExportSinceSchema = StoreSchema.extend({ since: z.number().int().nonnegative() }).strict();

/** One browser profile holding saved passwords, as `stores` lists it: never a password, a user or an address. */
export interface StoreInfo {
    readonly kind: "chromium" | "firefox";
    /** What the other verbs ask it by: `Brave/Default`, or a Firefox profile's folder (`import-firefox`'s `profile`). */
    readonly id: string;
    readonly browser: string;
    readonly profile: string;
    readonly default: boolean;
    /** Absent where its database could not be read. */
    readonly logins?: number | undefined;
    /** Of them, how many the vault has no entry for, by place and user; absent where either side could not be read. */
    readonly missing?: number | undefined;
    readonly exportPage?: string;
    readonly exportSteps?: "download-file" | "menu";
    readonly primaryPassword?: boolean;
}

const chromiumStore = async (id: string): Promise<ChromiumProfile> => {
    // Only a profile found here, so the folders looked in and the program started are never the app's words.
    const profile = (await chromiumProfiles()).find((candidate) => chromiumStoreId(candidate) === id);
    if (profile === undefined) {
        throw new KeyringCliError("unknown", "That browser profile is no longer on this computer.");
    }
    return profile;
};

// The vault's entries as the import compares a login with them: none before Passwords is set up, undefined where they
// could not be read. Names and rules, never a value.
const vaultCandidates = async (): Promise<CaptureCandidate[] | undefined> => {
    // a keyring that does not answer leaves the counts of what is missing unknown, and says so by their absence
    const listed = await ask({ op: "list" }).catch(() => undefined);
    if (listed === undefined || !listed.ok) {
        return listed?.code === "no-keyring" ? [] : undefined;
    }
    return listed.entries.map((entry) => ({ name: entry.name, rules: entry, username: entry.username, title: entry.title }));
};

const stores = verb("Browsers here holding saved passwords: each profile, how many, and how many Passwords lacks", "The browsers were not looked at.", Empty, async () => {
    // a Firefox that cannot be listed is left out; its import says why when asked
    const [profiles, entries, firefox] = await Promise.all([chromiumProfiles(), vaultCandidates(), findFirefoxProfiles().catch(() => [])]);
    const countMissing = entries === undefined ? undefined : createMissingCounter(entries);
    const chromium = await Promise.all(
        profiles.map(async (profile): Promise<StoreInfo | undefined> => {
            const logins = await readChromiumLogins(profile.path);
            if (logins?.length === 0) {
                return undefined;
            }
            const { name, exportPage, exportSteps } = profile.browser;
            // An unknown count is left undefined, which the JSON line leaves out.
            const missing = logins === undefined || countMissing === undefined ? undefined : countMissing(logins);
            return { kind: "chromium", id: chromiumStoreId(profile), browser: name, profile: profile.name, default: profile.default, exportPage, exportSteps, logins: logins?.length, missing };
        }),
    );
    const found: StoreInfo[] = chromium.filter((store): store is StoreInfo => store !== undefined);
    for (const profile of firefox) {
        found.push({ kind: "firefox", id: profile.path, browser: FIREFOX, profile: profile.name, default: profile.default, logins: profile.logins, primaryPassword: profile.primaryPassword });
    }
    return { ok: true as const, stores: found };
});

// A new window of the profile, in front. Its password page is not opened: a browser takes no such address from its
// command line, so the app hands the person `exportPage` to paste. `since` is what the export is looked for after.
const openExport = verb("Open a browser's profile for its password export", "The browser was not opened.", StoreSchema, async ({ store }) => {
    const profile = await chromiumStore(store);
    const since = Date.now();
    const opened = await openBrowser(profile);
    return { ok: true as const, since, opened, page: profile.browser.exportPage, folders: await exportFolders(profile) };
});

// Looked for, never read: the file's first line alone says it is a password export.
const findExport = verb(
    "Wait a few seconds for a browser's password export in Downloads (never reads it)",
    "Downloads was not looked at.",
    ExportSinceSchema.extend({ waitSeconds: z.number().int().min(0).max(15).optional() }).strict(),
    async ({ store, since, waitSeconds }) => {
        const profile = await chromiumStore(store);
        const found = await waitForExportFile(await exportFolders(profile), since, (waitSeconds ?? 0) * 1000);
        return found === undefined ? { ok: true as const } : { ok: true as const, file: found.path };
    },
);

// The export is read and deleted before anything else, so the plain-text file is gone while the keyring asks; each row
// is sealed as Firefox's are, `via` the browser, and the batch taken in at one yes. A refusal is answered beside where
// the file was and whether it went, which the app says either way.
const importExport = verb("Import a browser's password export from Downloads, deleting the file (asks you once)", "Nothing was imported.", ExportSinceSchema, async ({ store, since }) => {
    const profile = await chromiumStore(store);
    const via = profile.browser.name;
    const found = await findExportFile(await exportFolders(profile), since);
    if (found === undefined) {
        throw new KeyringCliError("unknown", `No password export from ${via} is in Downloads.`);
    }
    const taken = await takeExportFile(found.path);
    // Where it was, and whether it went: `deleteFailed` is said with the path, loudly. Undefined, the JSON line leaves it out.
    const file = { file: found.path, deleted: taken.deleted, deleteFailed: taken.deleteFailed };
    const { rows, skipped } = exportLogins(taken.text);
    const batch = rows.slice(0, KEYRING_CAPTURE_BATCH_MAX);
    const left = skipped + rows.length - batch.length;
    if (batch.length === 0) {
        return { ok: true as const, ...file, saved: 0, updated: 0, unchanged: 0, skipped: left };
    }
    let imported: Awaited<ReturnType<typeof ask<Extract<KeyringRequest, { op: "capture-batch" }>>>>;
    try {
        const inbox = await inboxKey();
        const at = Date.now();
        const items = batch.map((row): KeyringCaptureItem => {
            const item: KeyringCaptureItem = { origin: row.origin, sealed: seal(inbox, row.value, { kind: "capture", via, at }), source: "import", via, kind: "password", at };
            if (row.username !== undefined) {
                item.username = row.username;
            }
            return item;
        });
        imported = await ask({ op: "capture-batch", items, from: via });
    } catch (error) {
        return { ok: true as const, ...file, refused: errorMessage(error) };
    }
    if (!imported.ok) {
        return { ok: true as const, ...file, refused: imported.refusal };
    }
    await pushKeyringChanged();
    return { ok: true as const, ...file, saved: imported.saved, updated: imported.updated, unchanged: imported.unchanged, skipped: imported.skipped + left };
});

const sources = verb("Where Passwords remembers from: each source's switch and whether it is set up here", "The sources were not read.", Empty, async () => {
    const [state, read] = await Promise.all([ask({ op: "state" }), ask({ op: "settings" })]);
    const remember = state.ok ? state.state.remember : undefined;
    const phones = read.ok ? (read.phones?.length ?? 0) : 0;
    return { ok: true as const, sources: await sourceStates(remember ?? { browser: false, terminal: false, apps: false, phone: false, sandbox: false }, phones) };
});

const setupSource = verb("Set a source up on this computer: terminal (ssh, sudo, git) or browser", "The source was not set up.", z.object({ source: z.enum(SOURCES) }).strict(), async ({ source }) => {
    switch (source) {
        case "terminal": {
            await Promise.all([installAskpass(), installGitHelper()]);
            return { ok: true as const, source };
        }
        case "browser": {
            const done = await installNativeHost();
            return { ok: true as const, source, detail: done.ready.join(", ") };
        }
        case "phone":
            return { ok: true as const, source, detail: "Pairing starts on the phone, in the Intentic app." };
        case "apps":
        case "sandbox":
            return { ok: true as const, source };
    }
});

// ---- Recently deleted, and the ways of unlocking (2026-11-09) ----

const recentlyDeleted = verb("Passwords removed in the last 30 days, newest first (never their values)", "Recently deleted was not read.", Empty, async () => await ask({ op: "recently-deleted" }));

const undoRemove = verb("Put a removed password back as it was", "Nothing was put back.", NameSchema, async (request) => {
    const restored = await ask({ op: "undo-remove", name: request.name });
    // It comes back with its shares: the sandboxes that could use it read this keyring now.
    if (restored.ok) {
        await pushKeyringChanged();
    }
    return restored;
});

const purge = verb("Delete a removed password for good, or every one without a name (asks you)", "Nothing was deleted.", z.object({ name: KeyringSecretNameSchema.optional() }).strict(), async (request) => {
    return await ask(request.name === undefined ? { op: "purge" } : { op: "purge", name: request.name });
});

const addHello = verb("Turn on Windows Hello for a vault set up without it (asks you)", "Windows Hello was not turned on.", Empty, async () => await ask({ op: "add-hello" }));

// The passphrase is sealed here to the vault's inbox key, for a passphrase alone, before it reaches the pipe.
const setMasterPassword = verb(
    "Set or change your passphrase, asked instead of the recovery key where Hello cannot answer (asks you)",
    "The passphrase was not set.",
    z.object({ password: z.string().min(MASTER_PASSWORD_MIN).max(1024) }).strict(),
    async (request) => await ask({ op: "set-master-password", sealed: sealMasterPassword(await inboxKey(), request.password) }),
);

const removeMasterPassword = verb("Remove your passphrase, leaving the recovery key (asks you)", "The passphrase was not removed.", Empty, async () => await ask({ op: "remove-master-password" }));

export const appCommands = buildRouteMap({
    routes: {
        reveal,
        copy,
        history,
        restore,
        undo,
        seen,
        settings,
        "set-settings": setSettings,
        activity,
        needs,
        "answer-need": answerNeed,
        save,
        edit,
        import: importRows,
        "firefox-profiles": firefoxProfiles,
        "import-firefox": importFirefox,
        stores,
        "open-export": openExport,
        "find-export": findExport,
        "import-export": importExport,
        sources,
        "setup-source": setupSource,
        "recently-deleted": recentlyDeleted,
        "undo-remove": undoRemove,
        purge,
        "add-hello": addHello,
        "set-master-password": setMasterPassword,
        "remove-master-password": removeMasterPassword,
    },
    docs: { brief: "The Passwords app's verbs: each reads one JSON object on stdin" },
});
