import { reopensAtOf } from "@intentic/sandbox-contract/models/plan-pools";
import type { ConversationQueue, QueuedMessage, QueuedReopen, QueuePause } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { sendBlockOf } from "../../providers/sendAvailability";
import type { PickUp } from "../endings/pickUp";
import { laterOfQueue, type SendLater } from "./sendLater";

// Which waiting message goes when, read off the daemon's queue. A sandbox from 2026-10 on books each message on its own
// (`until` or `after` on the message), and its queue-level `scheduled` with `until` or `after` is only the soonest of
// those, kept for windows older than that. A sandbox from before books the whole queue at once: no message carries a
// booking, and the queue-level one is every message's. Which of the two a queue came from is read off the queue itself,
// so a window never asks a sandbox to act on one message when it would act on all of them. Pure and value-typed.

type QueueRead = Pick<ConversationQueue, "items" | "paused" | "until" | "after">;

// The hold a press lets go: a Stop, or a refusal at the door.
type QueueHold = Exclude<QueuePause, "scheduled">;

const carriesBooking = (item: Pick<QueuedMessage, "until" | "after">): boolean => item.until !== undefined || item.after !== undefined;

/** Whether the sandbox books each message on its own: some message carries its own booking. */
export const perMessage = (queue: Pick<ConversationQueue, "items"> | undefined): boolean => (queue?.items ?? []).some(carriesBooking);

/**
 * When one waiting message goes by itself: its own booking, or, from a sandbox that books the whole queue, the queue's.
 * Undefined for a message that goes as soon as nothing holds it.
 */
export const bookingOfMessage = (queue: QueueRead | undefined, item: Pick<QueuedMessage, "until" | "after" | "afterTurn">): SendLater | undefined => {
    if (item.after !== undefined) {
        return item.afterTurn === true ? { kind: `after`, conversationId: item.after, turn: true } : { kind: `after`, conversationId: item.after };
    }
    if (item.until !== undefined) {
        return { kind: `at`, at: item.until };
    }
    return perMessage(queue) ? undefined : laterOfQueue(queue);
};

/** What a chat's next turn runs on, as far as a wait for an allowance goes: the account, and its verdict. */
export interface RunsOn {
    readonly provider: string;
    readonly account: string | undefined;
    readonly state: AccountState | undefined;
}

/**
 * Whether the allowance a booking waits out (`reopenOf`) is one its chat waits on no more: the next turn runs on another
 * account, one that reads open, or the account waited for shows room again. No reading of that one is no news.
 */
export const waitOver = (waited: QueuedReopen, on: RunsOn): boolean => {
    if (on.state !== undefined && (reopensAtOf(on.state) !== undefined || sendBlockOf(on.state) !== undefined)) {
        return false;
    }
    const same = waited.agent === on.provider && (waited.account === undefined || waited.account === on.account);
    return !same || on.state?.kind === `ready`;
};

/**
 * Why the messages with no booking of their own wait for a press: a Stop or a refusal. `scheduled` only from a sandbox
 * that books the whole queue, where it does hold every message; from one that books each message it is the soonest
 * booking, and holds nothing.
 */
export const holdOfQueue = (queue: QueueRead | undefined): QueuePause | undefined =>
    queue?.paused === `scheduled` && perMessage(queue) ? undefined : queue?.paused;

/** The waiting messages no booking holds back: what goes as soon as the conversation is free, or a press lets it. */
export const unbookedOf = (queue: QueueRead | undefined): readonly QueuedMessage[] =>
    (queue?.items ?? []).filter((item) => bookingOfMessage(queue, item) === undefined);

/** The waiting messages a Stop or a refusal holds: they go at a press, and until then nothing sends them. */
export const heldBy = (queue: QueueRead | undefined): readonly QueuedMessage[] => {
    const hold = holdOfQueue(queue);
    return hold === `stopped` || hold === `refused` ? unbookedOf(queue) : [];
};

/**
 * Consecutive booked messages that go together: one booking, the messages it holds, and their ids. A continuation (a
 * Continue booked for later, no words) is a group of its own, `continues`, since it never goes with words.
 */
export interface BookedGroup {
    readonly booking: SendLater;
    readonly messages: readonly QueuedMessage[];
    readonly ids: readonly string[];
    readonly continues: boolean;
}

