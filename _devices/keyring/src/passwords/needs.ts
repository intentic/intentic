import { entriesFor, originKey } from "@intentic/sandbox-contract/policy/keyring-origins";
import { grantNonce } from "@intentic/sandbox-contract/keyring-seal";
import {
    KEYRING_GRANT_TTL_MAX_MS,
    KEYRING_NEED_LIFE_MS,
    type KeyringNeed,
    type KeyringNeedAnswer,
    type KeyringPendingNeed,
    type KeyringPointer,
    type KeyringShareMode,
    type SealedBox,
} from "@intentic/sandbox-contract/schemas/keyring";
import { type Answer, NOT_SET_UP, type Opened, refuse, type VaultAccess } from "./access.js";
import { isComfort, isTheirs, withAllowed } from "./callers.js";
import { applyCapture, openedValue } from "./capture.js";
import { candidateOf, entryInfoOf, liveEntries, placeWords, settingsOf, titleOf, withEntry } from "./entries.js";
import { pinOfFetched } from "./pins.js";
import { hostOf, sandboxKey } from "../policy.js";
import type { EntryInfo, Refusal } from "../protocol.js";
import { PENDING_NEEDS_MAX, type SandboxPin, type StoredEntry, type VaultDocument } from "../vault.js";

// AN AGENT'S NEED: a sandbox asking for a credential by where it is used ("github.com", "ssh radar@build-01") rather
// than by name. The keyring finds the entries that serve that place and asks the person, in a prompt naming the sandbox,
// the place, the account and what it is for, whether this sandbox may use the one it found, and on what terms. A yes
// shares it (once: `each-use`; while I'm here; always: a copy); a no tells the sandbox nothing about what was there. A
// need nobody answers in time waits under Requests in the Passwords app for a day, and the sandbox is told `pending`.
//
// Where the system tells who asks (Intentic OS, callers.ts) no prompt comes up at an agent's word. In Comfort a sandbox of
// the person's own gets what fits as a copy, which works with this computer off too; anything else waits under Requests.
// A password the person keeps from agents (`ownerOnly`) is found by no need anywhere.

const NEED_CHOICES = [
    { id: "once", label: "Allow once" },
    { id: "while-here", label: "While I'm here" },
    { id: "always", label: "Always" },
    { id: "deny", label: "Deny" },
] as const satisfies readonly { readonly id: KeyringNeedAnswer; readonly label: string }[];

const MODE_OF = { once: "each-use", "while-here": "while-here", always: "copy" } as const satisfies Record<Exclude<KeyringNeedAnswer, "deny">, KeyringShareMode>;
const RANK = { "each-use": 0, "while-here": 1, copy: 2 } as const satisfies Record<KeyringShareMode, number>;

const answerOf = (choice: string | undefined): KeyringNeedAnswer => NEED_CHOICES.find((known) => known.id === choice)?.id ?? "once";

// The same request again: a sandbox that asks twice waits once.
const isSameNeed = (a: KeyringPendingNeed, b: KeyringPendingNeed): boolean =>
    a.sandbox === b.sandbox && a.need.username === b.need.username && originKey(a.need.origin) === originKey(b.need.origin);

// Codes that mean nobody was there to answer, rather than a no.
const NOBODY = new Set<Refusal["code"]>(["busy", "locked", "unavailable"]);

const pointerOf = (entry: StoredEntry, mode: KeyringShareMode): KeyringPointer => ({
    name: entry.name,
    mode,
    kind: entry.rules.kind,
    programs: entry.rules.programs,
    packages: entry.rules.packages,
    hosts: entry.rules.hosts,
    anyField: entry.rules.anyField,
    source: entry.source,
    updatedAt: entry.updatedAt,
});

const whoAsks = (sandbox: string): string => `${hostOf(sandbox)}'s agent`;

const needWords = (sandbox: string, need: KeyringNeed, user: string | undefined): string => {
    const account = user === undefined ? "" : ` as ${user}`;
    const conversation = need.conversation === undefined ? "" : ` (conversation ${need.conversation})`;
    return `${whoAsks(sandbox)} wants to sign in to ${placeWords(need.origin)}${account}: ${need.detail}.${conversation}`;
};

