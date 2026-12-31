import { keyedLock, mapPool } from "@intentic/base/async";
import { parseJsonOr } from "@intentic/base/json";
import { type RandomBytes, sealEnvelope, uuidv7 } from "@intentic/sandbox-contract/s2s";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { S2S_WAKE_QUERY, type S2sEnvelope, type S2sPayload, type S2sLargeFile, type S2sPublicKeysV2, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { z } from "zod";
import { opt } from "../../opt.js";
import { mayHearAbout } from "../contacts/contact-about.js";
import type { SealableContact } from "../contacts/contact-protocol.js";
import type { Lost } from "../contacts/contact-whereabouts.js";
import type { ContactRow, ContactsStore } from "../contacts/contacts-store.js";
import type { WakeSecrets } from "../contacts/s2s-secrets.js";
import type { S2sIdentity } from "../identity/s2s-identity.js";
import type { S2sDb } from "../store/s2s-db.js";
import type { OutboxEntry, OutboxRecipient } from "./outbox-entry.js";
import { announcedOutboxRows } from "../announced.js";
import { dueTimer } from "../due-timer.js";
import { type OutboxRows, sqliteOutboxRows } from "./outbox-rows.js";
import { type Attempted, expired, lostBy, verdictOf } from "./outbox-rules.js";
import { nativeAead } from "../native-cipher.js";
import { notConnected } from "../not-connected.js";

export type { OutboxEntry } from "./outbox-entry.js";

// THE ONE OUTBOX: everything this sandbox sends another one, a message, a contact's handshake and updates, a rotation
// notice, waits here, one row per entry in s2s.db with what it carries sealed (outbox-rows.ts), a message's files
// sealed beside it, until the far side takes it. Sealed afresh at every attempt with this sandbox's current key and the
// recipient's currently pinned one, so a rotation on either side between attempts still delivers; the envelope id stays
// the entry's, so a retry of one already taken is answered as a duplicate. It goes to wherever the contact is now: one that
// stopped answering where it was is looked for beside the retries (contacts/contact-whereabouts.ts), and what waits goes at
// once when it is found. Retried as outbox-rules.ts says, with
// `?wake=` when the contact gave this sandbox its wake secret; held while the contact's key changed with no proof, or
// while it has not accepted; let go after a week, or at once on a refusal in words, as undelivered, which its thread
// then shows.

// How many entries may wait at once: a loop sending messages fills a list, never the disk.
const S2S_OUTBOX_MAX = 1000;
// An undelivered entry stays listed this long, so a person sees why, then goes.
const UNDELIVERED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
// A held entry (a key to trust, an accept to wait for) is looked at again this often; trusting or accepting kicks it.
const HOLD_RECHECK_MS = 30 * 60 * 1000;
const DELIVER_TIMEOUT_MS = 60_000;
// How many contacts a drain sends to at once: one that hangs until the timeout holds up its own entries, nobody else's.
const DRAIN_CONTACTS = 8;

// The kinds that go to a contact not accepted yet: the handshake itself and its bookkeeping.
const HANDSHAKE_KINDS: ReadonlySet<string> = new Set(["contact.request", "contact.accept", "contact.update", "contact.remove", "identity.rotated"]);

// What an entry came to, as its thread shows it.
export type Settled =
    | { readonly state: "sent"; readonly attempts: number }
    | { readonly state: "queued"; readonly attempts: number; readonly reason: string }
    | { readonly state: "undelivered"; readonly attempts: number; readonly reason: string };

// What a sender hands the outbox.
export interface OutboxDraft {
    readonly contact: ContactRow;
    readonly payload: S2sPayload;
    readonly thread?: string | undefined;
    readonly replyTo?: string | undefined;
    readonly hops?: number;
    readonly files?: readonly { readonly name: string; readonly bytes: Buffer }[];
    // The envelope id, when the sender minted it (a message's, which its thread already lists).
    readonly id?: string;
}

export interface OutboxDeps {
    readonly store: S2sDb;
    readonly contacts: Pick<ContactsStore, "get" | "list">;
    readonly secrets: Pick<WakeSecrets, "theirs" | "inbound">;
    readonly identity: () => S2sIdentity;
    // The base URL a sandbox host answers on.
    readonly urlOf: (host: string) => string;
    readonly fetch: S2sFetch;
    // Why a host is no address to post to (s2s-wiring.ts hostProblem), or undefined.
    readonly hostProblem: (host: string) => string | undefined;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly random?: RandomBytes;
    // A contact whose pinned document is still s2s/1, moved onto the s2s/2 one it serves now, or why not
    // (contacts/contact-protocol.ts).
    readonly sealable: (row: ContactRow) => Promise<SealableContact>;
    // Looks for a contact that did not answer where it was (contacts/contact-whereabouts.ts), kicking what waits for it when
    // it is found.
    readonly locate: (row: ContactRow, lost: Lost) => Promise<ContactRow | undefined>;
    // Hands a contact the large files a message names, ahead of it (messages/send-ahead.ts): undefined once it has them all,
    // or what stopped it. Absent, no message here names any.
    readonly ahead?: (row: ContactRow, id: string, files: readonly S2sLargeFile[]) => Promise<Attempted | undefined>;
    // Told after every write to an entry (filed, tried, delivered, let go), for the Contacts page's push (announced.ts).
    readonly changed?: () => void;
}

// One HTTP request to another sandbox: the daemon's fetch, or a test's.
export type S2sFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface S2sOutbox {
    // Files a send and tries it at once in the background; answers its envelope id, or why it was not filed.
    readonly enqueue: (draft: OutboxDraft) => Promise<{ readonly id: string } | { readonly refused: string }>;
    // Tries every entry that is due, oldest first.
    readonly drain: () => Promise<void>;
    // Makes every waiting entry to a contact due now and drains: after its accept, or a key trusted.
    readonly kickContact: (contactId: string) => Promise<void>;
    readonly list: () => Promise<readonly OutboxEntry[]>;
    // Rewrites what a waiting entry carries, when no attempt at it is out: what it carried before (its attempts said how
    // often the far side may have been handed that), or undefined when it is gone, let go or being tried right now.
    readonly amend: (id: string, change: (payload: S2sPayload) => S2sPayload) => Promise<OutboxEntry | undefined>;
    // Takes back every waiting entry to a contact that `outdone` picks: one a newer send says all of, or one no longer
    // meant. Answers what each carried; one tried before may have been taken over there with its answer lost.
    readonly withdraw: (contactId: string, outdone: (payload: S2sPayload) => boolean) => Promise<readonly S2sPayload[]>;
    // Told what each attempt came to, for the entry's thread.
    readonly onSettled: (listener: (entry: OutboxEntry, settled: Settled) => Promise<void>) => void;
    // Drains now, then again whenever an entry falls due (its retry, its hold rechecked, its record let go); answers the
    // stop. Nothing is set while nothing waits.
    readonly start: () => () => void;
}

// A person-scoped contact's person, which rides the envelope as `as`.
export const personOf = (row: Pick<ContactRow, "scope">): string | undefined => (row.scope.kind === "person" ? row.scope.person : undefined);

const recipientOf = (row: ContactRow): OutboxRecipient => ({ address: row.address, document: row.document, ...opt("as", personOf(row)) });

// Why an entry waits rather than goes now, or is let go, by its contact's state; undefined goes.
type Standing = { readonly hold: string } | { readonly end: string } | undefined;
const standingOf = (row: ContactRow | undefined, entry: OutboxEntry): Standing => {
    if (row === undefined) {
        return entry.payload.kind === "contact.remove" ? undefined : { end: "it is no longer a contact here" };
    }
    if (row.state === "blocked") {
        return { end: "it is blocked here" };
    }
    if (row.state === "key-changed") {
        return { hold: "its key changed with no proof: trust the new one on the Contacts tab first" };
    }
    if (entry.payload.kind === "contact.update" && entry.payload.about !== undefined && !mayHearAbout(row)) {
        return { end: "this contact no longer directs the sandbox" };
    }
    if (row.state !== "accepted" && !HANDSHAKE_KINDS.has(entry.payload.kind)) {
        return { hold: row.state === "pending-out" ? "waiting for it to accept this sandbox as a contact" : "accept it as a contact first" };
    }
    return undefined;
};

// A change to a message (its reactions, its words) means nothing over there before the message itself: it waits for a
// message of this sandbox's that is still on its way, a moment past that one's next try, and ends with one let go.
const AFTER_MESSAGE_MS = 1000;
const afterMessage = async (rows: OutboxRows, entry: OutboxEntry, now: number): Promise<{ readonly until: number } | { readonly end: string } | undefined> => {
    const { payload } = entry;
    const message = payload.kind === "message.edit" || payload.kind === "message.reactions" ? await rows.read(payload.of) : undefined;
    if (message === undefined) {
        return undefined;
    }
    return message.state === "waiting" ? { until: Math.max(now, message.nextAt) + AFTER_MESSAGE_MS } : { end: "the message it is about was not delivered" };
};

const AnswerSchema = z.object({ error: z.string().optional(), code: z.string().optional() });

const post = async (deps: Pick<OutboxDeps, "fetch">, url: string, envelope: S2sEnvelope): Promise<Attempted> => {
    try {
        const response = await deps.fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(envelope),
            redirect: "error",
            signal: AbortSignal.timeout(DELIVER_TIMEOUT_MS),
        });
        const answer = AnswerSchema.safeParse(parseJsonOr(await response.text(), undefined)).data;
        return { status: response.status, retryAfter: response.headers.get("retry-after") ?? undefined, error: answer?.error ?? notConnected(response), code: answer?.code };
    } catch {
        // a sandbox that does not answer at all is the commonest case here, said as status 0.
        return { status: 0, error: "it did not answer" };
    }
};

