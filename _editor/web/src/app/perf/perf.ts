// Measures browser-side time the daemon's own perf.ts can't see (a query fired six times, a stream frame
// rebuilding a huge transcript), since "the UI feels slow" has no next step without it. Three outputs: slow spans
// always warn to the console (armed by default, not opt-in); every span at debug behind
// `__intenticPerf.verbose(true)` (persisted); a table from `__intenticPerf.table()` ranked by total time, since a
// bottleneck is what consumed the most time, not what took longest once. The ring buffer records unconditionally,
// so `__intenticPerf.dump()` after a stall still shows what led into it.

// Default slow-span threshold; past ~200ms an interaction starts to feel detached from the click that caused it.
const DEFAULT_SLOW_MS = 200;

// Per-op thresholds: network ops get room (a round-trip isn't the browser's fault); main-thread ops get a frame
// budget, since that's what they spend.
const SLOW_MS: Readonly<Record<string, number>> = {
    // A daemon round-trip; generous since the tunnel and the daemon's own work are both inside it (its own
    // http.request span says which side was slow).
    "rpc.request": 1_500,
    // One vue-query fetch, including its queryFn, so the gap between this and rpc.request is the cache/query
    // machinery's own cost.
    "query.fetch": 1_500,
    // Folding buffered agent frames into the transcript, once per paint; its budget is a frame, since past this a
    // streaming turn can't hold 60fps.
    "chat.frame": 16,
    // The typewriter's reveal; runs every paint of an answer, paying a full transcript rebuild to append a few
    // characters.
    "chat.type": 8,
    // One frame of a resize handle's drag, from the frame before (dragFrames.ts): past this a frame was dropped at 60Hz,
    // and the pane lagged the pointer.
    "layout.drag": 25,
    // Mirroring a transcript to IndexedDB.
    "chat.persist": 300,
    // Dehydrating and writing the whole vue-query cache to IndexedDB, a structured clone of megabytes.
    "query.persist": 500,
    // A page load, from the browser's navigation start to the first view drawn (boot.ts). A reload past this is one a
    // reader waits through, and its phases say which part of the start they waited on.
    boot: 2_500,
    // A section opened from the rail, from the press to its first answers on screen (pageOpen.ts). Past half a second the
    // press reads as having gone somewhere to fetch the page.
    "page.open": 500,
};

// Ring buffer size: enough to cover the seconds around a stall, small enough to stay free.
const RING = 1_000;

// Console warnings per op: every one of the first few, then one in so many.
const LOUD_SLOW = 5;
const SAMPLED_SLOW = 50;

export type PerfFields = Readonly<Record<string, string | number | boolean | undefined>>;

interface PerfSpan {
    readonly op: string;
    readonly ms: number;
    readonly at: number;
    readonly fields: PerfFields;
}

export interface PerfStat {
    readonly op: string;
    count: number;
    totalMs: number;
    maxMs: number;
    slowCount: number;
}

const ring: PerfSpan[] = [];
const stats = new Map<string, PerfStat>();

// Persisted so it survives the reload that usually follows deciding to look. `localStorage`, not a ref, since it's
// read on paths that must not take a reactivity dependency on it.
const VERBOSE_KEY = `intentic.perf.verbose`;
let verbose = ((): boolean => {
    try {
        return localStorage.getItem(VERBOSE_KEY) === `1`;
    } catch {
        // Private mode / storage disabled, measurement is never allowed to be why something breaks.
        return false;
    }
})();

const round = (ms: number): number => (ms < 10 ? Math.round(ms * 100) / 100 : Math.round(ms));

/**
 * Which build filed a report, on every slow span and long frame that leaves the browser. A dev server's load is one
 * request per module, unminified, and its boot and frame times read several times a production build's, so a reader of
 * the client log splits the two on this field rather than by parsing the page's free-text `served`. Read at the call:
 * Vite replaces it at build time, the test runner reads it from the environment.
 */
const buildMode = (): "dev" | "production" => (import.meta.env.DEV ? `dev` : `production`);

// Drops `undefined` fields (PerfFields allows them, the report schema doesn't) rather than stringifying them,
// which would read as an intended value.
const primitives = (fields: PerfFields): Record<string, string | number | boolean> =>
    Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined));

