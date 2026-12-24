import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import type { Block } from "@intentic/sandbox-contract/schemas/blocks";
import { opt } from "../opt.js";
import { authorOf, type BlockCaller, BlockRefused } from "./block-callers.js";
import { newestFirst } from "./inputs.js";
import type { Standing } from "./standing-blocks.js";

/* ENDING A BLOCK, OR KEEPING IT (2026-12-24): a person does either to any; an agent lifts its own, and another agent's only
   from a turn that read nothing from outside. */

export interface Lifting {
    readonly keep: (id: string) => Promise<Block>;
    /** Ends a block. Answers it, with the messages it stopped, newest first. */
    readonly lift: (caller: BlockCaller, id: string) => Promise<{ readonly block: Block; readonly stopped: ListenerMessage[] }>;
}

// Why this caller may not lift it; undefined lets them.
const liftRefusal = (caller: BlockCaller, { by }: Pick<Block, "by">): string | undefined => {
    if (caller.kind === "person" || (by.kind === "agent" && by.conversationId === caller.conversationId)) {
        return undefined;
    }
    if (by.kind !== "agent") {
        return `${by.kind === "person" ? "A person" : "The sandbox"} made this block, so only a person lifts it.`;
    }
    return caller.outside
        ? "This turn has read something from outside, and another agent made this block: only a person, or an agent whose turn read nothing from outside, lifts it."
        : undefined;
};

export const lifting = ({ inputs, logger, now, serially, standing, save }: Standing): Lifting => {
    const found = async (id: string): Promise<Block> => {
        const block = (await standing()).find((each) => each.id === id);
        if (block === undefined) {
            throw new BlockRefused("missing", `No standing block is named "${id}".`);
        }
        return block;
    };

    return {
        keep: (id) =>
            serially(async () => {
                const { endsAt: _ends, ...block } = await found(id);
                await save((current) => current.map((each) => (each.id === id ? block : each)));
                return block;
            }),
        lift: (caller, id) =>
            serially(async () => {
                await inputs.ready();
                const block = await found(id);
                const refusal = liftRefusal(caller, block);
                if (refusal !== undefined) {
                    throw new BlockRefused("refused", refusal);
                }
                const lifted: Block = { ...block, liftedAt: now(), liftedBy: authorOf(caller) };
                await save((current) => current.map((each) => (each.id === id ? lifted : each)));
                logger.info({ block: id, by: caller.kind }, "blocks: lifted");
                const stopped = newestFirst(inputs.all().filter(({ stoppedBy }) => stoppedBy === id))
                    // One stopped while it waited is kept as its agent would have read it, so what it came in as goes back on it.
                    .flatMap(({ message, parameters, others }) => (message === undefined ? [] : [{ ...message, parameters, ...opt("others", others) }]));
                return { block: lifted, stopped };
            }),
    };
};