type Listener = (entry: OutboxEntry, settled: Settled) => Promise<void>;

// What every attempt works on: the entries, their staged files and who is told what each came to.
interface OutboxCore {
    readonly deps: OutboxDeps;
    readonly rows: OutboxRows;
    readonly listeners: Listener[];
}

const tell = async (core: OutboxCore, entry: OutboxEntry, settled: Settled): Promise<void> => {
    for (const listener of core.listeners) {
        await listener(entry, settled).catch((error: Error) => core.deps.logger.warn({ err: error, id: entry.id }, "s2s outbox: a settle listener failed"));
    }
};

// Let go, undelivered: listed with its reason for a while, its files gone at once.
const endEntry = async (core: OutboxCore, entry: OutboxEntry, reason: string): Promise<void> => {
    await core.rows.write({ ...entry, state: "undelivered", lastError: reason.slice(0, 500), endedAt: core.deps.now() });
    await core.rows.unstage(entry.id);
    core.deps.logger.warn({ id: entry.id, kind: entry.payload.kind, contact: entry.contact, reason }, "s2s outbox: not delivered");
    await tell(core, entry, { state: "undelivered", attempts: entry.attempts, reason });
};

// The large files a message names, over there before it is; undefined when they are, and for anything that names none.
const largeOf = ({ payload }: OutboxEntry): readonly S2sLargeFile[] => (payload.kind === "message" ? (payload.large ?? []) : []);
const sentAhead = async (deps: OutboxDeps, entry: OutboxEntry, row: ContactRow | undefined): Promise<Attempted | undefined> => {
    const large = largeOf(entry);
    if (large.length === 0) {
        return undefined;
    }
    return row === undefined || deps.ahead === undefined ? { status: 409, error: "its large files can no longer be sent" } : deps.ahead(row, entry.id, large);
};

