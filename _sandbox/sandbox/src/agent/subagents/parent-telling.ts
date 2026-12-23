import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";

export type ParentActors = Pick<ConversationActors, "holdings" | "send">;

// A spawned subagent's moves reach its parent the way an in-process one's do. The pump carries those to both the
// parent's transcript and its actor, which counts the child and redraws the parent's card; a service call has no pump,
// so it does both by hand, as a card raised outside the turn does (card-offers.ts). The actor hears `told`, where that
// differs from what the transcript gets.
export const toParent = (actors: ParentActors, conversationId: string, frame: AgentEvent | undefined, told: AgentEvent | undefined = frame): void => {
    if (frame === undefined) {
        return;
    }
    const run = turnRunOf(actors, conversationId);
    run?.push(frame);
    const heard = told === undefined ? undefined : cardHears(told, run !== undefined && !run.done);
    if (heard !== undefined) {
        void actors.send(conversationId, { kind: "frame", frame: heard });
    }
};

// What the parent's card is told. A birth is counted into the parent's live turn, which files the count as it settles,
// so only while that turn runs: the next one starts its count afresh, and a parent at rest (a CI repair opened for it)
// hears the birth as the change of standing it is. That redraws the card's running count whenever it comes, since a
// spawned subagent outlives the turn that started it. Progress within a standing (a tool, a token) moves nothing the
// card shows.
const cardHears = (told: AgentEvent, live: boolean): AgentEvent | undefined => {
    if (told.kind === "subagent") {
        return live ? told : { kind: "subagent_update", id: told.id, status: "running" };
    }
    return told.kind === "subagent_update" && told.status !== undefined ? told : undefined;
};
