import type { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import { type Implementer, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../../app-env.js";
import { listedTo, provenanceOf } from "../../../auth/fleet-scope.js";
import { areasOf } from "../../../auth/principal.js";
import type { Services } from "../../../composition.js";
import { publishRuntimeChange } from "../../../seams/runtime-feed.js";
import { speakerOf } from "../../../seams/turn-speaker.js";
import type { agentLookups } from "../../agent-lookups.js";
import { landByHandLeased } from "../land-by-hand.js";
import { liveConflicts } from "../review/review.js";
import { createQueuedFixes, QueuedFixFiring, type QueuedFixes } from "./queued-fixes.js";

// The routes of a conflict fix queued on its conversation's turn (land/settle/queued-fixes.ts): one queue per daemon,
// built with the agents routes and following the conversations for as long as the daemon runs.

type AgentsImplementer = Implementer<typeof agentsContract, OrpcContext, OrpcContext>;
type Lookups = Pick<ReturnType<typeof agentLookups>, "isolatedEntryOf">;

/** The daemon's one queue of fixes, asking through the turn door a person's own message takes. */
export const createAgentQueuedFixes = (services: Services): QueuedFixes =>
    createQueuedFixes({
        conversations: services.conversations,
        events: services.events,
        agents: services.agents,
        conflictsOf: (entry) => liveConflicts(services, entry),
        // The land that judges without writing, which retires a stored refusal (agentActions.ts `rejudged` did it from
        // the editor's own press).
        rejudge: async (entry) => {
            await landByHandLeased(services, entry, "measure", "outstanding");
        },
        turns: services.turns,
        changed: () => publishRuntimeChange("intents"),
        logger: services.logger,
    });

const refusedWhileAsking = <T>(run: () => T): T => {
    try {
        return run();
    } catch (error) {
        if (error instanceof QueuedFixFiring) {
            throw new ORPCError("CONFLICT", { message: error.message });
        }
        throw error;
    }
};

export const queuedFixRoutes = (i: AgentsImplementer, services: Pick<Services, "agents">, queued: QueuedFixes, { isolatedEntryOf }: Lookups) => ({
    // Driving the conversation, as the review's own press does: the person's words go into it.
    queueFix: i.queueFix.handler(({ input, context }) => {
        const entry = isolatedEntryOf(input.id, context, "drive");
        return refusedWhileAsking(() =>
            queued.queue({
                agent: entry.id,
                by: context.identity?.email,
                speaker: speakerOf(context.identity, context.principal),
                areas: areasOf(context.identity),
            }),
        );
    }),
    // A conversation the caller may not see keeps its fix to itself.
    queuedFixes: i.queuedFixes.handler(({ context }) => ({
        fixes: queued.list().filter((record) => {
            const entry = services.agents.entry(record.agent);
            return entry === undefined ? record.by === context.identity?.email : listedTo(context.identity, provenanceOf(entry));
        }),
    })),
    dropQueuedFix: i.dropQueuedFix.handler(({ input, context }) => {
        const entry = services.agents.entry(input.id);
        if (entry !== undefined && !listedTo(context.identity, provenanceOf(entry))) {
            throw new ORPCError("FORBIDDEN", { message: "not one of your conversations" });
        }
        refusedWhileAsking(() => queued.drop(input.id, input.fix));
        return { ok: true as const };
    }),
});