const postEntry = async (core: OutboxCore, entry: OutboxEntry, sealing: Sealed): Promise<Attempted> => {
    const { deps } = core;
    const { recipient, keys, row } = sealing;
    const envelope = await sealerFor(deps, core.rows)(entry, recipient, keys, row);
    const secret = await deps.secrets.theirs(entry.contact);
    const query = secret === undefined ? "" : `?${S2S_WAKE_QUERY}=${encodeURIComponent(secret)}`;
    return post(deps, `${deps.urlOf(recipient.document.host)}${rawRouteUrl("POST /s2s/inbox")}${query}`, envelope);
};

// One attempt at one entry: held, let go, or sealed and posted, and what the answer came to written back.
const attemptOne = async (core: OutboxCore, entry: OutboxEntry): Promise<void> => {
    const { deps } = core;
    const now = deps.now();
    if (expired(entry.firstAt, now)) {
        return endEntry(core, entry, entry.lastError === undefined ? "not taken within a week" : `not taken within a week: ${entry.lastError}`);
    }
    const row = await deps.contacts.get(entry.contact);
    const standing = standingOf(row, entry);
    if (standing !== undefined) {
        return "end" in standing ? endEntry(core, entry, standing.end) : core.rows.write({ ...entry, nextAt: now + HOLD_RECHECK_MS, lastError: standing.hold });
    }
    const after = await afterMessage(core.rows, entry, now);
    if (after !== undefined) {
        return "end" in after ? endEntry(core, entry, after.end) : core.rows.write({ ...entry, nextAt: after.until, lastError: "waiting for the message it is about to be delivered" });
    }
    const sealing = await sealableRecipient(deps, entry, row);
    if ("hold" in sealing) {
        return core.rows.write({ ...entry, nextAt: now + HOLD_RECHECK_MS, lastError: sealing.hold.slice(0, 500) });
    }
    if ("end" in sealing) {
        return endEntry(core, entry, sealing.end);
    }
    const { recipient } = sealing;
    const unreachable = deps.hostProblem(recipient.document.host);
    if (unreachable !== undefined) {
        return endEntry(core, entry, `${recipient.document.host} is no address this sandbox posts to: ${unreachable}`);
    }
    const attempts = entry.attempts + 1;
    const answer = (await sentAhead(deps, entry, sealing.row)) ?? (await postEntry(core, entry, sealing));
    const verdict = verdictOf(answer, attempts, entry.firstAt, deps.now());
    if (verdict.kind === "delivered") {
        await core.rows.remove(entry.id);
        return tell(core, entry, { state: "sent", attempts });
    }
    if (verdict.kind === "refused") {
        return endEntry(core, { ...entry, attempts }, verdict.reason);
    }
    await core.rows.write({ ...entry, attempts, nextAt: verdict.at, lastError: verdict.reason.slice(0, 500) });
    const lost = lostBy(answer, attempts);
    if (lost !== undefined && row !== undefined) {
        // Never waited for: finding it kicks this very entry, whose lock is held until this attempt is over.
        void deps.locate(row, lost).catch((error: Error) => deps.logger.warn({ err: error, contact: row.id }, "s2s outbox: looking for a contact failed"));
    }
    await tell(core, entry, { state: "queued", attempts, reason: verdict.reason });
};

