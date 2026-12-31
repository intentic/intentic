import type { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import { type Implementer, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../../app-env.js";
import type { Services } from "../../../composition.js";
import { callerSigner } from "../../../git/attribution/commit-attribution.js";
import { opt } from "../../../opt.js";
import type { agentLookups } from "../../agent-lookups.js";
import { undoableUpdates } from "./landed-updates.js";
import { undoLanded, UndoMovedError, type UndoPress } from "./undo.js";

// The routes of a conversation's Undo (undo.ts). Putting the work back is the land route's (agents.routes.ts), as the
// press for it is a land's.

type AgentsImplementer = Implementer<typeof agentsContract, OrpcContext, OrpcContext>;
type Lookups = Pick<ReturnType<typeof agentLookups>, "isolatedEntryOf">;

/** Who pressed, as the record names them and as the reversing commits are signed. */
export const undoPressOf = async (services: Services, context: OrpcContext): Promise<UndoPress> => ({
    by: { ...opt("email", context.identity?.email), ...opt("name", context.identity?.name) },
    signer: await callerSigner(services, context.identity),
});

export const undoRoutes = (i: AgentsImplementer, services: Services, notRunning: (id: string) => void, { isolatedEntryOf }: Lookups) => ({
    landedUpdates: i.landedUpdates.handler(async ({ input, context }) => {
        const updates = await undoableUpdates(services, isolatedEntryOf(input.id, context));
        return { updates: updates.map(({ shown }) => shown) };
    }),
    undo: i.undo.handler(async ({ input, context }) => {
        const entry = isolatedEntryOf(input.id, context);
        notRunning(entry.id);
        if (services.conversations.landing(entry.id)) {
            throw new ORPCError("CONFLICT", { message: "this agent is landing, wait for it to finish" });
        }
        try {
            return await undoLanded(services, entry.id, input.updates, await undoPressOf(services, context));
        } catch (error) {
            if (error instanceof UndoMovedError) {
                throw new ORPCError("CONFLICT", { message: error.message });
            }
            throw error;
        }
    }),
});
