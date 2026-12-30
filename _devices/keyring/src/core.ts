import { serialLock } from "@intentic/base/async";
import {
    KEYRING_GRANT_SIG_SUITE,
    type KeyringDeviceKeys,
    type KeyringGrant,
    type KeyringInboxItem,
    type KeyringPointer,
    type KeyringSandboxKeys,
    KeyringSandboxKeysSchema,
    type KeyringState,
    type SealedBox,
} from "@intentic/sandbox-contract/schemas/keyring";
import { classicalAccepted, isHybridBox, keyFingerprint, newSealKeyPair, pqPublicKey, seal, signPqKeyFits, unseal, withPq, witnessed } from "@intentic/sandbox-contract/keyring-seal";
import { type Answer, type KeyringDeps, NOT_SET_UP, type Opened, type OpenRequest, type PendingParts, refuse, type ValueRead, type VaultAccess } from "./passwords/access.js";
import { AppOps } from "./passwords/app-ops.js";
import { Askpass } from "./askpass/answer.js";
import type { AuditRecord } from "./audit.js";
import { isComfort, isTheirs, mayAnyProgram, ONLY_ON_SCREEN, withOwnSandboxes } from "./passwords/callers.js";
import { Captures, seenIn } from "./passwords/capture.js";
import type { ConsentAnswer, VaultOpener } from "./consent/consent.js";
import { DEFAULT_SETTINGS, entryInfoOf, healthOf, keptUnlockMs, liveEntries, settingsOf, usedEntry, withDefaults, withEntry } from "./passwords/entries.js";
import { KeptUnlock, type Unlocked, unlockWords } from "./passwords/kept.js";
import { Fills } from "./passwords/fills.js";
import { type KeysFile, pinOf, samePin } from "./keys.js";
import { Needs } from "./passwords/needs.js";
import { Phones } from "./passwords/phone.js";
import { pinChanged, pinOfFetched, repinOfFetched, SandboxPins } from "./passwords/pins.js";
import { RecentlyDeleted, removedInfoOf, withoutExpired } from "./passwords/removed.js";
import { withReturned } from "./passwords/returned.js";
import { Sync } from "./passwords/sync.js";
import { helloOpener, type HelloSlot, passphraseProblem, Unlocking, wrapForHello } from "./passwords/unlocking.js";
import {
    acceptGrant,
    applyPatch,
    hostOf,
    isUnlocked,
    modeNeedsPerson,
    NonceBook,
    releaseTargetOf,
    sandboxKey,
    shareWith,
    type TypeTarget,
    typeTargetOf,
    typingDecision,
    wideningOf,
} from "./policy.js";
import type { EntryInfo, EntryRules, KeyringRequest, KeyringResponse, KeyringSettings, Refusal, ShareInfo } from "./protocol.js";
import type { Place, Seen } from "./typing/typist.js";
import {
    emptyOpenPart,
    hasMasterPassword,
    helloChallenge,
    helloWrapOf,
    newVaultKey,
    openDocument,
    type OpenPart,
    PENDING_INBOX_MAX,
    type SandboxPin,
    SCRYPT_COST,
    sealDocument,
    type SealedCopy,
    type StoredEntry,
    unwrapPassphrase,
    VALUE_MAX_BYTES,
    type VaultDocument,
    type VaultFile,
    type Wrap,
    wrapWithPassphrase,
} from "./vault.js";

// THE KEYRING ITSELF: every op of the pipe (protocol.ts), answered from the vault, the keys file, a person's yes and the
// focused window. The rules are policy.ts's; this file gathers the facts they need, asks when they say to, and writes
// what changed. Three facts about the vault shape everything here:
// - While locked, only the OPEN part of vault.json and keys.json can be read: names, rules, shares, pins, ciphertext.
//   Anything that hands out a value or changes the vault needs the inner document, which only a person's unlock opens.
// - Unlocked (`while-here`), the inner document and its key stay in this process's memory until the unlock ends or
//   `lock`; locked, a single use opens it, does its one thing, and lets it go.
// - The open part and keys.json can be rewritten by any process of this user, so they are never trusted to grant
//   anything: a decision that lets a value go is always checked again against the inner document once it is open.

export type { KeyringDeps } from "./passwords/access.js";

type Op = KeyringRequest["op"];
type RequestOf<K extends Op> = Extract<KeyringRequest, { op: K }>;

// The ops intentic-machine relays for a sandbox, as against the ones this computer's own programs send.
const RELAYED_OPS = ["shares", "release", "type", "inbox", "copies", "sync-state", "sync-pair", "sync-outbox", "sync-deliver", "capture", "need", "phone-pair", "phone-fill"] as const;
type RelayedOp = (typeof RELAYED_OPS)[number];
type RelayedRequest = RequestOf<RelayedOp>;
// The Passwords app's ops from this computer's own programs (the app, the native host, the session helper).
const APP_OPS = [
    "capture-batch",
    "undo-capture",
    "seen",
    "reveal",
    "copy",
    "history",
    "restore",
    "settings",
    "set-settings",
    "activity",
    "fill-window",
    "fill-value",
    "candidates",
    "needs",
    "answer-need",
] as const;
type AppOp = (typeof APP_OPS)[number];
type AppRequest = RequestOf<AppOp>;
// Recently deleted and the ways of unlocking (2026-11-09).
const WAYS_OPS = ["recently-deleted", "undo-remove", "purge", "add-hello", "set-master-password", "remove-master-password"] as const;
type WaysRequest = RequestOf<(typeof WAYS_OPS)[number]>;
type LocalRequest = Exclude<KeyringRequest, RelayedRequest | AppRequest | WaysRequest>;
const RELAYED = new Set<Op>(RELAYED_OPS);
const APP = new Set<Op>(APP_OPS);
const isRelayed = (request: KeyringRequest): request is RelayedRequest => RELAYED.has(request.op);
const isApp = (request: KeyringRequest): request is AppRequest => APP.has(request.op);
const WAYS = new Set<Op>(WAYS_OPS);
const isWays = (request: KeyringRequest): request is WaysRequest => WAYS.has(request.op);

const fromConsent = (answer: Extract<ConsentAnswer, { ok: false }>): Refusal => refuse(answer.code, answer.reason);

// How long a fresh unlock lasts after setup: long enough to add the first entries without asking again.
const SETUP_UNLOCK_MINUTES = 15;

// After a person answers a prompt, the window they were in takes a moment to get the keyboard back.
const FOCUS_SETTLE_MS = 400;

const pointerOf = (entry: EntryInfo, share: ShareInfo): KeyringPointer => ({
    name: entry.name,
    mode: share.mode,
    kind: entry.kind,
    programs: entry.programs,
    packages: entry.packages,
    hosts: entry.hosts,
    anyField: entry.anyField,
    source: entry.source,
    updatedAt: entry.updatedAt,
});

const modeWords = (mode: ShareInfo["mode"]): string =>
    mode === "each-use" ? "it asks you each time" : mode === "while-here" ? "it goes unasked while the keyring is unlocked" : "a copy is kept in that sandbox";

const rulesWords = (rules: EntryRules): string => {
    const programs = rules.programs.length === 0 ? "no program named" : `programs ${rules.programs.join(", ")}`;
    const field = rules.kind === "password" && !rules.anyField ? "password fields only" : "any field";
    return `${programs}; ${field}`;
};

// keys.json after a commit: the inbox and sync keys, their post-quantum halves, and the pins, as the vault holds them.
const keysMirroring = (keys: KeysFile, doc: VaultDocument): KeysFile => {
    const next: KeysFile = { ...keys, inbox: doc.inbox.publicKey, sync: doc.sync.publicKey, sandboxes: doc.pins };
    const inboxPq = pqPublicKey(doc.inbox);
    const syncPq = pqPublicKey(doc.sync);
    if (inboxPq !== undefined) {
        next.inboxPq = inboxPq;
    }
    if (syncPq !== undefined) {
        next.syncPq = syncPq;
    }
    return next;
};