type Shared = { readonly ok: true; readonly doc: VaultDocument; readonly pointer: KeyringPointer } | Refusal;

// Which of a need's matches the app's answer names: the one asked for, else the best; none, when the person typed one.
const pickedFor = (waiting: KeyringPendingNeed, name: string | undefined, sealed: SealedBox | undefined): { readonly ok: true; readonly name: string | undefined } | Refusal => {
    const chosen = name ?? waiting.matches[0];
    if (chosen !== undefined && !waiting.matches.includes(chosen)) {
        return refuse("unknown", `${chosen} is not one of the passwords that fit this request.`);
    }
    return chosen === undefined && sealed === undefined ? refuse("unknown", "Nothing fits this request: type the password once to answer it.") : { ok: true, name: chosen };
};

export class Needs {
    #pending: KeyringPendingNeed[] | undefined;

    constructor(private readonly vault: VaultAccess) {}

    // The waiting needs, read once from the open part (the keyring may have restarted), each kept a day.
    #list(): KeyringPendingNeed[] {
        const now = this.vault.deps.now();
        this.#pending = (this.#pending ?? this.vault.file()?.open.pendingNeeds ?? []).filter((need) => now - need.at < KEYRING_NEED_LIFE_MS);
        return this.#pending;
    }

    async #save(pending: KeyringPendingNeed[]): Promise<void> {
        this.#pending = pending.slice(-PENDING_NEEDS_MAX);
        const file = this.vault.file();
        if (file !== undefined) {
            await this.vault.writeOpen({ ...file.open, pendingNeeds: this.#pending });
        }
    }

    #shown(): EntryInfo[] {
        const held = this.vault.held();
        return held === undefined ? (this.vault.file()?.open.entries ?? []) : liveEntries(held.doc).map(entryInfoOf);
    }

    async need(asked: string, need: KeyringNeed): Answer<"need"> {
        const file = this.vault.file();
        if (file === undefined) {
            return refuse("no-keyring", NOT_SET_UP);
        }
        const sandbox = sandboxKey(asked);
        const all = this.#shown();
        const matching = (entries: readonly EntryInfo[]): string[] => entriesFor(entries.map(candidateOf), need.origin, need.username).map((match) => match.name);
        const matches = matching(all.filter((entry) => entry.ownerOnly !== true));
        // One the person keeps from agents reads as none, and is not asked to be typed again either.
        if (matches.length === 0 && (!need.typeOnce || matching(all).length > 0)) {
            return refuse("unknown", `This computer has no password for ${placeWords(need.origin)} that agents may use.`);
        }
        const waiting: KeyringPendingNeed = { id: grantNonce(), sandbox, need, matches, at: this.vault.deps.now() };
        if (this.vault.deps.caller !== undefined) {
            return await this.#unprompted(waiting);
        }
        const answered = matches.length > 0 ? this.#askMatch(waiting, matches) : this.#askTypeOnce(waiting);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<"late">((resolve) => {
            timer = setTimeout(() => resolve("late"), this.vault.deps.needWaitMs ?? KEYRING_GRANT_TTL_MAX_MS);
            timer.unref?.();
        });
        const first = await Promise.race([answered, late]);
        clearTimeout(timer);
        if (first !== "late" && !(!first.ok && NOBODY.has(first.code))) {
            await this.vault.record({ op: "need", outcome: first.ok ? "granted" : "refused", secret: first.ok ? first.pointer.name : undefined, sandbox, code: first.ok ? undefined : first.code, detail: need.detail, asked: true });
            return first;
        }
        await this.#save([...this.#list(), waiting]);
        // The prompt may still be open: its answer, when it comes, settles the request it left waiting.
        if (first === "late") {
            void answered.then(async (settled) => {
                if (settled.ok || !NOBODY.has(settled.code)) {
                    await this.#save(this.#list().filter((other) => other.id !== waiting.id));
                }
            });
        }
        await this.vault.record({ op: "need", outcome: "pending", sandbox, detail: need.detail });
        return refuse("pending", `Nobody answered at the computer yet: the request waits in Passwords under Requests.`);
    }

    // Answered with no prompt, or kept for the person to answer.
    async #unprompted(waiting: KeyringPendingNeed): Answer<"need"> {
        const { sandbox, need } = waiting;
        const given = await this.#given(waiting);
        if (given !== undefined) {
            await this.vault.record({ op: "need", outcome: given.ok ? "granted" : "refused", secret: given.ok ? given.pointer.name : undefined, sandbox, code: given.ok ? undefined : given.code, detail: need.detail });
            return given.ok ? { ok: true, pointer: given.pointer, asked: false, saved: false } : given;
        }
        await this.#save([...this.#list().filter((other) => !isSameNeed(other, waiting)), waiting]);
        await this.vault.record({ op: "need", outcome: "pending", sandbox, detail: need.detail });
        return refuse("pending", "It waits for the person in Passwords on their computer, under Requests.");
    }

    // What `waiting` gets unasked: an entry it has already, or in Comfort one that fits, shared for good with a sandbox of the
    // person's own. Undefined where that is the person's to say.
    async #given(waiting: KeyringPendingNeed): Promise<Shared | undefined> {
        const held = this.vault.held();
        if (held === undefined) {
            return undefined;
        }
        const fits = waiting.matches.flatMap((name) => held.doc.entries[name] ?? []).filter((entry) => entry.deleted !== true && entry.rules.ownerOnly !== true);
        const has = fits.flatMap((entry) => entry.shares.filter((share) => share.sandbox === waiting.sandbox && share.mode !== "each-use").map((share) => pointerOf(entry, share.mode)))[0];
        if (has !== undefined) {
            return { ok: true, doc: held.doc, pointer: has };
        }
        const best = fits.find((entry) => entry.notFor?.includes(waiting.sandbox) !== true);
        if (best === undefined || !isComfort(settingsOf(held.doc)) || !isTheirs(held.doc, waiting.sandbox)) {
            return undefined;
        }
        const pinned = await this.#pinned(held.doc, waiting.sandbox);
        if (!pinned.ok) {
            return pinned;
        }
        // As it is by now: the sandbox was asked for its key meanwhile.
        const now = this.vault.current(held);
        const shared = await this.#shareInto({ ...now, pins: { ...now.pins, [waiting.sandbox]: pinned.pin } }, best.name, waiting.sandbox, "copy");
        if (shared.ok) {
            await this.vault.commit({ doc: shared.doc, key: held.key });
        }
        return shared;
    }

    /** After the person's own sandboxes were told: what waits from one of them gets its answer. */
    async settle(): Promise<void> {
        for (const waiting of this.#list()) {
            const given = await this.#given(waiting);
            if (given?.ok === true) {
                await this.#save(this.#list().filter((other) => other.id !== waiting.id));
                await this.vault.record({ op: "need", outcome: "granted", secret: given.pointer.name, sandbox: waiting.sandbox, detail: waiting.need.detail });
            }
        }
    }

    // A match: the person chooses how it is shared, then says a verified yes to that.
    async #askMatch(waiting: KeyringPendingNeed, matches: readonly string[]): Answer<"need"> {
        const file = this.vault.file();
        const shown = this.#shown().find((entry) => entry.name === matches[0]);
        if (file === undefined || shown === undefined) {
            return refuse("unknown", `Nothing is saved on this computer for ${placeWords(waiting.need.origin)}.`);
        }
        const opened = await this.vault.open(file, { title: `Let ${whoAsks(waiting.sandbox)} sign in?`, message: needWords(waiting.sandbox, waiting.need, shown.username), person: true, choices: NEED_CHOICES });
        if ("ok" in opened) {
            return opened;
        }
        const answer = answerOf(opened.choice);
        if (answer === "deny") {
            return refuse("declined", "The person at the computer said no.");
        }
        return await this.#shareAnswer(opened, shown.name, waiting.sandbox, answer, false);
    }

    // No match, and the sandbox asked for the box: the person types it once, then says how it is shared.
    async #askTypeOnce(waiting: KeyringPendingNeed): Answer<"need"> {
        const file = this.vault.file();
        const box = this.vault.deps.consent.askValue;
        if (file === undefined || box === undefined) {
            return refuse("unavailable", "This computer cannot show Passwords' own box to type it once.");
        }
        const place = placeWords(waiting.need.origin);
        const typed = await box({
            title: `${whoAsks(waiting.sandbox)} needs a password for ${place}`,
            message: `${whoAsks(waiting.sandbox)} needs a password for ${place} (${waiting.need.detail}): type it once. Passwords keeps it here and shares it with ${hostOf(waiting.sandbox)} as you choose next.`,
            remember: true,
            username: { value: waiting.need.username },
        });
        if (typed.kind !== "answered") {
            return typed.kind === "cancelled" ? refuse("declined", "The person at the computer closed the box.") : refuse("unavailable", typed.reason);
        }
        const opened = await this.vault.open(file, { title: `Share ${place} with ${hostOf(waiting.sandbox)}?`, message: needWords(waiting.sandbox, waiting.need, typed.username ?? waiting.need.username), person: true, choices: NEED_CHOICES });
        if ("ok" in opened) {
            return opened;
        }
        const answer = answerOf(opened.choice);
        const now = this.vault.deps.now();
        const draft = { origin: waiting.need.origin, username: typed.username ?? waiting.need.username, source: "agent", via: hostOf(waiting.sandbox), kind: "password", at: now } as const;
        const saved = applyCapture(opened.doc, draft, typed.value, { now, deliberate: true });
        if (saved.name === undefined) {
            return refuse("declined", `${place} is on the never-save list.`);
        }
        const doc = saved.doc;
        if (answer === "deny") {
            await this.vault.commit({ doc, key: opened.key });
            return refuse("declined", "Saved here, and not shared: the person said no to sharing it.");
        }
        return await this.#shareAnswer({ ...opened, doc }, saved.name, waiting.sandbox, answer, true);
    }

    async #shareAnswer(opened: Opened, name: string, sandbox: string, answer: Exclude<KeyringNeedAnswer, "deny">, saved: boolean): Answer<"need"> {
        const shared = await this.#shareInto(opened.doc, name, sandbox, MODE_OF[answer]);
        if (!shared.ok) {
            return shared;
        }
        await this.vault.commit({ doc: shared.doc, key: opened.key });
        return { ok: true, pointer: shared.pointer, asked: true, saved };
    }

    // The sandbox's keys as pinned, fetched from its own address the first time, as `share` pins them.
    async #pinned(doc: VaultDocument, sandbox: string): Promise<{ readonly ok: true; readonly pin: SandboxPin } | Refusal> {
        const pin = doc.pins[sandbox];
        if (pin !== undefined) {
            return { ok: true, pin };
        }
        const keys = await this.vault.fetchKeys(sandbox);
        return "ok" in keys ? keys : { ok: true, pin: pinOfFetched(keys, this.vault.deps.now()) };
    }

    // The entry shared with `sandbox` at `mode`, or at the wider share it has already.
    async #shareInto(doc: VaultDocument, name: string, sandbox: string, wanted: KeyringShareMode): Promise<Shared> {
        const entry = doc.entries[name];
        if (entry === undefined || entry.deleted === true) {
            return refuse("unknown", `There is no password named ${name}.`);
        }
        const pinned = await this.#pinned(doc, sandbox);
        if (!pinned.ok) {
            return pinned;
        }
        const now = this.vault.deps.now();
        const before = entry.shares.find((share) => share.sandbox === sandbox);
        // A backed entry has no value to keep a copy of: "Always" goes unasked while here instead.
        const asked: KeyringShareMode = wanted === "copy" && entry.backend !== undefined ? "while-here" : wanted;
        const mode = before !== undefined && RANK[before.mode] > RANK[asked] ? before.mode : asked;
        const share = { sandbox, machine: before?.machine ?? hostOf(sandbox), mode, sharedAt: now };
        const shared: StoredEntry = {
            ...entry,
            shares: [...entry.shares.filter((other) => other.sandbox !== sandbox), share],
            notFor: entry.notFor?.filter((other) => other !== sandbox),
            updatedAt: now,
            revision: doc.revision + 1,
        };
        return { ok: true, doc: withEntry({ ...doc, pins: { ...doc.pins, [sandbox]: pinned.pin } }, shared), pointer: pointerOf(shared, mode) };
    }

    needs(): Awaited<Answer<"needs">> {
        return { ok: true, pending: this.#list() };
    }

    // The value the person typed once in the app, for a need nothing matched: kept as an entry of its own.
    #typedIn(doc: VaultDocument, waiting: KeyringPendingNeed, sealed: SealedBox, at: number | undefined): { readonly ok: true; readonly doc: VaultDocument; readonly name: string | undefined } | Refusal {
        const draft = { origin: waiting.need.origin, username: waiting.need.username, source: "agent", via: "Passwords", kind: "password", at: at ?? waiting.at, sealed } as const;
        const value = openedValue(doc, draft);
        if (!value.ok) {
            return value;
        }
        const saved = applyCapture(doc, draft, value.value, { now: this.vault.deps.now(), deliberate: true });
        return { ok: true, doc: saved.doc, name: saved.name };
    }

    async answerNeed(id: string, answer: KeyringNeedAnswer, name: string | undefined, sealed: SealedBox | undefined, at: number | undefined): Answer<"answer-need"> {
        const file = this.vault.file();
        const waiting = this.#list().find((need) => need.id === id);
        if (file === undefined || waiting === undefined) {
            return refuse("unknown", "That request is not waiting any more.");
        }
        const rest = this.#list().filter((need) => need.id !== id);
        if (answer === "deny") {
            await this.#save(rest);
            await this.vault.record({ op: "answer-need", outcome: "refused", code: "declined", sandbox: waiting.sandbox });
            return { ok: true };
        }
        const picked = pickedFor(waiting, name, sealed);
        if (!picked.ok) {
            return picked;
        }
        const chosen = picked.name;
        const shown = this.#shown().find((entry) => entry.name === chosen);
        const what = shown === undefined ? placeWords(waiting.need.origin) : titleOf(shown);
        const opened = await this.vault.open(file, { title: `Let ${whoAsks(waiting.sandbox)} use ${what}?`, message: needWords(waiting.sandbox, waiting.need, shown?.username ?? waiting.need.username), person: true });
        if ("ok" in opened) {
            return opened;
        }
        const typedIn = chosen === undefined && sealed !== undefined ? this.#typedIn(opened.doc, waiting, sealed, at) : { ok: true as const, doc: opened.doc, name: chosen };
        if (!typedIn.ok) {
            return typedIn;
        }
        const { doc, name: target } = typedIn;
        if (target === undefined) {
            return refuse("declined", `${placeWords(waiting.need.origin)} is on the never-save list.`);
        }
        const shared = await this.#shareInto(doc, target, waiting.sandbox, MODE_OF[answer]);
        if (!shared.ok) {
            return shared;
        }
        // Where nothing more is asked, "Always" is said of the sandbox: what else it needs it gets like the person's own.
        const comfort = this.vault.deps.caller !== undefined && isComfort(settingsOf(shared.doc));
        const allowed = comfort && answer === "always" ? withAllowed(shared.doc, waiting.sandbox) : shared.doc;
        await this.vault.commit({ doc: allowed, key: opened.key }, { pendingNeeds: rest });
        if (answer === "once") {
            this.vault.allowOnce(waiting.sandbox, target);
        }
        this.#pending = rest;
        await this.vault.record({ op: "answer-need", outcome: "granted", secret: target, sandbox: waiting.sandbox, target: answer, asked: true });
        return { ok: true };
    }
}
