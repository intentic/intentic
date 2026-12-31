import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { type AddressIo, type RandomBytes, resolveAddress } from "@intentic/sandbox-contract/s2s";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { S2S_WAKE_QUERY, type S2sContact, type S2sContactAbout, type S2sEnvelope, type S2sInboxAccepted, type S2sLargeFile, type S2sMirrorStatus, type S2sRefusal } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import type { Caller } from "../auth/auth.js";
import { opt } from "../opt.js";
import { type ContactChanges, createAdmission, refusalStatus, type S2sAdmission } from "./admission.js";
import { announcedContacts, announcedFollows, announcedThreads } from "./announced.js";
import { registerAttestationKinds } from "./attestations/attestation-kinds.js";
import { type CallClient, createCallClient } from "./calls/call-client.js";
import { type CallDoor, createCallDoor } from "./calls/call-door.js";
import type { ChatDoors } from "./chats/chat-doors.js";
import { endingFollowsOf, endingThreadFollows, fileFollowsStore, type FollowsStore, s2sFollowsDocument } from "./chats/follows-store.js";
import { createAboutUpdates } from "./contacts/contact-about.js";
import { fileToConnect } from "./contacts/to-connect.js";
import { createAnnouncements } from "./contacts/contact-announcements.js";
import { registerContactKinds } from "./contacts/contact-kinds.js";
import { type SealableContact, sealableContactOf } from "./contacts/contact-protocol.js";
import { contactView } from "./contacts/contact-view.js";
import { createWhereabouts, follow, hold, release, type Whereabouts } from "./contacts/contact-whereabouts.js";
import { type ContactsCore, createContactsCore } from "./contacts/contacts.js";
import { type ContactRow, type ContactsStore, fileContactsStore, s2sContactsDocument } from "./contacts/contacts-store.js";
import { fileWakeSecrets, s2sSecretsDocument, type WakeSecrets } from "./contacts/s2s-secrets.js";
import type { S2sHeard, S2sHearing } from "./heard.js";
import type { S2sIdentity } from "./identity/s2s-identity.js";
import { createLiveCalls, type LiveCalls, type LiveDeps } from "./live/live-calls.js";
import { createLiveLog } from "./live/live-log.js";
import { createLiveRelay, type LiveRelay } from "./live/live-relay.js";
import { changeSettled } from "./messages/change-message.js";
import { largeFilesIn, type LargeFiles } from "./messages/large-files.js";
import { createS2sKinds, fromContact, type S2sKinds } from "./messages/kinds.js";
import { registerMessageKinds } from "./messages/message-kinds.js";
import { createS2sOutbox, type S2sFetch, type S2sOutbox } from "./messages/outbox.js";
import { partHandler, sendAhead } from "./messages/send-ahead.js";
import { deliveryOf } from "./messages/send-message.js";
import { createMessageLooks, lookedThreads, type MessageLooks, type MessageLooksDeps } from "./messages/message-looks.js";
import { sqliteThreadsStore, type ThreadRecord, type ThreadsStore } from "./messages/threads-store.js";
import { createTyping, type Typing } from "./messages/typing.js";
import { type SeenIds, sqliteSeenIds } from "./seen-ids.js";
import { openS2sDb, type S2sDb } from "./store/s2s-db.js";
import type { DatabasesIn } from "../store/evolution/sqlite-migrations.js";

// THE SANDBOX-TO-SANDBOX SERVICE: the contacts, the one admission, the inbox's kinds and
// threads, and the one outbox, composed over this sandbox's identity. Built from plain dependencies so two of them can
// talk over HTTP in a test exactly as two daemons do (s2s-slice.ts wires the daemon's own). The seams later modules plug
// into: `kinds.register` (a kind's handler), `admission` (its checks), `contacts` and `core` (the contact rows and what a
// person does to them), `outbox.enqueue` (anything sent), `threads` (what the inbox shows), `onHeard` (what automations
// hear), and `calls` (records and operating: the door's methods are served from above, `calls.door.serve`).

