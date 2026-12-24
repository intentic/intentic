import { blocksContract } from "@intentic/sandbox-contract/contracts/blocks.contract";
import type { InputSeen } from "@intentic/sandbox-contract/schemas/blocks";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { noteAudit } from "../audit/audit-http.js";
import { provenTurnOrRefuse } from "../auth/scope/proven-turn.js";
import { dispatchListenerMessage, listenerOriginOf } from "../automations/listeners.js";
import type { Services } from "../composition.js";
import { channelAnswerSink } from "../extensions/listener/listener-outbox.js";
import { conversationLiveTaint } from "../guard/turn-taint.js";
import { opt } from "../opt.js";
import { type BlockCaller, BlockRefused } from "./block-callers.js";
import { blockWords } from "./blocks-service.js";
import type { InputRecord } from "./inputs-store.js";

// The blocks door. A person changes any block; an agent, on the agent token, is held to its own turn (blocks-service.ts):
// which conversation it is, by its proof, and whether it has read anything from outside.

const answered = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof BlockRefused) {
            throw new ORPCError(error.reason === "missing" ? "NOT_FOUND" : "FORBIDDEN", { message: error.message });
        }
        throw error;
    }
};

const AGENT_HEADER = "x-intentic-agent";

const callerOf = ({ identity, headers }: OrpcContext): BlockCaller => {
    if (identity !== undefined) {
        return { kind: "person", email: identity.email };
    }
    const conversationId = provenTurnOrRefuse(headers);
    if (conversationId !== undefined) {
        // A command that outlived its turn is one nobody can see the reading of: it is held to what a turn that read
        // something from outside may do.
        const taint = conversationLiveTaint(conversationId);
        return { kind: "agent", conversationId, outside: taint === undefined || taint.source !== undefined };
    }
    // The agent token with no turn behind it is no person, and no conversation whose inputs could be read.
    if (headers.has(AGENT_HEADER)) {
        throw new ORPCError("FORBIDDEN", { message: "Refused: run this from a conversation's own turn, which is what says whose input it may flag." });
    }
    // A daemon nobody signs in to, at its own keyboard.
    return { kind: "person" };
};

// The newest messages a lifted block stopped, handed over oldest first, as they first came.
const HANDED_OVER_MOST = 20;

const seenOf = ({ id, at, source, title, url, parameters, others, stoppedBy, conversations }: InputRecord): InputSeen => ({
    id,
    at,
    source,
    title,
    ...opt("url", url),
    parameters,
    ...opt("others", others),
    ...opt("stoppedBy", stoppedBy),
    ...opt("conversationId", conversations.at(-1)),
});

export const createBlocksRoutes = (services: Services) => {
    const i = implement(blocksContract).$context<OrpcContext>();
    const { blocks } = services;
    return {
        list: i.list.handler(async () => ({ blocks: await blocks.list() })),
        inputs: i.inputs.handler(async ({ input }) => ({ inputs: (await blocks.inputsSeen(input)).map(seenOf) })),
        add: i.add.handler(({ input, context }) =>
            answered(async () => {
                const block = await blocks.add(callerOf(context), input);
                noteAudit({ target: block.id, details: { on: blockWords(block), kind: block.kind, why: block.why } });
                return block;
            }),
        ),
        keep: i.keep.handler(({ input }) =>
            answered(async () => {
                const block = await blocks.keep(input.id);
                noteAudit({ target: block.id, details: { on: blockWords(block) } });
                return block;
            }),
        ),
        lift: i.lift.handler(({ input, context }) =>
            answered(async () => {
                const { block, stopped } = await blocks.lift(callerOf(context), input.id);
                noteAudit({ target: block.id, details: { on: blockWords(block), handOver: input.handOver === true } });
                services.events.publish("block.lifted", { block: block.id });
                let handedOver = 0;
                for (const message of input.handOver === true ? stopped.slice(0, HANDED_OVER_MOST).toReversed() : []) {
                    // Whoever wrote is not waiting on a live stream any more: the answer goes where a held wake's does.
                    const answer = (automationId: string) => channelAnswerSink(services, listenerOriginOf(message, automationId))?.stream;
                    handedOver += (await dispatchListenerMessage(services, message, undefined, answer)).length > 0 ? 1 : 0;
                }
                return { block, handedOver };
            }),
        ),
        check: i.check.handler(async ({ input }) => {
            const asked = input.inputs.map((parameters) => parameters.map(({ what, size = "one", ...parameter }) => ({ ...parameter, what: what ?? parameter.name, size })));
            const standing = await Promise.all(asked.map((parameters) => blocks.stops(parameters)));
            return { blocked: standing.flatMap((block, at) => (block === undefined ? [] : [{ input: at, block: block.id, kind: block.kind }])) };
        }),
    };
};
