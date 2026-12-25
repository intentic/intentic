import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { BUCKETS, bucketOf, HISTOGRAM_VERSION, storedHistogram } from "../system/resources/rollups/perf-histogram.js";
import { opMatches, readLogLines, readMetricSeries, readSlowSpans } from "./diagnostics.js";
import { readRollups } from "./diagnostics-rollups.js";

// Pins the ways a naive tail misleads: oldest-first order, routine lines drowning real ones, and an empty answer that
// could mean the read did not reach far enough.

const root = async (): Promise<string> => {
    const dir = mkdtempSync(join(tmpdir(), "diag-"));
    await mkdir(join(dir, "logs"), { recursive: true });
    return dir;
};

const line = (over: Record<string, unknown>): string => JSON.stringify({ time: "2026-08-22T12:00:00.000Z", level: "info", message: "x", ...over });

const write = (dir: string, name: string, lines: readonly string[]): Promise<void> => writeFile(join(dir, "logs", name), `${lines.join("\n")}\n`);

const AT = (minute: number): string => `2026-08-22T12:${String(minute).padStart(2, "0")}:00.000Z`;

test("a read is warn and worse, newest first, cut to the limit; an unknown level is shown and a torn line costs only itself", async () => {
    const dir = await root();
    await write(dir, "daemon.log", [
        line({ level: "error", message: "turn failed", conversationId: "wise-condor-5qto" }),
        "{not json",
        line({ level: "info", message: "routine" }),
        line({ level: "warn", message: "heartbeat failed" }),
        "[1,2,3]",
        line({ level: "surprise", message: "who wrote this" }),
    ]);

    const result = await readLogLines(dir, { file: "daemon.log", level: "warn", limit: 2 });
    expect(result.lines.map((l) => l["message"])).toEqual(["who wrote this", "heartbeat failed"]);
    expect(result.matched).toBe(3);
    // Whatever field carries it.
    expect(await readLogLines(dir, { file: "daemon.log", contains: "WISE-condor", limit: 9 })).toMatchObject({ matched: 1, lines: [{ message: "turn failed" }] });
    // A file nothing wrote yet is a normal empty answer.
    expect(await readLogLines(dir, { file: "perf.jsonl", limit: 9 })).toMatchObject({ matched: 0, coverage: { files: [] } });
});

test("a log that exists but cannot be read is a failure, never a quiet empty answer", async () => {
    const dir = await root();
    await mkdir(join(dir, "logs", "daemon.log"));
    await expect(readLogLines(dir, { file: "daemon.log", level: "error", limit: 10 })).rejects.toThrow("EISDIR");
});

test("a read whose budget ran out inside the window says so", async () => {
    const dir = await root();
    const filler = line({ level: "info", message: "x".repeat(2_000) });
    await write(dir, "daemon.log", Array.from({ length: 100 }, () => filler));

    const truncated = await readLogLines(dir, { file: "daemon.log", level: "error", sinceMs: Date.parse(AT(0)) - 3_600_000, limit: 10, budgetBytes: 50_000 });
    expect(truncated.coverage.ended).toBe("budget");
});

// Read backwards in chunks: a line that straddles two of them, or is longer than one, must come back whole.
test("lines longer than a read chunk, and lines straddling chunks, come back whole", async () => {
    const dir = await root();
    const long = line({ level: "error", message: "long", pad: "y".repeat(600_000) });
    const many = Array.from({ length: 3_000 }, (_, index) => line({ level: "error", message: `e${index}`, pad: "z".repeat(index % 300) }));
    await write(dir, "daemon.log", [line({ level: "error", message: "first" }), long, ...many]);

    const result = await readLogLines(dir, { file: "daemon.log", level: "error", limit: 5_000 });
    expect(result.matched).toBe(3_002);
    expect(result.lines.at(-1)?.["message"]).toBe("first");
    expect(result.lines.at(-2)?.["pad"]).toHaveLength(600_000);
    expect(result.coverage.ended).toBe("start");
});

// pruneLogFiles keeps what a cut dropped as daemon.log.1 (log-files.ts); a window reaching back past the live file reads on.
test("a window that reaches past the live file reads on into its rotated segment, and one that does not leaves it alone", async () => {
    const dir = await root();
    await write(dir, "daemon.log.1", [line({ time: AT(1), level: "error", message: "rotated" })]);
    await write(dir, "daemon.log", [line({ time: AT(20), level: "error", message: "live" })]);

    const all = await readLogLines(dir, { file: "daemon.log", level: "error", limit: 10 });
    expect(all.lines.map((l) => l["message"])).toEqual(["live", "rotated"]);
    expect(all.coverage.files.map((file) => file.split("/").at(-1))).toEqual(["daemon.log", "daemon.log.1"]);

    const recent = await readLogLines(dir, { file: "daemon.log", level: "error", sinceMs: Date.parse(AT(10)), limit: 10 });
    expect(recent.lines.map((l) => l["message"])).toEqual(["live"]);
    // The live file reached the window's start only at its own first line, so the segment was opened and stopped at once.
    expect(recent.coverage.ended).toBe("window");
});

