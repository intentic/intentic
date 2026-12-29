import type { Logger } from "pino";
import { looksDrawn } from "@intentic/sandbox-contract/ids/conversation-ids";
import { z } from "zod";
import { opt } from "../../../opt.js";
import { BUCKETS, bucketOf, HISTOGRAM_VERSION, histogramQuantile, roundMs, storedHistogram } from "./perf-histogram.js";
import type { PerfFields } from "../perf.js";

// The distribution of EVERY span, not only the slow ones perf.jsonl keeps: per wall-clock window, per op and per subject
// (a request's route, a git subcommand, a hook's tool), one row with the count, the total, the failures, p50/p90/p99/max
// and the histogram they were read from, appended to logs/perf-rollups.jsonl. The histograms add across windows and
// boots, so a reader answers for any span of time with true percentiles (logs/diagnostics-rollups.ts). A window holds
// only what this daemon counted in it, so a restart loses at most the window it was killed in, and a clean stop writes
// even that. Per span the cost is a map lookup and a few counter increments; a cell's buckets are allocated when its
// subject first appears and reused from window to window.

export const PERF_ROLLUPS_FILE = "perf-rollups.jsonl";

// Ten minutes, on the clock: windows from every boot line up, so two daemons' rows for one window simply add.
export const ROLLUP_WINDOW_MS = 10 * 60_000;

// Subjects one op writes rows for in a window, most total time first; the rest fold into OTHER_SUBJECT.
// Raised from 24 to 64 (2026-12-29): at 24, 37% of HTTP requests (18,906 reqs / 1,042s) collapsed into "(other)" on a
// busy sandbox whose editor touches ~50 distinct routes.
const SUBJECT_ROWS = 64;
// Subjects counted apart within a window before any new one goes straight to OTHER_SUBJECT: a path the id folding
// misses must not grow the daemon's memory with every id it carries. (2026-12-22) At 64 it was full before the costly
// routes arrived: 64% of requests and 54% of their time were filed under "(other)", most of the names preflights and one
// per computer. An editor's load alone reads some fifty routes, so the cap stands past what one window can use, at half a
// kilobyte a name.
const SUBJECTS_TRACKED = 256;
export const OTHER_SUBJECT = "(other)";

export const alignToWindow = (ms: number): number => Math.floor(ms / ROLLUP_WINDOW_MS) * ROLLUP_WINDOW_MS;

// A path segment that names an instance rather than a route: anything carrying a digit (ids, hashes, ports), a drawn
// conversation id, which carries none often enough (`otter-kmpq`, `keen-pine-tkjf`), and whatever follows `device` or
// `devices`, a computer under the name its owner gave it (`marta`). The drawn shape is asked of the word list rather than
// a pattern, since `word-xxxx` alone would fold routes like `git-view` too.
const PATH_SEGMENT = /\/([^/]*)(?=\/|$)/g;
const isInstance = (segment: string, before: string): boolean => /\d/.test(segment) || /(?:^|\/)devices?$/.test(before) || looksDrawn(segment);

type FieldValue = PerfFields[string];

const isText = (value: FieldValue): value is string => typeof value === "string";

/** A request's route as `METHOD /path/:id`, query dropped and instance segments folded, so one route is one subject. */
export const routeTemplate = (method: FieldValue, path: string): string =>
    `${isText(method) ? `${method} ` : ""}${(path.split("?")[0] ?? "").replaceAll(PATH_SEGMENT, (whole, segment: string, at: number, all: string) => (isInstance(segment, all.slice(0, at)) ? "/:id" : whole))}`;

/** A request no declared route serves (a probe, a mistyped path): what its `route` says instead. */
export const UNROUTED = "(unrouted)";

// Every preflight is one subject: it costs a header's work whatever it asks about, and there is one per URL asked.
const PREFLIGHT_SUBJECT = "OPTIONS (preflight)";