// When an entry falls due by itself: a waiting one's next try, an undelivered one's record let go.
const dueOf = (entry: OutboxEntry): number => (entry.state === "waiting" ? entry.nextAt : (entry.endedAt ?? entry.firstAt) + UNDELIVERED_KEPT_MS);

interface Attempts {
    // The entries an attempt is out for now: what one carries is not changed under it.
    readonly out: Set<string>;
    // Of those, the ones a newer send outdid meanwhile: not tried again.
    readonly outdone: Set<string>;
}

// What may still change about an entry that has not gone: the words it carries, or whether it goes at all.
const waitingChanges = (core: OutboxCore, serialize: ReturnType<typeof keyedLock<string>>, attempts: Attempts): Pick<S2sOutbox, "amend" | "withdraw"> => ({
    amend: async (id, change) =>
        // Never waited for: an attempt can be out for a minute.
        attempts.out.has(id)
            ? undefined
            : serialize(id, async () => {
                  const entry = await core.rows.read(id);
                  if (entry?.state !== "waiting") {
                      return undefined;
                  }
                  await core.rows.write({ ...entry, payload: change(entry.payload) });
                  return entry;
              }),
    withdraw: async (contactId, outdone) => {
        const taken: S2sPayload[] = [];
        for (const entry of await core.rows.list()) {
            if (entry.contact !== contactId || entry.state !== "waiting" || !outdone(entry.payload)) {
                continue;
            }
            // One being tried right now is not waited for: it goes or not, and is not tried again.
            if (attempts.out.has(entry.id)) {
                attempts.outdone.add(entry.id);
            } else {
                await serialize(entry.id, async () => core.rows.remove(entry.id));
            }
            taken.push(entry.payload);
        }
        return taken;
    },
});

