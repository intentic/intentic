import { serialLock } from "@intentic/base/async";
import { type WebExtGrant, type WebExtScopes, WebExtScopesSchema } from "@intentic/sandbox-contract/webext";
// Named imports, as in mcp.ts: the `z` namespace would keep zod's locales in the bundle.
import { array, boolean, enum as zEnum, number, object, record, string, type ZodType } from "zod";
import { approvalCovers, type KeptApproval } from "./policy.js";
import { DEFAULT_SETTINGS, type Settings } from "./settings.js";

export { DEFAULT_SETTINGS, type Settings } from "./settings.js";

// Everything this extension remembers, in chrome.storage.local: every paired sandbox's url+token (the only secrets),
// each one's cached scopes, per-site read/act modes, paused (must survive the worker's death), the activity log, the
// sites each sandbox's agent is waiting on, recent declines, the person's own settings and where they put the agent's
// window. In chrome.storage.session, which the browser clears when it quits: each agent window's id (ids start over in
// the next run, so a kept one could name a window of theirs) and the questions the agents are waiting on. Not here:
// which sites are allowed — that's Chrome's live permission store, never mirrored, so a browser revoke is honored
// immediately.
//
// Several sandboxes at once (2026-10-28). Until then this file held ONE sandbox, and pairing a second overwrote the
// first. What a sandbox decides is now kept per sandbox: its token, the switches its card pushes, its agent's window,
// the site its agent asked for, the question its agent is asking. What the person decides about their browser is kept
// once for all of them: the allowed sites and their modes, pause, declines, settings.

const KEY_SANDBOXES = "sandboxes";
// Per sandbox, under `scopes:<sandbox>`: one key each, so two sandboxes pushing their switches at once never write
// over each other.
const KEY_SCOPES_OF = "scopes:";
// Per sandbox, under `logo:<sandbox>`: the logo its daemon handed over (tools/presentation.ts), an image data URL of up to
// ~150 kB, kept apart from the list of pairings so reading those never carries the pictures.
const KEY_LOGO_OF = "logo:";
const KEY_MODES = "modes";
const KEY_PAUSED = "paused";
const KEY_LOG = "log";
const KEY_REQUESTS = "requests";
const KEY_CHOICE = "choice";
const KEY_INBOX = "inbox";
const KEY_CONNECTING = "connecting";
const KEY_CONNECT_FAILED = "connectFailed";
const KEY_DECLINED = "declined";
const KEY_SETTINGS = "settings";
const KEY_PROMPTED = "prompted";
const KEY_APPROVAL = "approval";
const KEY_PASSWORDS = "passwordsOn";
// The person turned saving off in this browser (the popup's Turn off), apart from never having turned it on: Passwords
// then shows this browser as off, and no page asks them again.
const KEY_PASSWORDS_OFF = "passwordsTurnedOff";
// The nudge to turn saving on (passwords/nudge.ts): why, whether its page was shown, whether the person said not now.
const KEY_PASSWORDS_NUDGE = "passwordsNudge";
// In session storage: a Turn on pressed in the popup, which Chrome's permission dialog closes before it can finish, so
// the grant arriving finishes it (passwords/passwords.ts followPasswordsGrant), as site-grants.ts does for a site.
const KEY_PASSWORDS_INTENT = "passwordsIntent";
const KEY_NEVER_SAVE = "passwordsNeverHosts";
const KEY_AGENT_WINDOWS = "agentWindows";
const KEY_AGENT_BOUNDS = "agentWindowBounds";
const KEY_ASKING = "asking";
// What a build before 2026-10-28 kept for its one sandbox, moved once by `migrate`.
const LEGACY_SANDBOX = "sandbox";
const LEGACY_SCOPES = "scopes";
const LEGACY_PENDING = "pending";

