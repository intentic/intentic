import { BoundedMap } from "@intentic/base/held";
import { opt } from "../../opt.js";
import { type BlockSite, type PromptPrefix, promptPrefixOf, sameBytes, sharedBlocks } from "./prompt-prefix.js";
import { isRecord, isText, type Json, toJson } from "./protocols/walk.js";

/* WHERE AND WHY A CONVERSATION'S PROMPT CACHE BROKE, read off the requests the gateway forwards.

   Each Messages request is compared with the earlier requests of its own stream: the same conversation, the same
   harness session, the same lane (the main thread, an in-process subagent, a side request the harness names) and the
   same model, since no two of those share a cache. A request is
   - `extends` when an earlier one is a prefix of it, inside the lifetime that prefix was written with: the cache holds;
   - `expired` when the prefix is intact but the gap since it was last used outlived its lifetime;
   - `mutated` when something inside the prefix changed, named by the first block that differs (prompt-prefix.ts);
   - `new` when nothing earlier in its stream shares its opening: the stream's first request, or a side request.
   Only boundary hashes and counts are held, never content, a few requests per stream and a bounded number of streams,
   each dropped once idle. */

export type PrefixClass = "new" | "extends" | "expired" | "mutated";

// Who sent a request, from what the harness stamps on it. Claude Code names its session in a header and in
// `metadata.user_id`, an in-process subagent by its agent id, and (where it is told to) the kind of request.
export interface StreamHints {
    readonly conversationId?: string | undefined;
    readonly session?: string | undefined;
    readonly agentId?: string | undefined;
    readonly requestClass?: string | undefined;
}

export interface PrefixReading {
    readonly class: PrefixClass;
    // `main`, `subagent`, or the request class the harness named (`compaction`, `auxiliary`, …).
    readonly lane: string;
    readonly model: string;
    readonly blocks: number;
    // Leading blocks it shares with the request it was compared with; 0 for `new`.
    readonly shared: number;
    // Since the compared prefix was last used, and the lifetime it was written with; absent for `new`.
    readonly gapMs?: number;
    readonly ttlMs?: number;
    // `mutated`: the first block that differs, as this request holds it; absent when this request is the earlier one cut
    // short (a rewind). `dropped` counts the earlier request's blocks from there to its end, which this one did not keep.
    readonly site?: BlockSite;
    readonly dropped?: number;
    // `mutated` at the tools: how many tools each request offered.
    readonly tools?: { readonly before: number; readonly after: number };
}

export interface CacheBreakTracker {
    // A request as it goes; undefined for a body that is not a Messages request.
    readonly observe: (body: Json, hints: StreamHints, at: number) => PrefixReading | undefined;
    readonly streams: () => number;
}

interface Entry {
    readonly at: number;
    readonly prefix: Omit<PromptPrefix, "siteOf" | "model">;
}

interface Stream {
    entries: Entry[];
    lastAt: number;
}

export interface TrackerLimits {
    // Streams held at once, the least recently used dropped first.
    readonly streams?: number;
    // A stream unused this long is dropped: past the longest cache lifetime, so nothing it holds is warm.
    readonly idleMs?: number;
    // Recent requests kept per stream. More than one, so a side request in the same stream that shares nothing with the
    // main thread (its own system prompt and message) does not hide the main thread's previous request.
    readonly recent?: number;
}

const STREAMS = 256;
const IDLE_MS = 3 * 60 * 60_000;
const RECENT = 3;
const SWEEP_EVERY_MS = 60_000;

// A label the record may carry: the harness's own vocabulary, never an id.
const LABEL = /^[a-z][a-z0-9_:-]{0,39}$/u;

// The lane a reader is shown, and the key its stream is held under (an agent id is a key, never a label).
interface Lane {
    readonly lane: string;
    readonly key: string;
}

const laneOf = ({ agentId, requestClass }: StreamHints): Lane => {
    if (agentId !== undefined && agentId !== "") {
        return { lane: "subagent", key: `agent:${agentId}` };
    }
    const named = requestClass?.toLowerCase();
    return named !== undefined && named !== "main" && LABEL.test(named) ? { lane: named, key: named } : { lane: "main", key: "main" };
};

const LEGACY_SESSION = /_session_([\w-]{8,})$/u;

