import { procedure } from "../protocol/route-meta.js";
import {
    BacklogAddedSchema,
    BacklogAddSchema,
    BacklogAnswerSchema,
    BacklogIdParamSchema,
    BacklogItemsQuerySchema,
    BacklogItemsSchema,
    BacklogPaceSetSchema,
    BacklogSchema,
    BacklogSettledSchema,
    BacklogSettleSchema,
    BacklogsListSchema,
    BacklogSummarySchema,
} from "../schemas/backlogs.js";
import { OkSchema } from "../schemas/shared.js";

// Backlogs (schemas/backlogs.ts): long lists worked through a batch at a time. An agent reads one, adds to it and records
// what came of an item with its own token; making one or setting its pace starts work that goes on after its turn, so that
// is a press it makes for a person (`manage`). Answering what an agent asked is a person's alone.
const agentRoute = procedure.meta({ control: "never", agent: true });
const lastingRoute = procedure.meta({ control: "never", agent: "lasting", panel: false, extension: false });

export const backlogsContract = {
    list: agentRoute
        .route({
            method: "GET",
            path: "/backlogs",
            summary: "The lists worked through in batches",
            description: "Every backlog with its pace, what is being worked on now, how many items stand where and when the next batch starts.",
        })
        .output(BacklogsListSchema),
    get: agentRoute
        .route({ method: "GET", path: "/backlogs/{id}", summary: "One backlog as it was written", description: "Its brief, its batch size and its order." })
        .input(BacklogIdParamSchema)
        .output(BacklogSchema),
    items: agentRoute
        .route({
            method: "GET",
            path: "/backlogs/{id}/items",
            summary: "What is on a backlog",
            description: "Its items in the order they are taken, or those in one state, with what came of each.",
        })
        .input(BacklogItemsQuerySchema)
        .output(BacklogItemsSchema),
    save: lastingRoute
        .route({
            method: "POST",
            path: "/backlogs",
            summary: "Make or change a backlog",
            description: "Says what the list is, what an agent does with each item and how many a batch takes. A new one starts switched off; its items and its pace are set by routes of their own.",
        })
        .input(BacklogSchema)
        .output(BacklogSummarySchema),
    pace: lastingRoute
        .route({
            method: "POST",
            path: "/backlogs/{id}/pace",
            summary: "Set how fast a backlog is worked through",
            description: "Off, one batch a day, or batch after batch until a number, a time or a month is reached. Switched off, the batch being worked on is finished first.",
        })
        .input(BacklogPaceSetSchema)
        .output(BacklogSummarySchema),
    add: agentRoute
        .route({
            method: "POST",
            path: "/backlogs/{id}/items",
            summary: "Add items to a backlog",
            description: "Each once: one whose id is on the list already is passed over, whatever came of it.",
        })
        .input(BacklogAddSchema)
        .output(BacklogAddedSchema),
    settle: agentRoute
        .route({
            method: "POST",
            path: "/backlogs/{id}/settle",
            summary: "Record what came of items",
            description: "Done, nothing to do, or a question only a person can answer, with a line on why. Anything can be settled, whether or not it is in a batch now.",
        })
        .input(BacklogSettleSchema)
        .output(BacklogSettledSchema),
    answer: procedure
        .meta({ control: "never", panel: false, extension: false })
        .route({
            method: "POST",
            path: "/backlogs/{id}/answer",
            summary: "Answer what a backlog asks",
            description: "Yes puts the items first in the next batch, marked as approved. No settles them as nothing to do.",
        })
        .input(BacklogAnswerSchema)
        .output(BacklogSettledSchema),
    // For good, so a person answers each time.
    remove: lastingRoute
        .meta({ agent: "card" })
        .route({ method: "DELETE", path: "/backlogs/{id}", summary: "Remove a backlog", description: "Its items and what came of them go with it. The chat its batches ran in stays." })
        .input(BacklogIdParamSchema)
        .output(OkSchema),
};