/**
 * A request's subject under the route that served it (its template in the contract, `/system/devices/{id}/stacks`), its
 * parameters written as routeTemplate writes an id. What a wildcard route answers is told apart by the path it was asked.
 */
const routedSubject = (method: FieldValue, route: string, path: string): string => {
    if (method === "OPTIONS") {
        return PREFLIGHT_SUBJECT;
    }
    return route.endsWith("*") ? routeTemplate(method, path) : `${isText(method) ? `${method} ` : ""}${route.replaceAll(/\{[^}]*\}/g, ":id")}`;
};

/** The subcommand of a git label (gitCommandLabel): its first word that is not a global option (`--no-optional-locks`). */
export const gitSubcommand = (label: string): string => label.split(" ").find((word) => word !== "" && !word.startsWith("-")) ?? label;

// Ten git spans a second share a few dozen labels, so each label's subcommand is worked out once.
const subcommands = new Map<string, string>();
const SUBCOMMAND_CACHE = 512;
const cachedSubcommand = (label: string): string => {
    const known = subcommands.get(label);
    if (known !== undefined) {
        return known;
    }
    if (subcommands.size >= SUBCOMMAND_CACHE) {
        subcommands.clear();
    }
    const found = gitSubcommand(label);
    subcommands.set(label, found);
    return found;
};

/** What a span was about, for its rollup row: the route, the git subcommand, else the hook's tool, model role, rule or frame. */
export const spanSubject = (fields: PerfFields): string | undefined => {
    const path = fields["path"];
    if (isText(path)) {
        const route = fields["route"];
        return isText(route) ? routedSubject(fields["method"], route, path) : routeTemplate(fields["method"], path);
    }
    const git = fields["git"];
    if (isText(git)) {
        return cachedSubcommand(git);
    }
    const named = fields["tool"] ?? fields["role"] ?? fields["rule"] ?? fields["frame"] ?? fields["step"];
    if (!isText(named)) {
        return undefined;
    }
    // A check's verdict splits its subject (`lint failed`, `lint passed`), so the rollups count how often each check
    // finds something against what it costs, which is the question that keeps or drops it.
    const outcome = fields["outcome"];
    return isText(outcome) ? `${named} ${outcome}` : named;
};

// One op and subject's account within the current window.
interface Cell {
    count: number;
    totalMs: number;
    failed: number;
    minMs: number;
    maxMs: number;
    readonly buckets: Uint32Array;
}

const emptyCell = (): Cell => ({ count: 0, totalMs: 0, failed: 0, minMs: Infinity, maxMs: 0, buckets: new Uint32Array(BUCKETS) });

const addInto = (into: Cell, from: Cell): void => {
    into.count += from.count;
    into.totalMs += from.totalMs;
    into.failed += from.failed;
    into.minMs = Math.min(into.minMs, from.minMs);
    into.maxMs = Math.max(into.maxMs, from.maxMs);
    from.buckets.forEach((count, index) => {
        into.buckets[index] = (into.buckets[index] ?? 0) + count;
    });
};

/** One rollup row as written: `at` is the window's start; `from`/`to` appear only on a window counted in part. */
export const rollupRowSchema = z.object({
    at: z.string(),
    op: z.string(),
    subject: z.string().optional(),
    count: z.number().int().nonnegative(),
    totalMs: z.number().nonnegative(),
    failed: z.number().int().nonnegative().optional(),
    p50: z.number(),
    p90: z.number(),
    p99: z.number(),
    minMs: z.number().nonnegative(),
    maxMs: z.number().nonnegative(),
    // When counting began, if after the window's start: the boot that wrote this row started inside it.
    from: z.string().optional(),
    // When the row was written, if not in the window right after it: a clean stop's partial window, or a late timer.
    to: z.string().optional(),
    v: z.number().int(),
    b0: z.number().int().nonnegative(),
    b: z.array(z.number().int().nonnegative()).readonly(),
});
export type RollupRow = z.infer<typeof rollupRowSchema>;

const iso = (ms: number): string => new Date(ms).toISOString();

