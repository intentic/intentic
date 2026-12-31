import type { S2sMessageSend, S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import { refusedWith, unlessRefused } from "../../http/refusal.js";
import type { TurnTask } from "../../links/contacts/task-of-turn.js";
import { opt } from "../../opt.js";
import { mayUse, type S2sAsker } from "../askers.js";
import { answersItsContact } from "../chats/chat-doors.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { S2s } from "../s2s-service.js";
import { firstSettle, watchSettles } from "./first-settle.js";
import type { SendGuard } from "./send-guard.js";
import { type Carried, sendMessage } from "./send-message.js";

// A MESSAGE AS ITS ASKER SENDS IT, around send-message.ts: what holds for an agent's send and not a person's. The messages
// door (messages.routes.ts) and an agent's `send` to a contact (links/contact-words.ts) both send through here.

export interface AskerSendDeps {
    readonly guard: SendGuard;
    // The contact's task a turn's conversation works on (links/contacts/task-of-turn.ts): what a send to that very contact
    // is bound to. Absent, no send is bound.
    readonly taskOf?: (conversationId: string) => Promise<TurnTask | undefined>;
}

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
const boundTask = async (deps: AskerSendDeps, conversationId: string, row: ContactRow): Promise<string | undefined> => {
    const bound = await deps.taskOf?.(conversationId);
    return bound?.contact === row.id ? bound.requestId : undefined;
};

/** One message as whoever asks sends it: a person's own at once; an agent's past the owner's guardrail, recorded, with its first try. */
export const sendAs = async (s2s: S2s, deps: AskerSendDeps, asker: S2sAsker, input: S2sMessageSend, carried?: Carried): Promise<S2sMessageSendOutcome> => {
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
    const toOrigin = turn !== undefined && (task !== undefined || answersItsContact(turn.asker.conversationId, turn.row));
    const refused = turn === undefined ? undefined : await deps.guard.refusal(turn.asker.conversationId, turn.row.address, input, toOrigin);
    if (turn !== undefined && refused !== undefined) {
        deps.guard.record(turn.asker, turn.row, input.text, refused);
        return { state: "refused", reason: refused };
    }
    // Remembers what the outbox's attempts come to from now on, so an agent's send finds its first one (withFirstTry).
    watchSettles(s2s.outbox);
    const outcome = unlessRefused(await sendMessage({ contacts: s2s.contacts, threads: s2s.threads, outbox: s2s.outbox, now: Date.now }, asker, input, { task, carried }));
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
