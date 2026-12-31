import { z } from "zod";
import { procedure } from "../protocol/route-meta.js";
import { AgentIdSchema } from "../schemas/agents.js";
import { OkSchema } from "../schemas/shared.js";

const agentsRoute = procedure.meta({ area: "agents" });

// How a person empties the memory of a session kept for good (schemas/agents.ts `longLived`), from what it carries over
// most to least. Each marks its next message to open a fresh session, and is refused for any other conversation, for a
// home that is not the caller's own, and mid-turn, as a rewind is.
export const agentsLongLivedContract = {
    startFresh: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/fresh",
            summary: "Start a long-lived conversation fresh",
            description:
                "Makes the next message to a long-lived conversation open a fresh session: a summary of the conversation where a model is set for hand-off summaries, its latest messages and the work it has in hand, instead of the whole conversation re-read on every call. Every message stays in the chat; only what the model reads starts over. It also starts fresh by itself as its context fills. Refused while it is working.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(AgentIdSchema)
        .output(OkSchema),
    newTopic: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/topic",
            summary: "Start a new topic in a long-lived conversation",
            description:
                "Makes the next message to a long-lived conversation open a fresh session that knows nothing of what was said before it but the standing preferences its person gave, where a model is set for hand-off summaries to read them, and the subagents it started and what they hold. Every message stays in the chat, and no later session is told of the ones above the new topic either. Refused while it is working.",
        })
        .meta({ floor: "collaborator", guest: true })
        .input(AgentIdSchema)
        .output(OkSchema),
    clearHistory: agentsRoute
        .route({
            method: "POST",
            path: "/agents/{id}/clear",
            summary: "Clear a long-lived conversation's history",
            description:
                "Deletes every message of a long-lived conversation and the saved points to go back to, and makes its next message open a fresh session that knows only the work it has in hand: its subagents and what they hold. Nothing it already landed or committed is touched, and neither are its subagents. Refused while it is working.",
        })
        .meta({ floor: "collaborator", guest: true, guided: false })
        .input(AgentIdSchema)
        .output(z.object({ dropped: z.number().describe("How many messages were deleted.") })),
};