const sameLater = (a: SendLater, b: SendLater): boolean =>
    a.kind === `at` ? b.kind === `at` && a.at === b.at : b.kind === `after` && a.conversationId === b.conversationId && a.turn === b.turn;

// The queue without one message, as this window shows it while that message is being taken back (TakeBack.takingBack):
// what is left is read again, so a booking that went with the message stops holding the rest. A queue an older sandbox
// booked whole keeps its booking on what remains; nothing left is nothing waiting.
export const withoutMessage = (queue: ConversationQueue | undefined, id: string | undefined): ConversationQueue | undefined => {
    if (queue === undefined || id === undefined || !queue.items.some((item) => item.id === id)) {
        return queue;
    }
    const items = queue.items.filter((item) => item.id !== id);
    if (items.length === 0) {
        return { items, revision: queue.revision };
    }
    if (!perMessage(queue)) {
        return { ...queue, items };
    }
    return queueFromMessages(items, queue.revision, queue.paused === `scheduled` ? undefined : queue.paused);
};

/** When a booking goes, to order it by: one that waits for another agent's work after every time, since nobody knows its moment. */
export const goesAt = (booking: SendLater): number => (booking.kind === `at` ? booking.at : Number.POSITIVE_INFINITY);

/** Earliest first, and what goes at the same moment in the order it was given. */
export const soonestFirst = <Entry extends { readonly at: number }>(entries: readonly Entry[]): Entry[] =>
    entries.toSorted((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1));

/**
 * The booked messages, gathered where neighbours in the queue share one booking (what one line and one Change act on), and
 * the groups in the order they go, whatever order they were booked in. A queue booked whole by an older sandbox is one group.
 */
export const bookedGroups = (queue: QueueRead | undefined): readonly BookedGroup[] => {
    const groups: { at: number; booking: SendLater; messages: QueuedMessage[]; continues: boolean }[] = [];
    let open: (typeof groups)[number] | undefined;
    for (const item of queue?.items ?? []) {
        const booking = bookingOfMessage(queue, item);
        if (booking === undefined) {
            open = undefined;
            continue;
        }
        const continues = item.continues === true;
        if (open !== undefined && !continues && !open.continues && sameLater(open.booking, booking)) {
            open.messages.push(item);
        } else {
            open = { at: goesAt(booking), booking, messages: [item], continues };
            groups.push(open);
        }
    }
    return soonestFirst(groups).map(({ booking, messages, continues }) => ({ booking, messages, ids: messages.map((message) => message.id), continues }));
};

/**
 * The Continue somebody booked for a turn a spent allowance holds: the one appointment that turn keeps, in place of the
 * reset (the daemon's personTimed, turn-resume.ts). The card over the box says it and re-times it, so it counts as
 * nothing else that waits. None while words of a person's own wait too: those are drawn with their times at the
 * transcript's foot, and this among them.
 */
export const appointmentOf = (pickUp: PickUp | undefined, groups: readonly BookedGroup[], waiting: readonly QueuedMessage[]): BookedGroup | undefined => {
    const [only] = groups;
    return pickUp?.reason === `limit` && pickUp.held !== undefined && groups.length === 1 && only?.continues === true && waiting.every((message) => message.voice !== `person`)
        ? only
        : undefined;
};

/**
 * A queue's own fields as the sandbox derives them from its messages (conversation-queue.ts, `next`): the hold while a
 * message it can hold is left, otherwise `scheduled` at the soonest booking (the earliest time, or the first agent waited
 * for), otherwise nothing. What a window writes when it mirrors a change before the sandbox's own queue comes back.
 */
export const queueFromMessages = (items: readonly QueuedMessage[], revision: number, hold: QueueHold | undefined): ConversationQueue => {
    if (hold !== undefined && items.some((item) => !carriesBooking(item))) {
        return { items: [...items], revision, paused: hold };
    }
    const instants = items.flatMap((item) => (item.until === undefined ? [] : [item.until]));
    if (instants.length > 0) {
        return { items: [...items], revision, paused: `scheduled`, until: Math.min(...instants) };
    }
    const after = items.find((item) => item.after !== undefined)?.after;
    return after === undefined ? { items: [...items], revision } : { items: [...items], revision, paused: `scheduled`, after };
};
