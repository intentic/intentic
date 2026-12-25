import { useChat } from "../conversations/run/useChat";
import { agentById, fleet } from "../fleet/useAgents-fleet";
import type { Conversation } from "../conversations/session/conversation";

// WHERE A CONVERSATION RUNS, for the live views of one that runs on a runner (models/runners/runnerViews.ts): the runner
// a conversation is on, and a conversation through which a view of something no conversation owns (a runner's desktop,
// a window nobody opened) is asked for.

/** A conversation placed on this runner, never an archived one. */
export const conversationOnRunner = (
    runner: string,
    agents: readonly { readonly id: string; readonly runner?: string | undefined; readonly archivedAt?: number | undefined }[],
): string | undefined => agents.find((agent) => agent.runner === runner && agent.archivedAt === undefined)?.id;

/** The same, over the live roster. */
export const rosterConversationOn = (runner: string): string | undefined => conversationOnRunner(runner, fleet.value);

/**
 * The runner an open conversation runs on, or undefined for one that runs here or in another sandbox. Its own `runner` is
 * only its placement before its first turn; from then on the sandbox decides, so the roster's row answers alone: a chat
 * opened from the board never had a placement of its own, and one brought back here still holds the one it left.
 */
export const placedRunner = (conversation: Conversation): string | undefined => {
    if (conversation.box.value !== undefined) {
        return undefined;
    }
    const row = conversation.registered.value ? agentById(conversation.conversationId) : undefined;
    return row === undefined ? conversation.runner.value : row.runner;
};

/** The same by id, for a conversation that need not be open. */
export const runnerOf = (conversationId: string | undefined): string | undefined => {
    if (conversationId === undefined) {
        return undefined;
    }
    const open = useChat().conversations.value.find((candidate) => candidate.conversationId === conversationId);
    return open === undefined ? agentById(conversationId)?.runner : placedRunner(open);
};