export interface S2sDeps {
    readonly historyRoot: string;
    readonly about: () => Promise<S2sContactAbout>;
    // Absent, the messages are the volume's; a one-shot that composes and keeps nothing asks for memory.
    readonly databases?: DatabasesIn | undefined;
    readonly authRoot: string;
    readonly identity: () => S2sIdentity;
    // DNS TXT and GET https://<host>/s2s/identity, as resolveAddress takes them.
    readonly addressIo: AddressIo;
    // The base URL a sandbox host answers on: https, or http for a loopback daemon.
    readonly urlOf: (host: string) => string;
    readonly fetch: S2sFetch;
    // Why a host is no address to fetch from or post to (s2s-wiring.ts hostProblem), or undefined; the daemon's own refuses
    // every loopback, private and link-local one unless the private-hosts switch is on, as a suite's two local daemons have it.
    readonly hostProblem: (host: string) => string | undefined;
    // The platform's zone, under which a sandbox's own host vouches for its id (contacts-store.ts vouchedSandboxOf).
    readonly zone?: string | undefined;
    readonly roster: () => Promise<{ readonly callerOf: (email: string) => Caller | undefined }>;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly random?: RandomBytes;
    // Told whenever what the Contacts page shows moved: a message filed or changed, a thread read or removed, a contact
    // changed, an outbox entry moved, an envelope taken. The daemon pushes it to every open window (s2s-slice.ts).
    readonly changed?: () => void;
    // Told when a contact began or stopped writing to this sandbox (messages/typing.ts), which moves nothing stored.
    readonly typingChanged?: () => void;
    // Live calls (live/): told when one here moved, the relay the platform lends the people in one, and the devices of those
    // it rings for. Absent, nothing outside this process hears of a call and it goes straight or not at all.
    readonly live?: {
        readonly changed: () => void;
        readonly relay: LiveRelay;
        readonly push: Pick<LiveDeps, "rings" | "quiet">;
    };
    // Opens the connection to a host's URL ahead of a request (h2-pool.ts), so the first message a person writes after
    // opening a conversation pays no handshake either.
    readonly warm?: (url: string) => void;
    // The addresses the platform's directory holds for a key (directory/directory-platform.ts), where a contact that moved
    // unheard is looked for.
    readonly listedAt?: ((fingerprint: string) => Promise<readonly string[]>) | undefined;
    // The chats here a contact's message is said into (chats/chat-doors.ts); absent, none is.
    readonly chats?: ChatDoors | undefined;
    // The mirror of the files a contact shares with this sandbox, as it stands (files/mirrors.ts), for its view.
    readonly mirrorOf?: (contactId: string) => S2sMirrorStatus | undefined;
}

// What the inbox door answers: taken (with what runs once the sender has its answer), or refused.
export type InboxAnswer =
    | { readonly status: 200 | 202; readonly body: S2sInboxAccepted; readonly after?: () => Promise<void> }
    | { readonly status: ReturnType<typeof refusalStatus>; readonly body: S2sRefusal };

export interface S2s {
    // The message store the threads, the ids taken and the outbox live in (store/s2s-db.ts).
    readonly store: S2sDb;
    readonly contacts: ContactsStore;
    readonly secrets: WakeSecrets;
    readonly threads: ThreadsStore;
    // The chats here that follow a contact (chats/follows-store.ts), and the way a contact's words reach a chat.
    readonly follows: FollowsStore;
    readonly chats: ChatDoors | undefined;
    // The files too large for their message, on their way out, in, or here (messages/large-files.ts).
    readonly large: LargeFiles;
    // Removes the large files no message came for.
    readonly sweepLarge: () => Promise<void>;
    // How the pictures and videos messages carry look (messages/message-looks.ts).
    readonly looks: MessageLooks;
    readonly outbox: S2sOutbox;
    readonly kinds: S2sKinds;
    readonly admission: S2sAdmission;
    readonly seen: SeenIds;
    // Calls between contacts (calls/): this sandbox's door, and its sessions to the contacts it calls.
    readonly calls: S2sCalls;
    // Who is writing, both ways (messages/typing.ts).
    readonly typing: Typing;
    // Voice and video between people here and at its contacts (live/live-calls.ts), and how their browsers find each other.
    readonly live: { readonly calls: LiveCalls; readonly relay: LiveRelay };
    // What a person does to a contact (contacts/contacts.ts, contacts/contact-pairing.ts take it).
    readonly core: ContactsCore;
    // One envelope at POST /s2s/inbox, admitted, stored and answered.
    readonly receive: (envelope: S2sEnvelope) => Promise<InboxAnswer>;
    // A thread read by a person: its received messages marked read, and the contact told of the newest.
    readonly read: (thread: string) => Promise<void>;
    readonly view: (row: ContactRow) => Promise<S2sContact>;
    // Every event automations may hear; answers the unsubscribe.
    readonly onHeard: (listener: S2sHearing) => () => void;
    // Tells automations of an event a kind registered outside this module stored.
    readonly hear: S2sHearing;
    // Tells every contact this sandbox's key changed (`identity.rotated`), and ends every call session either way.
    readonly announceRotation: () => Promise<void>;
    // Tells every contact not yet told of the host this sandbox is at now (`identity.rotated`, its document as it stands).
    readonly announceMove: () => Promise<void>;
    // The inbound wake secret, while a contact holds it: what the edge's wake door for /s2s/inbox is registered with.
    readonly wakeSecret: () => Promise<string | undefined>;
    // Replaces the wake secret when a person-scoped contact handed it has left the roster since (run with the outbox's drain).
    readonly sweepLeavers: () => Promise<void>;
    // Opens the connection to a contact's host ahead of what is sent to it: a person opened their conversation.
    readonly warm: (row: ContactRow) => void;
}