const KeptApprovalSchema = object({ tabId: number(), url: string(), what: string(), at: number() });
const ArmedSchema = object({ url: string(), token: string(), name: string().optional(), from: string().optional(), at: number() });
const ConnectFailureSchema = object({ url: string(), error: string() });
const SiteChoiceSchema = object({ origin: string(), mode: zEnum(["read", "act"]), at: number() });
const WindowIdSchema = number().int();
const BoundsSchema = object({ left: number(), top: number(), width: number(), height: number() });
const AskingSchema = object({ id: string(), sandbox: string(), tabId: number(), origin: string(), question: string(), at: number() });
const PendingSchema = object({ sandbox: string(), origin: string(), reason: string(), at: number() });
const LogoSchema = string().startsWith("data:image/");
const PasswordsNudgeSchema = object({ reason: zEnum(["wanted", "no-native"]), shown: boolean(), dismissed: boolean(), active: boolean(), at: number() });
const PasswordsIntentSchema = object({ quietBrowser: boolean(), at: number() });
const ModesSchema = record(string(), zEnum(["read", "act"])).catch({});
const DeclinedSchema = record(string(), number()).catch({});
const PausedSchema = boolean().optional().default(false).catch(true);
const SettingsSchema = object({
    openOnAsk: boolean().default(DEFAULT_SETTINGS.openOnAsk),
    workIn: zEnum(["own-window", "front-tab"]).default(DEFAULT_SETTINGS.workIn),
}).catch(DEFAULT_SETTINGS);
const PairedSchema = object({ url: string(), token: string(), name: string().optional() }).transform((entry): PairedSandbox =>
    entry.name !== undefined && entry.name !== "" ? { url: entry.url, token: entry.token, name: entry.name } : { url: entry.url, token: entry.token },
);
const OfferedSchema = object({ url: string(), token: string(), name: string().optional(), from: string().optional() }).transform((entry): OfferedPairing => {
    const base: PairedSandbox = entry.name !== undefined && entry.name !== "" ? { url: entry.url, token: entry.token, name: entry.name } : { url: entry.url, token: entry.token };
    return entry.from === undefined ? base : { ...base, from: entry.from };
});
const present = <T>(each: T | undefined): each is T => each !== undefined;
const listOf = <T>(entry: ZodType<T>) =>
    array(entry.optional().catch(undefined))
        .catch([])
        .transform((list) => list.filter(present));
const SandboxesSchema = listOf(PairedSchema);
const RequestsSchema = listOf(PendingSchema);
const LogEntrySchema = object({
    at: number(),
    tool: string(),
    detail: string(),
    ok: boolean(),
    note: string().optional(),
    sandbox: string().optional(),
});
const LogSchema = listOf(LogEntrySchema);
const NeverHostsSchema = listOf(string());
const PromptedSchema = number().catch(0);

// Why this browser was asked to turn saving on (passwords/nudge.ts): Passwords here said it wants browsers
// (`wanted`), or this browser cannot reach it to ask, while a sandbox is paired (`no-native`).
export interface PasswordsNudge {
    readonly reason: "wanted" | "no-native";
    // Its page was opened, once; never again until saving works or is turned off.
    readonly shown: boolean;
    // The person's Not now: no badge for it any more.
    readonly dismissed: boolean;
    // Whether the reason holds now: one that went (no answer from Passwords, no sandbox paired) keeps its record, so it
    // coming back never opens the page again.
    readonly active: boolean;
    readonly at: number;
}

export interface PasswordsIntent {
    readonly quietBrowser: boolean;
    readonly at: number;
}

const PASSWORDS_INTENT_MS = 2 * 60_000;

/** The reason the badge and the popup's card ask for, while one holds and the person has not said not now. Pure. */
export const passwordsNudgeShowing = (kept: PasswordsNudge | undefined): PasswordsNudge["reason"] | undefined =>
    kept !== undefined && kept.active && !kept.dismissed ? kept.reason : undefined;

// Which paired sandbox something belongs to: its URL without a trailing slash, so a code that carries one and a code
// that does not name the same sandbox.
export type SandboxKey = string;
export const sandboxKey = (url: string): SandboxKey => url.replace(/\/+$/, "");

export interface PairedSandbox {
    readonly url: string;
    readonly token: string;
    // What the sandbox is called, from its pairing code: absent from codes made before 2026-10-28, which are named by
    // their host instead (sandboxName).
    readonly name?: string;
}

// A pairing waiting in the popup. `from` is the page that offered it (main.ts, from Chrome's own word on the sender),
// shown beside the name, which the page chose; absent for a pasted code.
export interface OfferedPairing extends PairedSandbox {
    readonly from?: string | undefined;
}

// What the popup and the activity list call a sandbox.
export const sandboxName = (sandbox: Pick<PairedSandbox, "url" | "name">): string => {
    if (sandbox.name !== undefined && sandbox.name !== "") {
        return sandbox.name;
    }
    try {
        return new URL(sandbox.url).host;
    } catch {
        return sandbox.url;
    }
};