export const createS2sOutbox = (deps: OutboxDeps): S2sOutbox => {
    const rows = sqliteOutboxRows(deps.store);
    const core: OutboxCore = { deps, rows: deps.changed === undefined ? rows : announcedOutboxRows(rows, deps.changed), listeners: [] };
    const serialize = keyedLock<string>();
    const attempts: Attempts = { out: new Set(), outdone: new Set() };

    // One entry, read afresh under its lock, tried when it is still waiting and due; the timer set again after.
    const tryEntry = async (id: string, force = false): Promise<void> =>
        serialize(id, async () => {
            const entry = await core.rows.read(id);
            if (entry?.state === "waiting" && (force || entry.nextAt <= deps.now())) {
                attempts.out.add(id);
                try {
                    await attemptOne(core, entry);
                } finally {
                    attempts.out.delete(id);
                    if (attempts.outdone.delete(id) && (await core.rows.read(id))?.state === "waiting") {
                        await core.rows.remove(id);
                    }
                    await arm();
                }
            }
        });

    // Everything due: each contact's entries in order, the contacts beside one another.
    const drain = async (): Promise<void> => {
        const now = deps.now();
        try {
            const due = new Map<string, string[]>();
            // One naming large files goes after everything else to its contact: it can take an hour.
            const waiting = (await core.rows.list()).filter((held) => dueOf(held) <= now && !attempts.out.has(held.id)).toSorted((a, b) => largeOf(a).length - largeOf(b).length);
            for (const entry of waiting) {
                if (entry.state === "waiting") {
                    due.set(entry.contact, [...(due.get(entry.contact) ?? []), entry.id]);
                } else {
                    await core.rows.remove(entry.id);
                }
            }
            await mapPool([...due.values()], DRAIN_CONTACTS, async (ids) => {
                for (const id of ids) {
                    await tryEntry(id);
                }
            });
        } finally {
            await arm();
        }
    };
    const drainNow = (): void => void drain().catch((error: Error) => deps.logger.warn({ err: error }, "s2s outbox drain failed"));

    // Set again after every write, for the soonest entry due.
    const soonest = async (): Promise<number | undefined> => {
        const due = (await core.rows.list()).map(dueOf);
        return due.length === 0 ? undefined : Math.min(...due);
    };
    const timer = dueTimer(soonest, drainNow, deps.now);
    // Never rejects: a list that failed leaves the timer as it was.
    const arm = (): Promise<void> => timer.arm().catch((error: Error) => deps.logger.warn({ err: error }, "s2s outbox: the next try could not be set"));

    return {
        enqueue: async (draft) => {
            if (core.rows.waiting() >= S2S_OUTBOX_MAX) {
                return { refused: `${S2S_OUTBOX_MAX} sends already wait to be delivered: let those land first` };
            }
            const now = deps.now();
            const id = draft.id ?? uuidv7(now, deps.random);
            const files = draft.files ?? [];
            const staged = files.length === 0 ? undefined : files.map((file) => file.name);
            const entry: OutboxEntry = {
                id,
                contact: draft.contact.id,
                recipient: recipientOf(draft.contact),
                payload: draft.payload,
                ...opt("thread", draft.thread),
                ...opt("replyTo", draft.replyTo),
                hops: draft.hops ?? 0,
                ...opt("staged", staged),
                state: "waiting",
                firstAt: now,
                attempts: 0,
                nextAt: now,
            };
            await core.rows.insert(entry, files);
            void tryEntry(id, true).catch((error: Error) => deps.logger.warn({ err: error, id }, "s2s outbox: an attempt failed"));
            return { id };
        },
        drain,
        kickContact: async (contactId) => {
            for (const entry of await core.rows.list()) {
                if (entry.contact === contactId && entry.state === "waiting") {
                    await tryEntry(entry.id, true);
                }
            }
        },
        list: () => core.rows.list(),
        ...waitingChanges(core, serialize, attempts),
        onSettled: (listener) => {
            core.listeners.push(listener);
        },
        start: () => {
            timer.start();
            drainNow();
            return timer.stop;
        },
    };
};