const rowOf = (at: number, op: string, subject: string, cell: Cell, marks: Pick<RollupRow, "from" | "to">): RollupRow => ({
    at: iso(at),
    op,
    ...opt("subject", subject === "" ? undefined : subject),
    count: cell.count,
    totalMs: Math.round(cell.totalMs),
    ...opt("failed", cell.failed > 0 ? cell.failed : undefined),
    p50: roundMs(histogramQuantile(cell.buckets, cell.count, 0.5, cell.minMs, cell.maxMs)),
    p90: roundMs(histogramQuantile(cell.buckets, cell.count, 0.9, cell.minMs, cell.maxMs)),
    p99: roundMs(histogramQuantile(cell.buckets, cell.count, 0.99, cell.minMs, cell.maxMs)),
    minMs: roundMs(cell.minMs),
    maxMs: roundMs(cell.maxMs),
    ...marks,
    v: HISTOGRAM_VERSION,
    ...storedHistogram(cell.buckets),
});

// One op's rows for a window: the op-only cell, its SUBJECT_ROWS costliest subjects, and the rest folded into one.
const opRows = (op: string, cells: ReadonlyMap<string, Cell>, row: (subject: string, cell: Cell) => RollupRow): RollupRow[] => {
    const named = [...cells].filter(([subject, cell]) => cell.count > 0 && subject !== "" && subject !== OTHER_SUBJECT);
    const ranked = named.toSorted(([, left], [, right]) => right.totalMs - left.totalMs);
    const other = emptyCell();
    for (const [, cell] of ranked.slice(SUBJECT_ROWS)) {
        addInto(other, cell);
    }
    const tracked = cells.get(OTHER_SUBJECT);
    if (tracked !== undefined) {
        addInto(other, tracked);
    }
    const bare = cells.get("");
    return [
        ...(bare !== undefined && bare.count > 0 ? [row("", bare)] : []),
        ...ranked.slice(0, SUBJECT_ROWS).map(([subject, cell]) => row(subject, cell)),
        ...(other.count > 0 ? [row(OTHER_SUBJECT, other)] : []),
    ];
};

type FlushReason = "boundary" | "stop";

interface RollupWindows {
    readonly add: (op: string, ms: number, fields: PerfFields, failed: boolean) => void;
    /** When the window being counted ends, epoch ms. */
    readonly endsAt: () => number;
    /** The window so far as JSONL ("" when nothing was counted), and counting starts over in the window `now` is in. */
    readonly flush: (reason: FlushReason) => string;
}