// Injected, not imported: this module sits near the root of the import graph (sandboxRpc wraps every call in
// `trackPerf`), and the reporter reaches the daemon through its client (clientDiagnostics → client/sandbox/clientReport),
// which sits above it. `main.ts` hands the sink in (installPerfReporter); until then, or in a test that never calls it,
// a slow span costs one comparison.
type SlowReporter = (op: string, ms: number, fields: Record<string, string | number | boolean>, requestId: string | undefined) => void;
let reportSlow: SlowReporter | undefined;
export const installPerfReporter = (reporter: SlowReporter): void => {
    reportSlow = reporter;
};

// THIS WINDOW'S OWN DAEMON TRAFFIC, BY ROUTE. Slow spans say which calls were slow, never how many calls a window makes:
// two editor windows side by side each ran their own reads, and nothing could say which window asked for what, or how
// often. Counted per `METHOD /path` with ids folded out, and taken (and zeroed) by the periodic report (requestRate.ts).
const requestTally = new Map<string, number>();

const isText = (value: PerfFields[string]): value is string => typeof value === `string`;

// A path segment that names one thing rather than a kind of thing: anything with a digit in it (agent ids, uuids,
// hashes) or too long to be a route word.
const ID_SEGMENT = /\d/u;
const LONGEST_ROUTE_WORD = 24;

/** `GET /agents/:id/diff` for `GET /agents/coral-moth-xd28/diff`: one tally row per route, whatever it was asked of. */
const requestRoute = (method: string, path: string): string =>
    `${method} ${path
        .split(`/`)
        .map((segment) => (ID_SEGMENT.test(segment) || segment.length > LONGEST_ROUTE_WORD ? `:id` : segment))
        .join(`/`)}`;

// Told when a call lands in an empty tally: the first of a period, which is when a report of the period begins.
let tallyStarted: () => void = () => undefined;
export const onTallyStarted = (listener: () => void): void => {
    tallyStarted = listener;
};

/** Whether this window made a daemon call since the last take. */
export const requestsTallied = (): boolean => requestTally.size > 0;

/** The daemon calls this window made since the last take, by route; zeroed by the take. */
export const takeRequestTally = (): ReadonlyMap<string, number> => {
    const taken = new Map(requestTally);
    requestTally.clear();
    return taken;
};

/** Files a span. */
export const recordPerf = (op: string, ms: number, fields: PerfFields = {}): void => {
    const path = fields[`path`];
    if (op === `rpc.request` && isText(path)) {
        const method = fields[`method`];
        const route = requestRoute(isText(method) ? method : `GET`, path);
        const first = requestTally.size === 0;
        requestTally.set(route, (requestTally.get(route) ?? 0) + 1);
        if (first) {
            tallyStarted();
        }
    }
    const stat = stats.get(op) ?? { op, count: 0, totalMs: 0, maxMs: 0, slowCount: 0 };
    stat.count += 1;
    stat.totalMs += ms;
    stat.maxMs = Math.max(stat.maxMs, ms);
    const slow = ms >= (SLOW_MS[op] ?? DEFAULT_SLOW_MS);
    stat.slowCount += slow ? 1 : 0;
    stats.set(op, stat);
    ring.push({ op, ms, at: Date.now(), fields });
    if (ring.length > RING) {
        ring.shift();
    }
    if (slow) {
        // `seen`/`slowSeen` answer whether this is the first occurrence or an ongoing one, without needing the table.
        // Loud while it is news, sampled once it is a pattern: a phone streaming a reply misses the 16ms frame budget on
        // most frames, and a warning per frame (each holding its fields for DevTools) was itself work on that frame.
        if (stat.slowCount <= LOUD_SLOW || stat.slowCount % SAMPLED_SLOW === 0) {
            console.warn(`[perf] slow ${op} ${round(ms)}ms`, { ...fields, seen: stat.count, slowSeen: stat.slowCount });
        }
        // Durable, at `warn`: a slow-UI complaint is unactionable from a console line nobody was watching. Only slow
        // spans
        // leave the browser (every span still lands in the ring buffer and table); reporting all of them would itself
        // flood the diagnostic channel during a streaming turn.
        reportSlow?.(
            op,
            round(ms),
            { op, ms: round(ms), seen: stat.count, slowSeen: stat.slowCount, mode: buildMode(), ...primitives(fields) },
            typeof fields["requestId"] === `string` ? fields["requestId"] : undefined,
        );
        return;
    }
    if (verbose) {
        console.debug(`[perf] ${op} ${round(ms)}ms`, fields);
    }
};