// The keys `state` shows, once there is an inbox: with their post-quantum halves (2026-12-01), which a machine agent that
// new passes on, so what is sealed here is hybrid from then on.
const publishedKeys = (keys: KeysFile): KeyringDeviceKeys | undefined => {
    if (keys.inbox === undefined) {
        return undefined;
    }
    const published: KeyringDeviceKeys = { seal: keys.seal.publicKey, inbox: keys.inbox };
    const sealPq = pqPublicKey(keys.seal);
    if (sealPq !== undefined) {
        published.sealPq = sealPq;
    }
    if (keys.inboxPq !== undefined) {
        published.inboxPq = keys.inboxPq;
    }
    return published;
};

export class Keyring {
    #file: VaultFile | undefined;
    #keys: KeysFile | undefined;
    #unlocked: Unlocked | undefined;
    readonly #nonces = new NonceBook();
    readonly #lock = serialLock();
    // The files' writes, in the order they were made: `release`, `type`, `need` and `askpass` commit outside #lock.
    readonly #writes = serialLock();
    #loaded = false;
    // The unlock kept across restarts, and the yeses that stand for a password again (passwords/kept.ts).
    readonly #kept: KeptUnlock;
    // The Passwords app's ops, each in a file of its own, reaching the vault through #access alone.
    readonly #access: VaultAccess;
    readonly #captures: Captures;
    readonly #appOps: AppOps;
    readonly #fills: Fills;
    readonly #needs: Needs;
    readonly #phones: Phones;
    readonly #askpass: Askpass;
    readonly #removed: RecentlyDeleted;
    readonly #sync: Sync;
    readonly #unlocking: Unlocking;
    readonly #pins: SandboxPins;

