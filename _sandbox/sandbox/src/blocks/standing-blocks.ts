import { randomBytes } from "node:crypto";
import { serialLock } from "@intentic/base/async";
import type { InputParameter, ParameterRef } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Block } from "@intentic/sandbox-contract/schemas/blocks";
import type { Logger } from "pino";
import { names, stands, vouchedFor } from "./block-rules.js";
import { type BlocksStore, trimmed } from "./blocks-store.js";
import type { InputsStore } from "./inputs-store.js";

/* THE BLOCKS THAT STAND, and what they reach (2026-12-24): which one stops what came in as these values, and what ends
   when a new one is made. What arrives (arrivals.ts), what makes a block (flagging.ts) and what ends one (lifting.ts)
   all ask here. */

export interface BlocksDeps {
    readonly blocks: BlocksStore;
    readonly inputs: InputsStore;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    // Why whoever a value names works here, by what the sandbox itself knows (its members, the senders its automations
    // name): beside what the service vouched for on the input.
    readonly worksHere: (parameter: ParameterRef & { readonly shown?: string | undefined }) => Promise<string | undefined>;
    // Whether a person ever spoke in a conversation.
    readonly spokenIn: (conversationId: string) => boolean;
    // Ends the turn running there, answering whether one was.
    readonly stop: (conversationId: string) => Promise<boolean>;
    // A block was just made: whatever keeps work waiting asks again for what it holds.
    readonly made: (block: Block) => void;
    readonly changed: () => void;
    readonly newcomersStopped: (block: Block, service: string) => void;
}

export interface Standing extends Pick<BlocksDeps, "inputs" | "logger" | "changed" | "newcomersStopped"> {
    readonly now: () => number;
    readonly newId: () => string;
    // One change at a time: each reads the list the one before it wrote.
    readonly serially: ReturnType<typeof serialLock>;
    /** Every block still remembered, ended ones among them. */
    readonly remembered: () => Promise<Block[]>;
    readonly standing: () => Promise<Block[]>;
    readonly save: (change: (blocks: Block[]) => Block[]) => Promise<void>;
    /** Why whoever a value names works here: as a service said it on this or an earlier input, else as the sandbox knows it. */
    readonly known: (parameter: InputParameter) => Promise<string | undefined>;
    /** The block that stops an input which came in as this. */
    readonly stopping: (parameters: readonly InputParameter[]) => Promise<Block | undefined>;
    /** Whether a person took a conversation up, by putting its agent on it or by speaking there: what one took up is no
     *  abuse, and is not the sandbox's to stop. */
    readonly takenUp: (conversationId: string) => boolean;
    /** What must follow a new block: what waits for its sender goes, and the agents already on their input end, `except` the
     *  one that flagged. Answers how many ended. */
    readonly settle: (block: Block, except: string | undefined) => Promise<number>;
}

export const standingBlocks = (deps: BlocksDeps): Standing => {
    const { inputs, logger, changed, newcomersStopped } = deps;
    const now = deps.now ?? Date.now;

    const standing = async (): Promise<Block[]> => (await deps.blocks.read()).filter((block) => stands(block, now()));
    const known = async (parameter: InputParameter): Promise<string | undefined> => parameter.trusted ?? inputs.trustedAs(parameter) ?? deps.worksHere(parameter);
    const takenUp = (conversationId: string): boolean => deps.spokenIn(conversationId) || inputs.ofConversation(conversationId).some(({ pressed }) => pressed === true);

    // Asked of what the input's own service vouches for and then of what the sandbox knows; a person's block stands over both.
    const stopping = async (parameters: readonly InputParameter[]): Promise<Block | undefined> => {
        for (const block of await standing()) {
            if (!names(block, parameters, inputs.firstSeen) || vouchedFor(block, parameters) !== undefined) {
                continue;
            }
            const about: readonly InputParameter[] = block.newcomers === undefined ? block.all : parameters.filter(({ size }) => size === "one");
            const whys = block.by.kind === "person" ? [] : await Promise.all(about.map(known));
            if (whys.every((why) => why === undefined)) {
                return block;
            }
        }
        return undefined;
    };

    // Ends the agents the sandbox itself put on what this block now stops. One a person spoke in is theirs, and one that
    // answers other senders too carries on for them.
    const stopAgents = async (block: Block, except: string | undefined): Promise<number> => {
        const conversations = new Set(inputs.all().filter(({ parameters }) => names(block, parameters, inputs.firstSeen)).flatMap((input) => input.conversations));
        let ended = 0;
        for (const conversationId of conversations) {
            const all = inputs.ofConversation(conversationId);
            if (conversationId === except || takenUp(conversationId) || !all.every(({ parameters }) => names(block, parameters, inputs.firstSeen))) {
                continue;
            }
            try {
                ended += (await deps.stop(conversationId)) ? 1 : 0;
            } catch (error) {
                logger.warn({ err: error, conversationId, block: block.id }, "blocks: an agent on a blocked sender's input was not stopped");
            }
        }
        return ended;
    };

    return {
        inputs,
        logger,
        changed,
        newcomersStopped,
        now,
        newId: () => `b${randomBytes(3).toString("hex")}`,
        serially: serialLock(),
        remembered: () => deps.blocks.read(),
        standing,
        save: async (change) => {
            await deps.blocks.update((blocks) => trimmed(change(blocks), (block) => stands(block, now())));
            changed();
        },
        known,
        stopping,
        takenUp,
        settle: async (block, except) => {
            deps.made(block);
            return stopAgents(block, except);
        },
    };
};