test("a window that reaches past the older segment reads on into the compressed archives, newest first", async () => {
    const dir = await root();
    const lines = (minute: number, message: string): string => `${line({ time: AT(minute), level: "warn", perf: "git.run", ms: 300, message })}\n`;
    await writeFile(join(dir, "logs", "perf.jsonl.2026-08-22T12-05-00.000Z.gz"), gzipSync(lines(2, "oldest")));
    await writeFile(join(dir, "logs", "perf.jsonl.2026-08-22T12-10-00.000Z.gz"), gzipSync(lines(7, "archived")));
    await writeFile(join(dir, "logs", "perf.jsonl.1"), lines(12, "segment"));
    await writeFile(join(dir, "logs", "perf.jsonl"), lines(20, "live"));

    const all = await readLogLines(dir, { file: "perf.jsonl", limit: 10 });
    expect(all.lines.map((l) => l["message"])).toEqual(["live", "segment", "archived", "oldest"]);
    // An archive's decompressed bytes count against the budget, as a plain file's do.
    expect(all.coverage.readBytes).toBe([lines(20, "live"), lines(12, "segment"), lines(7, "archived"), lines(2, "oldest")].join("").length);
    expect(all.coverage.oldestAt).toBe(Date.parse(AT(2)));

    const recent = await readLogLines(dir, { file: "perf.jsonl", sinceMs: Date.parse(AT(5)), limit: 10 });
    expect(recent.lines.map((l) => l["message"])).toEqual(["live", "segment", "archived"]);
    expect(recent.coverage.ended).toBe("window");
});

// ---- slow spans ----

test("an op names one span exactly, and a trailing dot or star names every span under it", () => {
    expect(opMatches("git.run", "git.run")).toBe(true);
    expect(opMatches("git.run", "git.run.wait")).toBe(false);
    expect(opMatches("git.", "git.run.wait")).toBe(true);
    expect(opMatches("git.*", "git.scan")).toBe(true);
    expect(opMatches("git.", "http.request")).toBe(false);
});

test("slow spans group by op, and by op and subject, with percentiles over every match", async () => {
    const dir = await root();
    const span = (perf: string, ms: number, over: Record<string, unknown> = {}): string => line({ level: "warn", perf, ms, message: `slow ${perf}`, ...over });
    await write(dir, "perf.jsonl", [
        ...[100, 200, 300, 400].map((ms) => span("http.request", ms, { method: "GET", path: `/agents/a${ms}/state` })),
        span("http.request", 900, { method: "POST", path: "/turns" }),
        span("git.run", 50, { git: "status --porcelain" }),
        span("git.run.wait", 5_000, { git: "status --porcelain" }),
    ]);

    const byOp = await readSlowSpans(dir, { groupBy: "op", limit: 10 });
    const http = byOp.spanGroups.find((group) => group.key === "http.request");
    expect(http).toMatchObject({ count: 5, p50: 300, max: 900 });
    expect(http?.worst["path"]).toBe("/turns");

    const bySubject = await readSlowSpans(dir, { groupBy: "op+path", op: "http.request", limit: 10 });
    expect(bySubject.spanGroups.map((group) => [group.key, group.count])).toEqual([
        ["http.request GET /agents/:id/state", 4],
        ["http.request POST /turns", 1],
    ]);

    const gitRun = await readSlowSpans(dir, { groupBy: "op", op: "git.run", limit: 10 });
    expect(gitRun.matched).toBe(1);
});

// ---- rollups ----

// A rollup row as perf-rollup.ts writes it, its histogram built from the spans themselves.
const rollup = (at: string, op: string, spans: readonly number[], over: Record<string, unknown> = {}): string => {
    const counts = new Float64Array(BUCKETS);
    for (const ms of spans) {
        counts[bucketOf(ms)] = (counts[bucketOf(ms)] ?? 0) + 1;
    }
    const total = spans.reduce((sum, ms) => sum + ms, 0);
    return JSON.stringify({ at, op, count: spans.length, totalMs: total, p50: 0, p90: 0, p99: 0, minMs: Math.min(...spans), maxMs: Math.max(...spans), v: HISTOGRAM_VERSION, ...storedHistogram(counts), ...over });
};

test("rollups add across windows and boots, and read percentiles off the merged histogram", async () => {
    const dir = await root();
    await write(dir, "perf-rollups.jsonl", [
        rollup(AT(0), "git.run", [5, 5, 5, 5], { subject: "status" }),
        // Two boots wrote the 12:10 window: the one stopped in it and the one started in it.
        rollup(AT(10), "git.run", [5, 5, 5], { subject: "status", to: AT(13) }),
        rollup(AT(10), "git.run", [400], { subject: "diff", from: AT(14), failed: 1 }),
        rollup(AT(10), "git.run.wait", [2, 2]),
        rollup(AT(20), "http.request", [50], { subject: "GET /chores" }),
    ]);

    const byOp = await readRollups(dir, { groupBy: "op" });
    expect(byOp.groups.map((group) => [group.key, group.count, group.failed, group.max])).toEqual([
        ["git.run", 8, 1, 400],
        ["http.request", 1, 0, 50],
        ["git.run.wait", 2, 0, 2],
    ]);
    // Seven of the eight spans took 5 ms, so the median is 5 ms (held at the minimum); by nearest rank the 90th
    // percentile of eight is the eighth, the 400 ms one.
    expect(byOp.groups[0]).toMatchObject({ totalMs: 435, p50: 5, p90: 400, p99: 400 });
    expect([byOp.spans, byOp.windows, byOp.rows, byOp.skipped]).toEqual([11, 3, 5, 0]);

    const bySubject = await readRollups(dir, { groupBy: "op+path", op: "git.run" });
    expect(bySubject.groups.map((group) => [group.key, group.count])).toEqual([
        ["git.run diff", 1],
        ["git.run status", 7],
    ]);
});

