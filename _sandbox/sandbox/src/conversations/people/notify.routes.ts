import type { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import { type Implementer, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import type { agentLookups } from "../agent-lookups.js";

type AgentsImplementer = Implementer<typeof agentsContract, OrpcContext, OrpcContext>;
type Lookups = Pick<ReturnType<typeof agentLookups>, "entryFor" | "framed">;

// How much of a conversation reaches the caller (sandbox-contract schemas/agent-people.ts): their own answer,
// never anyone else's. Legal in every state, mid-turn and archived alike, like a reaction: it touches none of the work.
// Refused for a conversation the caller may not read, whose news would never reach them anyway (push/push.ts).
export const notifyRoutes = (i: AgentsImplementer, services: Pick<Services, "agents">, { entryFor, framed }: Lookups) => ({
    notify: i.notify.handler(async ({ input, context }) => {
        entryFor(input.id, context);
        if (context.identity === undefined) {
            throw new ORPCError("UNAUTHORIZED", { message: "no verified identity to choose for" });
        }
        return framed(context, await services.agents.setNotify(input.id, context.identity.email, input.level, Date.now()));
    }),
    tellWhenDone: i.tellWhenDone.handler(async ({ input, context }) => {
        entryFor(input.id, context);
        if (context.identity === undefined) {
            throw new ORPCError("UNAUTHORIZED", { message: "no verified identity to tell" });
        }
        return framed(context, await services.agents.setTellWhenDone(input.id, context.identity.email, input.on));
    }),
});
