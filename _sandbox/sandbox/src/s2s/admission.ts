import { scopeRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import type { PassScope } from "@intentic/sandbox-contract/protocol/doors/pass-scopes";
import { type OpenRefusal, openEnvelope, openSelfSigned, type ResolvedAddress, verifyEnvelope, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import {
    isS2sPayloadKind,
    S2S_CALLS,
    S2S_ENVELOPE_MAX_AGE_MS,
    S2S_ENVELOPE_MAX_AHEAD_MS,
    S2S_MAX_HOPS,
    S2S_PER_MINUTE,
    S2S_REFUSAL_STATUS,
    S2S_STRANGER_REQUESTS_PER_ADDRESS_HOUR,
    S2S_STRANGER_REQUESTS_PER_HOUR,
    type S2sCallMethod,
    type S2sEnvelope,
    type S2sGrants,
    type S2sPayloadKind,
    type S2sRefusalCode,
    type S2sAnySigningKeys,
    type SandboxIdentity,
} from "@intentic/sandbox-contract/schemas/s2s";
import type { Caller } from "../auth/auth.js";
import { type Served, transient } from "./contacts/contact-whereabouts.js";
import { type ContactRow, type ContactsStore, continuityOf, foremost, foundAt, pinnedOf, sameScope, scopeOfAs } from "./contacts/contacts-store.js";
import type { S2sIdentity } from "./identity/s2s-identity.js";
import type { S2sKinds, S2sReceived } from "./messages/kinds.js";
import type { SeenIds } from "./seen-ids.js";
import { nativeAead } from "./native-cipher.js";

// THE ONE ADMISSION: every envelope at POST /s2s/inbox passes these checks
// in this order, cheapest first, so a refusal costs as little as the earliest check that can say no:
// 1. parse, recipient (sealed to this sandbox's current or a kept previous key, whatever address it was sent to), a known
//    kind, and `sentAt` within a day behind and five minutes ahead of this clock (else `replay`, never retried);
// 2. an id already taken answers as a duplicate and changes nothing;
// 3. the contact its key names (contactFor): pinned to the key that signed, or to the one the sender says that key follows,
//    wherever it came from (2026-12-22). A blocked one is swallowed (answered as if taken, nothing kept); one not accepted
//    yet sends only the handshake's kinds; no contact admits only a stranger's `contact.request` (below). The address is
//    asked only when no key says: who was last found there may have a new key, which step 4 weighs;
// 4. the signature against the pinned key, which lifts a hold on it and is followed to the address it came from when that
//    is a new one; a different key fetches the document its address serves (at most twice a minute) and, only when the
//    envelope verifies under it, follows one the pinned key vouched for, and holds the contact as `key-changed` for one
//    that answers in its place with no proof (contacts/contact-whereabouts.ts);
// 5. the kind's grant, and for a person-scoped contact that person on the roster above the kind's floor;
// 6. hops; 7. the contact's minute for the kind;
// 8. a handler for the kind (else 503, retried), then the body opened.
// A stranger's request is opened first and must verify against the document it embeds, before it spends anything: then
// its address must be a public host, a handler must take requests, it counts against 3 an hour per address and 30 in all,
// and only then is its address asked for its document, which must hold the very key the request was signed with.
// The pieces a call session needs (the contact, the signer, the grant, the floor) are exported for the calls door.

export type AdmitRefusal = { readonly kind: "refused"; readonly code: S2sRefusalCode; readonly error: string };

export type Admission =
    | { readonly kind: "admitted"; readonly received: S2sReceived }
    | { readonly kind: "duplicate" | "swallowed"; readonly id: string }
    | AdmitRefusal;

const refusal = (code: S2sRefusalCode, error: string): AdmitRefusal => ({ kind: "refused", code, error });

// One step's answer: what it found, or why the envelope goes no further.
export type Step<T> = { readonly kind: "ok"; readonly value: T } | AdmitRefusal;
const ok = <T>(value: T): Step<T> => ({ kind: "ok", value });

/** The HTTP status a refusal answers with (S2S_REFUSAL_STATUS). */
export const refusalStatus = (code: S2sRefusalCode): (typeof S2S_REFUSAL_STATUS)[S2sRefusalCode] => S2S_REFUSAL_STATUS[code];

// What admission does to a contact whose key or place changed (contacts/contact-whereabouts.ts): follows a document its
// pinned key stands behind, holds it where another key answers, or lifts that hold once the pinned key speaks.
export interface ContactChanges {
    readonly follow: (row: ContactRow, document: SandboxIdentity, served: Served) => Promise<ContactRow>;
    readonly hold: (row: ContactRow, document: SandboxIdentity) => Promise<void>;
    readonly release: (row: ContactRow) => Promise<ContactRow>;
}

// Who an envelope or a session request says it is from: where it is now, the person it speaks for, the key it is signed
// with, and the key it says that one follows.
export interface Claim {
    readonly from: string;
    readonly as?: string | undefined;
    readonly fromFp: string;
    readonly follows?: string | undefined;
}

export interface AdmissionDeps {
    readonly identity: () => Pick<S2sIdentity, "openWith">;
    readonly contacts: Pick<ContactsStore, "list">;
    readonly seen: Pick<SeenIds, "has">;
    // resolveAddress, with the daemon's DNS and fetch.
    readonly resolve: (address: string) => Promise<ResolvedAddress>;
    readonly roster: () => Promise<{ readonly callerOf: (email: string) => Caller | undefined }>;
    readonly kinds: Pick<S2sKinds, "handlerOf">;
    readonly changes: ContactChanges;
    readonly now: () => number;
    // Why a host is no address this sandbox fetches from (s2s-wiring.ts hostProblem: a loopback, private or link-local one),
    // or undefined; absent, every host is.
    readonly hostProblem?: (host: string) => string | undefined;
}

const isS2sCallMethod = (kind: string): kind is S2sCallMethod => Object.hasOwn(S2S_CALLS, kind);

// The kinds a contact may send before it is accepted: the handshake and what keeps it going.
const BEFORE_ACCEPT = {
    "pending-out": new Set<string>(["contact.request", "contact.accept", "contact.update", "contact.remove", "identity.rotated"]),
    "pending-in": new Set<string>(["contact.request", "contact.update", "contact.remove", "identity.rotated"]),
} as const satisfies Readonly<Record<"pending-out" | "pending-in", ReadonlySet<string>>>;

const TASK_KINDS: ReadonlySet<S2sPayloadKind> = new Set(["task.request", "task.message", "task.answer", "task.stop"]);
// Asking for a vouch and sending one are words between two sandboxes, under the `message` grant (2026-11-28).
const ATTESTATION_KINDS: ReadonlySet<S2sPayloadKind> = new Set(["attestation.request", "attestation.issued"]);

// What changes a message already sent (its reactions, its words): under the message's own grant and floor (2026-12-22).
const CHANGE_KINDS: ReadonlySet<S2sPayloadKind> = new Set(["message.reactions", "message.edit"]);

// The grant a kind or a call method needs; a kind absent here needs none beyond the contact being accepted.
const grantOf = (kind: S2sPayloadKind | S2sCallMethod): ((grants: S2sGrants) => boolean) | undefined => {
    if (isS2sCallMethod(kind)) {
        const grant = S2S_CALLS[kind].grant;
        // The two grants with terms are given by their presence.
        return grant === "task" || grant === "files" ? (grants) => grants[grant] !== undefined : (grants) => grants[grant];
    }
    if (kind === "message" || CHANGE_KINDS.has(kind) || ATTESTATION_KINDS.has(kind)) {
        return (grants) => grants.message;
    }
    if (kind === "report") {
        return (grants) => grants.report;
    }
    return TASK_KINDS.has(kind) ? (grants) => grants.task !== undefined : undefined;
};

// The pass scope whose floor a person-scoped contact's person is held to for a kind (member-reach.ts scopeRefusal).
const floorOf = (kind: S2sPayloadKind): PassScope | undefined => {
    if (kind === "message" || CHANGE_KINDS.has(kind)) {
        return "drop";
    }
    if (kind === "report") {
        return "report";
    }
    return TASK_KINDS.has(kind) ? "task" : undefined;
};

// The minute limit a kind counts against. A task's pushed status is no new work, so it counts as a message, as a receipt does.
const minuteOf = (kind: S2sPayloadKind): keyof typeof S2S_PER_MINUTE =>
    kind === "report" ? "report" : TASK_KINDS.has(kind) ? "task" : "message";

// How many keys one limiter remembers: past it, the keys with nothing in the window go first, then the oldest, so a flood
// of addresses costs memory up to here and no further. A key let go early only forgets its own window.
const LIMITER_KEYS_MAX = 10_000;
// How often one address's document is fetched to weigh a key it was not pinned to, at most, a minute.
export const IDENTITY_FETCHES_PER_MINUTE = 2;

// A sliding window per key, in memory: a restart forgets it, which costs at most one more window.
export const windowLimiter = (now: () => number, windowMs: number, maxKeys = LIMITER_KEYS_MAX) => {
    const stamps = new Map<string, number[]>();
    const sweep = (at: number): void => {
        for (const [key, held] of stamps) {
            if (held.every((stamp) => at - stamp >= windowMs)) {
                stamps.delete(key);
            }
        }
        for (const key of stamps.keys()) {
            if (stamps.size <= maxKeys) {
                break;
            }
            stamps.delete(key);
        }
    };
    const limited = (key: string, max: number): boolean => {
        const at = now();
        const recent = (stamps.get(key) ?? []).filter((stamp) => at - stamp < windowMs);
        const over = recent.length >= max;
        if (!over) {
            recent.push(at);
        }
        stamps.set(key, recent);
        if (stamps.size > maxKeys) {
            sweep(at);
        }
        return over;
    };
    return Object.assign(limited, { size: (): number => stamps.size });
};

// Step 3's answer: who sent it as far as its keys and `as` say, before any signature is checked.
export type ContactLookup =
    | { readonly kind: "contact"; readonly row: ContactRow }
    | { readonly kind: "stranger" }
    | { readonly kind: "blocked" }
    | AdmitRefusal;

// Whether a claim's keys are a contact's: signed by the key pinned for it, or by one said to follow that key or its
// recovery key, which step 4 has the sender's own document prove.
const claimedBy = (row: ContactRow, claim: Claim): boolean => {
    const { fingerprint, recovery } = pinnedOf(row);
    return claim.fromFp === fingerprint || (claim.follows !== undefined && (claim.follows === fingerprint || claim.follows === recovery));
};

/**
 * The contact a claim comes over, in its scope: by its keys, wherever it came from; else, no key being known, the one last
 * found at that address, whose key may have changed: the one filed under it, or, for anything but a request, the only one
 * whose pinned document names it.
 */
const rowFor = (rows: readonly ContactRow[], claim: Claim, kind: string): ContactRow | undefined => {
    const scope = scopeOfAs(claim.as);
    const inScope = rows.filter((row) => row.state !== "blocked" && sameScope(row.scope, scope));
    const signed = inScope.filter((row) => row.document.fingerprint === claim.fromFp);
    const byKey = foremost(signed.length > 0 ? signed : inScope.filter((row) => claimedBy(row, claim)), claim.from);
    if (byKey !== undefined) {
        return byKey;
    }
    const naming = inScope.filter((row) => foundAt(row, claim.from));
    const filed = naming.find((row) => row.address === claim.from);
    return filed ?? (kind === "contact.request" || naming.length !== 1 ? undefined : naming[0]);
};

// What an envelope of s2s/1, which no sandbox on s2s/2 opens afresh, is refused as: in words its sender's person acts on,
// under `version`, a 503, which a sender on s2s/1 retries for its week rather than letting go. Refused as `malformed`, it
// was dropped at once, so a message sent before its sandbox updated was lost (2026-12-02); kept, it is sealed again under
// s2s/2 by the sender's first attempt after its update, and goes.
const VERSION_REFUSAL = "this sandbox speaks s2s/2 and no longer takes s2s/1 envelopes: the sending sandbox needs an update, after which it delivers this by itself";
const versionRefusal = (): AdmitRefusal => refusal("version", VERSION_REFUSAL);

// What a stranger's self-signed request that did not open is refused as.
const strangerOpenRefusal = (reason: OpenRefusal): AdmitRefusal => {
    switch (reason) {
        case "version":
            return versionRefusal();
        case "signature":
            return refusal("signature", "a contact request must be signed by the key its own document carries");
        case "recipient":
            return refusal("recipient", "it is sealed to no key this sandbox holds");
        default:
            return refusal("malformed", `the body does not open (${reason})`);
    }
};

/** Step 3 over the contacts as they stand: the one a claim comes over, a stranger, or blocked. */
const lookupOf = (rows: readonly ContactRow[], claim: Claim, kind: string): ContactLookup => {
    const blocked = rows.filter((row) => row.state === "blocked");
    const row = rowFor(rows, claim, kind);
    const known = row !== undefined && claimedBy(row, claim);
    // A block is on a key first; on an address only while no contact's key says otherwise, since a sandbox that lost
    // its key is still the one that was blocked there.
    if (blocked.some((held) => claimedBy(held, claim) || (!known && held.address === claim.from))) {
        return { kind: "blocked" };
    }
    if (row === undefined) {
        return kind === "contact.request" ? { kind: "stranger" } : refusal("not_contact", "your sandbox is not a contact of this one: ask to be one first (a contact request)");
    }
    // Only the key that answers in its place is held: the pinned one, or one it vouched for, speaking lifts the hold.
    if (row.state === "key-changed" && !known) {
        return refusal("key_changed", `${row.address}'s key changed with no proof: this sandbox holds its messages until a person here trusts the new key`);
    }
    const state = row.state === "key-changed" ? (row.heldFrom ?? "accepted") : row.state;
    if ((state === "pending-out" || state === "pending-in") && !BEFORE_ACCEPT[state].has(kind)) {
        return refusal("not_contact", "this sandbox has not accepted yours as a contact yet: only the handshake goes until it does");
    }
    return { kind: "contact", row };
};

/** Step 4 for a contact: the contact as it stands once its signature verified, followed where its key or its place changed. */
const contactSignerOf = (deps: Pick<AdmissionDeps, "resolve" | "changes">, fetches: (key: string, max: number) => boolean) => {
    // The pinned key spoke: a hold on it is lifted, and one speaking from an address it was not known at is followed there
    // when that address serves it. The envelope stands either way: where it came from changes only where answers go.
    const heardFrom = async (row: ContactRow, from: string): Promise<ContactRow> => {
        const free = row.state === "key-changed" ? await deps.changes.release(row) : row;
        if (foundAt(free, from) || fetches(`moved:${free.id}`, IDENTITY_FETCHES_PER_MINUTE)) {
            return free;
        }
        const resolved = await deps.resolve(from);
        return resolved.ok ? deps.changes.follow(free, resolved.document, { address: resolved.address, named: true }) : free;
    };

    // The document the sender's address serves, once the envelope verified under its key: followed when the pinned key stands
    // behind it. One with no proof may, in the contact's own place, be the same sandbox, which a person says; from anywhere
    // else it is only a stranger naming a contact.
    const weighed = async (row: ContactRow, document: SandboxIdentity, served: Served, inPlace: boolean): Promise<Step<ContactRow>> => {
        if (continuityOf(row, document) !== undefined) {
            const now = await deps.changes.follow(row, document, served);
            return now.document.fingerprint === document.fingerprint ? ok(now) : refusal("signature", "the envelope is signed by a key this sandbox did not take for yours");
        }
        if (!inPlace) {
            return refusal("signature", "the envelope is signed by a key that the one pinned for this contact did not vouch for");
        }
        await deps.changes.hold(row, document);
        return refusal("key_changed", `your key changed with no proof this sandbox can check: a person here must trust ${document.fingerprint} first`);
    };

    return async (row: ContactRow, { from, fromFp }: Claim, verify: (keys: S2sAnySigningKeys) => boolean): Promise<Step<ContactRow>> => {
        if (fromFp === row.document.fingerprint) {
            return verify(row.document.keys) ? ok(await heardFrom(row, from)) : refusal("signature", "the signature does not verify against the key this sandbox pinned for you");
        }
        // Counted apart where the contact was found before, so nobody can spend its budget from an address of their own.
        const inPlace = foundAt(row, from);
        if (fetches(`${inPlace ? "identity" : "elsewhere"}:${row.id}`, IDENTITY_FETCHES_PER_MINUTE)) {
            return refusal("rate", `${from}'s document was already fetched ${IDENTITY_FETCHES_PER_MINUTE} times this minute to check a key it was not pinned to: try again in a minute`);
        }
        const resolved = await deps.resolve(from);
        if (!resolved.ok) {
            return refusal("unready", `your key changed and ${from} did not serve its document to check it against: ${resolved.message}`);
        }
        // Only a document the envelope verifies under is weighed at all: a forged envelope naming a key its sender does not
        // hold changes nothing here, neither pinning a key nor holding the contact.
        const { document, address } = resolved;
        return document.fingerprint === fromFp && verify(document.keys)
            ? weighed(row, document, { address, named: true }, inPlace)
            : refusal("signature", "the envelope is signed by a key your address does not serve");
    };
};

/** Step 4 for a stranger: the document its address serves, which must hold the key it signed with. */
const strangerSignerOf =
    (deps: Pick<AdmissionDeps, "resolve">) =>
    async (from: string, fromFp: string, verify: (keys: S2sAnySigningKeys) => boolean): Promise<Step<SandboxIdentity>> => {
        const resolved = await deps.resolve(from);
        if (!resolved.ok) {
            return refusal(transient(resolved.code) ? "unready" : "unconfirmed", `${from} could not be confirmed: ${resolved.message}`);
        }
        if (resolved.document.fingerprint !== fromFp) {
            return refusal("unconfirmed", `${from} serves key ${resolved.document.fingerprint}, not the ${fromFp} this request was signed with`);
        }
        return verify(resolved.document.keys) ? ok(resolved.document) : refusal("signature", "the signature does not verify against the key your address serves");
    };

export const createAdmission = (deps: AdmissionDeps) => {
    const perHour = windowLimiter(deps.now, 60 * 60 * 1000);
    const perMinute = windowLimiter(deps.now, 60 * 1000);
    const fetches = windowLimiter(deps.now, 60 * 1000);

    /** Step 3: the contact a claim comes over, a stranger, or blocked. */
    const contactFor = async (claim: Claim, kind: string): Promise<ContactLookup> => lookupOf(await deps.contacts.list(), claim, kind);

    /** A stranger's request, past its own signature: its address a public host, then the hour's budgets. */
    const strangerBudget = (from: string): AdmitRefusal | undefined => {
        const problem = deps.hostProblem?.(from);
        if (problem !== undefined) {
            return refusal("unconfirmed", `${from} is no address this sandbox fetches from: ${problem}`);
        }
        if (perHour(`address:${from}`, S2S_STRANGER_REQUESTS_PER_ADDRESS_HOUR)) {
            return refusal("rate", `at most ${S2S_STRANGER_REQUESTS_PER_ADDRESS_HOUR} contact requests an hour from one address`);
        }
        return perHour("strangers", S2S_STRANGER_REQUESTS_PER_HOUR) ? refusal("rate", "this sandbox takes no more contact requests this hour") : undefined;
    };

    const signerOf = contactSignerOf(deps, fetches);
    const strangerSigner = strangerSignerOf(deps);

    /** Step 5: the grant a kind needs, or the call method's grant (S2S_CALLS). */
    const grantRefusal = (row: ContactRow, kind: S2sPayloadKind | S2sCallMethod): AdmitRefusal | undefined => {
        const needs = grantOf(kind);
        return needs === undefined || needs(row.grants) ? undefined : refusal("grant", `this sandbox has not granted yours ${kind.split(".")[0] ?? kind}: its owner can, on the contact`);
    };

    /** Step 5: a person-scoped contact's person on the roster here, above the floor of what is asked. */
    const floorRefusal = async (row: ContactRow, scope: PassScope | undefined): Promise<AdmitRefusal | undefined> => {
        if (row.scope.kind !== "person" || scope === undefined) {
            return undefined;
        }
        const person = (await deps.roster()).callerOf(row.scope.person);
        if (person === undefined) {
            return refusal("floor", `${row.scope.person} is not a member of this sandbox any more`);
        }
        const below = scopeRefusal(person, scope);
        return below === undefined ? undefined : refusal("floor", `${row.scope.person} may not do that here: ${below.error}`);
    };

    const steps: Steps = { contactFor, signerOf, strangerSigner, strangerBudget, grantRefusal, floorRefusal, perMinute };
    return { contactFor, signerOf, strangerSigner, grantRefusal, floorRefusal, admit: admitWith(deps, steps), limiters: { perHour, perMinute, fetches } };
};

export type S2sAdmission = ReturnType<typeof createAdmission>;

interface Steps {
    readonly contactFor: (claim: Claim, kind: string) => Promise<ContactLookup>;
    readonly signerOf: (row: ContactRow, claim: Claim, verify: (keys: S2sAnySigningKeys) => boolean) => Promise<Step<ContactRow>>;
    readonly strangerSigner: (from: string, fromFp: string, verify: (keys: S2sAnySigningKeys) => boolean) => Promise<Step<SandboxIdentity>>;
    readonly strangerBudget: (from: string) => AdmitRefusal | undefined;
    readonly grantRefusal: (row: ContactRow, kind: S2sPayloadKind | S2sCallMethod) => AdmitRefusal | undefined;
    readonly floorRefusal: (row: ContactRow, scope: PassScope | undefined) => Promise<AdmitRefusal | undefined>;
    readonly perMinute: (key: string, max: number) => boolean;
}

// Step 1, past the parse the door made: an s2s/2 envelope to this sandbox, of a kind this build knows. An s2s/1 one is
// refused first, before anything is read or fetched for it (2026-12-01).
const addressed = async (deps: AdmissionDeps, envelope: S2sEnvelope): Promise<Step<S2sPayloadKind>> => {
    if (envelope.v !== 2) {
        return versionRefusal();
    }
    // The key it is sealed to says whom it is for; `to` is where the sender thought that was, which may have moved since.
    if (!(await deps.identity().openWith()).some((key) => key.fingerprint === envelope.toFp)) {
        return refusal("recipient", `this sandbox does not hold the key ${envelope.toFp}: fetch the identity of ${envelope.to} again`);
    }
    if (!isS2sPayloadKind(envelope.kind)) {
        return refusal("unknown_kind", `this sandbox does not know the kind ${envelope.kind}`);
    }
    const age = deps.now() - envelope.sentAt;
    if (age > S2S_ENVELOPE_MAX_AGE_MS) {
        return refusal("replay", "it was sealed more than a day before it arrived: an envelope is sealed afresh at every attempt, so one this old is a replay");
    }
    return -age > S2S_ENVELOPE_MAX_AHEAD_MS
        ? refusal("replay", "it was sealed more than five minutes ahead of this sandbox's clock: check the sending sandbox's clock")
        : ok(envelope.kind);
};

// Steps 5 to 7 for a contact.
const contactChecks = async (steps: Steps, row: ContactRow, envelope: S2sEnvelope, kind: S2sPayloadKind): Promise<AdmitRefusal | undefined> => {
    const refused = steps.grantRefusal(row, kind) ?? (await steps.floorRefusal(row, floorOf(kind)));
    if (refused !== undefined) {
        return refused;
    }
    if (envelope.hops > S2S_MAX_HOPS) {
        return refusal("hops", `it crossed ${envelope.hops} sandboxes, past the ${S2S_MAX_HOPS} allowed`);
    }
    const bucket = minuteOf(kind);
    return steps.perMinute(`${row.id}\u0000${bucket}`, S2S_PER_MINUTE[bucket])
        ? refusal("rate", `at most ${S2S_PER_MINUTE[bucket]} ${bucket} envelopes a minute from one contact`)
        : undefined;
};

// Step 8 for a contact: opened with this sandbox's keys.
const opened = async (deps: AdmissionDeps, envelope: S2sEnvelope, row: ContactRow): Promise<Admission> => {
    const sender = row.document;
    const open = openEnvelope(envelope, { sender: sender.keys, keys: await deps.identity().openWith(), aead: nativeAead });
    if (!open.ok) {
        if (open.reason === "version") {
            return versionRefusal();
        }
        return open.reason === "recipient" ? refusal("recipient", "it is sealed to no key this sandbox holds") : refusal("malformed", `the body does not open (${open.reason})`);
    }
    return { kind: "admitted", received: { envelope, header: open.header, payload: open.payload, contact: row, sender, receivedAt: deps.now(), key: open.key } };
};

// A stranger's request, cheapest and self-contained checks first: it opens and verifies against the document it embeds
// before anything is spent on it, and only then is its address asked for its document.
const strangerAdmitted = async (deps: AdmissionDeps, steps: Steps, envelope: S2sEnvelope, kind: S2sPayloadKind): Promise<Admission> => {
    const open = openSelfSigned(
        envelope,
        await deps.identity().openWith(),
        (payload) =>
            payload.kind === "contact.request" && payload.document.fingerprint === envelope.fromFp && verifyIdentity(payload.document).ok ? payload.document.keys : undefined,
        nativeAead,
    );
    if (!open.ok) {
        return strangerOpenRefusal(open.reason);
    }
    if (deps.kinds.handlerOf(kind) === undefined) {
        return refusal("unready", `this sandbox takes no ${kind} yet: try again later`);
    }
    const spent = steps.strangerBudget(envelope.from);
    if (spent !== undefined) {
        return spent;
    }
    const sender = await steps.strangerSigner(envelope.from, envelope.fromFp, (keys) => verifyEnvelope(envelope, keys));
    if (sender.kind === "refused") {
        return sender;
    }
    return {
        kind: "admitted",
        received: { envelope, header: open.header, payload: open.payload, contact: undefined, sender: sender.value, receivedAt: deps.now(), key: open.key },
    };
};

const admitWith =
    (deps: AdmissionDeps, steps: Steps) =>
    async (envelope: S2sEnvelope): Promise<Admission> => {
        const known = await addressed(deps, envelope);
        if (known.kind === "refused") {
            return known;
        }
        if (await deps.seen.has(envelope.id)) {
            return { kind: "duplicate", id: envelope.id };
        }
        const kind = known.value;
        const lookup = await steps.contactFor(envelope, kind);
        if (lookup.kind === "blocked") {
            return { kind: "swallowed", id: envelope.id };
        }
        if (lookup.kind === "refused") {
            return lookup;
        }
        if (lookup.kind === "stranger") {
            return strangerAdmitted(deps, steps, envelope, kind);
        }
        const signer = await steps.signerOf(lookup.row, envelope, (keys) => verifyEnvelope(envelope, keys));
        if (signer.kind === "refused") {
            return signer;
        }
        const row = signer.value;
        const refused = await contactChecks(steps, row, envelope, kind);
        if (refused !== undefined) {
            return refused;
        }
        if (deps.kinds.handlerOf(kind) === undefined) {
            return refusal("unready", `this sandbox takes no ${kind} yet: try again later`);
        }
        return opened(deps, envelope, row);
    };
