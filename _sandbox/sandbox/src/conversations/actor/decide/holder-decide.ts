import type { PersistedAgent } from "../../registry/agents-store.js";
import type { ClaimOutcome, ConversationEvent, Decision } from "../conversation-decide.js";
import { type ConversationPhase, type ConversationState, isDeleting } from "../conversation-state.js";
import { opt } from "../../../opt.js";
import { BROADCAST, unchanged } from "./decision-parts.js";
import { setOut } from "./outgoing-decide.js";

// Who holds a conversation, one at a time: a run from its claim until it has unwound, or a rewind. The turn a run
// carries begins, runs and settles in conversation-decide.ts.

// An archived conversation refuses every turn. A person reopens it at the door that carries their words
// (`agents.clearArchived` before the turn starts), so the engine never has to know who is speaking.
export const refusesArchived = (entry: PersistedAgent | undefined): boolean => entry?.archivedAt !== undefined;

// Both holders of the mutex are read together, and the claim is this one synchronous step. The words the run is to
// deliver leave the queue in it, and stay on disk (outgoing-decide.ts).
export const onClaim = (state: ConversationState, claim: Extract<ConversationEvent, { kind: "claim" }>, entry: PersistedAgent | undefined): Decision<ClaimOutcome> => {
    // One being deleted is as closed as an archived one, and no wait would open it.
    if (refusesArchived(entry) || isDeleting(state)) {
        return unchanged(state, "archived");
    }
    return state.phase.kind === "idle" ? setOut({ ...state, phase: { kind: "starting", run: claim.run } }, claim) : unchanged(state, "busy");
};

// A run that ends with no turn begun gives the card its own ending back, since a window may have drawn it as coming. One
// that ends under a turn still running leaves that turn to its settle, which then has no run to wait for.
export const onRunEnded = (state: ConversationState, run: string): Decision<undefined> => {
    const { phase } = state;
    if (phase.kind === "idle" || phase.kind === "rewinding" || phase.run !== run) {
        return unchanged(state, undefined);
    }
    if (phase.kind === "running") {
        const { run: _ended, ...running } = phase;
        return unchanged({ ...state, phase: running }, undefined);
    }
    return { state: { ...state, phase: { kind: "idle" } }, effects: phase.kind === "starting" ? BROADCAST : [], reply: undefined };
};

// What a settle leaves the conversation in: a turn's run still has to unwind, and a settle with no turn under it changes
// nothing of who holds it (a rewind, a run still starting).
export const settledPhase = (phase: ConversationPhase): ConversationPhase => {
    if (phase.kind !== "running") {
        return phase;
    }
    return phase.run === undefined ? { kind: "idle" } : { kind: "closing", run: phase.run };
};

// A rewind shares the turn mutex: refused under a live turn or another rewind, and holding off every `begin` until
// released. One holder at a time is what lets the release free the conversation outright.
export const onRewindLeased = (state: ConversationState, deleting?: true): Decision<boolean> =>
    state.phase.kind === "idle" ? { state: { ...state, phase: { kind: "rewinding", ...opt("deleting", deleting) } }, effects: [], reply: true } : unchanged(state, false);

export const onRewindReleased = (state: ConversationState): Decision<undefined> =>
    unchanged(state.phase.kind === "rewinding" ? { ...state, phase: { kind: "idle" } } : state, undefined);
