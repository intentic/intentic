import type { AgentStatus, WaitingPermission } from "@intentic/sandbox-contract/schemas/agents";
import type { ParkKind } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { opt } from "../../opt.js";
import type { LandStanding } from "../land/standing.js";
import type { EndingStatus } from "../registry/agents-store.js";
import { type ConversationState, landWaits, type StopEnding, wakeOf } from "./conversation-state.js";

// The live turn's word: a chosen ending outranks a park.
const liveStatus = (stopping: StopEnding | undefined, parked: readonly unknown[]): AgentStatus => {
    if (stopping !== undefined) {
        return stopping === "dismissed" ? "dismissing" : "stopping";
    }
    return parked.length > 0 ? "awaiting" : "running";
};

// What a conversation's record says beside its state. `coming`: the sandbox has a turn on its way to it that has no run yet
// (conversation-holdings.ts), which reads as a resume does, as one whose run has not begun it does, and outranks the
// ending it answers. `child`: another agent started it, and takes its work. `landsLater`: a turn still to come lands what
// its branch holds, with nobody pressing anything (land/lands-itself.ts).
export interface StatusFacts {
    readonly coming?: boolean;
    readonly child?: boolean;
    readonly landsLater?: boolean;
}

// Precedence: live turn, armed resume, shown land lease (a turn's own land stays `running`), a turn on its way, ending,
// land standing. Only `idle` yields to the standing, and its `ready` (finished work awaiting a person's land) is `idle`
// while a wake still to come is what finishes that work (conversation-state.ts landWaits) or a turn to come lands it.
export const conversationStatus = (
    state: ConversationState | undefined,
    entryStatus: EndingStatus,
    standing: LandStanding,
    { coming = false, child = false, landsLater = false }: StatusFacts = {},
): AgentStatus => {
    if (state?.phase.kind === "running") {
        // Called back to go out again elsewhere (agent.rerouteTurn), it never stopped as far as anyone looking is concerned.
        return coming && state.phase.stopping === "unsent" ? "resuming" : liveStatus(state.phase.stopping, state.phase.parked);
    }
    if (state?.turn.resuming === true) {
        return "resuming";
    }
    if (state?.turn.landing === true) {
        return "landing";
    }
    if (coming || state?.phase.kind === "starting") {
        return "resuming";
    }
    if (entryStatus !== "idle") {
        return entryStatus;
    }
    return standing === "ready" && (landsLater || (state !== undefined && landWaits(wakeOf(state), child))) ? "idle" : standing;
};

// What the card's attention lanes read: the kinds of every card parked right now, none outside a live turn.
export const parkedKinds = (state: ConversationState | undefined): readonly ParkKind[] =>
    state?.phase.kind === "running" ? state.phase.parked.map((card) => card.kind) : [];

// Whether it waits on a need its live turn draws no card for: a gate's ask shown there is that card's own lane.
export const needsUndrawn = (state: ConversationState | undefined): boolean =>
    state?.needs.some((need) => state.phase.kind !== "running" || !state.phase.parked.some((card) => card.requestId === need.id)) === true;

// The oldest permission parked right now, as a card can answer it (AgentSummary.permissionAsk); none outside a live
// turn, and none a stop is already unwinding, whose cards no answer reaches.
export const permissionAskOf = (state: ConversationState | undefined): WaitingPermission | undefined => {
    if (state?.phase.kind !== "running" || state.phase.stopping !== undefined) {
        return undefined;
    }
    const card = state.phase.parked.find((parked) => parked.kind === "permission");
    return card === undefined ? undefined : { requestId: card.requestId, ask: card.ask ?? "", ...opt("program", card.program) };
};
