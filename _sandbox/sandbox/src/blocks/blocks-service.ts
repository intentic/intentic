import { distinctParameters, type InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Block, BlockView, InputsQuery } from "@intentic/sandbox-contract/schemas/blocks";
import { opt } from "../opt.js";
import { type Arrivals, arrivals } from "./arrivals.js";
import { INPUTS_KEPT_MS } from "./block-rules.js";
import { type Flagging, flagging } from "./flagging.js";
import { newestFirst } from "./inputs.js";
import type { InputRecord } from "./inputs-store.js";
import { type Lifting, lifting } from "./lifting.js";
import { type BlocksDeps, standingBlocks } from "./standing-blocks.js";

/* WHAT NO AGENT IS STARTED ON BY ITSELF (2026-12-24), as every other part of the daemon asks it: whether an input is
   stopped (arrivals.ts), a flag or a person's own block (flagging.ts), its end (lifting.ts), and what a list or an agent
   reads of them. */

export interface Blocks extends Arrivals, Flagging, Lifting {
    readonly taken: (inputs: readonly string[], conversationId: string) => Promise<void>;
    /** The block that would stop what came in as these values, nothing recorded: for a board, a script, a quoted message. */
    readonly stops: (parameters: readonly InputParameter[]) => Promise<Block | undefined>;
    /** Whether a conversation was given anything from outside, as far as this daemon has read its record. */
    readonly carries: (conversationId: string) => boolean;
    /** What the inputs of a conversation came in as, that an agent may flag, in one stable order. */
    readonly flaggable: (conversationId: string) => Promise<InputParameter[]>;
    readonly list: () => Promise<BlockView[]>;
    readonly inputsSeen: (query: InputsQuery) => Promise<InputRecord[]>;
    readonly expire: () => Promise<void>;
}

// Two inputs about one thing are one thing stopped.
const countStopped = (stopped: readonly InputRecord[]): number => new Set(stopped.map(({ item, id, source }) => (item === undefined ? id : `${source}\n${item}`))).size;

export const createBlocks = (deps: BlocksDeps): Blocks => {
    const base = standingBlocks(deps);
    const { inputs, known, now, standing, stopping } = base;

    const viewOf = (block: Block): BlockView => {
        const stopped = inputs.all().filter((input) => input.stoppedBy === block.id);
        return { ...block, stopped: countStopped(stopped), ...opt("lastStoppedAt", stopped.length === 0 ? undefined : Math.max(...stopped.map(({ at }) => at))) };
    };

    return {
        ...arrivals(base),
        ...flagging(base),
        ...lifting(base),
        taken: (ids, conversationId) => inputs.taken(ids, conversationId, now()),
        stops: async (parameters) => {
            await inputs.ready();
            return stopping(parameters);
        },
        carries: (conversationId) => inputs.ofConversation(conversationId).length > 0,
        // Every value on them but a place, and nobody who works here.
        flaggable: async (conversationId) => {
            await inputs.ready();
            const seen = distinctParameters(inputs.ofConversation(conversationId).flatMap(({ parameters, others }) => [...parameters, ...(others ?? [])]));
            const whys = await Promise.all(seen.map(known));
            return seen.filter((_, at) => whys[at] === undefined);
        },
        list: async () => {
            await inputs.ready();
            return newestFirst(await standing()).map(viewOf);
        },
        inputsSeen: async ({ conversationId, block, limit }) => {
            await inputs.ready();
            const from = conversationId === undefined ? inputs.all() : inputs.ofConversation(conversationId);
            return newestFirst(from.filter((input) => block === undefined || input.stoppedBy === block)).slice(0, limit);
        },
        expire: () => inputs.expire(now() - INPUTS_KEPT_MS),
    };
};

/** A block in one line, for the tool's answer and a log a person reads: "GitHub account mallory". */
export const blockWords = (block: Pick<Block, "all" | "newcomers">): string =>
    block.newcomers === undefined ? block.all.map((parameter) => `${parameter.what} ${parameter.shown ?? parameter.value}`).join(", in ") : `newcomers on ${block.newcomers.service}`;