/**
 * Daemon paths whose calls ran at least `atLeastMs` within the last `withinMs`, most-repeated first. The connecting
 * gate reads it to name what the browser watched time out, rather than attributing a silence to the machine carrying
 * it. Threshold is the caller's: this module is imported by everything and imports nothing.
 */
export const stalledPaths = (atLeastMs: number, withinMs: number, now = Date.now()): readonly string[] => {
    const repeats = new Map<string, number>();
    for (const span of ring) {
        const path = span.fields["path"];
        if (span.op !== `rpc.request` || span.ms < atLeastMs || now - span.at > withinMs || typeof path !== `string`) {
            continue;
        }
        repeats.set(path, (repeats.get(path) ?? 0) + 1);
    }
    return [...repeats.entries()].sort(([, a], [, b]) => b - a).map(([path]) => path);
};

/** The newest daemon call that failed, by the id it carried to the daemon. */
interface FailedRequest {
    readonly requestId: string;
    readonly path: string | undefined;
    readonly outcome: string;
    readonly at: number;
}

// Only calls that carried an id: an error report names it so a reader can find the daemon's own line for that call,
// which a timestamp alone matches only by eyeballing.
let lastFailure: FailedRequest | undefined;
const noteFailure = (fields: PerfFields, outcome: string): void => {
    const requestId = fields[`requestId`];
    if (!isText(requestId)) {
        return;
    }
    const path = fields[`path`];
    lastFailure = { requestId, path: isText(path) ? path : undefined, outcome, at: Date.now() };
};

/** The newest failed daemon call, if one failed within the last `withinMs`. */
export const lastFailedRequest = (withinMs: number, now = Date.now()): FailedRequest | undefined =>
    lastFailure !== undefined && now - lastFailure.at <= withinMs ? lastFailure : undefined;

/**
 * Measures an async op; rethrows what it throws, since a failed call is still a span, and a slow failure is the
 * most interesting kind.
 */
export const trackPerf = async <T>(op: string, fields: PerfFields, run: () => Promise<T>): Promise<T> => {
    const from = performance.now();
    try {
        const result = await run();
        if (result instanceof Response && !result.ok) {
            noteFailure(fields, `HTTP ${result.status}`);
        }
        return result;
    } catch (error) {
        noteFailure(fields, error instanceof Error ? error.name : `failed`);
        throw error;
    } finally {
        recordPerf(op, performance.now() - from, fields);
    }
};

// Ranked by total time, not worst case: what consumed the most time overall is the bottleneck.
const ranked = (): readonly PerfStat[] => [...stats.values()].toSorted((left, right) => right.totalMs - left.totalMs);

// The ranked table as rows, the one `__intenticPerf.table()` prints and the editor's `editor_perf` agent tool returns.
export const perfTable = (): readonly { op: string; count: number; totalMs: number; meanMs: number; maxMs: number; slow: number }[] =>
    ranked().map((stat) => ({
        op: stat.op,
        count: stat.count,
        totalMs: Math.round(stat.totalMs),
        meanMs: round(stat.totalMs / stat.count),
        maxMs: Math.round(stat.maxMs),
        slow: stat.slowCount,
    }));

// The last spans recorded, newest last, optionally only ops starting with `prefix`.
export const perfSpans = (prefix?: string): readonly PerfSpan[] => (prefix === undefined ? [...ring] : ring.filter((span) => span.op.startsWith(prefix)));

// Zeroes the table and the ring, before reproducing something deliberately.
export const resetPerf = (): void => {
    lastFailure = undefined;
    requestTally.clear();
    stats.clear();
    ring.length = 0;
};

