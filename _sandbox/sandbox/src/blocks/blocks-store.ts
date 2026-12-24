import { type Block, BlockSchema } from "@intentic/sandbox-contract/schemas/blocks";
import { defineDocument } from "../store/evolution/documents.js";
import { openEntries } from "../store/open-document.js";
import type { JsonFile } from "../store/json-file.js";

// The blocks (schemas/blocks.ts), the ones that ended among them: what an agent may block again, and for how long, turns
// on what became of an earlier one. Under the auth root beside the guardrails, since `.intentic/config/` is editable by
// any agent and a block is only as good as who may take it away.
export const blocksDocument = defineDocument({
    root: "auth",
    path: "blocks.json",
    granularity: "entries",
    schema: BlockSchema,
});

// Ended blocks kept, the newest: enough to know a sender flagged before.
const ENDED_KEPT = 500;

export type BlocksStore = JsonFile<Block[]>;

export const fileBlocksStore = (path: string): BlocksStore => openEntries(blocksDocument, path, { mode: 0o600 });

/** The list with the oldest ended ones let go, over the cap. */
export const trimmed = (blocks: readonly Block[], standing: (block: Block) => boolean): Block[] => {
    const ended = blocks.filter((block) => !standing(block));
    const dropped = new Set(ended.slice(0, Math.max(0, ended.length - ENDED_KEPT)).map(({ id }) => id));
    return dropped.size === 0 ? [...blocks] : blocks.filter(({ id }) => !dropped.has(id));
};
