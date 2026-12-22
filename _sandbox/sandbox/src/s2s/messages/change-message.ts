import { S2S_REACTIONS_MAX, type S2sDelivery, type S2sEdit, type S2sPayload, type S2sReact } from "@intentic/sandbox-contract/schemas/s2s";
import type { S2sAsker } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { OutboxEntry, S2sOutbox, Settled } from "./outbox.js";
import { deliveryOf } from "./send-message.js";
import type { StoredMessage, ThreadRecord, ThreadsStore } from "./threads-store.js";

// CHANGING A MESSAGE ALREADY SENT (2026-12-22): a person's reactions on one, either side's, and new words for one they
// sent. The thread here shows the change at once, with how it stands, and the outbox takes it to the contact like anything
// else, so one made while that sandbox sleeps still gets there. What goes is the whole of what now stands, dated, so of two
// about one message only the later matters: one still waiting is taken back when the next is filed, and a loop of presses
// never fills the outbox. A contact on a build from before changes refuses them, which is said on the message: the two
// sides then differ, and the person who made the change is the one to know.

export interface ChangeDeps {
    readonly threads: Pick<ThreadsStore, "changeMessage">;
    readonly outbox: Pick<S2sOutbox, "enqueue" | "amend" | "withdraw">;
    readonly now: () => number;
}

export interface ChangeRefusal {
    readonly error: string;
    readonly status: 400 | 403 | 409;
}

// The message a change is for, where it stands and whom it goes to.
export interface Changed {
    readonly row: ContactRow | undefined;
    readonly thread: ThreadRecord;
    readonly message: StoredMessage;
}

type ChangePayload = Extract<S2sPayload, { readonly kind: "message.edit" | "message.reactions" }>;
type Changer = Extract<S2sAsker, { readonly kind: "person" }>;

const QUEUED: S2sDelivery = { state: "queued", attempts: 0 };

const refuse = (status: ChangeRefusal["status"], error: string): ChangeRefusal => ({ status, error });

// Why nothing about this message can be told to its contact now, whoever asks.
const unreachable = ({ row, message }: Changed): ChangeRefusal | undefined => {
    if (row?.state !== "accepted") {
        return refuse(409, row === undefined ? "its sandbox is no longer a contact here" : `${row.address} takes no messages from here now`);
    }
    if (message.kind !== "message") {
        return refuse(409, `a ${message.kind} is not a message: it takes no reaction and no new words`);
    }
    return message.delivery?.state === "undelivered" ? refuse(409, "it was not delivered, so there is nothing over there to change: send it again") : undefined;
};

// A message's own change, delivered: both sides read `delivery` off the state the entry carried, never off a newer one.
const withDelivery = (held: StoredMessage, payload: ChangePayload, delivery: S2sDelivery): StoredMessage => {
    if (payload.kind === "message.edit") {
        return held.edited?.at === payload.at ? { ...held, edited: { ...held.edited, delivery } } : held;
    }
    const ours = held.reactions?.ours;
    return ours?.at === payload.at ? { ...held, reactions: { ...held.reactions, ours: { ...ours, delivery } } } : held;
};

// Files a change in the outbox in place of any older one about the same message still waiting there.
const tell = async (deps: ChangeDeps, row: ContactRow, thread: ThreadRecord, payload: ChangePayload): Promise<void> => {
    await deps.outbox.withdraw(row.id, (waiting) => waiting.kind === payload.kind && waiting.of === payload.of);
    const queued = await deps.outbox.enqueue({ contact: row, payload, thread: thread.wire });
    if ("refused" in queued) {
        await deps.threads.changeMessage(thread.id, payload.of, (held) => withDelivery(held, payload, { state: "undelivered", attempts: 0, reason: queued.refused }));
    }
};

// Later than whatever stands, even when two presses fall in one millisecond or the clock stepped back between them.
const after = (deps: ChangeDeps, last: number | undefined): number => Math.max(deps.now(), (last ?? 0) + 1);

