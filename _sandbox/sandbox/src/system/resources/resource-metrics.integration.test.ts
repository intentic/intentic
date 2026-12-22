import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESOURCE_METRICS_FILE, type ResourceSampler, type ResourceSnapshot, startResourceMetrics } from "./resource-metrics.js";

const roots: string[] = [];

afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("samples immediately into the durable logs tree as JSONL", async () => {
    const historyRoot = await mkdtemp(join(tmpdir(), "resource-metrics-"));
    roots.push(historyRoot);
    const snapshot: ResourceSnapshot = {
        schema: 2,
        at: "2026-08-09T00:00:00.000Z",
        uptimeSeconds: 12,
        window: { eventLoop: { delayP99Ms: 4 } },
        daemon: { memory: { rssBytes: 100 } },
        system: {},
        processes: {},
        queue: { heavy: { slots: 2, held: 1, longestHoldSeconds: 12 } },
        owners: { turnRuns: { frames: 3 } },
    };
    const sampler: ResourceSampler = { sample: jest.fn(async () => snapshot), stop: jest.fn() };
    const metrics = startResourceMetrics({ historyRoot, logger: { warn: jest.fn(), error: jest.fn() }, intervalMs: 3_600_000, sampler });

    // The explicit sample joins any eager one still in flight, so startup is deterministic without a poll.
    await metrics.sample();
    metrics.stop();

    const text = await readFile(join(historyRoot, "logs", RESOURCE_METRICS_FILE), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(
        text
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line)),
    ).toEqual([snapshot]);
    expect(sampler.stop).toHaveBeenCalledTimes(1);
});

test("an empty history root is the explicit persistence opt-out", async () => {
    const sampler: ResourceSampler = { sample: jest.fn(), stop: jest.fn() };
    const metrics = startResourceMetrics({ historyRoot: "", logger: { warn: jest.fn(), error: jest.fn() }, sampler });
    await metrics.sample();
    metrics.stop();
    expect(sampler.sample).not.toHaveBeenCalled();
    expect(sampler.stop).toHaveBeenCalledTimes(1);
});

/* THE SERIES CUTS ITSELF, because the logs prune cut it in place beside its appends, and a reader could meet it half written. */
test("past its own cap the series keeps the newest whole samples, hands the rest over to be archived, and a torn last line costs only itself", async () => {
    const historyRoot = await mkdtemp(join(tmpdir(), "resource-metrics-"));
    roots.push(historyRoot);
    const path = join(historyRoot, "logs", RESOURCE_METRICS_FILE);
    await mkdir(join(historyRoot, "logs"));
    // Just past six megabytes of thousand-byte lines, and a fragment a crash left at the end.
    const old = Array.from({ length: 6_001 }, (_, index) => `${String(index).padStart(6, "0")}${"x".repeat(993)}`);
    await writeFile(path, `${old.join("\n")}\n{"torn`);
    const snapshot = withCgroup("2026-08-09T00:00:00.000Z", 0, {});
    const sampler: ResourceSampler = { sample: jest.fn(async () => snapshot), stop: jest.fn() };
    const archived: { readonly path: string; readonly lines: string[] }[] = [];
    const archive = async (from: string, lines: Buffer): Promise<void> => {
        archived.push({ path: from, lines: lines.toString("utf8").split("\n") });
    };
    const metrics = startResourceMetrics({ historyRoot, logger: { warn: jest.fn(), error: jest.fn() }, intervalMs: 3_600_000, sampler, archive });
    await metrics.sample();
    metrics.stop();

    const text = await readFile(path, "utf8");
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1_000_000);
    const lines = text.split("\n").filter((line) => line !== "");
    // The fragment ended a line of its own rather than swallowing the sample, which is the newest line whole.
    expect(lines.at(-2)).toBe('{"torn');
    expect(JSON.parse(lines.at(-1) ?? "")).toEqual(snapshot);
    // Every sample once: in the archive up to the cut, in the file from it on.
    expect(archived.map((cut) => cut.path)).toEqual([path]);
    expect(archived[0]?.lines.at(-1)).toBe("");
    expect([...(archived[0]?.lines.slice(0, -1) ?? []), ...lines.slice(0, -2)]).toEqual(old);
});

