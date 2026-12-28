import { procedure } from "../protocol/route-meta.js";
import { AgentIdSchema } from "../schemas/agents.js";
import { QueuedFixDropSchema, QueuedFixesSchema, QueuedFixSchema } from "../schemas/queued-fix.js";
import { OkSchema } from "../schemas/shared.js";

// A land conflict's fix pressed while the conversation's turn runs (schemas/queued-fix.ts), spread into
// `agentsContract` under its own keys (`agents.queueFix`, `agents.queuedFixes`, `agents.dropQueuedFix`); a file of their
// own so the agents contract stays readable.
export const agentsQueuedFixContract = {
    queueFix: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/queued-fix",
            summary: "Ask it to resolve its conflict once its turn ends",
            description:
                "Hands the conversation's refused merge back to it to resolve the moment its running turn ends, whether or not anybody is still looking; at once when no turn runs. Checked again before it asks: nothing is sent when the clash has since gone, or when only your own uncommitted edits block it. One per conversation: pressing again replaces it. Read `queuedFixes` for how it went.",
        })
        .input(AgentIdSchema)
        .output(QueuedFixSchema),
    queuedFixes: procedure
        .route({
            method: "GET",
            path: "/agents/queued-fixes",
            summary: "Conflict fixes waiting on a turn",
            description:
                "Every conflict fix waiting for its conversation's turn to end, every one asked whose turn still runs, and how the recent ones ended without asking. An ending stays until it is put away or replaced, so a window opened later still hears it.",
        })
        .output(QueuedFixesSchema),
    dropQueuedFix: procedure
        .meta({ agent: "managed" })
        .route({
            method: "POST",
            path: "/agents/{id}/queued-fix/drop",
            summary: "Take back a queued conflict fix",
            description:
                "Takes back a fix still waiting for the turn to end, or puts away the account of one that ended without asking. Refused while it is asking, which is past taking back.",
        })
        .input(QueuedFixDropSchema)
        .output(OkSchema),
};
