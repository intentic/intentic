import type { Services } from "../../composition.js";
import { isIsolated, type PersistedAgent } from "../../conversations/registry/agents-store.js";
import { checkpointWorktree } from "./checkpoint-worktree.js";
import type { TurnCheckpoint } from "../../store/journals/turn-checkpoints.js";
import { captureBehind } from "../../sessions/steer-captures.js";

// A steered message's before-state checkpoint is reserved as an empty box the instant the turn accepts it; it fills in
// once the capture resolves. The boxes are the conversation's actor's (`steer-reserved`, `steers-taken`), in the order
// the turn accepted the messages, so a slow capture can't file one message's state under another's index.

// Captures the workspace as the steered message finds it, in whichever form (tree/worktree) this conversation's
// placement uses. Never throws: a capture fault costs the message its bookmark, not the steer itself.
const stateNow = async (
    services: Pick<Services, "agentWorktrees" | "history" | "logger">,
    conversationId: string,
    entry: PersistedAgent,
): Promise<TurnCheckpoint | undefined> => {
    try {
        if (isIsolated(entry)) {
            // Titled for what it is (mid-answer, not a turn boundary), so the log isn't a run of identical commit
            // titles.
            const anchored = await checkpointWorktree(services, conversationId, entry.placement.repos, "Agent: before this steered message");
            return anchored.length > 0 ? { kind: "worktree", repos: anchored } : undefined;
        }
        // Undefined `snapshot` means nothing changed since the last capture; the newest checkpoint is then this
        // moment's state.
        const id = (await services.history.snapshot("turn")) ?? (await services.history.list())[0]?.id;
        return id === undefined ? undefined : { kind: "tree", snapshot: id };
    } catch (error) {
        services.logger.warn({ err: error, conversationId }, "checkpoints: pinning a steered message failed");
        return undefined;
    }
};

const remoteStateNow = async (
    services: Pick<Services, "runnerHub" | "logger">,
    conversationId: string,
    runner: string,
): Promise<TurnCheckpoint | undefined> => {
    try {
        const client = services.runnerHub.client(runner);
        if (client === undefined) {
            return undefined;
        }
        return (await client.checkpoint({ conversationId })).checkpoint;
    } catch (error) {
        services.logger.warn({ err: error, conversationId, runner }, "checkpoints: pinning a steered message on the runner failed");
        return undefined;
    }
};

// Reserves its box synchronously, in the caller's own breath, so the Nth box pairs with the Nth steered row; the capture
// that fills it runs behind any still running (sessions/steer-captures.ts), and the returned promise is that capture. The box is always
// taken, even if it stays empty: skipping one would shift every later message's index. A remote capture is made on the
// runner, never read from a stale mirror.
export const checkpointSteeredMessage = (
    services: Pick<Services, "agents" | "conversations" | "agentWorktrees" | "history" | "runnerHub" | "logger">,
    conversationId: string,
): Promise<void> => {
    const slot = services.conversations.send(conversationId, { kind: "steer-reserved" }).reply;
    const entry = services.agents.entry(conversationId);
    if (slot === undefined || entry === undefined) {
        return Promise.resolve();
    }
    return captureBehind(conversationId, async () => {
        const runner = entry.placement.kind === "worktree" ? entry.placement.runner : undefined;
        const checkpoint = runner === undefined ? await stateNow(services, conversationId, entry) : await remoteStateNow(services, conversationId, runner);
        try {
            if (checkpoint !== undefined) {
                services.conversations.send(conversationId, { kind: "steer-captured", slot, checkpoint });
            }
        } catch (error) {
            services.logger.warn({ err: error, conversationId }, "checkpoints: filing a steered message's state failed");
        }
    });
};
