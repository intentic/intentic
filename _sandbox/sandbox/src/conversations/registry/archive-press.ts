import type { ConversationActors } from "../actor/conversation-actors.js";
import type { ConversationState } from "../actor/conversation-state.js";
import { type AgentArchiveDeps, type AgentArchiveResult, archiveAgents } from "./archive.js";

// ARCHIVING A CARD THAT READS "STOPPING…" (2026-11-05). A stop is a request: the runtime is told and the turn ends when
// it answers, or when the grace runs out (agent/run/frames/stop-grace.ts) for one that never does (Devin's CLI ignores
// ACP's cancel), so the card sat at Stopping for up to fifteen seconds with no Archive anywhere, and the person who had
// just stopped it, to file it away, had to wait for the press to come back. An archive of a turn somebody already
// stopped is now accepted and waits the stop out here; the editor takes the card off the board on the press, so nothing
// is left on screen to wait for. Any other live turn is still refused by the route, since its checkout is being written
// to. The wait's bound is the route's (STOP_WAIT_MS), since the grace it is sized from is the agent layer's.

/** Whether the live turn is one a person already ended (a stop, a question waved away), still unwinding. */
const stopUnderway = (conversations: Pick<ConversationActors, "state">, id: string): boolean => {
    const phase = conversations.state(id)?.phase;
    return phase?.kind === "running" && phase.stopping !== undefined;
};

// A stop has wound down once the turn's run has too: until then it still holds the conversation.
const holds = (phase: ConversationState["phase"] | undefined): boolean => phase?.kind === "running" || phase?.kind === "closing";

/** Resolves once the conversation has no turn running or closing, or after `ms` whatever it is doing; never rejects. */
export const untilTurnEnds = async (conversations: Pick<ConversationActors, "state" | "observe">, id: string, ms: number): Promise<void> => {
    if (!holds(conversations.state(id)?.phase)) {
        return;
    }
    const ended = Promise.withResolvers<void>();
    const unobserve = conversations.observe((conversationId, _event, _before, after) => {
        if (conversationId === id && !holds(after.phase)) {
            ended.resolve();
        }
    });
    const timer = setTimeout(ended.resolve, ms);
    try {
        await ended.promise;
    } finally {
        clearTimeout(timer);
        unobserve();
    }
};

/** Whether an archive press may name this conversation now: settled, or with a stop already unwinding. */
export const archivableNow = (conversations: Pick<ConversationActors, "running" | "state">, id: string): boolean =>
    !conversations.running(id) || stopUnderway(conversations, id);

/**
 * Archives `ids` once every stop under way among them has finished, waiting at most `waitMs` (the route's STOP_WAIT_MS).
 * One still unwinding past that, or begun by the time its own retire comes, keeps its checkout and comes back in `failed`
 * with the reason (archive.ts archiveAgents), as a release that failed does.
 */
export const archiveOnPress = async (
    deps: AgentArchiveDeps & { readonly conversations: Pick<ConversationActors, "observe"> },
    ids: readonly string[],
    now: () => number,
    waitMs: number,
): Promise<AgentArchiveResult> => {
    await Promise.all(ids.map((id) => untilTurnEnds(deps.conversations, id, waitMs)));
    return await archiveAgents(deps, ids, now());
};