export interface S2sCalls {
    readonly door: CallDoor;
    readonly client: CallClient;
}

// How long a knock on a sleeping sandbox may take: its machine starts before anything answers.
const WAKE_MS = 30_000;

// The kinds a person sends that their thread lists, each with its delivery.
const THREADED_KINDS: ReadonlySet<string> = new Set(["message", "attestation.request", "attestation.issued"]);

const hearingFor = (logger: S2sDeps["logger"]) => {
    const listeners = new Set<S2sHearing>();
    const heard = async (event: S2sHeard): Promise<void> => {
        for (const listener of listeners) {
            await listener(event).catch((error: Error) => logger.warn({ err: error, event: event.event }, "s2s: an automation could not hear an event"));
        }
    };
    const onHeard = (listener: S2sHearing): (() => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };
    return { heard, onHeard };
};

// The threads as everything here reads and writes them: what a message's pictures look like is worked out as it is filed, and
// a change is told of. Beside them, the looks themselves.
const threadsOver = (store: S2sDb, large: LargeFiles, follows: FollowsStore, deps: Omit<MessageLooksDeps, "threads">) => {
    const stored = endingThreadFollows(sqliteThreadsStore(store, large), follows);
    const looks = createMessageLooks({ ...deps, threads: stored });
    return { looks, threads: announcedThreads(lookedThreads(stored, looks), deps.changed) };
};

// How far a message's large files are, as its thread shows it.
const aheadSo = async (threads: ThreadsStore, row: ContactRow, message: string, sentBytes: number): Promise<void> => {
    const placed = await threads.placed(message);
    if (placed?.thread.contact === row.id) {
        await threads.changeMessage(placed.thread.id, message, (held) => ({ ...held, delivery: { attempts: 0, ...held.delivery, state: "queued", sentBytes } }));
    }
};

// A delivered message's large files are the contact's now: this side's copies were only for the sending, and gigabytes.
const letGoSent = async (threads: ThreadsStore, large: LargeFiles, thread: ThreadRecord, message: string, files: readonly S2sLargeFile[]): Promise<void> => {
    const names = new Set(files.map((file) => file.name));
    await threads.changeMessage(thread.id, message, (held) => ({ ...held, attachments: held.attachments.map((file) => (names.has(file.name) ? { ...file, gone: true as const } : file)) }));
    await large.remove(thread.contact, message);
};

