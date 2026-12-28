import { handoffAvailable } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { RETRY_LADDER_TRIES } from "@intentic/sandbox-contract/schemas/turn-break";
import { opt } from "../../../opt.js";
import type { ConversationEvent, Decision } from "../conversation-decide.js";
import type { ConversationState, HeldRecord } from "../conversation-state.js";
import type { PersistedAgent } from "../../registry/agents-store.js";
import type { HeldReading } from "../limit-booking.js";
import { superseded } from "../conversation-queue.js";
import { BROADCAST, unchanged, withQueue, withResume } from "./decision-parts.js";

// How a conversation's holds move by their own events. A held turn once it is held: a person's pick of an account
// re-points it, the resume pass reads where it can go and fires it, a person picks how it continues, and a drop takes it
// away. The hold on an idle conversation's prompt cache (cache-keepwarm.ts): armed, refreshed, ended.

// Only an unfired limit hold is re-pointed: every other wall is not about which account pays. A pick undoes a booked
// move, since the person has just said where it goes. The reading taken for the old route says nothing of the new one:
// the pick's own reading of the picked account goes on with it (switch-account.ts), else the next pass reads it.
// The refusal's own instant stays on the hold as evidence; where the turn now goes waits on the picked account's wall.
export const onHeldRepointed = (state: ConversationState, event: Extract<ConversationEvent, { kind: "held-repointed" }>): Decision<boolean> => {
    const { held } = state.resume;
    if (held === undefined || held.fired || held.reason !== "limit") {
        return unchanged(state, false);
    }
    const { reading: _old, ...rest } = held;
    const repointed: HeldRecord = {
        ...rest,
        ...opt("reading", event.reading),
        onto: { account: event.account, carry: event.carry },
        move: undefined,
    };
    return unchanged(withResume(state, { held: repointed }), true);
};

// What the resume pass read about where an unfired limit hold can go (held-verdict.ts), onto the very hold it read: one
// re-pointed, replaced or fired since is judged again by the next pass. Told to every window only when the reading
// moved, since the card's `next` and its reset are derived from it; an unchanged one leaves the record as it was, so the
// pass's reads come to rest instead of waking it again.
export const onHeldRead = (state: ConversationState, event: Extract<ConversationEvent, { kind: "held-read" }>): Decision<boolean> => {
    const { held } = state.resume;
    if (held === undefined || held !== event.judged || held.fired || held.reason !== "limit") {
        return unchanged(state, false);
    }
    if (sameReading(held.reading, event.reading)) {
        return unchanged(state, true);
    }
    return { state: withResume(state, { held: { ...held, reading: event.reading } }), effects: BROADCAST, reply: true };
};

// An outage's hold as the resume pass now knows it: waiting for the internet connection, or for its provider once that is
// back. The wait for the connection counts from when the turn was first held; the provider's hour starts here, since
// nobody could ask it anything before.
export const onHeldOffline = (state: ConversationState, event: Extract<ConversationEvent, { kind: "held-offline" }>, now: number): Decision<boolean> => {
    const { held } = state.resume;
    if (held === undefined || held !== event.judged || held.fired || held.reason !== "outage") {
        return unchanged(state, false);
    }
    const { offline: _was, ...rest } = held;
    const next: HeldRecord = event.offline ? { ...rest, offline: true } : { ...rest, recordedAt: now };
    return { state: withResume(state, { held: next }), effects: BROADCAST, reply: true };
};

const READING_KEYS = ["at", "reopensAt", "openSince", "moveTo"] as const satisfies readonly (keyof HeldReading)[];

const sameReading = (was: HeldReading | undefined, is: HeldReading): boolean =>
    was !== undefined && READING_KEYS.every((key) => was[key] === is[key]);

// Only an unfired limit hold whose offer names that way on takes the pick; told to every window, whose card shows it.
export const onHandoffChosen = (state: ConversationState, event: Extract<ConversationEvent, { kind: "handoff-chosen" }>): Decision<boolean> => {
    const { held } = state.resume;
    if (held === undefined || held.fired || held.reason !== "limit" || held.handoff === undefined || !handoffAvailable(held.handoff, event.handoff)) {
        return unchanged(state, false);
    }
    return { state: withResume(state, { held: { ...held, handoff: { ...held.handoff, chosen: event.handoff } } }), effects: BROADCAST, reply: true };
};

