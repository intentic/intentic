import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { failureFingerprint, repeatsUntilRepaired, turnedAwayCode } from "@intentic/sandbox-contract/policy/failure-codes";
import { opt } from "../../opt.js";
import type { Ending, FailedEnding, PersistedAgent, PriorEnding } from "../registry/agents-store.js";
import type { ConversationEffect, ConversationEvent, Decision } from "./conversation-decide.js";
import { type QueueHold, returned, waitingOf } from "./conversation-queue.js";
import type { ConversationState } from "./conversation-state.js";
import { BROADCAST, withQueue, withResume } from "./decide/decision-parts.js";
import { openingLeft, withoutReturned } from "./decide/outgoing-decide.js";

// What a failed turn's ending records on its conversation, read off the turn's error frame (conversation-decide.ts).

// Long enough for a provider's own explanation; short enough that a stack trace or error page can't ride into the
// roster. One bounded line, no newlines; empty collapses to `undefined`.
const MAX_FAILURE_LENGTH = 400;
export const sanitizeFailure = (message: string): string | undefined => {
    const clean = message.replaceAll(/\s+/gu, " ").trim().slice(0, MAX_FAILURE_LENGTH);
    return clean === "" ? undefined : clean;
};

// The frame's own verdict decides, not the code, except a rate limit: its reopening can be hours away, so it is
// recorded as a failure rather than hidden as work in progress.
export const comingBackNow = (event: Extract<AgentEvent, { kind: "error" }>): boolean => event.autoResume === "scheduled" && event.code !== "rate_limit";

// A spent allowance is its own kind: the only failure with a reopening and a held turn to carry.
export const failureOf = (event: Extract<AgentEvent, { kind: "error" }>): FailedEnding => {
    const failure = sanitizeFailure(event.message);
    if (event.code !== "rate_limit") {
        return { kind: "failed", ...opt("failure", failure), ...opt("code", event.code), ...opt("own", event.own === true ? (true as const) : undefined) };
    }
    return {
        kind: "limited",
        ...opt("failure", failure),
        ...opt("resetsAt", event.resetsAt),
        // Whether it goes again by itself is never filed: the card derives it from the hold (conversation-next.ts).
        held: event.held !== undefined,
    };
};

/* WHETHER A FRAME IS THE PROVIDER ANSWERING THE TURN, which dates the card (AgentSummary.answeredAt) and decides whether a
   failure counts as the same wall hit again (repeatedFailure below). Not a failure (a spent allowance, an outage), not a
   person's reply to a card, and not what the sandbox and the runtime say about a turn whether or not the model ever
   replies. Until 2026-12-04 only the first two were named, and every turn streams its checkpoint, its preamble
   and `done`, so every turn read as answered: no failure was ever counted as a repeat, and the chat never took back a
   Continue that could only fail the same way (none of 2,073 failures in PostHog's thirty days counted more than once). */

const UNANSWERED: ReadonlySet<AgentEvent["kind"]> = new Set([
    "error",
    "resolved",
    "done",
    // The runtime starting up, before it asks anything: its session, its handshake, its modes and commands.
    "session",
    "init",
    "mode",
    "commands",
    "fast_mode",
    // The sandbox's own word around the turn.
    "worktree",
    "checkpoint",
    "preamble",
    "context_trim",
    "handoff",
    "fresh_start",
    "switched",
    "workspace_repaired",
    "landed",
    "steer",
    "agent_status",
    // The provider retrying or refusing, and the account's standing: no answer yet.
    "provider_retry",
    "rate_limit_info",
    "allowance_usage",
    "account_usage",
]);

// A stray frame with no turn live answered nothing either.
export const answers = (state: ConversationState, frame: AgentEvent): boolean => state.phase.kind === "running" && !UNANSWERED.has(frame.kind);

// A failure the provider never answered, counted against the ending before it: the same failure again
// (failureFingerprint) adds one, anything else starts the count at one. A failure the provider answered counts nothing,
// since a retry may well get past it, and neither does a refusal at the door that has a card of its own (memory, a
// model, an account): only the one the contract marks as repeating until repaired (`workspace-broken`). The card reads
// the count (failureRepeats) to stop offering a press that would only fail the same way.
const ownCard = (code: string | undefined): boolean => turnedAwayCode(code) && !repeatsUntilRepaired(code);

export const repeatedFailure = (
    before: Ending,
    failure: FailedEnding,
    turn: { readonly ranTurn: boolean; readonly answeredAt: number | undefined },
): FailedEnding => {
    if (failure.kind !== "failed" || !turn.ranTurn || turn.answeredAt !== undefined || ownCard(failure.code)) {
        return failure;
    }
    const again =
        before.kind === "failed" && before.repeats !== undefined && failureFingerprint(before.code, before.failure) === failureFingerprint(failure.code, failure.failure);
    return { ...failure, repeats: again ? (before.repeats ?? 0) + 1 : 1 };
};

/* A TURN TURNED AWAY AT THE DOOR WITH A PERSON'S WORDS HANDED BACK RAN NOTHING: refused before the model saw a word, it
   stands for the words it holds and nothing else. It keeps the ending its `begin` replaced (agents-store.ts `over`), and
   the card goes back to that ending once none of its words wait. On 2026-11-24 a person took back the one message a
   memory refusal held (pollen-djsk), and the card sat in Attention as Held, holding nothing, its work long landed.

   IT TOOK NO HELD TURN'S PLACE EITHER (2026-12-28). A turn supersedes what its conversation held as it is prepared, before
   the door has answered. Turned away, the hold it superseded was gone with only the refused words back in the queue: a
   message a spent allowance had refused unread stayed in the chat, the next one was refused for low memory, and the agent
   was only ever sent the next one. The hold is set aside with the words (ResumeRecords.setAside) and goes where they go. */