test("a rollup window is read whole: the asked start moves back to the window it falls in", async () => {
    const dir = await root();
    await write(dir, "perf-rollups.jsonl", [rollup(AT(0), "git.scan", [900]), rollup(AT(10), "git.scan", [800]), rollup(AT(20), "git.scan", [700])]);

    const result = await readRollups(dir, { groupBy: "op", sinceMs: Date.parse(AT(15)) });
    expect(result.sinceMs).toBe(Date.parse(AT(10)));
    expect(result.groups).toMatchObject([{ key: "git.scan", count: 2, max: 800 }]);
});

test("a rollup row of another histogram version, or one that does not parse, is left out and counted", async () => {
    const dir = await root();
    await write(dir, "perf-rollups.jsonl", [
        rollup(AT(0), "git.run", [5], { v: HISTOGRAM_VERSION + 1 }),
        JSON.stringify({ at: AT(1), op: "git.run", count: "many" }),
        rollup(AT(2), "git.run", [5], { b0: BUCKETS, b: [1] }),
        rollup(AT(3), "git.run", [7]),
    ]);

    const result = await readRollups(dir, { groupBy: "op" });
    expect(result.groups).toMatchObject([{ key: "git.run", count: 1, max: 7 }]);
    expect(result.skipped).toBe(3);
});

// ---- the resource series ----

const sample = (minute: number, over: Record<string, unknown>): string => JSON.stringify({ at: AT(minute), ...over });

test("a dotted path becomes a series with its own summary", async () => {
    const dir = await root();
    await write(dir, "resource-metrics.jsonl", [
        sample(0, { window: { eventLoop: { delayP99Ms: 20 } } }),
        sample(1, { window: { eventLoop: { delayP99Ms: 80 } } }),
        sample(2, { window: { eventLoop: { delayP99Ms: 50 } } }),
    ]);

    const series = await readMetricSeries(dir, { field: "window.eventLoop.delayP99Ms", limit: 10 });
    // Series order is oldest-first, opposite of the newest-first log reads.
    expect(series.points.map((point) => point.value)).toEqual([20, 80, 50]);
    expect(series).toMatchObject({ min: 20, max: 80, mean: 50 });
});

test("a path naming an object or a list answers with its newest value rather than an empty series", async () => {
    const dir = await root();
    await write(dir, "resource-metrics.jsonl", [
        sample(0, { window: { eventLoop: { delayP99Ms: 20 } }, processes: { top: [{ name: "old" }] } }),
        sample(1, { window: { eventLoop: { delayP99Ms: 30 } }, processes: { top: [{ name: "node", rssBytes: 9 }] } }),
    ]);

    const object = await readMetricSeries(dir, { field: "window.eventLoop", limit: 10 });
    expect(object).toMatchObject({ points: [], latest: { at: AT(1), value: { delayP99Ms: 30 } } });
    expect(object.mean).toBeUndefined();
    expect((await readMetricSeries(dir, { field: "processes.top", limit: 10 })).latest?.value).toEqual([{ name: "node", rssBytes: 9 }]);
});

test("a path absent from the newest sample names the deepest part of it that exists, and what is under it", async () => {
    const dir = await root();
    await write(dir, "resource-metrics.jsonl", [sample(0, { daemon: { memory: { rssBytes: 5, heapUsedBytes: 2 } } })]);

    const series = await readMetricSeries(dir, { field: "daemon.memory.rssByttes", limit: 10 });
    expect(series.nearest).toEqual({ path: "daemon.memory", keys: ["rssBytes", "heapUsedBytes"] });
});

test("summaries cover every sample in the window, and a long window is thinned to its peaks", async () => {
    const dir = await root();
    // Sixty samples, one spike in the middle: the limit of six must keep it.
    await write(
        dir,
        "resource-metrics.jsonl",
        Array.from({ length: 60 }, (_, minute) => sample(minute, { daemon: { memory: { rssBytes: minute === 31 ? 1_000 : 10 } } })),
    );

    const series = await readMetricSeries(dir, { field: "daemon.memory.rssBytes", limit: 6 });
    expect(series).toMatchObject({ samples: 60, min: 10, max: 1_000, bucketSize: 10 });
    expect(series.points).toHaveLength(6);
    expect(series.points[0]?.at).toBe(AT(0));
    expect(series.points.map((point) => point.value)).toContain(1_000);
});
