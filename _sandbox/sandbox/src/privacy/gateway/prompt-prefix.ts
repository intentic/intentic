import { createHash, type Hash } from "node:crypto";
import { opt } from "../../opt.js";
import { isList, isRecord, isText, type Json, type JsonObject } from "./protocols/walk.js";

/* A MESSAGES REQUEST AS THE PROMPT CACHE SEES IT: the order of blocks the provider caches a prefix of, and a short hash
   of every prefix boundary, never the content (this is the privacy layer).

   The order is tools, then each system block, then the settings that invalidate the messages' cache when they change
   (`tool_choice`, `thinking`), then each message. Each boundary's hash covers everything before it, so the first
   boundary two requests disagree on is the first block that changed. What the provider leaves out of its match is left
   out here: `cache_control` itself (the harness moves its breakpoints to the newest message every turn, and a moved
   breakpoint is no change to the prefix), and Claude Code's attribution line in the system prompt
   (`x-anthropic-billing-header: …`, which carries per-request fields and is read off by the API before caching). */

// Bytes kept of each boundary's hash: 64 bits tell two prefixes of one conversation apart with room to spare.
const BOUNDARY_BYTES = 8;

const BILLING_LINE = "x-anthropic-billing-header:";

// Anthropic's two cache lifetimes, as agent/run/turn/prompt-cache.ts states them (a layer above this one): a breakpoint
// asks for five minutes unless it names `ttl: "1h"`.
const CACHE_5M_MS = 5 * 60_000;
const CACHE_1H_MS = 60 * 60_000;

export type BlockKind = "tools" | "system" | "settings" | "message";

// Where a block sits, as a reader of the record names it: no text, only its place, a message's role and the kinds of
// content it holds.
export interface BlockSite {
    readonly kind: BlockKind;
    readonly index?: number;
    readonly role?: string;
    // The distinct content block types of a message, in order (`text`, `tool_use`, `tool_result`, `image`, …).
    readonly types?: readonly string[];
}

export interface PromptPrefix {
    readonly model: string;
    // BOUNDARY_BYTES per block, block i's boundary at i * BOUNDARY_BYTES: the hash of every block up to and including it.
    readonly boundaries: Uint8Array;
    readonly blocks: number;
    readonly tools: number;
    readonly systemBlocks: number;
    // The first message's own hash (not cumulative), which tells a request of the same conversation whose tools or system
    // changed from a side request that shares nothing with it.
    readonly opening: Uint8Array | undefined;
    // The longest lifetime any of its breakpoints asked for: what the prefix it writes stays warm for.
    readonly ttlMs: number;
    // Names block `index` of this request; computed only for the one block a reading names.
    readonly siteOf: (index: number) => BlockSite;
}

// What a pass over the blocks learns besides their bytes.
interface Scan {
    oneHour: boolean;
}

const noteTtl = (cacheControl: Json | undefined, scan: Scan): void => {
    if (isRecord(cacheControl) && cacheControl["ttl"] === "1h") {
        scan.oneHour = true;
    }
};

// A block less its breakpoint, the TTL it asked for noted.
const unmarked = (block: Json, scan: Scan): Json => {
    if (!isRecord(block) || !("cache_control" in block)) {
        return block;
    }
    const { cache_control: cacheControl, ...rest } = block;
    noteTtl(cacheControl, scan);
    return rest;
};

// A content block less its breakpoint, and a tool result's own blocks less theirs.
const unmarkedContent = (block: Json, scan: Scan): Json => {
    const bare = unmarked(block, scan);
    if (!isRecord(bare) || !isList(bare["content"])) {
        return bare;
    }
    return { ...bare, content: bare["content"].map((inner) => unmarked(inner, scan)) };
};

const unmarkedMessage = (message: Json, scan: Scan): Json => {
    if (!isRecord(message) || !isList(message["content"])) {
        return message;
    }
    return { ...message, content: message["content"].map((block) => unmarkedContent(block, scan)) };
};

const isBillingLine = (block: Json): boolean => isRecord(block) && isText(block["text"]) && block["text"].startsWith(BILLING_LINE);

