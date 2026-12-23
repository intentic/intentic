import type { HeapProfiler } from "node:inspector";
import { Session } from "node:inspector/promises";
import { join } from "node:path";
import { type Periodic, startPeriodic } from "@intentic/base/async";
import type { Logger } from "pino";
import { logsRoot } from "../../../seams/logs-root.js";
import { lineLog } from "../../../store/open-document.js";

// Which code allocated what the daemon's heap still holds, one line an hour. The minute samples (resource-metrics.ts) say
// how big the heap is and never what is in it: large objects climbed from 24 to 290 MB in a day through two rounds of
// fixes (2026-12-22), and a heap snapshot, which would say, stalls every turn while it is written. V8's sampler instead
// notes the call stack of about one allocation in every SAMPLE_BYTES and drops the note when the object is collected, so
// what it lists is alive. It sees a small string cut from a large one as the large one, which is what is held.
//
// Function names and places in the code only: nothing of what the objects say is ever read.

export const HEAP_HOLDERS_FILE = "heap-holders.jsonl";

// At 512 KB a loop of parsing and splitting ran no slower with it than without (24 rounds of each, 2026-12-23), and every
// object that size or larger is as good as certain to be noted.
const SAMPLE_BYTES = 512 * 1024;
const EVERY_MS = 3_600_000;
// Stacks kept a line, and the frames nearest the allocation kept of each: about 15 KB.
const HOLDERS = 40;
const FRAMES = 8;

export interface HeapHolder {
    readonly bytes: number;
    // Nearest the allocation first: `name place:line`.
    readonly stack: readonly string[];
}

// Where a frame is, without the install's own prefix: `dist/git/changes/changes.js`, `@orpc/server/dist/index.mjs`.
const placeOf = (url: string): string => {
    const path = url.replace(/^file:\/\//u, "");
    const module = path.lastIndexOf("/node_modules/");
    if (module !== -1) {
        return path.slice(module + "/node_modules/".length);
    }
    const built = path.lastIndexOf("/dist/");
    return built === -1 ? path : path.slice(built + 1);
};

const frameOf = ({ functionName, url, lineNumber }: HeapProfiler.SamplingHeapProfileNode["callFrame"]): string =>
    `${functionName === "" ? "(anonymous)" : functionName} ${placeOf(url)}:${lineNumber + 1}`;

/** The live bytes under each distinct stack of a sampled profile, largest first, and all of them added up. */
export const holdersOf = (head: HeapProfiler.SamplingHeapProfileNode): { readonly sampledBytes: number; readonly holders: readonly HeapHolder[] } => {
    const bytesOf = new Map<string, { bytes: number; readonly stack: readonly string[] }>();
    let sampledBytes = 0;
    // The root frame is V8's own `(root)`, which names nothing.
    const pending = head.children.map((node) => ({ node, above: [] as readonly string[] }));
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        const { node, above } = next;
        const stack = [frameOf(node.callFrame), ...above].slice(0, FRAMES);
        if (node.selfSize > 0) {
            sampledBytes += node.selfSize;
            const key = stack.join("\n");
            const held = bytesOf.get(key);
            if (held === undefined) {
                bytesOf.set(key, { bytes: node.selfSize, stack });
            } else {
                held.bytes += node.selfSize;
            }
        }
        for (const child of node.children) {
            pending.push({ node: child, above: stack });
        }
    }
    return { sampledBytes, holders: [...bytesOf.values()].toSorted((a, b) => b.bytes - a.bytes).slice(0, HOLDERS) };
};

/** The sampler as the hourly line reads it; V8's own, unless a test hands another. */
export interface HeapSampler {
    readonly start: () => Promise<void>;
    readonly read: () => Promise<HeapProfiler.SamplingHeapProfileNode>;
    readonly stop: () => void;
}

const v8Sampler = (): HeapSampler => {
    const session = new Session();
    return {
        start: async () => {
            session.connect();
            await session.post("HeapProfiler.enable");
            await session.post("HeapProfiler.startSampling", { samplingInterval: SAMPLE_BYTES });
        },
        read: async () => (await session.post("HeapProfiler.getSamplingProfile")).profile.head,
        stop: () => session.disconnect(),
    };
};

export interface HeapHoldersOptions {
    readonly sampler?: HeapSampler;
    readonly everyMs?: number;
}

/** Samples the heap from now on and appends its holders to the log each hour; returns what ends it. */
export const startHeapHolders = (logger: Pick<Logger, "warn">, historyRoot: string, options: HeapHoldersOptions = {}): { readonly stop: () => void } => {
    // A daemon that keeps no history has nowhere to write it.
    if (historyRoot === "") {
        return { stop: () => undefined };
    }
    const sampler = options.sampler ?? v8Sampler();
    // Cut with the other line logs (logs/log-files.ts).
    const log = lineLog(join(logsRoot(historyRoot), HEAP_HOLDERS_FILE), { cap: "never" });
    let hourly: Periodic | undefined;
    let stopped = false;
    const write = async (): Promise<void> => {
        const { sampledBytes, holders } = holdersOf(await sampler.read());
        const taken = { at: new Date().toISOString(), uptimeSeconds: Math.round(process.uptime()), heapUsedBytes: process.memoryUsage().heapUsed };
        await log.append(JSON.stringify({ ...taken, sampledBytes, holders }));
    };
    const begin = async (): Promise<void> => {
        try {
            await sampler.start();
        } catch (error) {
            logger.warn({ err: error }, "heap: the sampler could not start, so what the heap holds is not logged");
            return;
        }
        if (stopped) {
            return;
        }
        // allow(product-polling): a sample of the heap on the clock; nothing says when what it holds has changed.
        hourly = startPeriodic({
            everyMs: options.everyMs ?? EVERY_MS,
            run: write,
            onError: (error) => logger.warn({ err: error }, "heap: what the heap holds could not be written; the next hour tries again"),
        });
    };
    void begin();
    return {
        stop: () => {
            stopped = true;
            hourly?.dispose();
            sampler.stop();
        },
    };
};
