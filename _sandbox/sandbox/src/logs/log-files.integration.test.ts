import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { archivedSegments, archiveLines, listLogFiles, pruneLogFiles, tailLogFile } from "./log-files.js";
import { scanNewestFirst } from "./log-read.js";

const tempDirs: string[] = [];
const tempRoot = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-logs-"));
    tempDirs.push(dir);
    return dir;
};
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

test("listLogFiles walks nested files newest-first with root-relative posix names", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "terminals"), { recursive: true });
    await writeFile(join(root, "daemon.log"), "d");
    await writeFile(join(root, "terminals", "web-1-%0.log"), "t");
    await utimes(join(root, "daemon.log"), new Date(1_000), new Date(1_000));
    const files = await listLogFiles(root);
    expect(files.map((file) => file.name)).toEqual(["terminals/web-1-%0.log", "daemon.log"]);
    expect(files[1]?.sizeBytes).toBe(1);
});

test("listLogFiles returns empty for a missing root", async () => {
    expect(await listLogFiles(join(await tempRoot(), "absent"))).toEqual([]);
});

test("tailLogFile returns the newest bytes and rejects escapes", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "daemon.log"), "0123456789");
    expect(await tailLogFile(root, "daemon.log", 4)).toEqual({ sizeBytes: 10, text: "6789" });
    expect(await tailLogFile(root, "daemon.log", 100)).toEqual({ sizeBytes: 10, text: "0123456789" });
    expect(await tailLogFile(root, "missing.log", 4)).toBeUndefined();
    expect(await tailLogFile(root, "../escape", 4)).toBeUndefined();
});

// A tail read for jq must open on a whole line; one that already starts on a line keeps it.
test("tailLogFile starts on a whole line, keeping the first one when the cut already falls on a boundary", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "daemon.log"), "one\ntwo\nthree\n");
    expect((await tailLogFile(root, "daemon.log", 8))?.text).toBe("three\n");
    expect((await tailLogFile(root, "daemon.log", 6))?.text).toBe("three\n");
    expect((await tailLogFile(root, "daemon.log", 10))?.text).toBe("two\nthree\n");
});

test("pruneLogFiles leaves a JSONL file every line of which still parses", async () => {
    const root = await tempRoot();
    const record = (index: number): string => JSON.stringify({ level: "info", message: `line ${index}`, pad: "x".repeat(index % 97) });
    await writeFile(join(root, "daemon.log"), `${Array.from({ length: 60_000 }, (_, index) => record(index)).join("\n")}\n`);
    await pruneLogFiles(root);

    const kept = await readFile(join(root, "daemon.log"), "utf8");
    expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(1_000_000);
    expect(kept.endsWith(`${record(59_999)}\n`)).toBe(true);
    const lines = kept.split("\n").slice(0, -1);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((text) => typeof (JSON.parse(text) as { message?: unknown }).message === "string")).toBe(true);
});

// Read from where the kept tail begins rather than whole, so a log storm cannot put the whole file in the daemon's heap;
// what is kept is the same: a cut that already falls on a line boundary keeps the line it opens, to the byte.
test("pruneLogFiles keeps exactly the newest whole lines of a file grown far past its cap", async () => {
    const root = await tempRoot();
    // Lines of a hundred bytes, so the cut a megabyte from the end falls right after a line break.
    const line = (index: number): string => `${String(index).padStart(9, "0")} ${"x".repeat(89)}\n`;
    await writeFile(join(root, "daemon.log"), Array.from({ length: 200_000 }, (_, index) => line(index)).join(""));
    await pruneLogFiles(root);

    const kept = await readFile(join(root, "daemon.log"), "utf8");
    expect(Buffer.byteLength(kept)).toBe(1_000_000);
    expect(kept).toBe(Array.from({ length: 10_000 }, (_, index) => line(190_000 + index)).join(""));
});

test("pruneLogFiles truncates oversized files to their tail and drops stale ones", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "big.log"), Buffer.alloc(5_000_001, 120));
    await writeFile(join(root, "stale.log"), "old");
    await utimes(join(root, "stale.log"), new Date(0), new Date(0));
    await writeFile(join(root, "fresh.log"), "new");
    await pruneLogFiles(root);
    expect((await stat(join(root, "big.log"))).size).toBe(1_000_000);
    await expect(readFile(join(root, "stale.log"))).rejects.toThrow();
    expect((await readFile(join(root, "fresh.log"), "utf8")).toString()).toBe("new");
});

