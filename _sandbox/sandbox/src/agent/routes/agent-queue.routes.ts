import { agentContract } from "@intentic/sandbox-contract/contracts/agent.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { provenanceOf, refuseUnlessVisible } from "../../auth/fleet-scope.js";
import type { Services } from "../../composition.js";
import { refuseUnlessHome } from "../../conversations/home/home-conversation.js";
import { liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import { refuseUnlessTheirsToStop } from "../../conversations/home/home-role.js";
import { queueView } from "../../conversations/actor/conversation-queue.js";
import { opt } from "../../opt.js";

// The two moves of words already sent onto another pick: those still waiting (`/agent/queue/reroute`, conversation-queue.ts
// rerouted), letting nothing go, and those of a turn nothing of which has left yet (`/agent/reroute`). Beside agent.routes.ts rather than in it: router.ts merges them into the `agent`
// group.

export const createAgentQueueRoutes = (services: Pick<Services, "agents" | "conversations" | "auth" | "turns">) => {
    const i = implement(agentContract).$context<OrpcContext>();
    // A guest drives only its own conversations (auth/fleet-scope.ts), as every other queue change does.
    const drive = (context: OrpcContext, conversationId: string): void => {
        const entry = services.agents.entry(conversationId);
        if (entry !== undefined) {
            refuseUnlessVisible(context.identity, provenanceOf(entry));
        }
        refuseUnlessHome(services, context, conversationId);
    };
    return {
        // The words otherwise go by themselves on the pick they were sent under, whatever the composer says now. Held ones
        // stay held and booked ones keep their time; a pick that changes nothing for them writes nothing.
        queueReroute: i.queueReroute.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            if (services.conversations.queued(input.conversationId).items.length === 0) {
                throw new ORPCError("NOT_FOUND", { message: "Nothing waits in that conversation's queue to move: it has gone out, or was taken back." });
            }
            await services.conversations.send(input.conversationId, { kind: "queue-rerouted", routing: input.routing, ...opt("ids", input.ids) }).settled;
            return queueView(services.conversations.queued(input.conversationId));
        }),
        // It ends the run it moves, so it is refused to whoever a stop of that run is.
        rerouteTurn: i.rerouteTurn.handler(async ({ input, context }) => {
            drive(context, input.conversationId);
            refuseUnlessTheirsToStop(context, liveRunOf(services.conversations, input.conversationId)?.speaker);
            const run = await services.turns.reroute(input);
            if (run === undefined) {
                throw new ORPCError("CONFLICT", { message: "that turn has already left for its model provider: stop it, or move the conversation once it ends" });
            }
            return { run };
        }),
    };
};