// One line in the popup's activity list; `detail` is already redacted by the caller (audit.ts), so nothing typed
// into a page reaches this file. `detail` is a sentence a person reads ("Typed 86 characters"), `note` the reason a
// call failed. Entries written before that split hold the call's JSON in `detail` and no note.
export interface ActivityEntry {
    readonly at: number;
    readonly tool: string;
    readonly detail: string;
    readonly ok: boolean;
    readonly note?: string | undefined;
    // The sandbox whose agent made the call, or whose link it was; absent for what the person did, and from entries
    // written before several sandboxes could be paired.
    readonly sandbox?: SandboxKey | undefined;
}


// Where the person last put the agent's window, so the next one opens there (agent-window.ts).
export interface WindowBounds {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

// The question the agent is waiting on the person for (asking.ts): shown in the popup, which can answer it, while the
// page it is about may be in a window they cannot see.
export interface Asking {
    readonly id: string;
    // The sandbox whose agent is asking.
    readonly sandbox: SandboxKey;
    readonly tabId: number;
    // The page's site as a match pattern (policy.ts originPattern), what the popup names and shows the icon of.
    readonly origin: string;
    readonly question: string;
    readonly at: number;
}

// How long a "no" holds: long enough that an agent can't re-ask in a loop, short enough that a new task on the same
// site is not refused by a decision about an old one.
export const DECLINE_HOLD_MS = 15 * 60_000;

// A site an agent asked for, unanswered; one per sandbox, since a queue is one nobody reads and each agent is blocked on
// its first request anyway. A sandbox's newer request replaces its older one, never another sandbox's.
export interface PendingAccess {
    readonly sandbox: SandboxKey;
    readonly origin: string;
    readonly reason: string;
    readonly at: number;
}

// The mode the person picked in the popup for a site Chrome is being asked for, kept until Chrome's grant lands
// (site-grants.ts), since the popup that picked it is closed by the time that happens.
export interface SiteChoice {
    readonly origin: string;
    readonly mode: WebExtGrant["mode"];
    readonly at: number;
}

// How long a pick waits for Chrome's grant: the dialog is answered in seconds, and a pick whose dialog was turned down
// should not be filed by a grant the person makes much later, some other way.
export const CHOICE_HOLD_MS = 5 * 60_000;

// A Connect the person pressed, held for Chrome's grant of that sandbox's origin (connecting.ts), for as long as a pick
// waits for its grant and for the same reason.
export interface ArmedPairing extends OfferedPairing {
    readonly at: number;
}

// Why a pairing finished out of the popup's sight did not connect, kept for the popup to say on that sandbox's card.
export interface ConnectFailure {
    readonly url: SandboxKey;
    readonly error: string;
}

// The last 200 actions: long enough to answer "what did it just do", short enough to never be a browsing-history
// record (tool calls, not pages).
const LOG_LIMIT = 200;

// Read-modify-writes, one at a time. Several sandboxes call at once (two agents appending to the log, two links pushing
// at startup), and chrome.storage has no transactions: two interleaved writes of the same key keep only the later. The
// worker is one thread, so a queue here is enough. Nothing run under it may call something else that takes it.
export const locked = serialLock();

const readSchema = async <T>(key: string, schema: ZodType<T>): Promise<T | undefined> => schema.safeParse((await chrome.storage.local.get([key]))[key]).data;
const readSandboxes = async (): Promise<PairedSandbox[]> => SandboxesSchema.parse((await chrome.storage.local.get([KEY_SANDBOXES]))[KEY_SANDBOXES]);
const readRequests = async (): Promise<PendingAccess[]> => RequestsSchema.parse((await chrome.storage.local.get([KEY_REQUESTS]))[KEY_REQUESTS]);

const readAsking = async (): Promise<Asking[]> => {
    const raw: unknown = (await chrome.storage.session.get([KEY_ASKING]))[KEY_ASKING];
    return Array.isArray(raw) ? raw.flatMap((each) => { const p = AskingSchema.safeParse(each); return p.success ? [p.data] : []; }) : [];
};

const readAgentWindows = async (): Promise<Record<SandboxKey, number>> => {
    const raw: unknown = (await chrome.storage.session.get([KEY_AGENT_WINDOWS]))[KEY_AGENT_WINDOWS];
    if (typeof raw !== "object" || raw === null) {
        return {};
    }
    return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => WindowIdSchema.safeParse(entry[1]).success));
};