// Claude Code's `metadata.user_id`: a JSON object naming `session_id` (2.1 on), or `user_<…>_account_<…>_session_<id>`
// before it.
export const sessionOfMetadata = (body: Json): string | undefined => {
    const metadata = isRecord(body) ? body["metadata"] : undefined;
    const userId = isRecord(metadata) ? metadata["user_id"] : undefined;
    if (!isText(userId)) {
        return undefined;
    }
    if (userId.startsWith("{")) {
        try {
            const parsed = toJson(JSON.parse(userId));
            return isRecord(parsed) && isText(parsed["session_id"]) ? parsed["session_id"] : undefined;
        } catch {
            // allow(silent-catch): a user id that only looks like JSON names no session, and the conversation keys alone.
            return undefined;
        }
    }
    return LEGACY_SESSION.exec(userId)?.[1];
};

// Whether an earlier request belongs to the same thread as this one: it reaches into the messages, or the two open on
// the same first message (the tools or the system changed under one conversation). A side request with its own system
// prompt and its own message shares neither.
const comparable = (entry: Entry, next: PromptPrefix, shared: number): boolean =>
    shared >= entry.prefix.systemBlocks + 2 || sameBytes(entry.prefix.opening, next.opening);

// The thread's previous request, newest first, with the blocks it shares with this one.
const previousOf = (next: PromptPrefix, entries: readonly Entry[]): { readonly entry: Entry; readonly shared: number } | undefined => {
    for (const entry of entries.toReversed()) {
        const shared = sharedBlocks(entry.prefix.boundaries, next.boundaries);
        if (comparable(entry, next, shared)) {
            return { entry, shared };
        }
    }
    return undefined;
};

// Read against the thread's previous request, as the cache sees a conversation: it extends that request or it does not.
// A request that forks the main prefix with no header naming it (a summary over the history so far) reads as a mutation
// of the main thread's last message, and the main thread's next request as another: the two are the same blocks.
const classify = (next: PromptPrefix, entries: readonly Entry[], at: number): Omit<PrefixReading, "lane" | "model" | "blocks"> => {
    const previous = previousOf(next, entries);
    if (previous === undefined) {
        return { class: "new", shared: 0 };
    }
    const { entry, shared } = previous;
    const earlier = entry.prefix;
    const gapMs = at - entry.at;
    if (shared === earlier.blocks) {
        return { class: gapMs > earlier.ttlMs ? "expired" : "extends", shared, gapMs, ttlMs: earlier.ttlMs };
    }
    const site = shared < next.blocks ? next.siteOf(shared) : undefined;
    return {
        class: "mutated",
        shared,
        gapMs,
        ttlMs: earlier.ttlMs,
        ...opt("site", site),
        dropped: earlier.blocks - shared,
        ...opt("tools", site?.kind === "tools" ? { before: earlier.tools, after: next.tools } : undefined),
    };
};

export const createCacheBreakTracker = (limits: TrackerLimits = {}): CacheBreakTracker => {
    const idleMs = limits.idleMs ?? IDLE_MS;
    const recent = limits.recent ?? RECENT;
    const streams = new BoundedMap<string, Stream>(limits.streams ?? STREAMS);
    let sweptAt = 0;

    // Oldest-touched first, since every touch re-inserts its stream: stops at the first one still in use.
    const sweep = (at: number): void => {
        if (at - sweptAt < SWEEP_EVERY_MS) {
            return;
        }
        sweptAt = at;
        for (const [key, stream] of streams) {
            if (at - stream.lastAt <= idleMs) {
                break;
            }
            streams.delete(key);
        }
    };

    return {
        observe: (body, hints, at) => {
            const next = promptPrefixOf(body);
            if (next === undefined) {
                return undefined;
            }
            sweep(at);
            const { lane, key: laneKey } = laneOf(hints);
            const session = hints.session ?? sessionOfMetadata(body) ?? "";
            const key = [hints.conversationId ?? "", session, laneKey, next.model].join("\u0000");
            const stream = streams.get(key) ?? { entries: [], lastAt: at };
            const reading = classify(next, stream.entries, at);
            const { siteOf: _siteOf, model: _model, ...kept } = next;
            stream.entries = [...stream.entries, { at, prefix: kept }].slice(-recent);
            stream.lastAt = at;
            streams.set(key, stream);
            return { ...reading, lane, model: next.model, blocks: next.blocks };
        },
        streams: () => streams.size,
    };
};
