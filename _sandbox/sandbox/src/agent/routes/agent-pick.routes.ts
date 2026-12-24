import { agentContract } from "@intentic/sandbox-contract/contracts/agent.contract";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { pickServing } from "../providers/accounts/switch-account.js";
import { drivenBy } from "./agent.routes.js";

// `POST /agent/pick`: everything a person picks for a conversation's next turn in one command, taken whatever the
// conversation is doing (switch-account.ts pickServing). Beside agent.routes.ts rather than in it: router.ts merges them
// into the `agent` group.

export const createAgentPickRoutes = (services: Parameters<typeof pickServing>[0] & Pick<Services, "auth">) => {
    const i = implement(agentContract).$context<OrpcContext>();
    return {
        // Answered with the pick as the conversation now holds it, or why it names nothing that can serve.
        pick: i.pick.handler(async ({ input, context }) => {
            drivenBy(services, context, input.conversationId);
            const outcome = await pickServing(services, input);
            if (outcome.kind === "unknown") {
                throw new ORPCError("NOT_FOUND", { message: "no conversation with that id" });
            }
            if (outcome.kind === "elsewhere") {
                const owner = providerLabel(outcome.owner);
                throw new ORPCError("BAD_REQUEST", { message: `That account is ${owner}'s, not ${providerLabel(outcome.runsOn)}'s: pick it with a ${owner} model.` });
            }
            return { picked: outcome.picked };
        }),
    };
};
