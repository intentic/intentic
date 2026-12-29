import type { PersistedAgent } from "../../registry/agents-store.js";
import type { ClaimOutcome, ConversationEffect, ConversationEvent, Decision } from "../conversation-decide.js";
import { holdOf, type OutgoingItem, taken } from "../conversation-queue.js";
import { claimedRun, type ConversationState } from "../conversation-state.js";
import { queueStored, unchanged } from "./decision-parts.js";

/* WORDS ON THEIR WAY OUT STAY ON DISK. A message leaves the queue as the run that delivers it is claimed, so no window
   draws it as waiting, and its turn is stored only at its `begin`, once it was routed and let in, seconds later on a busy
   machine. Its sender is answered at the claim, and until 2026-12-29 nothing on disk held it in between: a daemon that
   died there lost a message whose sender had been told it went. It stays at the head of the queue as the entry stores it
   (conversation-queue.ts storedQueue), and goes from there in the one write that has its turn in its place, or once its
   run is over without one. A restart in between finds it waiting, and sends it as it sends whatever waited. */

// The outgoing words less the ones that are no longer: the very same list where none is, so a caller can tell.
const without = (outgoing: readonly OutgoingItem[], gone: (words: OutgoingItem) => boolean): readonly OutgoingItem[] =>
    outgoing.some(gone) ? outgoing.filter((words) => !gone(words)) : outgoing;

/** The outgoing words less a run's own, whose turn is stored or over. */
export const withoutRun = (outgoing: readonly OutgoingItem[], run: string | undefined): readonly OutgoingItem[] =>
    without(outgoing, (words) => words.run === run);

/** The outgoing words less the ones the queue has back. */
export const withoutReturned = (outgoing: readonly OutgoingItem[], items: readonly { readonly id: string }[]): readonly OutgoingItem[] =>
    without(outgoing, ({ item }) => items.some(({ id }) => id === item.id));

/**
 * What a conversation that has no entry leaves on disk once none of its words are on their way: nothing, unless others
 * wait there to go by themselves. Refused, the words that would have opened it are held in memory alone, as they were
 * before anything of them was written.
 */
export const openingLeft = ({ outgoing, queue }: ConversationState, entry: PersistedAgent | undefined): readonly ConversationEffect[] =>
    entry === undefined && outgoing.length === 0 && (queue.items.length === 0 || holdOf(queue) !== undefined) ? [{ kind: "opening-dropped" }] : [];

/** A claimed run's words out of the queue and onto their way; `state` is the claimed one. Told to nobody, as the claim is. */
export const setOut = (
    state: ConversationState,
    { run, words = [], opening }: Extract<ConversationEvent, { kind: "claim" }>,
): Decision<ClaimOutcome> => {
    if (words.length === 0) {
        return unchanged(state, "claimed");
    }
    const ids = words.map((item) => item.id);
    const queue = state.queue.items.some((item) => ids.includes(item.id)) ? taken(state.queue, ids) : state.queue;
    const next: ConversationState = { ...state, queue, outgoing: [...state.outgoing, ...words.map((item) => ({ run, item }))] };
    return {
        state: next,
        effects: [...(opening === undefined ? [] : [{ kind: "opening-kept", turn: opening } as const]), queueStored(next), { kind: "persist" }],
        reply: "claimed",
    };
};

/** A run over with no turn stored for its words and none of them coming back to the queue: they are on the record, or nobody's. */
export const onWordsOver = (state: ConversationState, run: string, entry: PersistedAgent | undefined): Decision<undefined> => {
    const outgoing = withoutRun(state.outgoing, run);
    if (outgoing === state.outgoing) {
        return unchanged(state, undefined);
    }
    const next = { ...state, outgoing };
    return { state: next, effects: [...openingLeft(next, entry), queueStored(next), { kind: "persist" }], reply: undefined };
};

/**
 * A stop on a run whose turn has not begun, which no journal row says yet: its words are held where they are on disk, so
 * a restart ahead of the end of its unwind leaves them for a press rather than sending what a person had just stopped.
 */
export const onStoppedSettingOut = (state: ConversationState): Decision<undefined> => {
    const run = claimedRun(state);
    if (run === undefined || !state.outgoing.some((words) => words.run === run && words.stopped !== true)) {
        return unchanged(state, undefined);
    }
    const next: ConversationState = { ...state, outgoing: state.outgoing.map((words) => (words.run === run ? { ...words, stopped: true } : words)) };
    return { state: next, effects: [queueStored(next), { kind: "persist" }], reply: undefined };
};
