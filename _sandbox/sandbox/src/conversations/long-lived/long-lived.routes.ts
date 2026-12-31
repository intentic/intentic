import { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { agentLookups } from "../agent-lookups.js";
import { homeIdOf, refuseOthersHome, refuseUnlessHome } from "../home/home-conversation.js";
import { isLongLived } from "./long-lived.js";

// HOW A PERSON EMPTIES THE MEMORY OF A LONG-LIVED CONVERSATION (session-rollover.ts says why one starts over at all).
//   Start fresh    its next message opens a fresh session: a summary, the latest messages, its subagents. The chat
//                  keeps every row.
//   New topic      the same with nothing of what was said but the person's standing preferences. The chat keeps every
//                  row, and no later session is told of the ones above the topic (sessions/topic.ts).
//   Delete messages  every row goes, and the saved points to go back to with them; its next message opens a fresh
//                  session that knows only the work it has in hand. Nothing it landed or committed moves, and neither
//                  do its subagents.
// All under the rewind lease, which a live turn or a rewind holds: a record cannot be cut under a turn writing to it. Who
// may: whoever may write to it, and on a home its person alone.

export type LongLivedDeps = Pick<Services, "auth" | "agents" | "conversations" | "transcripts" | "turnCheckpoints">;

const BUSY = "It is working right now: wait for it to finish, or stop it first.";
const NOT_LONG_LIVED = "Only a long-lived conversation starts over in place: open a new one instead.";

const leased = async <T>(deps: LongLivedDeps, id: string, work: () => Promise<T>): Promise<T> => {
    const done = await deps.conversations.withRewindLease(id, async () => ({ value: await work() }));
    if (done === undefined) {
        throw new ORPCError("CONFLICT", { message: BUSY });
    }
    return done.value;
};

/** Marks a conversation to open a fresh session on its next message, and lets its old session go; one that never ran opens fresh anyway. */
export const startOver = async (deps: LongLivedDeps, id: string, why: "asked" | "topic"): Promise<{ readonly ok: true }> => {
    if (deps.agents.entry(id) === undefined) {
        return { ok: true };
    }
    return leased(deps, id, async () => {
        await deps.agents.setFreshPending(id, why);
        await deps.conversations.send(id, { kind: "session-cleared" }).settled;
        return { ok: true } as const;
    });
};

/** Deletes a conversation's record and saved points, and starts it fresh; answers how many rows went. */
export const clearHistory = async (deps: LongLivedDeps, id: string): Promise<{ readonly dropped: number }> => {
    if (deps.agents.entry(id) === undefined) {
        return { dropped: 0 };
    }
    return leased(deps, id, async () => {
        // The record re-states the search index from what is left (sessions-slice.ts truncate), so nothing cleared is
        // still found by what it said.
        const dropped = await deps.transcripts.truncate({ id }, 0);
        await deps.turnCheckpoints.truncate(id, 0);
        await deps.agents.setFreshPending(id, "cleared");
        await deps.conversations.send(id, { kind: "session-cleared" }).settled;
        return { dropped };
    });
};

// Beside attention.routes.ts's `home`; router.ts merges them into the `agents` group.
export const createLongLivedRoutes = (services: Services) => {
    const i = implement(agentsContract).$context<OrpcContext>();
    const { entryFor } = agentLookups(services, refuseUnlessHome);
    const idOf = (id: string, context: OrpcContext): string => {
        const entry = entryFor(id, context, "drive");
        if (!isLongLived(entry.identity)) {
            throw new ORPCError("BAD_REQUEST", { message: NOT_LONG_LIVED });
        }
        refuseOthersHome(services, context, id);
        return id;
    };
    return {
        startFresh: i.startFresh.handler(({ input, context }) => startOver(services, idOf(input.id, context), "asked")),
        newTopic: i.newTopic.handler(({ input, context }) => startOver(services, idOf(input.id, context), "topic")),
        clearHistory: i.clearHistory.handler(({ input, context }) => clearHistory(services, idOf(input.id, context))),
        startFreshHome: i.startFreshHome.handler(({ context }) => startOver(services, homeIdOf(services, context), "asked")),
        clearHomeHistory: i.clearHomeHistory.handler(({ context }) => clearHistory(services, homeIdOf(services, context))),
    };
};
