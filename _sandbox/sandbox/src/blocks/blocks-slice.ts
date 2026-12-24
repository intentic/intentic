import { join } from "node:path";
import type { CompositionCore } from "../composition.js";
import { newcomersBlocked } from "../push/notifications.js";
import { OPERATORS } from "../push/push-audience.js";
import { defineSlice } from "../seams/slice.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { type Blocks, createBlocks } from "./blocks-service.js";
import { blocksDocument, fileBlocksStore } from "./blocks-store.js";
import { type NetworkMark, networkMarks } from "./caller-network.js";
import { fileInputsStore, inputsDocument } from "./inputs-store.js";
import { worksHere } from "./protected.js";

export interface BlocksSlice {
    // What no agent is started on by itself, and the record of what arrived from outside (blocks-service.ts).
    readonly blocks: Blocks;
    // An anonymous caller's network as the keyed hash a public door hands on.
    readonly callerNetwork: NetworkMark;
}

export const blocksSlice = defineSlice<BlocksSlice>({
    build: ({ whole, authRoot, config, logger }: Pick<CompositionCore, "whole" | "authRoot" | "config" | "logger">) => ({
        callerNetwork: networkMarks(config.historyRoot),
        blocks: createBlocks({
            blocks: fileBlocksStore(join(authRoot, blocksDocument.path)),
            inputs: fileInputsStore(join(config.historyRoot, inputsDocument.path)),
            logger,
            worksHere: (parameter) => worksHere(whole(), parameter),
            spokenIn: (conversationId) => (whole().agents.entry(conversationId)?.identity.people?.length ?? 0) > 0,
            stop: async (conversationId) => (await whole().turns.stop({ conversationId, live: true })).stopped,
            made: ({ id }) => whole().events.publish("block.made", { block: id }),
            changed: () => publishRuntimeChange("blocks"),
            newcomersStopped: (block, service) => void whole().pushSender.notifyIfAway(newcomersBlocked(block, service), OPERATORS),
        }),
    }),
});
