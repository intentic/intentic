import { loadavg } from "node:os";
import { withGitCallerPart } from "@intentic/base/git";
import type { Logger } from "pino";
import { roundMs as round } from "./rollups/perf-histogram.js";
import { type RollupSink, startRollups } from "./rollups/perf-rollup.js";

// Per-op timing the stall detector can't give: not just that the loop stalled, but what it was doing.
// - slow spans warn once each to logs/perf.jsonl, tagged with load; never to daemon.log
// - every span also logs at debug, so raising logLevel turns this into a full trace
// - a periodic summary ranks ops by total time, not worst case, and goes to perf.jsonl at info beside the slow spans
// - every span, slow or not, is counted into ten-minute histograms per op and subject, written to logs/perf-rollups.jsonl
//   (perf-rollup.ts): the distribution the slow lines cannot give, kept two weeks
// In-memory and bounded: one row and one retained sample per op, and one histogram per op and subject in the window.

// Default slow threshold for ops with no entry in SLOW_MS; low, since this daemon runs local git for one user.
const DEFAULT_SLOW_MS = 300;

// Per-op slow floors; an op missing here uses DEFAULT_SLOW_MS. Set from real cost, not wished-for cost.
const SLOW_MS: Readonly<Record<string, number>> = {
    // One git subprocess; near-instant via the forker, so slowness here means a large heap or contended disk.
    "git.run": 200,
    // Non-git overhead of a call: spawn queue, IPC, event-loop lag, not the repo itself.
    "git.run.wait": 150,
    // The full Changes review: a repo walk plus status/remote/attribution per repo; the daemon's priciest read.
    "git.scan": 1_000,
    // One repo's slice of git.scan.
    "git.scan.repo": 500,
    // Staging a set of paths or the whole repo, by request or as a run (`run: true`); it scales with the tree, so a line
    // here is a dependency dir or a cold disk, which is exactly what the guardrail and the excludes exist for.
    "git.stage": 2_000,
    // One user commit including any stage-first it carries, which is its long pole; hooks are the repo's own time.
    "git.commit": 3_000,
    // Waiting for a repo's op chain; a queue, not work, so any measurable wait is worth a line.
    "git.lock.wait": 150,
    // Holding the lock; a land checks out a monorepo, so seconds are expected, only a stall is not.
    "git.lock.hold": 5_000,
    // A spare checkout written for a conversation to come (conversations/worktrees/lifecycle/spare-checkouts.ts); nobody waits.
    "git.checkout.spare": 15_000,
    // The repo discovery walk alone (up to MAX_DIRS readdirs).
    "git.discover": 400,
    // One HTTP request end to end, as the browser experiences it.
    "http.request": 1_000,
    // One MCP call of a turn (`/mcp/<mount>`), as long as the tool it runs: a device's command or a page load takes
    // seconds by design (a week's median was 9 s on a device), so only one past a minute is worth a line.
    "mcp.call": 60_000,
    // A conversation's rebase onto main; replaying a real branch costs seconds, so only a stall is worth a line.
    "agent.sync": 2_000,
    // Capture, plan, preflight and apply under the conversation lease.
    "agent.land": 5_000,
    // Steps within a land, grouped by phase. A step is also the subject in the rollups.
    "agent.land.prepare": 300,
    "agent.land.plan": 500,
    "agent.land.write": 300,
    "agent.land.finish": 150,
    // A runner's copy of the workspace brought level before a turn, as the turn waits for it (runners/runner-dispatch.ts)
    // and as the runner spends it (runners/runner-sync.ts), with its stages: the parent asked over a home link, a wait
    // behind another pull's checkout, that checkout, the conversation's own refs. A quiet one is a few hundred ms.
    "runner.prepare": 2_000,
    "runner.pull": 2_000,
    "runner.pull.fetch": 1_500,
    "runner.pull.wait": 1_000,
    "runner.pull.move": 2_000,
    "runner.pull.settle": 1_000,
    // One repository fetched, by a turn's pull or in the background.
    "runner.fetch": 1_500,
    // One WebSocket round trip to a device; floor is high because the honest cost is a network hop, not tolerance.
    "devices.pull": 4_000,
    // Pushing one frame to one connected browser's /events stream.
    "events.frame": 250,
    // A heavy command held for memory by the room socket (workload/room-socket.ts); any wait the gate's 5 s look can
    // measure is worth a line.
    "room.admit": 1_000,
    // One hook callback of an agent turn (agent/run/hook-timing.ts): the tool it runs before or after waits on it, and a
    // PreToolUse hook parked on a person's card waits as long as they take.
    "hook.PreToolUse": 1_000,
    "hook.PostToolUse": 3_000,
    // The turn's own checks when it is about to stop (agent/run/turn-checks.ts), and a subagent's finishing hook: a
    // repository's turn check is a type check or a test run, so seconds are its honest cost.
    "hook.Stop": 30_000,
    "hook.SubagentStop": 1_000,
    // One search of the workspace (workspace/workspace-search.routes.ts), streamed or not: a text search is one rg walk
    // of the tree (20 to 100 ms warm on this sandbox's /work), an engine one may wait on its child starting.
    "workspace.search": 1_000,
    // One repository edit check (`file.edited`, .intentic/checks.json) on one file; a lint or a one-file check.
    "edit.rule": 2_000,
    // One repository `turn` check at a turn's Stop (agent/run/turn-checks.ts): a change's verification, seconds by design.
    "turn.check": 30_000,
};