    constructor(private readonly deps: KeyringDeps) {
        this.#access = {
            deps,
            file: () => this.#file,
            keys: async () => await this.#load(),
            held: () => this.#held(),
            open: async (file, request) => await this.#open(file, request),
            current: (opened) => this.#current(opened),
            markUsed: async (opened, entry) => await this.#markUsed(opened, entry),
            commit: async (opened, pending) => await this.#commit(opened, pending),
            writeOpen: async (open) => await this.#writeOpen(open),
            record: async (record) => await this.#record(record),
            valueOf: async (doc, entry) => await this.#valueOf(doc, entry),
            allowOnce: (sandbox, name) => this.#kept.allowOnce(sandbox, name),
            fetchKeys: async (sandbox) => await this.#fetchKeys(sandbox),
            typeInto: async (place, seen, value, asked) => await this.#typeInto(place, seen, value, asked),
        };
        this.#captures = new Captures(this.#access);
        this.#appOps = new AppOps(this.#access);
        this.#fills = new Fills(this.#access, this.#captures);
        this.#needs = new Needs(this.#access);
        this.#phones = new Phones(this.#access);
        this.#askpass = new Askpass(this.#access, this.#captures);
        this.#removed = new RecentlyDeleted(this.#access);
        this.#sync = new Sync(this.#access);
        this.#pins = new SandboxPins(this.#access);
        this.#unlocking = new Unlocking({ ...this.#access, rewrap: async (wraps) => await this.#rewrap(wraps) });
        this.#kept = new KeptUnlock({
            deps,
            file: () => this.#file,
            unlocked: () => this.#unlocked,
            unlock: (unlocked) => this.#hold(unlocked),
            record: async (record) => await this.#record(record),
            // what waits is taken in at the next unlock if it cannot be now, as before
            takeIn: (opened) => void this.#lock(async () => await this.#takeInPending(opened)).catch(() => undefined),
        });
    }

    // ---- files and the vault's state ----

    async #load(): Promise<KeysFile> {
        if (!this.#loaded || this.#keys === undefined) {
            this.#file = await this.deps.vault.read();
            this.#keys = await this.deps.keys.read();
            this.#loaded = true;
        }
        await this.#kept.resumeOnce();
        return this.#keys;
    }

    // The unlock's key is a copy of its own, and what an op is handed is another: a lock zeroes the unlock's (#forget), and
    // an op still waiting on a person then must not seal the vault under those zeros, which nothing opens again.
    #hold(unlocked: Unlocked): void {
        this.#unlocked = { ...unlocked, key: Buffer.from(unlocked.key) };
    }

    #held(): { key: Buffer; doc: VaultDocument } | undefined {
        if (this.#unlocked !== undefined && !isUnlocked(this.#unlocked.until, this.deps.now())) {
            this.#forget();
        }
        return this.#unlocked === undefined ? undefined : { key: Buffer.from(this.#unlocked.key), doc: this.#unlocked.doc };
    }

    // The document as it is now, for an op that opened it before waiting on something: a password saved meanwhile must
    // not be written over.
    #current(opened: { doc: VaultDocument; key: Buffer }): VaultDocument {
        return this.#held()?.doc ?? (this.#file === undefined ? opened.doc : openDocument(opened.key, this.#file.sealed));
    }

    #forget(): void {
        this.#unlocked?.key.fill(0);
        this.#unlocked = undefined;
        this.#kept.forgetYeses();
        this.#askpass.forget();
        this.deps.backends.forget();
    }

    // `slot`: where an unlock is told of a Hello signature worth wrapping the key under again (passwords/unlocking.ts).
    #opener(file: VaultFile, slot?: HelloSlot): VaultOpener {
        const withPassphrase = async (passphrase: string): Promise<Buffer | undefined> => await unwrapPassphrase(file.wraps, passphrase);
        const master = hasMasterPassword(file.wraps);
        const hello = helloWrapOf(file.wraps);
        return hello === undefined ? { withPassphrase, master } : { withPassphrase, master, hello: helloOpener(this.deps, hello, slot) };
    }

    // Asks the person when `person` says to or the vault is locked, and opens the inner document with what the answer gave.
    // Offered choices, the person picks one in the keyring's own dialog first, and the verified yes then names it.
    async #open(file: VaultFile, request: OpenRequest, slot?: HelloSlot): Promise<Opened | Refusal> {
        const held = this.#held();
        if (held !== undefined && !request.person) {
            return { doc: held.doc, key: held.key, asked: false, how: undefined };
        }
        // The person said yes to this same password a moment ago: it goes again unasked, for as long as they chose.
        const again = request.again;
        if (held !== undefined && again !== undefined && this.#kept.saidYesLately(again, settingsOf(held.doc))) {
            return { doc: held.doc, key: held.key, asked: false, how: "again" };
        }
        const opened = await this.#openAsking(file, request, slot);
        // In Comfort nobody was asked, so there is no yes that Secure, picked a moment later, could go on from.
        if (again !== undefined && !("ok" in opened) && opened.how !== "comfort") {
            this.#kept.saidYes(again);
        }
        return opened;
    }

    async #openAsking(file: VaultFile, request: OpenRequest, slot?: HelloSlot): Promise<Opened | Refusal> {
        const held = this.#held();
        const picked = await this.#choose(request);
        if (!picked.ok) {
            return picked;
        }
        const chosen = picked.choice;
        const label = request.choices?.find((choice) => choice.id === chosen)?.label;
        const message = label === undefined ? request.message : `${request.message} You chose: ${label}.`;
        const answer = await this.deps.consent.ask({
            title: request.title,
            message,
            unlock: held === undefined,
            opener: this.#opener(file, slot),
            posture: this.#settings()?.posture,
            granted: request.granted,
        });
        if (!answer.ok) {
            return fromConsent(answer);
        }
        const key = held?.key ?? answer.vaultKey;
        if (key === undefined) {
            return refuse("locked", "Passwords could not be opened with that answer: unlock it with its passphrase or recovery key.");
        }
        try {
            // Read after the answer, which may have taken minutes.
            const doc = held === undefined ? openDocument(key, (this.#file ?? file).sealed) : this.#current(held);
            return { doc, key, asked: true, how: answer.how, choice: chosen };
        } catch (error) {
            return refuse("unavailable", error instanceof Error ? error.message : "The vault could not be opened.");
        }
    }

    // The choice a request offers, by its id: the dialog's answer, or the first choice where no dialog can be shown.
    async #choose(request: OpenRequest): Promise<{ readonly ok: true; readonly choice: string | undefined } | Refusal> {
        const choices = request.choices;
        const choose = this.deps.consent.choose;
        if (choices === undefined || choices.length === 0 || choose === undefined) {
            return { ok: true, choice: choices?.[0]?.id };
        }
        const picked = await choose({ title: request.title, message: request.message, choices });
        if (picked.kind === "cancelled") {
            return refuse("declined", "The person at the computer said no.");
        }
        return { ok: true, choice: picked.kind === "chosen" ? picked.id : choices[0]?.id };
    }

    // The copies kept in sandboxes, sealed afresh to each one's key whenever the document changes.
    #copiesOf(doc: VaultDocument, entries: readonly StoredEntry[]): Record<string, SealedCopy[]> {
        const copies = new Map<string, SealedCopy[]>();
        for (const entry of entries) {
            for (const share of entry.shares) {
                const pin = doc.pins[share.sandbox];
                if (share.mode === "copy" && entry.value !== undefined && pin !== undefined) {
                    const sealed = seal({ key: pin.seal, pq: pin.sealPq }, entry.value, { kind: "copy", sandbox: share.sandbox, secret: entry.name, updatedAt: entry.updatedAt });
                    copies.set(share.sandbox, [...(copies.get(share.sandbox) ?? []), { name: entry.name, sealed, updatedAt: entry.updatedAt }]);
                }
            }
        }
        return Object.fromEntries(copies);
    }

    // Writes a changed document: the sealed part, the open part rebuilt from it, and the pins keys.json carries for
    // checking a grant while locked.
    async #commit(opened: { doc: VaultDocument; key: Buffer }, pending?: PendingParts): Promise<void> {
        const file = this.#file;
        if (file === undefined || this.#keys === undefined) {
            throw new Error("committing a vault that was never set up");
        }
        const doc = withoutExpired({ ...opened.doc, revision: opened.doc.revision + 1 }, this.deps.now());
        const entries = Object.values(doc.entries).filter((entry) => entry.deleted !== true);
        const open: OpenPart = {
            entries: entries.map(entryInfoOf),
            backends: doc.backends.map((backend) => backend.backend),
            peers: doc.peers,
            revision: doc.revision,
            copies: this.#copiesOf(doc, entries),
            pendingInbox: pending?.pendingInbox ?? file.open.pendingInbox,
            pendingSync: pending?.pendingSync ?? file.open.pendingSync,
        };
        this.#openExtras(open, doc, file.open, pending);
        const next: VaultFile = { ...file, sealed: sealDocument(opened.key, doc), open };
        const keys = keysMirroring(this.#keys, doc);
        this.#keys = keys;
        await this.#write(next, doc, keys);
    }

    // What is written is what every op reads from here on, so one that comes while the disk is busy builds on it instead
    // of writing over it. A write that fails is taken back, unless another has built on it since.
    async #write(next: VaultFile, doc?: VaultDocument, keys?: KeysFile): Promise<void> {
        const before = { file: this.#file, doc: this.#unlocked?.doc };
        this.#file = next;
        if (doc !== undefined && this.#unlocked !== undefined) {
            this.#unlocked = { ...this.#unlocked, doc };
        }
        await this.#writes(async () => {
            try {
                await this.deps.vault.write(next);
            } catch (error) {
                if (this.#file === next) {
                    this.#file = before.file;
                    if (before.doc !== undefined && this.#unlocked !== undefined) {
                        this.#unlocked = { ...this.#unlocked, doc: before.doc };
                    }
                }
                throw error;
            }
            if (keys !== undefined) {
                await this.deps.keys.write(keys);
            }
        });
    }

    // The Passwords app's parts of the open part: the settings and phones as the inner document has them, and what waits.
    #openExtras(open: OpenPart, doc: VaultDocument, before: OpenPart, pending: PendingParts | undefined): void {
        if (doc.settings !== undefined) {
            open.settings = doc.settings;
        }
        const phones = Object.entries(doc.phones ?? {}).map(([device, pin]) => ({ device, label: pin.keys.label, pairedAt: pin.pairedAt }));
        if (phones.length > 0) {
            open.phones = phones;
        }
        const captures = pending?.pendingCaptures ?? before.pendingCaptures;
        if (captures !== undefined && captures.length > 0) {
            open.pendingCaptures = captures;
        }
        const needs = pending?.pendingNeeds ?? before.pendingNeeds;
        if (needs !== undefined && needs.length > 0) {
            open.pendingNeeds = needs;
        }
        const seen = pending?.pendingSeen ?? before.pendingSeen;
        if (seen !== undefined && seen.length > 0) {
            open.pendingSeen = seen;
        }
        if (doc.trash !== undefined && doc.trash.length > 0) {
            open.trash = removedInfoOf(doc.trash);
        }
    }

    // Writes the vault file with other wraps (passwords/unlocking.ts): a way of unlocking added or taken away.
    async #rewrap(wraps: readonly Wrap[]): Promise<void> {
        const file = this.#file;
        if (file === undefined) {
            throw new Error("rewrapping a vault that was never set up");
        }
        await this.#write({ ...file, wraps: [...wraps] });
    }

    // Writes only the open part, for what arrives while locked.
    async #writeOpen(open: OpenPart): Promise<void> {
        const file = this.#file;
        if (file !== undefined) {
            await this.#write({ ...file, open });
        }
    }

    // Clicking in the app is no answer to a question, so what went through in Comfort is not recorded as asked about.
    async #record(record: AuditRecord): Promise<void> {
        try {
            await this.deps.audit(this.deps.caller !== undefined && isComfort(this.#settings()) ? { ...record, asked: undefined, how: record.how === undefined ? undefined : "comfort" } : record);
        } catch {
            // a full disk must not turn a decision already made into a different one
        }
    }

    async #valueOf(doc: VaultDocument, entry: StoredEntry): Promise<ValueRead> {
        if (entry.backend !== undefined) {
            const read = await this.deps.backends.read(entry.backend, doc.backends, (name) => Promise.resolve(doc.entries[name]?.value));
            return read.ok ? read : refuse(read.code, read.reason);
        }
        return entry.value === undefined ? refuse("unknown", `${entry.name} holds no value.`) : { ok: true, value: entry.value };
    }

    async #fetchKeys(sandbox: string): Promise<KeyringSandboxKeys | Refusal> {
        try {
            return KeyringSandboxKeysSchema.parse(await this.deps.fetchKeys(sandbox));
        } catch (error) {
            const why = error instanceof Error ? `: ${error.message}` : "";
            return refuse("unavailable", `${hostOf(sandbox)} did not hand over its keys${why}. Is the sandbox running and reachable from this computer?`);
        }
    }

    // The person's settings: the inner document's while unlocked, the open part's while locked.
    #settings(): KeyringSettings | undefined {
        return this.#held()?.doc.settings ?? this.#file?.open.settings;
    }

    #shown(name: string): EntryInfo | undefined {
        return this.#file?.open.entries.find((entry) => entry.name === name);
    }

    // ---- dispatch ----

    async handle(request: KeyringRequest): Promise<KeyringResponse<Op>> {
        await this.#load();
        if (this.deps.caller?.() === "program" && !mayAnyProgram(request)) {
            return refuse("declined", ONLY_ON_SCREEN);
        }
        if (isRelayed(request)) {
            return await this.#relayed(request);
        }
        if (isWays(request)) {
            return await this.#ways(request);
        }
        return isApp(request) ? await this.#app(request) : await this.#local(request);
    }

    // What this computer's own programs ask: its CLI, the desktop app, intentic-askpass.
    async #local(request: LocalRequest): Promise<KeyringResponse<Op>> {
        switch (request.op) {
            case "state":
                return await this.state();
            case "setup":
                return await this.#lock(async () => await this.setup(request.passphrase, request.hello, request.master));
            case "unlock":
                return await this.#lock(async () => await this.unlock(request.minutes));
            case "lock":
                if (isComfort(this.#settings())) {
                    return refuse("declined", "In Comfort, Passwords stays open. Secure can lock it.");
                }
                // The person's own Lock: the unlock kept across restarts goes with it, so the next one asks.
                this.#forget();
                await this.#kept.forgetKept();
                await this.#record({ op: "lock", outcome: "done" });
                return { ok: true };
            case "list":
                return this.list();
            case "add":
                return await this.#lock(async () => await this.add(request));
            case "edit":
                return await this.#lock(async () => await this.edit(request));
            case "remove":
                return await this.#lock(async () => await this.#removed.remove(request.name));
            case "share":
                return await this.#lock(async () => await this.share(request));
            case "unshare":
                return await this.#lock(async () => await this.unshare(request.name, request.sandbox));
            case "backend":
                return await this.#lock(async () => await this.backend(request.config));
            case "askpass":
                return await this.#askpass.askpass(request.prompt, request.parent);
            case "git-credential":
                return await this.#lock(async () => await this.#askpass.gitCredential(request.action, request.url, request.username));
            case "consent-upgrade":
                return await this.consentUpgrade(request.version);
            case "own-sandboxes":
                return await this.#lock(async () => await this.#ownSandboxes(request.sandboxes));
        }
    }

    // The Passwords app's own ops on this computer (2026-10-19): its list's companions, its settings, its fills.
    async #app(request: AppRequest): Promise<KeyringResponse<Op>> {
        switch (request.op) {
            case "capture-batch":
                return await this.#lock(async () => await this.#captures.batch(request.items, request.from));
            case "undo-capture":
                return await this.#lock(async () => await this.#captures.undo(request.name, request.at));
            case "seen":
                return await this.#lock(async () => await this.#captures.seen(request.names));
            case "reveal":
                return await this.#appOps.reveal(request.name, request.version);
            case "copy":
                return await this.#appOps.copy(request.name, request.field, request.clearAfterSeconds);
            case "history":
                return await this.#appOps.history(request.name);
            case "restore":
                return await this.#lock(async () => await this.#appOps.restore(request.name, request.version));
            case "settings": {
                const phones = this.#file?.open.phones;
                return phones === undefined ? { ok: true, settings: this.#appOps.settings() } : { ok: true, settings: this.#appOps.settings(), phones };
            }
            case "set-settings":
                return await this.#lock(async () => await this.#kept.retimeAfter(this.#appOps.settings(), await this.#appOps.setSettings(request.patch)));
            case "activity":
                return await this.#appOps.activity(request.name, request.limit);
            case "fill-window":
                return await this.#lock(async () => await this.#fills.fillWindow(request.name));
            case "fill-value":
                return await this.#lock(async () => await this.#appOps.fillValue(request.origin, request.name));
            case "candidates":
                return this.#appOps.candidates(request.origin);
            case "needs":
                return this.#needs.needs();
            case "answer-need":
                return await this.#lock(async () => await this.#needs.answerNeed(request.id, request.answer, request.name, request.sealed, request.at));
        }
    }

    // Recently deleted (passwords/removed.ts) and the ways of unlocking (passwords/unlocking.ts).
    async #ways(request: WaysRequest): Promise<KeyringResponse<Op>> {
        switch (request.op) {
            case "recently-deleted":
                return this.#removed.list();
            case "undo-remove":
                return await this.#lock(async () => await this.#removed.undo(request.name));
            case "purge":
                return await this.#lock(async () => await this.#removed.purge(request.name));
            case "add-hello":
                return await this.#lock(async () => await this.#unlocking.addHello());
            case "set-master-password":
                return await this.#lock(async () => await this.#unlocking.setMasterPassword(request.sealed));
            case "remove-master-password":
                return await this.#lock(async () => await this.#unlocking.removeMasterPassword());
        }
    }

    // What intentic-machine relays for a sandbox.
    async #relayed(request: RelayedRequest): Promise<KeyringResponse<Op>> {
        switch (request.op) {
            case "shares":
                return this.shares(request.sandbox);
            case "release":
                return await this.release(request.grant);
            case "type":
                return await this.type(request.input.grant, request.input.sealed);
            case "inbox":
                return await this.#lock(async () => await this.inbox(request.item));
            case "copies":
                return { ok: true, copies: this.#file?.open.copies[sandboxKey(request.sandbox)] ?? [] };
            case "sync-state":
                return await this.#sync.state();
            case "sync-pair":
                return await this.#lock(async () => await this.#sync.pair(request.pair));
            case "sync-outbox":
                return await this.#lock(async () => await this.#sync.outbox());
            case "sync-deliver":
                return await this.#lock(async () => await this.#sync.deliver(request.deliver.items));
            case "capture":
                return await this.#lock(async () => await this.#captures.capture(request.item, request.sandbox));
            // Not under the lock: a need may wait minutes on a person, and the vault's other ops must not wait with it.
            case "need":
                return await this.#needs.need(request.sandbox, request.need);
            case "phone-pair":
                return await this.#lock(async () => await this.#phones.pair(request.sandbox, request.phone));
            case "phone-fill":
                return await this.#lock(async () => await this.#phones.fill(request.sandbox, request.fill));
        }
    }

    /** What a backup of this PC's, or of another, brings back (passwords/returned.ts). `key` opens this vault, locked or not. */
    async takeIn(returned: VaultDocument, key: Buffer): Promise<void> {
        await this.#lock(async () => {
            await this.#load();
            const file = this.#file;
            if (file === undefined) {
                return;
            }
            const doc = this.#held()?.doc ?? openDocument(key, file.sealed);
            const next = withReturned(doc, returned);
            if (next !== doc) {
                await this.#commit({ doc: next, key });
                await this.#record({ op: "import", outcome: "saved", target: "backup" });
            }
        });
    }

    // Which sandboxes are the person's own, as the app says at its start and whenever that changes. What waits under
    // Requests from one of them is settled at once.
    async #ownSandboxes(sandboxes: readonly string[]): Answer<"own-sandboxes"> {
        const file = this.#file;
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        const held = this.#held();
        if (this.deps.caller === undefined || held === undefined) {
            return refuse("unavailable", this.deps.caller === undefined ? "Passwords on this computer asks about each sandbox by itself." : "Passwords is locked.");
        }
        const doc = withOwnSandboxes(held.doc, sandboxes);
        if (doc !== held.doc) {
            await this.#commit({ doc, key: held.key });
            await this.#needs.settle();
        }
        return { ok: true };
    }

    // ---- the vault's own ops ----

    async state(): Answer<"state"> {
        const file = this.#file;
        const keys = await this.#load();
        const held = this.#held();
        const hello = this.deps.consent.hello;
        // The last answer will do: a state read must not wait behind a prompt on the session helper's one line.
        const helloHere = hello !== undefined && (await hello.available({ cached: true }));
        const helloReady = helloHere && (file === undefined || helloWrapOf(file.wraps) !== undefined);
        const state: KeyringState = {
            version: this.deps.version,
            locked: held === undefined,
            unlock: helloReady ? ["hello", "passphrase"] : ["passphrase"],
            pendingInbox: file?.open.pendingInbox.length ?? 0,
            pendingCaptures: file?.open.pendingCaptures?.length ?? 0,
            // A grant from a sandbox may carry its hsig/1 signature: this keyring checks it (policy.ts acceptGrant).
            grantSigs: [KEYRING_GRANT_SIG_SUITE],
        };
        if (file !== undefined) {
            state.remember = (held === undefined ? file.open.settings : held.doc.settings)?.remember ?? DEFAULT_SETTINGS.remember;
            state.helloAddable = helloHere && helloWrapOf(file.wraps) === undefined;
            state.masterPassword = hasMasterPassword(file.wraps);
            state.recentlyDeleted = this.#removed.items().length;
            const posture = this.#settings()?.posture;
            if (posture !== undefined) {
                state.posture = posture;
            }
        }
        if (this.#unlocked !== undefined && held !== undefined) {
            state.unlockedUntil = this.#unlocked.until;
        }
        const published = file === undefined ? undefined : publishedKeys(keys);
        if (published !== undefined) {
            state.keys = published;
        }
        return { ok: true, state, setUp: file !== undefined };
    }

    // `passphrase` is the recovery key; `master` the passphrase the person chose, wrapped first so the answer typed most
    // often is the first one tried (vault.ts unwrapPassphrase).
    async setup(passphrase: string, withHello: boolean, master?: string): Answer<"setup"> {
        if (this.#file !== undefined) {
            return refuse("declined", "This keyring is set up already. To start over, move ~/.intentic/keyring/vault.json aside first: it is the only copy of what it holds.");
        }
        const problem = master === undefined ? undefined : passphraseProblem(master);
        if (problem !== undefined) {
            return refuse("declined", problem);
        }
        const key = newVaultKey();
        const doc: VaultDocument = { v: 1, revision: 0, entries: {}, inbox: newSealKeyPair(), sync: newSealKeyPair(), peers: [], backends: [], pins: {} };
        const settings = this.deps.firstSettings;
        if (settings !== undefined) {
            doc.settings = settings;
        }
        const cost = this.deps.scrypt ?? SCRYPT_COST;
        const wraps: Wrap[] = [...(master === undefined ? [] : [await wrapWithPassphrase(key, master, cost, "master")]), await wrapWithPassphrase(key, passphrase, cost)];
        const hello = this.deps.consent.hello;
        let how = "passphrase";
        if (withHello && hello !== undefined && (await hello.available())) {
            const challenge = helloChallenge();
            const enrolled = await hello.enrol(this.deps.helloCredential, challenge, {
                title: "Set up the Intentic keyring",
                message: master === undefined ? "Windows Hello will unlock the keyring on this computer. Your recovery key still opens it if Hello is ever reset." : "Windows Hello will unlock the keyring on this computer. Your passphrase still opens it if Hello is ever reset, and your recovery key is the backup.",
            });
            const wrapped = enrolled.ok ? await wrapForHello(this.deps, key, { credential: this.deps.helloCredential, challenge, signature: enrolled.value.signature, publicKey: enrolled.value.publicKey }) : undefined;
            if (wrapped?.ok === true) {
                wraps.push(wrapped.wrap);
                how = "hello";
            }
        }
        this.#file = { v: 1, wraps, sealed: sealDocument(key, doc), open: emptyOpenPart() };
        this.#hold({ key, doc, until: this.#kept.until(settings ?? DEFAULT_SETTINGS, SETUP_UNLOCK_MINUTES) });
        await this.#commit({ doc, key });
        await this.#kept.keep(settings ?? DEFAULT_SETTINGS);
        await this.#record({ op: "setup", outcome: "done", how });
        return { ok: true };
    }

    async unlock(minutes: number): Answer<"unlock"> {
        const file = this.#file;
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        const pending = file.open.pendingInbox;
        const captured = file.open.pendingCaptures?.length ?? 0;
        const waiting = pending.length === 0 ? "" : ` Waiting to be taken in: ${pending.map((item) => `${item.item.name} from ${hostOf(item.item.sandbox)}`).join(", ")}.`;
        const saving = captured === 0 ? "" : ` And save ${String(captured)} new ${captured === 1 ? "password" : "passwords"}.`;
        const slot: HelloSlot = {};
        const title = "Unlock the Intentic keyring";
        const length = unlockWords(keptUnlockMs(withDefaults(file.open.settings)), minutes);
        const opened = await this.#open(file, { title, message: `${length} entries shared "while you're here" go to their sandboxes without asking.${waiting}${saving}`, person: true }, slot);
        if ("ok" in opened) {
            slot.hello?.enrolment.signature.fill(0);
            await this.#record({ op: "unlock", outcome: "refused", code: opened.code });
            return opened;
        }
        const settings = settingsOf(opened.doc);
        const until = this.#kept.until(settings, minutes);
        this.#hold({ key: opened.key, doc: opened.doc, until });
        await this.#kept.keep(settings);
        await this.#unlocking.rewrapHello(slot, opened.key);
        await this.#takeInPending(opened);
        await this.#record({ op: "unlock", outcome: "done", how: opened.how });
        // After the answer, behind whatever is asked next: each sandbox pinned before it showed a post-quantum key is
        // asked for it from its own address (passwords/pins.ts), which may take a network round trip each.
        // a sandbox that cannot be reached keeps its pin as it is, and is asked again after the next unlock
        void this.#lock(async () => await this.#pins.completeAll()).catch(() => undefined);
        return { ok: true, unlockedUntil: until };
    }

    // What arrived while locked: inbox items (named in the unlock prompt, so its yes takes them in) and sync items. And
    // the inbox and sync keys of a vault from before post-quantum keys get their post-quantum seeds (2026-12-01): their
    // X25519 keys stay, so every pairing and pin of them stays good.
    async #takeInPending(opened: { doc: VaultDocument; key: Buffer }): Promise<void> {
        const file = this.#file;
        const captures = file?.open.pendingCaptures ?? [];
        const seen = file?.open.pendingSeen ?? [];
        const now = this.#current(opened);
        const completed = now.inbox.pq === undefined || now.sync.pq === undefined;
        if (file === undefined || (!completed && file.open.pendingInbox.length === 0 && file.open.pendingSync.length === 0 && captures.length === 0 && seen.length === 0)) {
            return;
        }
        let doc: VaultDocument = { ...now, inbox: withPq(now.inbox), sync: withPq(now.sync) };
        for (const { item } of file.open.pendingInbox) {
            const taken = await this.#inboxInto(doc, item);
            if (taken.ok) {
                doc = taken.doc;
            } else {
                await this.#record({ op: "inbox", outcome: "refused", code: taken.refusal.code, secret: item.name, sandbox: item.sandbox, reason: taken.refusal.refusal });
            }
        }
        doc = this.#sync.merge(doc, file.open.pendingSync).doc;
        doc = seenIn(this.#captures.takeIn(doc, captures), new Set(seen));
        await this.#commit({ doc, key: opened.key }, { pendingInbox: [], pendingSync: [], pendingCaptures: [], pendingSeen: [] });
    }

    list(): KeyringResponse<"list"> {
        const held = this.#held();
        const open = this.#file?.open;
        if (held === undefined) {
            return { ok: true, entries: open?.entries ?? [], backends: open?.backends ?? [] };
        }
        // Worked out here, from the values, while they are in memory anyway; only the verdict leaves.
        const live = liveEntries(held.doc);
        const health = healthOf(live);
        const entries = live.map((entry) => {
            const info = entryInfoOf(entry);
            const verdict = health.get(entry.name);
            if (verdict !== undefined) {
                info.health = verdict;
            }
            return info;
        });
        return { ok: true, entries, backends: open?.backends ?? [] };
    }

    // The value an add or edit brought, opened from the inbox it was sealed to.
    #sentValue(doc: VaultDocument, name: string, sealed: SealedBox): { ok: true; value: string } | Refusal {
        let value: string;
        try {
            value = unseal(doc.inbox, sealed, { kind: "inbox", sandbox: "local", secret: name });
        } catch {
            return refuse("bad-grant", "The value was not sealed to this keyring's inbox: `intentic-machine keyring status` names the right key.");
        }
        return Buffer.byteLength(value, "utf8") > VALUE_MAX_BYTES ? refuse("bad-grant", `A value holds at most ${String(VALUE_MAX_BYTES / 1024)} KiB.`) : { ok: true, value };
    }

    #addedEntry(request: RequestOf<"add">, before: StoredEntry | undefined, value: string | undefined, revision: number): StoredEntry {
        const now = this.deps.now();
        const fresh = before === undefined || before.deleted === true;
        const entry: StoredEntry = {
            name: request.name,
            rules: request.rules,
            source: request.backend?.backend ?? "keyring",
            shares: fresh ? [] : before.shares,
            createdAt: fresh ? now : before.createdAt,
            updatedAt: now,
            revision,
        };
        if (request.backend !== undefined) {
            entry.backend = request.backend;
        }
        if (value !== undefined) {
            entry.value = value;
        }
        return entry;
    }

    async add(request: RequestOf<"add">): Answer<"add"> {
        const file = this.#file;
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        if ((request.sealed === undefined) === (request.backend === undefined)) {
            return refuse("bad-grant", "An entry takes either a value or a password manager to read it from, not both and not neither.");
        }
        const existing = this.#shown(request.name);
        if (existing !== undefined && !request.replace) {
            return refuse("declined", `The keyring has an entry named ${request.name} already: replace it with --replace, or change it with \`keyring edit\`.`);
        }
        const source = request.backend === undefined ? "the value you typed" : `${request.backend.backend} (${request.backend.ref})`;
        const opened = await this.#open(file, {
            title: existing === undefined ? `Add ${request.name} to the keyring?` : `Replace ${request.name} in the keyring?`,
            message: `${request.name}: ${source}. ${rulesWords(request.rules)}.`,
            person: true,
        });
        if ("ok" in opened) {
            return opened;
        }
        const value = request.sealed === undefined ? undefined : this.#sentValue(opened.doc, request.name, request.sealed);
        if (value !== undefined && !value.ok) {
            return value;
        }
        const entry = this.#addedEntry(request, opened.doc.entries[request.name], value?.value, opened.doc.revision + 1);
        await this.#commit({ doc: withEntry(opened.doc, entry), key: opened.key });
        await this.#record({ op: "add", outcome: "done", secret: request.name, asked: opened.asked });
        return { ok: true };
    }

    async edit(request: RequestOf<"edit">): Answer<"edit"> {
        const file = this.#file;
        const shown = this.#shown(request.name);
        if (file === undefined || shown === undefined) {
            return refuse("unknown", `The keyring has no entry named ${request.name}.`);
        }
        const widening = wideningOf(shown, request.patch, request.sealed !== undefined);
        const opened = await this.#open(file, {
            title: `Change ${request.name}?`,
            message: widening.length === 0 ? `This change only narrows where ${request.name} may go.` : `This change ${widening.join("; ")}.`,
            person: widening.length > 0,
        });
        if ("ok" in opened) {
            return opened;
        }
        const entry = opened.doc.entries[request.name];
        if (entry === undefined || entry.deleted === true) {
            return refuse("unknown", `The keyring has no entry named ${request.name}.`);
        }
        // The open part may have been rewritten: what the person was not asked about must not widen anything.
        if (!opened.asked && wideningOf(entry.rules, request.patch, request.sealed !== undefined).length > 0) {
            return refuse("declined", "The entry on file differs from what this change was judged against: ask again.");
        }
        const value = request.sealed === undefined ? undefined : this.#sentValue(opened.doc, request.name, request.sealed);
        if (value !== undefined && !value.ok) {
            return value;
        }
        const changed: StoredEntry = { ...entry, rules: applyPatch(entry.rules, request.patch), updatedAt: this.deps.now(), revision: opened.doc.revision + 1 };
        // Kept from agents now, so from those that had it too: a copy goes at each sandbox's next refresh.
        if (changed.rules.ownerOnly === true) {
            changed.shares = [];
        }
        if (value !== undefined) {
            changed.value = value.value;
        }
        await this.#commit({ doc: withEntry(opened.doc, changed), key: opened.key });
        await this.#record({ op: "edit", outcome: "done", secret: request.name, asked: opened.asked, reason: widening.join("; ") });
        return { ok: true };
    }

    async share(asked: RequestOf<"share">): Answer<"share"> {
        const request = { ...asked, sandbox: sandboxKey(asked.sandbox) };
        const file = this.#file;
        const shown = this.#shown(request.name);
        if (file === undefined || shown === undefined) {
            return refuse("unknown", `The keyring has no entry named ${request.name}.`);
        }
        if (request.mode === "copy" && shown.backend !== undefined) {
            return refuse("declined", `${request.name} is read from ${shown.backend.backend} at each use, so no copy of it can be kept in a sandbox.`);
        }
        const keys = await this.#fetchKeys(request.sandbox);
        if ("ok" in keys) {
            return keys;
        }
        // Over the signing key and its post-quantum half when the sandbox shows one that belongs with it (rule 6).
        const fingerprint = keyFingerprint(keys.sign, keys.signPq !== undefined && signPqKeyFits(keys.sign, keys.signPq) ? keys.signPq : undefined);
        const known = (await this.#load()).sandboxes[request.sandbox];
        const changed = known !== undefined && pinChanged(known, keys);
        const warning = changed ? " Its keys have CHANGED since this keyring last saw it: say no unless you know why." : "";
        const opened = await this.#open(file, {
            title: `Share ${request.name} with ${hostOf(request.sandbox)}?`,
            message: `${request.name} goes to the sandbox at ${hostOf(request.sandbox)} (this computer is "${request.machine}" there): ${modeWords(request.mode)}. The sandbox's key is ${fingerprint}.${warning}`,
            person: true,
        });
        if ("ok" in opened) {
            return opened;
        }
        const entry = opened.doc.entries[request.name];
        if (entry === undefined || entry.deleted === true) {
            return refuse("unknown", `The keyring has no entry named ${request.name}.`);
        }
        if (entry.rules.ownerOnly === true) {
            return refuse("declined", `${request.name} is kept from agents: let them use it first.`);
        }
        const now = this.deps.now();
        const share: ShareInfo = { sandbox: request.sandbox, machine: request.machine, mode: request.mode, sharedAt: now };
        const shared: StoredEntry = {
            ...entry,
            shares: [...entry.shares.filter((other) => other.sandbox !== request.sandbox), share],
            notFor: entry.notFor?.filter((other) => other !== request.sandbox),
            updatedAt: now,
            revision: opened.doc.revision + 1,
        };
        const pin = repinOfFetched(opened.doc.pins[request.sandbox], keys, now);
        const doc = withEntry({ ...opened.doc, pins: { ...opened.doc.pins, [request.sandbox]: pin } }, shared);
        await this.#commit({ doc, key: opened.key });
        await this.#record({ op: "share", outcome: "done", secret: request.name, sandbox: request.sandbox, target: request.mode });
        return { ok: true, fingerprint };
    }

    async unshare(name: string, asked: string): Answer<"unshare"> {
        const sandbox = sandboxKey(asked);
        const file = this.#file;
        if (file === undefined || this.#shown(name) === undefined) {
            return refuse("unknown", `The keyring has no entry named ${name}.`);
        }
        // Narrowing: asked only when the vault is locked, since writing needs it open.
        const opened = await this.#open(file, { title: `Stop sharing ${name} with ${hostOf(sandbox)}?`, message: "The sandbox loses it, and a copy kept there is dropped at its next refresh.", person: false });
        if ("ok" in opened) {
            return opened;
        }
        const entry = opened.doc.entries[name];
        if (entry === undefined) {
            return refuse("unknown", `The keyring has no entry named ${name}.`);
        }
        const unshared: StoredEntry = { ...entry, shares: entry.shares.filter((share) => share.sandbox !== sandbox), revision: opened.doc.revision + 1 };
        // Where a sandbox of the person's own gets what it needs unasked, taking one back holds until they say otherwise.
        if (this.deps.caller !== undefined) {
            unshared.notFor = [...(entry.notFor ?? []).filter((other) => other !== sandbox), sandbox].slice(-200);
        }
        await this.#commit({ doc: withEntry(opened.doc, unshared), key: opened.key });
        await this.#record({ op: "unshare", outcome: "done", secret: name, sandbox });
        return { ok: true };
    }

    async backend(config: RequestOf<"backend">["config"]): Answer<"backend"> {
        const file = this.#file;
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        const opened = await this.#open(file, { title: `Read entries from ${config.backend}?`, message: `The keyring will run ${config.cli} to read the entries that name ${config.backend}.`, person: true });
        if ("ok" in opened) {
            return opened;
        }
        const backends = [...opened.doc.backends.filter((other) => other.backend !== config.backend), config];
        await this.#commit({ doc: { ...opened.doc, backends }, key: opened.key });
        await this.#record({ op: "backend", outcome: "done", target: config.backend });
        return { ok: true };
    }

    // ---- what a sandbox asks for ----

    shares(sandbox: string): KeyringResponse<"shares"> {
        const entries = this.#file?.open.entries ?? [];
        const pointers = entries.flatMap((entry) => entry.shares.filter((share) => share.sandbox === sandboxKey(sandbox)).map((share) => pointerOf(entry, share)));
        return { ok: true, pointers };
    }

    // The grant's entry and share, the vault opened as the share's mode says, re-checked against the inner document.
    async #grantedEntry(grant: KeyringGrant, prompt: { title: string; message: string }, extraPerson: boolean): Promise<{ opened: Opened; entry: StoredEntry } | Refusal> {
        const file = this.#file;
        const shownShare = this.#shown(grant.secret)?.shares.find((share) => share.sandbox === sandboxKey(grant.sandbox));
        if (file === undefined || shownShare === undefined) {
            return refuse("not-shared", `${grant.secret} is not shared with ${hostOf(grant.sandbox)} here.`);
        }
        const unlocked = this.#held() !== undefined;
        // "Allow once" said under Requests is the yes for this one use, where the app is where the person says it.
        const once = this.deps.caller !== undefined && unlocked && !extraPerson && this.#kept.takeOnce(sandboxKey(grant.sandbox), grant.secret);
        const opened = await this.#open(file, { ...prompt, person: (!once && modeNeedsPerson(shownShare.mode, unlocked)) || extraPerson, granted: true });
        if ("ok" in opened) {
            return opened;
        }
        const entry = opened.doc.entries[grant.secret];
        const share = shareWith(entry, grant.sandbox);
        if (entry === undefined || share === undefined) {
            return refuse("not-shared", `${grant.secret} is not shared with ${hostOf(grant.sandbox)} here.`);
        }
        if (!samePin(pinOf(await this.#load(), sandboxKey(grant.sandbox)), opened.doc.pins[sandboxKey(grant.sandbox)])) {
            return refuse("bad-grant", `The keys on file for ${hostOf(grant.sandbox)} were changed outside the keyring: share ${grant.secret} with it again.`);
        }
        // The mode on file is the one in force: one the open part understated is not given away unasked.
        if (!opened.asked && !once && modeNeedsPerson(share.mode, unlocked)) {
            return refuse("declined", "The share on file differs from what this use was judged against: the sandbox asks again.");
        }
        return { opened, entry };
    }

    async release(signed: RequestOf<"release">["grant"]): Answer<"release"> {
        const keys = await this.#load();
        const accepted = acceptGrant(signed, { pinOf: (sandbox) => pinOf(keys, sandbox), nonces: this.#nonces, now: this.deps.now() });
        if (!accepted.ok) {
            await this.#record({ op: "release", outcome: "refused", code: accepted.code, reason: accepted.reason });
            return refuse(accepted.code, accepted.reason);
        }
        const grant = accepted.grant;
        const target = releaseTargetOf(grant.target);
        if (!target.ok) {
            return refuse(target.code, target.reason);
        }
        const where = target.target.kind === "relay" ? `to be typed on ${target.target.toMachine}` : `for ${grant.detail}`;
        const conversation = grant.conversation === undefined ? "" : ` (conversation ${grant.conversation})`;
        const granted = await this.#grantedEntry(grant, { title: `Release ${grant.secret} to ${hostOf(grant.sandbox)}?`, message: `${hostOf(grant.sandbox)} asks for ${grant.secret} ${where}.${conversation}` }, false);
        if ("ok" in granted) {
            await this.#record({ op: "release", outcome: "refused", code: granted.code, secret: grant.secret, sandbox: grant.sandbox, reason: granted.refusal });
            return granted;
        }
        const value = await this.#valueOf(granted.opened.doc, granted.entry);
        // A pin from before the sandbox showed a post-quantum key is completed first, so this value already goes hybrid.
        const opened = { ...granted.opened, ...(await this.#pins.complete(granted.opened, [sandboxKey(grant.sandbox)])) };
        const pin = opened.doc.pins[sandboxKey(grant.sandbox)];
        if (!value.ok || pin === undefined) {
            return value.ok ? refuse("not-shared", `${grant.secret} is not shared with ${hostOf(grant.sandbox)} here.`) : value;
        }
        // A relay goes to the key the grant names, classical: a grant carries no post-quantum key for its target yet.
        const sealed =
            target.target.kind === "relay"
                ? seal({ key: target.target.sealTo }, value.value, { kind: "type", sandbox: grant.sandbox, secret: grant.secret, nonce: grant.nonce })
                : seal({ key: pin.seal, pq: pin.sealPq }, value.value, { kind: "release", sandbox: grant.sandbox, secret: grant.secret, nonce: grant.nonce });
        await this.#markUsed(opened, granted.entry);
        await this.#record({
            op: "release",
            outcome: "granted",
            secret: grant.secret,
            sandbox: grant.sandbox,
            target: target.target.kind === "relay" ? `relay:${target.target.toMachine}` : target.target.lane,
            asked: granted.opened.asked,
            how: granted.opened.how,
            detail: grant.detail,
            conversation: grant.conversation,
        });
        return { ok: true, sealed, asked: granted.opened.asked };
    }

    async type(signed: RequestOf<"type">["input"]["grant"], box: SealedBox | undefined): Answer<"type"> {
        const keys = await this.#load();
        const accepted = acceptGrant(signed, { pinOf: (sandbox) => pinOf(keys, sandbox), nonces: this.#nonces, now: this.deps.now() });
        if (!accepted.ok) {
            await this.#record({ op: "type", outcome: "refused", code: accepted.code, reason: accepted.reason });
            return refuse(accepted.code, accepted.reason);
        }
        const grant = accepted.grant;
        const target = typeTargetOf(grant.target);
        if (!target.ok) {
            return refuse(target.code, target.reason);
        }
        const place: Place = target.target.kind === "window" ? { kind: "window" } : { kind: "android", serial: target.target.serial };
        const countdown = target.target.kind === "window" ? (target.target.countdownSeconds ?? 0) : 0;
        if (countdown > 0) {
            await this.deps.sleep(countdown * 1000);
        }
        const looked = await this.deps.typist.inspect(place);
        if (!looked.ok) {
            return refuse("unavailable", looked.reason);
        }
        const typed = box === undefined ? await this.#typeOwn(grant, target.target, place, looked.seen) : await this.#typeSent(grant, target.target, place, looked.seen, box, keys);
        await this.#record({
            op: "type",
            outcome: typed.ok ? "granted" : "refused",
            secret: grant.secret,
            sandbox: grant.sandbox,
            program: looked.seen.focus.program,
            asked: typed.ok ? typed.asked : undefined,
            code: typed.ok ? undefined : typed.code,
            reason: typed.ok ? undefined : typed.refusal,
            detail: grant.detail,
            conversation: grant.conversation,
        });
        return typed;
    }

    // A value the sandbox sent: its own guard (the grant's) decides, and the keyring only types.
    async #typeSent(grant: KeyringGrant, target: TypeTarget, place: Place, seen: Seen, box: SealedBox, keys: KeysFile): Answer<"type"> {
        const verdict = typingDecision({ target, focus: seen.focus });
        if (verdict.verdict !== "type") {
            return refuse("guard", verdict.verdict === "refuse" ? verdict.reason : "The sandbox's guard does not cover this window.");
        }
        let value: string;
        try {
            value = unseal(keys.seal, box, { kind: "type", sandbox: grant.sandbox, secret: grant.secret, nonce: grant.nonce });
        } catch {
            return refuse("bad-grant", "The value was not sealed to this keyring for this grant.");
        }
        return await this.#typeInto(place, seen, value, false);
    }

    // The keyring's own entry: its rules decide, a miss asks the person, and the grant's list only narrows.
    async #typeOwn(grant: KeyringGrant, target: TypeTarget, place: Place, seen: Seen): Answer<"type"> {
        const shown = this.#shown(grant.secret);
        if (shown === undefined) {
            return refuse("not-shared", `${grant.secret} is not shared with ${hostOf(grant.sandbox)} here.`);
        }
        const first = typingDecision({ target, focus: seen.focus, rules: shown });
        if (first.verdict === "refuse") {
            return refuse(first.code, first.reason);
        }
        const reasons = first.verdict === "ask" ? ` It asks because ${first.reasons.join(" and ")}.` : "";
        const granted = await this.#grantedEntry(
            grant,
            { title: `Type ${grant.secret} into ${seen.focus.program}?`, message: `${hostOf(grant.sandbox)} asks to type ${grant.secret} into ${seen.focus.program} (${grant.detail}).${reasons}` },
            first.verdict === "ask",
        );
        if ("ok" in granted) {
            return granted;
        }
        // Judged again on the rules on file, which a rewritten open part cannot loosen.
        const onFile = typingDecision({ target, focus: seen.focus, rules: granted.entry.rules });
        if (onFile.verdict === "refuse" || (onFile.verdict === "ask" && !granted.opened.asked)) {
            return refuse("guard", onFile.verdict === "refuse" ? onFile.reason : "The entry on file differs from what this use was judged against: the sandbox asks again.");
        }
        const value = await this.#valueOf(granted.opened.doc, granted.entry);
        if (!value.ok) {
            return value;
        }
        const typed = await this.#typeInto(place, seen, value.value, granted.opened.asked);
        if (typed.ok) {
            await this.#markUsed(granted.opened, granted.entry);
        }
        return typed;
    }

    // An entry handed out or typed: when, for the app's "last used", and proof that a captured value works.
    // Nothing to mark once it was changed or removed since.
    async #markUsed(opened: { doc: VaultDocument; key: Buffer }, used: StoredEntry): Promise<void> {
        const doc = this.#current(opened);
        const entry = doc.entries[used.name];
        if (entry !== undefined && entry.deleted !== true && entry.updatedAt === used.updatedAt) {
            await this.#commit({ doc: withEntry(doc, usedEntry(entry, this.deps.now())), key: opened.key });
        }
    }

    // Types after looking again when a prompt took the keyboard for a moment: the window the person said yes to must be
    // the one that has it back.
    async #typeInto(place: Place, seen: Seen, value: string, asked: boolean): Answer<"type"> {
        let now = seen;
        if (asked) {
            await this.deps.sleep(FOCUS_SETTLE_MS);
            const again = await this.deps.typist.inspect(place);
            if (!again.ok || again.seen.focus.program !== seen.focus.program || again.seen.handle !== seen.handle) {
                return refuse("guard", `The focus left ${seen.focus.program} while you answered: put the cursor back where it goes and ask again.`);
            }
            now = again.seen;
        }
        const typed = await this.deps.typist.type(place, now, value);
        if (!typed.ok) {
            return refuse("guard", typed.partly ? `${typed.reason} Part of it was typed: clear that field before trying again.` : typed.reason);
        }
        return { ok: true, program: now.focus.program, field: now.focus.field === "password" ? "password" : "text", asked };
    }

    async inbox(item: KeyringInboxItem): Answer<"inbox"> {
        const file = this.#file;
        if (file === undefined) {
            return refuse("locked", NOT_SET_UP);
        }
        // Judged as it arrives (the no-downgrade rule's (c)): a sandbox that has sent a post-quantum box here does not get a
        // classical one in. One already waiting from before still opens at the unlock.
        if (!isHybridBox(item.sealed) && !classicalAccepted((await this.#load()).sandboxes[sandboxKey(item.sandbox)])) {
            await this.#record({ op: "inbox", outcome: "refused", code: "bad-grant", secret: item.name, sandbox: item.sandbox, reason: "classical after hybrid" });
            return refuse("bad-grant", `${hostOf(item.sandbox)} has sent post-quantum boxes here before, so ${item.name} sealed without one was not taken.`);
        }
        const held = this.#held();
        if (held === undefined) {
            const others = file.open.pendingInbox.filter((other) => other.item.name !== item.name || other.item.sandbox !== item.sandbox);
            await this.#writeOpen({ ...file.open, pendingInbox: [...others, { item, receivedAt: this.deps.now() }].slice(-PENDING_INBOX_MAX) });
            await this.#record({ op: "inbox", outcome: "pending", secret: item.name, sandbox: item.sandbox });
            return { ok: true, pending: true };
        }
        const theirs = isComfort(this.#settings()) && isTheirs(held.doc, item.sandbox);
        if (this.deps.caller !== undefined && !theirs) {
            return refuse("declined", `${hostOf(item.sandbox)} is not one of the sandboxes this computer keeps passwords for unasked.`);
        }
        const opened = await this.#open(file, {
            title: `Keep ${item.name} from ${hostOf(item.sandbox)}?`,
            message: `${hostOf(item.sandbox)} sends ${item.name} to be kept in this keyring, shared back with it: ${modeWords(item.mode)}.`,
            person: !theirs,
        });
        if ("ok" in opened) {
            return opened;
        }
        const taken = await this.#inboxInto(opened.doc, item);
        if (!taken.ok) {
            return taken.refusal;
        }
        await this.#commit({ doc: taken.doc, key: opened.key });
        await this.#record({ op: "inbox", outcome: "done", secret: item.name, sandbox: item.sandbox, asked: true });
        return { ok: true, pending: false };
    }

    // An inbox item opened and made an entry shared back with its sandbox, whose keys come from its own address.
    async #inboxInto(doc: VaultDocument, item: KeyringInboxItem): Promise<{ ok: true; doc: VaultDocument } | { ok: false; refusal: Refusal }> {
        let value: string;
        try {
            value = unseal(doc.inbox, item.sealed, { kind: "inbox", sandbox: item.sandbox, secret: item.name });
        } catch {
            return { ok: false, refusal: refuse("bad-grant", `${item.name} was not sealed to this keyring's inbox.`) };
        }
        const now = this.deps.now();
        const sandbox = sandboxKey(item.sandbox);
        let pin: SandboxPin | undefined = doc.pins[sandbox];
        if (pin === undefined) {
            const fetched = await this.#fetchKeys(item.sandbox);
            if ("ok" in fetched) {
                return { ok: false, refusal: fetched };
            }
            pin = pinOfFetched(fetched, now);
        }
        pin = witnessed(pin, item.sealed, now);
        const before = doc.entries[item.name];
        const kept = before === undefined || before.deleted === true ? [] : before.shares.filter((share) => share.sandbox !== sandbox);
        const entry: StoredEntry = {
            name: item.name,
            rules: { kind: item.kind, programs: item.programs, packages: [], hosts: item.hosts, anyField: false, askpass: [], askpassRememberMinutes: 0 },
            source: "keyring",
            value,
            shares: [...kept, { sandbox, machine: hostOf(sandbox), mode: item.mode, sharedAt: now }],
            createdAt: before === undefined || before.deleted === true ? now : before.createdAt,
            updatedAt: now,
            revision: doc.revision + 1,
        };
        return { ok: true, doc: withEntry({ ...doc, pins: { ...doc.pins, [sandbox]: pin } }, entry) };
    }

    // ---- this computer's own programs ----

    async consentUpgrade(version: string): Answer<"consent-upgrade"> {
        const file = this.#file;
        const answer = await this.deps.consent.ask({
            title: `Replace the keyring with version ${version}?`,
            message: `intentic-machine asks to replace the keyring program on this computer with release ${version}. Say yes if you started this update.`,
            unlock: false,
            opener: file === undefined ? undefined : this.#opener(file),
        });
        await this.#record({ op: "consent-upgrade", outcome: answer.ok ? "done" : "refused", target: version });
        return answer.ok ? { ok: true } : fromConsent(answer);
    }
}
