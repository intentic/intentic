import { join } from "node:path";
import { messagesContract } from "@intentic/sandbox-contract/contracts/messages.contract";
import {
    type S2sContactScope,
    S2S_ENVELOPE_MAX_BYTES,
    S2sEnvelopeSchema,
    type S2sMessageSend,
    type S2sMessageSendOutcome,
    type S2sOutboxEntry,
    type S2sThreadMessage,
    type S2sThreadSummary,
} from "@intentic/sandbox-contract/schemas/s2s";
import { implement } from "@orpc/server";
import type { Context } from "hono";
import { type AppEnv, buildOrpcContext, type OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { readBoundedJson } from "../../http/bounded-body.js";
import { defineRawRoutes } from "../../http/raw-route-server.js";
import { opt } from "../../opt.js";
import { takeTarget } from "../../workspace/take-target.js";
import { type AskerDeps, askerOf, mayRead, mayUse, NOBODY_LISTS, refusesNobody, type S2sAsker } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { refusedWith, unlessRefused } from "../../http/refusal.js";
import type { S2s } from "../s2s-service.js";
import { askerDepsOf } from "../s2s-wiring.js";
import { taskOfTurn, type TurnTask } from "../../links/contacts/task-of-turn.js";
import { type ChangeDeps, type ChangeRefusal, type Changed, editMessage, reactToMessage } from "./change-message.js";
import { firstSettle, watchSettles } from "./first-settle.js";
import { type SendGuard, sendGuardOf } from "./send-guard.js";
import { sendMessage } from "./send-message.js";
import type { StoredMessage, ThreadRecord } from "./threads-store.js";
import { undeliveredOf } from "./undelivered.js";

// The inbox (contracts/messages.contract.ts, schemas/s2s.ts): the door every other sandbox posts envelopes to, and what a
// person or a proven turn reads and sends: threads, a message's files and taking them into the workspace, sending, and the outbox;
// and what only a person does: react to a message, reword one they sent, and be seen writing.
// Each thread is shown to whoever may read its contact (askers.ts mayRead); one whose contact is gone, to maintainers.

const PREVIEW = 200;

// Who a thread is with, as the inbox shows and cuts it: its contact, or the sender from before contacts the thread itself
// names (threads-store.ts LegacySender), shown like a person-scoped contact to that person.
interface Party {
    readonly name: string;
    readonly scope: S2sContactScope;
}

const contactParty = (row: ContactRow | undefined): Party | undefined => (row === undefined ? undefined : { name: row.name ?? row.document.name, scope: row.scope });

const partyOf = (thread: ThreadRecord, row: ContactRow | undefined): Party | undefined =>
    contactParty(row) ?? (thread.legacy === undefined ? undefined : { name: thread.legacy.sandboxName, scope: { kind: "person", person: thread.legacy.person } });

const summaryOf = (thread: ThreadRecord, party: Party | undefined, heardAt: number | undefined): S2sThreadSummary => {
    const last = thread.messages.at(-1);
    return {
        id: thread.id,
        contact: thread.contact,
        contactName: party?.name ?? thread.contact,
        scope: party?.scope ?? { kind: "sandbox" },
        ...opt("subject", thread.subject),
        last: { at: last?.receivedAt ?? last?.sentAt ?? thread.createdAt, direction: last?.direction ?? "in", preview: (last?.text ?? "").replace(/\s+/gu, " ").slice(0, PREVIEW) },
        unread: thread.messages.filter((message) => message.direction === "in" && !message.read).length,
        messages: thread.messages.length,
        undelivered: undeliveredOf(thread.messages, heardAt),
    };
};

// When the contact read each message sent to it. A receipt names only the newest message it read, which is filed on that one
// (`theyReadAt`), so every message sent before it in the thread was read by then too: walked from the newest back, each
// sent message takes the earliest receipt at or after it.
const readTimes = (messages: readonly StoredMessage[]): ReadonlyMap<string, number> => {
    const times = new Map<string, number>();
    let earliest: number | undefined;
    for (const message of messages.toReversed()) {
        if (message.direction !== "out") {
            continue;
        }
        if (message.theyReadAt !== undefined) {
            earliest = earliest === undefined ? message.theyReadAt : Math.min(earliest, message.theyReadAt);
        }
        if (earliest !== undefined) {
            times.set(message.id, earliest);
        }
    }
    return times;
};

const messagesOf = (thread: ThreadRecord): S2sThreadMessage[] => {
    const read = readTimes(thread.messages);
    return thread.messages.map(({ theyReadAt: _read, ...message }) => ({ ...message, thread: thread.id, contact: thread.contact, ...opt("readAt", read.get(message.id)) }));
};

const readable = (asker: S2sAsker, party: Party | undefined): boolean => (party === undefined ? asker.kind === "person" && asker.maintainer : mayRead(asker, party.scope));

// Whether a thread is there for whoever asks.
const shows = async (s2s: S2s, askers: AskerDeps, context: OrpcContext, thread: ThreadRecord): Promise<boolean> =>
    readable(await askerOf(askers, context), partyOf(thread, await s2s.contacts.get(thread.contact)));

export interface MessagesRouteDeps {
    readonly askers: AskerDeps;
    readonly guard: SendGuard;
    readonly take: Pick<Services, "workspace" | "areas" | "files">;
    // The contact's task a turn's conversation works on (links/contacts/task-of-turn.ts): what a send to that very contact
    // is bound to. Absent, no send is bound.
    readonly taskOf?: (conversationId: string) => Promise<TurnTask | undefined>;
}

// The message or thread an asker reads, else the same 404 as for none at all.
const notShown = (what: string) => refusedWith(404, `no ${what} here for you: \`messages\` lists them`);

const messageNamed = async (s2s: S2s, askers: AskerDeps, context: OrpcContext, id: string): Promise<{ readonly thread: ThreadRecord; readonly message: StoredMessage }> => {
    const thread = await s2s.threads.ofMessage(id);
    const message = thread?.messages.find((held) => held.id === id);
    if (thread === undefined || message === undefined || !(await shows(s2s, askers, context, thread))) {
        throw notShown(`message ${id}`);
    }
    return { thread, message };
};

// A person's change to one message of a thread they were shown: theirs to make only over a contact they may use (a
// maintainer reads another person's threads without speaking in them), answered with the message as it then stands.
const change = async (
    s2s: S2s,
    askers: AskerDeps,
    context: OrpcContext,
    id: string,
    make: (asker: Extract<S2sAsker, { kind: "person" }>, changed: Changed, to: ChangeDeps) => Promise<ChangeRefusal | undefined>,
): Promise<S2sThreadMessage> => {
    const { thread, message } = await messageNamed(s2s, askers, context, id);
    const [asker, row] = await Promise.all([askerOf(askers, context), s2s.contacts.get(thread.contact)]);
    if (asker.kind !== "person" || (row !== undefined && !mayUse(asker, row.scope))) {
        throw refusedWith(403, "a message is reacted to and edited by a person who may write to its contact");
    }
    const refused = await make(asker, { row, thread, message }, { threads: s2s.threads, outbox: s2s.outbox, now: Date.now });
    if (refused !== undefined) {
        throw refusedWith(refused.status, refused.error);
    }
    const now = await s2s.threads.get(thread.id);
    const stands = now === undefined ? undefined : messagesOf(now).find((held) => held.id === id);
    if (stands === undefined) {
        throw refusedWith(404, "that message is no longer here");
    }
    return stands;
};

export const createMessagesRoutes = (services: Pick<Services, "s2s">, deps: MessagesRouteDeps) => {
    const i = implement(messagesContract).$context<OrpcContext>();
    const rowsById = async (): Promise<ReadonlyMap<string, ContactRow>> => new Map((await services.s2s.contacts.list()).map((row) => [row.id, row]));
    const threadNamed = async (id: string, context: OrpcContext): Promise<ThreadRecord> => {
        const thread = await services.s2s.threads.get(id);
        if (thread === undefined || !(await shows(services.s2s, deps.askers, context, thread))) {
            throw notShown(`thread ${id}`);
        }
        return thread;
    };

    return {
        threads: i.threads.handler(async ({ context }) => {
            const asker = await askerOf(deps.askers, context);
            if (refusesNobody(asker, context.headers)) {
                throw refusedWith(403, NOBODY_LISTS);
            }
            const [rows, threads] = await Promise.all([rowsById(), services.s2s.threads.list()]);
            const parties = new Map(threads.map((thread) => [thread.id, partyOf(thread, rows.get(thread.contact))]));
            const shownThreads = threads
                .filter((thread) => readable(asker, parties.get(thread.id)))
                .map((thread) => summaryOf(thread, parties.get(thread.id), rows.get(thread.contact)?.lastSeenAt));
            const requests = [...rows.values()].filter((row) => row.state === "pending-in" && mayUse(asker, row.scope)).length;
            return { threads: shownThreads.toSorted((a, b) => b.last.at - a.last.at), requests };
        }),
        thread: i.thread.handler(async ({ input, context }) => {
            const thread = await threadNamed(input.id, context);
            const row = await services.s2s.contacts.get(thread.contact);
            // Read as a conversation opens: what its reader writes next goes over a connection already up.
            if (row !== undefined) {
                services.s2s.warm(row);
            }
            return { thread: summaryOf(thread, partyOf(thread, row), row?.lastSeenAt), messages: messagesOf(thread) };
        }),
        removeThread: i.removeThread.handler(async ({ input, context }) => {
            await services.s2s.threads.remove((await threadNamed(input.id, context)).id);
            return { ok: true as const };
        }),
        markRead: i.markRead.handler(async ({ input, context }) => {
            await services.s2s.read((await threadNamed(input.id, context)).id);
            return { ok: true as const };
        }),
        send: i.send.handler(async ({ input, context }) => send(services.s2s, deps, await askerOf(deps.askers, context), input)),
        react: i.react.handler(async ({ input: { id, ...reaction }, context }) =>
            change(services.s2s, deps.askers, context, id, async (_asker, changed, to) => reactToMessage(to, changed, reaction)),
        ),
        edit: i.edit.handler(async ({ input: { id, ...words }, context }) =>
            change(services.s2s, deps.askers, context, id, async (asker, changed, to) => editMessage(to, asker, changed, words)),
        ),
        typing: i.typing.handler(async ({ context }) => {
            const [asker, rows] = await Promise.all([askerOf(deps.askers, context), rowsById()]);
            return { contacts: services.s2s.typing.writing().filter((id) => readable(asker, contactParty(rows.get(id)))) };
        }),
        tellTyping: i.tellTyping.handler(async ({ input, context }) => {
            const [asker, row] = await Promise.all([askerOf(deps.askers, context), services.s2s.contacts.get(input.id)]);
            if (asker.kind !== "person" || row === undefined || !mayUse(asker, row.scope)) {
                throw refusedWith(404, `no contact ${input.id} you may write to here`);
            }
            services.s2s.typing.tell(row, input.on);
            return { ok: true as const };
        }),
        take: i.take.handler(async ({ input, context }) => {
            const { message } = await messageNamed(services.s2s, deps.askers, context, input.id);
            const names = message.attachments.map((file) => file.name).filter((name) => input.files?.includes(name) ?? true);
            const target = await takeTarget(deps.take, context.identity, input.dest, names, "a message's files");
            for (const name of names) {
                const bytes = await services.s2s.threads.fileOf(input.id, name);
                if (bytes !== undefined) {
                    await deps.take.files.write(join(target, name), bytes);
                }
            }
            return { dest: input.dest, files: names };
        }),
        outbox: i.outbox.handler(async ({ context }) => {
            const [asker, rows, entries] = await Promise.all([askerOf(deps.askers, context), rowsById(), services.s2s.outbox.list()]);
            const shown = entries.filter((entry) => readable(asker, contactParty(rows.get(entry.contact))));
            return { entries: await Promise.all(shown.map((entry) => outboxEntryOf(services.s2s, entry, rows.get(entry.contact)))) };
        }),
    };
};

/** What the inbox asks of this daemon: who asks, the guardrail on an agent's send, and where files are taken into. */
export const messagesDepsOf = (
    services: Pick<
        Services,
        "s2s" | "agents" | "ownerEmail" | "members" | "workspace" | "areas" | "files" | "outwardGate" | "activity" | "logger" | "contactTasks"
    >,
): MessagesRouteDeps => ({
    askers: askerDepsOf(services),
    guard: sendGuardOf(services),
    take: services,
    taskOf: (conversationId) =>
        taskOfTurn({ contactTasks: services.contactTasks, startedBy: (id) => services.agents.entry(id)?.identity.startedBy }, conversationId),
});

// The door every other sandbox posts envelopes to, and one message's file, its bytes.
export const messageDoorsOf = (s2s: S2s, askers: AskerDeps) => ({
    "POST /s2s/inbox": async (c: Context<AppEnv>) => {
        const read = await readBoundedJson(c.req.raw, S2S_ENVELOPE_MAX_BYTES);
        if (read.kind === "tooLarge") {
            return c.json({ error: `an envelope is at most ${S2S_ENVELOPE_MAX_BYTES} bytes`, code: "too_large" }, 413);
        }
        const envelope = read.kind === "ok" ? S2sEnvelopeSchema.safeParse(read.value) : undefined;
        if (envelope?.success !== true) {
            return c.json({ error: "not an envelope (S2sEnvelopeSchema)", code: "malformed" }, 400);
        }
        const answer = await s2s.receive(envelope.data);
        // Handed on once the sender has its answer; the service logs what fails in it.
        if ("after" in answer && answer.after !== undefined) {
            void answer.after();
        }
        return c.json(answer.body, answer.status);
    },
    "GET /s2s/messages/{id}/files/{name}": async (c: Context<AppEnv>) => {
        const id = c.req.param("id") ?? "";
        const name = c.req.param("name") ?? "";
        const thread = await s2s.threads.ofMessage(id);
        if (thread === undefined || !(await shows(s2s, askers, buildOrpcContext(c), thread))) {
            return c.json({ error: `no message ${id} here for you: \`messages\` lists them` }, 404);
        }
        const bytes = await s2s.threads.fileOf(id, name);
        if (bytes === undefined) {
            return c.json({ error: `that message carries no file ${name}` }, 404);
        }
        return c.body(new Uint8Array(bytes), 200, { "content-type": "application/octet-stream", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
    },
});

export const s2sMessagesRawRoutes = defineRawRoutes((services: Pick<Services, "s2s" | "agents" | "ownerEmail" | "members">) => messageDoorsOf(services.s2s, askerDepsOf(services)));

const outboxEntryOf = async (s2s: S2s, entry: Awaited<ReturnType<S2s["outbox"]["list"]>>[number], row: ContactRow | undefined): Promise<S2sOutboxEntry> => {
    const thread = entry.thread === undefined ? undefined : await s2s.threads.byWire(entry.contact, entry.thread);
    return {
        id: entry.id,
        contact: entry.contact,
        contactName: row?.name ?? row?.document.name ?? entry.recipient.document.name,
        kind: entry.payload.kind,
        ...opt("thread", thread?.id),
        state: entry.state,
        attempts: entry.attempts,
        firstAt: entry.firstAt,
        ...opt("nextAt", entry.state === "waiting" ? entry.nextAt : undefined),
        ...opt("lastError", entry.lastError),
    };
};

// How long an agent's send waits for its message's first attempt, as long as a drop sent as a message waits.
const FIRST_TRY_MS = 15_000;

// An agent's queued send with what its first attempt came to, so the turn says delivered, refused or waiting, never
// "queued" for a message the far side had already refused (2026-12-02). A person's own send answers at once instead:
// its thread shows the delivery move.
const withFirstTry = async (s2s: S2s, outcome: S2sMessageSendOutcome): Promise<S2sMessageSendOutcome> => {
    if (outcome.state !== "queued") {
        return outcome;
    }
    const settled = await firstSettle(s2s.outbox, outcome.id, FIRST_TRY_MS);
    return settled === undefined ? outcome : { ...outcome, first: { state: settled.state, ...opt("reason", settled.state === "sent" ? undefined : settled.reason.slice(0, 500)) } };
};

// The task a turn's send is bound to: the one its conversation works on, when it goes to the contact that handed it over,
// so the files land under that task over there (2026-12-20). It is still the owner's outward action, gated as any other
// send, but not raised for the outside content that very task brought in (send-guard.ts).
const boundTask = async (deps: MessagesRouteDeps, conversationId: string, row: ContactRow): Promise<string | undefined> => {
    const bound = await deps.taskOf?.(conversationId);
    return bound?.contact === row.id ? bound.requestId : undefined;
};

const send = async (s2s: S2s, deps: MessagesRouteDeps, asker: S2sAsker, input: S2sMessageSend): Promise<S2sMessageSendOutcome> => {
    if (asker.kind === "nobody") {
        throw refusedWith(403, "a message is sent by a person signed in, or by a turn that proves which conversation it is");
    }
    const row = await s2s.contacts.get(input.to);
    const legacy = row === undefined ? await legacyRefusal(s2s, input.to) : undefined;
    if (legacy !== undefined) {
        return { state: "refused", reason: legacy };
    }
    // Only an agent's send is the guard's: a person's own, from the editor, is theirs.
    const turn = asker.kind === "turn" && row !== undefined && mayUse(asker, row.scope) ? { asker, row } : undefined;
    const task = turn === undefined ? undefined : await boundTask(deps, turn.asker.conversationId, turn.row);
    const refused = turn === undefined ? undefined : await deps.guard.refusal(turn.asker.conversationId, turn.row.address, input, task !== undefined);
    if (turn !== undefined && refused !== undefined) {
        deps.guard.record(turn.asker, turn.row, input.text, refused);
        return { state: "refused", reason: refused };
    }
    // Remembers what the outbox's attempts come to from now on, so an agent's send finds its first one (withFirstTry).
    watchSettles(s2s.outbox);
    const outcome = unlessRefused(await sendMessage({ contacts: s2s.contacts, threads: s2s.threads, outbox: s2s.outbox, now: Date.now }, asker, input, task));
    if (outcome.state === "queued") {
        s2s.typing.sent(input.to);
    }
    if (turn === undefined) {
        return outcome;
    }
    deps.guard.record(turn.asker, turn.row, input.text, outcome.state === "queued" ? undefined : outcome.reason);
    return withFirstTry(s2s, outcome);
};

// A message to a sender from before contacts, whose thread its drops made (threads-store.ts LegacySender): it has no key to
// seal to, so nothing goes back over it.
const legacyRefusal = async (s2s: S2s, contact: string): Promise<string | undefined> => {
    const sender = (await s2s.threads.list()).find((thread) => thread.contact === contact && thread.legacy !== undefined)?.legacy;
    return sender === undefined
        ? undefined
        : `${sender.sandboxName} sent this from a build before contacts, which takes no messages: once it is updated, \`contacts send ${sender.sandboxName}\` from a conversation acting for ${sender.person} reaches it`;
};