// The one dispatch a hold gets, stamped before the fire so it holds even if starting conflicts. A ladder rung also
// spends one try, and a spent ladder fires no more whatever the pass asks.
// Only the record the dispatcher judged fires. A record is immutable and every change to a hold makes a new one (a new
// refusal replaces it, a pick re-points it, a hand-off choice or a fire stamps it), so identity is exactly "nothing
// changed since it was read". The resume pass snapshots every hold and awaits each re-run's start in turn: a hold
// replaced or re-pointed meanwhile was once stamped fired while the pass ran the copy it had read, so the superseded
// words went out, on the account the person had moved them off, and the new hold's own booking never fired
// (2026-10-10). Refused, the pass judges the hold as it now stands on its next round.
// Nor does one fire while a run or a rewind holds the conversation: its start would be refused as busy with the hold's
// one dispatch spent. A turn records its hold before its own run has unwound, and the pass that record wakes ran first
// (2026-12-20, fix-intentic-n93x2eb: refused 0.1 s before the run ended, and no pass sent it again). That run's end
// wakes the pass once more (resume-nudges.ts).
// Told to every window: the card's `next` and `press` read this hold, and the start the fire leads to can take several
// awaits to begin, or never begin at all.
export const onHeldFired = (state: ConversationState, ladder: boolean, judged: HeldRecord): Decision<boolean> => {
    const { held } = state.resume;
    if (held === undefined || held !== judged || held.fired || state.phase.kind !== "idle" || (ladder && held.tries >= RETRY_LADDER_TRIES)) {
        return unchanged(state, false);
    }
    return { state: withResume(state, { held: { ...held, fired: true }, ...(ladder ? { stopTries: held.tries + 1 } : {}) }), effects: BROADCAST, reply: true };
};

// A live hold keeps its start and its count when re-armed; an ended one starts over.
export const onKeepWarmArmed = (state: ConversationState, until: number, now: number): Decision<undefined> => {
    const live = state.keepWarm?.ended === undefined ? state.keepWarm : undefined;
    return {
        state: { ...state, keepWarm: { since: live?.since ?? now, until, refreshes: live?.refreshes ?? 0, ...opt("readTokens", live?.readTokens) } },
        effects: BROADCAST,
        reply: undefined,
    };
};

// A refresh or an ending that lands after a turn took the hold has nothing left to write to.
export const onKeepWarmRefreshed = (
    state: ConversationState,
    event: Extract<ConversationEvent, { kind: "keep-warm-refreshed" }>,
): Decision<undefined> => {
    const kept = state.keepWarm;
    if (kept === undefined || kept.ended !== undefined || state.phase.kind === "running") {
        return unchanged(state, undefined);
    }
    return {
        state: {
            ...state,
            turn: { ...state.turn, promptCache: { at: event.at, ttlMs: event.ttlMs } },
            keepWarm: { ...kept, refreshes: kept.refreshes + 1, readTokens: event.readTokens },
        },
        effects: BROADCAST,
        reply: undefined,
    };
};

export const onKeepWarmEnded = (
    state: ConversationState,
    event: Extract<ConversationEvent, { kind: "keep-warm-ended" }>,
    now: number,
): Decision<undefined> => {
    const kept = state.keepWarm;
    if (event.reason === undefined) {
        return kept === undefined ? unchanged(state, undefined) : { state: { ...state, keepWarm: undefined }, effects: BROADCAST, reply: undefined };
    }
    if (kept === undefined || kept.ended !== undefined) {
        return unchanged(state, undefined);
    }
    return {
        state: { ...state, keepWarm: { ...kept, ended: { at: now, reason: event.reason, ...opt("detail", event.detail) } } },
        effects: BROADCAST,
        reply: undefined,
    };
};

// A turn taking the place of what the conversation holds, the active hold or the one set aside with refused words. It is
// kept on the turn until the door has answered, since a turn turned away took nobody's place (turn-failure.ts
// onReturned). Said twice by one turn, the second finds nothing and leaves what the first kept.
export const onSuperseded = (state: ConversationState): Decision<HeldRecord | undefined> => {
    const { held, setAside } = state.resume;
    const replaced = held ?? setAside;
    const free = withResume(state, { held: undefined, setAside: undefined });
    return withQueue({ ...free, turn: { ...free.turn, heldBefore: replaced ?? state.turn.heldBefore } }, superseded(state.queue), replaced);
};

/* A booked re-run taken away: the resume pass done with it, or a cancel. Told to every window, since the card's `next`
   reads the hold. The card's word that the turn is coming back (`resuming`) goes with it while no turn runs: kept, it
   read "resuming" for good with nothing booked behind it. On 2026-11-30 (issue #62) a parent cancelled a child whose
   refused turn the stop ladder was about to retry: the cancel dropped the retry, the card read "resuming" for a day
   after, and every later cancel answered that there was nothing to cancel. A cancel's drop files that turn as stopped, as
   a cancel of a live turn is: its failure was never filed, being booked to come back (comingBackNow), so the entry still
   read as the turn before it. Every other drop has its re-run under way, which holds the card as a turn on its way
   (conversation-holdings.ts) until it begins, or has nothing left to carry it on. A cancel takes a hold set aside with
   refused words too, or taking those words back would hold the cancelled turn again. */
export const onDropped = (state: ConversationState, cancelled: boolean, entry: PersistedAgent | undefined): Decision<undefined> => {
    const withdrawn = state.turn.resuming && state.phase.kind !== "running";
    const { held, setAside } = state.resume;
    const kept = cancelled ? undefined : setAside;
    if (held === undefined && kept === setAside && !withdrawn) {
        return unchanged(state, undefined);
    }
    const dropped = withResume(state, { held: undefined, setAside: kept });
    const next = withdrawn ? { ...dropped, turn: { ...dropped.turn, resuming: false } } : dropped;
    const stopped = withdrawn && cancelled && entry !== undefined;
    return { state: next, effects: stopped ? [{ kind: "entry-stopped" }, { kind: "persist" }, ...BROADCAST] : BROADCAST, reply: undefined };
};