/* THE RESOURCE SERIES KEEPS A WEEK IN ARCHIVES, because the 40MB its live file was given had come down to two days. */
test("the series' archives are read back with it and kept a week, however the shared count stands", async () => {
    const root = await tempRoot();
    const day = 24 * 3_600_000;
    const now = Date.parse("2026-12-20T00:00:00.000Z");
    const path = join(root, "resource-metrics.jsonl");
    await writeFile(path, "live\n");
    for (const age of [9, 7, 1]) {
        await archiveLines(path, Buffer.from(`${age} days old\n`), now - age * day);
        const [written] = await archivedSegments(path);
        await utimes(written ?? "", new Date(now - age * day), new Date(now - age * day));
    }
    await utimes(path, new Date(now), new Date(now));
    await pruneLogFiles(root, now);

    const lines: string[] = [];
    await scanNewestFirst([path, ...(await archivedSegments(path))], { budgetBytes: 1_000_000 }, (raw) => lines.push(raw));
    expect(lines).toEqual(["live", "1 days old", "7 days old"]);
});

test("the prune leaves resource-metrics.jsonl to its writer's cap where a debug log keeps 5MB", async () => {
    const root = await tempRoot();
    // Six megabytes: past the shared cap, about where this file's own cuts it.
    await writeFile(join(root, "resource-metrics.jsonl"), Buffer.alloc(6_000_000, 120));
    await writeFile(join(root, "daemon.log"), Buffer.alloc(6_000_000, 120));
    await pruneLogFiles(root);

    // Untouched: its writer cuts it.
    expect((await stat(join(root, "resource-metrics.jsonl"))).size).toBe(6_000_000);
    // The ordinary log is still held to the shared cap, so the exception is an exception.
    expect((await stat(join(root, "daemon.log"))).size).toBe(1_000_000);
});

test("the series is never cut here, however far past a cap: its writer cuts it under its own append queue", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "resource-metrics.jsonl"), Buffer.alloc(40_000_001, 120));
    await pruneLogFiles(root);
    expect((await stat(join(root, "resource-metrics.jsonl"))).size).toBe(40_000_001);
});

/* A STAGING FILE IS NOT A LOG, because a killed writer's leftover was hidden from the prune and so kept forever. */
test("a staging file is never listed, and one a killed writer left behind is removed once it has sat idle", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "terminals"));
    await writeFile(join(root, "terminals", "main-%1.log"), "screen\n");
    // The name an atomic write stages under, a fresh one mid-write, and the fixed name pane-log-clean used before.
    await writeFile(join(root, "terminals", ".main-%1.log.0123456789ab.tmp"), "half");
    await writeFile(join(root, "terminals", ".main-%2.log.ba9876543210.tmp"), "half");
    await writeFile(join(root, "terminals", "main-%3.log.tmp"), "half");
    const idle = new Date(Date.now() - 2 * 3_600_000);
    await utimes(join(root, "terminals", ".main-%1.log.0123456789ab.tmp"), idle, idle);
    await utimes(join(root, "terminals", "main-%3.log.tmp"), idle, idle);

    expect((await listLogFiles(root)).map((file) => file.name)).toEqual(["terminals/main-%1.log"]);
    await pruneLogFiles(root);
    expect((await readdir(join(root, "terminals"))).toSorted()).toEqual([".main-%2.log.ba9876543210.tmp", "main-%1.log"]);
});

/* A CUT LOG KEEPS WHAT IT DROPPED, because cutting daemon.log from 5MB to 1MB swung its reach between five days and one. */
test("a rotated log keeps the lines its cut dropped as one older segment, and the next cut replaces it", async () => {
    const root = await tempRoot();
    const line = (index: number): string => `${String(index).padStart(9, "0")} ${"x".repeat(89)}\n`;
    // Six megabytes of hundred-byte lines.
    await writeFile(join(root, "daemon.log"), Array.from({ length: 60_000 }, (_, index) => line(index)).join(""));
    await pruneLogFiles(root);

    const live = await readFile(join(root, "daemon.log"), "utf8");
    const older = await readFile(join(root, "daemon.log.1"), "utf8");
    expect(live).toBe(Array.from({ length: 10_000 }, (_, index) => line(50_000 + index)).join(""));
    // The newest four megabytes before the cut, ending exactly where the live file begins.
    expect(older).toBe(Array.from({ length: 40_000 }, (_, index) => line(10_000 + index)).join(""));

    await writeFile(join(root, "daemon.log"), Array.from({ length: 60_000 }, (_, index) => line(100_000 + index)).join(""));
    await pruneLogFiles(root);
    expect((await readFile(join(root, "daemon.log.1"), "utf8")).startsWith(line(110_000))).toBe(true);
});