test("a cut whose archive fails leaves the series whole, and the next sample cuts it", async () => {
    const historyRoot = await mkdtemp(join(tmpdir(), "resource-metrics-"));
    roots.push(historyRoot);
    const path = join(historyRoot, "logs", RESOURCE_METRICS_FILE);
    await mkdir(join(historyRoot, "logs"));
    await writeFile(path, `${"x".repeat(999)}\n`.repeat(6_001));
    const sampler: ResourceSampler = { sample: jest.fn(async () => withCgroup("2026-08-09T00:00:00.000Z", 0, {})), stop: jest.fn() };
    const archive = jest.fn(async (): Promise<void> => {});
    archive.mockRejectedValueOnce(new Error("no space left on device"));
    const metrics = startResourceMetrics({ historyRoot, logger: { warn: jest.fn(), error: jest.fn() }, intervalMs: 3_600_000, sampler, archive });
    await metrics.sample();
    const whole = (await readFile(path, "utf8")).split("\n").length;
    await metrics.sample();
    metrics.stop();

    expect(whole).toBe(6_003);
    expect(archive).toHaveBeenCalledTimes(2);
    expect((await readFile(path, "utf8")).length).toBeLessThanOrEqual(1_000_000);
});

// OOM alarm: fires on the delta between samples, never on the first sample after a restart.
const withCgroup = (at: string, kills: number, roles: Record<string, number>): ResourceSnapshot => ({
    schema: 2,
    at,
    uptimeSeconds: 1,
    window: {},
    daemon: {},
    system: { cgroup: { event_oom_kill: kills } },
    processes: { byRole: Object.fromEntries(Object.entries(roles).map(([role, count]) => [role, { count }])) },
    // Nothing held, so the OOM assertions below cannot be reading a slot alarm by accident.
    queue: {},
    owners: {},
});

test("an OOM kill logs at error, naming how many and which roles shrank", async () => {
    const historyRoot = await mkdtemp(join(tmpdir(), "resource-metrics-"));
    roots.push(historyRoot);
    const samples = [
        withCgroup("2026-08-09T00:00:00.000Z", 0, { browser: 17, terminal: 4 }),
        withCgroup("2026-08-09T00:01:00.000Z", 2, { browser: 13, terminal: 4 }),
    ];
    let index = 0;
    const sampler: ResourceSampler = { sample: jest.fn(async () => samples[index++] ?? samples[1]!), stop: jest.fn() };
    const error = jest.fn();
    const metrics = startResourceMetrics({ historyRoot, logger: { warn: jest.fn(), error }, intervalMs: 3_600_000, sampler });

    await metrics.sample();
    // First sample has nothing to diff against; comparing to zero would replay every historical kill.
    expect(error).not.toHaveBeenCalled();

    await metrics.sample();
    metrics.stop();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toMatchObject({ event_oom_kill: 2, lostByRole: { browser: 4 } });
    // A role that did not shrink is not named.
    expect(error.mock.calls[0]?.[0]?.lostByRole).not.toHaveProperty("terminal");
});

test("a steady OOM counter is silent: the alarm is the delta, not the level", async () => {
    const historyRoot = await mkdtemp(join(tmpdir(), "resource-metrics-"));
    roots.push(historyRoot);
    // Absolute count stays 5 forever after one historical kill; alarming on the level would fire every minute.
    const snapshot = withCgroup("2026-08-09T00:00:00.000Z", 5, { browser: 2 });
    const sampler: ResourceSampler = { sample: jest.fn(async () => snapshot), stop: jest.fn() };
    const error = jest.fn();
    const metrics = startResourceMetrics({ historyRoot, logger: { warn: jest.fn(), error }, intervalMs: 3_600_000, sampler });

    await metrics.sample();
    await metrics.sample();
    await metrics.sample();
    metrics.stop();
    expect(error).not.toHaveBeenCalled();
});

test("the first sample's CPU window runs from the process's start, not a millisecond before it", async () => {
    const historyRoot = await mkdtemp(join(tmpdir(), "resource-metrics-"));
    roots.push(historyRoot);
    const metrics = startResourceMetrics({ historyRoot, logger: { warn: jest.fn(), error: jest.fn() }, intervalMs: 3_600_000, oom: { observe: async () => [], check: async () => [] } });

    await metrics.sample();
    metrics.stop();

    // SAFETY: the line is one this sampler just wrote, a ResourceSnapshot whose window carries these figures.
    const [first] = (await readFile(join(historyRoot, "logs", RESOURCE_METRICS_FILE), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { window: { elapsedMs: number; cpu: { userMs: number; utilizationPercent: number } } });
    // Opened when the sampler was made, the window was ~1 ms and 1 ms of CPU read as 125-140% of a core at every boot.
    expect(first?.window.elapsedMs).toBeGreaterThan(100);
    expect(first?.window.cpu.userMs).toBeGreaterThan(0);
});