// Interval for the ranked summary to print while anything is being measured. Counts are cumulative, so a longer cadence
// costs resolution, not data. Each table is ~2 KB and names the conversations of its worst spans: in daemon.log it was a
// third of the bytes and matched every grep for a conversation id, so it is written with the slow spans instead.
export const SUMMARY_MS = 10 * 60_000;

// Ranked rows shown before wait siblings are added back (see summaryOf); keeps it to one screen.
const SUMMARY_ROWS = 12;

// Names the wait op paired with a work op (`X.hold`→`X.wait`, otherwise `<op>.wait`), so the summary can show a wait
// even though its small total loses ranking to the op it explains.
const waitOpFor = (op: string): string => (op.endsWith(".hold") ? `${op.slice(0, -".hold".length)}.wait` : `${op}.wait`);

// Retained-sample and log payload; primitive values keep lines greppable without a JSON parser.
export type PerfFields = Readonly<Record<string, string | number | boolean | undefined>>;

// One op's rolling account; `slowest` keeps the identifying fields of the worst instance seen.
export interface PerfStat {
    readonly op: string;
    count: number;
    totalMs: number;
    maxMs: number;
    slowCount: number;
    failed: number;
    slowest: PerfFields | undefined;
}

// A span the stall watchdog can name: one still running, or one that ended at or after the moment it asked about.
export interface SpanActivity {
    readonly op: string;
    // Epoch ms; `endedAt` is absent while the span still runs.
    readonly startedAt: number;
    readonly endedAt?: number;
    // The span's identifying fields (repo, path, git verb...), as it was tracked with.
    readonly fields: PerfFields;
}

export interface PerfTracker {
    /**
     * Measures `run` under `op`, returning what it returns and rethrowing what it throws: a failed span is still a
     * span. `fields` is evaluated once, up front.
     */
    readonly track: <T>(op: string, fields: PerfFields, run: () => Promise<T>) => Promise<T>;
    /**
     * Files a span timed elsewhere, e.g. the git runner's retry loop, which alone can see how much elapsed time was
     * contention.
     */
    readonly record: (op: string, ms: number, fields: PerfFields, failed?: boolean) => void;
    /**
     * Spans running now, and spans that ended at or after `sinceMs` (epoch), longest first, at most `limit`: what the
     * daemon was doing across a window, for the event-loop stall watchdog to name (loop-watchdog.ts).
     */
    readonly during: (sinceMs: number, limit?: number) => readonly SpanActivity[];
    /** Every op's account, ranked by total time; the summary's own content, readable without waiting for the timer. */
    readonly ranked: () => readonly PerfStat[];
    /** Stops the summary and the rollups, resolving once the window counted so far is written. */
    readonly stop: () => Promise<void>;
}

