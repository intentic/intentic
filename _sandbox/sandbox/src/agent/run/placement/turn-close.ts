import type { Logger } from "pino";
import { type Wake, wakeOf } from "../../../conversations/actor/conversation-state.js";
import type { GateNeeds } from "../../../guard/queue/queued-asks.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { ListeningPort } from "../../../ports/port-scan.js";
import type { SteeringQueue } from "../../checkpoints/agent-steering.js";
import { adoptBackgroundJobs } from "../../tools/jobs/background-adoption.js";
import { resolveTurnJobs } from "../../tools/jobs/job-fates.js";
import { haltOf } from "../../../conversations/actor/conversation-halt.js";
import { opt } from "../../../opt.js";

// Close in order: hush steering into the next-turn queue, judge leftover jobs once, then arm watches for awaited/unread exits.
// A turn a cancel stopped (conversations/actor/conversation-halt.ts) stops every job it left but those kept for the person, and arms
// nothing: an exit that woke it would undo the cancel.
// A stop withdraws the asks its calls left up as cards; any other ending leaves them up, to wake the conversation with their
// answer (guard/queue/queued-asks.ts). Conversation state, not later guesses, decides what wakes it.
// Land only clean endings whose work no wake finishes, under the lease; regenerate derived files afterward in the destination tree.
// Settle placement then actor, publish PlacedTurnEnding once, and only then announce run.settled to independent listeners.

// How a turn ended, as its close decided it: an error, a stop, waiting on a wake it armed, or finished.
export type PlacedTurnEnding = "failed" | "stopped" | "awaiting-wake" | "finished";

// Steps 1 to 3, bound to one conversation's turn; placedTurn runs them once, before its land or in its finally.
export interface TurnCloser {
    readonly hush: () => void;
    // Answers what now runs the conversation again by itself. `failed`: the turn was cut off (an error frame or a throw)
    // rather than ended, so what it left running is nobody's choice to wait on.
    readonly armWakes: (ending?: { readonly failed: boolean }) => Promise<Wake>;
}

export interface TurnCloserDeps {
    readonly conversations: Pick<ConversationActors, "holdings" | "send" | "state">;
    readonly gateNeeds: Pick<GateNeeds, "letGo">;
    readonly scanPorts: () => Promise<readonly ListeningPort[]>;
    readonly logger: Logger;
}

// `signal` is the turn's own, which its stop aborts.
export const turnCloser = (deps: TurnCloserDeps, conversationId: string, steering: SteeringQueue | undefined, signal?: AbortSignal): TurnCloser => ({
    hush: () => steering?.close(),
    armWakes: async (ending = { failed: false }) => {
        const halted = haltOf(deps.conversations, conversationId)?.by;
        await resolveTurnJobs(deps, conversationId, { clean: !ending.failed, ...opt("halted", halted) });
        if (halted !== undefined || signal?.aborted === true) {
            await deps.gateNeeds.letGo(conversationId);
        }
        // A job that exited before its watch armed wakes the conversation at once: a wake already on its way.
        const handed = halted === undefined ? await adoptBackgroundJobs(deps.conversations, conversationId, deps.logger, { cut: ending.failed }) : 0;
        const state = deps.conversations.state(conversationId);
        return handed > 0 ? "own" : state === undefined ? "none" : wakeOf(state);
    },
});
