import { procedure } from "../protocol/route-meta.js";
import {
    BlockAddSchema,
    BlockCheckedSchema,
    BlockCheckSchema,
    BlockIdParamSchema,
    BlockLiftedSchema,
    BlockLiftSchema,
    BlockSchema,
    BlocksListSchema,
    InputsListSchema,
    InputsQuerySchema,
} from "../schemas/blocks.js";

// Blocks (schemas/blocks.ts): what no agent is started on by itself. A person changes any of them; an agent, on the agent
// token, may add one on a sender this sandbox has seen, and lift one an agent made while its turn has read nothing from
// outside (the handler holds it to that). Never a panel's or an extension's to change: either is code an agent can write.
const readRoute = procedure.meta({ control: "never", agent: true });
const personRoute = procedure.meta({ floor: "maintainer", control: "never", panel: false, extension: false });
const writeRoute = personRoute.meta({ agent: true });

export const blocksContract = {
    list: readRoute
        .route({
            method: "GET",
            path: "/blocks",
            summary: "What no agent is started on",
            description: "The blocks that stand now: whose input the sandbox starts no agent on by itself, why, who made each, how much it stopped and when it ends.",
        })
        .output(BlocksListSchema),
    inputs: procedure
        .meta({ floor: "maintainer", control: "never", agent: true })
        .route({
            method: "GET",
            path: "/blocks/inputs",
            summary: "What arrived from outside, and as what",
            description:
                "The inputs of the last 30 days that started an agent or would have, newest first, each with the values it came in as and the block that stopped it. Narrowed to one conversation's or one block's.",
        })
        .input(InputsQuerySchema)
        .output(InputsListSchema),
    add: writeRoute
        .route({
            method: "POST",
            path: "/blocks",
            summary: "Start no agent on somebody's input",
            description:
                "Blocks every input that carries all of the named values. From an agent it takes only values this sandbox recorded on an input, never one that is only a place, and never somebody who works here; one on a single sender ends after 30 days and one many share after 24 hours.",
        })
        .input(BlockAddSchema)
        .output(BlockSchema),
    // A person's alone: an agent's own block ends by itself.
    keep: personRoute
        .route({
            method: "POST",
            path: "/blocks/{id}/keep",
            summary: "Keep a block until it is lifted",
            description: "Takes away the end a block was made with.",
        })
        .input(BlockIdParamSchema)
        .output(BlockSchema),
    lift: writeRoute
        .route({
            method: "POST",
            path: "/blocks/{id}/lift",
            summary: "Lift a block",
            description:
                "Agents start on that input again. With `handOver`, the newest messages it stopped are handed over as if they had just arrived. An agent lifts its own, and any other agent's while its turn has read nothing from outside; a person lifts any.",
        })
        .input(BlockLiftSchema)
        .output(BlockLiftedSchema),
    check: readRoute
        .route({
            method: "POST",
            path: "/blocks/check",
            summary: "Ask whether inputs are blocked",
            description: "For whatever reads its own input (a mailbox, a feed, a board): which of the asked inputs a block would stop, by what each came in as, so those are left out before an agent sees them.",
        })
        // It reads: a POST only because it can carry many values.
        .meta({ floor: "viewer" })
        .input(BlockCheckSchema)
        .output(BlockCheckedSchema),
};
