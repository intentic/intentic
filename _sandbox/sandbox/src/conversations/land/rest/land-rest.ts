import type { Services } from "../../../composition.js";
import { haltOf } from "../../actor/conversation-halt.js";
import { awaitingWake, resting } from "../../actor/conversation-state.js";

// Whether a conversation at rest may have its work landed for it, with no turn of its own closing: asked by a land its
// wake held (wake-held-land.ts) and by work a parent took in while it rested (carry-on.ts).

export type LandRestDeps = Pick<Services, "agents" | "conversations">;

/**
 * Whether the land is not this moment's to run: a turn or a land is under way, or the conversation still waits on a wake,
 * whose turn's own close decides the land again.
 */
export const landsLater = ({ conversations }: Pick<LandRestDeps, "conversations">, conversationId: string): boolean => {
    const state = conversations.state(conversationId);
    return state === undefined || !resting(state) || state.turn.resuming || state.turn.landing || awaitingWake(state);
};

/**
 * Why a conversation at rest lands nothing of what its branch holds, or undefined when it may: a message waiting, whose
 * turn lands its own; a last turn that failed or was stopped, which never lands by itself; a cancel that stopped it,
 * whose disarming of its wakes is what brought this on (subagents/family/halt-quiet.ts), so its unfinished work stays on
 * its branch until somebody sends it on or merges it; or no work held on its branch any more (a person landed or
 * discarded it meanwhile).
 */
export const unlandable = (services: LandRestDeps, conversationId: string): string | undefined => {
    if (haltOf(services.conversations, conversationId) !== undefined) {
        return "a cancel stopped it, and its work stays on its branch";
    }
    if (services.conversations.queued(conversationId).items.length > 0) {
        return "a message waits for its next turn";
    }
    if (services.agents.entry(conversationId)?.ending.kind !== "idle") {
        return "its last turn did not end clean";
    }
    return services.agents.standingOf(conversationId) === "ready" ? undefined : "nothing is held on its branch";
};
