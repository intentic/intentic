import { createHash, type Hash } from "node:crypto";
import { opt } from "../../opt.js";
import { asBuffer, type ByteRange, eachItem, eachMember, isListAt, isRecordAt, isTextStarting, pieces, rootOf, valueEnd } from "./protocols/json-bytes.js";
import { isList, isRecord, isText, type Json, toJson } from "./protocols/walk.js";

/* A MESSAGES REQUEST AS THE PROMPT CACHE SEES IT: the order of blocks the provider caches a prefix of, and a short hash
   of every prefix boundary, never the content (this is the privacy layer).

   The order is tools, then each system block, then the settings that invalidate the messages' cache when they change
   (`tool_choice`, `thinking`), then each message. Each boundary's hash covers everything before it, so the first
   boundary two requests disagree on is the first block that changed. What the provider leaves out of its match is left
   out here: `cache_control` itself (the harness moves its breakpoints to the newest message every turn, and a moved
   breakpoint is no change to the prefix), and Claude Code's attribution line in the system prompt
   (`x-anthropic-billing-header: …`, which carries per-request fields and is read off by the API before caching).

   Blocks are hashed as the bytes they were sent as, found by a walk over the request (json-bytes.ts), never parsed: one
   harness writes one conversation's blocks the same way every time, and the request is the whole history each time. */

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
    // `metadata.user_id`, in which a harness may name its session (cache-breaks.ts).
    readonly userId: string | undefined;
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

// One block: where it lies in the request, and the breakpoints inside it that are no part of what is matched.
interface Block {
    readonly range: ByteRange;
    readonly cuts: readonly ByteRange[];
}

// A request as one walk over its bytes finds it: where its blocks lie, in the order they were sent.
interface Found {
    model?: ByteRange;
    metadata?: ByteRange;
    toolChoice?: ByteRange;
    thinking?: ByteRange;
    tools?: Block & { readonly count: number };
    system: readonly Block[];
    messages?: readonly Block[];
    oneHour: boolean;
}

const BREAKPOINT = "cache_control";

const parsedAt = (bytes: Buffer, { from, to }: ByteRange): Json => toJson(JSON.parse(bytes.toString("utf8", from, to)));

const found = (bytes: Buffer): Found | undefined => {
    const root = rootOf(bytes);
    if (!isRecordAt(bytes, root)) {
        return undefined;
    }
    const request: Found = { system: [], oneHour: false };

    // A record that may carry a breakpoint, which is cut out of it and its lifetime noted; `inner` reads its content.
    const marked = (at: number, cuts: ByteRange[], inner?: (value: number) => number): number => {
        if (!isRecordAt(bytes, at)) {
            return valueEnd(bytes, at);
        }
        const member = (name: string, value: number): number => {
            if (name === "content" && inner !== undefined && isListAt(bytes, value)) {
                return eachItem(bytes, value, inner);
            }
            const to = valueEnd(bytes, value);
            if (name === BREAKPOINT) {
                const asked = parsedAt(bytes, { from: value, to });
                request.oneHour ||= isRecord(asked) && asked["ttl"] === "1h";
            }
            return to;
        };
        return eachMember(bytes, at, member, { name: BREAKPOINT, cuts });
    };

    // A message holds no breakpoint of its own: its content blocks do, and the blocks inside a tool result.
    const message = (at: number, cuts: ByteRange[]): number => {
        if (!isRecordAt(bytes, at)) {
            return valueEnd(bytes, at);
        }
        const content = (block: number): number => marked(block, cuts, (inside) => marked(inside, cuts));
        return eachMember(bytes, at, (name, value) => (name === "content" && isListAt(bytes, value) ? eachItem(bytes, value, content) : valueEnd(bytes, value)));
    };

    const blocksOf = (at: number, read: (item: number, cuts: ByteRange[]) => number): { readonly blocks: readonly Block[]; readonly to: number } => {
        const blocks: Block[] = [];
        const item = (from: number): number => {
            const cuts: ByteRange[] = [];
            const to = read(from, cuts);
            blocks.push({ range: { from, to }, cuts });
            return to;
        };
        return { to: eachItem(bytes, at, item), blocks };
    };

    const member = (name: string, value: number): number => {
        if (name === "messages" && isListAt(bytes, value)) {
            const { blocks, to } = blocksOf(value, message);
            request.messages = blocks;
            return to;
        }
        if (name === "tools" && isListAt(bytes, value)) {
            const cuts: ByteRange[] = [];
            let count = 0;
            const to = eachItem(bytes, value, (tool) => {
                count += 1;
                return marked(tool, cuts);
            });
            request.tools = { range: { from: value, to }, cuts, count };
            return to;
        }
        if (name === "system" && isListAt(bytes, value)) {
            const { blocks, to } = blocksOf(value, marked);
            request.system = blocks;
            return to;
        }
        const range = { from: value, to: valueEnd(bytes, value) };
        if (name === "model") {
            request.model = range;
        } else if (name === "metadata") {
            request.metadata = range;
        } else if (name === "tool_choice") {
            request.toolChoice = range;
        } else if (name === "thinking") {
            request.thinking = range;
        } else if (name === "system" && isTextStarting(bytes, value, "")) {
            request.system = [{ range, cuts: [] }];
        }
        return range.to;
    };
    eachMember(bytes, root, member);
    return request;
};