// The calls people here are in: rung over the calls client, answered at its door, and each leaving its line in the threads.
const liveOver = (
    deps: S2sDeps,
    { contacts, secrets, threads, outbox, calls, kinds }: { readonly contacts: ContactsStore; readonly secrets: WakeSecrets; readonly threads: ThreadsStore; readonly outbox: S2sOutbox; readonly calls: S2sCalls; readonly kinds: S2sKinds },
): S2s["live"] => {
    const log = createLiveLog({ threads, outbox, now: deps.now, logger: deps.logger });
    const live = createLiveCalls({
        call: calls.client.call,
        contacts,
        name: async () => (await deps.identity().document()).name,
        now: deps.now,
        logger: deps.logger,
        changed: deps.live?.changed ?? (() => undefined),
        // The edge starts a sleeping sandbox for whatever comes to its inbox under its wake secret; an empty letter is refused
        // there once it is up, and by then it can be rung.
        wake: async (row) => {
            const secret = await secrets.theirs(row.id);
            if (secret !== undefined && deps.hostProblem(row.document.host) === undefined) {
                const knock = `${deps.urlOf(row.document.host)}${rawRouteUrl("POST /s2s/inbox")}?${S2S_WAKE_QUERY}=${encodeURIComponent(secret)}`;
                // whether it woke is what the next ring finds out.
                await deps.fetch(knock, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", redirect: "error", signal: AbortSignal.timeout(WAKE_MS) }).catch(() => undefined);
            }
        },
        rings: deps.live?.push.rings ?? (() => undefined),
        quiet: deps.live?.push.quiet ?? (() => undefined),
        ended: log.ended,
    });
    calls.door.serve(live.handlers);
    kinds.register("call", fromContact("calls", log.received));
    return { calls: live, relay: deps.live?.relay ?? createLiveRelay(async () => undefined, deps.now) };
};

export const createS2s = (deps: S2sDeps): S2s => {
    const changed = deps.changed ?? (() => undefined);
    const follows = announcedFollows(fileFollowsStore(join(deps.historyRoot, s2sFollowsDocument.path)), changed);
    const contacts = announcedContacts(endingFollowsOf(fileContactsStore(join(deps.historyRoot, s2sContactsDocument.path)), follows), changed);
    const secrets = fileWakeSecrets(join(deps.authRoot, s2sSecretsDocument.path), deps.now);
    const store = openS2sDb(deps.historyRoot, deps.databases);
    const large = largeFilesIn(deps.historyRoot, store.sealer);
    const { threads, looks } = threadsOver(store, large, follows, { contacts, changed, logger: deps.logger });
    const seen = sqliteSeenIds(store, deps.now);
    // The outbox moves a contact pinned under s2s/1 onto the document it serves now, and looks for one that stopped answering,
    // through the contacts core, made below.
    const sealable = async (row: ContactRow): Promise<SealableContact> => sealableContactOf(core)(row);
    const locate: Whereabouts["locate"] = async (row, lost) => whereabouts.locate(row, lost);
    // The calls client is made below, once the outbox it is told through is.
    const ahead = sendAhead({ call: async (...asked) => calls.client.call(...asked), large, now: deps.now, told: async (row, message, sentBytes) => aheadSo(threads, row, message, sentBytes) });
    const outbox = createS2sOutbox({ ...deps, store, contacts, secrets, sealable, locate, ahead });
    const resolve = (address: string) => resolveAddress(address, deps.addressIo);
    const core: ContactsCore = createContactsCore({
        store: contacts,
        announceAbout: createAboutUpdates(contacts, outbox, deps.about),
        toConnect: fileToConnect(deps.historyRoot, deps.now, changed),
        secrets,
        outbox,
        identity: deps.identity,
        resolve,
        now: deps.now,
        logger: deps.logger,
        zone: deps.zone,
        roster: deps.roster,
    });
    // A profile may only arrive once the other end knows about the grant. An accept or grant
    // change can itself wait in the outbox for days.
    outbox.onSettled(async ({ contact, payload }, settled) => {
        if (settled.state === "sent" && (payload.kind === "contact.accept" || payload.kind === "contact.update") && payload.grants?.task?.control === true) {
            core.announceAbout(contact);
        }
    });
    const whereabouts = createWhereabouts({ ...core.deps, listedAt: deps.listedAt });
    const kinds = createS2sKinds();
    const changes: ContactChanges = {
        follow: async (row, document, served) => follow(core.deps, row, document, served),
        hold: async (row, document) => hold(core.deps, row, document),
        release: async (row) => release(core.deps, row),
    };
    const admission = createAdmission({ identity: deps.identity, contacts, seen, resolve, roster: deps.roster, kinds, changes, now: deps.now, hostProblem: deps.hostProblem });
    const { heard, onHeard } = hearingFor(deps.logger);
    const calls: S2sCalls = {
        door: createCallDoor({ identity: deps.identity, admission, contacts, roster: deps.roster, now: deps.now, logger: deps.logger, ...opt("random", deps.random) }),
        client: createCallClient({ identity: deps.identity, urlOf: deps.urlOf, fetch: deps.fetch, hostProblem: deps.hostProblem, now: deps.now, sealable, locate, ...opt("random", deps.random) }),
    };
    const typing = createTyping({ call: calls.client.call, now: deps.now, changed: deps.typingChanged ?? (() => undefined) });
    calls.door.serve({
        "chat.typing": async ({ on }, { row }) => {
            typing.heard(row.id, on);
            return { status: 200, body: { ok: true } };
        },
    });
    registerContactKinds(core, kinds, heard);
    calls.door.serve(partHandler(large));
    registerMessageKinds({ threads, large, heard, roster: deps.roster, follows, chats: deps.chats, logger: deps.logger }, kinds);
    registerAttestationKinds(threads, kinds, deps.identity);
    const live = liveOver(deps, { contacts, secrets, threads, outbox, calls, kinds });
    // A sent message's delivery, or an attestation's asked for or sent, as its thread shows it.
    outbox.onSettled(async (entry, settled) => {
        const thread = THREADED_KINDS.has(entry.payload.kind) && entry.thread !== undefined ? await threads.byWire(entry.contact, entry.thread) : undefined;
        if (thread !== undefined) {
            await threads.changeMessage(thread.id, entry.id, (held) => ({ ...held, delivery: deliveryOf(settled) }));
        }
        if (thread !== undefined && settled.state === "sent" && entry.payload.kind === "message" && entry.payload.large !== undefined) {
            await letGoSent(threads, large, thread, entry.id, entry.payload.large);
        }
    });
    outbox.onSettled(async (entry, settled) => changeSettled(threads, entry, settled));
    const announcements = createAnnouncements({ contacts, outbox, identity: deps.identity, hostProblem: deps.hostProblem, now: deps.now });
    outbox.onSettled(announcements.settled);
    return {
        store,
        contacts,
        secrets,
        threads,
        follows,
        chats: deps.chats,
        large,
        sweepLarge: async () => {
            const filed = new Set((await threads.list()).flatMap((thread) => thread.messages.map(({ id }) => id)));
            await large.sweep((message) => filed.has(message), deps.now());
        },
        looks,
        outbox,
        kinds,
        admission,
        seen,
        calls,
        typing,
        live,
        core,
        receive: receiverOf({ admission, kinds, seen, contacts, typing, logger: deps.logger, changed }),
        read: async (thread) => {
            const newest = await threads.markRead(thread);
            const held = await threads.get(thread);
            const row = held === undefined ? undefined : await contacts.get(held.contact);
            if (newest !== undefined && row?.state === "accepted") {
                await outbox.enqueue({ contact: row, payload: { kind: "receipt", of: newest.id, read: true, at: deps.now() }, thread: held?.wire });
            }
        },
        view: async (row) => contactView(row, (await secrets.theirs(row.id)) !== undefined, deps.mirrorOf?.(row.id)),
        onHeard,
        hear: heard,
        announceRotation: async () => {
            // A session opened under the old key ends with it, on both sides: the far side opens a new one.
            calls.door.forget();
            calls.client.rotated();
            await announcements.rotation();
        },
        announceMove: announcements.move,
        wakeSecret: async () => ((await contacts.list()).some((row) => row.state === "accepted" && row.grants.wake) ? secrets.inbound() : undefined),
        sweepLeavers: core.sweepLeavers,
        warm: (row) => {
            if (row.state === "accepted" && deps.hostProblem(row.document.host) === undefined) {
                deps.warm?.(deps.urlOf(row.document.host));
            }
        },
    };
};

interface ReceiverDeps {
    readonly admission: S2sAdmission;
    readonly kinds: S2sKinds;
    readonly seen: SeenIds;
    readonly contacts: ContactsStore;
    readonly typing: Pick<Typing, "heard">;
    readonly logger: S2sDeps["logger"];
    // Told once an envelope is taken, whatever its kind stored (a task, a vouch): the Contacts page reads again.
    readonly changed: () => void;
}

// The inbox door's work for one envelope, one at a time per envelope id, so a retry racing its own first try lands once.
const receiverOf = (deps: ReceiverDeps): S2s["receive"] => {
    const serialize = keyedLock<string>();
    const refused = (code: S2sRefusal["code"], error: string): InboxAnswer => ({ status: refusalStatus(code), body: { error, code } });
    return async (envelope) =>
        serialize(envelope.id, async () => {
            const admitted = await deps.admission.admit(envelope);
            switch (admitted.kind) {
                case "duplicate":
                    return { status: 200, body: { ok: true, id: admitted.id, duplicate: true } };
                case "swallowed":
                    return { status: 202, body: { ok: true, id: admitted.id } };
                case "refused":
                    return refused(admitted.code, admitted.error);
            }
            const { received } = admitted;
            const handler = deps.kinds.handlerOf(received.payload.kind);
            const outcome = handler === undefined ? { refused: "unready" as const, error: "no handler" } : await handler(received);
            if ("refused" in outcome) {
                return refused(outcome.refused, outcome.error);
            }
            await deps.seen.add(envelope.id);
            if (received.contact !== undefined) {
                await deps.contacts.change(received.contact.id, (held) => ({ ...held, lastSeenAt: received.receivedAt }));
                if (received.payload.kind === "message") {
                    // What was being written is here.
                    deps.typing.heard(received.contact.id, false);
                }
            }
            deps.changed();
            const { after } = outcome;
            if (after === undefined) {
                return { status: 202, body: { ok: true, id: envelope.id } };
            }
            // What runs after the answer never rejects: a failure in it is logged, the envelope is already taken.
            const handOn = async (): Promise<void> =>
                after().catch((error: Error) => deps.logger.warn({ err: error, id: envelope.id, kind: received.payload.kind }, "s2s: handing a received envelope on failed"));
            return { status: 202, body: { ok: true, id: envelope.id }, after: handOn };
        });
};