// Who one attempt seals to, with the s2s/2 keys it seals to: the contact as it stands, moved onto s2s/2 first when it was
// pinned under s2s/1 (held, in words, while it is still on s2s/1); for a contact already gone, who it was when filed.
interface Sealed {
    readonly recipient: OutboxRecipient;
    readonly keys: S2sPublicKeysV2;
    readonly row: ContactRow | undefined;
}
type Sealing =
    | Sealed
    | { readonly hold: string }
    | { readonly end: string };
const sealableRecipient = async (deps: OutboxDeps, entry: OutboxEntry, row: ContactRow | undefined): Promise<Sealing> => {
    if (row === undefined) {
        const { document } = entry.recipient;
        return document.v === 2 ? { recipient: entry.recipient, keys: document.keys, row } : { end: `${document.host} speaks only s2s/1, which this sandbox no longer sends under` };
    }
    const moved = await deps.sealable(row);
    return moved.ok ? { recipient: recipientOf(moved.row), keys: moved.row.document.keys, row: moved.row } : { hold: moved.reason };
};

// The envelope for one attempt: the payload freshened (this sandbox's current document where it carries one, its current
// wake secret where it hands one over, a message's staged files read back) and sealed now.
const sealerFor =
    (deps: OutboxDeps, rows: OutboxRows) =>
    async (entry: OutboxEntry, recipient: OutboxRecipient, keys: S2sPublicKeysV2, row: ContactRow | undefined): Promise<S2sEnvelope> => {
        const identity = deps.identity();
        const [sender, document] = await Promise.all([identity.current(), identity.document()]);
        const wake = row?.grants.wake === true ? await deps.secrets.inbound() : undefined;
        const payload = await freshened(entry, document, wake, rows);
        return sealEnvelope({
            addressing: {
                id: entry.id,
                from: document.host,
                to: recipient.address,
                kind: payload.kind,
                thread: entry.thread,
                replyTo: entry.replyTo,
                as: recipient.as,
                follows: document.prev?.fingerprint,
                hops: entry.hops,
                sentAt: deps.now(),
            },
            payload,
            sender,
            recipient: keys,
            aead: nativeAead,
            ...opt("random", deps.random),
        });
    };

const freshened = async (
    entry: OutboxEntry,
    document: SandboxIdentity,
    wake: string | undefined,
    rows: OutboxRows,
): Promise<S2sPayload> => {
    const payload = entry.payload;
    switch (payload.kind) {
        case "contact.request":
        case "contact.accept": {
            const { wake: _held, ...rest } = payload;
            return { ...rest, document, ...opt("wake", wake) };
        }
        case "identity.rotated":
            return { ...payload, document };
        case "contact.update":
            // A wake secret handed over is the current one; a null (taken away) stays null.
            return payload.wake === undefined || payload.wake === null || wake === undefined ? payload : { ...payload, wake };
        case "message": {
            // Files gone (let go, or removed by hand) leave the words alone to send.
            const attachments = await rows.staged(entry.id);
            return attachments.length === 0 ? payload : { ...payload, attachments };
        }
        default:
            return payload;
    }
};
