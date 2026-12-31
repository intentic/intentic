import { procedure } from "../protocol/route-meta.js";
import { AgentUndoResultSchema, AgentUndoSchema, LandedUpdatesSchema } from "../schemas/agent-undo.js";
import { AgentIdSchema } from "../schemas/agents.js";

const agentsRoute = procedure.meta({ area: "agents" });

// A conversation's landed work taken back out of the workspace with no turn of its own, spread into `agentsContract`
// under its own keys (`agents.landedUpdates`, `agents.undo`); a file of their own so the agents contract stays readable.
// The way back is `agents.land` with `span: cumulative`, the press a card already offers for landed work that is gone.
export const agentsUndoContract = {
    // Costs a `git log` per repo: ask only as somebody is about to undo.
    landedUpdates: agentsRoute
        .route({
            method: "GET",
            path: "/agents/{id}/undo",
            summary: "What of a conversation's landed work can be undone",
            description:
                "Everything it landed that is still in the workspace, one update at a time and newest first: work not committed yet, then each commit. An update already undone is not listed.",
        })
        .input(AgentIdSchema)
        .output(LandedUpdatesSchema),
    undo: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/undo",
            summary: "Take a conversation's landed work back out of the workspace",
            description:
                "Undoes its newest updates, as many as named: uncommitted work is taken out of the files, and each commit is reversed by a new one, so history keeps both. All of it or none: where later work builds on it, or your own uncommitted edits are in the way, the files are reported and nothing changes. The conversation's branch lets go of the work too, so its next turn starts without it. Merging again with `span: cumulative` puts it back. Refused while a turn is running or a merge is under way, and refused for a conversation working in the shared tree.",
        })
        // The same rung as the land it reverses.
        .meta({ agent: "managed", control: "land" })
        .input(AgentUndoSchema)
        .output(AgentUndoResultSchema),
};