const elapsedMs = (from: bigint): number => Number(process.hrtime.bigint() - from) / 1e6;

// Ended spans kept for `during`: a ring, so the watchdog can see what finished inside a stall it noticed only after.
const RECENT_SPANS = 128;
const DURING_LIMIT = 8;

// What `during` reads: the spans in flight, and a ring of the last ones to end. Two map writes per span, nothing more.
const createSpanActivity = () => {
    const running = new Map<number, SpanActivity>();
    const ended: SpanActivity[] = [];
    let nextId = 0;
    let nextSlot = 0;
    return {
        begin: (op: string, fields: PerfFields): number => {
            const id = nextId++;
            running.set(id, { op, startedAt: Date.now(), fields });
            return id;
        },
        end: (id: number): void => {
            running.delete(id);
        },
        ended: (op: string, ms: number, fields: PerfFields): void => {
            const endedAt = Date.now();
            ended[nextSlot] = { op, startedAt: endedAt - ms, endedAt, fields };
            nextSlot = (nextSlot + 1) % RECENT_SPANS;
        },
        during: (sinceMs: number, limit = DURING_LIMIT): readonly SpanActivity[] => {
            const now = Date.now();
            const length = (span: SpanActivity): number => (span.endedAt ?? now) - span.startedAt;
            return [...running.values(), ...ended.filter((span) => (span.endedAt ?? now) >= sinceMs)]
                .toSorted((left, right) => length(right) - length(left))
                .slice(0, limit);
        },
    };
};

// Load average, cached ~1s, stamped onto slow spans to separate a slow op from a busy machine.
const LOAD_CACHE_MS = 1_000;
let loadCache: { at: number; value: number } | undefined;
const load1 = (now: number): number => {
    if (loadCache === undefined || now - loadCache.at >= LOAD_CACHE_MS) {
        loadCache = { at: now, value: Math.round((loadavg()[0] ?? 0) * 10) / 10 };
    }
    return loadCache.value;
};

const rankedOf = (stats: ReadonlyMap<string, PerfStat>): readonly PerfStat[] =>
    [...stats.values()].toSorted((left, right) => right.totalMs - left.totalMs);

// Ranked and capped, plus each cut row's wait half (waitOpFor); undefined fields are dropped by JSON. `recent` is how many
// of the row's spans landed since the last summary.
const summaryOf = (stats: ReadonlyMap<string, PerfStat>, countAtLastSummary: ReadonlyMap<string, number>) => {
    const top = rankedOf(stats).slice(0, SUMMARY_ROWS);
    const shown = new Set(top.map((stat) => stat.op));
    const waits = top.flatMap((stat) => {
        const sibling = stats.get(waitOpFor(stat.op));
        return sibling !== undefined && !shown.has(sibling.op) ? [sibling] : [];
    });
    return [...top, ...waits].map((stat) => ({
        op: stat.op,
        count: stat.count,
        recent: stat.count - (countAtLastSummary.get(stat.op) ?? 0),
        totalMs: Math.round(stat.totalMs),
        meanMs: round(stat.totalMs / stat.count),
        maxMs: Math.round(stat.maxMs),
        slow: stat.slowCount > 0 ? stat.slowCount : undefined,
        failed: stat.failed > 0 ? stat.failed : undefined,
        worst: stat.slowest,
    }));
};