// Whether a system block is the harness's attribution line.
const isBillingLine = (bytes: Buffer, { range }: Block): boolean => {
    let billing = false;
    if (isRecordAt(bytes, range.from)) {
        eachMember(bytes, range.from, (name, value) => {
            billing ||= name === "text" && isTextStarting(bytes, value, BILLING_LINE);
            return valueEnd(bytes, value);
        });
    }
    return billing;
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

const fold = (hash: Hash, bytes: Buffer, block: Block): Hash => {
    for (const piece of pieces(bytes, block.range, block.cuts)) {
        hash.update(piece);
    }
    return hash;
};

const textOf = (bytes: Buffer, range: ByteRange | undefined): Json | undefined => (range === undefined ? undefined : parsedAt(bytes, range));

/** A Messages request's blocks as the cache matches them; undefined for a body that is not one (no `messages` list).
 *  Throws on bytes that are not JSON. */
export const promptPrefixOf = (body: Uint8Array): PromptPrefix | undefined => {
    const bytes = asBuffer(body);
    const request = found(bytes);
    if (request?.messages === undefined) {
        return undefined;
    }
    const { system, messages, tools } = request;
    const blocks = 1 + system.length + 1 + messages.length;
    const boundaries = new Uint8Array(blocks * BOUNDARY_BYTES);
    const hash = createHash("sha256");
    let at = 0;
    // The hash so far, as the boundary of the block just folded into it.
    const bound = (): void => {
        boundaries.set(hash.copy().digest().subarray(0, BOUNDARY_BYTES), at * BOUNDARY_BYTES);
        at += 1;
    };
    if (tools !== undefined && tools.count > 0) {
        fold(hash, bytes, tools);
    }
    bound();
    for (const block of system) {
        if (isBillingLine(bytes, block)) {
            hash.update(BILLING_LINE);
        } else {
            fold(hash, bytes, block);
        }
        bound();
    }
    for (const setting of [request.toolChoice, request.thinking]) {
        hash.update(setting === undefined ? "null" : bytes.subarray(setting.from, setting.to)).update("\n");
    }
    bound();
    for (const message of messages) {
        fold(hash, bytes, message);
        bound();
    }
    const first = messages[0];
    const model = textOf(bytes, request.model);
    const metadata = textOf(bytes, request.metadata);
    const userId = isRecord(metadata) ? metadata["user_id"] : undefined;
    const siteOfMessage = (index: number): BlockSite => messageSite(textOf(bytes, messages[index]?.range), index);
    return {
        model: isText(model) ? model : "",
        userId: isText(userId) ? userId : undefined,
        boundaries,
        blocks,
        tools: tools?.count ?? 0,
        systemBlocks: system.length,
        opening: first === undefined ? undefined : new Uint8Array(fold(createHash("sha256"), bytes, first).digest().subarray(0, BOUNDARY_BYTES)),
        ttlMs: request.oneHour ? CACHE_1H_MS : CACHE_5M_MS,
        siteOf: (index) => siteIn(system.length, index, siteOfMessage),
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