/** Leaves the reaction on the message, or takes it back; answers why not when it cannot be told to the contact. */
export const reactToMessage = async (deps: ChangeDeps, changed: Changed, { emoji, on }: S2sReact): Promise<ChangeRefusal | undefined> => {
    const { row, thread, message } = changed;
    const refused = unreachable(changed);
    if (refused !== undefined || row === undefined) {
        return refused;
    }
    // Worked out from what the thread holds as it is written, so two windows pressing at once both count.
    const set: { payload?: ChangePayload; full?: boolean } = {};
    await deps.threads.changeMessage(thread.id, message.id, (held) => {
        const ours = held.reactions?.ours;
        const worn = ours?.emojis ?? [];
        if (worn.includes(emoji) === on) {
            return held;
        }
        if (on && worn.length >= S2S_REACTIONS_MAX) {
            set.full = true;
            return held;
        }
        const emojis = on ? [...worn, emoji] : worn.filter((each) => each !== emoji);
        const at = after(deps, ours?.at);
        set.payload = { kind: "message.reactions", of: message.id, emojis, at };
        return { ...held, reactions: { ...held.reactions, ours: { emojis, at, delivery: QUEUED } } };
    });
    if (set.payload !== undefined) {
        await tell(deps, row, thread, set.payload);
    }
    return set.full === true ? refuse(409, `a message takes at most ${S2S_REACTIONS_MAX} reactions from one side`) : undefined;
};

/** Whether the message is this person's own to reword: one they sent from the editor. */
const isTheirs = (asker: Changer, message: StoredMessage): boolean =>
    message.direction === "out" && message.by?.kind === "person" && message.by.email.toLowerCase() === asker.email;

/**
 * Gives a message the person sent new words. One that has not left yet simply goes with them; one the contact has, or may
 * have (an attempt went out and nothing was heard back), is told of them and marks the message edited.
 */
export const editMessage = async (deps: ChangeDeps, asker: Changer, changed: Changed, { text }: S2sEdit): Promise<ChangeRefusal | undefined> => {
    const { row, thread, message } = changed;
    if (!isTheirs(asker, message)) {
        return refuse(403, "only the person who sent a message changes its words");
    }
    const refused = unreachable(changed);
    if (refused !== undefined || row === undefined) {
        return refused;
    }
    if (text.trim() === "") {
        return refuse(400, "a message is edited to other words, not to none");
    }
    // The same words again only repeat a change that did not get there.
    if (text === message.text && message.edited?.delivery?.state !== "undelivered") {
        return undefined;
    }
    const waiting = await deps.outbox.amend(message.id, (payload) => (payload.kind === "message" ? { ...payload, text } : payload));
    if (waiting?.attempts === 0) {
        await deps.threads.changeMessage(thread.id, message.id, (held) => ({ ...held, text }));
        return undefined;
    }
    const at = after(deps, message.edited?.at);
    await deps.threads.changeMessage(thread.id, message.id, (held) => ({ ...held, text, edited: { at, delivery: QUEUED } }));
    await tell(deps, row, thread, { kind: "message.edit", of: message.id, text, at });
    return undefined;
};

/** What an attempt at a change came to, on the message it changed; anything else in the outbox is not this module's. */
export const changeSettled = async (threads: Pick<ThreadsStore, "ofMessage" | "changeMessage">, entry: OutboxEntry, settled: Settled): Promise<void> => {
    const { payload } = entry;
    const thread = payload.kind === "message.edit" || payload.kind === "message.reactions" ? await threads.ofMessage(payload.of) : undefined;
    if (thread !== undefined && (payload.kind === "message.edit" || payload.kind === "message.reactions")) {
        await threads.changeMessage(thread.id, payload.of, (held) => withDelivery(held, payload, deliveryOf(settled)));
    }
};
