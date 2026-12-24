import type { Block } from "@intentic/sandbox-contract/schemas/blocks";
import { opt } from "../opt.js";
import { withoutInputs } from "./inputs.js";
import type { ArrivingInput } from "./inputs-store.js";
import type { Standing } from "./standing-blocks.js";

/* THE ONE QUESTION EVERY ROAD TO AN AGENT ASKS (2026-12-24): does a block stand on what this came in as? Asked when an
   input arrives, and again when work that waited is let go (a queued fire, a held wake, a restart's inbox), since whoever
   sent it may have been flagged meanwhile. A press by a person never asks. */

/** What is left of work that waited: the block that stops all of it, else the inputs that still stand and the payload
 *  without the others' lines. */
export interface StillWanted {
    readonly stoppedBy: Block | undefined;
    readonly inputs: readonly string[];
    readonly payload: string | undefined;
}

export interface Arrivals {
    /** Records an input and answers the block that stops it, if any does. The same id again is the same input. */
    readonly arrive: (input: ArrivingInput) => Promise<Block | undefined>;
    /** Records an input a person put an agent on: nothing stops it, and its agent may flag who it came from. */
    readonly pressed: (input: ArrivingInput, conversationId: string) => Promise<void>;
    /** Asks again for work that waited, by the inputs it stands for and the payload it holds of them. */
    readonly still: (inputs: readonly string[], payload: string | undefined) => Promise<StillWanted>;
}

// Whether an input says nothing new of itself; one that leaves its `others` out takes none back.
const sameValues = (before: Pick<ArrivingInput, "parameters" | "others">, { parameters, others = before.others }: Pick<ArrivingInput, "parameters" | "others">): boolean =>
    JSON.stringify([before.parameters, before.others]) === JSON.stringify([parameters, others]);

export const arrivals = ({ inputs, logger, changed, now, stopping }: Standing): Arrivals => {
    const still: Arrivals["still"] = async (ids, payload) => {
        await inputs.ready();
        const stopped = new Map<string, Block>();
        for (const id of ids) {
            // One with no record left (older than what is kept) is nobody's to stop.
            const block = await stopping(inputs.get(id)?.parameters ?? []);
            if (block !== undefined) {
                stopped.set(id, block);
            }
        }
        if (stopped.size === 0) {
            return { stoppedBy: undefined, inputs: ids, payload };
        }
        const left = payload === undefined ? undefined : withoutInputs(payload, new Set(stopped.keys()));
        for (const [id, block] of stopped) {
            if (inputs.get(id)?.stoppedBy !== block.id) {
                await inputs.stopped(id, block.id, now(), left?.taken.get(id));
            }
        }
        changed();
        const [last] = [...stopped.values()].slice(-1);
        const kept = ids.filter((id) => !stopped.has(id));
        return kept.length === 0 ? { stoppedBy: last, inputs: kept, payload } : { stoppedBy: undefined, inputs: kept, payload: left?.payload };
    };

    return {
        arrive: async (input) => {
            await inputs.ready();
            const before = inputs.get(input.id);
            const block = await stopping(input.parameters);
            // Said once: a source asks about the same problem on every look at its board. Whoever else spoke on it since
            // is news.
            if (before !== undefined && before.stoppedBy === block?.id && sameValues(before, input)) {
                return block;
            }
            const { message, stoppedBy: _stopped, ...rest } = input;
            await inputs.arrived({ ...rest, ...opt("others", input.others ?? before?.others), ...opt("pressed", before?.pressed), ...opt("stoppedBy", block?.id), ...opt("message", block === undefined ? undefined : message) });
            if (block !== undefined) {
                logger.info({ block: block.id, source: input.source, input: input.id }, "blocks: an input started no agent");
                changed();
            }
            return block;
        },
        pressed: async ({ message: _message, stoppedBy: _stopped, ...input }, conversationId) => {
            await inputs.arrived({ ...input, pressed: true });
            await inputs.taken([input.id], conversationId, now());
        },
        still,
    };
};