test("a log that is not one the diagnostics read is cut without a segment", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "other.log"), Buffer.alloc(5_000_001, 120));
    await pruneLogFiles(root);
    await expect(stat(join(root, "other.log.1"))).rejects.toThrow();
});

/* TERMINAL CAPTURES ARE COUNTED ON THEIR OWN, because hundreds an hour pushed out the CPU profile a boot had just named. */
test("a churning terminals directory never evicts the files beside it", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "terminals"), { recursive: true });
    await mkdir(join(root, "services"), { recursive: true });
    await writeFile(join(root, "boot-2026-10-11.cpuprofile"), "{}");
    await writeFile(join(root, "services", "web.log"), "s");
    await utimes(join(root, "boot-2026-10-11.cpuprofile"), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    await utimes(join(root, "services", "web.log"), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    await Promise.all(Array.from({ length: 250 }, (_, index) => writeFile(join(root, "terminals", `agent-${index}-%1.log`), "t")));
    await pruneLogFiles(root);

    expect(await readFile(join(root, "boot-2026-10-11.cpuprofile"), "utf8")).toBe("{}");
    expect(await readFile(join(root, "services", "web.log"), "utf8")).toBe("s");
    expect((await listLogFiles(join(root, "terminals"))).length).toBe(200);
});

// The record of test runs (output-cleaners' test-outcomes.mjs) is a file per run and bounds itself; counted with the
// shared hundred, a busy day of test runs would evict the profiles beside it, and the baselines with them.
test("the record of test runs counts apart, so a day of runs evicts neither its baselines nor the files beside it", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "test-outcomes"), { recursive: true });
    await writeFile(join(root, "boot-2026-10-11.cpuprofile"), "{}");
    await utimes(join(root, "boot-2026-10-11.cpuprofile"), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
    await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(join(root, "test-outcomes", `0123456789ab-b-${index.toString(36)}-00.json`), "{}")));
    await pruneLogFiles(root);

    expect(await readFile(join(root, "boot-2026-10-11.cpuprofile"), "utf8")).toBe("{}");
    expect((await listLogFiles(join(root, "test-outcomes"))).length).toBe(300);
});

// Cutting a profile or a report to its tail leaves a file nothing can parse.
test("a file that is one JSON document is kept whole past the line cap", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "boot-2026-10-11.cpuprofile"), Buffer.alloc(6_000_000, 120));
    await writeFile(join(root, "report.20261011.json"), Buffer.alloc(6_000_000, 120));
    await pruneLogFiles(root);
    expect((await stat(join(root, "boot-2026-10-11.cpuprofile"))).size).toBe(6_000_000);
    expect((await stat(join(root, "report.20261011.json"))).size).toBe(6_000_000);
});

// The exit marker and the restart record are read at the next boot and by `ic`, however long the sandbox sat stopped.
test("the restart record's files are never evicted or cut", async () => {
    const root = await tempRoot();
    const old = new Date(Date.now() - 60 * 24 * 3_600_000);
    for (const name of ["daemon-exit.json", "restart-intent.json"]) {
        await writeFile(join(root, name), "{}");
        await utimes(join(root, name), old, old);
    }
    await writeFile(join(root, "restarts.jsonl"), Buffer.alloc(6_000_000, 120));
    await utimes(join(root, "restarts.jsonl"), old, old);
    await Promise.all(Array.from({ length: 120 }, (_, index) => writeFile(join(root, `other-${index}.log`), "o")));
    await pruneLogFiles(root);

    expect(await readFile(join(root, "daemon-exit.json"), "utf8")).toBe("{}");
    expect(await readFile(join(root, "restart-intent.json"), "utf8")).toBe("{}");
    expect((await stat(join(root, "restarts.jsonl"))).size).toBe(6_000_000);
});

/* THE PERF LOGS ARCHIVE WHAT A CUT WOULD DROP, because one segment of slow spans reached back 38 hours and an audit needs a
   week of them, and two weeks of rollups. */
const DAY_MS = 24 * 3_600_000;
const NOW = Date.parse("2026-11-06T12:00:00.000Z");