// Separate destination for slow-span lines and the summary (createPerfLogger, logs/perf.jsonl); undefined falls back to
// `logger` rather than dropping them. `rollupSink` takes each window's rollup rows (logger.ts, logs/perf-rollups.jsonl);
// without one nothing is counted into windows, which is every suite that builds a tracker of its own.
export const createPerfTracker = (logger: Logger, slowLogger: Logger | undefined = undefined, rollupSink: RollupSink | undefined = undefined): PerfTracker => {
    const slowSink = slowLogger ?? logger;
    const rollups = rollupSink === undefined ? undefined : startRollups(rollupSink, logger);
    const stats = new Map<string, PerfStat>();
    // When counting began: every summary's totals run from here, which its `since` field says.
    const since = new Date().toISOString();
    // Each op's count at the previous summary, so a row can say how much of its total is new since then.
    const countAtLastSummary = new Map<string, number>();
    // Armed by the first measurement since the last summary and fired SUMMARY_MS later: an idle daemon neither prints a
    // table of zeroes nor wakes to find it has none to print.
    let summaryTimer: ReturnType<typeof setTimeout> | undefined;
    const activity = createSpanActivity();

    const ranked = (): readonly PerfStat[] => rankedOf(stats);

    const record = (op: string, ms: number, fields: PerfFields, failed = false): void => {
        const slow = ms >= (SLOW_MS[op] ?? DEFAULT_SLOW_MS);
        const stat = stats.get(op) ?? { op, count: 0, totalMs: 0, maxMs: 0, slowCount: 0, failed: 0, slowest: undefined };
        stat.count += 1;
        stat.totalMs += ms;
        stat.failed += failed ? 1 : 0;
        stat.slowCount += slow ? 1 : 0;
        if (ms > stat.maxMs) {
            stat.maxMs = ms;
            stat.slowest = fields;
        }
        stats.set(op, stat);
        summaryTimer ??= armSummary();
        activity.ended(op, ms, fields);
        rollups?.add(op, ms, fields, failed);
        if (slow) {
            // `seen`/`slowSeen` distinguish first occurrence from pattern; `load1` distinguishes machine from code.
            slowSink.warn({ perf: op, ms: round(ms), ...fields, seen: stat.count, slowSeen: stat.slowCount, load1: load1(Date.now()) }, `slow ${op}`);
            return;
        }
        // Raising logLevel turns this into a full trace; `isLevelEnabled` keeps an off debug to one check.
        if (logger.isLevelEnabled("debug")) {
            logger.debug({ perf: op, ms: round(ms), ...fields }, op);
        }
    };

    const track = async <T>(op: string, fields: PerfFields, run: () => Promise<T>): Promise<T> => {
        const from = process.hrtime.bigint();
        const running = activity.begin(op, fields);
        try {
            // Every git the span runs is counted under its name (gitRunCallers), so a profile reads why git ran.
            const result = await withGitCallerPart(op, run);
            record(op, elapsedMs(from), fields);
            return result;
        } catch (error) {
            // Recorded as failed, then rethrown untouched; error handling is the caller's business.
            record(op, elapsedMs(from), fields, true);
            throw error;
        } finally {
            activity.end(running);
        }
    };

    function armSummary(): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => {
            summaryTimer = undefined;
            // Totals run from `since`, the daemon's start; the ten-minute windows are the rollups' (perf-rollup.ts).
            slowSink.info(
                { perfSummary: summaryOf(stats, countAtLastSummary), since, everyMs: SUMMARY_MS },
                "perf summary: ranked by TOTAL time since the daemon started, which is what a bottleneck actually is",
            );
            for (const stat of stats.values()) {
                countAtLastSummary.set(stat.op, stat.count);
            }
            // Counts are cumulative for the daemon's life; a rolling reset would hide an op that is only slow once an hour.
        }, SUMMARY_MS);
        // Measurement must never be what keeps the daemon alive.
        timer.unref();
        return timer;
    }

    return {
        track,
        record,
        during: activity.during,
        ranked,
        stop: async () => {
            clearTimeout(summaryTimer);
            summaryTimer = undefined;
            await rollups?.stop();
        },
    };
};