// Console handle, attached to the window rather than exported, since the moment it's needed the only tool in reach
// is devtools:
//
//   __intenticPerf.table() ranked, start here, the top row is your bottleneck
//   __intenticPerf.dump() the last 1000 spans, newest last, what led up to a stall
//   __intenticPerf.dump('chat') …filtered to ops starting with 'chat'
//   __intenticPerf.verbose(true) log every span from now on (survives reload)
//   __intenticPerf.reset() zero the table before reproducing something deliberately
export const installPerfConsole = (): void => {
    (globalThis as unknown as Record<string, unknown>)[`__intenticPerf`] = {
        table: (): void => {
            console.table(perfTable());
        },
        dump: perfSpans,
        verbose: (on: boolean): void => {
            verbose = on;
            try {
                localStorage.setItem(VERBOSE_KEY, on ? `1` : `0`);
            } catch {
                // Unavailable storage costs the persistence, not the setting.
            }
            console.info(`[perf] verbose ${on ? `on` : `off`}`);
        },
        reset: resetPerf,
    };
};

// A FRAME THAT HELD THE PAGE, NAMED BY THE SCRIPT THAT HELD IT. The spans above time what the app knows to time; a
// reader's multi-second stall (the field's worst were typing in the composer: 2.7s and 7.7s inside the key's own
// handlers) happened in code nobody had wrapped. The browser's Long Animation Frames API attributes a frame to the
// scripts that ran in it, which is what this reports: the frame's length, how much of it was style and layout, and its
// heaviest scripts by file, function and what invoked them. Only frames past LONG_FRAME_MS, which a reader feels.
const LONG_FRAME_MS = 300;

interface ScriptTiming {
    readonly invoker: string;
    readonly invokerType: string;
    readonly sourceURL: string;
    readonly sourceFunctionName: string;
    readonly duration: number;
    readonly forcedStyleAndLayoutDuration: number;
}
interface LongFrame {
    readonly duration: number;
    readonly blockingDuration: number;
    readonly renderStart: number;
    readonly styleAndLayoutStart: number;
    readonly startTime: number;
    readonly scripts: readonly ScriptTiming[];
}

// A long frame as reported: its length and phases in ms, and up to three of its scripts, heaviest first, one per line.
interface LongFrameFields {
    readonly ms: number;
    readonly blockingMs: number;
    readonly styleLayoutMs: number;
    readonly renderMs: number;
    readonly scripts: string;
    readonly mode: "dev" | "production";
}

// One line per script: `file:function (invoker) 812ms, 97ms forced`, the file's own name only, never a path.
const scriptLine = (script: ScriptTiming): string => {
    const file = script.sourceURL.split(`/`).pop()?.split(`?`)[0] ?? ``;
    const where = [file, script.sourceFunctionName].filter((part) => part !== ``).join(`:`) || script.invokerType;
    return `${where} (${script.invoker.slice(0, 60)}) ${Math.round(script.duration)}ms, ${Math.round(script.forcedStyleAndLayoutDuration)}ms forced`;
};

const longFrameFields = (frame: LongFrame): LongFrameFields => {
    const end = frame.startTime + frame.duration;
    return {
        ms: Math.round(frame.duration),
        blockingMs: Math.round(frame.blockingDuration),
        styleLayoutMs: frame.styleAndLayoutStart > 0 ? Math.round(end - frame.styleAndLayoutStart) : 0,
        renderMs: frame.renderStart > 0 ? Math.round(end - frame.renderStart) : 0,
        scripts: [...frame.scripts]
            .sort((a, b) => b.duration - a.duration)
            .slice(0, 3)
            .map(scriptLine)
            .join(`\n`),
        mode: buildMode(),
    };
};

// A long animation frame as the observer hands it over: the API's entry type is newer than this app's DOM typings.
const isLongFrame = (entry: PerformanceEntry): entry is PerformanceEntry & LongFrame => entry.entryType === `long-animation-frame` && `scripts` in entry;

// Where the browser has the API (Chromium); elsewhere this observes nothing.
export const observeLongFrames = (report: (fields: LongFrameFields) => void): void => {
    if (!(`PerformanceObserver` in globalThis) || !PerformanceObserver.supportedEntryTypes.includes(`long-animation-frame`)) {
        return;
    }
    new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            if (isLongFrame(entry) && entry.duration >= LONG_FRAME_MS) {
                report(longFrameFields(entry));
            }
        }
    }).observe({ type: `long-animation-frame`, buffered: true });
};