/** The counting and the rows, with no timer and no file: what startRollups drives, and what a test drives by hand. */
export const createRollupWindows = (now: () => number): RollupWindows => {
    const ops = new Map<string, Map<string, Cell>>();
    // When counting into the current window began: the boot, if it came mid-window, else the window's own start.
    let countingFrom = now();
    let windowStart = alignToWindow(countingFrom);

    // A window that ended with nothing counted in it had no timer armed to close it (startRollups arms one only once
    // something is counted): it is skipped, not written, and the window `now` is in counts in full, as it did when an idle
    // window's boundary flush wrote nothing.
    const skipIdle = (at: number): void => {
        if (at < windowStart + ROLLUP_WINDOW_MS || [...ops.values()].some((cells) => [...cells.values()].some((cell) => cell.count > 0))) {
            return;
        }
        windowStart = alignToWindow(at);
        countingFrom = windowStart;
    };

    const add = (op: string, ms: number, fields: PerfFields, failed: boolean): void => {
        skipIdle(now());
        let cells = ops.get(op);
        if (cells === undefined) {
            cells = new Map();
            ops.set(op, cells);
        }
        const subject = spanSubject(fields) ?? "";
        let cell = cells.get(subject);
        if (cell === undefined) {
            const key = cells.size < SUBJECTS_TRACKED ? subject : OTHER_SUBJECT;
            cell = cells.get(key) ?? emptyCell();
            cells.set(key, cell);
        }
        cell.count += 1;
        cell.totalMs += ms;
        cell.failed += failed ? 1 : 0;
        cell.minMs = Math.min(cell.minMs, ms);
        cell.maxMs = Math.max(cell.maxMs, ms);
        const bucket = bucketOf(ms);
        cell.buckets[bucket] = (cell.buckets[bucket] ?? 0) + 1;
    };

    // A cell idle for a whole window is dropped; the rest are zeroed in place, keeping their buckets for the next one.
    const reset = (): void => {
        for (const [op, cells] of ops) {
            for (const [subject, cell] of cells) {
                if (cell.count === 0) {
                    cells.delete(subject);
                    continue;
                }
                cell.count = 0;
                cell.totalMs = 0;
                cell.failed = 0;
                cell.minMs = Infinity;
                cell.maxMs = 0;
                cell.buckets.fill(0);
            }
            if (cells.size === 0) {
                ops.delete(op);
            }
        }
    };

    const flush = (reason: FlushReason): string => {
        const at = now();
        const nextStart = alignToWindow(at);
        const onTime = reason === "boundary" && nextStart === windowStart + ROLLUP_WINDOW_MS;
        const marks = { ...opt("from", countingFrom > windowStart ? iso(countingFrom) : undefined), ...opt("to", onTime ? undefined : iso(at)) };
        const row = (op: string) => (subject: string, cell: Cell) => rowOf(windowStart, op, subject, cell, marks);
        const rows = [...ops].flatMap(([op, cells]) => opRows(op, cells, row(op)));
        reset();
        // The next window counts in full only when this one closed at its boundary; otherwise from now.
        countingFrom = onTime ? nextStart : at;
        windowStart = nextStart;
        return rows.length === 0 ? "" : `${rows.map((written) => JSON.stringify(written)).join("\n")}\n`;
    };

    return { add, endsAt: () => windowStart + ROLLUP_WINDOW_MS, flush };
};

/** Appends one window's rows; logger.ts gives the daemon's (logs/perf-rollups.jsonl). */
export type RollupSink = (text: string) => Promise<void>;

export interface Rollups {
    readonly add: RollupWindows["add"];
    /** Stops the clock and writes the window counted so far, resolving once it is written. */
    readonly stop: () => Promise<void>;
}

/**
 * Counts every span into windows and writes each at its boundary, off the event loop; nothing keeps the daemon alive. A
 * failed append is said on `logger` and loses that window alone.
 */
export const startRollups = (sink: RollupSink, logger: Pick<Logger, "warn">, now: () => number = Date.now): Rollups => {
    const windows = createRollupWindows(now);
    // Appends go one after another, so a stop's partial window never lands before the full one ahead of it.
    let writes: Promise<void> = Promise.resolve();
    const write = (text: string): Promise<void> => {
        if (text !== "") {
            writes = writes
                .then(() => sink(text))
                .catch((error) => logger.warn({ err: error, file: PERF_ROLLUPS_FILE }, "perf: a rollup window could not be written"));
        }
        return writes;
    };
    // Armed by the first span a window counts, for that window's boundary: an idle daemon arms nothing and wakes for
    // nothing, where a timer used to wake it every window to find nothing to write.
    let timer: NodeJS.Timeout | undefined;
    const arm = (): void => {
        timer = setTimeout(() => {
            // A wall clock stepped back can wake this early; then it only waits out the rest.
            if (now() < windows.endsAt()) {
                arm();
                return;
            }
            timer = undefined;
            void write(windows.flush("boundary"));
        }, Math.max(0, windows.endsAt() - now()));
        timer.unref();
    };
    return {
        add: (op, ms, fields, failed) => {
            windows.add(op, ms, fields, failed);
            if (timer === undefined) {
                arm();
            }
        },
        stop: () => {
            clearTimeout(timer);
            timer = undefined;
            return write(windows.flush("stop"));
        },
    };
};