// Every switch off and every action asked: a stored grant that no longer parses holds a choice the owner made, which
// the defaults may be wider than. The sandbox's next push replaces it.
const LOCKED_SCOPES: WebExtScopes = { read: "off", act: "off", screenshot: "off", cookies: "off", scripts: "off", confirm: "always" };

const resolveScopes = (missing: boolean, parsed: ReturnType<typeof WebExtScopesSchema.safeParse>): WebExtScopes => {
    if (missing) {
        return WebExtScopesSchema.parse({});
    }
    if (!parsed.success) {
        console.warn("intentic: the stored permissions do not parse, so every switch is off until the sandbox sends them again", parsed.error);
        return LOCKED_SCOPES;
    }
    return parsed.data;
};

export const store = {
    // Moves what a build before 2026-10-28 kept for its one sandbox into the list, once, on the worker's start: its
    // pairing becomes the first entry and its switches that entry's. The site it had asked for is dropped, since the
    // call that asked went with the old worker. Returns the current sandbox list so startup doesn't re-read it twice.
    migrate: async (): Promise<PairedSandbox[]> =>
        await locked(async () => {
            const stored = await chrome.storage.local.get([LEGACY_SANDBOX, LEGACY_SCOPES, LEGACY_PENDING, KEY_SANDBOXES]);
            const legacy = PairedSchema.safeParse(stored[LEGACY_SANDBOX]).data;
            let sandboxes = SandboxesSchema.parse(stored[KEY_SANDBOXES]);
            if (legacy !== undefined && !Array.isArray(stored[KEY_SANDBOXES])) {
                sandboxes = [legacy];
                await chrome.storage.local.set({
                    [KEY_SANDBOXES]: sandboxes,
                    ...(stored[LEGACY_SCOPES] === undefined ? {} : { [`${KEY_SCOPES_OF}${sandboxKey(legacy.url)}`]: stored[LEGACY_SCOPES] }),
                });
            }
            if (LEGACY_SANDBOX in stored || LEGACY_SCOPES in stored || LEGACY_PENDING in stored) {
                await chrome.storage.local.remove([LEGACY_SANDBOX, LEGACY_SCOPES, LEGACY_PENDING]);
            }
            return sandboxes;
        }),

    // Batched reads so a single tool check, badge refresh or popup draw makes one storage.local.get IPC instead of 5-20.
    judgeContext: async (from: SandboxKey) => {
        const sk = `${KEY_SCOPES_OF}${sandboxKey(from)}`;
        const s = await chrome.storage.local.get([sk, KEY_PAUSED, KEY_MODES, KEY_SANDBOXES, KEY_DECLINED]);
        return {
            scopes: resolveScopes(s[sk] === undefined, WebExtScopesSchema.safeParse(s[sk])),
            paused: PausedSchema.parse(s[KEY_PAUSED]),
            modes: ModesSchema.parse(s[KEY_MODES]),
            sandboxes: SandboxesSchema.parse(s[KEY_SANDBOXES]),
            declined: DeclinedSchema.parse(s[KEY_DECLINED]),
        };
    },
    tabsContext: async (from?: SandboxKey) => {
        const sk = from === undefined ? undefined : `${KEY_SCOPES_OF}${sandboxKey(from)}`;
        const keys = sk === undefined ? [KEY_MODES, KEY_SANDBOXES, KEY_PAUSED, KEY_SETTINGS] : [sk, KEY_MODES, KEY_SANDBOXES, KEY_PAUSED, KEY_SETTINGS];
        const s = await chrome.storage.local.get(keys);
        return {
            scopes: sk === undefined ? undefined : resolveScopes(s[sk] === undefined, WebExtScopesSchema.safeParse(s[sk])),
            modes: ModesSchema.parse(s[KEY_MODES]),
            sandboxes: SandboxesSchema.parse(s[KEY_SANDBOXES]),
            paused: PausedSchema.parse(s[KEY_PAUSED]),
            settings: SettingsSchema.parse(s[KEY_SETTINGS]),
        };
    },
    badgeLocal: async () => {
        const s = await chrome.storage.local.get([KEY_REQUESTS, KEY_INBOX, KEY_PAUSED, KEY_PASSWORDS_NUDGE]);
        return {
            pending: RequestsSchema.parse(s[KEY_REQUESTS]),
            inbox: OfferedSchema.safeParse(s[KEY_INBOX]).data,
            paused: PausedSchema.parse(s[KEY_PAUSED]),
            nudge: PasswordsNudgeSchema.safeParse(s[KEY_PASSWORDS_NUDGE]).data,
        };
    },
    popupData: async () => {
        const s = await chrome.storage.local.get([
            KEY_SANDBOXES,
            KEY_MODES,
            KEY_REQUESTS,
            KEY_INBOX,
            KEY_PAUSED,
            KEY_LOG,
            KEY_SETTINGS,
            KEY_CONNECT_FAILED,
            KEY_PASSWORDS_NUDGE,
            KEY_PASSWORDS,
            KEY_PASSWORDS_OFF,
        ]);
        return {
            sandboxes: SandboxesSchema.parse(s[KEY_SANDBOXES]),
            modes: ModesSchema.parse(s[KEY_MODES]),
            pending: RequestsSchema.parse(s[KEY_REQUESTS]),
            inbox: OfferedSchema.safeParse(s[KEY_INBOX]).data,
            paused: PausedSchema.parse(s[KEY_PAUSED]),
            log: LogSchema.parse(s[KEY_LOG]),
            settings: SettingsSchema.parse(s[KEY_SETTINGS]),
            failed: ConnectFailureSchema.safeParse(s[KEY_CONNECT_FAILED]).data,
            nudge: PasswordsNudgeSchema.safeParse(s[KEY_PASSWORDS_NUDGE]).data,
            pwOn: s[KEY_PASSWORDS] === true,
            pwOff: s[KEY_PASSWORDS_OFF] === true,
        };
    },
    sandboxExtras: async (keys: readonly SandboxKey[]) => {
        const scopes = new Map<SandboxKey, WebExtScopes>();
        const logos = new Map<SandboxKey, string | undefined>();
        if (keys.length === 0) {
            return { scopes, logos };
        }
        const s = await chrome.storage.local.get(keys.flatMap((key) => [`${KEY_SCOPES_OF}${key}`, `${KEY_LOGO_OF}${key}`]));
        for (const key of keys) {
            const sk = `${KEY_SCOPES_OF}${key}`;
            scopes.set(key, resolveScopes(s[sk] === undefined, WebExtScopesSchema.safeParse(s[sk])));
            logos.set(key, LogoSchema.safeParse(s[`${KEY_LOGO_OF}${key}`]).data);
        }
        return { scopes, logos };
    },

    // Every paired sandbox, in the order they were paired.
    sandboxes: async (): Promise<PairedSandbox[]> => await readSandboxes(),
    sandbox: async (key: SandboxKey): Promise<PairedSandbox | undefined> =>
        (await readSandboxes()).find((paired) => sandboxKey(paired.url) === sandboxKey(key)),
    // Pairing a sandbox that is already paired replaces its token and keeps its place; any other is added after the rest.
    addSandbox: async (sandbox: PairedSandbox): Promise<void> =>
        await locked(async () => {
            const key = sandboxKey(sandbox.url);
            const list = await readSandboxes();
            const at = list.findIndex((paired) => sandboxKey(paired.url) === key);
            const next = at === -1 ? [...list, sandbox] : list.map((paired, index) => (index === at ? sandbox : paired));
            await chrome.storage.local.set({ [KEY_SANDBOXES]: next });
        }),
    // What the sandbox's owner calls it now (tools/presentation.ts), over the name its pairing code carried.
    rename: async (key: SandboxKey, name: string): Promise<void> =>
        await locked(async () => {
            const renamed = sandboxKey(key);
            const list = await readSandboxes();
            await chrome.storage.local.set({ [KEY_SANDBOXES]: list.map((paired) => (sandboxKey(paired.url) === renamed ? { ...paired, name } : paired)) });
        }),
    // One sandbox's logo, as its daemon last handed it over; none for one that has none, or never said.
    logo: async (key: SandboxKey): Promise<string | undefined> => await readSchema(`${KEY_LOGO_OF}${sandboxKey(key)}`, LogoSchema),
    setLogo: async (key: SandboxKey, logo: string | undefined): Promise<void> => {
        const name = `${KEY_LOGO_OF}${sandboxKey(key)}`;
        await (logo === undefined ? chrome.storage.local.remove([name]) : chrome.storage.local.set({ [name]: logo }));
    },
    // Forgets one sandbox: its token, its switches, its logo, the site its agent asked for, its window. The others are
    // untouched.
    forgetSandbox: async (key: SandboxKey): Promise<void> =>
        await locked(async () => {
            const forgotten = sandboxKey(key);
            const s = await chrome.storage.local.get([KEY_SANDBOXES, KEY_REQUESTS]);
            await chrome.storage.local.set({
                [KEY_SANDBOXES]: SandboxesSchema.parse(s[KEY_SANDBOXES]).filter((paired) => sandboxKey(paired.url) !== forgotten),
                [KEY_REQUESTS]: RequestsSchema.parse(s[KEY_REQUESTS]).filter((request) => request.sandbox !== forgotten),
            });
            await chrome.storage.local.remove([`${KEY_SCOPES_OF}${forgotten}`, `${KEY_LOGO_OF}${forgotten}`]);
            const windows = await readAgentWindows();
            delete windows[forgotten];
            await chrome.storage.session.set({ [KEY_AGENT_WINDOWS]: windows });
        }),

    // One sandbox's switches, as its card last pushed them. Defaults come from the contract's own schema, not a second
    // list here, so a switch added there can't be silently absent from enforcement. They answer only for nothing
    // stored; a stored grant that does not parse is locked.
    scopes: async (key: SandboxKey): Promise<WebExtScopes> => {
        const name = `${KEY_SCOPES_OF}${sandboxKey(key)}`;
        const raw = (await chrome.storage.local.get([name]))[name];
        return resolveScopes(raw === undefined, WebExtScopesSchema.safeParse(raw));
    },
    setScopes: async (key: SandboxKey, scopes: WebExtScopes): Promise<void> =>
        await chrome.storage.local.set({ [`${KEY_SCOPES_OF}${sandboxKey(key)}`]: scopes }),

    modes: async (): Promise<Record<string, WebExtGrant["mode"]>> => ModesSchema.parse((await chrome.storage.local.get([KEY_MODES]))[KEY_MODES]),
    setMode: async (origin: string, mode: WebExtGrant["mode"]): Promise<void> =>
        await locked(async () => {
            const modes = await store.modes();
            await chrome.storage.local.set({ [KEY_MODES]: { ...modes, [origin]: mode } });
        }),
    setModes: async (added: Record<string, WebExtGrant["mode"]>): Promise<void> =>
        await locked(async () => {
            const modes = await store.modes();
            await chrome.storage.local.set({ [KEY_MODES]: { ...modes, ...added } });
        }),
    forgetMode: async (origin: string): Promise<void> =>
        await locked(async () => {
            const modes = await store.modes();
            delete modes[origin];
            await chrome.storage.local.set({ [KEY_MODES]: modes });
        }),

    // The owner's kill switch: only nothing stored is running, and a stored value that is not a boolean holds as paused.
    paused: async (): Promise<boolean> => PausedSchema.parse((await chrome.storage.local.get([KEY_PAUSED]))[KEY_PAUSED]),
    setPaused: async (paused: boolean): Promise<void> => await chrome.storage.local.set({ [KEY_PAUSED]: paused }),

    log: async (): Promise<ActivityEntry[]> => LogSchema.parse((await chrome.storage.local.get([KEY_LOG]))[KEY_LOG]),
    append: async (entry: ActivityEntry): Promise<void> =>
        await locked(async () => {
            const log = await store.log();
            await chrome.storage.local.set({ [KEY_LOG]: [entry, ...log].slice(0, LOG_LIMIT) });
        }),

    // Every site an agent is waiting on, oldest first, at most one per sandbox.
    pending: async (): Promise<PendingAccess[]> => await readRequests(),
    pendingFor: async (key: SandboxKey): Promise<PendingAccess | undefined> =>
        (await readRequests()).find((request) => request.sandbox === sandboxKey(key)),
    // A sandbox's request replaces its own earlier one; undefined withdraws it.
    setPending: async (key: SandboxKey, pending: Omit<PendingAccess, "sandbox"> | undefined): Promise<void> =>
        await locked(async () => {
            const sandbox = sandboxKey(key);
            const others = (await readRequests()).filter((request) => request.sandbox !== sandbox);
            await chrome.storage.local.set({ [KEY_REQUESTS]: pending === undefined ? others : [...others, { ...pending, sandbox }] });
        }),
    // The person allowed `origin`: every agent waiting on it is answered at once.
    answerPending: async (origin: string): Promise<void> =>
        await locked(async () => {
            const requests = await readRequests();
            if (requests.some((request) => request.origin === origin)) {
                await chrome.storage.local.set({ [KEY_REQUESTS]: requests.filter((request) => request.origin !== origin) });
            }
        }),

    // One pick at a time, like the request it usually answers; a newer one replaces it.
    setChoice: async (choice: SiteChoice): Promise<void> => await chrome.storage.local.set({ [KEY_CHOICE]: choice }),
    // Spends the pick if it is for `origin` and still fresh; one for another site is left for its own grant.
    takeChoice: async (origin: string, now: number): Promise<SiteChoice | undefined> => {
        const choice = await readSchema(KEY_CHOICE, SiteChoiceSchema);
        if (choice?.origin !== origin) {
            return undefined;
        }
        await chrome.storage.local.remove([KEY_CHOICE]);
        return now >= choice.at && now - choice.at < CHOICE_HOLD_MS ? choice : undefined;
    },

    // A pairing code the sandbox's page handed over, waiting for the popup to finish it: redeeming needs a host
    // permission, which Chrome only grants from a user gesture, so a page can't connect the browser on its own.
    inbox: async (): Promise<OfferedPairing | undefined> => await readSchema(KEY_INBOX, OfferedSchema),
    setInbox: async (pairing: OfferedPairing | undefined): Promise<void> =>
        pairing === undefined ? await chrome.storage.local.remove([KEY_INBOX]) : await chrome.storage.local.set({ [KEY_INBOX]: pairing }),
    // The pairing the person just pressed Connect on, waiting for Chrome's grant of its origin.
    armed: async (): Promise<ArmedPairing | undefined> => {
        const parsed = ArmedSchema.safeParse((await chrome.storage.local.get([KEY_CONNECTING]))[KEY_CONNECTING]);
        const pairing = parsed.success ? OfferedSchema.safeParse(parsed.data).data : undefined;
        return parsed.success && pairing !== undefined ? { ...pairing, at: parsed.data.at } : undefined;
    },
    setArmed: async (armed: ArmedPairing | undefined): Promise<void> =>
        armed === undefined ? await chrome.storage.local.remove([KEY_CONNECTING]) : await chrome.storage.local.set({ [KEY_CONNECTING]: armed }),
    connectFailed: async (): Promise<ConnectFailure | undefined> => await readSchema(KEY_CONNECT_FAILED, ConnectFailureSchema),
    setConnectFailed: async (failure: ConnectFailure | undefined): Promise<void> =>
        failure === undefined
            ? await chrome.storage.local.remove([KEY_CONNECT_FAILED])
            : await chrome.storage.local.set({ [KEY_CONNECT_FAILED]: failure }),

    // Sites the person declined, with when; entries past DECLINE_HOLD_MS are dropped on every write.
    declined: async (): Promise<Record<string, number>> => DeclinedSchema.parse((await chrome.storage.local.get([KEY_DECLINED]))[KEY_DECLINED]),
    decline: async (origin: string, at: number): Promise<void> =>
        await locked(async () => {
            const kept = Object.entries(await store.declined()).filter(([, when]) => at - when < DECLINE_HOLD_MS);
            await chrome.storage.local.set({ [KEY_DECLINED]: { ...Object.fromEntries(kept), [origin]: at } });
        }),
    forgetDecline: async (origin: string): Promise<void> =>
        await locked(async () => {
            const declined = await store.declined();
            if (origin in declined) {
                delete declined[origin];
                await chrome.storage.local.set({ [KEY_DECLINED]: declined });
            }
        }),

    settings: async (): Promise<Settings> => SettingsSchema.parse((await chrome.storage.local.get([KEY_SETTINGS]))[KEY_SETTINGS]),
    setSettings: async (settings: Settings): Promise<void> => await chrome.storage.local.set({ [KEY_SETTINGS]: settings }),

    // Each sandbox's agent works in a window of its own, so two agents never point the same tab two ways.
    agentWindows: async (): Promise<Record<SandboxKey, number>> => await readAgentWindows(),
    agentWindowId: async (key: SandboxKey): Promise<number | undefined> => (await readAgentWindows())[sandboxKey(key)],
    setAgentWindowId: async (key: SandboxKey, id: number | undefined): Promise<void> =>
        await locked(async () => {
            const windows = await readAgentWindows();
            if (id === undefined) {
                delete windows[sandboxKey(key)];
            } else {
                windows[sandboxKey(key)] = id;
            }
            await chrome.storage.session.set({ [KEY_AGENT_WINDOWS]: windows });
        }),
    agentWindowBounds: async (): Promise<WindowBounds | undefined> => await readSchema(KEY_AGENT_BOUNDS, BoundsSchema),
    setAgentWindowBounds: async (bounds: WindowBounds | undefined): Promise<void> =>
        bounds === undefined ? await chrome.storage.local.remove([KEY_AGENT_BOUNDS]) : await chrome.storage.local.set({ [KEY_AGENT_BOUNDS]: bounds }),

    // Every question an agent is waiting on, oldest first: two agents may each be asking one.
    asking: async (): Promise<Asking[]> => await readAsking(),
    addAsking: async (asking: Asking): Promise<void> =>
        await locked(async () => {
            await chrome.storage.session.set({ [KEY_ASKING]: [...(await readAsking()), asking] });
        }),
    // Withdraws the questions named; none named withdraws every one.
    removeAsking: async (ids?: readonly string[]): Promise<void> =>
        await locked(async () => {
            const kept = ids === undefined ? [] : (await readAsking()).filter((asking) => !ids.includes(asking.id));
            await chrome.storage.session.set({ [KEY_ASKING]: kept });
        }),

    // When the popup last opened itself; kept in storage because the worker that opened it may not live to the next ask.
    promptedAt: async (): Promise<number> => PromptedSchema.parse((await chrome.storage.local.get([KEY_PROMPTED]))[KEY_PROMPTED]),
    setPromptedAt: async (at: number): Promise<void> => await chrome.storage.local.set({ [KEY_PROMPTED]: at }),

    // One kept yes (policy.ts KeptApproval), in storage since the worker that kept it may not be the one the retry
    // reaches. One at a time: it is for the retry of the action that just failed, not a stock of answers.
    keepApproval: async (approval: KeptApproval): Promise<void> => await chrome.storage.local.set({ [KEY_APPROVAL]: approval }),
    passwordsEnabled: async (): Promise<boolean> => (await chrome.storage.local.get([KEY_PASSWORDS]))[KEY_PASSWORDS] === true,
    setPasswordsEnabled: async (on: boolean): Promise<void> =>
        on ? await chrome.storage.local.set({ [KEY_PASSWORDS]: true }) : await chrome.storage.local.remove([KEY_PASSWORDS]),

    passwordsTurnedOff: async (): Promise<boolean> => (await chrome.storage.local.get([KEY_PASSWORDS_OFF]))[KEY_PASSWORDS_OFF] === true,
    setPasswordsTurnedOff: async (off: boolean): Promise<void> =>
        off ? await chrome.storage.local.set({ [KEY_PASSWORDS_OFF]: true }) : await chrome.storage.local.remove([KEY_PASSWORDS_OFF]),

    passwordsNudge: async (): Promise<PasswordsNudge | undefined> => await readSchema(KEY_PASSWORDS_NUDGE, PasswordsNudgeSchema),
    setPasswordsNudge: async (nudge: PasswordsNudge | undefined): Promise<void> =>
        nudge === undefined ? await chrome.storage.local.remove([KEY_PASSWORDS_NUDGE]) : await chrome.storage.local.set({ [KEY_PASSWORDS_NUDGE]: nudge }),

    setPasswordsIntent: async (intent: PasswordsIntent): Promise<void> => await chrome.storage.session.set({ [KEY_PASSWORDS_INTENT]: intent }),
    // Spends the Turn on pressed in the last two minutes, if there was one.
    takePasswordsIntent: async (now: number): Promise<PasswordsIntent | undefined> => {
        const stored = await chrome.storage.session.get([KEY_PASSWORDS_INTENT]);
        const parsed = PasswordsIntentSchema.safeParse(stored[KEY_PASSWORDS_INTENT]);
        await chrome.storage.session.remove([KEY_PASSWORDS_INTENT]);
        return parsed.success && now - parsed.data.at <= PASSWORDS_INTENT_MS ? parsed.data : undefined;
    },

    neverSaveHosts: async (): Promise<string[]> => NeverHostsSchema.parse((await chrome.storage.local.get([KEY_NEVER_SAVE]))[KEY_NEVER_SAVE]),
    setNeverSaveHosts: async (hosts: string[]): Promise<void> => await chrome.storage.local.set({ [KEY_NEVER_SAVE]: hosts }),

    // Spends the kept yes if it answers `wanted`; one that doesn't is left for its own retry until it expires.
    takeApproval: async (wanted: Omit<KeptApproval, "at">, now: number): Promise<boolean> => {
        const kept = await readSchema(KEY_APPROVAL, KeptApprovalSchema);
        if (!approvalCovers(kept, wanted, now)) {
            return false;
        }
        await chrome.storage.local.remove([KEY_APPROVAL]);
        return true;
    },
};