const systemBlocksOf = (system: Json | undefined): readonly Json[] => {
    if (isText(system)) {
        return [system];
    }
    return isList(system) ? system : [];
};

const messageSite = (message: Json | undefined, index: number): BlockSite => {
    if (!isRecord(message)) {
        return { kind: "message", index };
    }
    const role = isText(message["role"]) ? message["role"] : undefined;
    const content = message["content"];
    const types = isList(content)
        ? [...new Set(content.flatMap((block) => (isRecord(block) && isText(block["type"]) ? [block["type"]] : [])))].slice(0, 4)
        : ["text"];
    return { kind: "message", index, ...opt("role", role), types };
};

// Folds one block into the running hash and writes the boundary it ends at.
const boundary = (hash: Hash, out: Uint8Array, index: number, bytes: string): void => {
    hash.update(bytes);
    out.set(hash.copy().digest().subarray(0, BOUNDARY_BYTES), index * BOUNDARY_BYTES);
};

const ownHash = (bytes: string): Uint8Array => createHash("sha256").update(bytes).digest().subarray(0, BOUNDARY_BYTES);

/** A Messages request's blocks as the cache matches them; undefined for a body that is not one (no `messages` list). */
export const promptPrefixOf = (body: Json): PromptPrefix | undefined => {
    if (!isRecord(body) || !isList(body["messages"])) {
        return undefined;
    }
    const scan: Scan = { oneHour: false };
    const toolList = isList(body["tools"]) ? body["tools"] : [];
    const system = systemBlocksOf(body["system"]);
    const messages = body["messages"];
    const blocks = 1 + system.length + 1 + messages.length;
    const boundaries = new Uint8Array(blocks * BOUNDARY_BYTES);
    const hash = createHash("sha256");
    boundary(hash, boundaries, 0, JSON.stringify(toolList.map((tool) => unmarked(tool, scan))));
    system.forEach((block, index) => {
        boundary(hash, boundaries, 1 + index, isBillingLine(block) ? BILLING_LINE : JSON.stringify(unmarked(block, scan)));
    });
    const settings: JsonObject = { tool_choice: body["tool_choice"] ?? null, thinking: body["thinking"] ?? null };
    boundary(hash, boundaries, 1 + system.length, JSON.stringify(settings));
    let opening: Uint8Array | undefined;
    messages.forEach((message, index) => {
        const bytes = JSON.stringify(unmarkedMessage(message, scan));
        boundary(hash, boundaries, 2 + system.length + index, bytes);
        if (index === 0) {
            opening = ownHash(bytes);
        }
    });
    return {
        model: isText(body["model"]) ? body["model"] : "",
        boundaries,
        blocks,
        tools: toolList.length,
        systemBlocks: system.length,
        opening,
        ttlMs: scan.oneHour ? CACHE_1H_MS : CACHE_5M_MS,
        siteOf: (index) => siteIn(system.length, index, (at) => messageSite(messages[at], at)),
    };
};

/** Block `index` in a request with `systemBlocks` system blocks; `message` names a message by its index. */
const siteIn = (systemBlocks: number, index: number, message: (at: number) => BlockSite = (at) => ({ kind: "message", index: at })): BlockSite => {
    if (index === 0) {
        return { kind: "tools" };
    }
    if (index <= systemBlocks) {
        return { kind: "system", index: index - 1 };
    }
    return index === systemBlocks + 1 ? { kind: "settings" } : message(index - systemBlocks - 2);
};

/** How many leading blocks two requests share. */
export const sharedBlocks = (left: Uint8Array, right: Uint8Array): number => {
    const blocks = Math.min(left.length, right.length) / BOUNDARY_BYTES;
    for (let block = 0; block < blocks; block += 1) {
        const from = block * BOUNDARY_BYTES;
        for (let at = from; at < from + BOUNDARY_BYTES; at += 1) {
            if (left[at] !== right[at]) {
                return block;
            }
        }
    }
    return blocks;
};

export const sameBytes = (left: Uint8Array | undefined, right: Uint8Array | undefined): boolean =>
    left !== undefined && right !== undefined && left.length === right.length && left.every((byte, at) => byte === right[at]);