test("a perf log's cut compresses the older segment it replaces, and a log the diagnostics read without archives drops it", async () => {
    const root = await tempRoot();
    const line = (index: number): string => `${String(index).padStart(9, "0")} ${"x".repeat(89)}\n`;
    const sixMegabytes = (from: number): string => Array.from({ length: 60_000 }, (_, index) => line(from + index)).join("");
    for (const name of ["perf.jsonl", "perf-rollups.jsonl", "daemon.log"]) {
        await writeFile(join(root, name), sixMegabytes(0));
    }
    await pruneLogFiles(root, NOW);
    // The first cut has no older segment to keep yet.
    expect(await archivedSegments(join(root, "perf.jsonl"))).toEqual([]);
    const firstSegment = await readFile(join(root, "perf.jsonl.1"));

    for (const name of ["perf.jsonl", "perf-rollups.jsonl", "daemon.log"]) {
        await writeFile(join(root, name), sixMegabytes(100_000));
    }
    await pruneLogFiles(root, NOW + 3_600_000);

    const archives = await archivedSegments(join(root, "perf.jsonl"));
    expect(archives.map((path) => path.split("/").at(-1))).toEqual(["perf.jsonl.2026-11-06T13-00-00.000Z.gz"]);
    expect(gunzipSync(await readFile(archives[0] ?? ""))).toEqual(firstSegment);
    // Nine to one on lines like these; the point is that a week of them fits.
    expect((await stat(archives[0] ?? "")).size).toBeLessThan(firstSegment.length / 9);
    expect(await archivedSegments(join(root, "perf-rollups.jsonl"))).toHaveLength(1);
    expect((await readdir(root)).filter((name) => name.startsWith("daemon.log")).toSorted()).toEqual(["daemon.log", "daemon.log.1"]);
    expect((await readFile(join(root, "perf.jsonl.1"), "utf8")).startsWith(line(110_000))).toBe(true);
});

// An archive written at T holds nothing newer than T, so one evicted past eight days leaves every line of the last eight.
const archiveFile = async (root: string, log: string, daysAgo: number, bytes = 10): Promise<string> => {
    const at = NOW - daysAgo * DAY_MS;
    const name = `${log}.${new Date(at).toISOString().replaceAll(":", "-")}.gz`;
    await writeFile(join(root, name), "");
    // Sparse: the size the cap reads without writing tens of megabytes.
    await truncate(join(root, name), bytes);
    await utimes(join(root, name), new Date(at), new Date(at));
    return name;
};

test("slow-span archives are kept eight days and rollup archives fifteen", async () => {
    const root = await tempRoot();
    const perfKept = await archiveFile(root, "perf.jsonl", 7.9);
    await archiveFile(root, "perf.jsonl", 8.1);
    const rollupsKept = await archiveFile(root, "perf-rollups.jsonl", 14.9);
    await archiveFile(root, "perf-rollups.jsonl", 15.1);
    await pruneLogFiles(root, NOW);

    expect((await readdir(root)).toSorted()).toEqual([perfKept, rollupsKept].toSorted());
});

test("past a log's archive byte cap the oldest go, every one older than the first over it, so no gap opens", async () => {
    const root = await tempRoot();
    const newest = await archiveFile(root, "perf-rollups.jsonl", 1, 15_000_000);
    // Takes the rollups past their 16 MB; it and the small one older than it go, though the small one alone would fit.
    await archiveFile(root, "perf-rollups.jsonl", 2, 2_000_000);
    await archiveFile(root, "perf-rollups.jsonl", 3);
    // Another log's archives are capped on their own.
    const perf = await archiveFile(root, "perf.jsonl", 2, 2_000_000);
    await pruneLogFiles(root, NOW);

    expect((await readdir(root)).toSorted()).toEqual([perf, newest].toSorted());
});

test("archives count apart from the shared file count and are never cut, so a busy week evicts nothing beside them", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "boot-2026-11-01.cpuprofile"), "{}");
    await utimes(join(root, "boot-2026-11-01.cpuprofile"), new Date(NOW - DAY_MS), new Date(NOW - DAY_MS));
    for (let index = 0; index < 110; index += 1) {
        const at = NOW - index * 3_600_000;
        const name = join(root, `perf.jsonl.${new Date(at).toISOString().replaceAll(":", "-")}.gz`);
        await writeFile(name, "");
        await utimes(name, new Date(at), new Date(at));
    }
    await writeFile(join(root, "perf.jsonl.2026-11-06T11-30-00.000Z.gz"), Buffer.alloc(6_000_000, 120));
    await pruneLogFiles(root, NOW);

    expect(await readFile(join(root, "boot-2026-11-01.cpuprofile"), "utf8")).toBe("{}");
    expect(await archivedSegments(join(root, "perf.jsonl"))).toHaveLength(111);
    expect((await stat(join(root, "perf.jsonl.2026-11-06T11-30-00.000Z.gz"))).size).toBe(6_000_000);
});
