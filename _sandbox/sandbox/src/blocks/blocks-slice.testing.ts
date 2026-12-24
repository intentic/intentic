import type { InputParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Block } from "@intentic/sandbox-contract/schemas/blocks";
import type { JsonFile } from "../store/json-file.js";
import { type Blocks, createBlocks } from "./blocks-service.js";
import type { BlocksSlice } from "./blocks-slice.js";
import { type ArrivingInput, type InputLines, inputsStore } from "./inputs-store.js";
import type { BlocksDeps } from "./standing-blocks.js";

// The blocks as suites stand them up: the real rules over lists kept in memory, nobody known to work here. Not part of the
// build.

export const memoryBlocksFile = (initial: Block[] = []): JsonFile<Block[]> => {
    let blocks = initial;
    return {
        read: async () => blocks,
        state: async () => ({ value: blocks, unreadable: false }),
        update: async (change) => {
            blocks = change(blocks);
            return blocks;
        },
    };
};

export const memoryInputLines = (): InputLines => {
    let kept: Awaited<ReturnType<InputLines["read"]>> = [];
    return {
        read: async () => kept,
        append: async (line) => {
            kept = [...kept, line];
        },
        rewrite: async (change) => {
            kept = kept.flatMap((line) => change(line) ?? []);
        },
    };
};

export const memoryBlocks = (over: Partial<BlocksDeps> = {}): Blocks =>
    createBlocks({
        blocks: memoryBlocksFile(),
        inputs: inputsStore(memoryInputLines()),
        logger: { info: () => {}, warn: () => {} },
        worksHere: async () => undefined,
        spokenIn: () => false,
        stop: async () => false,
        made: () => {},
        changed: () => {},
        newcomersStopped: () => {},
        ...over,
    });

export const blocksSliceFake = () => ({ blocks: memoryBlocks(), callerNetwork: async (ip: string) => `network-of-${ip}` }) satisfies BlocksSlice;

/** An account on GitHub, as an issue or a pull request came in as it. */
export const account = (id: number, over: Partial<InputParameter> = {}): InputParameter => ({ name: "github.account", value: String(id), what: "GitHub account", shown: `user-${id}`, size: "one", ...over });
export const repository: InputParameter = { name: "github.repository", value: "acme/web", what: "GitHub repository", size: "place" };

/** An input, one of its own by its id. */
export const input = (id: string, parameters: InputParameter[], over: Partial<ArrivingInput> = {}): ArrivingInput => ({ id, at: Date.now(), source: "forge", title: `Item ${id}`, parameters, ...over });