/**
 * What a turn's `begin` sets aside, for a refusal at the door to go back to: the conversation's ending, or the one an
 * earlier refusal at the door set aside, so refusals in a row all go back to where the conversation stood before the
 * first. A conversation with no entry yet stood on nothing, which reads as idle.
 */
export const endingSetAside = (ending: Ending | undefined): PriorEnding => {
    if (ending === undefined) {
        return { kind: "idle" };
    }
    if (ending.kind !== "failed") {
        return ending;
    }
    const { over, ...failed } = ending;
    return over ?? failed;
};

/**
 * The entry once its settled turn proves to have been turned away at the door, its words handed back: the refusal keeps
 * `over`, and the turn is not counted, since none ran (a conversation whose only message was turned away and taken back
 * still reads as never opened, turn-admission.ts unopened). Only the refusal itself takes it, and only once: an entry
 * any other ending stands on is left as it is.
 */
export const turnedAwayEntry = (entry: PersistedAgent, over: PriorEnding): PersistedAgent => {
    const { ending } = entry;
    if (ending.kind !== "failed" || ending.over !== undefined || !turnedAwayCode(ending.code)) {
        return entry;
    }
    return { ...entry, ending: { ...ending, over }, totals: { ...entry.totals, turns: Math.max(0, entry.totals.turns - 1) } };
};

/**
 * The entry once none of the words a refusal at the door held wait any more: back on the ending the refusal set aside. A
 * spent allowance's holds a turn again only where the hold itself comes back (`holds`); one cancelled or fired since does
 * not. An entry no such refusal stands on is left as it is.
 */
export const withdrawnEntry = (entry: PersistedAgent, holds: boolean): PersistedAgent => {
    const { ending } = entry;
    if (ending.kind !== "failed" || ending.over === undefined) {
        return entry;
    }
    const { over } = ending;
    return { ...entry, ending: over.kind === "limited" && !holds ? { ...over, held: false } : over };
};

// A begun turn or a rewind has the card; one starting or unwinding leaves it to the ending.
const held = ({ phase }: ConversationState): boolean => phase.kind === "running" || phase.kind === "rewinding";

// How the conversation's events move such a refusal: the words coming back mark it (turn-admission.ts handBack), and a
// change that leaves none of them waiting withdraws it.

/**
 * Words a refusal at the door or a call back handed back, at the queue's head and held. Only a turn that ran nothing hands words back,
 * so the settled turn was no turn at all: its refusal keeps the ending its `begin` set aside, it is not counted, and the
 * held turn it superseded is set aside with the words, unless the refusal left a held turn of its own. Once only, and
 * never under a turn begun since, whose `begin` set aside its own.
 */
export const onReturned = (
    state: ConversationState,
    items: Extract<ConversationEvent, { kind: "queue-returned" }>["items"],
    hold: QueueHold | undefined,
    entry: PersistedAgent | undefined,
): Decision<undefined> => {
    // Back in the queue, they are on their way nowhere: the write that holds them there is the one that says so.
    const returning = withQueue({ ...state, outgoing: withoutReturned(state.outgoing, items) }, returned(state.queue, items, hold), undefined);
    const back = { ...returning, effects: [...openingLeft(returning.state, entry), ...returning.effects] };
    const over = state.turn.endingBefore;
    if (over === undefined || held(state)) {
        return back;
    }
    const { held: holds, setAside } = state.resume;
    // The entry first, so the persist that writes the queue carries both.
    const effects = back.effects.length > 0 ? back.effects : [{ kind: "persist" } as const, ...BROADCAST];
    return {
        // What a message said into it was to be rewound to goes too: with no row of its own on the record, it would be
        // filed under one the next turn draws (sessions/turn-transcript.ts recordSteerAnchors).
        state: {
            ...withResume(back.state, { setAside: holds === undefined ? (state.turn.heldBefore ?? setAside) : setAside }),
            turn: { ...back.state.turn, endingBefore: undefined, heldBefore: undefined },
            steers: { ...back.state.steers, slots: [] },
        },
        effects: [{ kind: "entry-turned-away", over }, ...effects],
        reply: undefined,
    };
};

/**
 * Whatever the event, once it leaves none of the words a refusal at the door held waiting, with no turn running and no
 * held turn to speak for, the card goes back to the ending the refusal set aside: taken back, or booked for later, where
 * the booking speaks for itself. The held turn set aside with them is held again, for its press or its own booking. Read
 * off the two states, as the kept hold is (conversation-decide.ts keepLimitHold), so no way of emptying the queue can
 * forget it.
 */
export const withdrawRefusal = <R>(before: ConversationState, decision: Decision<R>, entry: PersistedAgent | undefined): Decision<R> => {
    const { state, effects } = decision;
    if (
        entry?.ending.kind !== "failed" ||
        entry.ending.over === undefined ||
        held(state) ||
        state.resume.held !== undefined ||
        waitingOf(before.queue).length === 0 ||
        waitingOf(state.queue).length > 0
    ) {
        return decision;
    }
    // Ahead of the event's own effects, so the persist and the broadcast it already makes carry the entry too.
    const owed = (kind: "persist" | "broadcast"): readonly ConversationEffect[] => (effects.some((effect) => effect.kind === kind) ? [] : [{ kind }]);
    const { setAside } = state.resume;
    return {
        ...decision,
        state: setAside === undefined ? state : withResume(state, { held: setAside, setAside: undefined }),
        effects: [{ kind: "refusal-withdrawn", holds: setAside !== undefined }, ...effects, ...owed("persist"), ...owed("broadcast")],
    };
};
